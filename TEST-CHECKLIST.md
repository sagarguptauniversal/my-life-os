# My Life OS — Test Checklist

## Automated Suites (Modular Refactor & Hardening)

Run static/browser tests from `tests/`:
- `tests/modular-test.js` — verifies modular file layout, zero inline `<script>`/`<style>`/`onclick`, valid SRI hashes on `vendor/` and `supabase-js`, strict CSP headers in `index.html`, `_headers`, and `vercel.json`, `sw.js` precache completeness, Local App Lock (set/lock/unlock/wrong-PIN/forgot-reset), password-protected encrypted full JSON backup & restore, recurring transactions generation & no-duplicate behavior, 3-way conflict merging (`habits.log` & `tasks.subtasks`), 30-day backup reminder, outbox pending indicator, and Sync Config export/import.
- `tests/brand-test.js` — icon/logo resolution, light & dark modes, desktop (1280px) & phone (390px) layout checks.
- `tests/opening-test.js` — opening balance & savings pot overflow warnings, mobile layout.
- `tests/vault-test.js` — AES-256-GCM encryption at rest, AAD tamper rejection, auto-lock, password change, mobile layout.
- `tests/pwa-test.js` — manifest validity, installability, service worker registration, offline precache of all CSS/JS/vendor modules, SW update flow (`v3` → `v4` bump test).
- `tests/e2e.js`, `tests/vault-sync-test.js`, `tests/rls-test.js` — full two-browser Supabase sync, Vault sync, and Postgres RLS checks (require local Supabase gateway + PostgREST + GoTrue stack).

## Manual Post-Deploy Checklist

- [ ] Install from **Settings → Install app** on Android/desktop, or **Share → Add to Home Screen** on iPhone
- [ ] Turn on airplane mode and reopen the installed app: all modules, charts, and IndexedDB data load offline
- [ ] Verify strict CSP headers are active in DevTools → Network (`_headers` on Netlify/CF Pages or `vercel.json` on Vercel)
- [ ] Test Local App Lock in Settings: set PIN, reload page, unlock with PIN
- [ ] Test TOTP 2FA in Settings → Cloud sync (when Supabase MFA is enabled)
- [ ] Export a JSON backup and a Sync Config JSON and store them safely
