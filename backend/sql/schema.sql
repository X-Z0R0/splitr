-- Splitr database schema for Supabase (PostgreSQL 15+)
-- Run this entire file in Supabase Dashboard -> SQL Editor -> New query -> Run.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  email text not null,
  avatar_color text not null default '#4F46E5',
  created_at timestamptz not null default now()
);

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 80),
  currency text not null default 'USD' check (char_length(currency) between 3 and 3),
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  description text not null check (char_length(trim(description)) between 1 and 140),
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null default 'USD',
  paid_by uuid not null references public.profiles(id) on delete restrict,
  category text not null default 'general',
  split_type text not null default 'equal' check (split_type in ('equal', 'exact', 'percent')),
  expense_date date not null default current_date,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.expense_splits (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references public.expenses(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete restrict,
  share_cents bigint not null check (share_cents >= 0),
  percent numeric(5, 2),
  unique (expense_id, user_id)
);

create table if not exists public.settlements (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  from_user uuid not null references public.profiles(id) on delete restrict,
  to_user uuid not null references public.profiles(id) on delete restrict,
  amount_cents bigint not null check (amount_cents > 0),
  note text,
  settled_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id) on delete restrict,
  status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'rejected')),
  verified_by uuid references public.profiles(id) on delete set null,
  verified_at timestamptz,
  check (from_user <> to_user)
);

-- Idempotent upgrade path for databases created before settlement verification.
alter table public.settlements add column if not exists status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'rejected'));
alter table public.settlements add column if not exists verified_by uuid references public.profiles(id) on delete set null;
alter table public.settlements add column if not exists verified_at timestamptz;

create table if not exists public.group_invites (
  code text primary key default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  group_id uuid not null references public.groups(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete restrict,
  max_uses int check (max_uses is null or max_uses > 0),
  uses int not null default 0 check (uses >= 0),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists group_members_user_idx on public.group_members (user_id);
create index if not exists expenses_group_date_idx on public.expenses (group_id, expense_date desc, created_at desc);
create index if not exists expense_splits_expense_idx on public.expense_splits (expense_id);
create index if not exists expense_splits_user_idx on public.expense_splits (user_id);
create index if not exists settlements_group_date_idx on public.settlements (group_id, settled_at desc);
create index if not exists group_invites_group_idx on public.group_invites (group_id);

-- ---------------------------------------------------------------------------
-- Helper functions used by RLS
-- ---------------------------------------------------------------------------

create or replace function public.is_group_member(p_group_id uuid, p_user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.group_members
    where group_id = p_group_id and user_id = p_user_id
  );
$$;

create or replace function public.shares_group_with(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.group_members mine
    join public.group_members theirs on theirs.group_id = mine.group_id
    where mine.user_id = auth.uid() and theirs.user_id = p_user_id
  );
$$;

-- Automatically create a profile when a user signs up with Supabase Auth.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_colors text[] := array['#4F46E5', '#0D9488', '#EA580C', '#DB2777', '#2563EB', '#7C3AED', '#059669', '#DC2626'];
  v_name text;
begin
  v_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'preferred_username'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Member'
  );
  insert into public.profiles (id, display_name, email, avatar_color)
  values (
    new.id,
    v_name,
    coalesce(new.email, ''),
    v_colors[1 + (hashtext(new.id::text) & 2147483647) % array_length(v_colors, 1)]
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Add the creator as the first member whenever a group is created.
create or replace function public.add_group_creator()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.group_members (group_id, user_id)
  values (new.id, new.created_by)
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists on_group_created on public.groups;
create trigger on_group_created
  after insert on public.groups
  for each row execute function public.add_group_creator();

-- Defensive invariant: splits must always add up to the expense amount.
create or replace function public.check_expense_split_totals()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_expense_id uuid;
  v_amount bigint;
  v_total bigint;
begin
  if tg_op = 'DELETE' then
    v_expense_id := old.expense_id;
  else
    v_expense_id := new.expense_id;
  end if;
  select amount_cents into v_amount from public.expenses where id = v_expense_id;
  if v_amount is null then
    return null;
  end if;
  select coalesce(sum(share_cents), 0) into v_total
    from public.expense_splits where expense_id = v_expense_id;
  if v_total <> v_amount then
    raise exception 'Split total (%) does not equal expense amount (%)', v_total, v_amount;
  end if;
  return null;
end;
$$;

drop trigger if exists expense_splits_total on public.expense_splits;
create constraint trigger expense_splits_total
  after insert or update or delete on public.expense_splits
  deferrable initially deferred
  for each row execute function public.check_expense_split_totals();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.expenses enable row level security;
alter table public.expense_splits enable row level security;
alter table public.settlements enable row level security;
alter table public.group_invites enable row level security;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_group_with(id));

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles for insert to authenticated
  with check (id = auth.uid());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists groups_select_member on public.groups;
create policy groups_select_member on public.groups for select to authenticated
  using (created_by = auth.uid() or public.is_group_member(id));

drop policy if exists groups_insert_creator on public.groups;
create policy groups_insert_creator on public.groups for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists groups_update_creator on public.groups;
create policy groups_update_creator on public.groups for update to authenticated
  using (created_by = auth.uid()) with check (created_by = auth.uid());

drop policy if exists groups_delete_creator on public.groups;
create policy groups_delete_creator on public.groups for delete to authenticated
  using (created_by = auth.uid());

drop policy if exists group_members_select_member on public.group_members;
create policy group_members_select_member on public.group_members for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists group_members_insert_member on public.group_members;
create policy group_members_insert_member on public.group_members for insert to authenticated
  with check (public.is_group_member(group_id));

drop policy if exists group_members_delete_self_or_creator on public.group_members;
create policy group_members_delete_self_or_creator on public.group_members for delete to authenticated
  using (
    user_id = auth.uid()
    or exists (select 1 from public.groups g where g.id = group_id and g.created_by = auth.uid())
  );

drop policy if exists expenses_select_member on public.expenses;
create policy expenses_select_member on public.expenses for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists expenses_delete_member on public.expenses;
create policy expenses_delete_member on public.expenses for delete to authenticated
  using (public.is_group_member(group_id));

-- Expense inserts/updates go through the atomic SECURITY DEFINER RPCs below.

drop policy if exists expense_splits_select_member on public.expense_splits;
create policy expense_splits_select_member on public.expense_splits for select to authenticated
  using (
    exists (
      select 1 from public.expenses e
      where e.id = expense_id and public.is_group_member(e.group_id)
    )
  );

drop policy if exists settlements_select_member on public.settlements;
create policy settlements_select_member on public.settlements for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists settlements_insert_member on public.settlements;
create policy settlements_insert_member on public.settlements for insert to authenticated
  with check (public.is_group_member(group_id)
    and created_by = auth.uid()
    and (status = 'pending' or status = 'confirmed'));

drop policy if exists settlements_delete_member on public.settlements;
create policy settlements_delete_member on public.settlements for delete to authenticated
  using (public.is_group_member(group_id));

drop policy if exists group_invites_select_member on public.group_invites;
create policy group_invites_select_member on public.group_invites for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists group_invites_insert_member on public.group_invites;
create policy group_invites_insert_member on public.group_invites for insert to authenticated
  with check (public.is_group_member(group_id) and created_by = auth.uid());

drop policy if exists group_invites_delete_creator on public.group_invites;
create policy group_invites_delete_creator on public.group_invites for delete to authenticated
  using (created_by = auth.uid());

-- ---------------------------------------------------------------------------
-- Atomic RPCs
-- ---------------------------------------------------------------------------

-- Join a group using an invite code.
create or replace function public.join_group_by_code(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invite public.group_invites%rowtype;
  v_group_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select * into v_invite
    from public.group_invites
   where code = upper(trim(p_code))
     and (expires_at is null or expires_at > now())
     and (max_uses is null or uses < max_uses)
     for update;

  if not found then
    raise exception 'Invite code is invalid or expired';
  end if;

  select id into v_group_id from public.groups where id = v_invite.group_id;
  if v_group_id is null then
    raise exception 'Group no longer exists';
  end if;

  if exists (select 1 from public.group_members
              where group_id = v_group_id and user_id = auth.uid()) then
    return v_group_id; -- already a member; do not burn another use
  end if;

  insert into public.group_members (group_id, user_id)
  values (v_group_id, auth.uid())
  on conflict do nothing;

  update public.group_invites set uses = uses + 1 where code = v_invite.code;
  return v_group_id;
end;
$$;

-- Confirm or reject a pending settlement. Only the receiving user (to_user)
-- may respond, and only while the settlement is still pending.
create or replace function public.respond_to_settlement(p_settlement_id uuid, p_action text)
returns public.settlements
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settlement public.settlements%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_action not in ('confirm', 'reject') then
    raise exception 'Action must be confirm or reject';
  end if;

  select * into v_settlement from public.settlements where id = p_settlement_id for update;
  if not found then
    raise exception 'Settlement not found';
  end if;
  if not public.is_group_member(v_settlement.group_id, auth.uid()) then
    raise exception 'Not a member of this group';
  end if;
  if v_settlement.to_user <> auth.uid() then
    raise exception 'Only the receiver can respond to this settlement';
  end if;
  if v_settlement.status <> 'pending' then
    raise exception 'Settlement is no longer pending';
  end if;

  update public.settlements
     set status = case when p_action = 'confirm' then 'confirmed' else 'rejected' end,
         verified_by = auth.uid(),
         verified_at = now()
   where id = p_settlement_id
   returning * into v_settlement;

  return v_settlement;
end;
$$;

-- Idempotently add a member to a group (caller must already be a member).
create or replace function public.add_group_member(p_group_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_group_member(p_group_id, auth.uid()) then
    raise exception 'Not a member of this group';
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'User does not exist';
  end if;
  insert into public.group_members (group_id, user_id)
  values (p_group_id, p_user_id)
  on conflict (group_id, user_id) do nothing;
end;
$$;

-- Look up a registered user's public profile by exact email.
-- Needed so group members can invite friends by email before sharing a group (RLS hides profiles otherwise).
create or replace function public.lookup_profile_by_email(p_email text)
returns setof public.profiles
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  return query
    select * from public.profiles
     where lower(email) = lower(trim(p_email))
     limit 1;
end;
$$;

-- Insert an expense and all of its splits in one transaction.
create or replace function public.create_expense(
  p_group_id uuid,
  p_description text,
  p_amount_cents bigint,
  p_currency text,
  p_paid_by uuid,
  p_category text,
  p_expense_date date,
  p_split_type text,
  p_splits jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expense_id uuid;
  v_split jsonb;
  v_total bigint := 0;
  v_count int := 0;
  v_seen uuid[] := array[]::uuid[];
begin
  if auth.uid() is null or not public.is_group_member(p_group_id, auth.uid()) then
    raise exception 'Not a member of this group';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'Amount must be positive';
  end if;
  if not public.is_group_member(p_group_id, p_paid_by) then
    raise exception 'Payer must be a group member';
  end if;
  if jsonb_typeof(p_splits) <> 'array' or jsonb_array_length(p_splits) = 0 then
    raise exception 'At least one split is required';
  end if;

  for v_split in select value from jsonb_array_elements(p_splits)
  loop
    if not public.is_group_member(
      p_group_id,
      (v_split ->> 'user_id')::uuid
    ) then
      raise exception 'Split contains a non-member';
    end if;
    if (v_split ->> 'user_id')::uuid = any(v_seen) then
      raise exception 'Duplicate split participant';
    end if;
    v_seen := array_append(v_seen, (v_split ->> 'user_id')::uuid);
    v_total := v_total + (v_split ->> 'share_cents')::bigint;
    v_count := v_count + 1;
  end loop;

  if v_total <> p_amount_cents then
    raise exception 'Split total (%) does not equal expense amount (%)', v_total, p_amount_cents;
  end if;

  insert into public.expenses (
    group_id, description, amount_cents, currency, paid_by,
    category, split_type, expense_date, created_by
  ) values (
    p_group_id, trim(p_description), p_amount_cents, p_currency, p_paid_by,
    coalesce(p_category, 'general'), p_split_type, coalesce(p_expense_date, current_date), auth.uid()
  ) returning id into v_expense_id;

  insert into public.expense_splits (expense_id, user_id, share_cents, percent)
  select
    v_expense_id,
    (s.value ->> 'user_id')::uuid,
    (s.value ->> 'share_cents')::bigint,
    case when s.value ->> 'percent' is null then null else (s.value ->> 'percent')::numeric end
  from jsonb_array_elements(p_splits) with ordinality as s(value, ord);

  return v_expense_id;
end;
$$;

-- Update an expense and replace its splits atomically.
create or replace function public.update_expense(
  p_expense_id uuid,
  p_description text,
  p_amount_cents bigint,
  p_paid_by uuid,
  p_category text,
  p_expense_date date,
  p_split_type text,
  p_splits jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_id uuid;
  v_split jsonb;
  v_total bigint := 0;
  v_seen uuid[] := array[]::uuid[];
begin
  select group_id into v_group_id from public.expenses where id = p_expense_id;
  if v_group_id is null or not public.is_group_member(v_group_id, auth.uid()) then
    raise exception 'Expense not found or not a member of this group';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'Amount must be positive';
  end if;
  if not public.is_group_member(v_group_id, p_paid_by) then
    raise exception 'Payer must be a group member';
  end if;
  if jsonb_typeof(p_splits) <> 'array' or jsonb_array_length(p_splits) = 0 then
    raise exception 'At least one split is required';
  end if;

  for v_split in select value from jsonb_array_elements(p_splits)
  loop
    if not public.is_group_member(v_group_id, (v_split ->> 'user_id')::uuid) then
      raise exception 'Split contains a non-member';
    end if;
    if (v_split ->> 'user_id')::uuid = any(v_seen) then
      raise exception 'Duplicate split participant';
    end if;
    v_seen := array_append(v_seen, (v_split ->> 'user_id')::uuid);
    v_total := v_total + (v_split ->> 'share_cents')::bigint;
  end loop;

  if v_total <> p_amount_cents then
    raise exception 'Split total (%) does not equal expense amount (%)', v_total, p_amount_cents;
  end if;

  update public.expenses
     set description = trim(p_description),
         amount_cents = p_amount_cents,
         paid_by = p_paid_by,
         category = coalesce(p_category, 'general'),
         split_type = p_split_type,
         expense_date = coalesce(p_expense_date, current_date),
         updated_at = now()
   where id = p_expense_id;

  delete from public.expense_splits where expense_id = p_expense_id;

  insert into public.expense_splits (expense_id, user_id, share_cents, percent)
  select
    p_expense_id,
    (s.value ->> 'user_id')::uuid,
    (s.value ->> 'share_cents')::bigint,
    case when s.value ->> 'percent' is null then null else (s.value ->> 'percent')::numeric end
  from jsonb_array_elements(p_splits) as s(value);
end;
$$;

-- Permissions
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
revoke all on function public.is_group_member(uuid, uuid) from public;
revoke all on function public.shares_group_with(uuid) from public;
revoke all on function public.join_group_by_code(text) from public;
revoke all on function public.lookup_profile_by_email(text) from public;
revoke all on function public.add_group_member(uuid, uuid) from public;
revoke all on function public.respond_to_settlement(uuid, text) from public;
revoke all on function public.create_expense(uuid, text, bigint, text, uuid, text, date, text, jsonb) from public;
revoke all on function public.update_expense(uuid, text, bigint, uuid, text, date, text, jsonb) from public;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.add_group_creator() from public, anon, authenticated;
grant execute on function public.is_group_member(uuid, uuid) to authenticated, service_role;
grant execute on function public.shares_group_with(uuid) to authenticated, service_role;
grant execute on function public.join_group_by_code(text) to authenticated, service_role;
grant execute on function public.lookup_profile_by_email(text) to authenticated, service_role;
grant execute on function public.add_group_member(uuid, uuid) to authenticated, service_role;
grant execute on function public.respond_to_settlement(uuid, text) to authenticated, service_role;
grant execute on function public.create_expense(uuid, text, bigint, text, uuid, text, date, text, jsonb) to authenticated, service_role;
grant execute on function public.update_expense(uuid, text, bigint, uuid, text, date, text, jsonb) to authenticated, service_role;

-- Enable Supabase Realtime (WebSocket) for expense/settlement/member changes.
do $$
declare
  t text;
begin
  foreach t in array array['expenses', 'settlements', 'group_members']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
