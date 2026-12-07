/* Tasks domain helpers. */
import { S } from '../state.js';
import { D, clone } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast } from '../core/ui.js';
import { save } from '../db.js';

export const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
export const PRIO_RANK = { Urgent: 0, High: 1, Medium: 2, Low: 3 };
export const STATUSES = ['Not Started', 'In Progress', 'On Hold', 'Completed'];

const hooks = { refresh: null };
export function registerTaskHooks(h) { Object.assign(hooks, h); }

export const T = {
  done: t => t.status === 'Completed',
  open: () => S.data.tasks.filter(t => !T.done(t)),
  today: () => T.open().filter(t => t.due === D.today()),
  overdue: () => T.open().filter(t => t.due && t.due < D.today()),
  upcoming: () => T.open().filter(t => t.due && t.due > D.today()),
  important: () => T.open().filter(t => t.important || t.priority === 'Urgent' || t.priority === 'High'),
  completed: () => S.data.tasks.filter(T.done),
  sort(list, by = 'due') {
    const f = {
      due: (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (a.time || '99').localeCompare(b.time || '99') || (PRIO_RANK[a.priority] ?? 9) - (PRIO_RANK[b.priority] ?? 9),
      priority: (a, b) => (PRIO_RANK[a.priority] ?? 9) - (PRIO_RANK[b.priority] ?? 9) || (a.due || '9999').localeCompare(b.due || '9999'),
      created: (a, b) => b.createdAt - a.createdAt,
      title: (a, b) => a.title.localeCompare(b.title),
    }[by];
    return [...list].sort(f);
  },
  async toggle(t) {
    if (T.done(t)) {
      t.status = 'Not Started';
      t.completedAt = null;
      await save('tasks', t);
      return;
    }
    t.status = 'Completed';
    t.completedAt = Date.now();
    t.completedOn = D.today();
    if (t.recur && t.recur !== 'none' && t.due) {
      const next = clone(t);
      delete next.id;
      delete next.createdAt;
      delete next.updatedAt;
      next.status = 'Not Started';
      next.completedAt = null;
      next.completedOn = null;
      next.due = t.recur === 'daily' ? D.add(t.due, 1) : t.recur === 'weekly' ? D.add(t.due, 7) : t.recur === 'monthly' ? D.addMonths(t.due, 1) : D.addMonths(t.due, 12);
      next.subtasks = (next.subtasks || []).map(s => ({ ...s, done: false }));
      await save('tasks', t, { silent: true });
      await save('tasks', next, { silent: true });
      hooks.refresh && hooks.refresh();
      toast(`Done. Next one scheduled for ${D.fmt(next.due)}`);
      return;
    }
    await save('tasks', t);
    toast('Task completed', 'good', {
      label: 'Undo',
      fn: () => { t.status = 'Not Started'; t.completedAt = null; save('tasks', t); },
    });
  },
  dueLabel(t) {
    if (!t.due) return '';
    const od = !T.done(t) && t.due < D.today();
    return `<span class="${od ? 'bad' : t.due === D.today() ? 'warn' : ''}">${ic('clock', '')} ${D.rel(t.due)}${t.time ? ' · ' + D.time12(t.time) : ''}</span>`;
  },
  completedOn: t => t.completedOn || (t.completedAt ? D.key(new Date(t.completedAt)) : null),
};
