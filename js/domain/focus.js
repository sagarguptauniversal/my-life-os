/* Focus Mode & Full Pomodoro Engine: cycles (Focus / Short Break / Long Break / Stopwatch),
   ambient Web Audio soundscapes, persistent floating timer bar, Zen fullscreen theater, and session logs. */
import { S, DEFAULT_SETTINGS } from '../state.js';
import { $, esc, pad, uid, sum, D, lsGet, lsSet, lsDel, nowMs } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal } from '../core/ui.js';
import { save, saveSettings, byId } from '../db.js';
import { T } from './tasks.js';

const FOCUS_KEY = 'focus:active';

let _state = lsGet(FOCUS_KEY, null);
let _iv = null;
const hooks = { refresh: null, go: null, onTick: null, onState: null, onZenState: null };

export function registerFocusHooks(h) { Object.assign(hooks, h); }

export function pomoCfg() {
  return Object.assign({}, DEFAULT_SETTINGS.pomodoro, S.settings.pomodoro || {});
}

export async function updatePomoCfg(patch) {
  S.settings.pomodoro = Object.assign(pomoCfg(), patch);
  await saveSettings();
  if (patch.ambient !== undefined || patch.volume !== undefined) {
    const cfg = pomoCfg();
    if (_state && _state.running && _state.phase !== 'short' && _state.phase !== 'long') {
      Ambient.set(cfg.ambient, cfg.volume);
    } else if (patch.ambient === 'off') {
      Ambient.stop();
    }
  }
  hooks.onState && hooks.onState();
}

function saveActive() {
  if (_state) lsSet(FOCUS_KEY, _state);
  else lsDel(FOCUS_KEY);
}

/* ---------- Web Audio Chime & Offline Ambient Soundscapes ---------- */
function playChime(kind = 'focus') {
  if (!pomoCfg().sound) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const notes = kind === 'break' ? [659.25, 523.25] : [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.13;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.14, t0 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.42);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.44);
    });
    setTimeout(() => ctx.close().catch(() => { }), 1100);
  } catch { }
}

export const Ambient = {
  ctx: null,
  gain: null,
  nodes: [],
  kind: 'off',
  stop() {
    this.nodes.forEach(n => { try { n.stop && n.stop(); n.disconnect && n.disconnect(); } catch { } });
    this.nodes = [];
    if (this.ctx) { this.ctx.close().catch(() => { }); this.ctx = null; this.gain = null; }
    this.kind = 'off';
  },
  set(kind, volume = 0.25) {
    const vol = Math.max(0.02, Math.min(0.8, Number(volume) || 0.25));
    if (!kind || kind === 'off') { this.stop(); return; }
    if (this.kind === kind && this.gain && this.ctx) {
      try { this.gain.gain.setTargetAtTime(vol * 0.35, this.ctx.currentTime, 0.08); } catch { }
      return;
    }
    this.stop();
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const master = ctx.createGain();
      master.gain.value = vol * 0.35;
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.gain = master;
      this.kind = kind;

      if (kind === 'rain' || kind === 'brown') {
        const len = ctx.sampleRate * 3;
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        let last = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          if (kind === 'brown') {
            last = (last + 0.02 * w) / 1.02;
            data[i] = last * 3.2;
          } else {
            last = 0.85 * last + 0.15 * w;
            data[i] = last * 1.4;
          }
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = kind === 'rain' ? 'bandpass' : 'lowpass';
        filter.frequency.value = kind === 'rain' ? 900 : 280;
        if (kind === 'rain') filter.Q.value = 0.6;
        src.connect(filter);
        filter.connect(master);
        src.start();
        this.nodes.push(src, filter);
      } else if (kind === 'alpha') {
        [196, 206].forEach(freq => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          g.gain.value = 0.22;
          osc.connect(g);
          g.connect(master);
          osc.start();
          this.nodes.push(osc, g);
        });
      }
    } catch { this.stop(); }
  },
};

/* ---------- Time & Log Helpers ---------- */
export function fmtClockSec(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

export function focusElapsedSec(st = _state) {
  if (!st) return 0;
  if (st.phase === 'stopwatch' || st.mode === 'stopwatch') {
    return (st.elapsedAcc || 0) + (st.running ? Math.max(0, (nowMs() - st.startedAt) / 1000) : 0);
  }
  const rem = st.running ? Math.max(0, st.pausedRemSec - (nowMs() - st.startedAt) / 1000) : st.pausedRemSec;
  return Math.max(0, st.totalSec - rem);
}

export function focusDisplaySec(st = _state) {
  if (!st) return 0;
  if (st.phase === 'stopwatch' || st.mode === 'stopwatch') return focusElapsedSec(st);
  return st.running ? Math.max(0, st.pausedRemSec - (nowMs() - st.startedAt) / 1000) : st.pausedRemSec;
}

export function focusProgress(st = _state) {
  if (!st || !st.totalSec || st.phase === 'stopwatch' || st.mode === 'stopwatch') return 0;
  return Math.max(0, Math.min(1, 1 - focusDisplaySec(st) / st.totalSec));
}

export function taskFocusMinutes(t) {
  return sum(t && t.focusLog ? t.focusLog : [], x => x.minutes);
}

export function allFocusSessions() {
  const out = [];
  for (const t of (S.data.tasks || [])) {
    for (const f of (t.focusLog || [])) {
      out.push({ ...f, taskId: t.id, taskTitle: t.title });
    }
  }
  for (const f of (S.settings.focusLog || [])) {
    out.push({ ...f, taskId: '', taskTitle: f.taskTitle || 'Deep focus' });
  }
  return out.sort((a, b) => (b.at || 0) - (a.at || 0));
}

export function focusMinutesInRange(fromDate, toDate) {
  let total = 0;
  for (const f of allFocusSessions()) {
    if ((!fromDate || f.date >= fromDate) && (!toDate || f.date <= toDate)) {
      total += Number(f.minutes) || 0;
    }
  }
  return Math.round(total);
}

export function focusStreak() {
  const days = new Set(allFocusSessions().filter(f => (f.minutes || 0) > 0).map(f => f.date));
  let s = 0, k = days.has(D.today()) ? D.today() : D.add(D.today(), -1), guard = 0;
  while (days.has(k) && guard++ < 4000) { s++; k = D.add(k, -1); }
  return s;
}

export async function removeFocusSession(id) {
  for (const t of S.data.tasks) {
    if ((t.focusLog || []).some(f => f.id === id)) {
      t.focusLog = t.focusLog.filter(f => f.id !== id);
      await save('tasks', t, { silent: true });
      hooks.refresh && hooks.refresh();
      hooks.onState && hooks.onState();
      return;
    }
  }
  const before = (S.settings.focusLog || []).length;
  S.settings.focusLog = (S.settings.focusLog || []).filter(f => f.id !== id);
  if (S.settings.focusLog.length !== before) {
    await saveSettings();
    hooks.refresh && hooks.refresh();
    hooks.onState && hooks.onState();
  }
}

async function commitFocusMinutes(mins, { taskId = '', taskTitle = '' } = {}) {
  const m = Math.max(1, Math.round(mins));
  const entry = { id: uid(), date: D.today(), minutes: m, at: nowMs() };
  const t = taskId ? byId('tasks', taskId) : null;
  if (t) {
    t.focusLog = t.focusLog || [];
    t.focusLog.push(entry);
    await save('tasks', t, { silent: true });
    toast(`Logged ${m} min focus on "${t.title}"`, 'good');
  } else {
    S.settings.focusLog = (S.settings.focusLog || []).slice(-179);
    S.settings.focusLog.push({ ...entry, taskTitle: taskTitle || 'Deep focus' });
    await saveSettings();
    toast(`Logged ${m} min focus session`, 'good');
  }
  hooks.refresh && hooks.refresh();
}

export function phaseMeta(phase) {
  if (phase === 'short') return { label: 'Short break', badge: 'good', color: 'var(--good)' };
  if (phase === 'long') return { label: 'Long break', badge: 'info', color: 'var(--info)' };
  if (phase === 'stopwatch') return { label: 'Stopwatch', badge: 'accent', color: 'var(--accent-2)' };
  return { label: 'Focus', badge: 'accent', color: 'var(--accent)' };
}

function updateDocumentTitle() {
  if (_state && _state.running) {
    const pm = phaseMeta(_state.phase);
    document.title = `${fmtClockSec(focusDisplaySec())} · ${pm.label} — My Life OS`;
  } else if (S.route === 'focus') {
    document.title = 'Focus · My Life OS';
  }
}

/* ---------- Floating Mini-Bar ---------- */
export function renderFocusBar() {
  let bar = $('#focus-bar');
  const zenOpen = !!$('#zen-overlay');
  if (!_state || zenOpen) {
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
  const pm = phaseMeta(_state.phase);
  const title = _state.taskTitle || pm.label;
  const pctDone = Math.round(focusProgress() * 100);
  bar.innerHTML = `<button type="button" class="fb-open" title="Open Focus Studio" aria-label="Open Focus Studio">
      <span class="fb-ic" style="color:${pm.color}">${ic('timer')}</span>
      <div class="fb-info">
        <div class="fb-top"><span class="fb-time num" id="fb-time">${fmtClockSec(sec)}</span><span class="pill ${pm.badge}" style="height:17px;font-size:10px;padding:0 6px">${pm.label}</span></div>
        <div class="fb-title">${esc(title)}</div>
      </div>
    </button>
    <div class="fb-prog" aria-hidden="true"><i id="fb-bar" style="width:${pctDone}%;background:${pm.color}"></i></div>
    <button type="button" class="btn ghost icon sm" id="fb-zen" aria-label="Zen fullscreen" title="Fullscreen Zen Mode">${ic('maximize')}</button>
    <button type="button" class="btn ghost icon sm" id="fb-toggle" aria-label="${_state.running ? 'Pause focus' : 'Resume focus'}" title="${_state.running ? 'Pause' : 'Resume'}">${ic(_state.running ? 'pause' : 'play')}</button>
    <button type="button" class="btn primary sm" id="fb-done" title="${_state.phase === 'short' || _state.phase === 'long' ? 'End break' : 'Finish and log focus time'}">${ic('check')} ${_state.phase === 'short' || _state.phase === 'long' ? 'Skip' : 'Done'}</button>
    <button type="button" class="btn ghost icon sm" id="fb-stop" aria-label="Cancel focus session" title="Discard">${ic('x')}</button>`;
  bar.querySelector('.fb-open').onclick = () => hooks.go && hooks.go('focus');
  bar.querySelector('#fb-zen').onclick = () => openZenOverlay();
  bar.querySelector('#fb-toggle').onclick = () => Focus.toggle();
  bar.querySelector('#fb-done').onclick = () => (_state.phase === 'short' || _state.phase === 'long') ? Focus.skip() : Focus.finish();
  bar.querySelector('#fb-stop').onclick = () => Focus.cancel();
}

function updateTick() {
  if (!_state) return;
  const sec = focusDisplaySec();
  const str = fmtClockSec(sec);
  const pct = focusProgress();

  const fbTime = $('#fb-time');
  if (fbTime) fbTime.textContent = str;
  const fbBar = $('#fb-bar');
  if (fbBar) fbBar.style.width = `${Math.round(pct * 100)}%`;

  const fsTime = $('#fs-time');
  if (fsTime) fsTime.textContent = str;
  const fsRing = $('#fs-ring');
  if (fsRing) {
    const circ = Number(fsRing.dataset.circ) || 0;
    if (circ) fsRing.style.strokeDashoffset = String(circ * (1 - pct));
  }

  const zenTime = $('#zen-time');
  if (zenTime) zenTime.textContent = str;
  const zenRing = $('#zen-ring');
  if (zenRing) {
    const circ = Number(zenRing.dataset.circ) || 0;
    if (circ) zenRing.style.strokeDashoffset = String(circ * (1 - pct));
  }

  updateDocumentTitle();
  hooks.onTick && hooks.onTick(sec, pct);

  if (_state.phase !== 'stopwatch' && _state.mode !== 'stopwatch' && _state.running && sec <= 0) {
    Focus.completeCountdown();
  }
}

function startInterval() {
  if (_iv) clearInterval(_iv);
  _iv = setInterval(updateTick, 250);
  const cfg = pomoCfg();
  if (_state && (_state.phase === 'focus' || _state.phase === 'stopwatch')) {
    Ambient.set(cfg.ambient, cfg.volume);
  }
}

function stopInterval() {
  if (_iv) { clearInterval(_iv); _iv = null; }
  Ambient.stop();
  updateDocumentTitle();
}

function buildState({ phase = 'focus', taskId = '', taskTitle = '', minutes, round = 1, cyclesDone = 0, running = true } = {}) {
  const cfg = pomoCfg();
  const defMins = phase === 'short' ? cfg.shortBreakMin : phase === 'long' ? cfg.longBreakMin : phase === 'stopwatch' ? 0 : cfg.focusMin;
  const m = minutes !== undefined ? minutes : defMins;
  const totalSec = phase === 'stopwatch' ? 0 : Math.max(1, Math.round(m)) * 60;
  const t = taskId ? byId('tasks', taskId) : null;
  return {
    phase,
    mode: phase === 'stopwatch' ? 'stopwatch' : 'focus',
    round: Math.max(1, round),
    cyclesDone: Math.max(0, cyclesDone),
    taskId: t ? t.id : '',
    taskTitle: t ? t.title : (taskTitle || (phase === 'focus' || phase === 'stopwatch' ? 'Deep focus' : phaseMeta(phase).label)),
    totalSec,
    pausedRemSec: totalSec,
    elapsedAcc: 0,
    startedAt: nowMs(),
    running: !!running,
  };
}

export const Focus = {
  state() { return _state; },

  init() {
    if (!_state) return;
    if (!_state.phase) _state.phase = _state.mode === 'stopwatch' ? 'stopwatch' : 'focus';
    if (_state.phase !== 'stopwatch' && _state.running && focusDisplaySec(_state) <= 0) {
      if (_state.phase === 'focus') {
        const mins = Math.max(1, Math.round(_state.totalSec / 60));
        const snapshot = { taskId: _state.taskId, taskTitle: _state.taskTitle };
        _state = null;
        saveActive();
        setTimeout(() => {
          commitFocusMinutes(mins, snapshot).finally(() => { renderFocusBar(); hooks.onState && hooks.onState(); });
        }, 600);
      } else {
        _state = null;
        saveActive();
      }
      return;
    }
    renderFocusBar();
    if (_state.running) startInterval();
  },

  start(opts = {}) {
    const prev = _state || {};
    _state = buildState({
      phase: opts.phase || (opts.mode === 'stopwatch' ? 'stopwatch' : 'focus'),
      taskId: opts.taskId !== undefined ? opts.taskId : (prev.taskId || ''),
      taskTitle: opts.taskTitle !== undefined ? opts.taskTitle : '',
      minutes: opts.minutes,
      round: opts.round !== undefined ? opts.round : (prev.round || 1),
      cyclesDone: opts.cyclesDone !== undefined ? opts.cyclesDone : (prev.cyclesDone || 0),
      running: true,
    });
    saveActive();
    renderFocusBar();
    startInterval();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
    const pm = phaseMeta(_state.phase);
    toast(_state.phase === 'stopwatch' ? 'Focus stopwatch started' : `${Math.round(_state.totalSec / 60)}-min ${pm.label.toLowerCase()} started`, 'info');
  },

  toggle() {
    if (!_state) return;
    if (_state.running) {
      if (_state.phase === 'stopwatch') {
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
    updateTick();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
  },

  extend(deltaMin = 5) {
    if (!_state || _state.phase === 'stopwatch') return;
    const rem = focusDisplaySec(_state);
    const nextRem = Math.max(60, rem + deltaMin * 60);
    _state.totalSec = Math.max(_state.totalSec, Math.round(nextRem));
    if (_state.running) {
      _state.pausedRemSec = nextRem;
      _state.startedAt = nowMs();
    } else {
      _state.pausedRemSec = nextRem;
    }
    saveActive();
    renderFocusBar();
    updateTick();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
  },

  setTask(taskId) {
    if (!_state) return;
    const t = taskId ? byId('tasks', taskId) : null;
    _state.taskId = t ? t.id : '';
    _state.taskTitle = t ? t.title : 'Deep focus';
    saveActive();
    renderFocusBar();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
  },

  async completeCountdown() {
    if (!_state) return;
    const cur = _state;
    const cfg = pomoCfg();
    stopInterval();

    if (cur.phase === 'focus') {
      const mins = Math.max(1, Math.round(cur.totalSec / 60));
      playChime('focus');
      try {
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification('Pomodoro complete!', { body: `${mins} min logged on ${cur.taskTitle}` });
        }
      } catch { }
      await commitFocusMinutes(mins, cur);
      const nextCycles = (cur.cyclesDone || 0) + 1;
      const isLong = nextCycles % cfg.rounds === 0;
      const nextPhase = isLong ? 'long' : 'short';
      _state = buildState({
        phase: nextPhase,
        taskId: cur.taskId,
        round: cur.round || 1,
        cyclesDone: nextCycles,
        running: !!cfg.autoBreak,
      });
      saveActive();
      renderFocusBar();
      if (_state.running) startInterval();
      hooks.onState && hooks.onState();
      hooks.onZenState && hooks.onZenState();
      toast(isLong ? 'Round complete! Long break ready.' : 'Pomodoro logged! Time for a short break.', 'good');
      return;
    }

    // Break ended -> prepare next Focus round
    playChime('break');
    const nextRound = ((cur.round || 1) % cfg.rounds) + 1;
    _state = buildState({
      phase: 'focus',
      taskId: cur.taskId,
      round: nextRound,
      cyclesDone: cur.cyclesDone || 0,
      running: !!cfg.autoFocus,
    });
    saveActive();
    renderFocusBar();
    if (_state.running) startInterval();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
    toast('Break finished — ready for next focus round.', 'info');
  },

  async finish() {
    if (!_state) return;
    const cur = _state;
    const cfg = pomoCfg();
    const elapsedSec = focusElapsedSec(cur);
    stopInterval();
    if (cur.phase === 'focus' || cur.phase === 'stopwatch') {
      const mins = Math.max(1, Math.round(elapsedSec / 60));
      playChime('focus');
      await commitFocusMinutes(mins, cur);
      const nextCycles = (cur.cyclesDone || 0) + 1;
      if (cur.phase === 'focus') {
        const isLong = nextCycles % cfg.rounds === 0;
        _state = buildState({
          phase: isLong ? 'long' : 'short',
          taskId: cur.taskId,
          round: cur.round || 1,
          cyclesDone: nextCycles,
          running: !!cfg.autoBreak,
        });
      } else {
        _state = null;
      }
    } else {
      const nextRound = ((cur.round || 1) % cfg.rounds) + 1;
      _state = buildState({ phase: 'focus', taskId: cur.taskId, round: nextRound, cyclesDone: cur.cyclesDone || 0, running: false });
    }
    saveActive();
    renderFocusBar();
    if (_state && _state.running) startInterval();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
  },

  skip() {
    if (!_state) return;
    const cur = _state;
    const cfg = pomoCfg();
    stopInterval();
    if (cur.phase === 'short' || cur.phase === 'long') {
      const nextRound = ((cur.round || 1) % cfg.rounds) + 1;
      _state = buildState({ phase: 'focus', taskId: cur.taskId, round: nextRound, cyclesDone: cur.cyclesDone || 0, running: true });
    } else {
      const nextCycles = (cur.cyclesDone || 0) + 1;
      const isLong = nextCycles % cfg.rounds === 0;
      _state = buildState({ phase: isLong ? 'long' : 'short', taskId: cur.taskId, round: cur.round || 1, cyclesDone: nextCycles, running: true });
    }
    saveActive();
    renderFocusBar();
    startInterval();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
  },

  cancel() {
    stopInterval();
    _state = null;
    saveActive();
    renderFocusBar();
    hooks.onState && hooks.onState();
    hooks.onZenState && hooks.onZenState();
  },
};

/* ---------- Fullscreen Zen Focus Theater ---------- */
export function closeZenOverlay() {
  hooks.onZenState = null;
  const ov = $('#zen-overlay');
  if (ov) ov.remove();
  renderFocusBar();
}

export function openZenOverlay() {
  if (!_state) {
    Focus.start({ phase: 'focus', minutes: pomoCfg().focusMin });
  }
  let ov = $('#zen-overlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'zen-overlay';
    ov.className = 'zen-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'Zen Focus Mode');
    document.body.appendChild(ov);
  }
  const drawZen = () => {
    const st = _state;
    if (!st || !ov.isConnected) { closeZenOverlay(); return; }
    const cfg = pomoCfg();
    const pm = phaseMeta(st.phase);
    const r = 104, circ = +(2 * Math.PI * r).toFixed(2);
    const pct = focusProgress(st);
    const t = st.taskId ? byId('tasks', st.taskId) : null;
    const subs = t ? (t.subtasks || []) : [];

    ov.innerHTML = `<div class="zen-card">
      <div class="zen-top">
        <span class="pill ${pm.badge}">${esc(pm.label)} · Round ${st.round}/${cfg.rounds}</span>
        <div class="zen-pips">${Array.from({ length: cfg.rounds }, (_, i) => `<i class="${i < (st.cyclesDone % cfg.rounds) ? 'on' : ''}"></i>`).join('')}</div>
        <span class="spacer"></span>
        <button type="button" class="btn ghost sm" id="zen-exit">${ic('minimize')} Exit Zen</button>
      </div>
      <div class="zen-ring-wrap">
        <svg viewBox="0 0 240 240" width="240" height="240" aria-hidden="true">
          <circle cx="120" cy="120" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="10"/>
          <circle id="zen-ring" data-circ="${circ}" cx="120" cy="120" r="${r}" fill="none" stroke="${pm.color}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${(circ * (1 - pct)).toFixed(2)}" transform="rotate(-90 120 120)"/>
        </svg>
        <div class="zen-center">
          <div class="zen-time num" id="zen-time">${fmtClockSec(focusDisplaySec(st))}</div>
          <div class="muted" style="font-size:13px;max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(st.taskTitle || pm.label)}</div>
        </div>
      </div>
      <div class="row" style="justify-content:center;gap:8px">
        ${st.phase !== 'stopwatch' ? `<button type="button" class="btn sm ghost" data-zext="-5">-5m</button><button type="button" class="btn sm ghost" data-zext="5">+5m</button>` : ''}
        <button type="button" class="btn primary lg" id="zen-tog">${ic(st.running ? 'pause' : 'play')} ${st.running ? 'Pause' : 'Start'}</button>
        <button type="button" class="btn sm" id="zen-done">${ic('check')} ${st.phase === 'focus' || st.phase === 'stopwatch' ? 'Complete & Log' : 'Start Focus'}</button>
        <button type="button" class="btn ghost icon sm" id="zen-skip" title="Skip phase">${ic('skip')}</button>
      </div>
      <div class="zen-amb">
        <span class="muted" style="font-size:12px">${ic(cfg.ambient === 'off' ? 'volumeOff' : 'volume')} Ambient:</span>
        ${[['off', 'Off'], ['rain', 'Rain'], ['brown', 'Brown noise'], ['alpha', 'Alpha hum']].map(([k, l]) => `<button type="button" class="btn sm ${cfg.ambient === k ? 'on primary' : 'ghost'}" data-zamb="${k}">${l}</button>`).join('')}
      </div>
      ${subs.length ? `<div class="zen-subs"><div class="eyebrow" style="margin-bottom:6px">Task subtasks</div>${subs.map(s => `<label class="row nowrap" style="gap:8px;font-size:13px;padding:3px 0"><input type="checkbox" data-zsub="${esc(s.id)}" ${s.done ? 'checked' : ''} style="accent-color:var(--accent)"><span style="${s.done ? 'text-decoration:line-through;color:var(--muted)' : ''}">${esc(s.text)}</span></label>`).join('')}</div>` : ''}
    </div>`;

    ov.querySelector('#zen-exit').onclick = closeZenOverlay;
    ov.querySelector('#zen-tog').onclick = () => Focus.toggle();
    ov.querySelector('#zen-done').onclick = () => (st.phase === 'focus' || st.phase === 'stopwatch') ? Focus.finish() : Focus.skip();
    ov.querySelector('#zen-skip').onclick = () => Focus.skip();
    ov.querySelectorAll('[data-zext]').forEach(b => b.onclick = () => Focus.extend(+b.dataset.zext));
    ov.querySelectorAll('[data-zamb]').forEach(b => b.onclick = () => updatePomoCfg({ ambient: b.dataset.zamb }).then(drawZen));
    ov.querySelectorAll('[data-zsub]').forEach(cb => cb.onchange = async () => {
      const sub = t.subtasks.find(x => x.id === cb.dataset.zsub);
      if (sub) { sub.done = cb.checked; await save('tasks', t, { silent: true }); }
    });
  };
  hooks.onZenState = drawZen;
  ov._esc = e => { if (e.key === 'Escape' && $('#zen-overlay')) { e.stopPropagation(); closeZenOverlay(); } };
  document.addEventListener('keydown', ov._esc, { once: true });
  renderFocusBar();
  drawZen();
}

export function openFocusModal(task = null) {
  const tasks = T.open();
  const cfg = pomoCfg();
  let phase = 'focus';
  let mins = cfg.focusMin;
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
          <button type="button" class="on" data-p="focus" data-m="${cfg.focusMin}">${cfg.focusMin}m Focus</button>
          <button type="button" data-p="focus" data-m="50">50m Deep</button>
          <button type="button" data-p="short" data-m="${cfg.shortBreakMin}">${cfg.shortBreakMin}m Break</button>
          <button type="button" data-p="stopwatch" data-m="0">Stopwatch</button>
        </div>
      </div>
      <div class="field" id="fc-custom-wrap">
        <label for="fc-mins">Duration (minutes)</label>
        <input class="input" id="fc-mins" type="number" min="1" max="240" value="${cfg.focusMin}">
      </div>
      <button type="submit" hidden></button>
    </form>`,
    footer: `<button class="btn ghost sm" type="button" data-fc-studio>${ic('timer')} Focus Studio</button><span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-fc-go>${ic('play')} Start focus</button>`,
    onMount: (el, m) => {
      const wrap = $('#fc-custom-wrap', el), inp = $('#fc-mins', el);
      el.querySelectorAll('#fc-presets button').forEach(b => b.onclick = () => {
        el.querySelectorAll('#fc-presets button').forEach(x => x.classList.toggle('on', x === b));
        const v = +b.dataset.m;
        phase = b.dataset.p;
        if (phase === 'stopwatch') { wrap.hidden = true; }
        else { mins = v; inp.value = String(v); wrap.hidden = false; }
      });
      const goStart = () => {
        const tid = $('#fc-task', el).value;
        const customM = Math.max(1, Math.min(240, Number(inp.value) || mins));
        m.close();
        Focus.start({ taskId: tid, minutes: customM, phase });
      };
      el.querySelector('[data-fc-studio]').onclick = () => {
        const tid = $('#fc-task', el).value;
        m.close();
        Focus.start({ taskId: tid, minutes: Math.max(1, Number(inp.value) || mins), phase });
        hooks.go && hooks.go('focus');
      };
      el.querySelector('[data-fc-go]').onclick = goStart;
      el.querySelector('#fc-form').onsubmit = e => { e.preventDefault(); goStart(); };
    },
  });
}
