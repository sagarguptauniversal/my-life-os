/* Habits domain helpers. */
import { S } from '../state.js';
import { D, sum, pct, esc } from '../core/utils.js';
import { toast } from '../core/ui.js';
import { save } from '../db.js';

export const H = {
  active: () => S.data.habits.filter(h => !h.archived),
  pkey(h, k) { return h.freq === 'weekly' ? D.weekStart(k) : h.freq === 'monthly' ? D.ym(k) : k; },
  count(h, k) {
    const log = h.log || {};
    if (h.freq === 'daily') return log[k] || 0;
    const p = H.pkey(h, k);
    return sum(Object.entries(log).filter(([d]) => H.pkey(h, d) === p), ([, c]) => c);
  },
  target: h => Math.max(1, Number(h.target) || 1),
  doneOn: (h, k) => H.count(h, k) >= H.target(h),
  prevPeriod(h, k) { return h.freq === 'weekly' ? D.add(D.weekStart(k), -1) : h.freq === 'monthly' ? D.add(D.ym(k) + '-01', -1) : D.add(k, -1); },
  started(h) { return D.key(new Date(h.createdAt || Date.now())); },
  streak(h, from = D.today()) {
    let k = from, n = 0;
    if (!H.doneOn(h, k)) k = H.prevPeriod(h, k);
    let guard = 0;
    while (H.doneOn(h, k) && guard++ < 2000) { n++; k = H.prevPeriod(h, k); }
    return n;
  },
  best(h) {
    const keys = Object.keys(h.log || {}).sort();
    if (!keys.length) return 0;
    let best = 0, k = keys[0], cur = 0;
    const end = D.today();
    let guard = 0;
    const seen = new Set();
    while (k <= end && guard++ < 3000) {
      const p = H.pkey(h, k);
      if (!seen.has(p)) {
        seen.add(p);
        if (H.doneOn(h, k)) { cur++; best = Math.max(best, cur); }
        else if (p !== H.pkey(h, end)) cur = 0;
      }
      k = D.add(k, 1);
    }
    return best;
  },
  async tick(h, k = D.today(), delta) {
    h.log = h.log || {};
    const t = H.target(h);
    if (delta == null) {
      if (h.freq === 'daily' && t === 1) delta = (h.log[k] || 0) >= 1 ? -1 : 1;
      else delta = H.doneOn(h, k) && h.freq === 'daily' ? -(h.log[k] || 0) : 1;
    }
    h.log[k] = Math.max(0, (h.log[k] || 0) + delta);
    if (!h.log[k]) delete h.log[k];
    await save('habits', h);
    if (H.doneOn(h, k) && delta > 0) {
      const s = H.streak(h, k);
      if (s > 1 && [3, 7, 14, 21, 30, 50, 100].includes(s)) {
        toast(`${s}-${h.freq === 'daily' ? 'day' : h.freq === 'weekly' ? 'week' : 'month'} streak on ${esc(h.name)}. Keep going!`, 'good');
      }
    }
  },
  dayPct(k = D.today()) {
    const hs = H.active().filter(h => H.started(h) <= k);
    if (!hs.length) return null;
    return pct(hs.filter(h => H.doneOn(h, k)).length, hs.length);
  },
  dailyRate(k) {
    const hs = H.active().filter(h => h.freq === 'daily' && H.started(h) <= k);
    if (!hs.length) return null;
    return pct(hs.filter(h => H.doneOn(h, k)).length, hs.length);
  },
  consistency(h, days = 30) {
    const end = D.today();
    let start = D.add(end, -(days - 1));
    if (H.started(h) > start) start = H.started(h);
    if (h.freq === 'daily') {
      const ks = D.range(start, end);
      const done = ks.filter(k => H.doneOn(h, k)).length;
      return { done, total: ks.length, pct: pct(done, ks.length) };
    }
    const ps = [...new Set(D.range(start, end).map(k => H.pkey(h, k)))];
    const done = ps.filter(p => H.doneOn(h, h.freq === 'weekly' ? p : p + '-01')).length;
    return { done, total: ps.length, pct: pct(done, ps.length) };
  },
  missedThisWeek(h) {
    if (h.freq !== 'daily') return 0;
    const ws = D.weekStart(D.today());
    const st = H.started(h) > ws ? H.started(h) : ws;
    return D.range(st, D.add(D.today(), -1)).filter(k => !H.doneOn(h, k)).length;
  },
};
