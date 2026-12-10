/* My Life OS — Application entry point, shell, routing, search, notifications, boot. */
import { S, STORES } from './state.js';
import { $, $$, esc, D, lsGet, lsSet, fmtCache, money, nowMs, getClockOffset, setClockOffset } from './core/utils.js';
import { ic, Brand } from './core/icons.js';
import { toast, modalStack, getDL, stripMd, setUI, ui, clearUI } from './core/ui.js';
import { DB, loadAll, saveSettings, save, removeItem, byId, registerDBHooks } from './db.js';
import { Vault, registerVaultHooks } from './vault.js';
import { encryptBackup, decryptBackup } from './backup.js';
import { AppLock, registerAppLockHooks } from './applock.js';
import { ZK, registerZKHooks } from './zk.js';
import { Sync, registerSyncHooks } from './sync.js';
import { PWA } from './pwa.js';
import { F, processRecurringTx, nextRecurDate } from './domain/finance.js';
import { T, registerTaskHooks } from './domain/tasks.js';
import { H } from './domain/habits.js';
import { G } from './domain/goals.js';
import { E } from './domain/calendar.js';
import { Focus, registerFocusHooks, openFocusModal, openZenOverlay, pomoCfg } from './domain/focus.js';
import { Study, isStudyList } from './domain/study.js';
import { askMyOS } from './domain/ai.js';
import { parseQuickInput } from './domain/nlp.js';
import { computeAlerts, checkReminders, registerReminderHooks } from './domain/reminders.js';
import { openTx, openTask, openHabit, openGoal, openEvent, openDebt, openContribution } from './modals.js';
import { QUICK } from './quick.js';
import { LIST_KINDS, ensureDefaultLists, loadDemo, removeDemo } from './demo.js';
import { VIEWS, go, render, refresh } from './views/registry.js';

// Register all view modules
import { tickClock } from './views/dashboard.js';
import './views/finance.js';
import './views/tasks.js';
import './views/focus.js';
import './views/study.js';
import './views/ask.js';
import './views/habits.js';
import { goalDetail } from './views/goals.js';
import './views/notes.js';
import './views/journal.js';
import './views/calendar.js';
import { openListItem } from './views/records.js';
import { performDeviceErase, registerSettingsHooks } from './views/settings.js';
import './views/analytics.js';

const NAV = [
  ['Overview', [['home', 'Dashboard', 'home'], ['analytics', 'Analytics', 'chart'], ['ask', 'Ask my OS', 'bot']]],
  ['Manage', [['finance', 'Finance', 'wallet'], ['tasks', 'Tasks', 'tasks'], ['habits', 'Habits', 'flame'], ['focus', 'Focus timer', 'timer'], ['study', 'Study OS', 'brain'], ['goals', 'Goals', 'target'], ['calendar', 'Calendar', 'calendar']]],
  ['Personal', [['notes', 'Notes', 'note'], ['journal', 'Journal', 'book'], ['records', 'Records & Lists', 'folder']]],
];

let VIEWER_THEME = null;

function shellHTML() {
  return `<div class="app" id="app"><div class="scrim" id="scrim"></div>
    <aside class="sidebar" aria-label="Main navigation"><div class="brand"><div class="brand-mark">${Brand.mark(36)}</div><div><div class="brand-name">${Brand.word(19)}</div><div class="brand-sub">Personal command center</div></div></div>
      <nav class="nav" id="nav">${NAV.map(([sec, items]) => `<div class="nav-sec">${sec}</div>${items.map(([r, l, i]) => `<a href="#${r}" data-route="${r}" title="${l}">${ic(i)}<span>${l}</span><span class="badge" data-badge="${r}" hidden></span></a>`).join('')}`).join('')}</nav>
      <div class="side-foot"><a class="btn ghost sm" href="#prefs" data-route="prefs" style="flex:1;justify-content:flex-start" title="Settings">${ic('sliders')}<span class="lbl">Settings</span></a><button class="btn ghost icon sm" id="quick-lock" hidden aria-label="Lock app" title="Lock app">${ic('lock')}</button><button class="btn ghost icon sm collapse-btn" id="collapse" aria-label="Collapse sidebar" title="Collapse sidebar">${ic('panel')}</button></div></aside>
    <div class="main"><header class="topbar"><button class="btn ghost icon menu-btn" id="menu" aria-label="Open menu">${ic('menu')}</button><span class="top-mark">${Brand.mark(26)}</span><h1 id="page-title">Dashboard</h1>
      <div class="top-search">${ic('search')}<input id="gsearch" placeholder="Search or quick add…" autocomplete="off" aria-label="Search or quick add"><kbd>/</kbd><div class="search-results" id="gresults" hidden></div></div>
      <button class="sync-ind" id="sync-ind" hidden data-st="off" title="Cloud sync" aria-label="Cloud sync status"><span class="dot"></span>${ic('cloud')}<span class="lbl">Sync</span><span class="pending-badge" hidden></span></button>
      <button class="btn ghost icon" id="theme-btn" aria-label="Toggle theme" title="Toggle light/dark"></button>
      <div style="position:relative"><button class="btn ghost icon" id="bell" aria-label="Notifications">${ic('bell')}</button><div class="notif-panel" id="notif" hidden></div></div></header>
      <main class="content" id="content"></main></div>
    <div class="fab" id="fab"><div class="fab-menu" role="menu">${QUICK.map(q => `<button data-quick="${q.id}" role="menuitem"><span class="qi" style="background:color-mix(in srgb, ${q.color} 15%, transparent);color:${q.color}">${ic(q.icon)}</span>${q.label}<kbd>${q.key}</kbd></button>`).join('')}</div><button class="fab-btn" id="fab-btn" aria-label="Quick add" title="Quick add (N)">${ic('plus')}</button></div>
    </div><div class="toasts" id="toasts" aria-live="polite"></div>`;
}

/* ---------- Theme ---------- */
export function effectiveDark() {
  const t = S.settings.theme;
  if (t === 'dark') return true;
  if (t === 'light') return false;
  if (VIEWER_THEME) return VIEWER_THEME === 'dark';
  return matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyTheme() {
  const t = S.settings.theme, root = document.documentElement;
  if (t === 'system') {
    if (VIEWER_THEME) root.setAttribute('data-theme', VIEWER_THEME);
    else root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', t);
  }
  const tb = $('#theme-btn');
  if (tb) tb.innerHTML = ic(effectiveDark() ? 'sun' : 'moon');
  try {
    if (t === 'dark' || t === 'light') localStorage.setItem('lifeos:theme', t);
    else localStorage.removeItem('lifeos:theme');
  } catch { }
  PWA.themeColor();
}

export function applyShell() {
  const app = $('#app');
  if (app) app.classList.toggle('collapsed', !!S.settings.sidebarCollapsed);
  const ql = $('#quick-lock');
  if (ql) ql.hidden = !(AppLock.enabled() || ZK.enabled());
}

/* ---------- Global search ---------- */
export function searchAll(q) {
  q = q.toLowerCase().trim();
  if (!q) return [];
  const has = (...v) => v.join(' ').toLowerCase().includes(q);
  const out = [];
  const add = (group, icon, title, sub, fn) => out.push({ group, icon, title, sub, fn });
  S.data.tasks.filter(t => has(t.title, t.desc, (t.tags || []).join(' '), t.category)).slice(0, 6).forEach(t => add('Tasks', 'tasks', t.title, `${t.status}${t.due ? ' · due ' + D.rel(t.due) : ''}`, () => openTask(t)));
  S.data.notes.filter(n => has(n.title, n.body, (n.tags || []).join(' '))).slice(0, 6).forEach(n => add('Notes', 'note', n.title || 'Untitled', stripMd(n.body).slice(0, 60), () => { setUI('noteSel', n.id); setUI('noteFolder', 'all'); go('notes'); }));
  S.data.tx.filter(t => has(t.desc, t.note, t.category, String(t.amount))).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6).forEach(t => add('Transactions', t.type, t.desc || t.category, `${t.type === 'income' ? '+' : '−'}${money(t.amount)} · ${D.fmt(t.date)}`, () => openTx(t)));
  S.data.goals.filter(g => has(g.title, g.desc)).slice(0, 4).forEach(g => add('Goals', 'target', g.title, `${G.progress(g)}% · ${g.category}`, () => goalDetail(g)));
  S.data.habits.filter(h => has(h.name)).slice(0, 4).forEach(h => add('Habits', 'flame', h.name, `${H.streak(h)} streak`, () => go('habits')));
  S.data.events.filter(e => has(e.title, e.note, e.location)).slice(0, 4).forEach(e => add('Events', 'calendar', e.title, D.fmt(e.date) + (e.recur !== 'none' ? ' · repeats ' + e.recur : ''), () => openEvent(e)));
  S.data.journal.filter(j => has(j.body)).slice(0, 4).forEach(j => add('Journal', 'book', D.fmt(j.id), (j.body || '').slice(0, 60), () => { setUI('jDate', j.id); setUI('jMonth', D.ym(j.id)); go('journal'); }));
  S.data.lists.filter(l => !isStudyList(l)).forEach(l => (l.items || []).filter(it => has(...Object.values(it).map(String))).slice(0, 3).forEach(it => { const K = LIST_KINDS[l.kind] || LIST_KINDS.custom; add('Records', K.icon, it[K.title] || 'Item', l.name, () => { setUI('listSel', l.id); go('records'); setTimeout(() => openListItem(byId('lists', l.id), it), 50); }); }));
  Study.all('subjects').filter(s => has(s.name, s.code)).slice(0, 3).forEach(s => add('Study', 'brain', s.name, 'Study subject', () => { setUI('studyTab', 'planner'); go('study'); }));
  Study.all('topics').filter(t => has(t.name)).slice(0, 4).forEach(t => add('Study', 'brain', t.name, `Topic · ${t.status || 'learning'}`, () => { setUI('studyTab', 'memory'); go('study'); }));
  Study.all('mistakes').filter(m => has(m.title, m.cause, m.lesson, m.symptom)).slice(0, 3).forEach(m => add('Study', 'bug', m.title, `${m.kind === 'debug' ? 'Debug' : 'Mistake'} · ${m.cause}`, () => { setUI('studyTab', 'mistakes'); go('study'); }));
  Study.all('builds').filter(b => has(b.title, b.stack, b.summary)).slice(0, 3).forEach(b => add('Study', 'code', b.title, `Build · ${b.status}`, () => { setUI('studyTab', 'skills'); go('study'); }));
  S.data.debts.filter(d => has(d.person, d.note)).slice(0, 3).forEach(d => add('Money owed', 'swap', d.person, money(d.amount) + (d.settled ? ' · settled' : ''), () => openDebt(d)));
  return out;
}

async function runQuickAdd(parsed, editOnly = false) {
  if (!parsed) return;
  if (parsed.kind === 'focus') {
    Focus.start(parsed.data);
    go('focus');
    return;
  }
  if (parsed.kind === 'tx') {
    if (editOnly) { openTx(parsed.data); return; }
    const d = Object.assign({}, parsed.data);
    if (d.recur && d.recur !== 'none') d.recurNext = nextRecurDate(d.date, d.recur);
    const savedTx = await save('tx', d);
    if (savedTx.split && savedTx.splitPerson && savedTx.splitOwed > 0) {
      const debt = await save('debts', {
        direction: 'owed',
        person: savedTx.splitPerson,
        amount: savedTx.splitOwed,
        date: savedTx.date,
        note: `Split: ${savedTx.desc || savedTx.category}`,
        txId: savedTx.id,
        settled: false,
      }, { silent: true });
      savedTx.splitDebtId = debt.id;
      await save('tx', savedTx, { silent: true });
    }
    toast('Transaction added', 'good');
  } else if (parsed.kind === 'task') {
    if (editOnly) { openTask(parsed.data); return; }
    await save('tasks', parsed.data);
    toast('Task added', 'good');
  } else if (parsed.kind === 'event') {
    if (editOnly) { openEvent(parsed.data); return; }
    await save('events', parsed.data);
    toast('Event added', 'good');
  } else if (parsed.kind === 'note') {
    const saved = await save('notes', parsed.data);
    setUI('noteSel', saved.id);
    setUI('noteFolder', 'all');
    go('notes');
    toast('Note created', 'good');
  } else if (parsed.kind === 'journal') {
    const cur = byId('journal', parsed.data.date);
    const body = cur && cur.body ? `${cur.body}\n\n${parsed.data.body}` : parsed.data.body;
    await save('journal', { id: parsed.data.date, date: parsed.data.date, mood: cur ? cur.mood : '', energy: cur ? cur.energy : '', body });
    setUI('jDate', parsed.data.date);
    setUI('jMonth', D.ym(parsed.data.date));
    go('journal');
    toast('Added to journal', 'good');
  }
}

function wireSearch() {
  const inp = $('#gsearch'), box = $('#gresults');
  let sel = 0, entries = [], nlp = null;
  const draw = () => {
    const raw = inp.value;
    if (!raw.trim()) { box.hidden = true; return; }
    nlp = parseQuickInput(raw);
    const res = searchAll(raw);
    entries = [];
    if (nlp) entries.push({ fn: () => runQuickAdd(nlp, false) });
    res.forEach(r => entries.push(r));
    box.hidden = false;
    sel = Math.min(sel, Math.max(0, entries.length - 1));
    let idx = 0, lastG = '';
    const nlpHtml = nlp ? `<div class="sr-group">Quick Add</div><div class="sr-item ${sel === idx ? 'sel' : ''}" data-i="${idx++}" data-nlp="save">${ic('sparkle')}<div style="min-width:0;flex:1"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(nlp.label)}</div><div class="sub">Enter to save immediately</div></div>${nlp.kind !== 'note' && nlp.kind !== 'journal' ? '<button type="button" class="btn ghost sm" data-nlp="edit">Edit…</button>' : ''}</div>` : '';
    const resHtml = res.map(r => {
      const g = r.group !== lastG ? `<div class="sr-group">${r.group}</div>` : '';
      lastG = r.group;
      const curIdx = idx++;
      return `${g}<div class="sr-item ${curIdx === sel ? 'sel' : ''}" data-i="${curIdx}">${ic(r.icon)}<div style="min-width:0"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.title)}</div><div class="sub">${esc(r.sub || '')}</div></div></div>`;
    }).join('');
    box.innerHTML = entries.length ? (nlpHtml + resHtml) : `<div class="empty" style="padding:20px">${ic('search')}<b>No results for “${esc(raw)}”</b><div class="muted" style="font-size:12px;margin-top:4px">Try: spent 250 coffee · pay bill tomorrow 6pm · note: Idea</div></div>`;
    box.querySelectorAll('[data-nlp="edit"]').forEach(b => b.onmousedown = e => {
      e.preventDefault(); e.stopPropagation();
      const cur = nlp; inp.value = ''; box.hidden = true; inp.blur();
      runQuickAdd(cur, true);
    });
    box.querySelectorAll('[data-i]').forEach(x => x.onmousedown = e => {
      if (e.target.closest('[data-nlp="edit"]')) return;
      e.preventDefault(); pickRes(+x.dataset.i);
    });
  };
  const pickRes = i => { const r = entries[i]; if (!r) return; inp.value = ''; box.hidden = true; inp.blur(); r.fn(); };
  inp.oninput = () => { sel = 0; draw(); };
  inp.onfocus = draw;
  inp.onblur = () => setTimeout(() => box.hidden = true, 120);
  inp.onkeydown = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(entries.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); pickRes(sel); }
    else if (e.key === 'Escape') { inp.value = ''; box.hidden = true; inp.blur(); }
  };
}

/* ---------- Notifications panel ---------- */
export function renderBell() {
  const btn = $('#bell');
  if (!btn) return;
  const al = computeAlerts(), n = S.notifs.length + al.filter(a => a.lvl === 'bad').length;
  btn.querySelector('.notif-dot') && btn.querySelector('.notif-dot').remove();
  if (n) btn.insertAdjacentHTML('beforeend', '<span class="notif-dot"></span>');
  const p = $('#notif');
  if (p.hidden) return;
  p.innerHTML = `<div class="row" style="padding:8px 10px"><b style="flex:1">Notifications</b>${S.notifs.length ? '<button class="btn ghost sm" data-clearn>Clear</button>' : ''}</div>
    ${S.notifs.length ? `<div class="sr-group">Reminders</div>${S.notifs.map((r, i) => `<div class="sr-item" data-nr="${i}">${ic('bell')}<div><div>${esc(r.title)}</div><div class="sub">${esc(r.body)} · ${new Date(r.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div></div></div>`).join('')}` : ''}
    <div class="sr-group">Needs attention</div>${al.length ? al.map((a, i) => `<div class="sr-item alert-row ${esc(a.lvl)}" data-na="${i}">${ic(a.icon)}<div><div>${esc(a.text)}</div><div class="sub">${esc(a.sub || '')}</div></div></div>`).join('') : '<p class="muted" style="padding:6px 10px 12px;font-size:13px">All clear.</p>'}
    <p class="faint" style="padding:8px 10px;font-size:11.5px;border-top:1px solid var(--border)">Reminders fire while this app is open.</p>`;
  p.querySelectorAll('[data-na]').forEach(x => x.onclick = () => { p.hidden = true; al[+x.dataset.na].go(); });
  p.querySelectorAll('[data-nr]').forEach(x => x.onclick = () => { p.hidden = true; go(S.notifs[+x.dataset.nr].route); });
  const c = p.querySelector('[data-clearn]');
  if (c) c.onclick = () => { S.notifs = []; renderBell(); };
}

/* ---------- Wiring ---------- */
function wireShell() {
  const app = $('#app');
  $('#collapse').onclick = async () => { S.settings.sidebarCollapsed = !S.settings.sidebarCollapsed; applyShell(); await saveSettings(); setTimeout(() => S.charts.forEach(c => c.resize()), 260); };
  $('#quick-lock').onclick = () => {
    app.classList.remove('nav-open');
    if (ZK.enabled() && !ZK.locked) ZK.lock(AppLock.enabled() ? '' : 'Zero-Knowledge workspace locked');
    if (AppLock.enabled()) AppLock.lock('Locked manually');
  };
  $('#menu').onclick = () => { $('#notif').hidden = true; $('#gresults').hidden = true; app.classList.add('nav-open'); };
  $('#scrim').onclick = () => app.classList.remove('nav-open');
  $$('.sidebar a').forEach(a => a.addEventListener('click', () => {
    app.classList.remove('nav-open');
    clearUI('finTab', 'taskList', 'taskView', 'goalFilter', 'anRange', 'calView', 'noteSel', 'notePreview', 'finMonth', 'habitDay', 'calDate', 'jDate', 'jMonth', 'taskCalMonth', 'anFrom', 'anTo', 'studyTab', 'studySub', 'mistFilter', 'askScope', 'microOn', 'cardFlip', 'tutorSub', 'tutorTop', 'tutorNote');
  }));
  $('#theme-btn').onclick = async () => { S.settings.theme = effectiveDark() ? 'light' : 'dark'; applyTheme(); await saveSettings(); render(true); };
  $('#bell').onclick = e => { e.stopPropagation(); $('#gresults').hidden = true; const p = $('#notif'); p.hidden = !p.hidden; renderBell(); };
  const fab = $('#fab');
  $('#fab-btn').onclick = e => { e.stopPropagation(); fab.classList.toggle('open'); };
  $$('[data-quick]').forEach(b => b.onclick = () => { fab.classList.remove('open'); QUICK.find(q => q.id === b.dataset.quick).fn(); });
  document.addEventListener('click', e => {
    if (!e.target.closest('#fab')) fab.classList.remove('open');
    if (!e.target.closest('#notif') && !e.target.closest('#bell')) $('#notif').hidden = true;
  });

  let gPending = 0;
  document.addEventListener('keydown', e => {
    if (AppLock.locked || ZK.locked) {
      if (e.key === 'Escape' && modalStack.length) modalStack[modalStack.length - 1].close();
      return;
    }
    const typing = e.target.closest('input, textarea, select, [contenteditable]');
    if (e.key === 'Escape') {
      if (modalStack.length) { modalStack[modalStack.length - 1].close(); return; }
      fab.classList.remove('open');
      $('#notif').hidden = true;
      app.classList.remove('nav-open');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#gsearch').focus(); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey || modalStack.length) return;
    const k = e.key.toLowerCase();
    if (fab.classList.contains('open')) {
      const q = QUICK.find(x => x.key.toLowerCase() === k);
      if (q) { e.preventDefault(); fab.classList.remove('open'); q.fn(); return; }
    }
    if (gPending && Date.now() - gPending < 1200) {
      const m = { d: 'home', f: 'finance', t: 'tasks', h: 'habits', p: 'focus', y: 'study', i: 'ask', g: 'goals', n: 'notes', j: 'journal', c: 'calendar', r: 'records', a: 'analytics', s: 'prefs' }[k];
      gPending = 0;
      if (m) { e.preventDefault(); go(m); return; }
    }
    if (k === '/') { e.preventDefault(); $('#gsearch').focus(); }
    else if (k === 'n') { e.preventDefault(); fab.classList.add('open'); }
    else if (k === 'g') gPending = Date.now();
  });
  window.addEventListener('hashchange', () => render());
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (S.settings.theme === 'system') { applyTheme(); render(true); } });
  let rt;
  window.addEventListener('resize', () => {
    if (window.innerWidth > 900) app.classList.remove('nav-open');
    clearTimeout(rt);
    rt = setTimeout(() => { S.charts.forEach(c => c.resize()); }, 200);
  });
}

/* ---------- Register decoupled cross-module hooks ---------- */
registerDBHooks({
  syncTrack: (store, id, op, rec, prev) => Sync.track(store, id, op, rec, prev),
  syncSettingsBaseline: () => Sync.settingsBaseline(),
  syncSettingsChanged: () => Sync.settingsChanged(),
  sealRecord: (coll, obj) => ZK.sealRecord(coll, obj),
  refresh,
});
registerVaultHooks({
  syncTrack: (store, id, op, rec, prev) => Sync.track(store, id, op, rec, prev),
  refresh,
});
registerTaskHooks({ refresh });
registerFocusHooks({ refresh, go });
registerReminderHooks({ go, renderBell });
registerSyncHooks({
  refresh,
  go,
  renderBell,
  applyTheme,
  applyShell,
  clearFmtCache: () => { for (const k in fmtCache) delete fmtCache[k]; },
  sealRecord: (coll, obj) => ZK.sealRecord(coll, obj),
  unsealRecord: (coll, raw) => ZK.unsealRecord(coll, raw),
});
registerSettingsHooks({ applyTheme, applyShell });
registerAppLockHooks({
  onResetErase: () => performDeviceErase({ scope: 'device' }),
  onLockStateChange: () => applyShell(),
});
registerZKHooks({
  onUnlock: async () => {
    await ensureDefaultLists();
    await processRecurringTx().catch(() => { });
    refresh();
    renderBell();
  },
  onStateChange: () => applyShell(),
});

/* ---------- Expose public API on window for console & Playwright tests ---------- */
Object.assign(window, {
  S, STORES, DB, Sync, Vault, AppLock, ZK, PWA,
  F, T, H, G, E, Focus, Study, askMyOS, pomoCfg, openZenOverlay, parseQuickInput, D, nowMs, getClockOffset, setClockOffset,
  save, removeItem, saveSettings, byId,
  refresh, go, setUI, ui, clearUI, lsGet, lsSet,
  openContribution, openTx, openTask, openHabit, openGoal, openEvent, openFocusModal,
  searchAll, loadDemo, removeDemo, processRecurringTx,
  encryptBackup, decryptBackup,
});

async function boot() {
  VIEWER_THEME = document.documentElement.getAttribute('data-theme');
  document.body.insertAdjacentHTML('afterbegin', shellHTML());
  wireShell();
  wireSearch();
  const ok = await DB.open();
  if (ok) { try { await loadAll(); } catch (e) { console.error(e); } }
  const zkLocked = ZK.init();
  if (!zkLocked) {
    await ensureDefaultLists();
    try { await processRecurringTx(); } catch (e) { console.error(e); }
  }
  applyTheme();
  applyShell();
  AppLock.init();
  Focus.init();
  if (!ok) toast("Browser storage is unavailable here. Changes won't be kept after you close this tab.", 'bad');
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch { }
  render();
  Brand.hideSplash();
  renderBell();
  getDL();
  setInterval(tickClock, 1000);
  let lastDay = D.today();
  setInterval(async () => {
    checkReminders();
    if (D.today() !== lastDay) {
      lastDay = D.today();
      clearUI('finMonth', 'habitDay', 'calDate', 'jDate', 'jMonth', 'taskCalMonth', 'anFrom', 'anTo');
      await processRecurringTx().catch(() => { });
      render(true);
    }
    renderBell();
  }, 30000);
  setTimeout(checkReminders, 1500);
  Sync.init();
  Vault.init();
  PWA.init();
}

boot();
