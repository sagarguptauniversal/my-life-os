/* Settings view: Profile, Appearance, App Lock, Regional, Backup/Restore, Cloud Sync, PWA. */
import { S, STORES, DEFAULT_SETTINGS } from '../state.js';
import { $, esc, D, sum, clone, lsSet, fmtCache, CURRENCIES, money, nowMs, listTimezones, getClockOffset } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal, confirmBox, exportModal } from '../core/ui.js';
import { DB, saveSettings, byId, nextTs, setSnapshot, clearSnapshots } from '../db.js';
import { F } from '../domain/finance.js';
import { backupReminderDue } from '../domain/reminders.js';
import { openOpeningBalance } from '../modals.js';
import { customizeDashboard } from './dashboard.js';
import { exportTransactions } from './finance.js';
import { Vault } from '../vault.js';
import { buildBackupPayload, encryptBackup, decryptBackup, isEncryptedBackup } from '../backup.js';
import { AppLock } from '../applock.js';
import { ZK } from '../zk.js';
import { AI_PROVIDERS, PRIVACY_TIERS, aiCfg, getAIKeys, setAIKey, clearAllAIKeys, testAIConnection, effectivePrivacyTier } from '../domain/ai.js';
import { Sync } from '../sync.js';
import { PWA } from '../pwa.js';
import { hasDemo, loadDemo, removeDemo, ensureDefaultLists } from '../demo.js';
import { VIEWS, go, refresh } from './registry.js';

const hooks = { applyTheme: null, applyShell: null };
export function registerSettingsHooks(h) { Object.assign(hooks, h); }

export function exportBackup() {
  const canEncrypt = Vault.supported();
  const payload = buildBackupPayload();
  let mode = canEncrypt ? 'enc' : 'plain';
  openModal({
    title: 'Export full backup',
    size: 'sm',
    body: `<form id="bk-form" class="stack" style="gap:14px" novalidate>
      <div class="field">
        <label>Backup format</label>
        <div class="seg" id="bk-mode">
          <button type="button" class="${mode === 'enc' ? 'on' : ''}" data-v="enc" ${canEncrypt ? '' : 'disabled'}>Encrypted (recommended)</button>
          <button type="button" class="${mode === 'plain' ? 'on' : ''}" data-v="plain">Plain JSON</button>
        </div>
        <div class="hint" id="bk-hint"></div>
      </div>
      <div id="bk-pw-fields" class="stack" style="gap:12px" ${mode === 'enc' ? '' : 'hidden'}>
        <div class="field"><label for="bk-pw">Backup password (min 8 chars)</label><input class="input" type="password" id="bk-pw" autocomplete="new-password"><div class="vt-meter"><i></i></div><div class="hint" id="bk-pw-lbl"></div></div>
        <div class="field"><label for="bk-pw2">Repeat backup password</label><input class="input" type="password" id="bk-pw2" autocomplete="new-password"></div>
      </div>
      <div class="errmsg" id="bk-err" hidden></div>
      <button type="submit" hidden></button>
    </form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-bk-go>${ic('download')} Export</button>`,
    onMount: (el, m) => {
      const pwFields = $('#bk-pw-fields', el), hint = $('#bk-hint', el), err = $('#bk-err', el);
      const pw = $('#bk-pw', el), pw2 = $('#bk-pw2', el), meter = el.querySelector('.vt-meter'), lbl = $('#bk-pw-lbl', el);
      const goBtn = el.querySelector('[data-bk-go]');

      const syncMode = () => {
        el.querySelectorAll('#bk-mode button').forEach(b => b.classList.toggle('on', b.dataset.v === mode));
        pwFields.hidden = mode !== 'enc';
        hint.textContent = mode === 'enc'
          ? 'Encrypts all data and settings with AES-256-GCM (600,000 PBKDF2 rounds). Safe for cloud drives. There is no password recovery.'
          : (canEncrypt ? 'Unencrypted JSON (Vault items remain encrypted). Store only in a private location.' : 'Encrypted backups require https or localhost. Exporting plain JSON.');
        err.hidden = true;
      };
      el.querySelectorAll('#bk-mode button').forEach(b => b.onclick = () => { if (!b.disabled) { mode = b.dataset.v; syncMode(); if (mode === 'enc') pw.focus(); } });
      pw.addEventListener('input', () => {
        const v = pw.value, r = Vault.rate(v);
        meter.firstElementChild.style.width = v ? r.pct + '%' : '0';
        meter.firstElementChild.style.background = `var(--${r.cls})`;
        lbl.textContent = v ? r.label : '';
        lbl.className = 'hint ' + (v ? r.cls : '');
      });
      syncMode();

      const run = async () => {
        err.hidden = true;
        const fail = t => { err.textContent = t; err.hidden = false; };
        let content, filename, title;
        if (mode === 'enc') {
          if (pw.value.length < 8) return fail('Backup password must be at least 8 characters.');
          if (pw.value !== pw2.value) return fail("The two passwords don't match.");
          goBtn.disabled = true;
          goBtn.textContent = 'Encrypting…';
          try {
            content = await encryptBackup(payload, pw.value);
            filename = `my-life-os-backup-${D.today()}.enc.json`;
            title = 'Encrypted full backup';
          } catch (e) {
            fail(e.message || 'Could not encrypt backup.');
            goBtn.disabled = false;
            goBtn.innerHTML = `${ic('download')} Export`;
            return;
          }
        } else {
          content = JSON.stringify(payload, null, 1);
          filename = `my-life-os-backup-${D.today()}.json`;
          title = 'Full backup';
        }
        S.settings.lastBackup = nowMs();
        S.settings.backupDismissedAt = 0;
        await saveSettings();
        m.close();
        refresh();
        exportModal(title, filename, content, 'application/json');
      };

      goBtn.onclick = run;
      el.querySelector('#bk-form').onsubmit = e => { e.preventDefault(); run(); };
    },
  });
}

export function restoreBackup() {
  openModal({
    title: 'Restore from backup',
    size: 'lg',
    body: `<p class="muted">Choose a backup file (plain or encrypted) exported from My Life OS, or paste its contents.</p>
      <input type="file" accept=".json,application/json" id="rs-file" class="input" style="padding:6px">
      <textarea class="input code-out" id="rs-text" placeholder="…or paste backup JSON here" style="min-height:140px"></textarea>
      <div class="field" id="rs-pw-wrap" hidden>
        <label for="rs-pw">Backup password</label>
        <input class="input" type="password" id="rs-pw" autocomplete="off" placeholder="Enter the password used to encrypt this backup">
        <div class="hint">This backup is encrypted. Enter its password to decrypt and restore.</div>
      </div>
      <div class="field"><label>How to restore</label><div class="seg" id="rs-mode"><button class="on" data-v="merge">Merge with current data</button><button data-v="replace">Replace everything</button></div><div class="hint">Merge keeps your current records and adds or updates ones from the backup. Replace deletes current data first.</div></div>
      <div class="errmsg" id="rs-err" hidden></div>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-go>Restore</button>`,
    onMount: (el, m) => {
      let mode = 'merge';
      const txt = $('#rs-text', el), pwWrap = $('#rs-pw-wrap', el), pwInp = $('#rs-pw', el), err = $('#rs-err', el), goBtn = el.querySelector('[data-go]');
      const checkEncryptedHint = () => {
        try {
          const parsed = JSON.parse(txt.value);
          pwWrap.hidden = !isEncryptedBackup(parsed);
        } catch {
          pwWrap.hidden = true;
        }
      };
      el.querySelectorAll('#rs-mode button').forEach(b => b.onclick = () => { mode = b.dataset.v; el.querySelectorAll('#rs-mode button').forEach(x => x.classList.toggle('on', x === b)); });
      $('#rs-file', el).onchange = e => { const f = e.target.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => { txt.value = r.result; checkEncryptedHint(); if (!pwWrap.hidden) pwInp.focus(); }; r.readAsText(f); };
      txt.addEventListener('input', checkEncryptedHint);

      goBtn.onclick = async () => {
        err.hidden = true;
        let obj;
        try { obj = JSON.parse(txt.value); } catch { err.textContent = "That isn't valid JSON. Choose the file again or paste the full backup."; err.hidden = false; return; }
        if (isEncryptedBackup(obj)) {
          pwWrap.hidden = false;
          if (!pwInp.value) { err.textContent = 'Enter the password to decrypt this backup.'; err.hidden = false; pwInp.focus(); return; }
          goBtn.disabled = true;
          goBtn.textContent = 'Decrypting…';
          try { obj = await decryptBackup(obj, pwInp.value); }
          catch (e) {
            err.textContent = e.message || 'Could not decrypt backup.';
            err.hidden = false;
            goBtn.disabled = false;
            goBtn.textContent = 'Restore';
            pwInp.select();
            return;
          }
          goBtn.disabled = false;
          goBtn.textContent = 'Restore';
        }
        if (!obj || obj.app !== 'my-life-os' || !obj.data) { err.textContent = "This doesn't look like a My Life OS backup."; err.hidden = false; return; }
        if (mode === 'replace' && !(await confirmBox({ title: 'Replace all data?', message: 'Everything currently saved will be deleted and replaced with the backup.', okText: 'Replace' }))) return;
        try {
          await Sync.whenIdle();
          let vaultSkipped = false;
          for (const s of STORES.filter(x => x !== 'meta')) {
            if (s === 'vault') {
              const bh = (Array.isArray(obj.data.vault) ? obj.data.vault : []).find(x => x && x.id === 'header'), lh = byId('vault', 'header');
              if (mode === 'merge' && bh && lh && bh.kid !== lh.kid) { vaultSkipped = true; continue; }
              if (mode === 'replace') Vault.lock();
            }
            const arr = (Array.isArray(obj.data[s]) ? obj.data[s].filter(x => x && x.id) : []).map(x => ({ ...x, updatedAt: nextTs(x.updatedAt) }));
            if (mode === 'replace') {
              const keep = new Set(arr.map(x => x.id));
              const gone = S.data[s].filter(x => !keep.has(x.id));
              await DB.clear(s);
              clearSnapshots(s);
              S.data[s] = [];
              for (const r of gone) await Sync.track(s, r.id, 'del', r);
            }
            if (arr.length) { await DB.putMany(s, arr); arr.forEach(r => setSnapshot(s, r)); for (const r of arr) await Sync.track(s, r.id, 'put'); }
            const map = new Map(S.data[s].map(x => [x.id, x]));
            arr.forEach(x => map.set(x.id, x));
            S.data[s] = [...map.values()];
          }
          if (obj.settings) {
            S.settings = Object.assign(clone(DEFAULT_SETTINGS), mode === 'merge' ? S.settings : {}, obj.settings, { id: 'settings', notified: S.settings.notified || {}, onboarded: true });
            await saveSettings();
          }
          for (const k in fmtCache) delete fmtCache[k];
          m.close();
          hooks.applyTheme && hooks.applyTheme();
          hooks.applyShell && hooks.applyShell();
          refresh();
          toast(vaultSkipped ? 'Backup restored. Its Vault was skipped because this device already has a different one. Use Replace to switch.' : 'Backup restored', vaultSkipped ? 'warn' : 'good');
        } catch (e) { console.error(e); err.textContent = 'Restore failed while writing to storage.'; err.hidden = false; }
      };
    },
  });
}

export async function performDeviceErase({ scope = 'device' } = {}) {
  const signedIn = !!Sync.user;
  if (signedIn && scope === 'cloud') {
    await Sync.eraseCloud();
  }
  if (scope === 'device') {
    if (signedIn) await Sync.signOut({ quiet: true });
    Sync.forgetDevice();
  }
  Vault.lock();
  for (const s of [...STORES, 'outbox']) { await DB.clear(s); if (S.data[s]) S.data[s] = []; }
  const keepDevice = Sync.deviceFields(S.settings);
  S.settings = Object.assign(clone(DEFAULT_SETTINGS), { sidebarCollapsed: keepDevice.sidebarCollapsed });
  Sync.settingsBaseline(true);
  lsSet('listsSeeded', false);
  await saveSettings();
  await ensureDefaultLists();
  hooks.applyTheme && hooks.applyTheme();
  hooks.applyShell && hooks.applyShell();
}

export function eraseAll() {
  const signedIn = !!Sync.user;
  openModal({
    title: 'Erase all data?',
    size: 'sm',
    body: `<p class="muted">This deletes every transaction, task, habit, goal, note, journal entry, event, list and setting${signedIn ? '' : ' in this browser'}. Export a backup first if you might need it.</p>
      ${signedIn ? `<div class="field"><label>What to erase</label><div class="seg" id="er-scope"><button class="on" data-v="device">This device only</button><button data-v="cloud">This device and the cloud</button></div><div class="hint" id="er-hint"></div></div>` : ''}
      <div class="field"><label for="er-c">Type DELETE to confirm</label><input class="input" id="er-c" autocomplete="off"></div><div class="errmsg" id="er-err" hidden></div>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn danger solid" data-er disabled>Erase everything</button>`,
    onMount: (el, m) => {
      const b = el.querySelector('[data-er]');
      let scope = 'device';
      const hint = () => {
        const h = $('#er-hint', el);
        if (h) h.textContent = scope === 'device' ? "Your cloud copy is kept. This device is signed out of cloud sync, so the data isn't downloaded again straight away." : 'Deletes the cloud copy too. Your other devices remove the data the next time they sync.';
      };
      el.querySelectorAll('#er-scope button').forEach(x => x.onclick = () => { scope = x.dataset.v; el.querySelectorAll('#er-scope button').forEach(y => y.classList.toggle('on', y === x)); hint(); });
      hint();
      $('#er-c', el).oninput = e => b.disabled = e.target.value.trim() !== 'DELETE';
      b.onclick = async () => {
        b.disabled = true;
        await Sync.whenIdle();
        if (signedIn && scope === 'cloud') {
          try { await Sync.eraseCloud(); }
          catch (e) { const er = $('#er-err', el); er.textContent = 'Could not erase the cloud copy: ' + Sync.describeError(e) + '. Nothing was deleted.'; er.hidden = false; b.disabled = false; return; }
        }
        await performDeviceErase({ scope: 'device' }); // cloud already erased above if scope === 'cloud'
        m.close();
        go('home');
        refresh();
        toast(signedIn && scope === 'cloud' ? 'All data erased on this device and in the cloud' : 'All data erased on this device');
        if (signedIn && scope === 'cloud') Sync.request('erase');
      };
    },
  });
}

function openSetAppLock(isChange = false) {
  openModal({
    title: isChange ? 'Change App Lock PIN' : 'Enable Local App Lock',
    size: 'sm',
    body: `<form id="al-setup" class="stack" style="gap:12px" novalidate>
      <p class="muted" style="font-size:13px">Locks the app screen with a PIN / passcode on reload or after inactivity. Note: App Lock protects the open UI; keep sensitive secrets in the encrypted Vault.</p>
      ${isChange ? `<div class="field"><label for="al-old">Current PIN / passcode</label><input class="input" id="al-old" type="password" inputmode="numeric" autocomplete="off"></div>` : ''}
      <div class="field"><label for="al-new">New PIN / passcode (4–32 chars)</label><input class="input" id="al-new" type="password" inputmode="numeric" autocomplete="off"></div>
      <div class="field"><label for="al-rep">Repeat PIN / passcode</label><input class="input" id="al-rep" type="password" inputmode="numeric" autocomplete="off"></div>
      <div class="field"><label for="al-to">Auto-lock after</label><select class="input" id="al-to">${[[0, 'Only on reload / manual lock'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes']].map(([v, l]) => `<option value="${v}" ${AppLock.timeout() === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="errmsg" id="al-setup-err" hidden></div><button type="submit" hidden></button>
    </form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-al-save>${ic('lock')} Save PIN</button>`,
    onMount: (el, m) => {
      const err = $('#al-setup-err', el), btn = el.querySelector('[data-al-save]');
      const savePin = async () => {
        err.hidden = true;
        const fail = t => { err.textContent = t; err.hidden = false; };
        if (isChange) {
          try { await AppLock.verify($('#al-old', el).value); }
          catch (x) { return fail(x.wait ? `Too many attempts. Try again in ${x.wait} s.` : 'Current PIN is incorrect.'); }
        }
        const a = $('#al-new', el).value, b = $('#al-rep', el).value, to = +$('#al-to', el).value;
        if (a.length < 4 || a.length > 32) return fail('PIN / passcode must be 4 to 32 characters.');
        if (a !== b) return fail("The two PINs don't match.");
        btn.disabled = true;
        try {
          await AppLock.setPasscode(a, to);
          m.close();
          refresh();
          toast(isChange ? 'App Lock PIN updated' : 'Local App Lock enabled');
        } catch (e) { fail(e.message); btn.disabled = false; }
      };
      btn.onclick = savePin;
      el.querySelector('#al-setup').onsubmit = e => { e.preventDefault(); savePin(); };
    },
  });
}

function openZKModal(mode = 'setup') {
  const title = mode === 'setup' ? 'Enable Zero-Knowledge Encryption' : mode === 'change' ? 'Change Encryption Passphrase' : 'Turn Off Zero-Knowledge Encryption';
  openModal({
    title,
    size: 'sm',
    body: `<form id="zk-set-f" class="stack" style="gap:12px" novalidate>
      <p class="muted" style="font-size:13px">${mode === 'setup' ? 'All transactions, tasks, habits, goals, notes, journal, calendar events, and lists will be encrypted locally with AES-256-GCM. If you forget this passphrase, data cannot be recovered.' : mode === 'change' ? 'Re-encrypts every record with a new passphrase.' : 'Enter your current passphrase to decrypt and store all records in plaintext IndexedDB.'}</p>
      ${mode !== 'setup' ? `<div class="field"><label for="zk-old">Current passphrase</label><input class="input" id="zk-old" type="password" autocomplete="current-password"></div>` : ''}
      ${mode !== 'disable' ? `<div class="field"><label for="zk-new">${mode === 'change' ? 'New passphrase' : 'Passphrase'} (10+ chars)</label><input class="input" id="zk-new" type="password" autocomplete="new-password"><div class="vt-meter"><i id="zk-m"></i></div><div class="hint" id="zk-mh"></div></div>
      <div class="field"><label for="zk-rep">Repeat passphrase</label><input class="input" id="zk-rep" type="password" autocomplete="new-password"></div>` : ''}
      <div class="errmsg" id="zk-set-err" hidden></div><button type="submit" hidden></button>
    </form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn ${mode === 'disable' ? 'danger' : 'primary'}" data-zk-go>${ic(mode === 'disable' ? 'unlock' : 'shield')} ${mode === 'setup' ? 'Encrypt workspace' : mode === 'change' ? 'Update passphrase' : 'Turn off encryption'}</button>`,
    onMount: (el, m) => {
      const err = $('#zk-set-err', el), btn = el.querySelector('[data-zk-go]');
      const npw = $('#zk-new', el);
      if (npw) npw.oninput = () => {
        const r = Vault.rate(npw.value);
        $('#zk-m', el).style.width = `${r.pct}%`;
        $('#zk-m', el).style.background = `var(--${r.lvl === 'good' ? 'good' : r.lvl === 'warn' ? 'warn' : 'bad'})`;
        $('#zk-mh', el).textContent = npw.value ? `${r.label}${r.hint ? ' — ' + r.hint : ''}` : '';
        $('#zk-mh', el).className = `hint ${r.lvl}`;
      };
      const run = async () => {
        err.hidden = true;
        const fail = t => { err.textContent = t; err.hidden = false; };
        if (mode === 'setup' || mode === 'change') {
          const a = npw.value, b = $('#zk-rep', el).value;
          const p = Vault.problem(a);
          if (p) return fail(p);
          if (a !== b) return fail("The two passphrases don't match.");
        }
        btn.disabled = true;
        try {
          if (mode === 'setup') {
            await ZK.setup(npw.value);
            toast('Zero-Knowledge encryption enabled — all stores encrypted', 'good');
          } else if (mode === 'change') {
            await ZK.changePassphrase($('#zk-old', el).value, npw.value);
            toast('Zero-Knowledge passphrase updated', 'good');
          } else {
            await ZK.disable($('#zk-old', el).value);
            toast('Zero-Knowledge encryption turned off', 'info');
          }
          m.close();
          refresh();
        } catch (x) {
          fail(x.bad ? 'Incorrect passphrase.' : (x.message || 'Could not complete operation.'));
          btn.disabled = false;
        }
      };
      btn.onclick = run;
      el.querySelector('#zk-set-f').onsubmit = e => { e.preventDefault(); run(); };
    },
  });
}

VIEWS.prefs = {
  title: 'Settings',
  icon: 'sliders',
  render(el) {
    const s = S.settings;
    const counts = STORES.filter(x => x !== 'meta').map(x => [x, S.data[x].length]);
    const totalRecords = sum(counts, c => c[1]);
    const catBlock = (key, label) => `<div class="field"><label>${label}</label><div class="cat-chips">${s[key].map((c, i) => `<span class="cat-chip">${esc(c)}<button data-rmcat="${key}:${i}" aria-label="Remove ${esc(c)}">${ic('x')}</button></span>`).join('')}</div><form class="row nowrap" data-addcat="${key}" style="margin-top:6px;max-width:360px"><input class="input sm" placeholder="Add ${label.toLowerCase().replace(/s$/, '')}"><button class="btn sm">Add</button></form></div>`;
    const notif = !('Notification' in window) ? 'unsupported' : Notification.permission;
    const alOn = AppLock.enabled();
    const zkOn = ZK.enabled();
    const curAI = aiCfg();
    const aiKeys = getAIKeys();
    const aiProv = AI_PROVIDERS[curAI.provider] || AI_PROVIDERS.none;
    const effTier = effectivePrivacyTier(curAI);
    const allCatOpts = [...new Set([...s.expenseCats, ...s.incomeCats])];
    const daysSinceBk = s.lastBackup ? Math.floor((nowMs() - s.lastBackup) / 864e5) : null;
    const tzs = listTimezones();
    const curTz = s.timezone || 'auto';
    const offSec = Math.round(getClockOffset() / 1000);

    el.innerHTML = `<div class="page-head"><div><h2>Settings</h2><p>Personalise My Life OS and manage your data.</p></div></div>
      <div class="card set-card">
        <div class="set-sec"><div><h3>Profile</h3><p>Used in your greeting.</p></div><div class="stack" style="max-width:420px"><div class="field"><label for="s-name">Your name</label><input class="input" id="s-name" value="${esc(s.name)}" placeholder="Your name"></div></div></div>
        <div class="set-sec"><div><h3>Appearance</h3><p>Theme and layout.</p></div><div class="stack"><div class="field"><label>Theme</label><div class="seg" style="max-width:360px">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => `<button class="${s.theme === k ? 'on' : ''}" data-theme-set="${k}">${l}</button>`).join('')}</div></div><label class="row nowrap" style="gap:10px"><button class="switch ${s.sidebarCollapsed ? 'on' : ''}" role="switch" aria-checked="${!!s.sidebarCollapsed}" data-collapse-set aria-label="Compact sidebar"></button>Compact sidebar (icons only)</label></div></div>
        <div class="set-sec"><div><h3>Local App Lock</h3><p>Protect this browser session with a PIN / passcode.</p></div><div class="stack" style="gap:12px;max-width:560px">
          <div class="row"><span class="pill ${alOn ? 'good' : ''}"><span class="dot"></span>${alOn ? 'App Lock enabled' : 'App Lock off'}</span>${alOn ? `<button class="btn sm" data-al-locknow>${ic('lock')} Lock now</button><button class="btn sm" data-al-chg>Change PIN</button><button class="btn sm danger" data-al-off>Turn off</button>` : `<button class="btn sm primary" data-al-on>${ic('lock')} Set PIN / passcode</button>`}</div>
          ${alOn ? `<div class="field" style="max-width:260px"><label for="al-timeout">Auto-lock timeout</label><select class="input sm" id="al-timeout">${[[0, 'Only on reload / manual lock'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes']].map(([v, l]) => `<option value="${v}" ${AppLock.timeout() === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>` : ''}
          <p class="muted" style="font-size:12.5px">App Lock prevents casual access to the app UI when your browser is left open. To encrypt all records at rest in IndexedDB and Supabase, enable Zero-Knowledge Encryption below.</p>
        </div></div>
        <div class="set-sec" id="zk-sec"><div><h3>Zero-Knowledge Encryption</h3><p>Encrypt all non-Vault stores locally before writing to IndexedDB or syncing.</p></div><div class="stack" style="gap:12px;max-width:560px">
          <div class="row"><span class="pill ${zkOn ? 'good' : ''}"><span class="dot"></span>${zkOn ? 'Zero-Knowledge Active' : 'Zero-Knowledge Off'}</span>${zkOn ? `<button class="btn sm" data-zk-locknow>${ic('lock')} Lock workspace</button><button class="btn sm" data-zk-chg>Change passphrase</button><button class="btn sm danger" data-zk-off>Turn off</button>` : `<button class="btn sm primary" data-zk-on ${ZK.supported() ? '' : 'disabled'}>${ic('shield')} Enable Zero-Knowledge</button>`}</div>
          <p class="muted" style="font-size:12.5px">Protects Transactions, Budgets, Debts, Savings, Tasks, Habits, Goals, Notes, Journal, Events, and Lists with AES-256-GCM (PBKDF2 600,000 rounds). The encrypted Vault continues using its own master password.</p>
        </div></div>
        <div class="set-sec"><div><h3>Regional</h3><p>Currency, dates, calendar and time zone.</p></div><div class="stack" style="gap:10px;max-width:600px"><div class="frow"><div class="field"><label for="s-cur">Currency</label><select class="input" id="s-cur">${Object.entries(CURRENCIES).map(([c, [sym]]) => `<option value="${c}" ${c === s.currency ? 'selected' : ''}>${c} (${sym})</option>`).join('')}</select></div><div class="field"><label for="s-df">Date format</label><select class="input" id="s-df">${['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'D MMM YYYY'].map(f => `<option ${f === s.dateFormat ? 'selected' : ''}>${f}</option>`).join('')}</select></div><div class="field"><label for="s-ws">First day of week</label><select class="input" id="s-ws">${[[1, 'Monday'], [0, 'Sunday'], [6, 'Saturday']].map(([v, l]) => `<option value="${v}" ${+s.weekStart === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div><div class="field" style="max-width:340px"><label for="s-tz">Time zone (synced across devices)</label><select class="input" id="s-tz"><option value="auto" ${curTz === 'auto' ? 'selected' : ''}>Auto (device time zone)</option>${tzs.map(z => `<option value="${esc(z)}" ${curTz === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select><div class="hint">${offSec ? `Server clock offset calibrated (${offSec > 0 ? '+' : ''}${offSec}s vs device clock).` : 'Record sync timestamps always use UTC; pick a fixed time zone here if your devices use different system time zones.'}</div></div></div></div>
        <div class="set-sec"><div><h3>Opening balance</h3><p>The money you had when you started using My Life OS.</p></div><div class="row"><div style="flex:1;min-width:min(200px, 100%)">${F.opening() ? `<b>${money(F.opening())}</b> <span class="muted">as of ${esc(D.fmt(s.openingDate))}</span>` : '<span class="muted">Not set. Your balance counts only the transactions you add.</span>'}</div><button class="btn" data-opening>${F.opening() ? 'Edit' : 'Set opening balance'}</button></div></div>
        <div class="set-sec"><div><h3>Categories &amp; rules</h3><p>Removing a category keeps existing records unchanged.</p></div><div class="stack" style="gap:18px">${catBlock('expenseCats', 'Expense categories')}${catBlock('incomeCats', 'Income categories')}${catBlock('methods', 'Payment methods')}${catBlock('taskCats', 'Task categories')}${catBlock('noteFolders', 'Note folders')}
          <div class="field"><label>Auto-categorization rules (CSV import &amp; quick add)</label>
            <div class="cat-chips">${(s.catRules || []).length ? (s.catRules || []).map((r, i) => `<span class="cat-chip">${esc(r.keyword)} → ${esc(r.category)} (${esc(r.type || 'expense')})<button type="button" data-rmrule="${i}" aria-label="Remove rule">${ic('x')}</button></span>`).join('') : '<span class="muted" style="font-size:12.5px">Built-in rules are active (swiggy, uber, netflix, salary, etc.). Add custom keywords below.</span>'}</div>
            <form class="row" data-addrule style="margin-top:8px;gap:6px;max-width:520px">
              <input class="input sm" id="rule-kw" placeholder="Keyword (e.g. metro)" style="flex:1 1 150px">
              <select class="input sm" id="rule-cat" style="flex:1 1 130px">${allCatOpts.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
              <select class="input sm" id="rule-type" style="width:110px"><option value="expense">Expense</option><option value="income">Income</option></select>
              <button class="btn sm">Add rule</button>
            </form>
          </div>
        </div></div>
        <div class="set-sec"><div><h3>Dashboard</h3><p>Choose and order widgets.</p></div><div><button class="btn" data-cust>${ic('sliders')} Customize dashboard</button></div></div>
        <div class="set-sec"><div><h3>Reminders</h3><p>How task and event reminders work.</p></div><div class="stack" style="max-width:560px"><p style="font-size:13.5px">Reminders appear as in-app alerts and in the bell menu <b>while My Life OS is open in a browser tab</b>. There is no server, so nothing can notify you when the app is closed.</p><div class="row"><span class="pill ${notif === 'granted' ? 'good' : notif === 'denied' ? 'bad' : ''}">Browser notifications: ${notif === 'granted' ? 'On' : notif === 'denied' ? 'Blocked' : notif === 'unsupported' ? 'Not available here' : 'Off'}</span>${notif === 'default' ? '<button class="btn sm" data-notif>Turn on browser notifications</button>' : ''}</div>${notif === 'denied' || notif === 'unsupported' ? '<p class="muted" style="font-size:12.5px">This view doesn\'t allow system notifications. In-app reminders still work.</p>' : ''}</div></div>
        <div class="set-sec" id="pwa-sec"><div><h3>Install app</h3><p>Add My Life OS to your home screen or desktop. It opens in its own window and works offline.</p></div><div class="stack" id="pwa-body" style="gap:12px"></div></div>
        <div class="set-sec" id="ai-sec"><div><h3>AI Assistant &amp; Privacy ("Ask my OS")</h3><p>Free-only providers (no paid APIs or billing). Keys stay on this device only and never sync.</p></div><div class="stack" style="gap:12px;max-width:600px">
          <div class="frow">
            <div class="field"><label for="ai-prov">AI provider</label><select class="input sm" id="ai-prov">${Object.values(AI_PROVIDERS).map(p => `<option value="${esc(p.id)}" ${curAI.provider === p.id ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></div>
            <div class="field"><label for="ai-tier">Privacy tier (active: ${esc(PRIVACY_TIERS[effTier].short)})</label><select class="input sm" id="ai-tier">${Object.values(PRIVACY_TIERS).map(t => `<option value="${esc(t.id)}" ${curAI.privacyTier === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select></div>
          </div>
          <p class="muted" style="font-size:12.5px">${esc(aiProv.limits)}<br><b>Privacy:</b> ${esc(aiProv.privacyNote)} ${esc(PRIVACY_TIERS[effTier].desc)}</p>
          ${curAI.provider === 'ollama' ? `<div class="frow"><div class="field"><label for="ai-ol-url">Local Ollama URL</label><input class="input sm" id="ai-ol-url" value="${esc(curAI.ollamaUrl)}" placeholder="http://127.0.0.1:11434"></div><div class="field"><label for="ai-ol-mod">Ollama model</label><input class="input sm" id="ai-ol-mod" value="${esc(curAI.ollamaModel)}" placeholder="llama3.2"></div></div>` : ''}
          ${aiProv.needsKey ? `<div class="frow"><div class="field"><label for="ai-key">${esc(aiProv.label)} API Key (device only)</label><input class="input sm" id="ai-key" type="password" autocomplete="off" value="${esc(aiKeys[curAI.provider] || '')}" placeholder="${esc(aiProv.keyPlaceholder || '')}"></div><div class="field"><label for="ai-cmod">Free-tier model ID</label><input class="input sm" id="ai-cmod" list="ai-mod-list" value="${esc(curAI.provider === 'gemini' ? curAI.geminiModel : curAI.provider === 'groq' ? curAI.groqModel : curAI.openrouterModel)}"><datalist id="ai-mod-list">${(curAI.provider === 'gemini'
            ? ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']
            : curAI.provider === 'groq'
              ? ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant']
              : ['meta-llama/llama-3.3-70b-instruct:free', 'google/gemma-3-27b-it:free']).map(m => `<option value="${esc(m)}"></option>`).join('')}</datalist></div></div>
          <label class="row nowrap" style="gap:8px;font-size:12.5px"><input type="checkbox" id="ai-cfull" ${curAI.cloudFullConsent ? 'checked' : ''} style="accent-color:var(--accent)">Allow "Full Workspace" tier with this cloud provider (free tiers may log prompts; defaults to Redacted otherwise)</label>` : ''}
          <div class="row" style="gap:8px"><button type="button" class="btn sm" id="ai-test">${ic('zap')} Test connection</button><button type="button" class="btn sm" id="ai-open">${ic('bot')} Open Ask my OS</button>${Object.values(aiKeys).some(Boolean) ? `<button type="button" class="btn sm ghost danger" id="ai-clrk">Clear stored API keys</button>` : ''}</div>
          <div id="ai-test-res" style="font-size:12.5px" aria-live="polite" hidden></div>
        </div></div>
        <div class="set-sec" id="sync-sec"><div><h3>Cloud sync</h3><p>Optional. Keep a copy in your own Supabase project and sync it across devices. The app keeps working offline either way.</p></div><div class="stack" id="sync-body" style="gap:16px"></div></div>
        <div class="set-sec"><div><h3>Your data</h3><p>Stored privately in this browser.</p></div><div class="stack" style="gap:16px">
          <div class="banner ${DB.ok ? '' : 'bad'}" style="margin:0">${ic(DB.ok ? 'database' : 'alert')}<span>${DB.ok ? `<b>${totalRecords}</b> records saved in this browser's IndexedDB. ${Sync.user ? `Cloud sync is on (${esc(Sync.user.email || '')}), so changes are also copied to your Supabase project.` : 'Data stays on this device and is not synced.'} Clearing site data or using another browser/device means starting empty, so <b>back up regularly</b>.` : 'Browser storage is unavailable here (private mode or blocked). Changes will be lost when you close the tab. Export a backup before leaving.'}</span></div>
          <div class="row"><button class="btn primary" data-backup>${ic('download')} Export full backup (JSON)</button><button class="btn" data-restore>${ic('upload')} Restore from backup</button><button class="btn" data-csvtx>${ic('download')} Transactions CSV / Excel</button></div>
          ${s.lastBackup ? `<p class="${backupReminderDue() ? 'warn' : 'muted'}" style="font-size:12.5px">Last backup exported ${new Date(s.lastBackup).toLocaleString()} (${daysSinceBk} day${daysSinceBk === 1 ? '' : 's'} ago)${daysSinceBk >= 30 ? ' — 30-day backup due.' : ''}</p>` : '<p class="warn" style="font-size:12.5px">You haven\'t exported a backup yet.</p>'}
          <div class="row" style="padding-top:12px;border-top:1px solid var(--border)"><div style="flex:1;min-width:min(220px, 100%)"><b>Demo data</b><p class="muted" style="font-size:12.5px">Sample records to explore features. Each is marked as demo and can be removed without touching your own data.</p></div>${hasDemo() ? '<button class="btn" data-rmdemo>Remove demo data</button>' : '<button class="btn" data-demo>Load demo data</button>'}</div>
          <div class="row" style="padding-top:12px;border-top:1px solid var(--border)"><div style="flex:1;min-width:min(220px, 100%)"><b class="bad">Erase everything</b><p class="muted" style="font-size:12.5px">Permanently delete all records and settings from this browser.</p></div><button class="btn danger" data-erase>${ic('trash')} Erase all data</button></div>
        </div></div>
        <div class="set-sec"><div><h3>Shortcuts</h3><p>Move faster with the keyboard.</p></div><div class="table-wrap"><table class="tbl" style="max-width:420px"><tbody>${[['N', 'Quick add menu'], ['/ or Ctrl K', 'Search everything'], ['G then D/F/T/H', 'Go to Dashboard / Finance / Tasks / Habits'], ['Esc', 'Close dialogs']].map(([k, l]) => `<tr><td><span class="tag num">${k}</span></td><td>${l}</td></tr>`).join('')}</tbody></table></div></div>
      </div>`;

    const set = async (k, v) => { S.settings[k] = v; for (const x in fmtCache) delete fmtCache[x]; await saveSettings(); };
    $('#s-name', el).onchange = async e => { await set('name', e.target.value.trim()); toast('Name saved'); };
    el.querySelectorAll('[data-theme-set]').forEach(b => b.onclick = async () => { await set('theme', b.dataset.themeSet); hooks.applyTheme && hooks.applyTheme(); refresh(); });
    el.querySelector('[data-collapse-set]').onclick = async () => { await set('sidebarCollapsed', !s.sidebarCollapsed); hooks.applyShell && hooks.applyShell(); refresh(); };
    $('#s-cur', el).onchange = async e => { await set('currency', e.target.value); refresh(); toast('Currency updated'); };
    $('#s-df', el).onchange = async e => { await set('dateFormat', e.target.value); refresh(); };
    $('#s-ws', el).onchange = async e => { await set('weekStart', +e.target.value); refresh(); };
    $('#s-tz', el).onchange = async e => { await set('timezone', e.target.value); refresh(); toast('Time zone updated'); };
    el.querySelectorAll('[data-rmcat]').forEach(b => b.onclick = async () => { const [k, i] = b.dataset.rmcat.split(':'); if (s[k].length <= 1) return toast('Keep at least one.', 'warn'); s[k].splice(+i, 1); await saveSettings(); refresh(); });
    el.querySelectorAll('[data-addcat]').forEach(f => f.onsubmit = async e => { e.preventDefault(); const v = f.querySelector('input').value.trim(); const k = f.dataset.addcat; if (!v) return; if (s[k].some(x => x.toLowerCase() === v.toLowerCase())) return toast('That already exists.', 'warn'); s[k].push(v); await saveSettings(); refresh(); });
    el.querySelectorAll('[data-rmrule]').forEach(b => b.onclick = async () => {
      s.catRules = (s.catRules || []).filter((_, i) => i !== +b.dataset.rmrule);
      await saveSettings();
      refresh();
    });
    const addRuleForm = el.querySelector('[data-addrule]');
    if (addRuleForm) addRuleForm.onsubmit = async e => {
      e.preventDefault();
      const kw = $('#rule-kw', addRuleForm).value.trim().toLowerCase();
      if (!kw) return;
      const category = $('#rule-cat', addRuleForm).value;
      const type = $('#rule-type', addRuleForm).value;
      s.catRules = (s.catRules || []).filter(r => r.keyword.toLowerCase() !== kw || r.type !== type);
      s.catRules.push({ keyword: kw, category, type });
      await saveSettings();
      toast('Rule added');
      refresh();
    };
    el.querySelector('[data-cust]').onclick = customizeDashboard;

    // App Lock controls
    const alOnBtn = el.querySelector('[data-al-on]'); if (alOnBtn) alOnBtn.onclick = () => openSetAppLock(false);
    const alChgBtn = el.querySelector('[data-al-chg]'); if (alChgBtn) alChgBtn.onclick = () => openSetAppLock(true);
    const alLockNow = el.querySelector('[data-al-locknow]'); if (alLockNow) alLockNow.onclick = () => AppLock.lock('Locked manually');
    const alOffBtn = el.querySelector('[data-al-off]');
    if (alOffBtn) alOffBtn.onclick = () => {
      openModal({
        title: 'Turn off App Lock?',
        size: 'sm',
        body: `<form id="al-off-f" class="stack" style="gap:10px" novalidate><p class="muted">Enter your current PIN / passcode to disable Local App Lock.</p><div class="field"><label for="al-off-pin">Current PIN / passcode</label><input class="input" id="al-off-pin" type="password" inputmode="numeric" autofocus></div><div class="errmsg" id="al-off-err" hidden></div><button type="submit" hidden></button></form>`,
        footer: `<button class="btn" data-close>Cancel</button><button class="btn danger" data-off-ok>Turn off</button>`,
        onMount: (mel, mm) => {
          const err = $('#al-off-err', mel), okBtn = mel.querySelector('[data-off-ok]');
          const run = async () => {
            err.hidden = true;
            try {
              await AppLock.verify($('#al-off-pin', mel).value);
              AppLock.disable();
              mm.close();
              refresh();
              toast('Local App Lock disabled', 'info');
            } catch (x) {
              err.textContent = x.wait ? `Too many attempts. Try again in ${x.wait} s.` : 'Incorrect PIN / passcode.';
              err.hidden = false;
            }
          };
          okBtn.onclick = run;
          mel.querySelector('#al-off-f').onsubmit = e => { e.preventDefault(); run(); };
        },
      });
    };
    const alTo = $('#al-timeout', el);
    if (alTo) alTo.onchange = e => { AppLock.setTimeoutMin(+e.target.value); toast('Auto-lock timeout updated'); };

    const zkOnBtn = el.querySelector('[data-zk-on]'); if (zkOnBtn) zkOnBtn.onclick = () => openZKModal('setup');
    const zkChgBtn = el.querySelector('[data-zk-chg]'); if (zkChgBtn) zkChgBtn.onclick = () => openZKModal('change');
    const zkOffBtn = el.querySelector('[data-zk-off]'); if (zkOffBtn) zkOffBtn.onclick = () => openZKModal('disable');
    const zkLockBtn = el.querySelector('[data-zk-locknow]'); if (zkLockBtn) zkLockBtn.onclick = () => ZK.lock('Workspace encrypted & locked');

    // AI & Privacy settings
    const saveAI = async patch => { S.settings.ai = Object.assign(aiCfg(), patch); await saveSettings(); };
    const modKey = prov => prov === 'gemini' ? 'geminiModel' : prov === 'groq' ? 'groqModel' : 'openrouterModel';
    const flushAIInputs = async () => {
      const p = aiCfg().provider;
      const keyInp = $('#ai-key', el);
      if (keyInp && AI_PROVIDERS[p]?.needsKey) setAIKey(p, keyInp.value);
      const patch = {};
      const mInp = $('#ai-cmod', el); if (mInp && mInp.value.trim()) patch[modKey(p)] = mInp.value.trim();
      const ou = $('#ai-ol-url', el); if (ou && ou.value.trim()) patch.ollamaUrl = ou.value.trim();
      const om = $('#ai-ol-mod', el); if (om && om.value.trim()) patch.ollamaModel = om.value.trim();
      if (Object.keys(patch).length) await saveAI(patch);
    };
    $('#ai-prov', el).onchange = async e => { await flushAIInputs(); await saveAI({ provider: e.target.value }); refresh(); };
    $('#ai-tier', el).onchange = async e => { await saveAI({ privacyTier: e.target.value }); refresh(); };
    const olUrl = $('#ai-ol-url', el); if (olUrl) olUrl.onchange = e => saveAI({ ollamaUrl: e.target.value.trim() }).then(() => toast('Ollama URL saved'));
    const olMod = $('#ai-ol-mod', el); if (olMod) olMod.onchange = e => saveAI({ ollamaModel: e.target.value.trim() }).then(() => toast('Ollama model saved'));
    const aiKeyInp = $('#ai-key', el);
    if (aiKeyInp) {
      aiKeyInp.oninput = e => setAIKey(curAI.provider, e.target.value);
      aiKeyInp.onchange = e => { setAIKey(curAI.provider, e.target.value); toast('Key saved locally on this device only'); };
    }
    const aiModInp = $('#ai-cmod', el);
    if (aiModInp) aiModInp.onchange = e => { saveAI({ [modKey(curAI.provider)]: e.target.value.trim() }).then(() => toast('Model saved')); };
    const cFull = $('#ai-cfull', el); if (cFull) cFull.onchange = e => saveAI({ cloudFullConsent: e.target.checked }).then(() => refresh());
    $('#ai-open', el).onclick = async () => { await flushAIInputs(); go('ask'); };
    $('#ai-test', el).onclick = async () => {
      const btn = $('#ai-test', el);
      const box = $('#ai-test-res', el);
      btn.disabled = true;
      if (box) { box.hidden = false; box.className = 'muted'; box.textContent = 'Testing connection…'; }
      try {
        await flushAIInputs();
        const r = await testAIConnection();
        if (box) { box.className = 'good'; box.textContent = r.msg; }
        toast(r.msg, 'good');
      } catch (err) {
        const msg = err.message || 'Connection test failed';
        if (box) { box.className = 'bad'; box.textContent = msg; }
        toast(msg, 'bad');
      } finally {
        btn.disabled = false;
      }
    };
    const clrk = $('#ai-clrk', el);
    if (clrk) clrk.onclick = () => { clearAllAIKeys(); toast('Device AI keys cleared', 'info'); refresh(); };

    const nb = el.querySelector('[data-notif]');
    if (nb) nb.onclick = async () => { try { const p = await Notification.requestPermission(); toast(p === 'granted' ? 'Browser notifications on' : 'Notifications were not allowed', p === 'granted' ? 'good' : 'warn'); } catch { toast('Notifications are not available here', 'warn'); } refresh(); };
    el.querySelector('[data-backup]').onclick = exportBackup;
    el.querySelector('[data-restore]').onclick = restoreBackup;
    el.querySelector('[data-csvtx]').onclick = () => exportTransactions(S.data.tx);
    const ld = el.querySelector('[data-demo]'); if (ld) ld.onclick = loadDemo;
    const rd = el.querySelector('[data-rmdemo]'); if (rd) rd.onclick = removeDemo;
    el.querySelector('[data-erase]').onclick = eraseAll;
    el.querySelectorAll('[data-opening]').forEach(b => b.onclick = openOpeningBalance);
    Sync.renderSettings($('#sync-body', el));
    PWA.renderSettings($('#pwa-body', el));
  },
};
