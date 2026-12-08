/* Goals view and detail modal. */
import { S } from '../state.js';
import { $, esc, uid, D, sum } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal, confirmBox, empty, progressBar, ring, ui, setUI } from '../core/ui.js';
import { save, removeItem, byId } from '../db.js';
import { GOAL_CATS, CAT_COLOR, G } from '../domain/goals.js';
import { T } from '../domain/tasks.js';
import { openGoal, openTask, taskLine } from '../modals.js';
import { VIEWS, refresh, refreshHooks } from './registry.js';

function goalCard(g) {
  const p = G.progress(g), ms = g.milestones || [], ts = G.tasks(g), left = g.target ? D.diff(D.today(), g.target) : null;
  return `<div class="card goal-card" data-goal="${esc(g.id)}"><div class="row nowrap"><span class="pill ${CAT_COLOR[g.category] || ''}">${esc(g.category)}</span><span class="pill">${g.term === 'long' ? 'Long-term' : 'Short-term'}</span><span class="spacer"></span>${G.done(g) ? `<span class="pill good">${ic('check')} Done</span>` : left != null ? `<span class="pill ${left < 0 ? 'bad' : left <= 14 ? 'warn' : ''}">${left < 0 ? `${-left}d overdue` : left === 0 ? 'Due today' : `${left}d left`}</span>` : ''}</div>
    <h3>${esc(g.title)}</h3>${g.desc ? `<p class="muted" style="font-size:13px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(g.desc)}</p>` : ''}
    <div><div class="row nowrap" style="justify-content:space-between;align-items:baseline;margin-bottom:6px"><span class="goal-pct">${p}%</span><span class="muted" style="font-size:12px">${ms.length ? `${ms.filter(m => m.done).length}/${ms.length} milestones` : ''}${ms.length && ts.length ? ' · ' : ''}${ts.length ? `${ts.filter(T.done).length}/${ts.length} tasks` : ''}</span></div>${progressBar(p, p >= 100 ? 'good' : '')}</div>
    ${g.target ? `<div class="muted" style="font-size:12px">${ic('flag')} Target ${D.fmt(g.target)}</div>` : ''}</div>`;
}

export function goalDetail(g) {
  if (!g) return;
  const draw = (el, m) => {
    g = byId('goals', g.id);
    if (!g) { m.close(); return; }
    const p = G.progress(g), ms = g.milestones || [], ts = T.sort(G.tasks(g)), left = g.target ? D.diff(D.today(), g.target) : null;
    el.querySelector('.modal-h h3').textContent = g.title;
    el.querySelector('.modal-b').innerHTML = `<div class="row"><span class="pill ${CAT_COLOR[g.category] || ''}">${esc(g.category)}</span><span class="pill">${g.term === 'long' ? 'Long-term' : 'Short-term'}</span>${G.done(g) ? '<span class="pill good">Completed</span>' : ''}${g.target ? `<span class="muted" style="font-size:12.5px">Target ${D.fmt(g.target)}${left != null && !G.done(g) ? ` · ${left < 0 ? -left + ' days overdue' : left + ' days left'}` : ''}</span>` : ''}</div>
      <div class="row nowrap" style="gap:14px">${ring(p, p >= 100 ? 'var(--good)' : 'var(--accent)', 84)}<div style="min-width:0;flex:1">${g.desc ? `<p>${esc(g.desc)}</p>` : '<p class="muted">No description.</p>'}<p class="muted" style="font-size:12px;margin-top:6px">${g.mode === 'manual' ? 'Progress set manually' : 'Progress = completed milestones + linked tasks'}</p></div></div>
      <div><div class="row" style="margin-bottom:6px"><b>Milestones</b><span class="spacer"></span></div><div class="stack" style="gap:2px">${ms.map(x => `<div class="list-row ${x.done ? 'done' : ''}" style="padding:6px 8px"><button class="check ${x.done ? 'on' : ''}" data-ms="${esc(x.id)}">${ic('check')}</button><div class="t"><div>${esc(x.text)}</div></div><button class="btn ghost icon sm" data-msdel="${esc(x.id)}" aria-label="Remove">${ic('x')}</button></div>`).join('')}</div><form class="row nowrap" data-msadd style="margin-top:6px"><input class="input sm" placeholder="Add a milestone and press Enter" id="ms-new"><button class="btn sm">Add</button></form></div>
      <div><div class="row" style="margin-bottom:6px"><b>Linked tasks</b><span class="spacer"></span><button class="btn sm ghost" data-addtask>${ic('plus')} Add task</button></div>${ts.length ? ts.map(t => taskLine(t, { cat: false })).join('') : '<p class="muted" style="font-size:13px">Break this goal into tasks. They count toward progress.</p>'}</div>
      <div><b>Updates &amp; notes</b><form data-upd class="stack" style="gap:6px;margin:8px 0"><textarea class="input" rows="2" id="upd-new" placeholder="What progress did you make? Any blockers?"></textarea><button class="btn sm" style="align-self:flex-end">Post update</button></form>${(g.updates || []).slice().reverse().map(u => `<div style="border-left:2px solid var(--border-strong);padding:2px 0 8px 12px"><div class="muted" style="font-size:11.5px">${D.fmt(u.date)}</div><div style="white-space:pre-wrap">${esc(u.text)}</div></div>`).join('')}</div>`;
    el.querySelectorAll('[data-ms]').forEach(b => b.onclick = async () => { const x = g.milestones.find(y => y.id === b.dataset.ms); x.done = !x.done; await save('goals', g); draw(el, m); });
    el.querySelectorAll('[data-msdel]').forEach(b => b.onclick = async () => { g.milestones = g.milestones.filter(y => y.id !== b.dataset.msdel); await save('goals', g); draw(el, m); });
    el.querySelector('[data-msadd]').onsubmit = async e => { e.preventDefault(); const v = $('#ms-new', el).value.trim(); if (!v) return; g.milestones = g.milestones || []; g.milestones.push({ id: uid(), text: v, done: false }); await save('goals', g); draw(el, m); setTimeout(() => $('#ms-new', el).focus(), 20); };
    el.querySelector('[data-upd]').onsubmit = async e => { e.preventDefault(); const v = $('#upd-new', el).value.trim(); if (!v) return; g.updates = g.updates || []; g.updates.push({ date: D.today(), text: v }); await save('goals', g); draw(el, m); toast('Update posted'); };
    el.querySelector('[data-addtask]').onclick = () => openTask(null, { goalId: g.id, category: S.settings.taskCats.includes(g.category) ? g.category : S.settings.taskCats[0] });
    el.querySelectorAll('[data-tcheck]').forEach(b => b.onclick = async () => { await T.toggle(byId('tasks', b.dataset.tcheck)); draw(el, m); });
    el.querySelectorAll('[data-topen]').forEach(b => b.onclick = () => openTask(byId('tasks', b.dataset.topen)));
    const cb = el.querySelector('[data-complete]');
    cb.textContent = G.done(g) ? 'Reopen goal' : 'Mark complete';
  };
  openModal({
    title: g.title,
    size: 'lg',
    footer: `<button class="btn danger" data-gdel style="margin-right:auto">${ic('trash')}</button><button class="btn" data-gedit>${ic('edit')} Edit</button><button class="btn primary" data-complete>Mark complete</button>`,
    onMount: (el, m) => {
      draw(el, m);
      const unsub = () => { const i = refreshHooks.indexOf(hook); if (i >= 0) refreshHooks.splice(i, 1); };
      const hook = () => { if (document.body.contains(el)) draw(el, m); else unsub(); };
      refreshHooks.push(hook);
      el.querySelector('[data-gedit]').onclick = () => openGoal(g);
      el.querySelector('[data-gdel]').onclick = async () => {
        if (await confirmBox({ title: 'Delete goal?', message: `"${g.title}" will be removed. Linked tasks are kept.` })) {
          S.data.tasks.filter(t => t.goalId === g.id).forEach(t => { t.goalId = ''; save('tasks', t, { silent: true }); });
          await removeItem('goals', g.id);
          m.close();
          toast('Goal deleted');
        }
      };
      el.querySelector('[data-complete]').onclick = async () => {
        const was = G.done(g);
        g.status = was ? 'Active' : 'Completed';
        g.completedAt = was ? null : Date.now();
        await save('goals', g);
        toast(was ? 'Goal reopened' : `Goal achieved: ${g.title}`);
        draw(el, m);
      };
    },
  });
}

VIEWS.goals = {
  title: 'Goals',
  icon: 'target',
  render(el) {
    const f = ui('goalFilter', { status: 'ongoing', cat: '', term: '' });
    let l = S.data.goals.filter(g => (f.status === 'all' || (f.status === 'done' ? G.done(g) : !G.done(g))) && (!f.cat || g.category === f.cat) && (!f.term || g.term === f.term));
    l = [...l].sort((a, b) => (a.target || '9999').localeCompare(b.target || '9999'));
    const ongoing = S.data.goals.filter(g => !G.done(g));
    const avg = ongoing.length ? Math.round(sum(ongoing, G.progress) / ongoing.length) : 0;
    el.innerHTML = `<div class="page-head"><div><h2>Goals</h2><p>${ongoing.length} ongoing · ${S.data.goals.length - ongoing.length} completed${ongoing.length ? ` · average progress ${avg}%` : ''}</p></div><span class="spacer"></span><button class="btn primary" data-new>${ic('plus')} New goal</button></div>
      <div class="toolbar"><div class="tabs">${[['ongoing', 'Ongoing'], ['done', 'Completed'], ['all', 'All']].map(([k, n]) => `<button class="${f.status === k ? 'on' : ''}" data-st="${k}">${n}</button>`).join('')}</div>
      <select class="input sm" id="g-cat"><option value="">All categories</option>${GOAL_CATS.map(c => `<option ${f.cat === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
      <select class="input sm" id="g-term"><option value="">Short &amp; long-term</option><option value="short" ${f.term === 'short' ? 'selected' : ''}>Short-term</option><option value="long" ${f.term === 'long' ? 'selected' : ''}>Long-term</option></select></div>
      ${l.length ? `<div class="grid g-auto">${l.map(goalCard).join('')}</div>` : `<div class="card">${empty('target', S.data.goals.length ? 'No goals match' : 'Set your first goal', S.data.goals.length ? 'Try another filter.' : 'Break big ambitions into milestones and tasks, then watch progress add up.', S.data.goals.length ? '' : '<button class="btn primary" data-new>Create a goal</button>')}</div>`}`;
    el.querySelectorAll('[data-new]').forEach(b => b.onclick = () => openGoal());
    el.querySelectorAll('[data-st]').forEach(b => b.onclick = () => { f.status = b.dataset.st; setUI('goalFilter', f); refresh(); });
    $('#g-cat', el).onchange = e => { f.cat = e.target.value; setUI('goalFilter', f); refresh(); };
    $('#g-term', el).onchange = e => { f.term = e.target.value; setUI('goalFilter', f); refresh(); };
    el.querySelectorAll('[data-goal]').forEach(c => c.onclick = () => goalDetail(byId('goals', c.dataset.goal)));
  },
};
