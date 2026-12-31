# Splitr — your own personal Splitwise

A self-hosted expense-splitting app for Android. No subscription, no ads, you own the data.

Built as a full-stack personal project: secure multi-user auth, group expense tracking in integer cents, equal/exact/percent splits, and automatic debt simplification.

## Architecture

```
Android app (Expo / React Native)  ──JWT──▶  Express REST API (Node.js, Render)
        │                                              │
        └──────── Supabase Auth ───────────────────────┤
                                                       ▼
                                     Supabase Postgres + Row Level Security
```

- **Android app**: Expo SDK 58 / React Native (JS), React Navigation, SecureStore
- **Backend**: Node.js + Express, helmet, CORS, user-scoped Supabase client
- **Database + Auth**: Supabase Postgres with RLS, triggers, and atomic SQL RPCs
- **Cost**: **$0/month** on free tiers (details below)

## What it does

- Real multi-user accounts (email + password via Supabase Auth)
- Groups (roommates, trips, dinners) with invite codes or add-by-email
- Expenses in integer cents with **equal**, **exact**, or **percent** splits
- Automatic net balances and **simplified "who owes whom"** transfers
- Payment/settlement logging to clear debts
- Backend enforces membership with Supabase **RLS**; Postgres deferred trigger guarantees splits always sum to the expense amount

## Project layout

```
Splitr/
├── backend/
│   ├── sql/schema.sql       # Run once in Supabase SQL Editor (tables, RLS, triggers, RPCs)
│   ├── src/                 # Express API
│   ├── test/                # Unit tests for split & balance math (`npm test`)
│   ├── render.yaml          # Render free web service blueprint
│   └── Dockerfile           # For Oracle Always Free VPS / Railway / Fly.io
└── mobile/
    ├── src/                 # Expo React Native app
    ├── eas.json             # Free Android APK build profile
    └── .env.example         # Public app config
```

---

## Free hosting plan (researched Dec 2026)

| Component | Free provider | What you get | Catch |
|---|---|---|---|
| **Postgres + Auth** | **Supabase Free** | 500 MB DB, 50,000 MAU, 5 GB egress, unlimited API requests, 2 active projects | Pauses after **1 week of low activity** (a few requests/day keeps it alive; resume from dashboard); no automatic backups |
| **Express API** | **Render Free Web Service** | 750 instance hours/month, 512 MB RAM, HTTPS, auto-deploy from Git | Spins down after **15 min idle**, ~1 min cold start; 5 GB outbound bandwidth |
| **Android builds** | **Expo Free** | 15 Android APK builds/month | Low-priority build queue; for unlimited builds install Android Studio and build locally |

> **Important:** Do **not** use Render's Free Postgres for this app — Render free databases **expire 30 days after creation** (then 14-day grace before deletion). Supabase Free has no expiry, only inactivity pausing.

### Backup / redundancy (still $0)

Take occasional SQL dumps from Supabase Dashboard (or `pg_dump`) and store them locally or in a free GitHub private repo. Free Supabase projects have no automatic backups.

### Alternatives if you want zero sleep / no cold start

| Option | Free resources | Trade-off |
|---|---|---|
| **Oracle Cloud Always Free** (ARM VM) | 2 Arm cores, 12 GB RAM, 10 TB transfer, run API + Postgres in Docker forever | Requires card verification; idle VMs can be reclaimed; more setup |
| **Railway Free** | $5/month usage credits, 1 project / 3 services, Postgres included, no card required | Services sleep after 5–10 idle min; 0.5 GB RAM / 0.5 GB volume |
| **Neon Free** + Render API | 1 GB Postgres/project, 100 CU-hours/month, scale-to-zero | Separate Auth provider needed (Supabase Auth still easiest) |
| **Vercel Hobby / Cloudflare Workers** | Great for frontend or edge APIs | Express + `supabase-js` needs adaptation for edge runtime |

**Recommendation:** start with **Supabase Free + Render Free + Expo Free** (fully managed, ~15 minutes to deploy). Move the API to an Oracle Always Free VM later only if the ~1-minute Render wake-up bothers you.

---

## Step 1 — Supabase setup

1. Create a free project at [supabase.com](https://supabase.com/dashboard).
2. Go to **SQL Editor → New query**, paste the entire contents of `backend/sql/schema.sql`, and click **Run**.
3. Go to **Project Settings → API** and copy:
   - Project URL → `SUPABASE_URL`
   - `anon` / `publishable` key → `SUPABASE_ANON_KEY`
   - `service_role` / `secret` key → `SUPABASE_SERVICE_ROLE_KEY` (**server only!**)
4. (Optional) **Authentication → Providers → Email**: turn off "Confirm email" if you want instant sign-in for a private app, or keep it on and confirm via email.

## Step 2 — Run the backend locally

```bash
cd backend
cp .env.example .env        # fill in the three Supabase values
npm install
npm test                    # 23 automated tests: endpoints, split/balance math, live WebSocket
npm start                   # http://localhost:3000/health
```

**Hotspot/offline mode (no Supabase needed):**

```bash
SPLITR_MODE=local SPLITR_LOCAL_DB_PATH=./data/splitr-local.json npm start
```

Runs the whole API against a JSON file on the device (data persists across restarts).
See [Hotspot / offline mode](#hotspot--offline-modefree) below.

## Step 3 — Deploy the backend free on Render

1. Push this folder to a GitHub repository (private is fine).
2. At [render.com](https://dashboard.render.com/new/blueprint), connect the repo and select `backend/render.yaml`.
3. Add the three Supabase environment variables when prompted.
4. Render gives you `https://splitr-api.onrender.com` (or similar). Check `/health`.

*Alternative:* build `backend/Dockerfile` and run it on an Oracle Always Free VM behind Caddy/Nginx for an always-on API.

## Step 4 — Run / build the Android app

```bash
cd mobile
cp .env.example .env
# Edit .env with EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY, EXPO_PUBLIC_API_URL
npm install
npx expo start
```

- **Test instantly**: install **Expo Go** on Android and scan the QR code (same Wi-Fi).
- **Installable APK (free)**:
  ```bash
  npm install -g eas-cli
  eas login
  eas init                 # sets your Expo project ID in app.json

  # EAS ignores gitignored .env files, so store public config on EAS servers:
  eas env:create --name EXPO_PUBLIC_SUPABASE_URL --value "https://your-project.supabase.co" --environment preview --visibility plaintext
  eas env:create --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value "your-anon-key" --environment preview --visibility sensitive
  eas env:create --name EXPO_PUBLIC_API_URL --value "https://splitr-api.onrender.com" --environment preview --visibility plaintext

  npm run build:apk        # eas build --platform android --profile preview
  ```
  Download the APK from the Expo dashboard and install it on your phone. Repeat the `eas env:create` commands with `--environment production` (and `--force` to update) for the `production` profile.
- **Unlimited local builds**: `npx expo run:android` (requires Android Studio / JDK 17+).

> `EXPO_PUBLIC_*` values are embedded into the app at build time. If you change environment variables, rebuild the APK. Never put `SUPABASE_SERVICE_ROLE_KEY` in `mobile/.env` or EAS env vars — it is server-only.

### Automatic APK builds with GitHub Actions (no Expo queue)

`.github/workflows/build-apk.yml` builds a signed release APK on GitHub's free Ubuntu runners and attaches it to a GitHub Release whenever you push a `v*` tag (or run the workflow manually).

Set these three **variables** (not secrets — they are public config) in **GitHub repo → Settings → Secrets and variables → Actions → Variables**:

- `EXPO_PUBLIC_SUPABASE_URL`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY`
- `EXPO_PUBLIC_API_URL`

Then push a tag to build and publish:

```bash
git tag v1.0.1
git push origin v1.0.1
```

The workflow uses an ephemeral self-signed keystore each run, which is fine for sideloading. If you later publish to Google Play, keep a persistent keystore in GitHub Secrets instead.

Prebuilt APK: [latest release](https://github.com/deepak2332004/splitr/releases/latest).

## Step 5 — Using the app

1. Sign up on both phones/accounts.
2. Create a group → tap **Invite friends & manage group** → create an invite code (or add friend by email).
3. Friend enters the code in **Join code**.
4. Add expenses (equal / exact / percent). **Balances** tab shows the minimum number of payments to settle everyone.
5. Tap **Settle** to record a payment and watch the balance update.

## Security notes

- All API endpoints require a valid Supabase JWT (`Authorization: Bearer …`).
- The backend uses a **user-scoped Supabase client** for every query; Postgres RLS ensures you can only read/write groups you belong to.
- `service_role` key stays on the server only; its sole use is validating the caller's JWT.
- Expense creation/update happens in atomic `SECURITY DEFINER` RPCs that verify membership and split totals; a deferred Postgres constraint trigger is a second line of defense.
- CORS defaults to `*` for personal use; set `CORS_ORIGIN` to your exact origin if desired.

## Hotspot / offline mode (free)

Splitr can run **without the internet**: one phone (the "host") runs the backend in
local mode on a JSON file, and every other phone on the same Wi‑Fi hotspot talks
to it directly over the LAN.

### 1. Host device (Android with [Termux](https://termux.com) — iOS cannot run a server)

```bash
# install once
pkg install nodejs git
git clone https://github.com/X-Z0R0/splitr
cd splitr/backend && npm install

# run the server on port 3000 (data in ./data/splitr-local.json)
SPLITR_MODE=local SPLITR_LOCAL_DB_PATH=$PWD/data/splitr-local.json npm start
```

Start a personal hotspot on the host phone and note its Wi‑Fi IP
(`ip addr` in Termux — usually `192.168.43.1`). Keep the app in the foreground
(or `termux-wake-lock`) so Android doesn't freeze it.

### 2. Member devices

Point the app's **Host URL** field at `http://192.168.43.1:3000` (same hotspot),
pick a name, and sign in — the app calls `POST /api/auth/local-register` and
stores the returned access token. No Google account, no Supabase, no internet.

- Live updates over the hotspot: the same `/ws` WebSocket server runs in local
  mode, so expense/settlement toasts reach other members instantly.
- Invite codes, email-add, balances, settlement verification — everything works
  against the host's JSON file, with the same RLS-equivalent rules.

### 3. End of day

- The host's data lives in `backend/data/splitr-local.json` (auto-saved after
  every change, flushed on shutdown).
- To carry the group into the cloud, re-run the Supabase migration in the
  SQL editor and sync by re-adding the group/expenses in the cloud app, or
  export/import the JSON file between hosts.
