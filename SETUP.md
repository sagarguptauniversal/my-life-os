# My Life OS — Setup & Architecture Guide

## What's in the folder

My Life OS uses native ES modules (`<script type="module">`) and external CSS with **zero build step** (`npm run build` is not required). You can deploy the folder directly to any static host.

```
my-life-os/
├── index.html              ← minimal HTML shell (CSP + SRI, no inline scripts/styles)
├── css/
│   └── styles.css          ← all styles and light/dark theme tokens
├── vendor/
│   ├── chart.umd.js        ← self-hosted Chart.js v4.4.1
│   └── xlsx.full.min.js    ← self-hosted SheetJS v0.18.5
├── js/
│   ├── theme-boot.js       ← early theme paint + splash fallback
│   ├── state.js            ← shared app state and store constants
│   ├── db.js               ← IndexedDB wrapper (`my-life-os` v3) + CRUD
│   ├── backup.js           ← password-protected (AES-256-GCM) backup encryption/decryption
│   ├── vault.js            ← Web Crypto AES-256-GCM / PBKDF2 Vault
│   ├── applock.js          ← Local App Lock (salted PBKDF2 PIN/passcode)
│   ├── zk.js               ← Zero-Knowledge mode (AES-256-GCM encrypts all 11 non-Vault stores)
│   ├── sync.js             ← Supabase sync engine, 3-way merging, TOTP MFA
│   ├── modals.js           ← reusable create/edit modals (with split expenses & auto-categorization)
│   ├── quick.js            ← shared Quick Add actions (including Focus timer)
│   ├── demo.js             ← demo data generator & default list seeding
│   ├── pwa.js              ← service worker & install prompt
│   ├── app.js              ← router, shell, natural-language search/quick add, shortcuts, boot()
│   ├── core/               ← utils.js, icons.js, ui.js (with [[wiki-link]] rendering)
│   ├── domain/             ← finance.js, tasks.js, habits.js, goals.js, calendar.js, reminders.js, focus.js, study.js, insights.js, ai.js, nlp.js, csv-import.js, ics.js, backlinks.js
│   └── views/              ← registry.js + all 14 route views (incl. focus.js, study.js, ask.js) + review.js
├── sw.js                   ← service worker (precaches shell, CSS, JS modules, vendor, icons)
├── manifest.webmanifest    ← app name, colours, icons
├── _headers                ← strict CSP & security headers for Netlify / Cloudflare Pages
├── vercel.json             ← strict CSP & security headers for Vercel
├── icons/                  ← logo and app icons (see Branding below)
└── supabase.sql            ← run once in Supabase (not needed on the website)
```

> **Local preview:** Because native ES modules require HTTP(S) rather than `file://`, preview locally with any static file server such as `npx serve .` or `python -m http.server 8080`.

Cloud sync is optional. Without it, everything stays in this browser's IndexedDB. With it, IndexedDB is still the primary store (fast and offline-first), and your own Supabase project keeps a copy that syncs across your devices.

## 1. Create a free Supabase project

1. Sign up at <https://supabase.com> and click **New project**.
2. Choose a name (e.g. `my-life-os`), set a strong **database password** (you won't need it in the app), and pick the region closest to you (e.g. *Mumbai*).
3. Wait about 2 minutes for the project to finish setting up.

## 2. Run the SQL

1. In the dashboard, open **SQL Editor → New query**.
2. Paste the whole of `supabase.sql` and click **Run**. It is safe to run again.

The script creates:
- the `records` table
- an index on `(user_id, server_updated_at)`
- a `records_before_write()` trigger (with `SET search_path = ''`) that stamps `server_updated_at` and skips stale updates carrying an older `updated_at`
- Row Level Security policies so signed-in users can only read/write their own rows (`anon` has no access at all)

To check it worked, open **Table Editor → records**. The table should be there, labelled *RLS enabled*.

## 3. Auth settings

Under **Authentication** in the dashboard:

| Setting | Where | Value |
|---|---|---|
| Email provider | Authentication → Sign In / Providers → **Email** | Enabled (default). |
| Confirm email | Same page | **On** (recommended). |
| Site URL | Authentication → **URL Configuration** | The https address where you host the app, e.g. `https://yourname.github.io/my-life-os/` |
| Redirect URLs | Same page → *Add URL* | The same address again. Add `http://localhost:8080/**` too if you test locally. |
| MFA (optional) | Authentication → Multi-Factor | Enable **TOTP (App Authenticator)** if you want 2FA in Settings → Cloud sync. |

Confirmation emails and magic links use the PKCE flow, so open them **in the same browser** where you requested them.

## 4. Find the project URL and the anon / publishable key

Go to **Project Settings → Data API** (older dashboards: *Settings → API*) and copy:
- **Project URL**, e.g. `https://abcd1234.supabase.co`
- the **anon public** key (`eyJ…`) or **publishable** key (`sb_publishable_…`)

Never use the `service_role` / `sb_secret_…` key. The app refuses it.

In the app, go to **Settings → Cloud sync**, paste the URL and key, and click **Connect**. You can also use **Export config** / **Import config** to back up and restore your non-secret Supabase URL + anon key JSON after a device reset.

## 5. Host the folder on https (needed for install and offline)

Deploy the entire project folder (excluding `tools/` and `tests/` if desired):
- `index.html`, `sw.js`, `manifest.webmanifest`, `_headers`, `vercel.json`
- `css/`, `js/`, `vendor/`, `icons/`

**GitHub Pages:** Push to `main` and enable Pages from branch `main` / root. (`index.html` includes a `<meta http-equiv="Content-Security-Policy">` tag so CSP applies even on GitHub Pages.)

**Netlify / Cloudflare Pages:** Drag-and-drop or connect the repo. `_headers` automatically applies strict HTTP security headers (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-cache` on `sw.js`).

**Vercel:** Run `npx vercel` or import the repo. `vercel.json` automatically configures the same security headers.

## 6. Install it as an app (PWA)

- **Android / Chrome / Edge (desktop):** open the hosted URL, then go to **Settings → Install app → Install My Life OS** (or browser menu → *Install app*).
- **iPhone / iPad:** open in **Safari** → **Share** → **Add to Home Screen**.
- **Offline:** all app modules, CSS, icons, Chart.js, and SheetJS are precached in `sw.js` (`lifeos-shell-v3`) on first visit.
- **Updates:** deploy updated files and bump `VERSION` in `sw.js`. Open tabs offer a non-disruptive *"A new version of My Life OS is ready" → Reload* toast.

### Branding (logo and icons)

The My Life OS vector sprite lives in `index.html` (`#bk-sprite`) and is reused through `Brand` in `js/core/icons.js`. After changing any icon in `icons/` (regenerated with `tools/build.py`), bump `const VERSION` in `sw.js`.

## 7. Security features (App Lock, Vault, 2FA, CSP)

- **Local App Lock (PIN / Passcode):** Enable in **Settings → Local App Lock**. Stores a PBKDF2-SHA-256 salted hash (100,000 iterations) in `localStorage` and locks the app UI on reload, after inactivity (1/5/15 min), or via the sidebar lock button. Forgetting the PIN clears local device data to prevent unauthorized bypass (cloud data and exported backups remain safe). Note: non-Vault IndexedDB data stays unencrypted on disk; keep secrets in the Vault.
- **The Vault (passwords & private notes):** Encrypted in-browser with AES-256-GCM and PBKDF2-SHA-256 (600,000 iterations, random salt) before saving. Bound with AAD (`kid|id`). Vault cloud sync is **off by default** and uploads ciphertext only; Settings warns clearly if a local Vault is not synced.
- **Two-Factor Authentication (TOTP MFA):** When signed in to Supabase, enroll an authenticator app under **Settings → Cloud sync → Two-factor authentication**.
- **CSP & SRI:** Zero inline `<script>` or `<style>` blocks in `index.html`. Chart.js and SheetJS are self-hosted in `vendor/` with SRI hashes; `supabase-js` loads from jsDelivr with a pinned `sha384` SRI hash.

## 8. Sync, Backups & Reliability

- **Pending outbox indicator:** The top-bar sync chip displays a badge whenever local edits are waiting in the outbox, and closing the tab (`beforeunload`), signing out, or disconnecting warns if unsynced edits are still pending.
- **Conflict resolution:** Scalar edits use last-write-wins (`updatedAt`). Concurrent offline edits to `habits.log`, `tasks.subtasks`, `goals.milestones`/`updates`, `lists.items`, and `savings.contributions` perform a 3-way merge using the pre-edit outbox snapshot so edits from both devices are preserved.
- **30-day backup reminder & encrypted backups:** If you haven't exported a JSON backup in 30+ days, a reminder appears on the Dashboard and in Notifications. **Settings → Export full backup** supports password-protected encrypted backups (`*.enc.json`, AES-256-GCM + 600,000-round PBKDF2-SHA-256) safe for cloud drives, as well as plain JSON backups.
- **Recurring transactions:** In Finance, transactions can repeat Daily, Weekly, Monthly, or Yearly (with optional end date). Due occurrences are materialized automatically with deterministic IDs so multi-device sync never duplicates them.

## Troubleshooting

| Message | Fix |
|---|---|
| *the cloud table isn't set up* | Run `supabase.sql` (step 2). |
| *permission denied by Row Level Security* | Re-run `supabase.sql`, then sign out and sign in again. |
| *your session expired or the key is wrong* | Check the key in Settings → Cloud sync, then sign in again. |
| *can't reach Supabase* | Check your connection, or resume a paused project. It retries automatically. |
| *could not load the Supabase library* | jsDelivr is blocked or unreachable on this network. The app keeps working locally. |
| Confirmation link opens the wrong site | Fix Site URL / Redirect URLs (step 3). |
