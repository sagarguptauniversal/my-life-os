/* Tasks view: List, Kanban Board, Calendar. */
import { S } from '../state.js';
import { $, esc, splitPair, D, DOW, groupBy, debounce } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, empty, ui, setUI, monthNav, wireMonthNav } from '../core/ui.js';
import { save, byId } from '../db.js';
import { PRIORITIES, STATUSES, T } from '../domain/tasks.js';
import { taskFocusMinutes, openFocusModal } from '../domain/focus.js';
import { openTask, prioPill, wireTaskLines } from '../modals.js';
import { VIEWS, go, refresh } from './registry.js';

export function monthGrid(ym, cellFn, sel) {
  const first = ym + '-01', start = D.weekStart(first), days = [];
  for (let k = start; days.length < 42; k = D.add(k, 1)) days.push(k);
  const rows = D.ym(days[35]) !== ym ? days.slice(0, 35) : days;
  return `<div class="table-wrap"><div class="cal" style="min-width:560px">${D.dowOrder().map(d => `<div class="cal-dow">${DOW[d]}</div>`).join('')}${rows.map(k => `<div class="cal-cell ${D.ym(k) !== ym ? 'out' : ''} ${k === D.today() ? 'today' : ''} ${k === sel ? 'sel' : ''}" data-day="${k}"><span class="dn">${D.parse(k).getDate()}</span>${cellFn(k)}</div>`).join('')}</div></div>`;
}

function taskRowHTML(t) {
  const subs = t.subtasks || [], sd = subs.filter(s => s.done).length, goal = t.goalId && byId('goals', t.goalId);
  const fMins = taskFocusMinutes(t);
  return `<div class="task-row ${T.done(t) ? 'done' : ''}" data-task="${esc(t.id)}"><span class="prio prio-${esc(t.priority || 'Low')}" title="${esc(t.priority)} priority"></span>
    <button class="check round ${T.done(t) ? 'on' : ''}" data-tcheck="${esc(t.id)}" aria-label="Toggle complete">${ic('check')}</button>
    <div class="t" data-topen="${esc(t.id)}"><div class="title">${esc(t.title)}</div><div class="meta">${T.dueLabel(t)}${t.status === 'In Progress' ? '<span class="pill info" style="height:18px">In progress</span>' : t.status === 'On Hold' ? '<span class="pill warn" style="height:18px">On hold</span>' : ''}${t.category ? `<span>${esc(t.category)}</span>` : ''}${t.recur && t.recur !== 'none' ? `<span title="Repeats ${esc(t.recur)}">${ic('repeat')} ${esc(t.recur)}</span>` : ''}${fMins ? `<span title="Focus logged">${ic('timer')} ${fMins}m</span>` : ''}${goal ? `<span>${ic('target')} ${esc(goal.title)}</span>` : ''}${(t.tags || []).map(x => `<span class="tag">#${esc(x)}</span>`).join('')}${t.remind !== '' && t.remind != null && t.due ? `<span title="Reminder set">${ic('bell')}</span>` : ''}</div></div>
    ${subs.length ? `<button class="btn ghost sm" data-subs="${esc(t.id)}" title="Subtasks">${ic('checklist')} ${sd}/${subs.length}</button>` : ''}
    ${!T.done(t) ? `<button class="btn ghost icon sm" data-tfocus="${esc(t.id)}" aria-label="Start focus timer" title="Start focus timer">${ic('play')}</button>` : ''}
    <button class="btn ghost icon sm" data-star="${esc(t.id)}" aria-label="Toggle important" style="color:${t.important ? 'var(--warn)' : 'var(--faint)'}">${ic('star')}</button>
    <span class="hide-sm">${prioPill(t.priority)}</span></div>
    ${subs.length ? `<div class="task-subs" data-subs-for="${esc(t.id)}" hidden>${subs.map(s => `<label class="row nowrap" style="gap:9px;padding:3px 0;font-size:13px"><input type="checkbox" data-sub="${esc(t.id)}:${esc(s.id)}" ${s.done ? 'checked' : ''} style="accent-color:var(--accent);width:15px;height:15px"><span style="${s.done ? 'text-decoration:line-through;color:var(--muted)' : ''}">${esc(s.text)}</span></label>`).join('')}</div>` : ''}`;
}

function wireTaskRows(el) {
  wireTaskLines(el);
  el.querySelectorAll('[data-tfocus]').forEach(b => b.onclick = () => openFocusModal(byId('tasks', b.dataset.tfocus)));
  el.querySelectorAll('[data-star]').forEach(b => b.onclick = () => { const t = byId('tasks', b.dataset.star); t.important = !t.important; save('tasks', t); });
  el.querySelectorAll('[data-subs]').forEach(b => b.onclick = () => {
    const s = el.querySelector(`[data-subs-for="${b.dataset.subs}"]`);
    s.hidden = !s.hidden;
    const o = ui('openSubs', {});
    o[b.dataset.subs] = !s.hidden;
    setUI('openSubs', o);
  });
  Object.entries(ui('openSubs', {})).forEach(([id, open]) => { const s = el.querySelector(`[data-subs-for="${id}"]`); if (s && open) s.hidden = false; });
  el.querySelectorAll('[data-sub]').forEach(cb => cb.onchange = () => {
    const [tid, sid] = splitPair(cb.dataset.sub);
    const t = byId('tasks', tid);
    const s = t.subtasks.find(x => x.id === sid);
    s.done = cb.checked;
    if (t.subtasks.every(x => x.done) && !T.done(t)) toast('All subtasks done. Mark the task complete?', 'info', { label: 'Complete', fn: () => T.toggle(t) });
    save('tasks', t);
  });
}

function taskList(el, l, list, sort) {
  const msgs = {
    today: ['sun', 'Nothing due today', 'Enjoy the calm, or pull something forward from Upcoming.'],
    upcoming: ['calendar', 'No upcoming tasks', 'Tasks with a future due date appear here.'],
    overdue: ['check', 'Nothing overdue', "You're on top of everything."],
    important: ['star', 'No important tasks', 'Star a task or set High/Urgent priority.'],
    completed: ['trophy', 'No completed tasks yet', 'Finished tasks are kept here.'],
    all: ['tasks', 'No tasks yet', 'Create your first task to get organised.'],
  };
  if (!l.length) {
    const [i, a, b] = msgs[list];
    el.innerHTML = `<div class="card">${empty(i, a, b, '<button class="btn primary sm" data-new2>New task</button>')}</div>`;
    el.querySelector('[data-new2]').onclick = () => openTask(null, list === 'today' ? { due: D.today() } : {});
    return;
  }
  let html = '';
  if (sort === 'due' && (list === 'upcoming' || list === 'all' || list === 'today')) {
    const groups = groupBy(l, t => !t.due ? 'none' : (!T.done(t) && t.due < D.today()) ? 'overdue' : t.due);
    const keys = Object.keys(groups).sort((a, b) => a === 'overdue' ? -1 : b === 'overdue' ? 1 : a === 'none' ? 1 : b === 'none' ? -1 : a.localeCompare(b));
    html = keys.map(k => `<div class="card" style="margin-bottom:12px"><div class="card-h" style="min-height:38px;padding-top:10px"><h3 class="${k === 'overdue' ? 'bad' : ''}">${k === 'overdue' ? 'Overdue' : k === 'none' ? 'No due date' : D.rel(k) + (Math.abs(D.diff(D.today(), k)) < 7 ? ` <span class="muted" style="font-weight:450">· ${D.short(k)}</span>` : '')}</h3><span class="muted num" style="font-size:12px">${groups[k].length}</span></div><div style="padding:4px 0">${groups[k].map(taskRowHTML).join('')}</div></div>`).join('');
  } else {
    html = `<div class="card" style="padding:4px 0">${l.map(taskRowHTML).join('')}</div>`;
  }
  el.innerHTML = html;
  wireTaskRows(el);
}

function taskBoard(el, l) {
  el.innerHTML = `<p class="muted" style="font-size:12.5px;margin:-6px 0 12px">Drag cards between columns to change status. On touch screens, tap a card to edit its status.</p><div class="board">${STATUSES.map(s => { const items = T.sort(l.filter(t => (t.status || 'Not Started') === s), 'priority'); return `<div class="col" data-col="${s}"><div class="col-h"><span class="dotc" style="background:${s === 'Completed' ? 'var(--good)' : s === 'In Progress' ? 'var(--info)' : s === 'On Hold' ? 'var(--warn)' : 'var(--faint)'}"></span>${s}<span class="num">${items.length}</span><span class="spacer"></span><button class="btn ghost icon sm" data-addcol="${s}" aria-label="Add task to ${s}">${ic('plus')}</button></div>${items.slice(0, s === 'Completed' ? 30 : 200).map(t => `<div class="kcard" draggable="true" data-k="${esc(t.id)}"><div class="row nowrap" style="gap:6px"><span class="prio prio-${esc(t.priority)}" style="height:14px;align-self:center"></span><span class="title" style="flex:1">${esc(t.title)}</span></div><div class="meta">${T.dueLabel(t)}${prioPill(t.priority)}${(t.subtasks || []).length ? `<span>${ic('checklist')} ${(t.subtasks || []).filter(x => x.done).length}/${t.subtasks.length}</span>` : ''}${(t.tags || []).slice(0, 2).map(x => `<span class="tag">#${esc(x)}</span>`).join('')}</div></div>`).join('')}${!items.length ? '<div class="muted" style="font-size:12.5px;text-align:center;padding:20px 0">Drop tasks here</div>' : ''}</div>`; }).join('')}</div>`;
  let drag = null;
  el.querySelectorAll('.kcard').forEach(c => {
    c.addEventListener('dragstart', e => { drag = c.dataset.k; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', drag); } catch { } });
    c.addEventListener('dragend', () => c.classList.remove('dragging'));
    c.addEventListener('click', () => openTask(byId('tasks', c.dataset.k)));
  });
  el.querySelectorAll('.col').forEach(col => {
    col.addEventListener('dragover', e => { e.preventDefault(); col.classList.add('over'); });
    col.addEventListener('dragleave', () => col.classList.remove('over'));
    col.addEventListener('drop', async e => {
      e.preventDefault();
      col.classList.remove('over');
      const t = byId('tasks', drag);
      if (!t || t.status === col.dataset.col) return;
      if (col.dataset.col === 'Completed') { t.status = 'In Progress'; await T.toggle(t); }
      else { t.status = col.dataset.col; t.completedAt = null; t.completedOn = null; await save('tasks', t); }
    });
  });
  el.querySelectorAll('[data-addcol]').forEach(b => b.onclick = () => openTask(null, { status: b.dataset.addcol }));
}

function taskCalendar(el, l) {
  const ym = ui('taskCalMonth', D.ym(D.today()));
  el.innerHTML = `<div class="toolbar">${monthNav('taskCalMonth', D.ymLabel(ym))}<span class="muted" style="font-size:12.5px">Click a day to add a task due that day.</span></div>${monthGrid(ym, k => { const ts = l.filter(t => t.due === k); return ts.slice(0, 3).map(t => `<div class="chip tk ${T.done(t) ? 'done' : ''}" data-tk="${esc(t.id)}">${esc(t.title)}</div>`).join('') + (ts.length > 3 ? `<div class="more">+${ts.length - 3} more</div>` : ''); })}`;
  wireMonthNav(el, 'taskCalMonth', refresh);
  el.querySelectorAll('[data-tk]').forEach(c => c.onclick = e => { e.stopPropagation(); openTask(byId('tasks', c.dataset.tk)); });
  el.querySelectorAll('[data-day]').forEach(c => c.onclick = () => openTask(null, { due: c.dataset.day }));
}

VIEWS.tasks = {
  title: 'Tasks',
  icon: 'tasks',
  render(el) {
    const list = ui('taskList', 'today'), view = ui('taskView', 'list');
    const f = ui('taskFilter', { q: '', prio: '', cat: '', tag: '', status: '', sort: 'due' });
    const lists = [['today', 'Today', T.today().length + T.overdue().length], ['upcoming', 'Upcoming', T.upcoming().length], ['overdue', 'Overdue', T.overdue().length], ['important', 'Important', T.important().length], ['completed', 'Completed', T.completed().length], ['all', 'All', S.data.tasks.length]];
    const tags = [...new Set(S.data.tasks.flatMap(t => t.tags || []))].sort();
    const cats = [...new Set([...S.settings.taskCats, ...S.data.tasks.map(t => t.category).filter(Boolean)])];
    el.innerHTML = `<div class="page-head"><div><h2>Tasks</h2><p>${T.open().length} open · ${T.completed().filter(t => D.ym(T.completedOn(t) || '') === D.ym(D.today())).length} completed this month</p></div><span class="spacer"></span>
      <button class="btn" data-fstudio>${ic('timer')} Focus</button>
      <div class="tabs">${[['list', 'list', 'List'], ['board', 'board', 'Board'], ['calendar', 'calendar', 'Calendar']].map(([k, i, l]) => `<button class="${view === k ? 'on' : ''}" data-view="${k}">${ic(i)}<span class="hide-sm">${l}</span></button>`).join('')}</div>
      <button class="btn primary" data-new>${ic('plus')} New task</button></div>
      ${view === 'list' ? `<div class="toolbar"><div class="tabs">${lists.map(([k, l, n]) => `<button class="${list === k ? 'on' : ''}" data-list="${k}">${l} <span class="cnt">${n}</span></button>`).join('')}</div></div>` : ''}
      <div class="toolbar"><div class="search-inp">${ic('search')}<input class="input sm" id="tk-q" placeholder="Search tasks…" value="${esc(f.q)}"></div>
        <select class="input sm" id="tk-prio"><option value="">Any priority</option>${PRIORITIES.map(p => `<option ${f.prio === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
        <select class="input sm" id="tk-cat"><option value="">Any category</option>${cats.map(c => `<option ${f.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        ${tags.length ? `<select class="input sm" id="tk-tag"><option value="">Any tag</option>${tags.map(c => `<option ${f.tag === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
        ${view === 'list' ? `<select class="input sm" id="tk-status"><option value="">Any status</option>${STATUSES.map(c => `<option ${f.status === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
        <select class="input sm" id="tk-sort">${[['due', 'Sort: Due date'], ['priority', 'Sort: Priority'], ['created', 'Sort: Newest'], ['title', 'Sort: A–Z']].map(([k, l]) => `<option value="${k}" ${f.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}
        ${f.q || f.prio || f.cat || f.tag || f.status ? `<button class="btn sm ghost" data-clear>${ic('x')} Clear filters</button>` : ''}</div>
      <div id="tk-body"></div>`;
    el.querySelector('[data-fstudio]').onclick = () => go('focus');
    el.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { setUI('taskView', b.dataset.view); refresh(); });
    el.querySelectorAll('[data-list]').forEach(b => b.onclick = () => { setUI('taskList', b.dataset.list); refresh(); });
    el.querySelector('[data-new]').onclick = () => openTask(null, list === 'today' ? { due: D.today() } : list === 'important' ? { important: true } : {});
    const c = el.querySelector('[data-clear]');
    if (c) c.onclick = () => { setUI('taskFilter', { q: '', prio: '', cat: '', tag: '', status: '', sort: f.sort }); refresh(); };
    const applyF = l => l.filter(t => (!f.prio || t.priority === f.prio) && (!f.cat || t.category === f.cat) && (!f.tag || (t.tags || []).includes(f.tag)) && (!f.status || t.status === f.status) && (!f.q || [t.title, t.desc, (t.tags || []).join(' '), t.category, (t.subtasks || []).map(s => s.text).join(' ')].join(' ').toLowerCase().includes(f.q.toLowerCase())));
    const body = $('#tk-body', el);
    const draw = () => {
      if (view === 'board') return taskBoard(body, applyF(S.data.tasks));
      if (view === 'calendar') return taskCalendar(body, applyF(S.data.tasks));
      const base = { today: [...T.overdue(), ...T.today()], upcoming: T.upcoming(), overdue: T.overdue(), important: T.important(), completed: T.completed(), all: S.data.tasks }[list];
      let l = T.sort(applyF(base), f.sort);
      if (list === 'completed') l = [...l].sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
      taskList(body, l, list, f.sort);
    };
    const upd = () => { setUI('taskFilter', f); draw(); };
    $('#tk-q', el).oninput = debounce(e => { f.q = e.target.value; upd(); }, 150);
    [['tk-prio', 'prio'], ['tk-cat', 'cat'], ['tk-tag', 'tag'], ['tk-status', 'status'], ['tk-sort', 'sort']].forEach(([id, k]) => {
      const s = $('#' + id, el);
      if (s) s.onchange = e => { f[k] = e.target.value; setUI('taskFilter', f); refresh(); };
    });
    draw();
  },
};
