/* Core DOM, escaping, date, and currency utilities. */
import { S } from '../state.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/** Validate CSS color values (hex or CSS custom properties) before interpolating into style attributes. */
export const safeColor = (c, fallback = 'var(--accent)') => {
  const s = String(c ?? '').trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) return s;
  if (/^var\(--[a-z0-9-]+\)$/i.test(s)) return s;
  return fallback;
};

/** Split a `prefix:id` token without truncating IDs that contain colons. */
export const splitPair = (str) => {
  const s = String(str ?? '');
  const idx = s.indexOf(':');
  return idx < 0 ? [s, ''] : [s.slice(0, idx), s.slice(idx + 1)];
};

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const pad = n => String(n).padStart(2, '0');
export const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
export const sum = (arr, f = x => x) => arr.reduce((a, x) => a + (Number(f(x)) || 0), 0);
export const groupBy = (arr, f) => arr.reduce((m, x) => {
  const k = f(x);
  (m[k] = m[k] || []).push(x);
  return m;
}, {});
export const debounce = (fn, ms) => {
  let t;
  const debounced = (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  debounced.cancel = () => clearTimeout(t);
  return debounced;
};
export const lsGet = (k, d) => {
  try {
    const v = localStorage.getItem('lifeos:' + k);
    return v == null ? d : JSON.parse(v);
  } catch {
    return d;
  }
};
export const lsSet = (k, v) => {
  try { localStorage.setItem('lifeos:' + k, JSON.stringify(v)); } catch { }
};
export const lsDel = (k) => {
  try { localStorage.removeItem('lifeos:' + k); } catch { }
};
export const clone = o => JSON.parse(JSON.stringify(o));

/* ---------- Dates (local YYYY-MM-DD keys) ---------- */
export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const D = {
  key(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; },
  parse(k) {
    const [y, m, d] = String(k || '').split('-').map(Number);
    if (!y || !m || !d) return new Date(NaN);
    return new Date(y, m - 1, d);
  },
  valid(k) { return /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !Number.isNaN(D.parse(k).getTime()); },
  today() { return D.key(); },
  add(k, n) { const d = D.parse(k); if (Number.isNaN(d.getTime())) return k; d.setDate(d.getDate() + n); return D.key(d); },
  addMonths(k, n) {
    const d = D.parse(k);
    if (Number.isNaN(d.getTime())) return k;
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    return D.key(d);
  },
  diff(a, b) { return Math.round((D.parse(b) - D.parse(a)) / 864e5); },
  ym(k) { return String(k).slice(0, 7); },
  ymAdd(ym, n) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  },
  ymLabel(ym, short) {
    const [y, m] = ym.split('-').map(Number);
    return short ? MONTHS[m - 1].slice(0, 3) + (short === 'y' ? ' ' + String(y).slice(2) : '') : `${MONTHS[m - 1]} ${y}`;
  },
  daysInMonth(ym) { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); },
  weekStart(k) {
    const d = D.parse(k);
    const ws = S.settings.weekStart;
    d.setDate(d.getDate() - ((d.getDay() - ws + 7) % 7));
    return D.key(d);
  },
  dowOrder() { const ws = S.settings.weekStart; return [0, 1, 2, 3, 4, 5, 6].map(i => (i + ws) % 7); },
  fmt(k) {
    if (!k) return '';
    const d = D.parse(k);
    if (Number.isNaN(d.getTime())) return String(k);
    const dd = pad(d.getDate()), mm = pad(d.getMonth() + 1), y = d.getFullYear();
    switch (S.settings.dateFormat) {
      case 'MM/DD/YYYY': return `${mm}/${dd}/${y}`;
      case 'YYYY-MM-DD': return `${y}-${mm}-${dd}`;
      case 'D MMM YYYY': return `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)} ${y}`;
      default: return `${dd}/${mm}/${y}`;
    }
  },
  short(k) { const d = D.parse(k); return Number.isNaN(d.getTime()) ? String(k) : `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`; },
  long(k) {
    const d = D.parse(k);
    if (Number.isNaN(d.getTime())) return String(k);
    return `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  },
  rel(k) {
    if (!k) return '';
    const n = D.diff(D.today(), k);
    if (n === 0) return 'Today';
    if (n === 1) return 'Tomorrow';
    if (n === -1) return 'Yesterday';
    if (n > 1 && n < 7) return DOW[D.parse(k).getDay()];
    if (n < 0 && n > -30) return `${-n} days ago`;
    return D.short(k) + (D.parse(k).getFullYear() !== new Date().getFullYear() ? ' ' + D.parse(k).getFullYear() : '');
  },
  time12(t) {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
  },
  range(a, b) {
    const out = [];
    if (!D.valid(a) || !D.valid(b) || a > b) return out;
    let guard = 0;
    for (let k = a; k <= b && guard++ < 5000; k = D.add(k, 1)) out.push(k);
    return out;
  },
};

/* ---------- Money ---------- */
export const CURRENCIES = {
  INR: ['₹', 'en-IN'], USD: ['$', 'en-US'], EUR: ['€', 'de-DE'],
  GBP: ['£', 'en-GB'], JPY: ['¥', 'ja-JP'], AED: ['AED', 'en-AE'],
  SGD: ['S$', 'en-SG'], AUD: ['A$', 'en-AU'], CAD: ['C$', 'en-CA'],
};
export const fmtCache = {};
export function money(n, opts = {}) {
  const cur = S.settings.currency || 'INR';
  const loc = (CURRENCIES[cur] || CURRENCIES.INR)[1];
  const key = cur + (opts.compact ? 'c' : '') + (opts.dec ? 'd' : '');
  if (!fmtCache[key]) {
    fmtCache[key] = new Intl.NumberFormat(loc, {
      style: 'currency',
      currency: cur,
      maximumFractionDigits: opts.compact ? 1 : (opts.dec ? 2 : 0),
      minimumFractionDigits: 0,
      notation: opts.compact ? 'compact' : 'standard',
    });
  }
  const v = fmtCache[key].format(Math.abs(n || 0));
  return (n < 0 ? '−' : (opts.sign && n > 0 ? '+' : '')) + v;
}
export const curSym = () => (CURRENCIES[S.settings.currency] || CURRENCIES.INR)[0];
export const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
