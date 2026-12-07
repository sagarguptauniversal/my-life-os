/* Local App Lock (PIN / Passcode) — protects open browser sessions when stepping away.
   Note: App Lock gates the UI only (IndexedDB non-Vault records remain unencrypted on disk; keep secrets in the Vault). */
import { S, STORES, DEFAULT_SETTINGS } from './state.js';
import { $, esc, lsGet, lsSet, lsDel, clone } from './core/utils.js';
import { ic, Brand } from './core/icons.js';
import { toast, confirmBox } from './core/ui.js';
import { DB, saveSettings } from './db.js';
import { Vault } from './vault.js';

const APP_LOCK_KEY = 'applock';
const LOCK_ITER = 100000;

const hooks = {
  onResetErase: null,
  onLockStateChange: null,
};

export function registerAppLockHooks(h) {
  Object.assign(hooks, h);
}

function b64(buf) {
  const a = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
  return btoa(s);
}

function unb64(t) {
  const s = atob(t), a = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
}

async function hashPin(pin, saltBytes) {
  const enc = new TextEncoder().encode(String(pin).normalize('NFKC'));
  if (window.crypto && crypto.subtle) {
    const base = await crypto.subtle.importKey('raw', enc, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: LOCK_ITER, hash: 'SHA-256' }, base, 256);
    return b64(bits);
  }
  // Fallback only if subtleCrypto is unavailable on insecure origins (still salted, non-blocking)
  const combined = new Uint8Array(saltBytes.length + enc.length);
  combined.set(saltBytes);
  combined.set(enc, saltBytes.length);
  let h = 2166136261;
  for (let i = 0; i < combined.length; i++) { h ^= combined[i]; h = Math.imul(h, 16777619); }
  return 'fnv:' + (h >>> 0).toString(16);
}

export const AppLock = {
  locked: false,
  lastActivity: Date.now(),
  fails: 0,
  blockedUntil: 0,
  wired: false,
  timer: null,

  cfg() { return lsGet(APP_LOCK_KEY, null); },
  enabled() { const c = AppLock.cfg(); return !!(c && c.hash && c.salt); },
  timeout() { const c = AppLock.cfg(); return c && [0, 1, 5, 15].includes(c.timeout) ? c.timeout : 5; },

  async setPasscode(pin, timeout = 5) {
    const clean = String(pin || '');
    if (clean.length < 4 || clean.length > 32) throw new Error('Passcode must be 4 to 32 characters.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await hashPin(clean, salt);
    lsSet(APP_LOCK_KEY, { v: 1, salt: b64(salt), hash, timeout });
    AppLock.fails = 0;
    AppLock.blockedUntil = 0;
    AppLock.touch();
    hooks.onLockStateChange && hooks.onLockStateChange();
  },

  setTimeoutMin(min) {
    const c = AppLock.cfg();
    if (!c) return;
    c.timeout = [0, 1, 5, 15].includes(min) ? min : 5;
    lsSet(APP_LOCK_KEY, c);
    AppLock.touch();
  },

  async verify(pin) {
    const c = AppLock.cfg();
    if (!c || !c.hash || !c.salt) return true;
    const wait = AppLock.blockedUntil - Date.now();
    if (wait > 0) throw Object.assign(new Error('wait'), { wait: Math.ceil(wait / 1000) });
    const h = await hashPin(pin, unb64(c.salt));
    if (h === c.hash) {
      AppLock.fails = 0;
      AppLock.blockedUntil = 0;
      AppLock.touch();
      return true;
    }
    AppLock.fails++;
    if (AppLock.fails >= 3) AppLock.blockedUntil = Date.now() + Math.min(2 ** (AppLock.fails - 3), 30) * 1000;
    throw Object.assign(new Error('bad'), { bad: true });
  },

  disable() {
    lsDel(APP_LOCK_KEY);
    AppLock.locked = false;
    AppLock.fails = 0;
    AppLock.blockedUntil = 0;
    AppLock.renderOverlay();
    hooks.onLockStateChange && hooks.onLockStateChange();
  },

  lock(reason) {
    if (!AppLock.enabled()) return;
    AppLock.locked = true;
    Vault.lock();
    AppLock.renderOverlay(reason);
    hooks.onLockStateChange && hooks.onLockStateChange();
  },

  async unlock(pin) {
    await AppLock.verify(pin);
    AppLock.locked = false;
    AppLock.renderOverlay();
    hooks.onLockStateChange && hooks.onLockStateChange();
  },

  touch() { AppLock.lastActivity = Date.now(); },

  tick() {
    if (!AppLock.enabled() || AppLock.locked) return;
    const m = AppLock.timeout();
    if (m > 0 && Date.now() - AppLock.lastActivity > m * 60000) {
      AppLock.lock(`Locked after ${m} min of inactivity`);
    }
  },

  init() {
    if (!AppLock.wired) {
      AppLock.wired = true;
      ['pointerdown', 'keydown', 'touchstart'].forEach(ev => window.addEventListener(ev, AppLock.touch, { passive: true, capture: true }));
      document.addEventListener('visibilitychange', () => { if (!document.hidden) AppLock.tick(); });
      AppLock.timer = setInterval(AppLock.tick, 5000);
    }
    if (AppLock.enabled()) {
      AppLock.locked = true;
      AppLock.renderOverlay();
    }
  },

  renderOverlay(reason = '') {
    let ov = $('#applock-overlay');
    if (!AppLock.locked) {
      if (ov) { ov.hidden = true; ov.innerHTML = ''; }
      const app = $('#app');
      if (app) app.removeAttribute('inert');
      return;
    }
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'applock-overlay';
      ov.className = 'applock-overlay';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      ov.setAttribute('aria-label', 'My Life OS is locked');
      document.body.appendChild(ov);
    }
    const app = $('#app');
    if (app) app.setAttribute('inert', '');
    ov.hidden = false;
    ov.innerHTML = `<div class="applock-card">
      <div class="badge-ic">${ic('lock')}</div>
      <div style="margin:0 auto">${Brand.logo(30)}</div>
      <div><h3 style="font-size:17px;margin-bottom:4px">App locked</h3><p class="muted" style="font-size:13px">${esc(reason || 'Enter your PIN / passcode to continue.')}</p></div>
      <form id="al-form" novalidate>
        <div class="field"><label for="al-pin">PIN / Passcode</label><input class="input" id="al-pin" type="password" inputmode="numeric" autocomplete="off" autofocus></div>
        <div class="errmsg" id="al-err" hidden></div>
        <button class="btn primary" type="submit">${ic('unlock')} Unlock</button>
      </form>
      <button class="btn ghost sm" type="button" data-al-forgot>Forgot PIN? Reset &amp; clear this device</button>
    </div>`;

    const form = $('#al-form', ov), inp = $('#al-pin', ov), err = $('#al-err', ov);
    form.onsubmit = async e => {
      e.preventDefault();
      err.hidden = true;
      if (!inp.value) { err.textContent = 'Enter your PIN / passcode.'; err.hidden = false; return; }
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        await AppLock.unlock(inp.value);
        inp.value = '';
      } catch (x) {
        err.textContent = x.wait ? `Too many attempts. Try again in ${x.wait} s.` : 'Incorrect PIN / passcode.';
        err.hidden = false;
        btn.disabled = false;
        inp.select();
      }
    };
    ov.querySelector('[data-al-forgot]').onclick = async () => {
      const ok = await confirmBox({
        title: 'Reset App Lock & erase local data?',
        message: 'To protect your privacy, forgetting your PIN requires clearing all local data on this device. Your cloud sync copy (if signed in) and any exported JSON backups are untouched.',
        okText: 'Erase local data & unlock',
        danger: true,
      });
      if (!ok) return;
      if (hooks.onResetErase) await hooks.onResetErase();
      else {
        for (const s of [...STORES, 'outbox']) { await DB.clear(s); if (S.data[s]) S.data[s] = []; }
        S.settings = clone(DEFAULT_SETTINGS);
        await saveSettings();
      }
      AppLock.disable();
      toast('App Lock removed and local device data cleared.', 'info');
    };
    setTimeout(() => inp && inp.focus(), 40);
  },
};
