/* Optional offline-first Supabase cloud sync engine, 3-way conflict merging, config export/import, and TOTP MFA. */
import { S, STORES, DEFAULT_WIDGETS, DEFAULT_SETTINGS } from './state.js';
import { $, esc, clone, groupBy, debounce, lsGet, lsSet, nowMs, setClockOffset } from './core/utils.js';
import { ic, Brand } from './core/icons.js';
import { toast, openModal, confirmBox, choiceBox } from './core/ui.js';
import { DB, byId, nextTs, setSnapshot, clearSnapshots } from './db.js';
import { Vault } from './vault.js';

export const SUPABASE_JS = {
  src: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js',
  integrity: 'sha384-uteMfOloLDGt042uDz+xHGF3ym63/WQ6rFq7murQRG8Ih7QrXGEGNtWd8688sb4O',
};

const SYNC_DEVICE_FIELDS = ['notified', 'sidebarCollapsed', 'lastBackup', 'backupDismissedAt'];
const SYNC_BATCH = 500;
const SYNC_PAGE = 1000;
const SYNC_OVERLAP_MS = 60000;
const SYNC_POLL_MS = 60000;
const SYNC_AUTH_KEY = 'lifeos:sb-auth';

const hooks = {
  refresh: null,
  go: null,
  renderBell: null,
  applyTheme: null,
  applyShell: null,
  clearFmtCache: null,
  sealRecord: null,
  unsealRecord: null,
};

export function registerSyncHooks(h) {
  Object.assign(hooks, h);
}

/* ---------- 3-way conflict merging for map/array fields ---------- */
const MERGE_STORES = new Set(['habits', 'tasks', 'goals', 'lists', 'savings']);

function mergeMapCounts(baseMap = {}, localMap = {}, remoteMap = {}, remoteNewer) {
  const keys = new Set([...Object.keys(baseMap), ...Object.keys(localMap), ...Object.keys(remoteMap)]);
  const out = {};
  for (const k of keys) {
    const bv = Number(baseMap[k]) || 0;
    const lv = Number(localMap[k]) || 0;
    const rv = Number(remoteMap[k]) || 0;
    let val;
    if (lv === rv) val = lv;
    else if (baseMap && (k in baseMap || bv === 0)) {
      if (lv === bv) val = rv;
      else if (rv === bv) val = lv;
      else val = remoteNewer ? rv : lv;
    } else {
      val = (k in localMap && k in remoteMap) ? (remoteNewer ? rv : lv) : (lv || rv);
    }
    if (val > 0) out[k] = val;
  }
  return out;
}

function itemKey(it, idx) {
  if (it && it.id != null) return String(it.id);
  return '__idx_' + idx + '_' + JSON.stringify(it);
}

function mergeArrayById(baseArr, localArr = [], remoteArr = [], remoteNewer) {
  const hasBase = Array.isArray(baseArr);
  const bMap = new Map((baseArr || []).map((x, i) => [itemKey(x, i), x]));
  const lMap = new Map(localArr.map((x, i) => [itemKey(x, i), x]));
  const rMap = new Map(remoteArr.map((x, i) => [itemKey(x, i), x]));
  const primary = remoteNewer ? remoteArr : localArr;
  const secondary = remoteNewer ? localArr : remoteArr;

  const order = [];
  const seen = new Set();
  for (let i = 0; i < primary.length; i++) {
    const k = itemKey(primary[i], i);
    if (!seen.has(k)) { seen.add(k); order.push(k); }
  }
  for (let i = 0; i < secondary.length; i++) {
    const k = itemKey(secondary[i], i);
    if (!seen.has(k)) { seen.add(k); order.push(k); }
  }

  const out = [];
  for (const k of order) {
    const inL = lMap.has(k), inR = rMap.has(k), inB = hasBase && bMap.has(k);
    const l = lMap.get(k), r = rMap.get(k), b = bMap.get(k);
    if (inL && inR) {
      const ls = JSON.stringify(l), rs = JSON.stringify(r);
      if (ls === rs) out.push(clone(l));
      else if (hasBase && inB) {
        const bs = JSON.stringify(b);
        if (ls === bs) out.push(clone(r));
        else if (rs === bs) out.push(clone(l));
        else out.push(clone(remoteNewer ? r : l));
      } else {
        out.push(clone(remoteNewer ? r : l));
      }
    } else if (inL) {
      if (!hasBase || !inB || JSON.stringify(l) !== JSON.stringify(b)) out.push(clone(l));
      // else: was in base, unchanged locally, deleted remotely -> keep deleted
    } else if (inR) {
      if (!hasBase || !inB || JSON.stringify(r) !== JSON.stringify(b)) out.push(clone(r));
      // else: was in base, unchanged remotely, deleted locally -> keep deleted
    }
  }
  return out;
}

function stableRecordBody(rec) {
  if (!rec) return '';
  const c = clone(rec);
  delete c.updatedAt;
  return JSON.stringify(c);
}

export function mergeConflict(store, base, local, remote, localTs, remoteTs) {
  const remoteNewer = remoteTs > localTs;
  const winner = remoteNewer ? remote : local;
  const merged = clone(winner);

  if (store === 'habits') {
    merged.log = mergeMapCounts(base && base.log, local.log, remote.log, remoteNewer);
  } else if (store === 'tasks') {
    merged.subtasks = mergeArrayById(base && base.subtasks, local.subtasks || [], remote.subtasks || [], remoteNewer);
    if (local.focusLog || remote.focusLog) merged.focusLog = mergeArrayById(base && base.focusLog, local.focusLog || [], remote.focusLog || [], remoteNewer);
  } else if (store === 'goals') {
    merged.milestones = mergeArrayById(base && base.milestones, local.milestones || [], remote.milestones || [], remoteNewer);
    merged.updates = mergeArrayById(base && base.updates, local.updates || [], remote.updates || [], remoteNewer);
  } else if (store === 'lists') {
    merged.items = mergeArrayById(base && base.items, local.items || [], remote.items || [], remoteNewer);
  } else if (store === 'savings') {
    merged.contributions = mergeArrayById(base && base.contributions, local.contributions || [], remote.contributions || [], remoteNewer);
  }
  return merged;
}

export const Sync = {
  client: null,
  user: null,
  state: 'off',
  error: '',
  lastAt: null,
  pendingCount: 0,
  busy: false,
  again: false,
  idleWaiters: [],
  seq: 0,
  failures: 0,
  lastToast: '',
  lastRun: 0,
  retryTimer: null,
  debounceTimer: null,
  pollTimer: null,
  libPromise: null,
  deferredRefresh: false,
  wired: false,
  _sig: undefined,
  _mfaPending: false,

  /* ---------- config (localStorage only) ---------- */
  cfg() { return Object.assign({ url: '', key: '', auto: true, demo: false, vault: false }, lsGet('sync:cfg', {})); },
  setCfg(p) { lsSet('sync:cfg', Object.assign(Sync.cfg(), p)); },
  configured() { const c = Sync.cfg(); return !!(c.url && c.key); },
  uidKey(k) { return `sync:${k}:${Sync.user ? Sync.user.id : ''}`; },
  forgetDevice() {
    try { Object.keys(localStorage).filter(k => /^lifeos:sync:(init|cursor|lastAt):/.test(k)).forEach(k => localStorage.removeItem(k)); } catch { }
  },
  clearSession() {
    try { Object.keys(localStorage).filter(k => k.startsWith(SYNC_AUTH_KEY)).forEach(k => localStorage.removeItem(k)); } catch { }
  },

  exportConfigJSON() {
    const c = Sync.cfg();
    if (!c.url || !c.key) return null;
    if (Sync.isSecretKey(c.key)) throw new Error('Refusing to export a secret key.');
    return JSON.stringify({
      app: 'my-life-os-sync',
      version: 1,
      exportedAt: new Date().toISOString(),
      url: c.url,
      key: c.key,
    }, null, 2);
  },

  async importConfigJSON(raw) {
    let obj;
    try { obj = JSON.parse(raw); } catch { throw new Error('Invalid JSON.'); }
    if (!obj || obj.app !== 'my-life-os-sync' || !obj.url || !obj.key) {
      throw new Error('This does not look like a My Life OS sync config file.');
    }
    const url = String(obj.url).trim().replace(/\/+$/, '');
    const key = String(obj.key).trim();
    if (!/^https:\/\/[^\s/]+$/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url)) {
      throw new Error('Invalid Supabase project URL.');
    }
    if (Sync.isSecretKey(key)) {
      throw new Error('Refused: secret (service_role) keys cannot be imported.');
    }
    const old = Sync.cfg();
    if (old.url !== url) {
      if (Sync.user) await Sync.signOut({ quiet: true });
      Sync.clearSession();
    }
    Sync.setCfg({ url, key });
    await Sync.connect();
  },

  /* ---------- settings record: everything except device-only fields ---------- */
  deviceFields(st) { const o = {}; SYNC_DEVICE_FIELDS.forEach(k => { if (st && k in st) o[k] = st[k]; }); return o; },
  settingsPayload() { const o = clone(S.settings); SYNC_DEVICE_FIELDS.forEach(k => delete o[k]); o.id = 'settings'; return o; },
  settingsSig() { const o = Sync.settingsPayload(); delete o.updatedAt; return JSON.stringify(o); },
  settingsBaseline(dirty) { Sync._sig = dirty ? null : Sync.settingsSig(); },
  settingsChanged() { const s = Sync.settingsSig(); if (s === Sync._sig) return false; Sync._sig = s; return true; },

  /* ---------- outbox ---------- */
  nextSeq() { return (Sync.seq = Math.max(Sync.seq + 1, nowMs() * 1000)); },
  entry(store, id, op, rec, base) {
    const e = { key: store + '|' + id, store, id, op, seq: Sync.nextSeq() };
    if (op === 'del') {
      e.ts = nextTs(rec && rec.updatedAt);
      if (rec && rec.demo) e.demo = true;
    } else if (base) {
      e.base = clone(base);
    }
    return e;
  },
  async track(store, id, op, rec, prev) {
    if (!DB.db) return;
    try {
      const key = store + '|' + id;
      let base = null;
      if (op === 'put' && MERGE_STORES.has(store)) {
        const existing = await DB.get('outbox', key);
        if (existing && existing.op === 'put' && existing.base) base = existing.base;
        else if (!existing && prev) base = prev;
      }
      await DB.put('outbox', Sync.entry(store, id, op, rec, base));
    } catch (e) {
      console.error(e);
    }
    Sync.pendingSoon();
    Sync.schedule();
  },
  async enqueueAll() {
    const es = [];
    STORES.forEach(s => { if (s !== 'meta') S.data[s].forEach(r => es.push(Sync.entry(s, r.id, 'put'))); });
    es.push(Sync.entry('meta', 'settings', 'put'));
    if ((S.data.meta || []).some(m => m && m.id === 'zk_header')) es.push(Sync.entry('meta', 'zk_header', 'put'));
    await DB.putMany('outbox', es);
  },
  clearOutbox(entries) {
    if (!entries.length) return Promise.resolve();
    return DB.tx('outbox', 'readwrite', os => {
      entries.forEach(e => {
        const r = os.get(e.key);
        r.onsuccess = () => { if (r.result && r.result.seq === e.seq) os.delete(e.key); };
      });
    });
  },
  pendingSoon: debounce(() => Sync.updatePending(), 300),
  async updatePending() {
    if (!DB.db) return;
    try { Sync.pendingCount = await DB.tx('outbox', 'readonly', os => os.count()) || 0; } catch { }
    Sync.paint();
  },

  /* ---------- local <-> cloud shapes ---------- */
  localRecord(store, id) { return store === 'meta' ? (id === 'settings' ? Sync.settingsPayload() : (S.data.meta || []).find(m => m && m.id === id) || null) : byId(store, id); },
  async toCloud(store, rec) {
    let out = rec;
    if (store === 'lists' && !Sync.cfg().demo && (rec.items || []).some(i => i && i.demo)) {
      out = { ...rec, items: rec.items.filter(i => !(i && i.demo)) };
    }
    if (hooks.sealRecord) out = await hooks.sealRecord(store, out);
    return out;
  },
  async q(builder) {
    const res = await builder;
    if (res.error) {
      const e = new Error(res.error.message || 'Request failed');
      e.code = res.error.code;
      e.status = res.status;
      e.details = res.error.details;
      throw e;
    }
    return res;
  },

  /* ---------- push ---------- */
  async push(depth = 0) {
    const c = Sync.cfg(), uid = Sync.user.id;
    const entries = await DB.all('outbox');
    if (!entries.length) return false;
    const rows = [], sent = [], skipped = [];
    for (const e of entries) {
      if (!STORES.includes(e.store)) { skipped.push(e); continue; }
      if (e.store === 'vault' && !c.vault) { skipped.push(e); continue; }
      if (e.op === 'del') {
        if (e.demo && !c.demo) { skipped.push(e); continue; }
        rows.push({ user_id: uid, store: e.store, id: String(e.id), data: {}, updated_at: Math.round(e.ts || nowMs()), deleted: true });
      } else {
        const rec = Sync.localRecord(e.store, e.id);
        if (!rec || (rec.demo && !c.demo)) { skipped.push(e); continue; }
        rows.push({ user_id: uid, store: e.store, id: String(e.id), data: await Sync.toCloud(e.store, rec), updated_at: Math.round(Number(rec.updatedAt) || 0), deleted: false });
      }
      sent.push(e);
    }
    const rejected = [];
    for (let i = 0; i < rows.length; i += SYNC_BATCH) {
      const batch = rows.slice(i, i + SYNC_BATCH);
      const sentBatch = sent.slice(i, i + SYNC_BATCH);
      const t0 = Date.now();
      const { data } = await Sync.q(Sync.client.from('records').upsert(batch, { onConflict: 'user_id,store,id' }).select('store,id,server_updated_at'));
      const rtt = Date.now() - t0;
      const sample = (data || []).find(r => r && r.server_updated_at);
      if (sample) {
        const srvMs = Date.parse(sample.server_updated_at);
        if (Number.isFinite(srvMs)) setClockOffset(srvMs + Math.round(rtt / 2), rtt);
      }
      const ok = new Set((data || []).map(r => r.store + '|' + r.id));
      const accepted = [];
      batch.forEach((r, idx) => {
        if (ok.has(r.store + '|' + r.id)) accepted.push(sentBatch[idx]);
        else rejected.push(r);
      });
      await Sync.clearOutbox(accepted);
    }
    await Sync.clearOutbox(skipped);
    if (!rejected.length) return false;
    const changed = await Sync.fetchAndApply(rejected);
    // If conflict merging produced an updated merged record queued back into outbox, push once more immediately.
    if (depth < 1) {
      const rem = await DB.all('outbox');
      const needsPush = rem.some(e => rejected.some(r => r.store + '|' + r.id === e.key));
      if (needsPush) await Sync.push(depth + 1);
    }
    return changed;
  },

  /* ---------- pull ---------- */
  async pull(full) {
    const ck = Sync.uidKey('cursor');
    const cursor = full ? null : lsGet(ck, null);
    const since = cursor ? new Date(Date.parse(cursor) - SYNC_OVERLAP_MS).toISOString() : null;
    let from = 0, maxT = cursor, changed = false;
    for (; ;) {
      let q = Sync.client.from('records').select('store,id,data,updated_at,deleted,server_updated_at').eq('user_id', Sync.user.id);
      if (since) q = q.gt('server_updated_at', since);
      q = q.order('server_updated_at', { ascending: true }).order('store').order('id').range(from, from + SYNC_PAGE - 1);
      const rows = (await Sync.q(q)).data || [];
      if (rows.length) {
        if (await Sync.applyRows(rows)) changed = true;
        rows.forEach(r => { if (!maxT || Date.parse(r.server_updated_at) > Date.parse(maxT)) maxT = r.server_updated_at; });
      }
      if (rows.length < SYNC_PAGE) break;
      from += SYNC_PAGE;
    }
    if (maxT) lsSet(ck, maxT);
    return changed;
  },

  async fetchAndApply(rows) {
    const byStore = groupBy(rows, r => r.store);
    let changed = false;
    for (const s in byStore) {
      const ids = byStore[s].map(r => r.id);
      for (let i = 0; i < ids.length; i += 100) {
        const { data } = await Sync.q(Sync.client.from('records').select('store,id,data,updated_at,deleted,server_updated_at').eq('user_id', Sync.user.id).eq('store', s).in('id', ids.slice(i, i + 100)));
        if (await Sync.applyRows(data || [])) changed = true;
      }
    }
    return changed;
  },

  async applyRows(rows) {
    const demoOff = !Sync.cfg().demo;
    const pend = new Map((await DB.all('outbox')).map(e => [e.key, e]));
    const puts = {}, dels = {}, drop = [], updateOutbox = [];
    let changed = false, settingsRow = null;

    for (const r of rows) {
      if (!STORES.includes(r.store)) continue;
      if (r.store === 'vault' && !Sync.cfg().vault) continue;
      const key = r.store + '|' + r.id, p = pend.get(key), ts = Number(r.updated_at) || 0;
      if (r.store === 'meta') {
        if (r.id === 'settings' && ts > (Number(S.settings.updatedAt) || 0)) {
          settingsRow = r;
          if (p) drop.push(p);
        } else if (r.id === 'zk_header' && !r.deleted && r.data) {
          const curHdr = (S.data.meta || []).find(m => m && m.id === 'zk_header');
          if (!curHdr || ts > (Number(curHdr.updatedAt) || 0)) {
            const nextHdr = Object.assign({}, r.data, { id: 'zk_header', updatedAt: ts });
            const mi = S.data.meta.findIndex(m => m && m.id === 'zk_header');
            if (mi >= 0) S.data.meta[mi] = nextHdr; else S.data.meta.push(nextHdr);
            (puts.meta = puts.meta || []).push(nextHdr);
            changed = true;
          }
          if (p) drop.push(p);
        }
        continue;
      }
      let remotePayload = r.data;
      if (!r.deleted && remotePayload && remotePayload._zk === 1 && hooks.unsealRecord) {
        try {
          remotePayload = await hooks.unsealRecord(r.store, remotePayload);
        } catch {
          // If locked or different key, skip overwriting unlocked/plaintext merge
          continue;
        }
      }
      const local = byId(r.store, r.id);
      const localTs = local ? (Number(local.updatedAt) || 0) : (p && p.op === 'del' ? p.ts : -1);

      // Concurrent offline edit merge for array/map collections when a pending local 'put' overlaps a remote 'put'
      if (!r.deleted && local && p && p.op === 'put' && MERGE_STORES.has(r.store)) {
        const remoteData = Object.assign({}, remotePayload, { id: r.id, updatedAt: ts });
        if (r.store === 'lists' && demoOff && Array.isArray(local.items)) {
          const demo = local.items.filter(i => i && i.demo);
          if (demo.length) remoteData.items = [...(remoteData.items || []).filter(i => !(i && i.demo)), ...demo];
        }
        const merged = mergeConflict(r.store, p.base || null, local, remoteData, localTs, ts);
        const mergedBody = stableRecordBody(merged);
        const remoteBody = stableRecordBody(remoteData);
        const localBody = stableRecordBody(local);

        if (mergedBody !== remoteBody) {
          // Merged result has changes remote doesn't have yet -> keep locally and re-queue for push
          merged.updatedAt = nextTs(Math.max(localTs, ts));
          const arr = S.data[r.store], idx = arr.findIndex(x => x.id === r.id);
          if (idx >= 0) arr[idx] = merged; else arr.push(merged);
          (puts[r.store] = puts[r.store] || []).push(merged);
          if (mergedBody !== localBody || merged.updatedAt !== local.updatedAt) changed = true;
          updateOutbox.push({ ...p, seq: Sync.nextSeq(), base: remoteData });
          continue;
        }
        // Merged equals remote -> accept remote if newer or equal, and drop pending entry
        if (ts > localTs) {
          drop.push(p);
          const arr = S.data[r.store], idx = arr.findIndex(x => x.id === r.id);
          if (idx >= 0) arr[idx] = remoteData; else arr.push(remoteData);
          (puts[r.store] = puts[r.store] || []).push(remoteData);
          changed = true;
        }
        continue;
      }

      if (ts <= localTs) continue;
      if (p) drop.push(p);
      if (r.deleted) {
        if (local) {
          S.data[r.store] = S.data[r.store].filter(x => x.id !== r.id);
          (dels[r.store] = dels[r.store] || []).push(r.id);
          changed = true;
        }
      } else {
        const data = Object.assign({}, remotePayload, { id: r.id, updatedAt: ts });
        if (r.store === 'lists' && demoOff && local && Array.isArray(local.items)) {
          const demo = local.items.filter(i => i && i.demo);
          if (demo.length) data.items = [...(data.items || []).filter(i => !(i && i.demo)), ...demo];
        }
        const arr = S.data[r.store], i = arr.findIndex(x => x.id === r.id);
        if (i >= 0) arr[i] = data; else arr.push(data);
        (puts[r.store] = puts[r.store] || []).push(data);
        changed = true;
      }
    }

    const writes = [];
    if (settingsRow) { Sync.applySettings(settingsRow); writes.push(DB.put('meta', S.settings)); changed = true; }
    for (const s in puts) {
      const diskRows = hooks.sealRecord && s !== 'meta' ? await Promise.all(puts[s].map(rec => hooks.sealRecord(s, rec))) : puts[s];
      writes.push(DB.putMany(s, diskRows));
      if (s !== 'meta') puts[s].forEach(rec => setSnapshot(s, rec));
    }
    for (const s in dels) {
      writes.push(DB.delMany(s, dels[s]));
      if (S.data[s]) dels[s].forEach(() => { /* snapshots cleared below if needed */ });
    }
    if (drop.length) writes.push(Sync.clearOutbox(drop));
    if (updateOutbox.length) writes.push(DB.putMany('outbox', updateOutbox));
    await Promise.all(writes);
    if (puts.vault || dels.vault) Vault.onRemote();
    return changed;
  },

  applySettings(r) {
    const dev = Sync.deviceFields(S.settings);
    S.settings = Object.assign(clone(DEFAULT_SETTINGS), r.deleted ? {} : (r.data || {}), dev, { id: 'settings', updatedAt: Number(r.updated_at) || 0 });
    DEFAULT_WIDGETS.forEach(id => { if (!S.settings.widgets.find(w => w.id === id)) S.settings.widgets.push({ id, on: true }); });
    Sync.settingsBaseline();
    hooks.clearFmtCache && hooks.clearFmtCache();
    hooks.applyTheme && hooks.applyTheme();
    hooks.applyShell && hooks.applyShell();
  },

  /* ---------- first sign-in on this device ---------- */
  localHasData() {
    return STORES.some(s => s !== 'meta' && (s !== 'vault' || Sync.cfg().vault) && S.data[s].some(x => !(s === 'lists' && !(x.items || []).length)));
  },
  async firstSync() {
    Sync.setState('syncing');
    let hq = Sync.client.from('records').select('id', { count: 'exact', head: true }).eq('user_id', Sync.user.id).eq('deleted', false);
    if (!Sync.cfg().vault) hq = hq.neq('store', 'vault');
    const head = await Sync.q(hq);
    const cloudHas = (head.count || 0) > 0, localHas = Sync.localHasData();
    let mode;
    if (!localHas) mode = cloudHas ? 'replace' : 'merge';
    else if (!cloudHas) mode = 'upload';
    else {
      Sync.setState('choose');
      mode = await choiceBox({
        title: 'Set up sync on this device',
        message: `Your cloud account (${Sync.user.email}) already has data, and so does this device. How should they be combined?`,
        choices: [
          { value: 'merge', label: 'Merge (newest wins)', hint: 'Keep everything from both. If the same item was changed in both places, the most recent edit wins.' },
          { value: 'upload', label: "Upload this device's data", hint: 'Make the cloud match this device. Cloud items that are not on this device are deleted.' },
          { value: 'replace', label: 'Replace with cloud data', hint: "Make this device match the cloud. This device's own data is discarded.", danger: true },
        ],
      });
      if (mode === 'replace' && !(await confirmBox({ title: "Discard this device's data?", message: 'Everything on this device is replaced with your cloud data. Export a backup first if you might need it.', okText: 'Replace with cloud' }))) mode = null;
      if (!mode) return 'cancel';
      Sync.setState('syncing');
    }
    const changed = mode === 'replace' ? await Sync.initReplace() : mode === 'upload' ? await Sync.initUpload() : await Sync.initMerge();
    lsSet(Sync.uidKey('init'), true);
    if (localHas || cloudHas) {
      toast({
        replace: 'This device now has your cloud data',
        upload: cloudHas ? 'The cloud now matches this device' : "This device's data was uploaded to the cloud",
        merge: 'Merged this device with your cloud data',
      }[mode]);
    }
    return changed;
  },
  async initMerge() {
    await Sync.enqueueAll();
    let changed = await Sync.pull(true);
    if (await Sync.dedupeDefaultLists()) changed = true;
    if (await Sync.push()) changed = true;
    return changed;
  },
  async dedupeDefaultLists() {
    let removed = false;
    const byKind = groupBy(S.data.lists.filter(l => l.kind && l.kind !== 'custom'), l => l.kind);
    for (const k in byKind) {
      const ls = byKind[k];
      if (ls.length < 2) continue;
      const keep = ls.slice().sort((a, b) => ((b.items || []).length - (a.items || []).length) || ((a.createdAt || 0) - (b.createdAt || 0)))[0];
      for (const l of ls) {
        if (l !== keep && !(l.items || []).length) {
          S.data.lists = S.data.lists.filter(x => x.id !== l.id);
          await DB.del('lists', l.id);
          await Sync.track('lists', l.id, 'del', l);
          removed = true;
        }
      }
    }
    return removed;
  },
  async initReplace() {
    const keepVault = !Sync.cfg().vault;
    for (const s of [...STORES, 'outbox']) { if (s === 'vault' && keepVault) continue; await DB.clear(s); clearSnapshots(s); }
    STORES.forEach(s => { if (!(s === 'vault' && keepVault)) S.data[s] = []; });
    S.settings = Object.assign(clone(DEFAULT_SETTINGS), Sync.deviceFields(S.settings), { updatedAt: 0 });
    Sync.settingsBaseline();
    await DB.put('meta', S.settings);
    lsSet('listsSeeded', true);
    await Sync.pull(true);
    return true;
  },
  async initUpload() {
    const cloud = new Map();
    let from = 0;
    for (; ;) {
      const { data } = await Sync.q(Sync.client.from('records').select('store,id,updated_at,deleted').eq('user_id', Sync.user.id).order('store').order('id').range(from, from + SYNC_PAGE - 1));
      (data || []).forEach(r => cloud.set(r.store + '|' + r.id, r));
      if (!data || data.length < SYNC_PAGE) break;
      from += SYNC_PAGE;
    }
    const restamp = {}, localKeys = new Set(['meta|settings']);
    STORES.forEach(s => {
      if (s === 'meta') return;
      S.data[s].forEach(r => {
        localKeys.add(s + '|' + r.id);
        const cr = cloud.get(s + '|' + r.id);
        if (cr && Number(cr.updated_at) >= (Number(r.updatedAt) || 0)) {
          r.updatedAt = Number(cr.updated_at) + 1;
          (restamp[s] = restamp[s] || []).push(r);
        }
      });
    });
    await Promise.all(Object.entries(restamp).map(([s, a]) => DB.putMany(s, a)));
    const cs = cloud.get('meta|settings');
    S.settings.updatedAt = Math.max(nextTs(S.settings.updatedAt), cs ? Number(cs.updated_at) + 1 : 0);
    Sync.settingsBaseline();
    await DB.put('meta', S.settings);
    const dels = [];
    cloud.forEach((cr, k) => {
      if (!cr.deleted && !localKeys.has(k) && STORES.includes(cr.store) && !(cr.store === 'vault' && !Sync.cfg().vault)) {
        dels.push({ key: k, store: cr.store, id: cr.id, op: 'del', ts: Math.max(nowMs(), Number(cr.updated_at) + 1), seq: Sync.nextSeq() });
      }
    });
    await Sync.enqueueAll();
    if (dels.length) await DB.putMany('outbox', dels);
    await Sync.push();
    await Sync.pull(true);
    return Object.keys(restamp).length > 0;
  },

  /* ---------- encrypted vault sync (opt-in, per device) ---------- */
  async setVault(on) {
    if (!on) { Sync.setCfg({ vault: false }); return true; }
    if (!Sync.ready()) return false;
    const rows = (await Sync.q(Sync.client.from('records').select('store,id,data,updated_at,deleted').eq('user_id', Sync.user.id).eq('store', 'vault').range(0, SYNC_PAGE - 1))).data || [];
    const ch = rows.find(r => r.id === 'header' && !r.deleted), lh = Vault.header();
    if (ch && lh && (ch.data || {}).kid !== lh.kid) {
      const pick = await choiceBox({
        title: 'Two different vaults',
        message: 'This device and your cloud account each have a vault, with different master passwords. Only one can be kept.',
        choices: [
          { value: 'cloud', label: 'Use the cloud vault', hint: "This device's vault is deleted. You'll unlock the cloud vault with its master password." },
          { value: 'local', label: "Keep this device's vault", hint: "The cloud vault is replaced. Other devices will need this vault's master password.", danger: true },
        ],
      });
      if (!pick) return false;
      Sync.setCfg({ vault: true });
      if (pick === 'cloud') {
        Vault.lock();
        const stale = (await DB.all('outbox')).filter(e => e.store === 'vault').map(e => e.key);
        if (stale.length) await DB.delMany('outbox', stale);
        await DB.clear('vault');
        S.data.vault = [];
        await Sync.applyRows(rows);
      } else {
        const cm = new Map(rows.map(r => [r.id, r]));
        S.data.vault.forEach(r => { const cr = cm.get(r.id); if (cr && Number(cr.updated_at) >= (Number(r.updatedAt) || 0)) r.updatedAt = Number(cr.updated_at) + 1; });
        await DB.putMany('vault', S.data.vault);
        const mine = new Set(S.data.vault.map(r => r.id));
        const dels = rows.filter(r => !r.deleted && !mine.has(r.id)).map(r => ({ key: 'vault|' + r.id, store: 'vault', id: r.id, op: 'del', ts: Math.max(nowMs(), Number(r.updated_at) + 1), seq: Sync.nextSeq() }));
        if (dels.length) await DB.putMany('outbox', dels);
      }
    } else {
      Sync.setCfg({ vault: true });
      if (rows.length) await Sync.applyRows(rows);
    }
    if (S.data.vault.length) await DB.putMany('outbox', S.data.vault.map(r => Sync.entry('vault', r.id, 'put')));
    Sync.pendingSoon();
    Sync.schedule();
    return true;
  },

  /* ---------- the sync cycle ---------- */
  ready() { return !!(Sync.client && Sync.user && !Sync._mfaPending); },
  schedule(ms = 2000) {
    if (!Sync.ready() || !Sync.cfg().auto) return;
    clearTimeout(Sync.debounceTimer);
    Sync.debounceTimer = setTimeout(() => Sync.run('edit'), ms);
  },
  request(reason) { Sync.run(reason, true); },
  whenIdle() { return Sync.busy ? new Promise(r => Sync.idleWaiters.push(r)) : Promise.resolve(); },
  async run(reason, manual) {
    if (!Sync.ready()) {
      if (manual) toast(Sync._mfaPending ? 'Complete 2FA verification to sync.' : Sync.configured() ? 'Sign in to sync.' : 'Set up cloud sync in Settings first.', 'warn');
      return;
    }
    if (!navigator.onLine) {
      Sync.setState('offline');
      if (manual) toast("You're offline. Changes are kept on this device and sync when you reconnect.", 'warn');
      return;
    }
    if (!DB.db) { Sync.setState('error', 'browser storage is unavailable'); return; }
    if (Sync.busy) { Sync.again = true; return; }
    Sync.busy = true;
    Sync.lastRun = nowMs();
    clearTimeout(Sync.retryTimer);
    clearTimeout(Sync.debounceTimer);
    let changed = false;
    try {
      if (!lsGet(Sync.uidKey('init'), false)) {
        const r = await Sync.firstSync();
        if (r === 'cancel') {
          Sync.setState('choose');
          toast('Sync is paused until you choose how to combine this device with the cloud.', 'info');
          return;
        }
        changed = r;
      } else {
        Sync.setState('syncing');
        changed = await Sync.pull();
        if (await Sync.push()) changed = true;
      }
      Sync.failures = 0;
      Sync.lastToast = '';
      Sync.lastAt = nowMs();
      lsSet(Sync.uidKey('lastAt'), Sync.lastAt);
      Sync.setState('synced');
      if (manual) toast('Sync complete');
    } catch (e) {
      Sync.fail(e, manual);
    } finally {
      Sync.busy = false;
      if (changed) Sync.refreshUI();
      Sync.updatePending();
      Sync.idleWaiters.splice(0).forEach(r => r());
      if (Sync.again) { Sync.again = false; setTimeout(() => Sync.run('again'), 300); }
    }
  },
  errorKind(e) {
    const code = String((e && e.code) || ''), status = e && e.status, m = String((e && (e.message || e)) || '');
    if (code === '42501' || /row-level security|permission denied/i.test(m)) return 'rls';
    if (code === '42P01' || code === 'PGRST205' || code === 'PGRST204' || /does not exist|could not find the table|schema cache/i.test(m)) return 'setup';
    if (status === 401 || code.startsWith('PGRST30') || /jwt|not authenticated|invalid api key|no api key|session/i.test(m)) return 'auth';
    if (e instanceof TypeError || status === 0 || /failed to fetch|networkerror|network request failed|load failed|fetch/i.test(m)) return 'network';
    return 'other';
  },
  describeError(e) {
    switch (Sync.errorKind(e)) {
      case 'rls': return 'permission denied by Row Level Security (check that supabase.sql ran, then sign in again)';
      case 'setup': return "the cloud table isn't set up (run supabase.sql in the Supabase SQL Editor)";
      case 'auth': return 'your session expired or the key is wrong (sign in again)';
      case 'network': return "can't reach Supabase (connection problem, or the project is paused)";
      default: return String((e && e.message) || e || 'unknown error').slice(0, 160);
    }
  },
  fail(e, manual) {
    console.error('[sync]', e);
    const kind = Sync.errorKind(e), msg = Sync.describeError(e);
    if (kind === 'network' && !navigator.onLine) Sync.setState('offline');
    else Sync.setState('error', msg);
    if (manual || msg !== Sync.lastToast) {
      toast(`Sync failed: ${msg}. Your data is safe on this device.`, 'bad');
      Sync.lastToast = msg;
    }
    if (kind === 'network' || kind === 'other') {
      Sync.failures++;
      const delay = Math.min(300000, 5000 * 2 ** (Sync.failures - 1)) * (0.8 + Math.random() * 0.4);
      clearTimeout(Sync.retryTimer);
      Sync.retryTimer = setTimeout(() => { if (Sync.cfg().auto || manual) Sync.run('retry'); }, delay);
    }
  },
  refreshUI() {
    const a = document.activeElement;
    if (a && a.closest && a.closest('#content') && a.matches('input, textarea, select, [contenteditable]')) {
      Sync.deferredRefresh = true;
      return;
    }
    Sync.deferredRefresh = false;
    hooks.refresh && hooks.refresh();
    hooks.renderBell && hooks.renderBell();
  },

  /* ---------- connection & auth ---------- */
  loadLib() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve(true);
    if (Sync.libPromise) return Sync.libPromise;
    Sync.libPromise = new Promise(res => {
      const s = document.createElement('script');
      s.src = SUPABASE_JS.src;
      s.integrity = SUPABASE_JS.integrity;
      s.crossOrigin = 'anonymous';
      s.referrerPolicy = 'no-referrer';
      s.onload = () => res(!!(window.supabase && window.supabase.createClient));
      s.onerror = () => { Sync.libPromise = null; s.remove(); res(false); };
      document.head.appendChild(s);
    });
    return Sync.libPromise;
  },
  async init() {
    Sync.wire();
    Sync.updatePending();
    if (!Sync.configured()) { Sync.setState('nocfg'); return; }
    await Sync.connect();
  },
  teardown() {
    Sync.stopPoll();
    clearTimeout(Sync.retryTimer);
    clearTimeout(Sync.debounceTimer);
    if (Sync.client) {
      try { Sync.client.auth.stopAutoRefresh(); Sync.client.removeAllChannels(); } catch { }
    }
    Sync.client = null;
    Sync.user = null;
    Sync._mfaPending = false;
  },
  async connect() {
    Sync.teardown();
    if (!Sync.configured()) { Sync.setState('nocfg'); return; }
    Sync.setState('signedout');
    const c = Sync.cfg();
    if (!(await Sync.loadLib())) {
      Sync.setState(navigator.onLine ? 'error' : 'offline', navigator.onLine ? 'could not load the Supabase library from jsDelivr' : '');
      return;
    }
    let client;
    const timedFetch = async (input, init) => {
      const t0 = Date.now();
      const res = await fetch(input, init);
      try {
        const dh = res.headers && res.headers.get && res.headers.get('date');
        if (dh) {
          const rtt = Date.now() - t0;
          const srvMs = Date.parse(dh);
          if (Number.isFinite(srvMs)) setClockOffset(srvMs + Math.round(rtt / 2), rtt);
        }
      } catch { }
      return res;
    };
    try {
      client = window.supabase.createClient(c.url, c.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: SYNC_AUTH_KEY },
        global: { fetch: timedFetch },
      });
    } catch {
      Sync.setState('error', 'invalid project URL or key');
      return;
    }
    Sync.client = client;
    client.auth.onAuthStateChange((event, session) => {
      if (client !== Sync.client) return;
      setTimeout(() => Sync.onSession(event, session), 0);
    });
  },
  async onSession(event, session) {
    const prev = Sync.user && Sync.user.id;
    Sync.user = session ? session.user : null;
    if (!Sync.user) {
      Sync._mfaPending = false;
      Sync.stopPoll();
      Sync.setState(Sync.configured() ? 'signedout' : 'nocfg');
      if (prev && S.route === 'prefs' && hooks.refresh) hooks.refresh();
      return;
    }
    if (prev === Sync.user.id && !Sync._mfaPending) return;

    // Check if user has MFA enrolled and session is still AAL1
    try {
      if (Sync.client.auth.mfa && typeof Sync.client.auth.mfa.getAuthenticatorAssuranceLevel === 'function') {
        const { data } = await Sync.client.auth.mfa.getAuthenticatorAssuranceLevel();
        if (data && data.currentLevel === 'aal1' && data.nextLevel === 'aal2') {
          Sync._mfaPending = true;
          Sync.setState('signedout');
          if (S.route === 'prefs' && hooks.refresh) hooks.refresh();
          const verified = await Sync.promptMfaChallenge();
          if (!verified) return;
        }
      }
    } catch { /* ignore if MFA endpoint unsupported by server */ }

    Sync._mfaPending = false;
    Sync.lastAt = lsGet(Sync.uidKey('lastAt'), null);
    Sync.setState('synced');
    if (S.route === 'prefs' && hooks.refresh) hooks.refresh();
    Sync.startPoll();
    if (event === 'SIGNED_IN' || Sync.cfg().auto) Sync.run(event === 'SIGNED_IN' ? 'signin' : 'start');
  },

  /* ---------- Supabase TOTP MFA (2FA) ---------- */
  async mfaList() {
    if (!Sync.client || !Sync.client.auth.mfa) return [];
    const { data, error } = await Sync.client.auth.mfa.listFactors();
    if (error) throw error;
    return (data && data.totp) || [];
  },
  async promptMfaChallenge() {
    if (!Sync.client || !Sync.client.auth.mfa) return false;
    const factors = (await Sync.mfaList()).filter(f => f.status === 'verified');
    if (!factors.length) return true;
    const factor = factors[0];
    return new Promise(res => {
      let done = false;
      openModal({
        title: 'Two-factor authentication',
        size: 'sm',
        body: `<p class="muted">Enter the 6-digit code from your authenticator app to finish signing in.</p>
          <form id="mfa-chal" class="stack" style="gap:10px" novalidate>
            <div class="field"><label for="mfa-code">Verification code</label><input class="input" id="mfa-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="000000" autofocus></div>
            <div class="errmsg" id="mfa-err" hidden></div>
            <button type="submit" hidden></button>
          </form>`,
        footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-verify>Verify</button>`,
        onMount: (el, mm) => {
          const err = $('#mfa-err', el), inp = $('#mfa-code', el), btn = el.querySelector('[data-verify]');
          const submit = async () => {
            err.hidden = true;
            const code = inp.value.trim();
            if (!/^\d{6}$/.test(code)) { err.textContent = 'Enter a 6-digit code.'; err.hidden = false; return; }
            btn.disabled = true;
            try {
              const { data: ch, error: ce } = await Sync.client.auth.mfa.challenge({ factorId: factor.id });
              if (ce) throw ce;
              const { error: ve } = await Sync.client.auth.mfa.verify({ factorId: factor.id, challengeId: ch.id, code });
              if (ve) throw ve;
              done = true;
              Sync._mfaPending = false;
              mm.close();
              res(true);
            } catch (e) {
              err.textContent = (e && e.message) || 'Invalid code.';
              err.hidden = false;
              btn.disabled = false;
              inp.select();
            }
          };
          btn.onclick = submit;
          el.querySelector('#mfa-chal').onsubmit = e => { e.preventDefault(); submit(); };
        },
        onClose: () => { if (!done) res(false); },
      });
    });
  },
  async openMfaEnroll(onDone) {
    if (!Sync.client || !Sync.client.auth.mfa) return toast('2FA is not supported by this Supabase client.', 'warn');
    let enrolled;
    try {
      const { data, error } = await Sync.client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'My Life OS' });
      if (error) throw error;
      enrolled = data;
    } catch (e) {
      toast('Could not start 2FA setup: ' + ((e && e.message) || e), 'bad');
      return;
    }
    const qrSrc = enrolled.totp && enrolled.totp.qr_code ? enrolled.totp.qr_code : '';
    const secret = enrolled.totp && enrolled.totp.secret ? enrolled.totp.secret : '';
    let verified = false;
    openModal({
      title: 'Enable Two-Factor Authentication (TOTP)',
      size: 'sm',
      body: `<p class="muted" style="font-size:13px">Scan this QR code in Google Authenticator, Authy, 1Password, or Bitwarden, then enter the 6-digit code.</p>
        ${qrSrc ? `<div class="mfa-qr" style="margin:0 auto"><img src="${esc(qrSrc)}" alt="Authenticator QR code"></div>` : ''}
        ${secret ? `<div class="field"><label>Manual secret key</label><input class="input sm num" readonly value="${esc(secret)}"></div>` : ''}
        <form id="mfa-enr" class="stack" style="gap:10px" novalidate>
          <div class="field"><label for="mfa-enr-code">6-digit code</label><input class="input" id="mfa-enr-code" inputmode="numeric" maxlength="6" placeholder="000000" autofocus></div>
          <div class="errmsg" id="mfa-enr-err" hidden></div>
          <button type="submit" hidden></button>
        </form>`,
      footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-enr-ok>Verify &amp; enable</button>`,
      onMount: (el, mm) => {
        const err = $('#mfa-enr-err', el), inp = $('#mfa-enr-code', el), btn = el.querySelector('[data-enr-ok]');
        const run = async () => {
          err.hidden = true;
          const code = inp.value.trim();
          if (!/^\d{6}$/.test(code)) { err.textContent = 'Enter a 6-digit code.'; err.hidden = false; return; }
          btn.disabled = true;
          try {
            const { data: ch, error: ce } = await Sync.client.auth.mfa.challenge({ factorId: enrolled.id });
            if (ce) throw ce;
            const { error: ve } = await Sync.client.auth.mfa.verify({ factorId: enrolled.id, challengeId: ch.id, code });
            if (ve) throw ve;
            verified = true;
            toast('Two-factor authentication enabled');
            mm.close();
            onDone && onDone();
          } catch (e) {
            err.textContent = (e && e.message) || 'Verification failed.';
            err.hidden = false;
            btn.disabled = false;
          }
        };
        btn.onclick = run;
        el.querySelector('#mfa-enr').onsubmit = e => { e.preventDefault(); run(); };
      },
      onClose: async () => {
        if (!verified) {
          try { await Sync.client.auth.mfa.unenroll({ factorId: enrolled.id }); } catch { }
        }
      },
    });
  },

  redirectUrl() { return location.origin + location.pathname; },
  async signIn(email, password) { const { error } = await Sync.client.auth.signInWithPassword({ email, password }); if (error) throw error; },
  async signUp(email, password) { const { data, error } = await Sync.client.auth.signUp({ email, password, options: { emailRedirectTo: Sync.redirectUrl() } }); if (error) throw error; return !!data.session; },
  async magicLink(email) { const { error } = await Sync.client.auth.signInWithOtp({ email, options: { emailRedirectTo: Sync.redirectUrl() } }); if (error) throw error; },
  async signOut({ quiet } = {}) {
    await Sync.whenIdle();
    if (Sync.client) { try { await Sync.client.auth.signOut({ scope: 'local' }); } catch (e) { console.error(e); } }
    Sync.user = null;
    Sync._mfaPending = false;
    Sync.stopPoll();
    Sync.setState(Sync.configured() ? 'signedout' : 'nocfg');
    if (!quiet) toast('Signed out. Your data stays on this device.');
  },
  async eraseCloud() {
    if (!Sync.ready()) throw new Error('not signed in');
    if (!navigator.onLine) throw new TypeError('Failed to fetch');
    // Ensure updated_at exceeds any existing skewed timestamps so the server LWW trigger accepts every tombstone.
    let maxLocal = nowMs();
    STORES.forEach(s => { S.data[s].forEach(r => { if (r && Number(r.updatedAt) > maxLocal) maxLocal = Number(r.updatedAt); }); });
    const { data: maxRows } = await Sync.q(Sync.client.from('records').select('updated_at').eq('user_id', Sync.user.id).order('updated_at', { ascending: false }).limit(1));
    const maxCloud = maxRows && maxRows[0] ? Number(maxRows[0].updated_at) || 0 : 0;
    const ts = Math.max(nowMs(), maxLocal + 1, maxCloud + 1);
    await Sync.q(Sync.client.from('records').update({ deleted: true, data: {}, updated_at: ts }).eq('user_id', Sync.user.id).eq('deleted', false));
  },
  async setDemo(on) {
    Sync.setCfg({ demo: on });
    if (on) {
      for (const s of STORES) {
        if (s === 'meta') continue;
        for (const r of S.data[s]) {
          if (r.demo || (s === 'lists' && (r.items || []).some(i => i && i.demo))) {
            await DB.put('outbox', Sync.entry(s, r.id, 'put'));
          }
        }
      }
      Sync.updatePending();
      Sync.schedule(300);
    }
  },

  /* ---------- timers & events ---------- */
  startPoll() {
    Sync.stopPoll();
    Sync.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && Sync.ready() && Sync.cfg().auto) Sync.run('poll');
    }, SYNC_POLL_MS);
  },
  stopPoll() { clearInterval(Sync.pollTimer); Sync.pollTimer = null; },
  wire() {
    if (Sync.wired) return;
    Sync.wired = true;
    window.addEventListener('online', () => {
      if (!Sync.configured()) return;
      if (!Sync.client) { Sync.connect(); return; }
      if (Sync.ready() && Sync.cfg().auto) Sync.run('online');
      else if (Sync.state === 'offline') Sync.setState(Sync.ready() ? 'synced' : 'signedout');
    });
    window.addEventListener('offline', () => { if (Sync.configured()) Sync.setState('offline'); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Sync.ready() && Sync.cfg().auto && Date.now() - Sync.lastRun > 15000) Sync.run('visible');
    });
    window.addEventListener('beforeunload', e => {
      if (Sync.ready() && Sync.pendingCount > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    const content = $('#content');
    if (content) {
      content.addEventListener('focusout', () => setTimeout(() => {
        const a = document.activeElement;
        if (Sync.deferredRefresh && !(a && a.closest && a.closest('#content') && a.matches('input, textarea, select, [contenteditable]'))) {
          Sync.refreshUI();
        }
      }, 60));
    }
    const ind = $('#sync-ind');
    if (ind) {
      ind.onclick = () => {
        hooks.go && hooks.go('prefs');
        setTimeout(() => { const s = $('#sync-sec'); s && s.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
      };
    }
  },

  /* ---------- status UI ---------- */
  setState(st, msg = '') { Sync.state = st; Sync.error = msg; Sync.paint(); },
  statusText() {
    switch (Sync.state) {
      case 'nocfg': return 'Not configured';
      case 'signedout': return Sync._mfaPending ? '2FA verification needed' : 'Signed out';
      case 'syncing': return 'Syncing…';
      case 'synced': return Sync.lastAt ? `Synced at ${new Date(Sync.lastAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Signed in';
      case 'offline': return 'Offline';
      case 'choose': return 'Action needed: choose how to sync';
      case 'error': return `Error: ${Sync.error}`;
      default: return '';
    }
  },
  paint() {
    const st = Sync.state, txt = Sync.statusText();
    const ind = $('#sync-ind');
    if (ind) {
      ind.hidden = st === 'nocfg' || st === 'off';
      ind.dataset.st = st;
      const pendSuffix = Sync.pendingCount > 0 ? ` (${Sync.pendingCount} pending)` : '';
      ind.title = 'Cloud sync: ' + txt + pendSuffix;
      const lbl = ind.querySelector('.lbl');
      if (lbl) {
        lbl.textContent = { synced: 'Synced', syncing: 'Syncing…', offline: 'Offline', error: 'Sync error', choose: 'Sync paused', signedout: 'Signed out' }[st] || 'Sync';
      }
      const badge = ind.querySelector('.pending-badge');
      if (badge) {
        badge.hidden = !Sync.pendingCount || st === 'nocfg' || st === 'off';
        badge.textContent = String(Sync.pendingCount);
      }
      const svg = ind.querySelector('svg');
      if (svg) svg.outerHTML = ic(st === 'offline' || st === 'error' ? 'cloudOff' : 'cloud');
    }
    const pill = $('#sync-status');
    if (pill) {
      pill.className = 'pill ' + ({ synced: 'good', syncing: 'info', offline: 'warn', choose: 'warn', error: 'bad' }[st] || '');
      pill.innerHTML = '<span class="dot"></span>';
      pill.append(txt);
    }
    const pend = $('#sync-pending');
    if (pend) pend.textContent = Sync.pendingCount && st !== 'nocfg' ? `${Sync.pendingCount} change${Sync.pendingCount === 1 ? '' : 's'} waiting to upload` : '';
    const ch = $('[data-sync-choose]');
    if (ch) ch.style.display = st === 'choose' ? '' : 'none';
  },
  renderSettings(box) {
    if (!box) return;
    const c = Sync.cfg(), u = Sync.user;
    const vaultOffWarn = Vault.header() && !c.vault
      ? `<div class="banner warn" style="margin:0">${ic('lock')}<span><b>Vault sync is off.</b> Your Vault is stored on this device only and is not backed up to Supabase. Back up regularly or enable Vault sync in Records &amp; Lists → Vault → Settings.</span></div>`
      : '';
    const authBlock = !Sync.configured() ? '' : u ? `
      <div class="stack" style="gap:12px;padding-top:12px;border-top:1px solid var(--border)">
        <div class="row"><div style="flex:1;min-width:min(200px, 100%)">Signed in as <b id="sync-email"></b></div><button class="btn sm" data-sync-out>Sign out</button></div>
        <div class="row"><button class="btn primary sm" data-sync-now>${ic('refresh')} Sync now</button><button class="btn sm" data-sync-choose style="display:none">Choose how to sync…</button></div>
        ${Sync._mfaPending ? `<div class="banner warn" style="margin:0">${ic('shield')}<span>Two-factor authentication is required before syncing.</span><button class="btn sm primary" style="margin-left:auto" data-mfa-finish>Verify 2FA code</button></div>` : ''}
        <label class="row nowrap" style="gap:10px"><button class="switch ${c.auto ? 'on' : ''}" role="switch" aria-checked="${!!c.auto}" data-sync-auto aria-label="Auto-sync"></button><span style="min-width:0;flex:1">Auto-sync <span class="muted" style="font-size:12.5px">on start, every minute while open, when back online and shortly after each change</span></span></label>
        <label class="row nowrap" style="gap:10px"><button class="switch ${c.demo ? 'on' : ''}" role="switch" aria-checked="${!!c.demo}" data-sync-demo aria-label="Upload demo data"></button><span style="min-width:0;flex:1">Upload demo data <span class="muted" style="font-size:12.5px">off by default: sample records stay on this device</span></span></label>
        <div class="mfa-box" id="mfa-box"><div class="row" style="justify-content:space-between;gap:6px"><b style="font-size:13px">${ic('shield')} Two-factor authentication (TOTP)</b><span class="muted" style="font-size:12px" id="mfa-state">Checking…</span></div><div id="mfa-actions"></div></div>
      </div>` : `
      <form class="stack" data-sync-auth style="gap:12px;max-width:640px;padding-top:12px;border-top:1px solid var(--border)" novalidate>
        <div class="auth-brand">${Brand.mark(34)}<div><div style="font-weight:650;font-size:14.5px">Sign in to My Life OS</div><div class="muted" style="font-size:12.5px">Use the account you created for your own Supabase project.</div></div></div>
        <div class="sync-grid">
          <div class="field"><label for="sy-email">Email</label><input class="input" id="sy-email" type="email" autocomplete="email" placeholder="you@example.com"></div>
          <div class="field"><label for="sy-pass">Password</label><input class="input" id="sy-pass" type="password" autocomplete="current-password" placeholder="At least 6 characters"></div>
        </div>
        <div class="row"><button class="btn primary sm" type="submit">Sign in</button><button class="btn sm" type="button" data-sync-signup>Create account</button><button class="btn sm ghost" type="button" data-sync-magic>Email me a magic link</button></div>
        <div class="errmsg" id="sy-err" hidden></div>
      </form>`;

    box.innerHTML = `
      <div class="row"><span class="pill" id="sync-status"></span><span class="muted" id="sync-pending" style="font-size:12.5px"></span></div>
      ${vaultOffWarn}
      <form class="stack" data-sync-cfg style="gap:12px;max-width:640px" novalidate>
        <div class="sync-grid">
          <div class="field"><label for="sy-url">Project URL</label><input class="input" id="sy-url" placeholder="https://abcd1234.supabase.co" value="${esc(c.url)}" autocomplete="off" spellcheck="false"></div>
          <div class="field"><label for="sy-key">Anon / publishable key</label><input class="input" id="sy-key" type="password" placeholder="sb_publishable_… or eyJ…" value="${esc(c.key)}" autocomplete="off" spellcheck="false"></div>
        </div>
        <div class="hint">Find both in Supabase under Project Settings → API (or Data API and API Keys). Use the public <b>anon</b> or <b>publishable</b> key only, never the service_role or secret key. They're saved in this browser only and are never synced.</div>
        <div class="row"><button class="btn sm" type="submit">${Sync.configured() ? 'Save and reconnect' : 'Connect'}</button>${Sync.configured() ? '<button class="btn sm ghost" type="button" data-sync-forget>Disconnect</button><button class="btn sm ghost" type="button" data-sync-expcfg>Export config</button>' : ''}<button class="btn sm ghost" type="button" data-sync-impcfg>Import config</button></div>
      </form>${authBlock}`;

    const em = $('#sync-email', box);
    if (em) em.textContent = u.email || '';
    Sync.paint();

    // Connection settings
    box.querySelector('[data-sync-cfg]').onsubmit = async e => {
      e.preventDefault();
      const url = $('#sy-url', box).value.trim().replace(/\/+$/, ''), key = $('#sy-key', box).value.trim();
      if (!/^https:\/\/[^\s/]+$/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url)) return toast('Enter your project URL, e.g. https://abcd1234.supabase.co', 'warn');
      if (!key) return toast('Paste your anon / publishable key.', 'warn');
      if (Sync.isSecretKey(key)) return toast("That's a secret (service_role) key. Never put it in a web page. Use the anon / publishable key.", 'bad');
      const old = Sync.cfg();
      if (old.url !== url) { if (Sync.user) await Sync.signOut({ quiet: true }); Sync.clearSession(); }
      Sync.setCfg({ url, key });
      await Sync.connect();
      hooks.refresh && hooks.refresh();
      toast('Connection saved');
    };
    const fg = box.querySelector('[data-sync-forget]');
    if (fg) fg.onclick = async () => {
      const pendMsg = Sync.pendingCount > 0 ? ` Warning: ${Sync.pendingCount} unsynced local change${Sync.pendingCount === 1 ? '' : 's'} have not reached the cloud yet.` : '';
      if (!(await confirmBox({ title: 'Disconnect cloud sync?', message: 'This device stops syncing and forgets the project URL and key. Your data stays on this device and in the cloud.' + pendMsg, okText: 'Disconnect', danger: false }))) return;
      if (Sync.user) await Sync.signOut({ quiet: true });
      Sync.teardown();
      Sync.clearSession();
      Sync.setCfg({ url: '', key: '' });
      Sync.setState('nocfg');
      hooks.refresh && hooks.refresh();
      toast('Cloud sync disconnected');
    };

    const expCfgBtn = box.querySelector('[data-sync-expcfg]');
    if (expCfgBtn) expCfgBtn.onclick = async () => {
      try {
        const json = Sync.exportConfigJSON();
        const { exportModal } = await import('./core/ui.js');
        exportModal('Sync connection config', 'my-life-os-sync-config.json', json, 'application/json');
      } catch (e) { toast(e.message, 'bad'); }
    };
    box.querySelector('[data-sync-impcfg]').onclick = () => {
      openModal({
        title: 'Import sync connection config',
        size: 'sm',
        body: `<p class="muted" style="font-size:13px">Restore your Supabase URL and public anon key (no password or secret keys).</p>
          <input type="file" accept=".json,application/json" id="sy-cfg-file" class="input" style="padding:6px">
          <textarea class="input code-out" id="sy-cfg-txt" placeholder='{"app":"my-life-os-sync","url":"https://...","key":"..."}' style="min-height:110px"></textarea>
          <div class="errmsg" id="sy-cfg-err" hidden></div>`,
        footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-go>Import &amp; connect</button>`,
        onMount: (el, mm) => {
          $('#sy-cfg-file', el).onchange = ev => {
            const f = ev.target.files[0];
            if (!f) return;
            const r = new FileReader();
            r.onload = () => { $('#sy-cfg-txt', el).value = r.result; };
            r.readAsText(f);
          };
          el.querySelector('[data-go]').onclick = async () => {
            const err = $('#sy-cfg-err', el);
            err.hidden = true;
            try {
              await Sync.importConfigJSON($('#sy-cfg-txt', el).value);
              mm.close();
              hooks.refresh && hooks.refresh();
              toast('Sync connection imported');
            } catch (e) {
              err.textContent = e.message;
              err.hidden = false;
            }
          };
        },
      });
    };

    // Auth
    const af = box.querySelector('[data-sync-auth]');
    if (af) {
      const err = $('#sy-err', box);
      const creds = (needPass = true) => {
        const email = $('#sy-email', box).value.trim(), pass = $('#sy-pass', box).value;
        err.hidden = true;
        if (!/^\S+@\S+\.\S+$/.test(email)) { err.textContent = 'Enter a valid email address.'; err.hidden = false; return null; }
        if (needPass && pass.length < 6) { err.textContent = 'Password must be at least 6 characters.'; err.hidden = false; return null; }
        return { email, pass };
      };
      const busy = async fn => {
        if (!Sync.client) {
          err.textContent = Sync.state === 'offline' ? "You're offline." : 'Not connected to Supabase yet. Check the URL and key.';
          err.hidden = false;
          return;
        }
        af.querySelectorAll('button').forEach(b => b.disabled = true);
        try { await fn(); } catch (e) { err.textContent = Sync.authMessage(e); err.hidden = false; }
        finally { af.querySelectorAll('button').forEach(b => b.disabled = false); }
      };
      af.onsubmit = e => { e.preventDefault(); const c2 = creds(); if (c2) busy(async () => { await Sync.signIn(c2.email, c2.pass); toast('Signed in'); }); };
      af.querySelector('[data-sync-signup]').onclick = () => { const c2 = creds(); if (c2) busy(async () => { const live = await Sync.signUp(c2.email, c2.pass); toast(live ? 'Account created and signed in' : 'Check your email to confirm your account, then sign in.', live ? 'good' : 'info'); }); };
      af.querySelector('[data-sync-magic]').onclick = () => { const c2 = creds(false); if (c2) busy(async () => { await Sync.magicLink(c2.email); toast('Magic link sent. Open it in this browser to sign in.', 'info'); }); };
    }
    const out = box.querySelector('[data-sync-out]');
    if (out) out.onclick = async () => {
      if (Sync.pendingCount > 0) {
        const ok = await confirmBox({
          title: 'Unsynced changes waiting',
          message: `You have ${Sync.pendingCount} local change${Sync.pendingCount === 1 ? '' : 's'} not yet uploaded to the cloud. Sign out anyway? (Your local data stays on this device.)`,
          okText: 'Sign out',
          danger: false,
        });
        if (!ok) return;
      }
      await Sync.signOut();
      hooks.refresh && hooks.refresh();
    };
    const now = box.querySelector('[data-sync-now]'); if (now) now.onclick = () => Sync.request('manual');
    const ch = box.querySelector('[data-sync-choose]'); if (ch) ch.onclick = () => Sync.request('choose');
    const mfaFin = box.querySelector('[data-mfa-finish]');
    if (mfaFin) mfaFin.onclick = async () => {
      if (await Sync.promptMfaChallenge()) {
        Sync.setState('synced');
        Sync.startPoll();
        Sync.run('mfa');
        hooks.refresh && hooks.refresh();
      }
    };
    const au = box.querySelector('[data-sync-auto]');
    if (au) au.onclick = () => {
      const on = !Sync.cfg().auto;
      Sync.setCfg({ auto: on });
      au.classList.toggle('on', on);
      au.setAttribute('aria-checked', String(on));
      if (on) Sync.run('auto-on');
    };
    const dm = box.querySelector('[data-sync-demo]');
    if (dm) dm.onclick = async () => {
      const on = !Sync.cfg().demo;
      dm.classList.toggle('on', on);
      dm.setAttribute('aria-checked', String(on));
      await Sync.setDemo(on);
      toast(on ? 'Demo data will be uploaded' : 'New demo data stays on this device. Demo data already uploaded stays in the cloud until you remove it.', 'info');
    };

    // Load TOTP MFA status if signed in
    if (u && Sync.client && Sync.client.auth.mfa) {
      const stEl = $('#mfa-state', box), actEl = $('#mfa-actions', box);
      Sync.mfaList().then(factors => {
        if (!box.isConnected) return;
        const verified = factors.filter(f => f.status === 'verified');
        if (verified.length) {
          stEl.innerHTML = `<span class="pill good">Enabled</span>`;
          actEl.innerHTML = `<div class="row"><span class="muted" style="font-size:12.5px">Authenticator app linked.</span><button class="btn sm danger" data-mfa-off="${esc(verified[0].id)}">Disable 2FA</button></div>`;
          actEl.querySelector('[data-mfa-off]').onclick = async e => {
            if (!(await confirmBox({ title: 'Disable 2FA?', message: 'Your Supabase account will no longer require an authenticator code on sign-in.', okText: 'Disable 2FA' }))) return;
            try {
              const { error } = await Sync.client.auth.mfa.unenroll({ factorId: e.currentTarget.dataset.mfaOff });
              if (error) throw error;
              toast('Two-factor authentication disabled', 'info');
              hooks.refresh && hooks.refresh();
            } catch (err) { toast('Could not disable 2FA: ' + (err.message || err), 'bad'); }
          };
        } else {
          stEl.textContent = 'Not enabled';
          actEl.innerHTML = `<div class="row"><button class="btn sm" data-mfa-on>${ic('shield')} Enable authenticator 2FA</button></div>`;
          actEl.querySelector('[data-mfa-on]').onclick = () => Sync.openMfaEnroll(() => hooks.refresh && hooks.refresh());
        }
      }).catch(() => {
        if (stEl) stEl.textContent = 'Unavailable';
      });
    }
  },
  isSecretKey(key) {
    if (/^sb_secret_/i.test(key)) return true;
    try { const p = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); return p.role === 'service_role'; } catch { return false; }
  },
  authMessage(e) {
    const m = String((e && e.message) || e || '');
    if (Sync.errorKind(e) === 'network') return "Can't reach Supabase. Check your connection and the project URL.";
    if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
    if (/email not confirmed/i.test(m)) return 'Confirm your email first (check your inbox), then sign in.';
    if (/already registered|already exists/i.test(m)) return 'An account with this email already exists. Sign in instead.';
    if (/invalid api key|no api key/i.test(m)) return 'The anon / publishable key is not valid for this project.';
    return m || 'Something went wrong.';
  },
};
