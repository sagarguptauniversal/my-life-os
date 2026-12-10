// Comprehensive mobile & tablet responsiveness test suite across 320px–900px + desktop resize checks.
const { chromium, OUT, APP } = require('./test-env');
const path = require('path');

const results = [];
const check = (c, n, x = '') => { results.push(!!c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const VIEWPORTS = [
  { name: '320x568', width: 320, height: 568 },
  { name: '360x800', width: 360, height: 800 },
  { name: '390x844', width: 390, height: 844 },
  { name: '414x896', width: 414, height: 896 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '900x800', width: 900, height: 800 },
];

async function inspectLayout(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const docOverflow = document.documentElement.scrollWidth - vw;
    const offenders = [];

    const isInsideContainedAncestor = (el) => {
      let cur = el.parentElement;
      while (cur && cur !== document.body && cur !== documentElementSafe()) {
        const cs = getComputedStyle(cur);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden') && cur.clientWidth <= vw + 1) {
          return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };
    function documentElementSafe() { return document.documentElement; }

    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (el.closest('.sidebar') && !document.querySelector('.app')?.classList.contains('nav-open') && vw <= 900) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (!isInsideContainedAncestor(el) && (r.right > vw + 1.5 || r.left < -1.5)) {
        const id = el.id ? '#' + el.id : '';
        const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        offenders.push(`${el.tagName.toLowerCase()}${id}${cls}[${Math.round(r.left)}..${Math.round(r.right)}/${vw}]`);
      }
    }

    // Topbar overlap & bounds
    const topEls = ['#menu', '.top-mark', '#gsearch', '#sync-ind', '#theme-btn', '#bell']
      .map(sel => {
        const el = document.querySelector(sel);
        if (!el) return null;
        if (getComputedStyle(el).display === 'none') return null;
        const r = el.getBoundingClientRect();
        return { sel, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
      }).filter(Boolean);

    const topbarIssues = [];
    for (let i = 0; i < topEls.length; i++) {
      const a = topEls[i];
      if (a.right > vw + 1 || a.left < -1 || a.width < 12) topbarIssues.push(`bounds:${a.sel}:${Math.round(a.width)}`);
      for (let j = i + 1; j < topEls.length; j++) {
        const b = topEls[j];
        if (a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1) {
          topbarIssues.push(`overlap:${a.sel}&${b.sel}`);
        }
      }
    }

    // Clipped flex headers / KPIs
    const clippedFlex = [];
    for (const sel of ['.topbar', '.page-head', '.card-h', '.kpi', '.n-ed-h', '.n-meta']) {
      for (const el of document.querySelectorAll(sel)) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        if (el.scrollWidth > el.clientWidth + 4 && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') {
          clippedFlex.push(`${sel}(${el.scrollWidth}>${el.clientWidth})`);
        }
      }
    }

    // Open overlay modal / popups bounds
    const overlayIssues = [];
    const modal = document.querySelector('.overlay .modal');
    if (modal) {
      const mr = modal.getBoundingClientRect();
      if (mr.right > vw + 1 || mr.left < -1) overlayIssues.push(`modal:${Math.round(mr.left)}..${Math.round(mr.right)}/${vw}`);
      if (modal.scrollWidth > modal.clientWidth + 2) overlayIssues.push(`modalScroll:${modal.scrollWidth}>${modal.clientWidth}`);
    }
    for (const sel of ['#notif', '#gresults', '.applock-card']) {
      const el = document.querySelector(sel);
      if (el && !el.hidden && getComputedStyle(el).display !== 'none') {
        const r = el.getBoundingClientRect();
        if (r.right > vw + 1 || r.left < -1) overlayIssues.push(`${sel}:${Math.round(r.left)}..${Math.round(r.right)}/${vw}`);
      }
    }

    return { docOverflow, offenders: offenders.slice(0, 6), topbarIssues, clippedFlex: [...new Set(clippedFlex)].slice(0, 6), overlayIssues };
  });
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  await ctx.route(/fonts\./, r => r.fulfill({ body: '' }));
  const p = await ctx.newPage();
  p.setDefaultTimeout(4000);
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));

  await p.goto(APP);
  await p.waitForSelector('#content .welcome');
  await sleep(300);

  // 1. Welcome onboarding card at 320px and 360px
  const welcomeIssues = [];
  for (const vp of [{ width: 320, height: 568 }, { width: 360, height: 800 }]) {
    await p.setViewportSize(vp);
    await sleep(150);
    const res = await inspectLayout(p);
    if (res.docOverflow > 1 || res.offenders.length || res.topbarIssues.length) {
      welcomeIssues.push(`${vp.width}:${JSON.stringify(res)}`);
    }
  }
  check(welcomeIssues.length === 0, 'Welcome onboarding card renders cleanly at 320px & 360px', welcomeIssues.join('; '));

  // 2. Load demo data + stress test pending sync indicator + backup reminder banner
  await p.evaluate(async () => {
    S.settings.onboarded = true;
    await loadDemo();
    S.outbox = [{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }];
    const ind = document.getElementById('sync-ind');
    if (ind) {
      ind.hidden = false;
      ind.dataset.st = 'offline';
      const b = ind.querySelector('.pending-badge');
      if (b) { b.hidden = false; b.textContent = '12'; }
    }
    refresh();
  });
  await sleep(350);

  // 3. Sweep all routes & subtabs across all mobile & tablet viewports
  const routeFailures = [];
  for (const vp of VIEWPORTS) {
    await p.setViewportSize({ width: vp.width, height: vp.height });
    await sleep(120);

    const steps = [
      ['home', async () => { await p.goto(APP + '#home'); await sleep(150); }],
      ['analytics', async () => { await p.goto(APP + '#analytics'); await sleep(180); }],
      ['analytics-custom', async () => { await p.click('.tabs button:has-text("Custom")'); await sleep(150); }],
      ['finance-overview', async () => { await p.goto(APP + '#finance'); await sleep(180); }],
      ['finance-tx', async () => { await p.click('.tabs button:has-text("Transactions")'); await sleep(150); }],
      ['finance-budgets', async () => { await p.click('.tabs button:has-text("Budgets")'); await sleep(150); }],
      ['finance-savings', async () => { await p.click('.tabs button:has-text("Savings")'); await sleep(150); }],
      ['finance-debts', async () => { await p.click('.tabs button:has-text("Owed")'); await sleep(150); }],
      ['finance-reports', async () => { await p.click('.tabs button:has-text("Reports")'); await sleep(150); }],
      ['tasks-list', async () => { await p.goto(APP + '#tasks'); await sleep(150); }],
      ['tasks-board', async () => { await p.click('.tabs button:has-text("Board")'); await sleep(150); }],
      ['tasks-cal', async () => { await p.click('.tabs button:has-text("Calendar")'); await sleep(150); }],
      ['habits', async () => { await p.goto(APP + '#habits'); await sleep(150); }],
      ['goals', async () => { await p.goto(APP + '#goals'); await sleep(150); }],
      ['notes-list', async () => { await p.evaluate(() => setUI('noteSel', '')); await p.goto(APP + '#notes'); await sleep(150); }],
      ['notes-edit', async () => { const it = await p.$('.n-item'); if (it && await it.isVisible()) { await it.click(); await sleep(150); } }],
      ['notes-preview', async () => { const pv = await p.$('[data-pv="1"]'); if (pv && await pv.isVisible()) { await pv.click(); await sleep(150); } }],
      ['journal', async () => { await p.goto(APP + '#journal'); await sleep(180); }],
      ['calendar-month', async () => { await p.goto(APP + '#calendar'); await sleep(150); }],
      ['calendar-week', async () => { await p.click('.tabs button:has-text("Week")'); await sleep(150); }],
      ['calendar-day', async () => { await p.click('.tabs button:has-text("Day")'); await sleep(150); }],
      ['records', async () => { await p.goto(APP + '#records'); await sleep(150); }],
      ['prefs', async () => { await p.goto(APP + '#prefs'); await sleep(180); }],
    ];

    for (const [label, fn] of steps) {
      await fn();
      const res = await inspectLayout(p);
      if (res.docOverflow > 1 || res.offenders.length || res.topbarIssues.length || res.clippedFlex.length || res.overlayIssues.length) {
        routeFailures.push(`${vp.name}/${label}:${JSON.stringify(res)}`);
      }
      if (vp.name === '360x800' && ['home', 'analytics', 'notes-edit', 'prefs'].includes(label)) {
        await p.screenshot({ path: path.join(OUT, `mobile-${label}.png`) });
      }
    }
  }
  check(routeFailures.length === 0, 'All routes & tabs fit cleanly across 320px, 360px, 390px, 414px, 768px & 900px', routeFailures.slice(0, 3).join(' | '));

  // 4. Notes mobile flows: Unfiled filter, + Folder mobile button, Back button
  await p.setViewportSize({ width: 360, height: 800 });
  await p.evaluate(() => {
    setUI('noteSel', '');
    save('notes', { title: 'Loose Note', body: 'Body', folder: '', tags: [] }, { silent: true });
  });
  await p.goto(APP + '#notes');
  await sleep(150);
  const hasUnfiledOpt = await p.isVisible('#n-fsel option[value="__none"]') || (await p.$('#n-fsel option[value="__none"]')) !== null;
  const hasMobFolderBtn = await p.isVisible('.n-list-h [data-newfolder]');
  await p.click('.n-item >> nth=0');
  await sleep(150);
  const editingOn = await p.evaluate(() => document.querySelector('.notes')?.classList.contains('editing') && getComputedStyle(document.querySelector('.n-list')).display === 'none');
  await p.click('.n-editor [data-back]');
  await sleep(150);
  const backWorked = await p.isVisible('.n-list') && await p.evaluate(() => !document.querySelector('.notes')?.classList.contains('editing'));
  check(hasUnfiledOpt && hasMobFolderBtn && editingOn && backWorked, 'Mobile Notes supports Unfiled filter, New Folder button, single-pane edit & Back to list');

  // 5. Records categories & Vault unlocked flow on 320px
  await p.setViewportSize({ width: 320, height: 568 });
  await p.goto(APP + '#records');
  await sleep(150);
  const listKindsOk = [];
  const recOpts = await p.$$eval('#rec-sel option', opts => opts.map(o => o.value));
  for (const val of recOpts) {
    await p.selectOption('#rec-sel', val);
    await sleep(120);
    const res = await inspectLayout(p);
    if (res.docOverflow > 1 || res.offenders.length || res.clippedFlex.length) {
      listKindsOk.push(`${val}:${JSON.stringify(res)}`);
    }
  }
  await p.evaluate(async () => {
    await Vault.create('MobileVaultPass!9');
    await Vault.put(null, { title: 'Very Long Bank Login Name For Narrow Mobile Viewport', cat: 'Bank & cards', user: 'user@example.com', url: 'https://bank.example.com', secret: 'Secr3t!123' });
  });
  await p.selectOption('#rec-sel', '__vault');
  await sleep(200);
  const vaultRes = await inspectLayout(p);
  check(listKindsOk.length === 0 && vaultRes.docOverflow <= 1 && vaultRes.offenders.length === 0, 'Records (all categories + unlocked Vault) fit 320px cleanly', [...listKindsOk, vaultRes.docOverflow > 1 ? JSON.stringify(vaultRes) : ''].filter(Boolean).join('; '));

  // 6. Modals, popovers, drawer & toast vs FAB at 320x568
  await p.goto(APP + '#home');
  await sleep(150);
  const overlayFails = [];

  // Drawer open -> navigate -> auto closes
  await p.click('#menu');
  await sleep(200);
  const drawerOpen = await p.evaluate(() => document.getElementById('app').classList.contains('nav-open'));
  await p.click('.sidebar a[data-route="tasks"]');
  await sleep(200);
  const drawerClosed = await p.evaluate(() => !document.getElementById('app').classList.contains('nav-open'));
  check(drawerOpen && drawerClosed, 'Mobile drawer opens on tap and closes on navigation');

  // Resize from mobile open drawer to desktop 1280px auto-closes drawer & restores sidebar/records nav
  await p.goto(APP + '#records');
  await sleep(150);
  await p.click('#menu');
  await sleep(150);
  await p.setViewportSize({ width: 1280, height: 800 });
  await sleep(250);
  const desktopRestored = await p.evaluate(() => {
    const app = document.getElementById('app');
    const navVis = getComputedStyle(document.querySelector('.hide-mobile-nav')).display !== 'none';
    const mobHidden = getComputedStyle(document.getElementById('rec-sel')).display === 'none';
    return !app.classList.contains('nav-open') && navVis && mobHidden;
  });
  check(desktopRestored, 'Resizing mobile -> desktop clears nav-open and restores Records desktop nav without stale hidden state');

  // Back to 320x568 for popovers, toast/FAB, modals, and App Lock
  await p.setViewportSize({ width: 320, height: 568 });
  await p.goto(APP + '#home');
  await sleep(150);

  await p.click('#bell');
  await sleep(120);
  let r = await inspectLayout(p);
  if (r.overlayIssues.length || r.docOverflow > 1) overlayFails.push('bell:' + JSON.stringify(r));
  await p.click('#bell');

  await p.fill('#gsearch', 'a');
  await sleep(120);
  r = await inspectLayout(p);
  const searchWideEnough = await p.evaluate(() => document.getElementById('gresults').getBoundingClientRect().width >= 260);
  if (!searchWideEnough) overlayFails.push('gresults-too-narrow');
  if (r.overlayIssues.length || r.docOverflow > 1) overlayFails.push('gsearch:' + JSON.stringify(r));
  await p.fill('#gsearch', '');
  await p.keyboard.press('Escape');

  // Toast vs FAB collision check
  const toastNoFabOverlap = await p.evaluate(async () => {
    const fab = document.getElementById('fab-btn').getBoundingClientRect();
    const tbox = document.getElementById('toasts');
    const d = document.createElement('div');
    d.className = 'toast good';
    d.textContent = 'Mobile toast placement check';
    tbox.appendChild(d);
    const tr = tbox.getBoundingClientRect();
    d.remove();
    return tr.bottom <= fab.top + 1;
  });
  check(toastNoFabOverlap, 'Mobile toast container stacks above FAB without overlap at 320px');

  const modals = [
    ['tx', () => p.evaluate(() => openTx())],
    ['task', () => p.evaluate(() => openTask())],
    ['habit', () => p.evaluate(() => openHabit())],
    ['goal', () => p.evaluate(() => openGoal())],
    ['goal-detail', async () => { await p.goto(APP + '#goals'); await sleep(120); const g = await p.$('.goal-card'); if (g) await g.click(); }],
    ['event', () => p.evaluate(() => openEvent())],
    ['opening', async () => { await p.goto(APP + '#finance'); await sleep(120); const b = await p.$('[data-opening]'); if (b) await b.click(); }],
    ['export', async () => { await p.goto(APP + '#prefs'); await sleep(120); await p.click('[data-backup]'); }],
    ['erase', async () => { await p.goto(APP + '#prefs'); await sleep(120); await p.click('[data-erase]'); }],
  ];
  for (const [mname, openFn] of modals) {
    await openFn();
    await sleep(150);
    r = await inspectLayout(p);
    if (r.overlayIssues.length || r.docOverflow > 1) overlayFails.push(`${mname}:${JSON.stringify(r)}`);
    const closeBtn = await p.$('.overlay [data-close]');
    if (closeBtn) await closeBtn.click();
    else await p.keyboard.press('Escape');
    await sleep(120);
  }

  // App Lock overlay at 320x568
  await p.evaluate(async () => {
    await AppLock.setPasscode('2580', 0);
    AppLock.lock('Locked test');
  });
  await sleep(150);
  r = await inspectLayout(p);
  if (r.overlayIssues.length || r.docOverflow > 1) overlayFails.push('applock:' + JSON.stringify(r));

  check(overlayFails.length === 0, 'Search dropdown, Notifications, all modals, and App Lock fit 320px cleanly', overlayFails.join('; '));

  // 7. Regression checks: Habits mobile KPI ring SVG scaling & Tasks metadata icon alignment
  await p.evaluate(async () => { await AppLock.disable(); });
  await p.setViewportSize({ width: 360, height: 800 });
  await p.goto(APP + '#habits');
  await sleep(200);
  const habitsOk = await p.evaluate(() => {
    const cards = [...document.querySelectorAll('.kpis.k4 .kpi')];
    const ringEl = document.querySelector('.kpis.k4 .kpi .ring');
    const svg = ringEl && ringEl.querySelector('svg');
    if (cards.length !== 4 || !ringEl || !svg) return { ok: false, reason: 'missing kpis/ring' };
    const vb = svg.getAttribute('viewBox');
    const rr = ringEl.getBoundingClientRect(), sr = svg.getBoundingClientRect(), kr = cards[0].getBoundingClientRect();
    const cardsFit = cards.every(c => c.getBoundingClientRect().right <= window.innerWidth && c.scrollWidth <= c.clientWidth + 2);
    const svgInside = !!vb && sr.width > 0 && Math.abs(sr.width - rr.width) < 1 && Math.abs(sr.height - rr.height) < 1 && sr.right <= kr.right + 1;
    return { ok: cardsFit && svgInside, vb, rr: [rr.width, rr.height], sr: [sr.width, sr.height] };
  });
  await p.screenshot({ path: path.join(OUT, 'mobile-habits.png') });
  check(habitsOk.ok, 'Habits top 4 KPI cards & SVG progress ring render unclipped on 360px mobile', JSON.stringify(habitsOk));

  await p.evaluate(async () => {
    const g = S.data.goals[0];
    await save('tasks', {
      title: 'M1. OOP core, 50+ programs (3 Jan)',
      due: D.add(D.today(), 10),
      time: '23:00',
      category: 'Study',
      recur: 'daily',
      goalId: g ? g.id : '',
      remind: 15,
      priority: 'High',
      important: true,
      status: 'Not Started',
      subtasks: [1, 2, 3, 4, 5].map(i => ({ id: 's' + i, text: 'Step ' + i, done: false })),
      tags: [],
    }, { silent: true });
    setUI('taskList', 'upcoming');
    setUI('taskView', 'list');
    refresh();
  });
  await p.goto(APP + '#tasks');
  await sleep(200);
  const checkTaskMetaAlign = () => p.evaluate(() => {
    const row = [...document.querySelectorAll('.task-row')].find(r => r.textContent.includes('M1. OOP core'));
    if (!row) return { ok: false, reason: 'task row not found' };
    const spans = [...row.querySelectorAll('.meta > span')];
    const bad = [];
    for (const s of spans) {
      const cs = getComputedStyle(s);
      if (!['flex', 'inline-flex'].includes(cs.display)) bad.push('not-flex:' + cs.display);
      const icEl = s.querySelector('svg.ic');
      if (icEl) {
        const sr = s.getBoundingClientRect(), ir = icEl.getBoundingClientRect();
        if (ir.height > 14.5) bad.push('ic-too-tall:' + ir.height);
        if (ir.top < sr.top - 1 || ir.top > sr.top + 5) bad.push('misaligned:' + s.textContent.trim());
      }
    }
    return { ok: bad.length === 0 && spans.length >= 4, spanCount: spans.length, bad };
  });
  const mobTaskMeta = await checkTaskMetaAlign();
  await p.screenshot({ path: path.join(OUT, 'mobile-tasks-card.png') });
  await p.setViewportSize({ width: 1280, height: 800 });
  await sleep(200);
  const deskTaskMeta = await checkTaskMetaAlign();
  await p.screenshot({ path: path.join(OUT, 'desktop-tasks-card.png') });
  check(mobTaskMeta.ok && deskTaskMeta.ok, 'Tasks metadata icons align cleanly with text on both mobile & desktop', JSON.stringify({ mobTaskMeta, deskTaskMeta }));

  // 8. Regression check: Sidebar badge counts stay hidden when 0 and match desktop/mobile identically (even with collapsed state)
  await p.evaluate(async () => {
    // Ensure today's calendar events = 0 & no over-budget alerts so finance=0, calendar=0
    const td = D.today();
    for (const ev of S.data.events.filter(e => e.date === td)) await removeItem('events', ev.id, { silent: true });
    for (const b of S.data.budgets) await removeItem('budgets', b.id, { silent: true });
    refresh();
  });
  await p.setViewportSize({ width: 1280, height: 800 });
  await sleep(150);
  const readBadges = () => p.evaluate(() => {
    const out = {};
    for (const b of document.querySelectorAll('.nav [data-badge]')) {
      const cs = getComputedStyle(b);
      out[b.dataset.badge] = {
        hidden: b.hidden,
        vis: cs.display !== 'none',
        text: b.textContent,
        alert: b.classList.contains('alert'),
      };
    }
    return out;
  });
  const deskBadges = await readBadges();
  await p.setViewportSize({ width: 360, height: 800 });
  await p.evaluate(() => document.getElementById('app').classList.add('collapsed'));
  await p.click('#menu');
  await sleep(250);
  const mobBadges = await readBadges();
  await p.screenshot({ path: path.join(OUT, 'mobile-sidebar-badges.png') });
  await p.evaluate(() => { document.getElementById('app').classList.remove('nav-open', 'collapsed'); });
  const badgesMatch = JSON.stringify(deskBadges) === JSON.stringify(mobBadges)
    && !deskBadges.finance.vis && !mobBadges.finance.vis && !mobBadges.finance.alert
    && !deskBadges.calendar.vis && !mobBadges.calendar.vis
    && mobBadges.finance.text === '' && mobBadges.calendar.text === '';
  check(badgesMatch, 'Sidebar badges hide zero counts identically across desktop & mobile (even when collapsed)', JSON.stringify({ deskBadges, mobBadges }));

  // 9. Focus bar fits cleanly on narrow mobile without overlapping FAB
  await p.evaluate(() => Focus.start({ taskTitle: 'Very long focus task title for mobile test', minutes: 25 }));
  await sleep(150);
  const focusMobChecks = [];
  for (const vp of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
    await p.setViewportSize(vp);
    await sleep(120);
    focusMobChecks.push(await p.evaluate(() => {
      const fb = document.getElementById('focus-bar').getBoundingClientRect();
      const fab = document.getElementById('fab-btn').getBoundingClientRect();
      const vw = window.innerWidth;
      const overlap = fb.right > fab.left + 1 && fb.left < fab.right - 1 && fb.bottom > fab.top + 1 && fb.top < fab.bottom - 1;
      return { vw, overflow: document.documentElement.scrollWidth - vw, leftOk: fb.left >= 0, rightOk: fb.right <= vw + 1, overlap };
    }));
  }
  await p.evaluate(() => Focus.cancel());
  check(focusMobChecks.every(x => x.overflow <= 0 && x.leftOk && x.rightOk && !x.overlap), 'Floating Focus bar fits cleanly inside 320px/390px viewports without overlapping FAB', JSON.stringify(focusMobChecks));

  // 10. All 6 Study OS tabs & Ask my OS fit 390px viewport cleanly with zero horizontal scroll
  await p.setViewportSize({ width: 390, height: 844 });
  await p.evaluate(() => loadDemo());
  await sleep(300);
  const studyMobResults = [];
  await p.goto(APP + '#study');
  await p.waitForSelector('[data-stab]');
  for (const tab of ['focus', 'memory', 'mistakes', 'planner', 'tutor', 'skills']) {
    await p.click(`[data-stab="${tab}"]`);
    await sleep(160);
    const rep = await inspectLayout(p);
    const colWidths = await p.evaluate(() => {
      const dash = document.querySelector('.dash');
      const dw = dash ? dash.getBoundingClientRect().width : 0;
      const kids = dash ? [...dash.children].map(c => Math.round((c.getBoundingClientRect().width / Math.max(1, dw)) * 100)) : [];
      return kids;
    });
    studyMobResults.push({ tab, overflow: rep.docOverflow, fullWidthCols: colWidths.every(pct => pct >= 95) });
  }
  await p.goto(APP + '#ask');
  await p.waitForSelector('#ask-q');
  await sleep(150);
  const askRep = await inspectLayout(p);
  check(
    studyMobResults.every(x => x.overflow <= 0 && x.fullWidthCols) && askRep.docOverflow <= 0,
    'All 6 Study OS tabs and Ask my OS fit 390px mobile width cleanly with full-width cards and zero overflow',
    JSON.stringify({ studyMobResults, askOverflow: askRep.docOverflow })
  );

  check(errs.length === 0, 'No page errors during mobile sweep', errs.join(' | '));

  await browser.close();
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
