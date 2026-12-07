/* Finance domain helpers + recurring transaction processor. */
import { S } from '../state.js';
import { D, sum } from '../core/utils.js';
import { save, byId } from '../db.js';

export function nextRecurDate(dateStr, recur) {
  if (!dateStr || !recur || recur === 'none') return '';
  switch (recur) {
    case 'daily': return D.add(dateStr, 1);
    case 'weekly': return D.add(dateStr, 7);
    case 'monthly': return D.addMonths(dateStr, 1);
    case 'yearly': return D.addMonths(dateStr, 12);
    default: return '';
  }
}

export const F = {
  inMonth: ym => S.data.tx.filter(t => D.ym(t.date) === ym),
  inRange: (a, b) => S.data.tx.filter(t => t.date >= a && t.date <= b),
  totals(list) {
    const inc = sum(list.filter(t => t.type === 'income'), t => t.amount);
    const exp = sum(list.filter(t => t.type === 'expense'), t => t.amount);
    return { inc, exp, net: inc - exp, rate: inc > 0 ? Math.round((inc - exp) / inc * 100) : 0 };
  },
  opening() { return Number(S.settings.openingBalance) || 0; },
  balanceTx() { const d = S.settings.openingDate; return d ? S.data.tx.filter(t => t.date >= d) : S.data.tx; },
  balance() { return F.opening() + F.totals(F.balanceTx()).net; },
  saved() { return sum(S.data.savings, s => sum(s.contributions || [], c => c.amount)); },
  available() { return F.balance() - F.saved(); },
  byCategory(list) {
    const m = {};
    list.filter(t => t.type === 'expense').forEach(t => m[t.category] = (m[t.category] || 0) + Number(t.amount));
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  },
  budgetStatus(ym) {
    const spent = Object.fromEntries(F.byCategory(F.inMonth(ym)));
    return S.data.budgets.map(b => {
      const s = spent[b.category] || 0;
      const p = b.limit ? Math.round(s / b.limit * 100) : 0;
      return { ...b, spent: s, pct: p, level: p >= 100 ? 'bad' : p >= 80 ? 'warn' : 'good' };
    }).sort((a, b) => b.pct - a.pct);
  },
  owedToMe: () => sum(S.data.debts.filter(d => d.direction === 'owed' && !d.settled), d => d.amount),
  iOwe: () => sum(S.data.debts.filter(d => d.direction === 'owe' && !d.settled), d => d.amount),
};

/** Materialize any due recurring transactions up to today (deterministic IDs avoid multi-device duplicates). */
export async function processRecurringTx() {
  const today = D.today();
  const templates = S.data.tx.filter(t => t.recur && t.recur !== 'none' && t.date);
  let generated = 0;

  for (const t of templates) {
    let nextDue = t.recurNext || nextRecurDate(t.date, t.recur);
    let dirtyTemplate = !t.recurNext;
    let guard = 0;

    while (nextDue && nextDue <= today && (!t.recurUntil || nextDue <= t.recurUntil) && guard++ < 240) {
      const detId = `rt_${t.id}_${nextDue}`;
      if (!byId('tx', detId)) {
        const occ = {
          id: detId,
          type: t.type,
          amount: t.amount,
          category: t.category,
          date: nextDue,
          method: t.method || '',
          desc: t.desc || '',
          note: t.note || '',
          recur: 'none',
          recurParentId: t.id,
        };
        if (t.demo) occ.demo = true;
        await save('tx', occ, { silent: true });
        generated++;
      }
      nextDue = nextRecurDate(nextDue, t.recur);
      dirtyTemplate = true;
    }

    if (dirtyTemplate) {
      t.recurNext = nextDue;
      await save('tx', t, { silent: true });
    }
  }
  return generated;
}
