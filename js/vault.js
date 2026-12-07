/* Web Crypto Vault (AES-256-GCM + PBKDF2-SHA-256, 600,000 rounds). */
import { S } from './state.js';
import { uid, lsGet } from './core/utils.js';
import { toast } from './core/ui.js';
import { DB, save, removeItem, byId, nextTs } from './db.js';

export const VAULT_ITER = 600000;
export const VAULT_CATS = ['Login', 'Bank & cards', 'Wi-Fi / device', 'Private note', 'Other'];
const VAULT_WEAK = ['password', 'password1', 'qwertyuiop', '1234567890', 'iloveyou12', 'letmein123', 'admin12345', 'welcome123'];

const hooks = {
  syncTrack: null,
  refresh: null,
};

export function registerVaultHooks(h) {
  Object.assign(hooks, h);
}

export const Vault = {
  key: null,
  kid: '',
  last: 0,
  fails: 0,
  blockedUntil: 0,
  modals: new Set(),
  q: '',
  rtok: 0,
  timer: null,
  wired: false,

  b64(buf) {
    const a = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
    return btoa(s);
  },
  unb64(t) {
    const s = atob(t), a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  },
  rand(n) { return crypto.getRandomValues(new Uint8Array(n)); },
  int(n) {
    const lim = Math.floor(0x100000000 / n) * n, b = new Uint32Array(1);
    do crypto.getRandomValues(b); while (b[0] >= lim);
    return b[0] % n;
  },
  supported() { return !!(window.crypto && crypto.subtle && window.isSecureContext !== false); },
  header() { return byId('vault', 'header'); },
  items() { return S.data.vault.filter(x => x.id !== 'header'); },
  unlocked() { return !!Vault.key; },
  autolock() { const v = lsGet('vault:autolock', 5); return [0, 1, 5, 15].includes(v) ? v : 5; },

  async derive(pw, salt, iter) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pw).normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  },
  aad(kid, id) { return new TextEncoder().encode(kid + '|' + id); },
  async seal(key, kid, id, obj) {
    const iv = Vault.rand(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Vault.aad(kid, id) }, key, new TextEncoder().encode(JSON.stringify(obj)));
    return { iv: Vault.b64(iv), ct: Vault.b64(ct) };
  },
  async open(key, kid, id, rec) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Vault.unb64(rec.iv), additionalData: Vault.aad(kid, id) }, key, Vault.unb64(rec.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  },
  read(rec) { return Vault.open(Vault.key, Vault.kid, rec.id, rec); },
  async put(existing, payload) {
    const rec = existing ? { ...existing } : { id: uid() };
    const s = await Vault.seal(Vault.key, Vault.kid, rec.id, payload);
    Object.assign(rec, { kid: Vault.kid, iv: s.iv, ct: s.ct });
    return save('vault', rec, { silent: true });
  },

  bits(pw) {
    let pool = 0;
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/\d/.test(pw)) pool += 10;
    if (/[^A-Za-z0-9]/.test(pw)) pool += 32;
    return pool ? Math.round(pw.length * Math.log2(pool)) : 0;
  },
  rate(pw) {
    const b = Vault.bits(pw);
    return b >= 70 ? { pct: 100, label: 'Strong', cls: 'good' } : b >= 50 ? { pct: 66, label: 'Fair', cls: 'warn' } : { pct: 30, label: 'Weak', cls: 'bad' };
  },
  problem(pw) {
    if (pw.length < 10) return 'Use at least 10 characters. A passphrase of 4 or more random words works well.';
    if (VAULT_WEAK.includes(pw.toLowerCase()) || /^(.)\1+$/.test(pw)) return 'That password is too easy to guess.';
    return '';
  },
  gen(len = 20, o = {}) {
    const on = k => o[k] !== false;
    const sets = [
      on('lower') && 'abcdefghijkmnopqrstuvwxyz',
      on('upper') && 'ABCDEFGHJKLMNPQRSTUVWXYZ',
      on('digits') && '23456789',
      on('symbols') && '!@#$%^&*-_=+?',
    ].filter(Boolean);
    const all = sets.join(''), pick = s => s[Vault.int(s.length)];
    len = Math.min(64, Math.max(8, Math.round(len) || 20));
    const out = sets.map(pick);
    while (out.length < len) out.push(pick(all));
    for (let i = out.length - 1; i > 0; i--) {
      const j = Vault.int(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out.join('');
  },

  async create(pw) {
    const salt = Vault.rand(16), kid = Vault.b64(Vault.rand(6));
    const key = await Vault.derive(pw, salt, VAULT_ITER);
    const chk = await Vault.seal(key, kid, 'header', { v: 1, t: 'lifeos-vault' });
    await save('vault', { id: 'header', v: 1, salt: Vault.b64(salt), iter: VAULT_ITER, kid, ...chk }, { silent: true });
    Vault.key = key;
    Vault.kid = kid;
    Vault.touch();
  },
  async unlock(pw) {
    const h = Vault.header();
    if (!h) throw Object.assign(new Error('no vault'), { none: true });
    const wait = Vault.blockedUntil - Date.now();
    if (wait > 0) throw Object.assign(new Error('wait'), { wait: Math.ceil(wait / 1000) });
    try {
      const key = await Vault.derive(pw, Vault.unb64(h.salt), h.iter || VAULT_ITER);
      await Vault.open(key, h.kid, 'header', h);
      Vault.key = key;
      Vault.kid = h.kid;
      Vault.fails = 0;
      Vault.touch();
    } catch {
      Vault.fails++;
      if (Vault.fails >= 3) Vault.blockedUntil = Date.now() + Math.min(2 ** (Vault.fails - 3), 30) * 1000;
      throw Object.assign(new Error('bad'), { bad: true });
    }
  },
  lock(msg) {
    const was = !!Vault.key;
    Vault.key = null;
    Vault.kid = '';
    Vault.q = '';
    [...Vault.modals].forEach(m => { try { m.close(); } catch { } });
    Vault.modals.clear();
    if (was) {
      if (msg) toast(msg, 'info');
      if (S.route === 'records' && hooks.refresh) hooks.refresh();
    }
  },
  touch() { Vault.last = Date.now(); },
  tick() {
    const m = Vault.autolock();
    if (Vault.key && m > 0 && Date.now() - Vault.last > m * 60000) {
      Vault.lock('Vault locked after ' + m + ' min of inactivity');
    }
  },
  init() {
    if (Vault.wired) return;
    Vault.wired = true;
    ['pointerdown', 'keydown', 'touchstart'].forEach(ev => window.addEventListener(ev, Vault.touch, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) Vault.tick(); });
    Vault.timer = setInterval(Vault.tick, 5000);
  },
  onRemote() {
    const h = Vault.header();
    if (Vault.key && (!h || h.kid !== Vault.kid)) {
      Vault.lock('The vault was changed on another device. Unlock it again with its current master password.');
    }
  },
  async changePassword(oldPw, newPw) {
    const h = Vault.header();
    const oldKey = await Vault.derive(oldPw, Vault.unb64(h.salt), h.iter || VAULT_ITER);
    try { await Vault.open(oldKey, h.kid, 'header', h); } catch { throw Object.assign(new Error('bad'), { bad: true }); }
    const plain = [], skipped = [];
    for (const r of Vault.items()) {
      try { plain.push([r, await Vault.open(oldKey, h.kid, r.id, r)]); } catch { skipped.push(r); }
    }
    const salt = Vault.rand(16), kid = Vault.b64(Vault.rand(6)), key = await Vault.derive(newPw, salt, VAULT_ITER);
    const chk = await Vault.seal(key, kid, 'header', { v: 1, t: 'lifeos-vault' });
    const recs = [{ ...h, salt: Vault.b64(salt), iter: VAULT_ITER, kid, ...chk, updatedAt: nextTs(h.updatedAt) }];
    for (const [r, p] of plain) {
      recs.push({ ...r, kid, ...(await Vault.seal(key, kid, r.id, p)), updatedAt: nextTs(r.updatedAt) });
    }
    await DB.putMany('vault', recs);
    recs.forEach(r => { const i = S.data.vault.findIndex(x => x.id === r.id); if (i >= 0) S.data.vault[i] = r; });
    Vault.key = key;
    Vault.kid = kid;
    Vault.touch();
    if (hooks.syncTrack) {
      for (const r of recs) await hooks.syncTrack('vault', r.id, 'put', r, null);
    }
    return { changed: plain.length, skipped: skipped.length };
  },
  async wipe() {
    for (const r of [...S.data.vault]) await removeItem('vault', r.id, { silent: true });
    Vault.lock();
  },
  async copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      let auto = false;
      try { auto = (await navigator.permissions.query({ name: 'clipboard-read' })).state === 'granted'; } catch { }
      toast(what + ' copied' + (auto ? ' (clears in 30 s)' : ''));
      if (auto) {
        setTimeout(async () => {
          try { if ((await navigator.clipboard.readText()) === text) await navigator.clipboard.writeText(''); } catch { }
        }, 30000);
      }
    } catch {
      toast('Could not copy. Open the item and copy it by hand.', 'warn');
    }
  },
};
