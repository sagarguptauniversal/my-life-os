/* Analytics view: multi-month financial, task, habit, goal, and journal insights. */
import { S } from '../state.js';
import { $, esc, safeColor, clamp, D, DOW, sum, pad, money, pct } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { mkChart, cssv, SERIES, moneyTick, empty, progressBar, ui, setUI } from '../core/ui.js';
import { byId } from '../db.js';
import { F } from '../domain/finance.js';
import { T } from '../domain/tasks.js';
import { H } from '../domain/habits.js';
import { G } from '../domain/goals.js';
import { focusMinutesInRange } from '../domain/focus.js';
import { Study, fadingTopicsBoard, subjectReadiness, mistakePatternRadar } from '../domain/study.js';
import { goalDetail } from './goals.js';
import { MOODS } from './journal.js';
import { openReviewWizard } from './review.js';
import { VIEWS, refresh } from './registry.js';

VIEWS.analytics = {
  title: 'Analytics',
  icon: 'chart',
  render(el) {
    const r = ui('anRange', '6'), nowYm = D.ym(D.today());
    let from, to = nowYm;
    if (r === 'ytd') from = nowYm.slice(0, 4) + '-01';
    else if (r === 'custom') { from = ui('anFrom', D.ymAdd(nowYm, -5)); to = ui('anTo', nowYm); if (from > to) [from, to] = [to, from]; }
    else from = D.ymAdd(nowYm, -(+r - 1));
    const months = [];
    for (let m = from; m <= to && months.length < 60; m = D.ymAdd(m, 1)) months.push(m);
    const a = months[0] + '-01', b = to + '-' + pad(D.daysInMonth(to));
    const txs = F.inRange(a, b), tot = F.totals(txs), cats = F.byCategory(txs);
    const done = S.data.tasks.filter(t => { const c = T.completedOn(t); return c && c >= a && c <= b; });
    const created = S.data.tasks.filter(t => { const c = D.dayOfEpoch(t.createdAt); return c >= a && c <= b; });
    const fMins = focusMinutesInRange(a, b);
    const studySubs = Study.all('subjects').map(s => subjectReadiness(s.id)).filter(Boolean);
    const studyAvg = studySubs.length ? Math.round(sum(studySubs, s => s.score) / studySubs.length) : 0;
    const studyFading = fadingTopicsBoard().filter(t => t.urgency !== 'fresh').length;
    const studyRadar = mistakePatternRadar();
    const hs = H.active();
    const monthHab = m => {
      const end = m === nowYm ? D.today() : m + '-' + pad(D.daysInMonth(m));
      const vals = D.range(m + '-01', end).filter(k => k <= D.today()).map(k => H.dayPct(k)).filter(v => v != null);
      return vals.length ? Math.round(sum(vals) / vals.length) : null;
    };
    el.innerHTML = `<div class="page-head"><div><h2>Analytics</h2><p>${D.ymLabel(months[0])} – ${D.ymLabel(to)}</p></div><span class="spacer"></span>
      <button class="btn sm" data-review>${ic('sparkle')} Review wizard</button>
      <div class="tabs">${[['3', '3M'], ['6', '6M'], ['12', '12M'], ['ytd', 'This year'], ['custom', 'Custom']].map(([k, l]) => `<button class="${r === k ? 'on' : ''}" data-r="${k}">${l}</button>`).join('')}</div>
      ${r === 'custom' ? `<div class="row" style="gap:6px;max-width:100%"><input type="month" class="input sm" id="an-from" value="${esc(from)}" style="flex:1 1 165px;max-width:100%"><span class="muted">to</span><input type="month" class="input sm" id="an-to" value="${esc(to)}" style="flex:1 1 165px;max-width:100%"></div>` : ''}</div>
      <div class="kpis" style="margin-bottom:16px">
        <div class="card kpi"><div class="lbl">Income</div><div class="val good">${money(tot.inc, { compact: tot.inc > 1e7 })}</div><div class="sub">${money(tot.inc / months.length)}/month avg</div></div>
        <div class="card kpi"><div class="lbl">Expenses</div><div class="val">${money(tot.exp, { compact: tot.exp > 1e7 })}</div><div class="sub">${money(tot.exp / months.length)}/month avg</div></div>
        <div class="card kpi"><div class="lbl">Savings rate</div><div class="val">${tot.inc ? tot.rate + '%' : '—'}</div><div class="sub">Net ${money(tot.net, { sign: true })}</div></div>
        <div class="card kpi"><div class="lbl">Tasks completed</div><div class="val">${done.length}</div><div class="sub">${created.length ? pct(done.filter(t => created.includes(t)).length, created.length) + '% of new tasks done' : 'No tasks created'}${fMins ? ` · ${fMins}m focus` : ''}</div></div>
        <div class="card kpi"><div class="lbl">Habit consistency</div><div class="val">${(() => { const v = months.map(monthHab).filter(x => x != null); return v.length ? Math.round(sum(v) / v.length) + '%' : '—'; })()}</div><div class="sub">Average daily completion</div></div>
        <div class="card kpi"><div class="lbl">Goals</div><div class="val">${S.data.goals.filter(g => G.done(g) && g.completedAt && D.dayOfEpoch(g.completedAt) >= a).length}</div><div class="sub">achieved in range · ${S.data.goals.filter(g => !G.done(g)).length} active</div></div>
        <div class="card kpi"><div class="lbl">Study readiness</div><div class="val">${studySubs.length ? studyAvg + '%' : '—'}</div><div class="sub">${studyFading} fading topic(s) · ${studyRadar.openMistakes} open mistake(s)</div></div>
      </div>
      <div class="dash">
        <div class="card w-8"><div class="card-h"><h3>Income &amp; expense trend</h3></div><div class="card-b"><div class="chart-box"><canvas id="an-ie"></canvas></div></div></div>
        <div class="card w-4"><div class="card-h"><h3>Spending by category</h3></div><div class="card-b">${cats.length ? `<div class="chart-box sm" style="height:150px"><canvas id="an-cat"></canvas></div><div class="legend" style="margin-top:12px">${cats.slice(0, 7).map(([c, v], i) => `<div class="li"><span class="dotc" style="background:${SERIES()[i % 10]}"></span>${esc(c)} <span class="faint">${pct(v, tot.exp)}%</span><span class="v">${money(v)}</span></div>`).join('')}</div>` : empty('wallet', 'No expenses in this range')}</div></div>
        <div class="card w-6"><div class="card-h"><h3>Savings growth</h3><span class="spacer"></span><span class="muted" style="font-size:12px">Cumulative net balance</span></div><div class="card-b"><div class="chart-box sm"><canvas id="an-sav"></canvas></div></div></div>
        <div class="card w-6"><div class="card-h"><h3>Task completion</h3></div><div class="card-b"><div class="chart-box sm"><canvas id="an-task"></canvas></div></div></div>
        <div class="card w-6"><div class="card-h"><h3>Weekly productivity</h3><span class="spacer"></span><span class="muted" style="font-size:12px">Tasks completed by weekday</span></div><div class="card-b"><div class="chart-box sm"><canvas id="an-week"></canvas></div></div></div>
        <div class="card w-6"><div class="card-h"><h3>Habit consistency</h3></div><div class="card-b">${hs.length ? `<div class="chart-box sm"><canvas id="an-hab"></canvas></div>` : empty('flame', 'No habits yet')}</div></div>
        <div class="card w-12"><div class="card-h"><h3>Goal progress</h3></div><div class="card-b">${S.data.goals.length ? `<div class="grid g2" style="gap:12px 28px">${[...S.data.goals].sort((x, y) => G.done(x) - G.done(y)).map(g => { const p = G.progress(g); return `<div class="clickable" data-goal="${esc(g.id)}"><div class="row nowrap" style="justify-content:space-between;gap:6px;font-size:13px;margin-bottom:5px"><span class="ellipsis">${esc(g.title)}</span><span class="faint" style="flex:none">· ${esc(g.category)}</span><span class="num" style="flex:none">${p}%</span></div>${progressBar(p, p >= 100 ? 'good' : '')}</div>`; }).join('')}</div>` : empty('target', 'No goals yet')}</div></div>
        <div class="card w-12"><div class="card-h"><h3>Monthly performance summary</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>Month</th><th class="r">Income</th><th class="r">Expenses</th><th class="r">Saved</th><th class="r">Rate</th><th class="r">Tasks done</th><th class="r">Habits</th><th class="r">Journal</th><th class="r">Avg mood</th></tr></thead><tbody>${months.slice().reverse().map(m => { const t = F.totals(F.inMonth(m)); const td = S.data.tasks.filter(x => D.ym(T.completedOn(x) || '') === m).length; const js = S.data.journal.filter(j => D.ym(j.id) === m); const moods = js.filter(j => j.mood); const hb = monthHab(m); return `<tr><td>${D.ymLabel(m)}</td><td class="r money good">${t.inc ? money(t.inc) : '—'}</td><td class="r money">${t.exp ? money(t.exp) : '—'}</td><td class="r money ${t.net < 0 ? 'bad' : ''}">${t.inc || t.exp ? money(t.net, { sign: true }) : '—'}</td><td class="r num">${t.inc ? t.rate + '%' : '—'}</td><td class="r num">${td}</td><td class="r num">${hb == null ? '—' : hb + '%'}</td><td class="r num">${js.length}</td><td class="r">${moods.length ? (() => { const avg = sum(moods, j => j.mood) / moods.length; const mm = MOODS[clamp(Math.round(avg), 1, 5) - 1]; return `<span class="row nowrap" style="justify-content:flex-end;gap:6px"><span class="mood-dot" style="background:${mm.color}"></span>${mm.label}</span>`; })() : '—'}</td></tr>`; }).join('')}</tbody></table></div></div>
      </div>`;
    el.querySelector('[data-review]').onclick = () => openReviewWizard('month');
    el.querySelectorAll('[data-r]').forEach(b => b.onclick = () => { setUI('anRange', b.dataset.r); refresh(); });
    if (r === 'custom') {
      $('#an-from', el).onchange = e => { if (e.target.value) { setUI('anFrom', e.target.value); refresh(); } };
      $('#an-to', el).onchange = e => { if (e.target.value) { setUI('anTo', e.target.value); refresh(); } };
    }
    el.querySelectorAll('[data-goal]').forEach(c => c.onclick = () => goalDetail(byId('goals', c.dataset.goal)));
    const L = months.map(m => D.ymLabel(m, months.length > 12 ? 'y' : true)), mt = months.map(m => F.totals(F.inMonth(m)));
    mkChart($('#an-ie', el), { type: 'line', data: { labels: L, datasets: [{ label: 'Income', data: mt.map(x => x.inc), borderColor: cssv('--good'), backgroundColor: cssv('--good'), tension: .3, pointRadius: 3 }, { label: 'Expenses', data: mt.map(x => x.exp), borderColor: cssv('--accent'), backgroundColor: cssv('--accent'), tension: .3, pointRadius: 3 }, { label: 'Net', type: 'bar', data: mt.map(x => x.net), backgroundColor: mt.map(x => x.net < 0 ? cssv('--bad-soft') : cssv('--info-soft')), borderRadius: 4, maxBarThickness: 30 }] }, options: { interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: true, position: 'bottom' }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${money(c.raw)}` } } }, scales: { y: { beginAtZero: false, ticks: moneyTick } } } });
    if (cats.length) mkChart($('#an-cat', el), { type: 'doughnut', data: { labels: cats.map(c => c[0]), datasets: [{ data: cats.map(c => c[1]), backgroundColor: SERIES(), borderWidth: 0 }] }, options: { cutout: '68%', plugins: { tooltip: { callbacks: { label: c => ` ${c.label}: ${money(c.raw)}` } } } } });
    const before = F.totals(S.data.tx.filter(t => t.date < a)).net;
    let acc = before;
    const cum = mt.map(x => (acc += x.net));
    mkChart($('#an-sav', el), { type: 'line', data: { labels: L, datasets: [{ label: 'Balance', data: cum, borderColor: cssv('--accent-2'), backgroundColor: cssv('--info-soft'), fill: true, tension: .3, pointRadius: 3 }] }, options: { plugins: { tooltip: { callbacks: { label: c => ' ' + money(c.raw) } } }, scales: { y: { beginAtZero: false, ticks: moneyTick } } } });
    const cr = months.map(m => S.data.tasks.filter(t => D.ym(D.dayOfEpoch(t.createdAt)) === m).length);
    const cd = months.map(m => S.data.tasks.filter(t => D.ym(T.completedOn(t) || '') === m).length);
    mkChart($('#an-task', el), { type: 'bar', data: { labels: L, datasets: [{ label: 'Created', data: cr, backgroundColor: cssv('--border-strong'), borderRadius: 5, maxBarThickness: 22 }, { label: 'Completed', data: cd, backgroundColor: cssv('--accent'), borderRadius: 5, maxBarThickness: 22 }] }, options: { plugins: { legend: { display: true, position: 'bottom' } }, scales: { y: { ticks: { precision: 0 } } } } });
    const wd = D.dowOrder();
    const byWd = wd.map(d => done.filter(t => D.parse(T.completedOn(t)).getDay() === d).length);
    mkChart($('#an-week', el), { type: 'bar', data: { labels: wd.map(d => DOW[d]), datasets: [{ label: 'Completed', data: byWd, backgroundColor: byWd.map(v => v === Math.max(...byWd) && v > 0 ? cssv('--accent') : cssv('--accent-soft')), borderRadius: 6, maxBarThickness: 34 }] }, options: { scales: { y: { ticks: { precision: 0 } } } } });
    if (hs.length) {
      const days = D.range(a, b < D.today() ? b : D.today());
      const per = hs.map(h => {
        const ks = days.filter(k => k >= H.started(h));
        if (h.freq === 'daily') return pct(ks.filter(k => H.doneOn(h, k)).length, ks.length);
        const ps = [...new Set(ks.map(k => H.pkey(h, k)))];
        return pct(ps.filter(p => H.doneOn(h, h.freq === 'weekly' ? p : p + '-01')).length, ps.length);
      });
      mkChart($('#an-hab', el), { type: 'bar', data: { labels: hs.map(h => h.name), datasets: [{ data: per, backgroundColor: hs.map(h => safeColor(h.color)), borderRadius: 5, maxBarThickness: 18 }] }, options: { indexAxis: 'y', scales: { x: { max: 100, grid: { color: cssv('--border') }, ticks: { callback: v => v + '%' } }, y: { grid: { display: false } } }, plugins: { tooltip: { callbacks: { label: c => ` ${c.raw}% consistent` } } } } });
    }
  },
};
