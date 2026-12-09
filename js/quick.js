/* Shared Quick Add actions for the Dashboard widget and FAB menu. */
import { D } from './core/utils.js';
import { openTx, openTask, openHabit, openQuickNote, openEvent, openGoal } from './modals.js';
import { openFocusModal } from './domain/focus.js';

export const QUICK = [
  { id: 'expense', label: 'Expense', icon: 'expense', color: 'var(--bad)', key: 'E', fn: () => openTx(null, { type: 'expense' }) },
  { id: 'income', label: 'Income', icon: 'income', color: 'var(--good)', key: 'I', fn: () => openTx(null, { type: 'income' }) },
  { id: 'task', label: 'Task', icon: 'tasks', color: 'var(--info)', key: 'T', fn: () => openTask(null, { due: D.today() }) },
  { id: 'focus', label: 'Focus timer', icon: 'timer', color: 'var(--accent-2)', key: 'P', fn: () => openFocusModal() },
  { id: 'habit', label: 'Habit', icon: 'flame', color: 'var(--warn)', key: 'H', fn: () => openHabit() },
  { id: 'note', label: 'Note', icon: 'note', color: 'var(--accent)', key: 'O', fn: () => openQuickNote() },
  { id: 'event', label: 'Event', icon: 'calendar', color: 'var(--accent-2)', key: 'V', fn: () => openEvent() },
  { id: 'goal', label: 'Goal', icon: 'target', color: '#e05fb0', key: 'G', fn: () => openGoal() },
];
