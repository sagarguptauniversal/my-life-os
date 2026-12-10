/* Calendar view: Month, Week, Day, unified agenda. */
import { $, esc, safeColor, splitPair, D, DOW } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { ui, setUI } from '../core/ui.js';
import { byId } from '../db.js';
import { H } from '../domain/habits.js';
import { agendaOn } from '../domain/calendar.js';
import { exportCalendarICS, openIcsImportModal } from '../domain/ics.js';
import { openTask, openEvent } from '../modals.js';
import { monthGrid } from './tasks.js';
import { goalDetail } from './goals.js';
import { VIEWS, go, refresh } from './registry.js';

const chipFor = (it, k, noTime) => {
  const c = it.kind === 'ev' && it.color ? safeColor(it.color, 'var(--accent)') : '';
  return `<div class="chip ${esc(it.kind)} ${it.done ? 'done' : ''}" data-item="${esc(it.kind)}:${esc(it.ref.id || '')}" style="${c ? `color:${c};background:color-mix(in srgb, ${c} 14%, transparent)` : ''}">${it.time && !noTime ? `<span class="num">${esc(it.time)}</span> ` : ''}${esc(it.title)}</div>`;
};

function openAgendaItem(s) {
  const [k, id] = splitPair(s);
  if (k === 'ev') openEvent(byId('events', id));
  else if (k === 'tk') openTask(byId('tasks', id));
  else if (k === 'dl') goalDetail(byId('goals', id));
  else go('records');
}

function dayPanel(day) {
  const a = agendaOn(day);
  return `<div class="card"><div class="card-h"><h3>${D.rel(day) === 'Today' ? 'Today' : D.long(day)}</h3><span class="spacer"></span><button class="btn sm" data-dp-ev>${ic('plus')} Event</button><button class="btn sm ghost" data-dp-tk>${ic('plus')} Task</button></div><div class="card-b flush">${a.length ? a.map(it => `<div class="agenda-item" data-item="${esc(it.kind)}:${esc(it.ref.id || '')}"><span class="time">${it.time ? D.time12(it.time) : 'All day'}</span><div style="min-width:0;flex:1">${chipFor(it, day, true)}</div></div>`).join('') : '<p class="muted" style="padding:10px 12px;font-size:13px">Nothing scheduled. Double-click a day in the month view to add an event.</p>'}</div></div>`;
}

function wireDayPanel(el, day) {
  const e = el.querySelector('[data-dp-ev]'); if (e) e.onclick = () => openEvent(null, { date: day });
  const t = el.querySelector('[data-dp-tk]'); if (t) t.onclick = () => openTask(null, { due: day });
}

function upcomingPanel() {
  const t0 = D.today(), items = [];
  for (let i = 1; i <= 14 && items.length < 8; i++) {
    const k = D.add(t0, i);
    agendaOn(k).filter(x => x.kind !== 'tk' || !x.done).forEach(x => items.push({ ...x, k }));
  }
  return `<div class="card"><div class="card-h"><h3>Coming up · 14 days</h3></div><div class="card-b flush">${items.length ? items.slice(0, 8).map(it => `<div class="agenda-item" data-item="${esc(it.kind)}:${esc(it.ref.id || '')}"><span class="time">${D.short(it.k)}</span><div style="min-width:0;flex:1">${chipFor(it, it.k)}</div></div>`).join('') : '<p class="muted" style="padding:10px 12px;font-size:13px">Nothing in the next two weeks.</p>'}</div></div>`;
}

function calMonth(el, day) {
  const ym = D.ym(day);
  el.innerHTML = `<div class="dash"><div class="w-8">${monthGrid(ym, k => { const a = agendaOn(k); return a.slice(0, 3).map(it => chipFor(it, k)).join('') + (a.length > 3 ? `<div class="more">+${a.length - 3} more</div>` : ''); }, day)}</div><div class="w-4 stack" style="gap:16px">${dayPanel(day)}${upcomingPanel()}</div></div>`;
  el.querySelectorAll('[data-day]').forEach(c => { c.onclick = () => { setUI('calDate', c.dataset.day); refresh(); }; c.ondblclick = () => openEvent(null, { date: c.dataset.day }); });
  wireDayPanel(el, day);
}

function calWeek(el, day) {
  const s = D.weekStart(day), days = D.range(s, D.add(s, 6));
  el.innerHTML = `<div class="week">${days.map(k => `<div class="week-col ${k === D.today() ? 'today' : ''}"><h4 data-wd="${k}">${DOW[D.parse(k).getDay()]} <b>${D.parse(k).getDate()}</b></h4>${agendaOn(k).map(it => chipFor(it, k)).join('')}${H.active().filter(h => h.freq === 'daily').length ? `<div class="muted" style="font-size:11px;margin-top:auto">${k <= D.today() ? `Habits ${H.dayPct(k) ?? 0}%` : ''}</div>` : ''}<button class="btn ghost sm" data-wadd="${k}" style="justify-content:flex-start;color:var(--muted)">${ic('plus')} Add</button></div>`).join('')}</div>`;
  el.querySelectorAll('[data-wd]').forEach(h => h.onclick = () => { setUI('calDate', h.dataset.wd); setUI('calView', 'day'); refresh(); });
  el.querySelectorAll('[data-wadd]').forEach(b => b.onclick = () => openEvent(null, { date: b.dataset.wadd }));
}

function calDay(el, day) {
  const hs = H.active().filter(h => h.freq === 'daily');
  el.innerHTML = `<div class="dash"><div class="w-8">${dayPanel(day)}</div><div class="w-4 stack" style="gap:16px"><div class="card"><div class="card-h"><h3>Habits</h3></div><div class="card-b flush">${hs.length ? hs.map(h => { const d = H.doneOn(h, day); return `<div class="list-row" style="--hc:${safeColor(h.color)}"><button class="habit-check ${d ? 'on' : ''}" style="width:30px;height:30px;border-radius:9px" data-htick="${esc(h.id)}" ${day > D.today() ? 'disabled' : ''}>${ic('check')}</button><div class="t"><div>${esc(h.name)}</div></div></div>`; }).join('') : '<p class="muted" style="padding:10px 12px;font-size:13px">No daily habits.</p>'}</div></div>${upcomingPanel()}</div></div>`;
  wireDayPanel(el, day);
  el.querySelectorAll('[data-htick]').forEach(b => b.onclick = () => H.tick(byId('habits', b.dataset.htick), day));
}

VIEWS.calendar = {
  title: 'Calendar',
  icon: 'calendar',
  render(el) {
    const view = ui('calView', 'month'), day = ui('calDate', D.today());
    const label = view === 'month' ? D.ymLabel(D.ym(day)) : view === 'week' ? (() => { const s = D.weekStart(day), e = D.add(s, 6); return `${D.short(s)} – ${D.short(e)} ${D.parse(e).getFullYear()}`; })() : D.long(day);
    el.innerHTML = `<div class="page-head"><div><h2>Calendar</h2><p>Events, tasks, deadlines, birthdays and renewals in one view.</p></div><span class="spacer"></span><button class="btn" data-ics-imp>${ic('upload')} Import .ics</button><button class="btn" data-ics>${ic('download')} Export .ics</button><button class="btn primary" data-newev>${ic('plus')} New event</button></div>
      <div class="toolbar"><div class="row nowrap" style="gap:4px"><button class="btn icon sm" data-cn="-1" aria-label="Previous">${ic('left')}</button><button class="btn sm" data-cn="0">Today</button><button class="btn icon sm" data-cn="1" aria-label="Next">${ic('right')}</button></div><h3 style="font-size:16px;font-weight:620;margin:0 6px">${esc(label)}</h3><span class="spacer"></span>
        <div class="tabs">${['month', 'week', 'day'].map(v => `<button class="${view === v ? 'on' : ''}" data-cv="${v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div></div>
      <div class="row" style="gap:14px;margin-bottom:12px;font-size:12px">${[['ev', 'Events'], ['tk', 'Tasks'], ['dl', 'Goal deadlines'], ['dt', 'Important dates'], ['sub', 'Renewals']].map(([k, l]) => `<span class="row nowrap" style="gap:6px"><span class="dotc" style="background:var(${{ ev: '--accent', tk: '--info', dl: '--bad', dt: '--warn', sub: '--good' }[k]})"></span>${l}</span>`).join('')}</div>
      <div id="cal-body"></div>`;
    el.querySelector('[data-ics-imp]').onclick = () => openIcsImportModal(refresh);
    el.querySelector('[data-ics]').onclick = () => exportCalendarICS();
    el.querySelector('[data-newev]').onclick = () => openEvent(null, { date: day });
    el.querySelectorAll('[data-cv]').forEach(b => b.onclick = () => { setUI('calView', b.dataset.cv); refresh(); });
    el.querySelectorAll('[data-cn]').forEach(b => b.onclick = () => { const n = +b.dataset.cn; setUI('calDate', n === 0 ? D.today() : view === 'month' ? D.addMonths(D.ym(day) + '-01', n) : D.add(day, view === 'week' ? 7 * n : n)); refresh(); });
    const body = $('#cal-body', el);
    if (view === 'month') calMonth(body, day); else if (view === 'week') calWeek(body, day); else calDay(body, day);
    body.querySelectorAll('[data-item]').forEach(c => c.onclick = e => { e.stopPropagation(); openAgendaItem(c.dataset.item); });
  },
};
