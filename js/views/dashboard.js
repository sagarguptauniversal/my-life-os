/* Dashboard view, widgets, welcome card, clock, and layout customizer. */
import { S, DEFAULT_WIDGETS, WIDGET_NAMES } from '../state.js';
import { $, esc, safeColor, splitPair, pad, sum, D, CURRENCIES, fmtCache, money, pct, nowMs } from '../core/utils.js';
import { ic, Brand } from '../core/icons.js';
import { toast, openModal, mkChart, cssv, SERIES, empty, ring, setUI } from '../core/ui.js';
import { saveSettings, byId } from '../db.js';
import { F } from '../domain/finance.js';
import { T } from '../domain/tasks.js';
import { H } from '../domain/habits.js';
import { E } from '../domain/calendar.js';
import { computeAlerts, backupReminderDue } from '../domain/reminders.js';
import { openTx, openTask, openHabit, openEvent, txRow, wireTxRows, taskLine, wireTaskLines } from '../modals.js';
import { QUICK } from '../quick.js';
import { hasDemo, loadDemo, removeDemo } from '../demo.js';
import { VIEWS, go, refresh } from './registry.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WIDGET_SIZE = { kpis: 'w-12', today: 'w-8', habits: 'w-4', productivity: 'w-8', reminders: 'w-4', spending: 'w-4', deadlines: 'w-4', quick: 'w-4', recent: 'w-12' };

function greeting() {
  const h = D.parts(D.now()).hour;
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function welcomeCard() {
  return `<div class="card welcome"><div><div style="margin-bottom:14px">${Brand.logo(44)}</div><div class="eyebrow">Welcome</div><h2>Your private command center</h2><p class="muted">Everything you add is saved on this device in your browser's database (IndexedDB). Nothing is sent to a server. Back up regularly from Settings.</p>
    <ul><li>Track money, tasks, habits, goals, notes and more in one place</li><li>Press the + button (or the N key) to add anything in seconds</li><li>Press / to search everything you've saved</li></ul></div>
    <div class="stack"><div class="field"><label for="wel-name">What should I call you?</label><input class="input" id="wel-name" placeholder="Your name" value="${esc(S.settings.name)}"></div>
    <div class="field"><label for="wel-cur">Currency</label><select class="input" id="wel-cur">${Object.keys(CURRENCIES).map(c => `<option ${c === S.settings.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
    <div class="row"><button class="btn primary" data-wel="fresh">Start fresh</button><button class="btn" data-wel="demo">${ic('sparkle')} Explore with demo data</button></div></div></div>`;
}

function wireWelcome(el) {
  el.querySelectorAll('[data-wel]').forEach(b => b.onclick = async () => {
    S.settings.name = $('#wel-name').value.trim();
    S.settings.currency = $('#wel-cur').value;
    S.settings.onboarded = true;
    for (const k in fmtCache) delete fmtCache[k];
    await saveSettings();
    if (b.dataset.wel === 'demo') await loadDemo();
    else { refresh(); toast('All set. Add your first item with the + button.'); }
  });
}

export function tickClock() {
  const c = $('#clock');
  if (!c) return;
  const p = D.parts(D.now());
  c.firstChild.nodeValue = `${pad(((p.hour + 11) % 12) + 1)}:${pad(p.minute)}:${pad(p.second)} `;
  const tz = S.settings.timezone && S.settings.timezone !== 'auto' ? ` · ${S.settings.timezone.split('/').pop().replace(/_/g, ' ')}` : '';
  $('#clock-sub').textContent = (p.hour < 12 ? 'AM' : 'PM') + tz;
}

const DASH_W = {
  kpis: {
    html() {
      const ym = D.ym(D.today()), m = F.totals(F.inMonth(ym));
      const pending = T.open().length, doneMonth = S.data.tasks.filter(t => T.done(t) && D.ym(T.completedOn(t) || '') === ym).length;
      const hp = H.dayPct();
      return `<div class="kpis">
        <div class="card kpi"><div class="lbl">${ic('income')} Income · ${D.ymLabel(ym, true)}</div><div class="val good">${money(m.inc)}</div><div class="sub">${F.inMonth(ym).filter(t => t.type === 'income').length} entries</div></div>
        <div class="card kpi"><div class="lbl">${ic('expense')} Expenses · ${D.ymLabel(ym, true)}</div><div class="val">${money(m.exp)}</div><div class="sub">${m.inc ? `${pct(m.exp, m.inc)}% of income` : `${F.inMonth(ym).filter(t => t.type === 'expense').length} entries`}</div></div>
        <div class="card kpi accent"><div class="lbl">${ic('wallet')} Current balance</div><div class="val">${money(F.balance())}</div><div class="sub">Net ${money(m.net, { sign: true })} this month</div></div>
        <div class="card kpi clickable" data-go="tasks"><div class="lbl">${ic('tasks')} Pending tasks</div><div class="val">${pending}</div><div class="sub">${T.overdue().length ? `<span class="bad">${T.overdue().length} overdue</span>` : `${T.today().length} due today`}</div></div>
        <div class="card kpi clickable" data-go="tasks" data-list="completed"><div class="lbl">${ic('check')} Completed</div><div class="val">${doneMonth}</div><div class="sub">tasks this month</div></div>
        <div class="card kpi clickable" data-go="habits"><div class="row nowrap" style="justify-content:space-between;gap:8px"><div style="min-width:0;flex:1"><div class="lbl">${ic('flame')} Habits today</div><div class="val">${hp == null ? '—' : hp + '%'}</div><div class="sub">${hp == null ? 'No habits yet' : `${H.active().filter(h => H.doneOn(h, D.today())).length} of ${H.active().length} done`}</div></div>${hp == null ? '' : ring(hp, 'var(--warn)', 52, '')}</div></div>
      </div>`;
    },
    after(el) {
      el.querySelectorAll('[data-go]').forEach(c => c.onclick = () => { if (c.dataset.list) setUI('taskList', c.dataset.list); go(c.dataset.go); });
    },
  },
  today: {
    html() {
      const list = [...T.sort(T.overdue()), ...T.sort(T.today())];
      const evs = E.on(D.today());
      return `<div class="card"><div class="card-h">${ic('sun')}<h3>Today's plan</h3><span class="spacer"></span><button class="btn sm" data-add-task>${ic('plus')} Task</button></div><div class="card-b flush">
        ${evs.map(e => `<div class="list-row clickable" data-ev="${esc(e.id)}"><span class="dotc" style="background:${safeColor(e.color, 'var(--accent)')}"></span><div class="t"><div>${esc(e.title)}</div><div class="meta">${e.allDay || !e.time ? 'All day' : D.time12(e.time) + (e.end ? ' – ' + D.time12(e.end) : '')}${e.location ? ' · ' + esc(e.location) : ''}</div></div><span class="pill accent">Event</span></div>`).join('')}
        ${list.slice(0, 8).map(t => taskLine(t)).join('')}
        ${list.length > 8 ? `<div class="list-row muted clickable" data-go-tasks>+ ${list.length - 8} more tasks</div>` : ''}
        ${!list.length && !evs.length ? empty('sun', 'Your day is clear', 'Nothing scheduled or due today. Plan something, or enjoy the space.', '<button class="btn primary sm" data-add-task>Add a task for today</button>') : ''}
      </div></div>`;
    },
    after(el) {
      wireTaskLines(el);
      el.querySelectorAll('[data-add-task]').forEach(b => b.onclick = () => openTask(null, { due: D.today() }));
      el.querySelectorAll('[data-ev]').forEach(r => r.onclick = () => openEvent(byId('events', r.dataset.ev)));
      const m = el.querySelector('[data-go-tasks]');
      if (m) m.onclick = () => { setUI('taskList', 'today'); go('tasks'); };
    },
  },
  habits: {
    html() {
      const hs = H.active();
      return `<div class="card"><div class="card-h">${ic('flame')}<h3>Today's habits</h3><span class="spacer"></span><a class="btn sm ghost" href="#habits">View all</a></div><div class="card-b flush">
        ${hs.length ? hs.map(h => { const c = H.count(h, D.today()), t = H.target(h), done = c >= t; return `<div class="list-row" style="--hc:${safeColor(h.color)}"><button class="habit-check ${done ? 'on' : c ? 'partial' : ''}" style="width:34px;height:34px;border-radius:10px" data-htick="${esc(h.id)}" aria-label="Mark ${esc(h.name)}">${done || t === 1 ? ic('check') : `<small>${c}/${t}</small>`}</button><div class="t"><div>${esc(h.name)}</div><div class="meta">${h.freq !== 'daily' ? `${c}/${t} this ${h.freq === 'weekly' ? 'week' : 'month'}` : t > 1 ? `${c} of ${t} today` : 'Daily'}</div></div><span class="streak">${ic('flame')}${H.streak(h)}</span></div>`; }).join('') : empty('flame', 'No habits yet', 'Small daily wins add up. Start with one.', '<button class="btn primary sm" data-add-habit>Create a habit</button>')}
      </div></div>`;
    },
    after(el) {
      el.querySelectorAll('[data-htick]').forEach(b => b.onclick = () => H.tick(byId('habits', b.dataset.htick)));
      const a = el.querySelector('[data-add-habit]');
      if (a) a.onclick = () => openHabit();
    },
  },
  reminders: {
    html() {
      const al = computeAlerts();
      return `<div class="card"><div class="card-h">${ic('bell')}<h3>Reminders &amp; alerts</h3>${al.length ? `<span class="pill ${al.some(a => a.lvl === 'bad') ? 'bad' : 'warn'}">${al.length}</span>` : ''}</div><div class="card-b flush">
        ${al.length ? al.slice(0, 7).map((a, i) => `<div class="alert-row ${esc(a.lvl)} clickable" data-al="${i}">${ic(a.icon)}<div style="min-width:0"><div style="font-weight:550">${esc(a.text)}</div>${a.sub ? `<div class="muted" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.sub)}</div>` : ''}</div></div>`).join('') : empty('shield', 'All clear', 'No overdue tasks, budget warnings, or bills due this week.')}
      </div></div>`;
    },
    after(el) {
      const al = computeAlerts();
      el.querySelectorAll('[data-al]').forEach(r => r.onclick = () => al[+r.dataset.al].go());
    },
  },
  deadlines: {
    html() {
      const t0 = D.today(), end = D.add(t0, 14);
      const items = [
        ...T.open().filter(t => t.due && t.due > t0 && t.due <= end).map(t => ({ d: t.due, title: t.title, kind: 'Task', id: t.id, c: 'info' })),
        ...S.data.goals.filter(g => !g.status || g.status !== 'Completed').filter(g => g.target && g.target >= t0 && g.target <= D.add(t0, 60)).map(g => ({ d: g.target, title: g.title, kind: 'Goal', id: g.id, c: 'accent' })),
        ...S.data.debts.filter(x => !x.settled && x.due && x.due >= t0 && x.due <= end).map(x => ({ d: x.due, title: (x.direction === 'owe' ? 'Pay ' : 'Collect from ') + x.person, kind: 'Money', c: 'warn' })),
      ].sort((a, b) => a.d.localeCompare(b.d)).slice(0, 7);
      return `<div class="card"><div class="card-h">${ic('flag')}<h3>Upcoming deadlines</h3></div><div class="card-b flush">
        ${items.length ? items.map(i => `<div class="list-row clickable" data-dl="${esc(i.kind)}:${esc(i.id || '')}"><div style="width:42px;text-align:center;flex:none"><div class="num" style="font-size:16px;font-weight:600;line-height:1">${D.parse(i.d).getDate()}</div><div class="eyebrow" style="font-size:9.5px">${MONTHS[D.parse(i.d).getMonth()].slice(0, 3)}</div></div><div class="t"><div>${esc(i.title)}</div><div class="meta">${D.rel(i.d)} · in ${D.diff(t0, i.d)} day${D.diff(t0, i.d) !== 1 ? 's' : ''}</div></div><span class="pill ${i.c}">${i.kind}</span></div>`).join('') : empty('flag', 'No deadlines ahead', 'Nothing due in the next two weeks.')}
      </div></div>`;
    },
    after(el) {
      el.querySelectorAll('[data-dl]').forEach(r => r.onclick = () => {
        const [k, id] = splitPair(r.dataset.dl);
        if (k === 'Task') openTask(byId('tasks', id));
        else if (k === 'Goal') { import('./goals.js').then(m => m.goalDetail(byId('goals', id))); }
        else { setUI('finTab', 'debts'); go('finance'); }
      });
    },
  },
  productivity: {
    html() { return `<div class="card"><div class="card-h">${ic('chart')}<h3>Weekly productivity</h3><span class="spacer"></span><span class="muted" style="font-size:12px" id="prod-sum"></span></div><div class="card-b"><div class="chart-box sm"><canvas id="ch-prod"></canvas></div></div></div>`; },
    after(el) {
      const days = D.range(D.add(D.today(), -6), D.today());
      const done = days.map(k => S.data.tasks.filter(t => T.completedOn(t) === k).length);
      const hab = days.map(k => H.dayPct(k) ?? 0);
      el.querySelector('#prod-sum').textContent = `${sum(done)} tasks done in 7 days`;
      mkChart(el.querySelector('#ch-prod'), {
        type: 'bar',
        data: {
          labels: days.map(k => k === D.today() ? 'Today' : DOW[D.parse(k).getDay()]),
          datasets: [
            { label: 'Tasks completed', data: done, backgroundColor: cssv('--accent'), borderRadius: 6, maxBarThickness: 28, yAxisID: 'y' },
            { label: 'Habits %', data: hab, type: 'line', borderColor: cssv('--warn'), backgroundColor: cssv('--warn'), tension: .35, pointRadius: 3, yAxisID: 'y1' },
          ],
        },
        options: { plugins: { legend: { display: true, position: 'bottom' } }, scales: { y: { ticks: { precision: 0 } }, y1: { position: 'right', min: 0, max: 100, grid: { display: false }, border: { display: false }, ticks: { callback: v => v + '%', color: cssv('--muted') } } } },
      });
    },
  },
  spending: {
    html() {
      const ym = D.ym(D.today()), cats = F.byCategory(F.inMonth(ym));
      return `<div class="card"><div class="card-h">${ic('wallet')}<h3>Spending · ${D.ymLabel(ym, true)}</h3><span class="spacer"></span><a class="btn sm ghost" href="#finance">Details</a></div><div class="card-b">
        ${cats.length ? `<div class="chart-box sm" style="height:150px"><canvas id="ch-spend"></canvas></div><div class="legend" style="margin-top:12px">${cats.slice(0, 5).map(([c, v], i) => `<div class="li"><span class="dotc" style="background:${SERIES()[i]}"></span>${esc(c)}<span class="v">${money(v)}</span></div>`).join('')}</div>` : empty('wallet', 'No expenses this month', 'Log an expense to see where your money goes.', '<button class="btn primary sm" data-add-exp>Add expense</button>')}
      </div></div>`;
    },
    after(el) {
      const cats = F.byCategory(F.inMonth(D.ym(D.today())));
      const a = el.querySelector('[data-add-exp]');
      if (a) a.onclick = () => openTx(null, { type: 'expense' });
      if (cats.length) mkChart(el.querySelector('#ch-spend'), { type: 'doughnut', data: { labels: cats.map(c => c[0]), datasets: [{ data: cats.map(c => c[1]), backgroundColor: SERIES(), borderWidth: 0 }] }, options: { cutout: '70%', plugins: { tooltip: { callbacks: { label: c => ` ${c.label}: ${money(c.raw)}` } } } } });
    },
  },
  recent: {
    html() {
      const list = [...S.data.tx].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt).slice(0, 6);
      return `<div class="card"><div class="card-h">${ic('swap')}<h3>Recent transactions</h3><span class="spacer"></span><button class="btn sm" data-add-tx>${ic('plus')} Add</button><a class="btn sm ghost" href="#finance" data-all-tx>View all</a></div><div class="card-b flush">${list.length ? `<div class="grid g2" style="gap:0 16px">${list.map(txRow).join('')}</div>` : empty('swap', 'No transactions yet', 'Track income and expenses to see your balance and trends.', '<button class="btn primary sm" data-add-tx>Add first transaction</button>')}</div></div>`;
    },
    after(el) {
      wireTxRows(el);
      el.querySelectorAll('[data-add-tx]').forEach(b => b.onclick = () => openTx());
      const a = el.querySelector('[data-all-tx]');
      if (a) a.onclick = () => setUI('finTab', 'transactions');
    },
  },
  quick: {
    html() {
      return `<div class="card"><div class="card-h">${ic('zap')}<h3>Quick add</h3></div><div class="card-b"><div class="qa-grid">${QUICK.map(q => `<button class="qa" data-q="${esc(q.id)}"><span class="qi" style="background:color-mix(in srgb, ${q.color} 15%, transparent);color:${q.color}">${ic(q.icon)}</span>${esc(q.label)}</button>`).join('')}</div></div></div>`;
    },
    after(el) { el.querySelectorAll('[data-q]').forEach(b => b.onclick = () => QUICK.find(q => q.id === b.dataset.q).fn()); },
  },
};

export function customizeDashboard() {
  const draw = el => {
    const ws = S.settings.widgets;
    el.querySelector('.modal-b').innerHTML = `<p class="muted">Show, hide and reorder the widgets on your dashboard.</p><div class="stack" style="gap:6px">${ws.map((w, i) => `<div class="widget-row"><button class="switch ${w.on ? 'on' : ''}" role="switch" aria-checked="${!!w.on}" data-tog="${i}" aria-label="Toggle ${WIDGET_NAMES[w.id]}"></button><span style="flex:1;font-weight:500">${WIDGET_NAMES[w.id]}</span><button class="btn ghost icon sm" data-mv="${i}:-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${ic('up')}</button><button class="btn ghost icon sm" data-mv="${i}:1" ${i === ws.length - 1 ? 'disabled' : ''} aria-label="Move down">${ic('down')}</button></div>`).join('')}</div>`;
    el.querySelectorAll('[data-tog]').forEach(b => b.onclick = async () => { ws[+b.dataset.tog].on = !ws[+b.dataset.tog].on; await saveSettings(); draw(el); refresh(); });
    el.querySelectorAll('[data-mv]').forEach(b => b.onclick = async () => { const [i, d] = b.dataset.mv.split(':').map(Number); [ws[i], ws[i + d]] = [ws[i + d], ws[i]]; await saveSettings(); draw(el); refresh(); });
  };
  openModal({
    title: 'Customize dashboard',
    footer: `<button class="btn" data-reset>Reset layout</button><button class="btn primary" data-close>Done</button>`,
    onMount: (el) => {
      draw(el);
      el.querySelector('[data-reset]').onclick = async () => { S.settings.widgets = DEFAULT_WIDGETS.map(id => ({ id, on: true })); await saveSettings(); draw(el); refresh(); };
    },
  });
}

VIEWS.home = {
  title: 'Dashboard',
  icon: 'home',
  render(el) {
    const today = D.today();
    const name = S.settings.name ? ', ' + esc(S.settings.name.split(' ')[0]) : '';
    const todayTasks = T.today(), overdue = T.overdue();
    const hp = H.dayPct();
    const summary = [];
    if (todayTasks.length + overdue.length) summary.push(`${todayTasks.length} task${todayTasks.length !== 1 ? 's' : ''} due today${overdue.length ? `, ${overdue.length} overdue` : ''}`);
    else summary.push('No tasks due today');
    const evs = E.on(today);
    if (evs.length) summary.push(`${evs.length} event${evs.length > 1 ? 's' : ''}`);
    if (hp != null) summary.push(`habits ${hp}% done`);

    let html = '';
    if (!S.settings.onboarded) html += welcomeCard();
    if (hasDemo()) html += `<div class="banner warn">${ic('sparkle')}<span>You're viewing <b>demo data</b>. It's marked as sample data and can be removed at any time.</span><span class="spacer"></span><button class="btn sm" data-rm-demo>Remove demo data</button></div>`;
    if (backupReminderDue()) {
      const last = Number(S.settings.lastBackup) || 0;
      const days = last ? Math.floor((nowMs() - last) / 864e5) : null;
      html += `<div class="banner warn" id="backup-reminder-banner">${ic('download')}<span>${days ? `It has been <b>${days} days</b> since your last JSON backup.` : 'You haven\'t exported a JSON backup yet.'} Keep a safe copy of your data.</span><span class="spacer"></span><button class="btn sm primary" data-bk-now>Export backup</button><button class="btn sm ghost" data-bk-later>Remind later</button></div>`;
    }
    html += `<div class="hero"><div><div class="eyebrow">${esc(D.long(today))}</div><h2>${greeting()}${name}</h2><p class="muted" style="margin-top:4px">${esc(summary.join(' · '))}</p></div>
      <div class="row" style="align-items:flex-end"><div class="clock" id="clock">--:--<small id="clock-sub"></small></div></div></div>`;
    const widgets = S.settings.widgets.filter(w => w.on && DASH_W[w.id]);
    html += `<div class="dash" style="grid-auto-flow:dense">${widgets.map(w => `<div class="${WIDGET_SIZE[w.id]}" data-w="${w.id}">${DASH_W[w.id].html()}</div>`).join('')}</div>`;
    if (!widgets.length) html += empty('sliders', 'All widgets are hidden', 'Turn some back on to see your day at a glance.', '<button class="btn primary" data-customize>Open Settings</button>');
    el.innerHTML = html;
    widgets.forEach(w => DASH_W[w.id].after && DASH_W[w.id].after(el.querySelector(`[data-w="${w.id}"]`)));
    el.querySelectorAll('[data-customize]').forEach(b => b.onclick = () => go('prefs'));
    const rm = el.querySelector('[data-rm-demo]');
    if (rm) rm.onclick = removeDemo;
    const bkNow = el.querySelector('[data-bk-now]');
    if (bkNow) bkNow.onclick = async () => { const m = await import('./settings.js'); m.exportBackup(); };
    const bkLater = el.querySelector('[data-bk-later]');
    if (bkLater) bkLater.onclick = async () => { S.settings.backupDismissedAt = nowMs(); await saveSettings(); refresh(); };
    wireWelcome(el);
    tickClock();
  },
};
