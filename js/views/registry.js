/* View registry, router, render loop, and sidebar badge updates. */
import { S } from '../state.js';
import { $, $$, D } from '../core/utils.js';
import { destroyCharts, empty, clearUI } from '../core/ui.js';
import { F } from '../domain/finance.js';
import { T } from '../domain/tasks.js';
import { H } from '../domain/habits.js';
import { E } from '../domain/calendar.js';

export const VIEWS = {};
export const refreshHooks = [];

export function go(r) {
  if (location.hash.slice(1) !== r) location.hash = r;
  else render();
}

export function currentRoute() {
  const h = location.hash.slice(1);
  return VIEWS[h] ? h : 'home';
}

export function updateBadges() {
  const set = (r, n, alert) => {
    const b = $(`[data-badge="${r}"]`);
    if (!b) return;
    b.hidden = !n;
    b.textContent = n ? String(n) : '';
    b.classList.toggle('alert', !!(n && alert));
  };
  const od = T.overdue().length;
  set('tasks', od || T.today().length, od > 0);
  const hs = H.active();
  set('habits', hs.filter(h => !H.doneOn(h, D.today())).length);
  const overBudget = F.budgetStatus(D.ym(D.today())).filter(b => b.pct >= 100).length;
  set('finance', overBudget, overBudget > 0);
  set('calendar', E.on(D.today()).length);
}

export function render(keepScroll) {
  const r = currentRoute(), changed = r !== S.route;
  S.route = r;
  if (changed) clearUI('finMonth', 'habitDay', 'calDate', 'jDate', 'jMonth', 'taskCalMonth', 'anFrom', 'anTo');
  const y = window.scrollY;
  destroyCharts();
  const el = $('#content');
  if (!el) return;
  if (changed) { el.style.animation = 'none'; el.offsetHeight; el.style.animation = ''; }
  try {
    VIEWS[r].render(el);
  } catch (e) {
    console.error(e);
    el.innerHTML = `<div class="card">${empty('alert', 'Something went wrong on this page', String(e.message || e), '<button class="btn" data-back-home>Back to dashboard</button>')}</div>`;
    const bh = el.querySelector('[data-back-home]');
    if (bh) bh.onclick = () => { location.hash = 'home'; };
  }
  const pt = $('#page-title');
  if (pt) pt.textContent = VIEWS[r].title;
  document.title = VIEWS[r].title === 'Dashboard' ? 'My Life OS' : `${VIEWS[r].title} · My Life OS`;
  $$('[data-route]').forEach(a => {
    const on = a.dataset.route === r;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  updateBadges();
  if (keepScroll && !changed) window.scrollTo(0, y);
  else if (changed) window.scrollTo(0, 0);
  refreshHooks.slice().forEach(h => { try { h(); } catch (e) { console.error(e); } });
}

export const refresh = () => render(true);
