/* Reusable create/edit modals and shared row templates. */
import { S } from './state.js';
import { esc, D, clone, sum, money, nowMs } from './core/utils.js';
import { ic } from './core/icons.js';
import { toast, formModal, confirmBox, PALETTE, setUI } from './core/ui.js';
import { save, removeItem, saveSettings, byId } from './db.js';
import { F, nextRecurDate, processRecurringTx } from './domain/finance.js';
import { matchCategoryRule } from './domain/nlp.js';
import { openFocusModal } from './domain/focus.js';
import { exportCalendarICS } from './domain/ics.js';
import { PRIORITIES, STATUSES, T } from './domain/tasks.js';
import { GOAL_CATS, G } from './domain/goals.js';
import { REMIND_OPTS } from './domain/reminders.js';
import { go, refresh } from './views/registry.js';

export async function ensureCat(listKey, val) {
  if (val && !S.settings[listKey].includes(val)) {
    S.settings[listKey].push(val);
    await saveSettings();
  }
}

export const txRow = t => `<div class="list-row clickable" data-tx="${esc(t.id)}"><div class="qi" style="background:${t.type === 'income' ? 'var(--good-soft)' : 'var(--bad-soft)'};color:${t.type === 'income' ? 'var(--good)' : 'var(--bad)'}">${ic(t.type)}</div><div class="t"><div>${esc(t.desc || t.category)}</div><div class="meta">${esc(t.category)} · ${D.rel(t.date)}${t.method ? ' · ' + esc(t.method) : ''}${t.recur && t.recur !== 'none' ? ` · ${ic('repeat')} ${esc(t.recur)}` : ''}</div></div><div class="money ${t.type === 'income' ? 'good' : ''}" style="font-weight:600">${t.type === 'income' ? '+' : '−'}${money(t.amount, { dec: true })}</div></div>`;

export function wireTxRows(el) {
  el.querySelectorAll('[data-tx]').forEach(r => r.onclick = e => {
    if (e.target.closest('[data-del-tx]')) return;
    openTx(byId('tx', r.dataset.tx));
  });
}

export const prioPill = p => `<span class="pill ${p === 'Urgent' ? 'bad' : p === 'High' ? 'warn' : p === 'Medium' ? 'info' : ''}">${esc(p || 'Low')}</span>`;

export function taskLine(t, opts = {}) {
  const subs = t.subtasks || [], sd = subs.filter(s => s.done).length;
  return `<div class="list-row ${T.done(t) ? 'done' : ''}" data-task="${esc(t.id)}"><button class="check round ${T.done(t) ? 'on' : ''}" data-tcheck="${esc(t.id)}" aria-label="Toggle complete">${ic('check')}</button><div class="t clickable" data-topen="${esc(t.id)}"><div>${esc(t.title)}</div><div class="meta">${T.dueLabel(t)}${subs.length ? `<span>${ic('checklist')} ${sd}/${subs.length}</span>` : ''}${t.recur && t.recur !== 'none' ? `<span>${ic('repeat')}</span>` : ''}${opts.cat !== false && t.category ? `<span>${esc(t.category)}</span>` : ''}</div></div>${prioPill(t.priority)}</div>`;
}

export function wireTaskLines(el) {
  el.querySelectorAll('[data-tcheck]').forEach(b => b.onclick = () => T.toggle(byId('tasks', b.dataset.tcheck)));
  el.querySelectorAll('[data-topen]').forEach(b => b.onclick = () => openTask(byId('tasks', b.dataset.topen)));
}

export function budgetWarn(cat, ym) {
  const b = F.budgetStatus(ym).find(x => x.category === cat);
  if (b && b.pct >= 100) toast(`${cat} budget exceeded: ${money(b.spent)} of ${money(b.limit)}`, 'bad');
  else if (b && b.pct >= 80) toast(`${cat} budget at ${b.pct}%`, 'warn');
}

export function openTx(tx, defaults = {}) {
  const isNew = !tx;
  const linkedDebt = tx && tx.splitDebtId ? byId('debts', tx.splitDebtId) : null;
  const v = tx ? clone(tx) : Object.assign({ type: 'expense', date: D.today(), method: S.settings.methods[0], category: '', recur: 'none', recurUntil: '', split: false, splitPerson: '', splitOwed: '' }, defaults);
  if (linkedDebt && !v.split) { v.split = true; v.splitPerson = v.splitPerson || linkedDebt.person; v.splitOwed = v.splitOwed || linkedDebt.amount; }
  if (!v.recur) v.recur = 'none';
  const fields = [
    { name: 'type', type: 'seg', cls: 'type-exp', options: [{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }] },
    { name: 'amount', label: 'Amount', type: 'money', required: true },
    { type: 'row', fields: [
      { name: 'category', label: 'Category', type: 'select', required: true, allowNew: true, empty: 'Choose…', options: vals => vals.type === 'income' ? S.settings.incomeCats : S.settings.expenseCats },
      { name: 'date', label: 'Date', type: 'date', required: true },
    ] },
    { type: 'row', fields: [
      { name: 'method', label: 'Payment method', type: 'select', allowNew: true, options: S.settings.methods },
      { name: 'desc', label: 'Description', placeholder: 'e.g. Lunch with friends' },
    ] },
    { type: 'row', fields: [
      { name: 'recur', label: 'Repeat', type: 'select', options: [{ value: 'none', label: 'Does not repeat' }, { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }] },
      { name: 'recurUntil', label: 'Repeat until', type: 'date', when: x => x.recur && x.recur !== 'none' },
    ] },
    { name: 'split', label: 'Split this expense (track share owed to me)', type: 'checkbox', when: x => x.type === 'expense' },
    { type: 'row', fields: [
      { name: 'splitPerson', label: 'Split with', placeholder: 'Person name', required: true, when: x => x.type === 'expense' && x.split },
      { name: 'splitOwed', label: 'They owe me', type: 'money', required: true, when: x => x.type === 'expense' && x.split },
    ] },
    { name: 'note', label: 'Notes', type: 'textarea', rows: 2, placeholder: 'Optional' },
  ];
  let manualCat = !isNew && !!v.category;
  fields._onChange = form => {
    const t = form.querySelector('[name=type]').value, sel = form.querySelector('[name=category]');
    if (sel.dataset.for === t) return;
    if (!sel.dataset.for) { sel.dataset.for = v.type; if (v.type === t) return; }
    sel.dataset.for = t;
    const cats = t === 'income' ? S.settings.incomeCats : S.settings.expenseCats;
    sel.innerHTML = `<option value="">Choose…</option>${cats.map(c => `<option>${esc(c)}</option>`).join('')}<option value="__new">+ New…</option>`;
    const ni = form.querySelector('[data-new-for="category"]');
    if (ni) { ni.hidden = true; ni.value = ''; }
  };
  const m = formModal({
    title: isNew ? 'Add transaction' : 'Edit transaction',
    fields,
    values: v,
    submitText: isNew ? 'Add' : 'Save',
    onSubmit: async vals => {
      if (vals.recur !== 'none' && vals.recurUntil && vals.recurUntil < vals.date) {
        toast('"Repeat until" must be after the transaction date.', 'bad');
        return false;
      }
      if (vals.type === 'expense' && vals.split && vals.splitOwed > vals.amount) {
        toast('"They owe me" cannot exceed the total expense.', 'bad');
        return false;
      }
      await ensureCat(vals.type === 'income' ? 'incomeCats' : 'expenseCats', vals.category);
      await ensureCat('methods', vals.method);
      const prevDate = tx && tx.date;
      const prevRecur = tx && tx.recur;
      const o = Object.assign(tx || {}, vals, { amount: Math.round(vals.amount * 100) / 100 });
      if (o.recur === 'none') {
        o.recurNext = '';
        o.recurUntil = '';
      } else if (isNew || prevDate !== o.date || prevRecur !== o.recur || !o.recurNext) {
        o.recurNext = nextRecurDate(o.date, o.recur);
      }
      if (o.type !== 'expense' || !o.split) {
        if (o.splitDebtId) {
          const oldD = byId('debts', o.splitDebtId);
          if (oldD && !oldD.settled) await removeItem('debts', oldD.id, { silent: true });
        }
        o.split = false;
        o.splitPerson = '';
        o.splitOwed = '';
        o.splitDebtId = '';
      } else {
        o.splitOwed = Math.round(Number(o.splitOwed) * 100) / 100;
      }
      await save('tx', o, { silent: true });
      if (o.type === 'expense' && o.split) {
        const existingDebt = o.splitDebtId ? byId('debts', o.splitDebtId) : null;
        const dRec = Object.assign(existingDebt || {}, {
          direction: 'owed',
          person: o.splitPerson,
          amount: o.splitOwed,
          date: o.date,
          note: `Split: ${o.desc || o.category}`,
          txId: o.id,
          settled: existingDebt ? !!existingDebt.settled : false,
        });
        await save('debts', dRec, { silent: true });
        if (o.splitDebtId !== dRec.id) {
          o.splitDebtId = dRec.id;
          await save('tx', o, { silent: true });
        }
      }
      const extra = o.recur !== 'none' ? await processRecurringTx() : 0;
      refresh();
      toast(isNew ? `${vals.type === 'income' ? 'Income' : 'Expense'} of ${money(o.amount)} added${extra ? ` (+${extra} due occurrence${extra > 1 ? 's' : ''})` : ''}` : 'Transaction updated');
      if (isNew && vals.type === 'expense') budgetWarn(vals.category, D.ym(vals.date));
    },
    onDelete: tx ? () => confirmBox({ title: 'Delete transaction?', message: `${money(tx.amount)} · ${tx.category} on ${D.fmt(tx.date)}` }).then(async ok => {
      if (ok) {
        if (tx.splitDebtId) {
          const d = byId('debts', tx.splitDebtId);
          if (d && !d.settled) await removeItem('debts', d.id, { silent: true });
        }
        await removeItem('tx', tx.id);
        toast('Transaction deleted');
      }
      return ok;
    }) : null,
  });
  const modalEl = m && m.el;
  if (modalEl) {
    const catSel = modalEl.querySelector('[name=category]');
    const descInp = modalEl.querySelector('[name=desc]');
    const typeInp = modalEl.querySelector('[name=type]');
    const amtInp = modalEl.querySelector('[name=amount]');
    const splitCb = modalEl.querySelector('[name=split]');
    const splitOwedInp = modalEl.querySelector('[name=splitOwed]');
    if (catSel) catSel.addEventListener('change', () => { manualCat = true; });
    if (descInp && catSel) {
      descInp.addEventListener('input', () => {
        if (manualCat) return;
        const r = matchCategoryRule(descInp.value, typeInp ? typeInp.value : 'expense');
        if (r && [...catSel.options].some(o => o.value === r.category || o.textContent === r.category)) {
          catSel.value = r.category;
        }
      });
    }
    if (splitCb && splitOwedInp && amtInp) {
      splitCb.addEventListener('change', () => {
        if (splitCb.checked && !splitOwedInp.value && Number(amtInp.value) > 0) {
          splitOwedInp.value = String(Math.round((Number(amtInp.value) / 2) * 100) / 100);
        }
      });
    }
  }
}

export function openTask(task, defaults = {}) {
  const isNew = !task;
  const v = task ? clone(task) : Object.assign({ priority: 'Medium', status: 'Not Started', recur: 'none', category: S.settings.taskCats[0], remind: '', subtasks: [] }, defaults);
  if (v.remind == null) v.remind = '';
  const m = formModal({
    title: isNew ? 'New task' : 'Edit task',
    size: 'lg',
    submitText: isNew ? 'Create task' : 'Save',
    extraFooter: task ? `<button class="btn" type="button" data-tk-focus>${ic('timer')} Focus</button>` : '',
    values: v,
    fields: [
      { name: 'title', label: 'Title', required: true, placeholder: 'What needs doing?' },
      { name: 'desc', label: 'Description', type: 'textarea', rows: 2, placeholder: 'Details, links, context' },
      { type: 'row', fields: [
        { name: 'priority', label: 'Priority', type: 'select', options: PRIORITIES },
        { name: 'status', label: 'Status', type: 'select', options: STATUSES },
        { name: 'category', label: 'Category', type: 'select', allowNew: true, options: S.settings.taskCats },
      ] },
      { type: 'row', fields: [
        { name: 'due', label: 'Due date', type: 'date' },
        { name: 'time', label: 'Time', type: 'time' },
        { name: 'recur', label: 'Repeat', type: 'select', options: [{ value: 'none', label: 'Does not repeat' }, { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }] },
      ] },
      { type: 'row', fields: [
        { name: 'remind', label: 'Reminder', type: 'select', options: REMIND_OPTS, hint: 'Shown while My Life OS is open' },
        { name: 'goalId', label: 'Linked goal', type: 'select', empty: 'None', options: () => S.data.goals.filter(g => !G.done(g) || g.id === v.goalId).map(g => ({ value: g.id, label: g.title })) },
      ] },
      { name: 'tags', label: 'Tags', type: 'tags', placeholder: 'e.g. exam, urgent-call' },
      { name: 'subtasks', label: 'Subtasks / checklist', type: 'checklist', itemLabel: 'subtask' },
      { name: 'important', label: 'Mark as important', type: 'checkbox' },
    ],
    onSubmit: async vals => {
      if (vals.recur !== 'none' && !vals.due) { toast('Repeating tasks need a due date.', 'bad'); return false; }
      await ensureCat('taskCats', vals.category);
      const o = Object.assign(task || {}, vals);
      if (o.status === 'Completed' && !o.completedAt) { o.completedAt = nowMs(); o.completedOn = D.today(); }
      if (o.status !== 'Completed') { o.completedAt = null; o.completedOn = null; }
      await save('tasks', o);
      toast(isNew ? 'Task created' : 'Task saved');
    },
    onDelete: task ? () => confirmBox({ title: 'Delete task?', message: `"${task.title}" will be removed permanently.` }).then(async ok => { if (ok) { await removeItem('tasks', task.id); toast('Task deleted'); } return ok; }) : null,
  });
  const fBtn = m && m.el && m.el.querySelector('[data-tk-focus]');
  if (fBtn) fBtn.onclick = () => { m.close(); openFocusModal(task); };
}

export function openHabit(h) {
  const isNew = !h;
  const v = h ? clone(h) : { freq: 'daily', target: 1, color: PALETTE[S.data.habits.length % PALETTE.length] };
  formModal({
    title: isNew ? 'New habit' : 'Edit habit',
    submitText: isNew ? 'Create habit' : 'Save',
    values: v,
    fields: [
      { name: 'name', label: 'Habit', required: true, placeholder: 'e.g. Read 20 pages' },
      { name: 'freq', label: 'Frequency', type: 'seg', options: [{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }] },
      { name: 'target', label: 'Times per period', type: 'number', min: 1, step: 1, required: true, hint: 'e.g. 8 glasses of water a day, or gym 4 times a week' },
      { name: 'color', label: 'Color', type: 'color' },
      { name: 'why', label: 'Why it matters (optional)', type: 'textarea', rows: 2 },
    ],
    onSubmit: async vals => {
      const o = Object.assign(h || { log: {} }, vals, { target: Math.max(1, Math.round(vals.target)) });
      await save('habits', o);
      toast(isNew ? 'Habit created' : 'Habit saved');
    },
    onDelete: h ? () => confirmBox({ title: 'Delete habit?', message: `"${h.name}" and its entire history will be removed.` }).then(async ok => { if (ok) { await removeItem('habits', h.id); toast('Habit deleted'); } return ok; }) : null,
  });
}

export function openGoal(g) {
  const isNew = !g;
  const v = g ? clone(g) : { category: 'Personal', term: 'short', mode: 'auto', manual: 0, milestones: [] };
  formModal({
    title: isNew ? 'New goal' : 'Edit goal',
    size: 'lg',
    submitText: isNew ? 'Create goal' : 'Save',
    values: v,
    fields: [
      { name: 'title', label: 'Goal', required: true, placeholder: 'e.g. Crack campus placement' },
      { name: 'desc', label: 'Description', type: 'textarea', rows: 2 },
      { type: 'row', fields: [
        { name: 'category', label: 'Category', type: 'select', options: GOAL_CATS },
        { name: 'term', label: 'Horizon', type: 'select', options: [{ value: 'short', label: 'Short-term' }, { value: 'long', label: 'Long-term' }] },
        { name: 'target', label: 'Target date', type: 'date' },
      ] },
      { name: 'milestones', label: 'Milestones', type: 'checklist', itemLabel: 'milestone' },
      { name: 'mode', label: 'Progress', type: 'seg', options: [{ value: 'auto', label: 'From milestones & tasks' }, { value: 'manual', label: 'Set manually' }] },
      { name: 'manual', label: 'Progress %', type: 'number', min: 0, max: 100, when: x => x.mode === 'manual' },
    ],
    onSubmit: async vals => {
      const o = Object.assign(g || { updates: [], status: 'Active' }, vals);
      o.manual = Math.min(100, Math.max(0, Number(o.manual) || 0));
      await save('goals', o);
      toast(isNew ? 'Goal created' : 'Goal saved');
    },
    onDelete: g ? () => confirmBox({ title: 'Delete goal?', message: `"${g.title}" will be removed. Linked tasks are kept.` }).then(async ok => {
      if (ok) {
        S.data.tasks.filter(t => t.goalId === g.id).forEach(t => { t.goalId = ''; save('tasks', t, { silent: true }); });
        await removeItem('goals', g.id);
        toast('Goal deleted');
      }
      return ok;
    }) : null,
  });
}

export function openEvent(ev, defaults = {}) {
  const isNew = !ev;
  const v = ev ? clone(ev) : Object.assign({ date: D.today(), time: '', recur: 'none', remind: '', color: PALETTE[0], allDay: false }, defaults);
  if (v.remind == null) v.remind = '';
  const m = formModal({
    title: isNew ? 'New event' : 'Edit event',
    submitText: isNew ? 'Create event' : 'Save',
    extraFooter: ev ? `<button class="btn" type="button" data-ev-ics>${ic('download')} .ics</button>` : '',
    values: v,
    fields: [
      { name: 'title', label: 'Title', required: true, placeholder: 'e.g. Dentist appointment' },
      { type: 'row', fields: [{ name: 'date', label: 'Date', type: 'date', required: true }, { name: 'time', label: 'Start', type: 'time', when: x => !x.allDay }, { name: 'end', label: 'End', type: 'time', when: x => !x.allDay }] },
      { name: 'allDay', label: 'All-day event', type: 'checkbox' },
      { type: 'row', fields: [
        { name: 'recur', label: 'Repeat', type: 'select', options: [{ value: 'none', label: 'Does not repeat' }, { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }] },
        { name: 'until', label: 'Repeat until', type: 'date', when: x => x.recur !== 'none' },
      ] },
      { name: 'remind', label: 'Reminder', type: 'select', options: REMIND_OPTS, hint: 'Shown while My Life OS is open in a tab' },
      { name: 'location', label: 'Location', placeholder: 'Optional' },
      { name: 'note', label: 'Notes', type: 'textarea', rows: 2 },
      { name: 'color', label: 'Color', type: 'color' },
    ],
    onSubmit: async vals => {
      if (vals.until && vals.until < vals.date) { toast('"Repeat until" must be after the start date.', 'bad'); return false; }
      if (!vals.allDay && vals.time && vals.end && vals.end < vals.time) { toast('End time must be after start time.', 'bad'); return false; }
      const o = Object.assign(ev || {}, vals);
      await save('events', o);
      toast(isNew ? 'Event created' : 'Event saved');
    },
    onDelete: ev ? () => confirmBox({ title: 'Delete event?', message: `"${ev.title}"${ev.recur && ev.recur !== 'none' ? ' and all its repeats' : ''} will be removed.` }).then(async ok => { if (ok) { await removeItem('events', ev.id); toast('Event deleted'); } return ok; }) : null,
  });
  const icsBtn = m && m.el && m.el.querySelector('[data-ev-ics]');
  if (icsBtn) icsBtn.onclick = () => exportCalendarICS({ events: [ev], includeTasks: false, includeDates: false, filename: `event-${ev.date || D.today()}.ics` });
}

export function openQuickNote() {
  formModal({
    title: 'Quick note',
    size: 'lg',
    submitText: 'Save note',
    values: { folder: S.settings.noteFolders[0] || '' },
    fields: [
      { name: 'title', label: 'Title', required: true },
      { name: 'body', label: 'Note (Markdown supported)', type: 'textarea', rows: 7 },
      { type: 'row', fields: [{ name: 'folder', label: 'Folder', type: 'select', allowNew: true, empty: 'No folder', options: S.settings.noteFolders }, { name: 'tags', label: 'Tags', type: 'tags' }] },
    ],
    onSubmit: async vals => {
      await ensureCat('noteFolders', vals.folder);
      const n = await save('notes', { ...vals, pinned: false });
      toast('Note saved', 'good', { label: 'Open', fn: () => { setUI('noteSel', n.id); go('notes'); } });
    },
  });
}

export function openBudget(b) {
  formModal({
    title: b ? 'Edit budget' : 'Set a monthly budget',
    values: b ? clone(b) : {},
    submitText: 'Save budget',
    fields: [
      { name: 'category', label: 'Expense category', type: 'select', required: true, empty: 'Choose…', allowNew: true, options: () => S.settings.expenseCats.filter(c => !S.data.budgets.some(x => x.category === c) || (b && b.category === c)) },
      { name: 'limit', label: 'Monthly limit', type: 'money', required: true },
    ],
    onSubmit: async vals => { await ensureCat('expenseCats', vals.category); await save('budgets', Object.assign(b || {}, vals)); toast('Budget saved'); },
    onDelete: b ? () => confirmBox({ title: 'Remove budget?', message: `Stop tracking a budget for ${b.category}.`, okText: 'Remove' }).then(async ok => { if (ok) await removeItem('budgets', b.id); return ok; }) : null,
  });
}

export function openDebt(d, direction = 'owed') {
  formModal({
    title: d ? 'Edit record' : 'Track money owed',
    values: d ? clone(d) : { direction, date: D.today() },
    submitText: 'Save',
    fields: [
      { name: 'direction', type: 'seg', options: [{ value: 'owed', label: 'They owe me' }, { value: 'owe', label: 'I owe them' }] },
      { type: 'row', fields: [{ name: 'person', label: 'Person', required: true }, { name: 'amount', label: 'Amount', type: 'money', required: true }] },
      { type: 'row', fields: [{ name: 'date', label: 'Date', type: 'date' }, { name: 'due', label: 'Due by', type: 'date' }] },
      { name: 'note', label: 'What for', placeholder: 'e.g. Movie tickets' },
      { name: 'settled', label: 'Settled', type: 'checkbox' },
    ],
    onSubmit: async vals => { await save('debts', Object.assign(d || {}, vals)); toast('Saved'); },
    onDelete: d ? () => confirmBox({ title: 'Delete record?', message: `${d.person} · ${money(d.amount)}` }).then(async ok => { if (ok) await removeItem('debts', d.id); return ok; }) : null,
  });
}

export function openSavings(s) {
  formModal({
    title: s ? 'Edit savings pot' : 'New savings pot',
    values: s ? clone(s) : { color: PALETTE[2] },
    submitText: 'Save',
    fields: [
      { name: 'name', label: 'Name', required: true, placeholder: 'e.g. Emergency fund, New laptop' },
      { type: 'row', fields: [{ name: 'target', label: 'Target amount', type: 'money', required: true }, { name: 'deadline', label: 'Target date', type: 'date' }] },
      { name: 'color', label: 'Color', type: 'color' },
    ],
    onSubmit: async vals => { await save('savings', Object.assign(s || { contributions: [] }, vals)); toast('Savings pot saved'); },
    onDelete: s ? () => confirmBox({ title: 'Delete savings pot?', message: `"${s.name}" and its contribution history will be removed.` }).then(async ok => { if (ok) await removeItem('savings', s.id); return ok; }) : null,
  });
}

export function openOpeningBalance() {
  const st = S.settings, has = F.opening() > 0;
  formModal({
    title: 'Opening balance',
    submitText: 'Save',
    values: { amount: has ? st.openingBalance : '', date: st.openingDate || D.today() },
    fields: [
      { type: 'row', fields: [{ name: 'amount', label: 'Money you had', type: 'money', required: true, hint: 'Cash + bank on that day' }, { name: 'date', label: 'As of', type: 'date', required: true, hint: 'Usually the day you start' }] },
    ],
    onSubmit: async v => {
      st.openingBalance = v.amount;
      st.openingDate = v.date;
      await saveSettings();
      refresh();
      toast(`Opening balance set to ${money(v.amount)}`);
    },
    onDelete: has ? async () => { st.openingBalance = 0; st.openingDate = ''; await saveSettings(); refresh(); toast('Opening balance removed'); return true; } : null,
  });
  const forms = document.querySelectorAll('.modal form');
  const f = forms[forms.length - 1];
  if (f) f.insertAdjacentHTML('beforeend', '<p class="muted" style="font-size:12.5px;margin:0">Counts towards your balance, never as income in any month. Transactions dated before this day are treated as already included, so they aren\'t counted twice.</p>');
}

export const availableHint = () => F.opening() || S.data.tx.length
  ? `You've set aside ${money(-F.available())} more than your recorded balance. Add the missing income, or withdraw from a pot.`
  : `Your pots hold ${money(F.saved())}, but your balance is ${money(0)} because nothing is recorded yet. Set your opening balance.`;

export function openContribution(s) {
  formModal({
    title: `Update “${s.name}”`,
    values: { kind: 'add', date: D.today() },
    submitText: 'Save',
    fields: [
      { name: 'kind', type: 'seg', options: [{ value: 'add', label: 'Add money' }, { value: 'withdraw', label: 'Withdraw' }] },
      { type: 'row', fields: [{ name: 'amount', label: 'Amount', type: 'money', required: true }, { name: 'date', label: 'Date', type: 'date', required: true }] },
      { name: 'note', label: 'Note' },
    ],
    onSubmit: async vals => {
      const cur = sum(s.contributions || [], c => c.amount);
      if (vals.kind === 'withdraw' && vals.amount > cur) { toast(`You can withdraw at most ${money(cur)}.`, 'bad'); return false; }
      if (vals.kind === 'add' && vals.amount > F.available()) {
        const avail = Math.max(0, F.available()), noData = !F.opening() && !S.data.tx.length;
        const ok = await confirmBox({
          title: 'More than you have available',
          message: noData
            ? `Your recorded balance is ${money(0)}, so there's nothing to set aside yet. Set your opening balance first (Finance → Overview or Settings), then add money to this pot.`
            : `You're setting aside ${money(vals.amount)}, but only ${money(avail)} is available. Your available balance would go below zero.`,
          okText: 'Add anyway',
          danger: false,
        });
        if (!ok) return false;
      }
      s.contributions = s.contributions || [];
      s.contributions.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), amount: vals.kind === 'withdraw' ? -vals.amount : vals.amount, date: vals.date, note: vals.note });
      await save('savings', s);
      toast(vals.kind === 'add' ? `Added ${money(vals.amount)} to ${s.name}` : `Withdrew ${money(vals.amount)}`);
    },
  });
}
