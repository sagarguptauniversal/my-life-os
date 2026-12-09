/* Focus Mode & Pomodoro / Deep-Work Timer linked to Tasks (plus standalone focus log). */
import { S } from '../state.js';
import { $, esc, pad, uid, sum, D, lsGet, lsSet, lsDel, nowMs } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal } from '../core/ui.js';
import { save, saveSettings, byId } from '../db.js';
import { T } from './tasks.js';

const FOCUS_KEY = 'focus:active';

let _state = lsGet(FOCUS_KEY, null);
let _iv = null;
const hooks = { refresh: null };

export function registerFocusHooks(h) { Object.assign(hooks, h); }

function saveActive() {
  if (_state) lsSet(FOCUS_KEY, _state);
  else lsDel(FOCUS_KEY);
}

function playChime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    [523.25, 659.25].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.14;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.36);
    });
    setTimeout(() => ctx.close().catch(() => { }), 900);
  } catch { }
}

export function fmtClockSec(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

export function focusElapsedSec(st = _state) {
  if (!st) return 0;
  if (st.mode === 'stopwatch') {
    return (st.elapsedAcc || 0) + (st.running ? Math.max(0, (nowMs() - st.startedAt) / 1000) : 0);
  }
  const rem = st.running ? Math.max(0, st.pausedRemSec - (nowMs() - st.startedAt) / 1000) : st.pausedRemSec;
  return Math.max(0, st.totalSec - rem);
}

export function focusDisplaySec(st = _state) {
  if (!st) return 0;
  if (st.mode === 'stopwatch') return focusElapsedSec(st);
  return st.running ? Math.max(0, st.pausedRemSec - (nowMs() - st.startedAt) / 1000) : st.pausedRemSec;
}

export function taskFocusMinutes(t) {
  return sum(t && t.focusLog ? t.focusLog : [], x => x.minutes);
}

export function focusMinutesInRange(fromDate, toDate) {
  let total = 0;
  for (const t of S.data.tasks) {
    for (const f of (t.focusLog || [])) {
      if ((!fromDate || f.date >= fromDate) && (!toDate || f.date <= toDate)) total += Number(f.minutes) || 0;
    }
  }
  for (const f of (S.settings.focusLog || [])) {
    if ((!fromDate || f.date >= fromDate) && (!toDate || f.date <= toDate)) total += Number(f.minutes) || 0;
  }
  return Math.round(total);
}

async function commitFocusMinutes(mins) {
  const m = Math.max(1, Math.round(mins));
  const entry = { id: uid(), date: D.today(), minutes: m, at: nowMs() };
  const t = _state && _state.taskId ? byId('tasks', _state.taskId) : null;
  if (t) {
    t.focusLog = t.focusLog || [];
    t.focusLog.push(entry);
    await save('tasks', t, { silent: true });
    toast(`Logged ${m} min focus on "${t.title}"`, 'good');
  } else {
    S.settings.focusLog = (S.settings.focusLog || []).slice(-179);
    S.settings.focusLog.push(entry);
    await saveSettings();
    toast(`Logged ${m} min focus session`, 'good');
  }
  hooks.refresh && hooks.refresh();
}

export function renderFocusBar() {
  let bar = $('#focus-bar');
  if (!_state) {
    if (bar) bar.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'focus-bar';
    bar.className = 'focus-bar';
    document.body.appendChild(bar);
  }
  const sec = focusDisplaySec();
  const title = _state.taskTitle || 'Deep focus';
  bar.innerHTML = `<span class="fb-ic">${ic('timer')}</span>
    <div class="fb-info"><div class="fb-time num" id="fb-time">${fmtClockSec(sec)}</div><div class="fb-title">${esc(title)}</div></div>
    <button class="btn ghost icon sm" id="fb-toggle" aria-label="${_state.running ? 'Pause focus' : 'Resume focus'}" title="${_state.running ? 'Pause' : 'Resume'}">${ic(_state.running ? 'pause' : 'play')}</button>
    <button class="btn primary sm" id="fb-done" title="Finish and log focus time">${ic('check')} Done</button>
    <button class="btn ghost icon sm" id="fb-stop" aria-label="Cancel focus session" title="Discard">${ic('x')}</button>`;
  bar.querySelector('#fb-toggle').onclick = () => Focus.toggle();
  bar.querySelector('#fb-done').onclick = () => Focus.finish();
  bar.querySelector('#fb-stop').onclick = () => Focus.cancel();
}

function updateTick() {
  if (!_state) return;
  const sec = focusDisplaySec();
  const tEl = $('#fb-time');
  if (tEl) tEl.textContent = fmtClockSec(sec);
  if (_state.mode !== 'stopwatch' && _state.running && sec <= 0) {
    Focus.completeCountdown();
  }
}

function startInterval() {
  if (_iv) clearInterval(_iv);
  _iv = setInterval(updateTick, 500);
}

function stopInterval() {
  if (_iv) { clearInterval(_iv); _iv = null; }
}

export const Focus = {
  state() { return _state; },
  init() {
    if (_state) {
      if (_state.mode !== 'stopwatch' && _state.running && focusDisplaySec(_state) <= 0) {
        // Timer elapsed while tab was closed: finish gracefully
        const mins = Math.max(1, Math.round(_state.totalSec / 60));
        const st = _state;
        _state = null;
        saveActive();
        setTimeout(() => {
          _state = st;
          commitFocusMinutes(mins).finally(() => { _state = null; saveActive(); renderFocusBar(); });
        }, 600);
        return;
      }
      renderFocusBar();
      if (_state.running) startInterval();
    }
  },
  start({ taskId = '', taskTitle = '', minutes = 25, mode = 'focus' } = {}) {
    const totalSec = mode === 'stopwatch' ? 0 : Math.max(1, Math.round(minutes)) * 60;
    const t = taskId ? byId('tasks', taskId) : null;
    _state = {
      taskId: t ? t.id : '',
      taskTitle: t ? t.title : (taskTitle || 'Deep focus'),
      mode,
      totalSec,
      pausedRemSec: totalSec,
      elapsedAcc: 0,
      startedAt: nowMs(),
      running: true,
    };
    saveActive();
    renderFocusBar();
    startInterval();
    toast(`${mode === 'stopwatch' ? 'Focus stopwatch started' : `${minutes}-min focus started`}`, 'info');
  },
  toggle() {
    if (!_state) return;
    if (_state.running) {
      if (_state.mode === 'stopwatch') {
        _state.elapsedAcc = (_state.elapsedAcc || 0) + Math.max(0, (nowMs() - _state.startedAt) / 1000);
      } else {
        _state.pausedRemSec = Math.max(0, _state.pausedRemSec - (nowMs() - _state.startedAt) / 1000);
      }
      _state.running = false;
      stopInterval();
    } else {
      _state.startedAt = nowMs();
      _state.running = true;
      startInterval();
    }
    saveActive();
    renderFocusBar();
  },
  async completeCountdown() {
    if (!_state) return;
    const mins = Math.max(1, Math.round(_state.totalSec / 60));
    stopInterval();
    playChime();
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('Focus session complete', { body: `${mins} min on ${_state.taskTitle}` });
      }
    } catch { }
    await commitFocusMinutes(mins);
    _state = null;
    saveActive();
    renderFocusBar();
  },
  async finish() {
    if (!_state) return;
    const elapsedSec = focusElapsedSec(_state);
    stopInterval();
    const mins = Math.max(1, Math.round(elapsedSec / 60));
    playChime();
    await commitFocusMinutes(mins);
    _state = null;
    saveActive();
    renderFocusBar();
  },
  cancel() {
    stopInterval();
    _state = null;
    saveActive();
    renderFocusBar();
  },
};

export function openFocusModal(task = null) {
  const tasks = T.open();
  let mode = 'focus';
  let mins = 25;
  openModal({
    title: 'Start focus session',
    size: 'sm',
    body: `<form id="fc-form" class="stack" style="gap:14px" novalidate>
      <div class="field">
        <label for="fc-task">Link to task (optional)</label>
        <select class="input" id="fc-task">
          <option value="">General deep focus (unlinked)</option>
          ${tasks.map(t => `<option value="${esc(t.id)}" ${task && t.id === task.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>Session type</label>
        <div class="seg" id="fc-presets">
          <button type="button" class="on" data-m="25">25m Pomodoro</button>
          <button type="button" data-m="50">50m Deep</button>
          <button type="button" data-m="15">15m Sprint</button>
          <button type="button" data-m="0">Stopwatch</button>
        </div>
      </div>
      <div class="field" id="fc-custom-wrap">
        <label for="fc-mins">Duration (minutes)</label>
        <input class="input" id="fc-mins" type="number" min="1" max="240" value="25">
      </div>
      <button type="submit" hidden></button>
    </form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-fc-go>${ic('play')} Start focus</button>`,
    onMount: (el, m) => {
      const wrap = $('#fc-custom-wrap', el), inp = $('#fc-mins', el);
      el.querySelectorAll('#fc-presets button').forEach(b => b.onclick = () => {
        el.querySelectorAll('#fc-presets button').forEach(x => x.classList.toggle('on', x === b));
        const v = +b.dataset.m;
        if (v === 0) { mode = 'stopwatch'; wrap.hidden = true; }
        else { mode = 'focus'; mins = v; inp.value = String(v); wrap.hidden = false; }
      });
      const go = () => {
        const tid = $('#fc-task', el).value;
        const customM = Math.max(1, Math.min(240, Number(inp.value) || mins));
        m.close();
        Focus.start({ taskId: tid, minutes: customM, mode });
      };
      el.querySelector('[data-fc-go]').onclick = go;
      el.querySelector('#fc-form').onsubmit = e => { e.preventDefault(); go(); };
    },
  });
}
