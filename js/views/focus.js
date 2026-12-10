/* Focus & Pomodoro Studio view: SVG countdown ring, cycles, subtasks, ambient sound, stats & logs. */
import { S } from '../state.js';
import { $, esc, D, sum, pct } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { mkChart, cssv, ring, toast, confirmDelete } from '../core/ui.js';
import { save, byId } from '../db.js';
import { T } from '../domain/tasks.js';
import {
  Focus, pomoCfg, updatePomoCfg, phaseMeta, fmtClockSec, focusDisplaySec,
  focusProgress, allFocusSessions, focusMinutesInRange, focusStreak,
  removeFocusSession, openZenOverlay, registerFocusHooks,
} from '../domain/focus.js';
import { VIEWS, refresh } from './registry.js';

let _draftPhase = 'focus';
let _draftTask = '';

function drawPreviewTimer(cfg) {
  const mins = _draftPhase === 'short' ? cfg.shortBreakMin : _draftPhase === 'long' ? cfg.longBreakMin : _draftPhase === 'stopwatch' ? 0 : cfg.focusMin;
  return {
    phase: _draftPhase,
    totalSec: mins * 60,
    pausedRemSec: mins * 60,
    round: 1,
    cyclesDone: 0,
    running: false,
    taskId: _draftTask,
    taskTitle: (_draftTask && byId('tasks', _draftTask)?.title) || phaseMeta(_draftPhase).label,
    preview: true,
  };
}

VIEWS.focus = {
  title: 'Focus',
  icon: 'timer',
  render(el) {
    const cfg = pomoCfg();
    const st = Focus.state() || drawPreviewTimer(cfg);
    if (!st.preview) {
      _draftPhase = st.phase;
      _draftTask = st.taskId || '';
    }
    const pm = phaseMeta(st.phase);
    const r = 98, circ = +(2 * Math.PI * r).toFixed(2);
    const prog = st.preview ? 0 : focusProgress(st);
    const today = D.today();
    const todayMins = focusMinutesInRange(today, today);
    const weekMins = focusMinutesInRange(D.add(today, -6), today);
    const sessions = allFocusSessions();
    const todayCount = sessions.filter(s => s.date === today).length;
    const goalPct = pct(todayMins, Math.max(1, cfg.dailyGoalMin));
    const openTasks = T.open();
    const linkedTask = st.taskId ? byId('tasks', st.taskId) : null;
    const subs = linkedTask ? (linkedTask.subtasks || []) : [];

    el.innerHTML = `<div class="page-head">
        <div><h2>Focus &amp; Pomodoro</h2><p>${todayMins} min today · ${todayCount} session${todayCount === 1 ? '' : 's'} · ${focusStreak()}-day streak</p></div>
        <span class="spacer"></span>
        <button class="btn" id="f-zen">${ic('maximize')} Zen fullscreen</button>
      </div>
      <div class="dash">
        <div class="w-8 stack" style="gap:16px">
          <div class="card focus-studio">
            <div class="card-b stack" style="gap:18px;align-items:center">
              <div class="tabs" id="fs-phases">
                ${[['focus', `Focus (${cfg.focusMin}m)`], ['short', `Short Break (${cfg.shortBreakMin}m)`], ['long', `Long Break (${cfg.longBreakMin}m)`], ['stopwatch', 'Stopwatch']].map(([k, l]) => `<button type="button" class="${st.phase === k ? 'on' : ''}" data-phase="${k}">${l}</button>`).join('')}
              </div>

              <div class="focus-ring-wrap">
                <svg viewBox="0 0 220 220" width="220" height="220" aria-hidden="true">
                  <circle cx="110" cy="110" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="10"/>
                  <circle id="fs-ring" data-circ="${circ}" cx="110" cy="110" r="${r}" fill="none" stroke="${pm.color}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${(circ * (1 - prog)).toFixed(2)}" transform="rotate(-90 110 110)"/>
                </svg>
                <div class="focus-center">
                  <span class="pill ${pm.badge}" style="margin-bottom:6px">${esc(pm.label)} · Round ${st.round}/${cfg.rounds}</span>
                  <div class="focus-time num" id="fs-time">${fmtClockSec(st.preview ? st.totalSec : focusDisplaySec(st))}</div>
                  <div class="zen-pips" style="margin-top:6px" title="Completed cycles in current set">${Array.from({ length: cfg.rounds }, (_, i) => `<i class="${i < (st.cyclesDone % cfg.rounds) ? 'on' : ''}"></i>`).join('')}</div>
                </div>
              </div>

              ${st.phase !== 'stopwatch' ? `<div class="row" style="justify-content:center;gap:6px">
                ${[15, 25, 45, 50, 90].map(m => `<button type="button" class="btn sm ghost ${Math.round(st.totalSec / 60) === m && st.phase === 'focus' ? 'on' : ''}" data-preset="${m}">${m}m</button>`).join('')}
                ${!st.preview ? `<button type="button" class="btn sm ghost" data-ext="-1">-1m</button><button type="button" class="btn sm ghost" data-ext="5">+5m</button>` : ''}
              </div>` : ''}

              <div class="row" style="justify-content:center;gap:10px">
                <button type="button" class="btn primary lg" id="fs-main">${ic(!st.preview && st.running ? 'pause' : 'play')} ${st.preview ? 'Start session' : st.running ? 'Pause' : 'Resume'}</button>
                ${!st.preview ? `<button type="button" class="btn" id="fs-done">${ic('check')} ${st.phase === 'short' || st.phase === 'long' ? 'End break' : 'Finish & Log'}</button>
                  <button type="button" class="btn ghost icon" id="fs-skip" title="Skip to next phase" aria-label="Skip phase">${ic('skip')}</button>
                  <button type="button" class="btn ghost icon danger" id="fs-cancel" title="Discard session" aria-label="Discard session">${ic('x')}</button>` : ''}
              </div>

              <div class="focus-link-box">
                <div class="field" style="flex:1;min-width:min(220px, 100%)">
                  <label for="fs-task">Linked task</label>
                  <select class="input sm" id="fs-task">
                    <option value="">General deep focus (no task linked)</option>
                    ${openTasks.map(t => `<option value="${esc(t.id)}" ${st.taskId === t.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}
                  </select>
                </div>
                ${linkedTask ? `<button type="button" class="btn sm" id="fs-complete-task" style="align-self:flex-end">${ic('check')} Mark task done</button>` : ''}
              </div>

              ${subs.length ? `<div class="focus-subs"><div class="eyebrow" style="margin-bottom:6px">Task checklist (${subs.filter(x => x.done).length}/${subs.length})</div>${subs.map(s => `<label class="row nowrap" style="gap:8px;padding:4px 0;font-size:13.5px"><input type="checkbox" data-fsub="${esc(s.id)}" ${s.done ? 'checked' : ''} style="accent-color:var(--accent);width:15px;height:15px"><span style="${s.done ? 'text-decoration:line-through;color:var(--muted)' : ''}">${esc(s.text)}</span></label>`).join('')}</div>` : ''}

              <div class="focus-amb">
                <span class="muted row nowrap" style="gap:6px;font-size:12.5px">${ic(cfg.ambient === 'off' ? 'volumeOff' : 'volume')} Ambient</span>
                <div class="tabs">${[['off', 'Off'], ['rain', 'Rain'], ['brown', 'Brown'], ['alpha', 'Alpha']].map(([k, l]) => `<button type="button" class="${cfg.ambient === k ? 'on' : ''}" data-amb="${k}">${l}</button>`).join('')}</div>
                <input type="range" id="fs-vol" min="0.05" max="0.8" step="0.05" value="${cfg.volume}" aria-label="Ambient volume" style="width:90px;accent-color:var(--accent)">
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-h">${ic('sliders')}<h3>Pomodoro settings</h3><span class="spacer"></span><span class="muted" style="font-size:12px">Synced in Settings</span></div>
            <div class="card-b stack" style="gap:14px">
              <div class="frow">
                <div class="field"><label for="p-focus">Focus (min)</label><input class="input sm" id="p-focus" type="number" min="1" max="180" value="${cfg.focusMin}"></div>
                <div class="field"><label for="p-short">Short break</label><input class="input sm" id="p-short" type="number" min="1" max="60" value="${cfg.shortBreakMin}"></div>
                <div class="field"><label for="p-long">Long break</label><input class="input sm" id="p-long" type="number" min="1" max="90" value="${cfg.longBreakMin}"></div>
                <div class="field"><label for="p-rounds">Rounds / set</label><input class="input sm" id="p-rounds" type="number" min="2" max="10" value="${cfg.rounds}"></div>
                <div class="field"><label for="p-goal">Daily goal (min)</label><input class="input sm" id="p-goal" type="number" min="10" max="600" value="${cfg.dailyGoalMin}"></div>
              </div>
              <div class="row" style="gap:18px;font-size:13px">
                <label class="row nowrap" style="gap:8px"><button type="button" class="switch ${cfg.autoBreak ? 'on' : ''}" role="switch" aria-checked="${!!cfg.autoBreak}" data-pswitch="autoBreak"></button>Auto-start breaks</label>
                <label class="row nowrap" style="gap:8px"><button type="button" class="switch ${cfg.autoFocus ? 'on' : ''}" role="switch" aria-checked="${!!cfg.autoFocus}" data-pswitch="autoFocus"></button>Auto-start next focus</label>
                <label class="row nowrap" style="gap:8px"><button type="button" class="switch ${cfg.sound ? 'on' : ''}" role="switch" aria-checked="${!!cfg.sound}" data-pswitch="sound"></button>Completion chime</label>
              </div>
            </div>
          </div>
        </div>

        <div class="w-4 stack" style="gap:16px">
          <div class="card">
            <div class="card-h">${ic('target')}<h3>Daily focus goal</h3></div>
            <div class="card-b row nowrap" style="gap:16px;align-items:center">
              ${ring(Math.min(100, goalPct), 'var(--accent)', 74)}
              <div>
                <div class="num" style="font-size:22px;font-weight:700">${todayMins} <span class="muted" style="font-size:13px;font-weight:450">/ ${cfg.dailyGoalMin}m</span></div>
                <div class="muted" style="font-size:12.5px">${goalPct >= 100 ? 'Daily target reached!' : `${Math.max(0, cfg.dailyGoalMin - todayMins)} min remaining today`}</div>
                <div class="muted" style="font-size:12px;margin-top:4px">Last 7 days: <b>${weekMins} min</b></div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-h">${ic('chart')}<h3>7-day focus trend</h3></div>
            <div class="card-b"><div class="chart-box sm"><canvas id="ch-focus"></canvas></div></div>
          </div>

          <div class="card">
            <div class="card-h">${ic('clock')}<h3>Recent sessions</h3><span class="spacer"></span><span class="muted num" style="font-size:12px">${sessions.length} total</span></div>
            <div class="card-b flush" style="max-height:300px;overflow-y:auto">
              ${sessions.length ? sessions.slice(0, 20).map(s => `<div class="list-row">
                <div class="t"><div class="ellipsis">${esc(s.taskTitle || 'Deep focus')}</div><div class="meta">${esc(D.rel(s.date))} · ${new Date(s.at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div></div>
                <span class="pill accent num">${s.minutes}m</span>
                <button type="button" class="btn ghost icon sm" data-rm-sess="${esc(s.id)}" aria-label="Remove log">${ic('trash')}</button>
              </div>`).join('') : '<p class="muted" style="padding:14px 16px;font-size:13px">Complete a session to build your focus history.</p>'}
            </div>
          </div>
        </div>
      </div>`;

    /* Wire interactive controls */
    el.querySelector('#f-zen').onclick = () => openZenOverlay();
    el.querySelectorAll('[data-phase]').forEach(b => b.onclick = () => {
      const p = b.dataset.phase;
      if (Focus.state()) {
        Focus.start({ phase: p, taskId: $('#fs-task', el).value });
      } else {
        _draftPhase = p;
        refresh();
      }
    });
    el.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
      Focus.start({ phase: 'focus', minutes: +b.dataset.preset, taskId: $('#fs-task', el).value });
    });
    el.querySelectorAll('[data-ext]').forEach(b => b.onclick = () => Focus.extend(+b.dataset.ext));
    el.querySelector('#fs-main').onclick = () => {
      if (Focus.state()) Focus.toggle();
      else Focus.start({ phase: _draftPhase, taskId: _draftTask });
    };
    const doneBtn = el.querySelector('#fs-done');
    if (doneBtn) doneBtn.onclick = () => (st.phase === 'short' || st.phase === 'long') ? Focus.skip() : Focus.finish();
    const skipBtn = el.querySelector('#fs-skip');
    if (skipBtn) skipBtn.onclick = () => Focus.skip();
    const cancelBtn = el.querySelector('#fs-cancel');
    if (cancelBtn) cancelBtn.onclick = () => Focus.cancel();

    $('#fs-task', el).onchange = e => {
      _draftTask = e.target.value;
      if (Focus.state()) Focus.setTask(e.target.value);
      else refresh();
    };
    const markDoneBtn = el.querySelector('#fs-complete-task');
    if (markDoneBtn && linkedTask) markDoneBtn.onclick = async () => {
      await T.toggle(linkedTask);
      Focus.setTask('');
      toast(`Completed "${linkedTask.title}"`, 'good');
    };
    el.querySelectorAll('[data-fsub]').forEach(cb => cb.onchange = async () => {
      const sub = linkedTask.subtasks.find(x => x.id === cb.dataset.fsub);
      if (sub) { sub.done = cb.checked; await save('tasks', linkedTask, { silent: true }); refresh(); }
    });

    el.querySelectorAll('[data-amb]').forEach(b => b.onclick = () => updatePomoCfg({ ambient: b.dataset.amb }).then(() => refresh()));
    $('#fs-vol', el).oninput = e => updatePomoCfg({ volume: +e.target.value });

    [['#p-focus', 'focusMin', 1, 180], ['#p-short', 'shortBreakMin', 1, 60], ['#p-long', 'longBreakMin', 1, 90], ['#p-rounds', 'rounds', 2, 10], ['#p-goal', 'dailyGoalMin', 10, 600]].forEach(([sel, key, min, max]) => {
      const inp = $(sel, el);
      if (inp) inp.onchange = async () => {
        const val = Math.max(min, Math.min(max, Math.round(Number(inp.value) || cfg[key])));
        inp.value = String(val);
        await updatePomoCfg({ [key]: val });
        toast('Pomodoro settings saved');
        refresh();
      };
    });
    el.querySelectorAll('[data-pswitch]').forEach(b => b.onclick = async () => {
      const k = b.dataset.pswitch;
      await updatePomoCfg({ [k]: !cfg[k] });
      refresh();
    });
    el.querySelectorAll('[data-rm-sess]').forEach(b => b.onclick = () => confirmDelete('focus log', () => removeFocusSession(b.dataset.rmSess)));

    /* 7-day trend chart */
    const days = D.range(D.add(today, -6), today);
    const data = days.map(k => focusMinutesInRange(k, k));
    mkChart($('#ch-focus', el), {
      type: 'bar',
      data: {
        labels: days.map(k => k === today ? 'Today' : D.short(k)),
        datasets: [{ label: 'Minutes', data, backgroundColor: days.map((k, i) => data[i] >= cfg.dailyGoalMin ? cssv('--good') : cssv('--accent')), borderRadius: 6, maxBarThickness: 28 }],
      },
      options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } },
    });
  },
};

// Re-render Focus Studio automatically when Focus timer transitions state (e.g. phase switch or finish)
registerFocusHooks({
  onState: () => { if (S.route === 'focus') refresh(); },
});
