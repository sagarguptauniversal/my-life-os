# My Life OS — Test Checklist

## Automated Suites (Modular Refactor & Hardening)

Run static/browser tests from `tests/`:
- `tests/modular-test.js` — verifies modular file layout, zero inline `<script>`/`<style>`/`onclick`, valid SRI hashes on `vendor/` and `supabase-js`, strict CSP headers in `index.html`, `_headers`, and `vercel.json`, `sw.js` precache completeness, Local App Lock (set/lock/unlock/wrong-PIN/forgot-reset), password-protected encrypted full JSON backup & restore, recurring transactions generation & no-duplicate behavior, 3-way conflict merging (`habits.log` & `tasks.subtasks`), 30-day backup reminder, outbox pending indicator, Sync Config export/import, Weekly/Monthly Review Wizard, Pomodoro Focus Studio, Auto-Categorization & CSV Bank Import, Natural-Language Quick Add, Wiki-Style `[[Backlinks]]`, `.ics` Calendar Import/Export & Split Expenses, Zero-Knowledge Client-Side Encryption, all 6 Study OS subsystems (Focus/Calibrate, Memory/Flashcards, Mistakes/Debug/Pattern Radar, Planner/Readiness, Thinking Tutor Hint/Teach-back/Quiz, Skills/Builds/Resume/Review), and Ask my OS cross-module insights + privacy-tier secret scrubbing.
- `tests/brand-test.js` — icon/logo resolution, light & dark modes, desktop (1280px) & phone (390px) layout checks.
- `tests/opening-test.js` — opening balance & savings pot overflow warnings, mobile layout.
- `tests/vault-test.js` — AES-256-GCM encryption at rest, AAD tamper rejection, auto-lock, password change, mobile layout.
- `tests/pwa-test.js` — manifest validity, installability, service worker registration, offline precache of all CSS/JS/vendor modules, SW update flow (`v5` → `v6` bump test).
- `tests/mobile-test.js` — responsive layout & UX checks across `320px`, `360px`, `390px`, `414px`, `768px`, and `900px` viewports plus desktop-mobile resize transitions (all routes/sub-tabs, topbar, search dropdown, notification panel, mobile Notes folder/Unfiled/edit/back flows, Records & Vault, modals, toast vs FAB, and App Lock).
- `tests/e2e.js`, `tests/vault-sync-test.js`, `tests/rls-test.js` — full two-browser Supabase sync, Vault sync, and Postgres RLS checks (require local Supabase gateway + PostgREST + GoTrue stack).

## Manual Post-Deploy Checklist

- [ ] Install from **Settings → Install app** on Android/desktop, or **Share → Add to Home Screen** on iPhone
- [ ] Turn on airplane mode and reopen the installed app: all modules, charts, and IndexedDB data load offline
- [ ] Verify strict CSP headers are active in DevTools → Network (`_headers` on Netlify/CF Pages or `vercel.json` on Vercel)
- [ ] Test Local App Lock in Settings: set PIN, reload page, unlock with PIN
- [ ] Test TOTP 2FA in Settings → Cloud sync (when Supabase MFA is enabled)
- [ ] Export a JSON backup and a Sync Config JSON and store them safely
