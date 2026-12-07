/* Goals domain helpers. */
import { S } from '../state.js';
import { clamp, pct } from '../core/utils.js';
import { T } from './tasks.js';

export const GOAL_CATS = ['Personal', 'Financial', 'Career', 'Fitness', 'Learning', 'Lifestyle'];
export const CAT_COLOR = { Personal: 'accent', Financial: 'good', Career: 'info', Fitness: 'bad', Learning: 'warn', Lifestyle: '' };

export const G = {
  tasks: g => S.data.tasks.filter(t => t.goalId === g.id),
  progress(g) {
    if (g.status === 'Completed') return 100;
    if (g.mode === 'manual') return clamp(Number(g.manual) || 0, 0, 100);
    const ms = g.milestones || [], ts = G.tasks(g);
    const total = ms.length + ts.length;
    if (!total) return clamp(Number(g.manual) || 0, 0, 100);
    return pct(ms.filter(m => m.done).length + ts.filter(T.done).length, total);
  },
  done: g => g.status === 'Completed',
};
