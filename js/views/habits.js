/* Habits view: daily check-ins, streaks, 30-day trend, 6-month heatmap. */
import { S } from '../state.js';
import { $, esc, safeColor, D, sum } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { confirmBox, confirmDelete, mkChart, cssv, empty, ring, ui, setUI, PALETTE } from '../core/ui.js';
import { save, removeItem, byId } from '../db.js';
import { H } from '../domain/habits.js';
import { openHabit } from '../modals.js';
import { VIEWS, refresh } from './registry.js';

function habitRow(h, day) {
  const c = H.count(h, day), t = H.target(h), done = c >= t, s = H.streak(h, day > D.today() ? D.today() : day);
  const unit = h.freq === 'daily' ? 'day' : h.freq === 'weekly' ? 'week' : 'month';
  let dots = '';
  if (h.freq === 'daily') dots = D.range(D.add(day, -6), day).map(k => `<i class="${H.doneOn(h, k) ? 'on' : ''}" title="${D.short(k)}"></i>`).join('');
  else { let k = day; const arr = []; for (let i = 0; i < 7; i++) { arr.unshift(`<i class="${H.doneOn(h, k) ? 'on' : ''}"></i>`); k = H.prevPeriod(h, k); } dots = arr.join(''); }
  return `<div class="habit" style="--hc:${safeColor(h.color)}"><button class="habit-check ${done ? 'on' : c ? 'partial' : ''}" data-htick="${esc(h.id)}" aria-label="Check in ${esc(h.name)}">${done || t === 1 ? ic('check') : `<small>${c}/${t}</small>`}</button>
    <div class="t"><div class="name">${esc(h.name)}</div><div class="muted" style="font-size:12.5px">${t > 1 ? `${c} of ${t} ${h.freq === 'daily' ? 'today' : 'this ' + unit}` : h.freq === 'daily' ? 'Every day' : 'Once a ' + unit}${h.why ? ' · ' + esc(h.why) : ''}</div></div>
    <div class="week-dots" title="Last 7 ${unit}s">${dots}</div>
    <span class="streak" title="Current streak">${ic('flame')}${s}<span class="muted hide-sm" style="font-weight:450;font-family:var(--font);font-size:12px">${unit}${s === 1 ? '' : 's'}</span></span>
    ${t > 1 && c > 0 ? `<button class="btn ghost icon sm" data-hminus="${esc(h.id)}" aria-label="Undo one">−</button>` : ''}
    <button class="btn ghost icon sm" data-hedit="${esc(h.id)}" aria-label="Edit">${ic('edit')}</button><button class="btn ghost icon sm hide-sm" data-arch="${esc(h.id)}" aria-label="Archive" title="Archive">${ic('folder')}</button></div>`;
}

function heatmap(sel) {
  const end = D.today(), weeks = 26;
  const start = D.add(D.weekStart(end), -7 * (weeks - 1));
  const hs = sel === 'all' ? H.active() : [byId('habits', sel)].filter(Boolean);
  const color = sel === 'all' ? cssv('--good') : safeColor(hs[0] && hs[0].color, cssv('--good'));
  const cells = D.range(start, D.add(D.weekStart(end), 6)).map(k => {
    if (k > end) return '<i style="opacity:0"></i>';
    let v;
    if (!hs.length) v = 0;
    else if (sel === 'all') { const ah = hs.filter(h => H.started(h) <= k); v = ah.length ? ah.filter(h => H.doneOn(h, k)).length / ah.length : 0; }
    else { const h = hs[0]; v = h.freq === 'daily' ? Math.min(1, H.count(h, k) / H.target(h)) : ((h.log || {})[k] ? 1 : 0); }
    const a = v === 0 ? 0 : v < .34 ? 30 : v < .67 ? 55 : v < 1 ? 78 : 100;
    return `<i title="${D.fmt(k)}: ${Math.round(v * 100)}%" style="${a ? `background:color-mix(in srgb, ${color} ${a}%, var(--heat-0))` : ''}"></i>`;
  }).join('');
  return `<div class="heat-wrap"><div class="heat">${cells}</div></div><div class="row" style="justify-content:space-between;margin-top:10px"><span class="muted" style="font-size:12px">Last 6 months</span><div class="heat-legend">Less ${[0, 30, 55, 78, 100].map(a => `<i style="background:${a ? `color-mix(in srgb, ${color} ${a}%, var(--heat-0))` : 'var(--heat-0)'}"></i>`).join('')} More</div></div>`;
}

VIEWS.habits = {
  title: 'Habits',
  icon: 'flame',
  render(el) {
    const day = ui('habitDay', D.today()) > D.today() ? D.today() : ui('habitDay', D.today());
    const hs = H.active(), archived = S.data.habits.filter(h => h.archived);
    const dp = H.dayPct(day);
    const streaks = hs.map(h => H.streak(h)), topStreak = Math.max(0, ...streaks);
    const cons = hs.length ? Math.round(sum(hs, h => H.consistency(h).pct) / hs.length) : 0;
    const sel = ui('habitHeat', 'all');
    el.innerHTML = `<div class="page-head"><div><h2>Habits</h2><p>Small things, done daily. Tap to check off.</p></div><span class="spacer"></span><button class="btn primary" data-new>${ic('plus')} New habit</button></div>
      ${hs.length ? `<div class="kpis k4">
        <div class="card kpi"><div class="row nowrap" style="justify-content:space-between;gap:8px"><div style="min-width:0;flex:1"><div class="lbl">${day === D.today() ? 'Today' : D.short(day)}</div><div class="val">${dp ?? 0}%</div><div class="sub">${hs.filter(h => H.doneOn(h, day)).length} of ${hs.length} complete</div></div>${ring(dp || 0, 'var(--good)', 52, '')}</div></div>
        <div class="card kpi"><div class="lbl">${ic('flame')} Best current streak</div><div class="val warn">${topStreak}</div><div class="sub">${topStreak ? esc(hs[streaks.indexOf(topStreak)].name) : 'Start one today'}</div></div>
        <div class="card kpi"><div class="lbl">${ic('chart')} 30-day consistency</div><div class="val">${cons}%</div><div class="sub">Average across habits</div></div>
        <div class="card kpi"><div class="lbl">${ic('alert')} Missed this week</div><div class="val">${sum(hs, h => H.missedThisWeek(h))}</div><div class="sub">Daily check-ins skipped</div></div></div>` : ''}
      <div class="dash"><div class="card w-8"><div class="card-h"><div class="row nowrap" style="gap:4px"><button class="btn icon sm" data-day="-1" aria-label="Previous day">${ic('left')}</button><button class="btn sm" data-day="0">${day === D.today() ? 'Today' : D.long(day)}</button><button class="btn icon sm" data-day="1" ${day >= D.today() ? 'disabled' : ''} aria-label="Next day">${ic('right')}</button></div><span class="spacer"></span>${day !== D.today() ? '<span class="pill warn">Editing a past day</span>' : ''}</div><div class="card-b flush" style="padding:6px 0">
        ${hs.length ? hs.map(h => habitRow(h, day)).join('') : empty('flame', 'Build your first habit', 'Try Exercise, Reading, Meditation, Drinking water, Walking, Sleeping early, Learning or Journaling.', `<div class="row" style="justify-content:center">${['Exercise', 'Reading', 'Meditation', 'Drink water'].map(n => `<button class="btn sm" data-preset="${n}">${ic('plus')} ${n}</button>`).join('')}</div><button class="btn primary" data-new>Create a custom habit</button>`)}
      </div></div>
      <div class="w-4 stack" style="gap:16px"><div class="card"><div class="card-h"><h3>Last 30 days</h3></div><div class="card-b"><div class="chart-box sm"><canvas id="ch-hab"></canvas></div></div></div>
        <div class="card"><div class="card-h"><h3>Consistency by habit</h3></div><div class="card-b">${hs.length ? `<div class="stack" style="gap:10px">${hs.map(h => { const c = H.consistency(h); return `<div><div class="row nowrap" style="justify-content:space-between;font-size:13px;margin-bottom:4px"><span class="ellipsis">${esc(h.name)}</span><span class="num muted" style="flex:none">${c.pct}%</span></div><div class="bar"><i style="width:${c.pct}%;background:${safeColor(h.color)}"></i></div></div>`; }).join('')}</div>` : '<p class="muted">No habits yet.</p>'}</div></div></div>
      <div class="card w-12"><div class="card-h"><h3>Activity heatmap</h3><span class="spacer"></span><select class="input sm" id="heat-sel" style="width:auto"><option value="all">All habits</option>${hs.map(h => `<option value="${esc(h.id)}" ${sel === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select></div><div class="card-b">${heatmap(sel)}</div></div>
      ${archived.length ? `<div class="card w-12"><div class="card-h"><h3>Archived habits</h3></div><div class="card-b flush">${archived.map(h => `<div class="list-row"><span class="dotc" style="background:${safeColor(h.color)}"></span><div class="t"><div>${esc(h.name)}</div><div class="meta">Best streak ${H.best(h)}</div></div><button class="btn sm" data-unarch="${esc(h.id)}">Restore</button><button class="btn sm ghost danger" data-hdel="${esc(h.id)}">${ic('trash')}</button></div>`).join('')}</div></div>` : ''}</div>`;
    el.querySelectorAll('[data-new]').forEach(b => b.onclick = () => openHabit());
    el.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => save('habits', { name: b.dataset.preset, freq: 'daily', target: b.dataset.preset === 'Drink water' ? 8 : 1, color: PALETTE[S.data.habits.length % PALETTE.length], log: {} }));
    el.querySelectorAll('[data-day]').forEach(b => b.onclick = () => { const n = +b.dataset.day; setUI('habitDay', n === 0 ? D.today() : D.add(day, n)); refresh(); });
    el.querySelectorAll('[data-htick]').forEach(b => b.onclick = () => H.tick(byId('habits', b.dataset.htick), day));
    el.querySelectorAll('[data-hminus]').forEach(b => b.onclick = () => H.tick(byId('habits', b.dataset.hminus), day, -1));
    el.querySelectorAll('[data-hedit]').forEach(b => b.onclick = () => openHabit(byId('habits', b.dataset.hedit)));
    el.querySelectorAll('[data-arch]').forEach(b => b.onclick = async () => { const h = byId('habits', b.dataset.arch); if (await confirmBox({ title: 'Archive habit?', message: `"${h.name}" will be hidden from your daily list. History is kept and you can restore it.`, okText: 'Archive', danger: false })) { h.archived = true; save('habits', h); } });
    el.querySelectorAll('[data-unarch]').forEach(b => b.onclick = () => { const h = byId('habits', b.dataset.unarch); h.archived = false; save('habits', h); });
    el.querySelectorAll('[data-hdel]').forEach(b => b.onclick = () => { const h = byId('habits', b.dataset.hdel); confirmDelete('habit', () => removeItem('habits', h.id)); });
    $('#heat-sel', el).onchange = e => { setUI('habitHeat', e.target.value); refresh(); };
    const days = D.range(D.add(D.today(), -29), D.today());
    mkChart($('#ch-hab', el), { type: 'line', data: { labels: days.map(k => D.short(k)), datasets: [{ label: 'Completion', data: days.map(k => H.dayPct(k)), borderColor: cssv('--good'), backgroundColor: cssv('--good-soft'), fill: true, tension: .35, pointRadius: 0, borderWidth: 2, spanGaps: true }] }, options: { scales: { y: { max: 100, ticks: { callback: v => v + '%', stepSize: 50 } }, x: { ticks: { maxTicksLimit: 5 } } }, plugins: { tooltip: { callbacks: { label: c => ` ${c.raw ?? 0}% of habits done` } } } } });
  },
};
