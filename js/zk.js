/* Zero-Knowledge Client-Side Encryption Mode (AES-256-GCM + PBKDF2-SHA-256 600,000 rounds).
   Encrypts all non-Vault user data stores at rest in IndexedDB and in transit to Supabase, while keeping Vault separate. */
import { S, STORES } from './state.js';
import { $, esc, uid, lsGet, nowMs } from './core/utils.js';
import { ic, Brand } from './core/icons.js';
import { toast } from './core/ui.js';
import { DB, nextTs, setSnapshot, clearSnapshots } from './db.js';
import { Vault, VAULT_ITER } from './vault.js';

export const ZK_STORES = new Set(['tx', 'budgets', 'debts', 'savings', 'tasks', 'habits', 'goals', 'notes', 'journal', 'events', 'lists']);
const ZK_HEADER_ID = 'zk_header';
const ZK_CHECK = 'MY-LIFE-OS-ZK-OK-v1';

const hooks = { onUnlock: null, onStateChange: null };
export function registerZKHooks(h) { Object.assign(hooks, h); }

export const ZK = {
  key: null,
  kid: '',
  locked: false,
  fails: 0,
  blockedUntil: 0,

  supported() { return Vault.supported(); },
  header() { return (S.data.meta || []).find(m => m && m.id === ZK_HEADER_ID) || null; },
  enabled() { return !!ZK.header(); },
  unlocked() { return !!ZK.key; },
  isSealed(rec) { return !!(rec && rec._zk === 1 && rec.iv && rec.ct); },

  async sealRecord(coll, rec, key = ZK.key, kid = ZK.kid) {
    if (!key || !ZK_STORES.has(coll)) return rec;
    const s = await Vault.seal(key, `${kid}|${coll}`, rec.id, rec);
    return { id: rec.id, updatedAt: rec.updatedAt || nowMs(), _zk: 1, kid, iv: s.iv, ct: s.ct };
  },

  async unsealRecord(coll, rec, key = ZK.key, kid = ZK.kid) {
    if (!ZK.isSealed(rec)) return rec;
    if (!key) throw new Error('ZK locked');
    const obj = await Vault.open(key, `${rec.kid || kid}|${coll}`, rec.id, rec);
    return Object.assign({}, obj, { id: rec.id, updatedAt: Number(rec.updatedAt) || obj.updatedAt || 0 });
  },

  init() {
    const h = ZK.header();
    if (!h) { ZK.locked = false; ZK.key = null; ZK.kid = ''; return false; }
    ZK.kid = h.kid || '';
    ZK.locked = !ZK.key;
    if (ZK.locked) ZK.renderGate();
    return ZK.locked;
  },

  async setup(passphrase) {
    if (!ZK.supported()) throw new Error('Encryption requires a secure page (https or localhost).');
    const p = Vault.problem(passphrase);
    if (p) throw new Error(p);
    const salt = Vault.rand(16);
    const kid = uid();
    const key = await Vault.derive(passphrase, salt, VAULT_ITER);
    const check = await Vault.seal(key, `${kid}|${ZK_HEADER_ID}`, ZK_HEADER_ID, { check: ZK_CHECK });
    const hdr = {
      id: ZK_HEADER_ID,
      v: 1,
      kid,
      iter: VAULT_ITER,
      salt: Vault.b64(salt),
      iv: check.iv,
      ct: check.ct,
      updatedAt: nextTs(),
    };

    // Persist header in meta and seal every existing record in ZK_STORES
    ZK.key = key;
    ZK.kid = kid;
    ZK.locked = false;

    const metaArr = S.data.meta;
    const hi = metaArr.findIndex(m => m && m.id === ZK_HEADER_ID);
    if (hi >= 0) metaArr[hi] = hdr; else metaArr.push(hdr);
    await DB.put('meta', hdr);

    for (const coll of ZK_STORES) {
      const sealed = [];
      for (const r of (S.data[coll] || [])) {
        r.updatedAt = nextTs(r.updatedAt);
        sealed.push(await ZK.sealRecord(coll, r, key, kid));
      }
      if (sealed.length) await DB.putMany(coll, sealed);
    }
    hooks.onStateChange && hooks.onStateChange('enabled');
    return hdr;
  },

  async unlock(passphrase) {
    const h = ZK.header();
    if (!h) return true;
    const wait = ZK.blockedUntil - Date.now();
    if (wait > 0) throw Object.assign(new Error('wait'), { wait: Math.ceil(wait / 1000) });

    let key;
    try {
      key = await Vault.derive(passphrase, Vault.unb64(h.salt), h.iter || VAULT_ITER);
      const dec = await Vault.open(key, `${h.kid}|${ZK_HEADER_ID}`, ZK_HEADER_ID, h);
      if (!dec || dec.check !== ZK_CHECK) throw new Error('mismatch');
    } catch {
      ZK.fails++;
      if (ZK.fails >= 3) ZK.blockedUntil = Date.now() + Math.min(2 ** (ZK.fails - 3), 30) * 1000;
      throw Object.assign(new Error('bad'), { bad: true });
    }

    ZK.key = key;
    ZK.kid = h.kid;
    ZK.fails = 0;
    ZK.blockedUntil = 0;

    // Decrypt all sealed stores already loaded into memory from IDB
    for (const coll of ZK_STORES) {
      clearSnapshots(coll);
      const arr = await DB.all(coll);
      const out = [];
      for (const raw of arr) {
        if (ZK.isSealed(raw)) {
          try {
            const plain = await ZK.unsealRecord(coll, raw, key, h.kid);
            out.push(plain);
            setSnapshot(coll, plain);
          } catch (e) {
            console.warn('Could not decrypt record', coll, raw.id, e);
          }
        } else {
          out.push(raw);
          setSnapshot(coll, raw);
        }
      }
      S.data[coll] = out;
    }

    ZK.locked = false;
    ZK.hideGate();
    hooks.onUnlock && await hooks.onUnlock();
    hooks.onStateChange && hooks.onStateChange('unlocked');
    return true;
  },

  lock(msg) {
    if (!ZK.enabled()) return;
    ZK.key = null;
    ZK.locked = true;
    // Clear plaintext records from S.data while locked
    for (const coll of ZK_STORES) {
      clearSnapshots(coll);
      S.data[coll] = [];
    }
    ZK.renderGate();
    hooks.onStateChange && hooks.onStateChange('locked');
    if (msg) toast(msg, 'info');
  },

  async changePassphrase(oldPw, newPw) {
    const h = ZK.header();
    if (!h) throw new Error('Not enabled');
    const p = Vault.problem(newPw);
    if (p) throw new Error(p);
    // Verify current passphrase first
    const oldKey = await Vault.derive(oldPw, Vault.unb64(h.salt), h.iter || VAULT_ITER);
    const ver = await Vault.open(oldKey, `${h.kid}|${ZK_HEADER_ID}`, ZK_HEADER_ID, h);
    if (!ver || ver.check !== ZK_CHECK) throw Object.assign(new Error('bad'), { bad: true });

    const salt = Vault.rand(16);
    const kid = uid();
    const newKey = await Vault.derive(newPw, salt, VAULT_ITER);
    const check = await Vault.seal(newKey, `${kid}|${ZK_HEADER_ID}`, ZK_HEADER_ID, { check: ZK_CHECK });
    const nextHdr = { id: ZK_HEADER_ID, v: 1, kid, iter: VAULT_ITER, salt: Vault.b64(salt), iv: check.iv, ct: check.ct, updatedAt: nextTs(h.updatedAt) };

    ZK.key = newKey;
    ZK.kid = kid;
    const mi = S.data.meta.findIndex(m => m && m.id === ZK_HEADER_ID);
    if (mi >= 0) S.data.meta[mi] = nextHdr;
    await DB.put('meta', nextHdr);

    for (const coll of ZK_STORES) {
      const sealed = [];
      for (const r of (S.data[coll] || [])) {
        r.updatedAt = nextTs(r.updatedAt);
        sealed.push(await ZK.sealRecord(coll, r, newKey, kid));
      }
      if (sealed.length) await DB.putMany(coll, sealed);
    }
    hooks.onStateChange && hooks.onStateChange('rekeyed');
  },

  async disable(passphrase) {
    const h = ZK.header();
    if (!h) return true;
    const k = await Vault.derive(passphrase, Vault.unb64(h.salt), h.iter || VAULT_ITER);
    const ver = await Vault.open(k, `${h.kid}|${ZK_HEADER_ID}`, ZK_HEADER_ID, h);
    if (!ver || ver.check !== ZK_CHECK) throw Object.assign(new Error('bad'), { bad: true });

    for (const coll of ZK_STORES) {
      const arr = S.data[coll] || [];
      arr.forEach(r => { r.updatedAt = nextTs(r.updatedAt); });
      if (arr.length) await DB.putMany(coll, arr);
    }
    S.data.meta = (S.data.meta || []).filter(m => m && m.id !== ZK_HEADER_ID);
    await DB.del('meta', ZK_HEADER_ID);
    ZK.key = null;
    ZK.kid = '';
    ZK.locked = false;
    hooks.onStateChange && hooks.onStateChange('disabled');
    return true;
  },

  hideGate() {
    const ov = $('#zk-overlay');
    if (ov) ov.remove();
    const app = $('#app');
    if (app) app.removeAttribute('inert');
  },

  renderGate() {
    let ov = $('#zk-overlay');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'zk-overlay';
      ov.className = 'applock-overlay';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      ov.setAttribute('aria-label', 'Unlock encrypted workspace');
      document.body.appendChild(ov);
    }
    const app = $('#app');
    if (app) app.setAttribute('inert', '');
    ov.innerHTML = `<div class="applock-card">
      <div class="badge-ic">${ic('shield')}</div>
      <div class="auth-brand" style="justify-content:center;margin:0">${Brand.logo(28)}</div>
      <div><h2 style="font-size:18px">Encrypted Workspace Locked</h2><p class="muted" style="font-size:13px;margin-top:4px">Enter your Zero-Knowledge passphrase to decrypt your notes, finance, tasks, and journal locally.</p></div>
      <form id="zk-form" novalidate>
        <div class="field"><label for="zk-pw">Encryption passphrase</label><input class="input" id="zk-pw" type="password" autocomplete="current-password" autofocus></div>
        <div class="errmsg" id="zk-err" hidden></div>
        <button class="btn primary" type="submit">${ic('unlock')} Decrypt workspace</button>
      </form>
    </div>`;
    const form = $('#zk-form', ov), pw = $('#zk-pw', ov), err = $('#zk-err', ov);
    form.onsubmit = async e => {
      e.preventDefault();
      err.hidden = true;
      if (!pw.value) { err.textContent = 'Enter your encryption passphrase.'; err.hidden = false; return; }
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        await ZK.unlock(pw.value);
        pw.value = '';
        toast('Workspace decrypted', 'good');
      } catch (x) {
        err.textContent = x.wait ? `Too many attempts. Try again in ${x.wait} s.` : 'Incorrect encryption passphrase.';
        err.hidden = false;
        btn.disabled = false;
        pw.select();
      }
    };
    setTimeout(() => pw.focus(), 30);
  },
};
