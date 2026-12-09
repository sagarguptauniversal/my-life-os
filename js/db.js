/* IndexedDB persistence wrapper (my-life-os v3) and state CRUD helpers. */
import { S, STORES, DB_VERSION, DEFAULT_WIDGETS, DEFAULT_SETTINGS } from './state.js';
import { uid, clone, nowMs } from './core/utils.js';
import { toast } from './core/ui.js';

const hooks = {
  syncTrack: null,
  syncSettingsBaseline: null,
  syncSettingsChanged: null,
  refresh: null,
  sealRecord: null,
};

export function registerDBHooks(h) {
  Object.assign(hooks, h);
}

export const DB = {
  db: null,
  ok: true,
  open() {
    return new Promise(res => {
      let settled = false;
      const done = v => { if (!settled) { settled = true; res(v); } };
      try {
        const r = indexedDB.open('my-life-os', DB_VERSION);
        r.onupgradeneeded = () => {
          const db = r.result;
          STORES.forEach(s => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); });
          if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'key' });
        };
        r.onsuccess = () => {
          DB.db = r.result;
          DB.db.onversionchange = () => {
            DB.db.close();
            DB.db = null;
            toast('My Life OS was updated in another tab. Reload this tab to keep saving.', 'warn');
          };
          done(true);
        };
        r.onerror = () => { DB.ok = false; done(false); };
        r.onblocked = () => {
          toast('Please close other My Life OS tabs so the storage upgrade can finish.', 'warn');
          setTimeout(() => { if (!settled) { DB.ok = false; done(false); } }, 10000);
        };
      } catch {
        DB.ok = false;
        done(false);
      }
    });
  },
  get(store, key) { return DB.tx(store, 'readonly', os => os.get(key)); },
  delMany(store, keys) { return DB.tx(store, 'readwrite', os => { keys.forEach(k => os.delete(k)); }); },
  tx(store, mode, fn) {
    if (!DB.db) return Promise.resolve(null);
    return new Promise((res, rej) => {
      try {
        const t = DB.db.transaction(store, mode);
        const os = t.objectStore(store);
        const r = fn(os);
        t.oncomplete = () => res(r && r.result);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      } catch (e) { rej(e); }
    });
  },
  all(store) { return DB.tx(store, 'readonly', os => os.getAll()).then(r => r || []); },
  put(store, obj) { return DB.tx(store, 'readwrite', os => os.put(obj)); },
  putMany(store, arr) { return DB.tx(store, 'readwrite', os => { arr.forEach(o => os.put(o)); }); },
  del(store, id) { return DB.tx(store, 'readwrite', os => os.delete(id)); },
  clear(store) { return DB.tx(store, 'readwrite', os => os.clear()); },
};

const SNAPSHOTS = new Map();

export function setSnapshot(coll, rec) {
  if (rec && rec.id != null) SNAPSHOTS.set(coll + '|' + rec.id, clone(rec));
}

export function clearSnapshots(coll) {
  if (!coll) { SNAPSHOTS.clear(); return; }
  const prefix = coll + '|';
  for (const k of SNAPSHOTS.keys()) { if (k.startsWith(prefix)) SNAPSHOTS.delete(k); }
}

export async function loadAll() {
  SNAPSHOTS.clear();
  for (const s of STORES) {
    S.data[s] = await DB.all(s);
    if (s !== 'meta') S.data[s].forEach(r => { if (!(r && r._zk)) setSnapshot(s, r); });
  }
  const st = S.data.meta.find(m => m.id === 'settings');
  S.settings = Object.assign(clone(DEFAULT_SETTINGS), st || {});
  DEFAULT_WIDGETS.forEach(id => {
    if (!S.settings.widgets.find(w => w.id === id)) S.settings.widgets.push({ id, on: true });
  });
  hooks.syncSettingsBaseline && hooks.syncSettingsBaseline();
}

export const nextTs = prev => Math.max(nowMs(), (Number(prev) || 0) + 1);

export async function saveSettings() {
  const changed = hooks.syncSettingsChanged ? hooks.syncSettingsChanged() : true;
  if (changed) S.settings.updatedAt = nextTs(S.settings.updatedAt);
  await DB.put('meta', S.settings);
  if (changed && hooks.syncTrack) await hooks.syncTrack('meta', 'settings', 'put', S.settings, null);
}

export async function save(coll, obj, opts = {}) {
  if (!obj.id) obj.id = uid();
  if (!obj.createdAt) obj.createdAt = nowMs();
  const arr = S.data[coll];
  const i = arr.findIndex(x => x.id === obj.id);
  const prev = SNAPSHOTS.get(coll + '|' + obj.id) || null;
  obj.updatedAt = nextTs(Math.max(obj.updatedAt || 0, i >= 0 ? arr[i].updatedAt || 0 : 0));
  if (i >= 0) arr[i] = obj; else arr.push(obj);
  setSnapshot(coll, obj);
  try {
    const toWrite = hooks.sealRecord ? await hooks.sealRecord(coll, obj) : obj;
    await DB.put(coll, toWrite);
    if (hooks.syncTrack) await hooks.syncTrack(coll, obj.id, 'put', obj, prev);
  } catch (e) {
    toast('Could not save. Your browser storage may be full or blocked.', 'bad');
    console.error(e);
  }
  if (!opts.silent && hooks.refresh) hooks.refresh();
  return obj;
}

export async function removeItem(coll, id, opts = {}) {
  const rec = S.data[coll].find(x => x.id === id);
  S.data[coll] = S.data[coll].filter(x => x.id !== id);
  SNAPSHOTS.delete(coll + '|' + id);
  try {
    await DB.del(coll, id);
    if (hooks.syncTrack) await hooks.syncTrack(coll, id, 'del', rec, rec);
  } catch (e) {
    console.error(e);
  }
  if (!opts.silent && hooks.refresh) hooks.refresh();
}

export const byId = (coll, id) => S.data[coll].find(x => x.id === id);
