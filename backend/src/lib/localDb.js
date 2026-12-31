/**
 * Local JSON-file database for hotspot/offline mode (SPLITR_MODE=local).
 *
 * The host phone (Termux, Android) runs the backend with SPLITR_MODE=local.
 * All data lives in one JSON file; every mutation is debounced-saved, so the
 * end-of-day state survives app restarts. Members connect over the hotspot
 * (LAN) with a local access token instead of Supabase.
 *
 * The client object handed to routes (clientForToken) exposes the same
 * surface as the Supabase user client used in cloud mode — from(table)
 * query builder + rpc() — with RLS-equivalent visibility rules that mirror
 * backend/sql/schema.sql. test/fakeSupabase.js reuses LocalClient so tests
 * and local mode never drift apart.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function blankStore() {
  return {
    profiles: [],
    groups: [],
    group_members: [],
    expenses: [],
    expense_splits: [],
    settlements: [],
    group_invites: [],
  };
}

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

class StoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StoreError';
  }
}

// Split a select column list on commas that are NOT inside parentheses,
// so nested resource selects like "splits:expense_splits(user_id, share_cents)"
// stay as one part.
function splitCols(cols) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of cols) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() || parts.length) parts.push(current);
  return parts.map((s) => s.trim()).filter(Boolean);
}

function pick(row, cols) {
  if (cols == null || cols === '*') return { ...row };
  const parts = splitCols(cols);
  const out = {};
  for (const f of parts.filter((f) => !f.includes(':'))) out[f] = row[f];
  // Nested resource selects: "splits:expense_splits(user_id, share_cents, percent)"
  for (const part of parts.filter((f) => f.includes(':'))) {
    const m = part.match(/^([a-z_]+):([a-z_]+)\((.*)\)$/i);
    if (m) out[m[1]] = row[m[1]] || [];
  }
  return out;
}

function sortRows(rows, orders) {
  const sorted = [...rows];
  for (let i = orders.length - 1; i >= 0; i -= 1) {
    const { column, ascending } = orders[i];
    sorted.sort((a, b) => {
      const av = a[column];
      const bv = b[column];
      if (av === bv) return 0;
      const cmp = av < bv ? -1 : 1;
      return ascending === false ? -cmp : cmp;
    });
  }
  return sorted;
}

/**
 * A Supabase-user-client-shaped client bound to a shared in-memory store.
 * `hooks.onMutate` (optional) is called after every successful mutation so
 * the owning LocalDb can schedule a persist.
 */
class LocalClient {
  constructor(store, userId, hooks = {}) {
    this.store = store;
    this.userId = userId;
    this.hooks = hooks;
  }

  touch() {
    if (this.hooks && typeof this.hooks.onMutate === 'function') this.hooks.onMutate();
  }

  isMember(groupId, userId = this.userId) {
    return this.store.group_members.some((m) => m.group_id === groupId && m.user_id === userId);
  }

  groupMemberIds(groupId) {
    return this.store.group_members.filter((m) => m.group_id === groupId).map((m) => m.user_id);
  }

  visibleTable(table) {
    const s = this.store;
    const me = this.userId;
    switch (table) {
      case 'profiles':
        // visible: self, or shares a group with me
        return s.profiles.filter((p) => p.id === me
          || s.group_members.some((a) => a.user_id === me && a.group_id && s.group_members.some((b) => b.user_id === p.id && b.group_id === a.group_id)));
      case 'groups':
        return s.groups.filter((g) => this.isMember(g.id));
      case 'group_members':
        return s.group_members.filter((m) => this.isMember(m.group_id));
      case 'expenses':
        return s.expenses.filter((e) => this.isMember(e.group_id));
      case 'settlements':
        return s.settlements.filter((x) => this.isMember(x.group_id));
      case 'group_invites':
        return s.group_invites.filter((i) => this.isMember(i.group_id));
      default:
        throw new StoreError(`Unknown table ${table}`);
    }
  }

  withExpenseSplits(rows) {
    return rows.map((row) => ({
      ...row,
      splits: this.store.expense_splits
        .filter((sp) => sp.expense_id === row.id)
        .map((sp) => ({ ...sp, user_id: sp.user_id, share_cents: sp.share_cents, percent: sp.percent ?? null })),
    }));
  }

  from(table) {
    const client = this;
    const query = {
      op: null,
      table,
      filters: [],
      inFilters: [],
      orders: [],
      singleMode: null,
      rows: undefined,
      cols: '*',
    };

    const api = {
      select(cols = '*') { if (!query.op) query.op = 'select'; query.cols = cols; return api; },
      insert(rows) { query.op = 'insert'; query.rows = rows; return api; },
      update(rows) { query.op = 'update'; query.rows = rows; return api; },
      delete() { query.op = 'delete'; return api; },
      eq(col, value) { query.filters.push([col, value]); return api; },
      in(col, values) { query.inFilters.push([col, values]); return api; },
      order(col, opts = {}) { query.orders.push({ column: col, ascending: opts.ascending !== false }); return api; },
      maybeSingle() { query.singleMode = 'maybe'; return api; },
      single() { query.singleMode = 'single'; return api; },
      // thenable
      then(resolve, reject) {
        client
          .executeQuery(query)
          .then(resolve, reject);
      },
    };
    return api;
  }

  applyFilters(rows, query) {
    let out = rows.filter(() => true);
    for (const [col, value] of query.filters) {
      out = out.filter((r) => r[col] === value);
    }
    for (const [col, values] of query.inFilters) {
      out = out.filter((r) => values.includes(r[col]));
    }
    return out;
  }

  async executeQuery(query) {
    const s = this.store;
    const me = this.userId;
    const { table, op } = query;

    if (op === 'select') {
      let rows = this.visibleTable(table);
      rows = this.applyFilters(rows, query);
      if (query.orders.length) rows = sortRows(rows, query.orders);
      if (table === 'expenses') rows = this.withExpenseSplits(rows);
      if (query.singleMode === 'single') {
        if (rows.length !== 1) {
          return { data: rows.length === 1 ? rows[0] : null, error: rows.length > 1 ? new StoreError('multiple rows') : null };
        }
        return { data: rows[0], error: null };
      }
      if (query.singleMode === 'maybe') {
        return { data: rows.length === 1 ? pick(rows[0], query.cols) : null, error: null };
      }
      const data = query.cols === '*' ? rows.map((r) => ({ ...r })) : rows.map((r) => pick(r, query.cols));
      return { data, error: null };
    }

    if (op === 'insert') {
      const row = Array.isArray(query.rows) ? query.rows[0] : query.rows;
      switch (table) {
        case 'groups': {
          const g = {
            id: uid(), created_at: now(), ...row,
          };
          s.groups.push(g);
          // trigger: add_group_creator
          s.group_members.push({ group_id: g.id, user_id: row.created_by, joined_at: now() });
          this.touch();
          return { data: { ...g }, error: null };
        }
        case 'settlements': {
          // RLS with check: group member + created_by = me + status pending/confirmed
          if (!this.isMember(row.group_id, me)) return { data: null, error: new StoreError('row-level security violation') };
          if (row.created_by !== me) return { data: null, error: new StoreError('row-level security violation') };
          if (row.status && !['pending', 'confirmed'].includes(row.status)) {
            return { data: null, error: new StoreError('status must be pending or confirmed on insert') };
          }
          const st = {
            id: uid(), settled_at: now(), status: 'confirmed', verified_by: null, verified_at: null, ...row,
          };
          s.settlements.push(st);
          this.touch();
          return query.singleMode ? { data: { ...st }, error: null } : { data: null, error: null };
        }
        case 'group_invites': {
          if (!this.isMember(row.group_id, me)) return { data: null, error: new StoreError('row-level security violation') };
          if (row.created_by !== me) return { data: null, error: new StoreError('row-level security violation') };
          const inv = {
            code: crypto.randomBytes(4).toString('hex').toUpperCase(),
            uses: 0, ...row,
          };
          s.group_invites.push(inv);
          this.touch();
          return { data: { ...inv }, error: null };
        }
        case 'profiles': {
          if (row.id !== me) return { data: null, error: new StoreError('row-level security violation') };
          const p = { id: me, display_name: row.display_name || 'Member', email: row.email || '', avatar_color: '#4F46E5', created_at: now(), ...row };
          const existing = s.profiles.find((x) => x.id === me);
          if (existing) Object.assign(existing, p);
          else s.profiles.push(p);
          this.touch();
          return { data: { ...p }, error: null };
        }
        default:
          return { data: null, error: new StoreError(`insert on ${table} not supported by local db`) };
      }
    }

    if (op === 'update') {
      switch (table) {
        case 'groups': {
          // RLS using: created_by = me
          const rows = s.groups.filter((g) => g.created_by === me);
          const filtered = this.applyFilters(rows, query);
          if (filtered.length === 0) {
            if (query.singleMode) return { data: null, error: null };
            return { data: [], error: null };
          }
          for (const g of filtered) Object.assign(g, query.rows);
          this.touch();
          if (query.singleMode === 'single') return { data: { ...filtered[0] }, error: null };
          if (query.singleMode === 'maybe') return { data: filtered.length === 1 ? { ...filtered[0] } : null, error: null };
          return { data: filtered.map((g) => ({ ...g })), error: null };
        }
        case 'profiles': {
          const rows = s.profiles.filter((p) => p.id === me);
          const filtered = this.applyFilters(rows, query);
          for (const p of filtered) Object.assign(p, query.rows);
          this.touch();
          if (query.singleMode) return { data: filtered.length ? { ...filtered[0] } : null, error: null };
          return { data: filtered.map((p) => ({ ...p })), error: null };
        }
        default:
          // generic member-gated update
          const rows = this.visibleTable(table).filter((r) => true);
          const filtered = this.applyFilters(rows, query);
          for (const r of filtered) Object.assign(r, query.rows);
          this.touch();
          return { data: query.singleMode ? (filtered[0] ? { ...filtered[0] } : null) : filtered.map((r) => ({ ...r })), error: null };
      }
    }

    if (op === 'delete') {
      // supabase-js delete() always resolves data: null (no rows echoed back).
      switch (table) {
        case 'groups': {
          // RLS using: created_by = me
          const victim = s.groups.find((g) => g.created_by === me
            && g.id === (query.filters.find(([c]) => c === 'id') || [])[1]);
          if (victim) {
            s.groups = s.groups.filter((g) => g.id !== victim.id);
            s.group_members = s.group_members.filter((m) => m.group_id !== victim.id);
            const removedExpenses = new Set(s.expenses.filter((e) => e.group_id === victim.id).map((e) => e.id));
            s.expense_splits = s.expense_splits.filter((sp) => !removedExpenses.has(sp.expense_id));
            s.expenses = s.expenses.filter((e) => e.group_id !== victim.id);
            s.settlements = s.settlements.filter((x) => x.group_id !== victim.id);
            s.group_invites = s.group_invites.filter((i) => i.group_id !== victim.id);
            this.touch();
          }
          return { data: null, error: null };
        }
        case 'group_members': {
          const [gCol, groupId] = (query.filters.find(([c]) => c === 'group_id')) || [];
          const [uCol, userId] = (query.filters.find(([c]) => c === 'user_id')) || [];
          if (this.isMember(groupId, me)) {
            s.group_members = s.group_members.filter((m) => !(m.group_id === groupId && m.user_id === userId));
            this.touch();
          }
          return { data: null, error: null };
        }
        case 'expenses': {
          const [, id] = (query.filters.find(([c]) => c === 'id')) || [];
          if (id) {
            const exp = s.expenses.find((e) => e.id === id);
            if (exp && this.isMember(exp.group_id, me)) {
              s.expenses = s.expenses.filter((e) => e.id !== id);
              s.expense_splits = s.expense_splits.filter((sp) => sp.expense_id !== id);
              this.touch();
            }
          }
          return { data: null, error: null };
        }
        case 'settlements': {
          const [, id] = (query.filters.find(([c]) => c === 'id')) || [];
          if (id) {
            const st = s.settlements.find((x) => x.id === id);
            if (st && this.isMember(st.group_id, me)) {
              s.settlements = s.settlements.filter((x) => x.id !== id);
              this.touch();
            }
          }
          return { data: null, error: null };
        }
        case 'group_invites': {
          const [, code] = (query.filters.find(([c]) => c === 'code')) || [];
          if (code) {
            const inv = s.group_invites.find((i) => i.code === code);
            if (inv && this.isMember(inv.group_id, me)) {
              s.group_invites = s.group_invites.filter((i) => i.code !== code);
              this.touch();
            }
          }
          return { data: null, error: null };
        }
        default:
          return { data: null, error: new StoreError(`delete on ${table} not supported by local db`) };
      }
    }

    return { data: null, error: new StoreError(`unknown op ${op}`) };
  }

  // ---- RPCs (mirror the SECURITY DEFINER functions in schema.sql) ----
  async rpc(name, args = {}) {
    const s = this.store;
    const me = this.userId;

    if (name === 'create_expense' || name === 'update_expense') {
      const groupId = name === 'create_expense' ? args.p_group_id
        : (s.expenses.find((e) => e.id === args.p_expense_id) || {}).group_id;
      if (name === 'update_expense' && !groupId) {
        return { data: null, error: new StoreError('Expense not found or not a member of this group') };
      }
      if (!this.isMember(groupId, me)) return { data: null, error: new StoreError('Not a member of this group') };
      if (args.p_amount_cents == null || Number(args.p_amount_cents) <= 0) {
        return { data: null, error: new StoreError('Amount must be positive') };
      }
      const amount = Number(args.p_amount_cents);
      if (!this.isMember(groupId, args.p_paid_by)) {
        return { data: null, error: new StoreError('Payer must be a group member') };
      }
      const splits = args.p_splits;
      if (!Array.isArray(splits) || splits.length === 0) {
        return { data: null, error: new StoreError('At least one split is required') };
      }
      const seen = new Set();
      let total = 0;
      for (const sp of splits) {
        if (!this.isMember(groupId, sp.user_id)) {
          return { data: null, error: new StoreError('Split contains a non-member') };
        }
        if (seen.has(sp.user_id)) return { data: null, error: new StoreError('Duplicate split participant') };
        seen.add(sp.user_id);
        total += Number(sp.share_cents);
      }
      if (total !== amount) {
        return { data: null, error: new StoreError(`Split total (${total}) does not equal expense amount (${amount})`) };
      }

      if (name === 'create_expense') {
        const expense = {
          id: uid(),
          group_id: groupId,
          description: String(args.p_description || '').trim(),
          amount_cents: amount,
          currency: args.p_currency || 'USD',
          paid_by: args.p_paid_by,
          category: args.p_category || 'general',
          split_type: args.p_split_type || 'equal',
          expense_date: args.p_expense_date || now().slice(0, 10),
          created_by: me,
          created_at: now(),
          updated_at: now(),
        };
        s.expenses.push(expense);
        for (const sp of splits) {
          s.expense_splits.push({
            id: uid(),
            expense_id: expense.id,
            user_id: sp.user_id,
            share_cents: Number(sp.share_cents),
            percent: sp.percent ?? null,
          });
        }
        this.touch();
        return { data: expense.id, error: null };
      }

      const exp = s.expenses.find((e) => e.id === args.p_expense_id);
      Object.assign(exp, {
        description: String(args.p_description || '').trim(),
        amount_cents: amount,
        paid_by: args.p_paid_by,
        category: args.p_category || 'general',
        split_type: args.p_split_type || exp.split_type,
        expense_date: args.p_expense_date || exp.expense_date,
        updated_at: now(),
      });
      s.expense_splits = s.expense_splits.filter((sp) => sp.expense_id !== exp.id);
      for (const sp of splits) {
        s.expense_splits.push({
          id: uid(),
          expense_id: exp.id,
          user_id: sp.user_id,
          share_cents: Number(sp.share_cents),
          percent: sp.percent ?? null,
        });
      }
      this.touch();
      return { data: null, error: null };
    }

    if (name === 'join_group_by_code') {
      if (!me) return { data: null, error: new StoreError('Authentication required') };
      const code = String(args.p_code || '').trim().toUpperCase();
      const invite = s.group_invites.find((i) => i.code === code
        && (i.expires_at == null || new Date(i.expires_at) > new Date())
        && (i.max_uses == null || i.uses < i.max_uses));
      if (!invite) return { data: null, error: new StoreError('Invite code is invalid or expired') };
      const group = s.groups.find((g) => g.id === invite.group_id);
      if (!group) return { data: null, error: new StoreError('Group no longer exists') };
      const alreadyMember = s.group_members.some((m) => m.group_id === group.id && m.user_id === me);
      if (!alreadyMember) {
        s.group_members.push({ group_id: group.id, user_id: me, joined_at: now() });
        invite.uses += 1;
        this.touch();
      }
      return { data: group.id, error: null };
    }

    if (name === 'add_group_member') {
      if (!this.isMember(args.p_group_id, me)) {
        return { data: null, error: new StoreError('Not a member of this group') };
      }
      if (!s.profiles.some((p) => p.id === args.p_user_id)) {
        return { data: null, error: new StoreError('User does not exist') };
      }
      if (!s.group_members.some((m) => m.group_id === args.p_group_id && m.user_id === args.p_user_id)) {
        s.group_members.push({ group_id: args.p_group_id, user_id: args.p_user_id, joined_at: now() });
        this.touch();
      }
      return { data: null, error: null };
    }

    if (name === 'lookup_profile_by_email') {
      const email = String(args.p_email || '').trim().toLowerCase();
      const matches = s.profiles.filter((p) => p.email && p.email.toLowerCase() === email).slice(0, 1);
      return { data: matches, error: null };
    }

    if (name === 'respond_to_settlement') {
      if (args.p_action !== 'confirm' && args.p_action !== 'reject') {
        return { data: null, error: new StoreError('Action must be confirm or reject') };
      }
      const st = s.settlements.find((x) => x.id === args.p_settlement_id);
      if (!st) return { data: null, error: new StoreError('Settlement not found') };
      if (!this.isMember(st.group_id, me)) return { data: null, error: new StoreError('Not a member of this group') };
      if (st.to_user !== me) return { data: null, error: new StoreError('Only the receiver can respond to this settlement') };
      if (st.status !== 'pending') return { data: null, error: new StoreError('Settlement is no longer pending') };
      st.status = args.p_action === 'confirm' ? 'confirmed' : 'rejected';
      st.verified_by = me;
      st.verified_at = now();
      this.touch();
      return { data: { ...st }, error: null };
    }

    return { data: null, error: new StoreError(`Unknown rpc ${name}`) };
  }

  async executeRpc(name, args) {
    return this.rpc(name, args);
  }
}

/**
 * Persisted local database: JSON file holding users, tokens and all tables.
 *
 * File shape:
 * {
 *   version: 1,
 *   users: [{ id, display_name, email, created_at }],
 *   tokens: { "<token>": "<userId>" },
 *   db: <blankStore() tables>
 * }
 */
class LocalDb {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = { version: 1, users: [], tokens: {}, db: blankStore() };
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.db) this.data = parsed;
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`[local-db] could not read ${this.filePath}: ${err.message}`);
      // First run: keep the blank data.
    }
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 50);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  clientForUser(userId) {
    return new LocalClient(this.data.db, userId, { onMutate: () => this.scheduleSave() });
  }

  /** supabase-admin-shaped lookup: { user } or null. */
  async userForToken(token) {
    const userId = this.data.tokens[token];
    const user = userId ? this.data.users.find((u) => u.id === userId) : null;
    if (!user) return { data: { user: null }, error: { message: 'invalid token' } };
    return {
      data: {
        user: {
          id: user.id,
          email: user.email || `${user.display_name.toLowerCase().replace(/\s+/g, '.')}@local`,
          user_metadata: { display_name: user.display_name },
        },
      },
      error: null,
    };
  }

  clientForToken(token) {
    const userId = this.data.tokens[token];
    if (!userId) return null;
    return this.clientForUser(userId);
  }

  /**
   * Create (or reuse, by email) a local user and mint an access token.
   * Returns the Supabase-style payload the mobile app stores:
   * { user, session: { access_token, expires_in } }
   */
  localCreateUser({ display_name, email }) {
    const name = String(display_name || '').trim();
    const normalizedEmail = email ? String(email).trim().toLowerCase() : null;

    let user = null;
    if (normalizedEmail) {
      user = this.data.users.find((u) => u.email === normalizedEmail) || null;
    }
    if (!user) {
      const defaultName = normalizedEmail ? normalizedEmail.split('@')[0] : `Guest ${this.data.users.length + 1}`;
      user = {
        id: uid(),
        display_name: (name || defaultName).slice(0, 40),
        email: normalizedEmail,
        created_at: now(),
      };
      this.data.users.push(user);
      // Seed the profile row so /api/me and email-lookup work immediately.
      this.data.db.profiles.push({
        id: user.id,
        display_name: user.display_name,
        email: user.email || '',
        avatar_color: '#4F46E5',
        created_at: user.created_at,
      });
    }

    const token = `local-${crypto.randomBytes(24).toString('hex')}`;
    this.data.tokens[token] = user.id;
    this.flush();

    return {
      user: {
        id: user.id,
        email: user.email || `${user.display_name.toLowerCase().replace(/\s+/g, '.')}@local`,
        user_metadata: { display_name: user.display_name },
      },
      session: { access_token: token, expires_in: 60 * 60 * 24 * 365 },
    };
  }
}

module.exports = { blankStore, LocalClient, LocalDb };
