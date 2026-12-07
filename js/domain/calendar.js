/* Events, records renewal/date helpers, and unified daily agenda. */
import { S } from '../state.js';
import { D, money } from '../core/utils.js';
import { T } from './tasks.js';
import { G } from './goals.js';

export const E = {
  occursOn(ev, k) {
    if (!ev.date || k < ev.date) return false;
    if (ev.until && k > ev.until) return false;
    if (ev.date === k) return true;
    const a = D.parse(ev.date), b = D.parse(k);
    switch (ev.recur) {
      case 'daily': return true;
      case 'weekly': return a.getDay() === b.getDay();
      case 'monthly': return a.getDate() === b.getDate();
      case 'yearly': return a.getDate() === b.getDate() && a.getMonth() === b.getMonth();
      default: return false;
    }
  },
  on(k) {
    return S.data.events
      .filter(e => E.occursOn(e, k))
      .sort((a, b) => (a.allDay ? '' : a.time || '').localeCompare(b.allDay ? '' : b.time || ''));
  },
};

export function recordItemsOfKind(kind) {
  return S.data.lists.filter(l => l.kind === kind).flatMap(l => l.items || []);
}

export function importantDatesOn(k) {
  const d = D.parse(k);
  return recordItemsOfKind('dates').filter(it => {
    if (!it.date) return false;
    const x = D.parse(it.date);
    return it.yearly !== false ? x.getDate() === d.getDate() && x.getMonth() === d.getMonth() && it.date <= k : it.date === k;
  });
}

export function nextRenewal(sub, from = D.today()) {
  if (!sub.next) return null;
  let k = sub.next, g = 0;
  while (k < from && g++ < 500) {
    k = sub.cycle === 'Yearly' ? D.addMonths(k, 12) : sub.cycle === 'Weekly' ? D.add(k, 7) : sub.cycle === 'Quarterly' ? D.addMonths(k, 3) : D.addMonths(k, 1);
  }
  return k;
}

export function renewalsOn(k) {
  return recordItemsOfKind('subscriptions').filter(s => s.active !== false && s.next && s.next <= k && nextRenewal(s, k) === k);
}

export function agendaOn(k) {
  const items = [];
  E.on(k).forEach(e => items.push({ kind: 'ev', time: e.allDay ? '' : e.time, title: e.title, ref: e, color: e.color }));
  S.data.tasks.filter(t => t.due === k).forEach(t => items.push({ kind: 'tk', time: t.time || '', title: t.title, ref: t, done: T.done(t) }));
  S.data.goals.filter(g => g.target === k && !G.done(g)).forEach(g => items.push({ kind: 'dl', time: '', title: 'Goal deadline: ' + g.title, ref: g }));
  importantDatesOn(k).forEach(d => items.push({ kind: 'dt', time: '', title: d.title + (d.type ? ` (${d.type})` : ''), ref: d }));
  renewalsOn(k).forEach(s => items.push({ kind: 'sub', time: '', title: `${s.name} renews · ${money(s.amount)}`, ref: s }));
  return items.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
}
