/* Weekly / Monthly Review Wizard: auto-generated digest + reflection saved to Journal or Notes. */
import { S } from '../state.js';
import { $, esc, D, sum, clamp, money, pct } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal, setUI } from '../core/ui.js';
import { save, byId } from '../db.js';
import { F } from '../domain/finance.js';
import { T } from '../domain/tasks.js';
import { H } from '../domain/habits.js';
import { G } from '../domain/goals.js';
import { focusMinutesInRange } from '../domain/focus.js';
import { MOODS } from './journal.js';
import { go } from './registry.js';

function computeDigest(period = 'week') {
  const today = D.today();
  let from, to = today, label;
  if (period === 'month') {
    const ym = D.ym(today);
    from = ym + '-01';
    label = D.ymLabel(ym);
  } else {
    from = D.add(today, -6);
    label = `${D.short(from)} – ${D.short(today)}`;
  }

  const txs = F.inRange(from, to);
  const fin = F.totals(txs);
  const topCats = F.byCategory(txs).slice(0, 3);
  const overBudgets = F.budgetStatus(D.ym(today)).filter(b => b.pct >= 100);

  const doneTasks = S.data.tasks.filter(t => {
    const c = T.completedOn(t);
    return c && c >= from && c <= to;
  });
  const rolledOver = T.overdue().length;
  const focusMins = focusMinutesInRange(from, to);

  const hs = H.active();
  const days = D.range(from, to).filter(k => k <= today);
  const dayPcts = days.map(k => H.dayPct(k)).filter(v => v != null);
  const habitAvg = dayPcts.length ? Math.round(sum(dayPcts) / dayPcts.length) : null;
  const topHabit = hs.length ? hs.reduce((best, h) => H.streak(h) > H.streak(best) ? h : best, hs[0]) : null;

  const activeGoals = S.data.goals.filter(g => !G.done(g));
  const jEntries = S.data.journal.filter(j => j.id >= from && j.id <= to);
  const moodList = jEntries.filter(j => j.mood);
  const avgMood = moodList.length ? MOODS[clamp(Math.round(sum(moodList, j => j.mood) / moodList.length), 1, 5) - 1].label : '—';

  return { period, label, from, to, fin, topCats, overBudgets, doneTasks, rolledOver, focusMins, habitAvg, topHabit, activeGoals, jEntries, avgMood };
}

function formatMarkdownReview(d, wins, blockers, nextFocus) {
  const hdr = d.period === 'month' ? `Monthly Review · ${d.label}` : `Weekly Review · ${d.label}`;
  const lines = [
    `## ${hdr}`,
    '',
    '### Snapshot',
    `- **Money:** Income ${money(d.fin.inc)} · Expenses ${money(d.fin.exp)} · Net ${money(d.fin.net, { sign: true })}${d.fin.inc ? ` (${d.fin.rate}% savings rate)` : ''}`,
    d.topCats.length ? `- **Top spending:** ${d.topCats.map(([c, v]) => `${c} (${money(v)})`).join(', ')}` : '- **Top spending:** None',
    `- **Tasks & Focus:** ${d.doneTasks.length} completed · ${d.rolledOver} overdue · ${d.focusMins} min deep focus`,
    `- **Habits & Mood:** ${d.habitAvg != null ? `${d.habitAvg}% consistency` : 'No habits'} · ${d.jEntries.length} journal entries (Avg mood: ${d.avgMood})`,
    '',
    '### Reflection',
    `- **Wins:** ${wins || '—'}`,
    `- **Bottlenecks / lessons:** ${blockers || '—'}`,
    `- **Next priorities:** ${nextFocus || '—'}`,
  ];
  return lines.join('\n');
}

export function openReviewWizard(initialPeriod = 'week') {
  let period = initialPeriod;
  openModal({
    title: 'Review wizard',
    size: 'lg',
    body: `<div id="rv-wrap" class="stack" style="gap:16px"></div>`,
    footer: `<button class="btn" data-close>Close</button><button class="btn" data-rv-journal>${ic('book')} Save to Journal</button><button class="btn primary" data-rv-note>${ic('note')} Save as Note</button>`,
    onMount: (el, m) => {
      const wrap = $('#rv-wrap', el);
      const draw = () => {
        const d = computeDigest(period);
        wrap.innerHTML = `<div class="row" style="justify-content:space-between">
          <div><div class="eyebrow">Auto-generated digest</div><h3 style="font-size:17px">${esc(d.label)}</h3></div>
          <div class="seg" id="rv-period" style="max-width:220px"><button type="button" class="${period === 'week' ? 'on' : ''}" data-p="week">Weekly</button><button type="button" class="${period === 'month' ? 'on' : ''}" data-p="month">Monthly</button></div>
        </div>
        <div class="kpis k4" style="margin:0">
          <div class="card kpi"><div class="lbl">${ic('wallet')} Net cashflow</div><div class="val ${d.fin.net < 0 ? 'bad' : 'good'}">${money(d.fin.net, { sign: true })}</div><div class="sub">In ${money(d.fin.inc)} · Out ${money(d.fin.exp)}</div></div>
          <div class="card kpi"><div class="lbl">${ic('tasks')} Tasks &amp; Focus</div><div class="val">${d.doneTasks.length}</div><div class="sub">${d.rolledOver} overdue · ${d.focusMins}m focus</div></div>
          <div class="card kpi"><div class="lbl">${ic('flame')} Habits</div><div class="val">${d.habitAvg != null ? d.habitAvg + '%' : '—'}</div><div class="sub">${d.topHabit ? `Top: ${esc(d.topHabit.name)} (${H.streak(d.topHabit)})` : 'No active habits'}</div></div>
          <div class="card kpi"><div class="lbl">${ic('book')} Mood &amp; Goals</div><div class="val">${esc(d.avgMood)}</div><div class="sub">${d.jEntries.length} entries · ${d.activeGoals.length} active goals</div></div>
        </div>
        ${d.overBudgets.length ? `<div class="banner warn" style="margin:0">${ic('alert')}<span>Over budget: ${d.overBudgets.map(b => esc(b.category)).join(', ')}</span></div>` : ''}
        <div class="stack" style="gap:10px">
          <div class="field"><label for="rv-wins">1. What went well?</label><textarea class="input" id="rv-wins" rows="2" placeholder="Highlight key wins, habits kept, or milestones hit…"></textarea></div>
          <div class="field"><label for="rv-block">2. What slowed you down or surprised you?</label><textarea class="input" id="rv-block" rows="2" placeholder="Rolled-over tasks, overspending triggers, low energy…"></textarea></div>
          <div class="field"><label for="rv-next">3. Top priorities for next ${period === 'month' ? 'month' : 'week'}</label><textarea class="input" id="rv-next" rows="2" placeholder="You can use [[Goal]] or [[Note]] links…"></textarea></div>
        </div>`;

        wrap.querySelectorAll('#rv-period button').forEach(b => b.onclick = () => { period = b.dataset.p; draw(); });
      };

      const readFields = () => ({
        d: computeDigest(period),
        wins: ($('#rv-wins', el)?.value || '').trim(),
        block: ($('#rv-block', el)?.value || '').trim(),
        next: ($('#rv-next', el)?.value || '').trim(),
      });

      el.querySelector('[data-rv-journal]').onclick = async () => {
        const { d, wins, block, next } = readFields();
        const today = D.today();
        const mdText = formatMarkdownReview(d, wins, block, next);
        const existing = byId('journal', today);
        const entry = existing ? { ...existing, body: (existing.body ? existing.body + '\n\n' : '') + mdText } : { id: today, date: today, body: mdText, mood: 0 };
        await save('journal', entry);
        m.close();
        setUI('jDate', today);
        go('journal');
        toast('Review saved to today\'s Journal', 'good');
      };

      el.querySelector('[data-rv-note]').onclick = async () => {
        const { d, wins, block, next } = readFields();
        const mdText = formatMarkdownReview(d, wins, block, next);
        const title = `${d.period === 'month' ? 'Monthly' : 'Weekly'} Review · ${d.label}`;
        const n = await save('notes', { title, body: mdText, folder: S.settings.noteFolders[0] || '', tags: ['review'], pinned: false });
        m.close();
        setUI('noteSel', n.id);
        setUI('notePreview', true);
        go('notes');
        toast('Review saved as Note', 'good');
      };

      draw();
    },
  });
}
