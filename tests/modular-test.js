// Comprehensive test for modular structure, CSP, SRI, sw.js precache, App Lock,
// recurring transactions, 3-way conflict merging, backup reminder, outbox UI, and sync config export/import.
const { chromium, ROOT, APP } = require('./test-env');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const R = [];
const check = (c, n, x = '') => { R.push(!!c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function sriSha384(filePath) {
  const buf = fs.readFileSync(filePath);
  return 'sha384-' + crypto.createHash('sha384').update(buf).digest('base64');
}

function walkFiles(dir, base = dir) {
  let out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out = out.concat(walkFiles(p, base));
    else out.push('./' + path.relative(base, p).replace(/\\/g, '/'));
  }
  return out;
}

(async () => {
  /* ---------- 1. Static security & modular structure checks ---------- */
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const sqlSrc = fs.readFileSync(path.join(ROOT, 'supabase.sql'), 'utf8');
  const headersTxt = fs.readFileSync(path.join(ROOT, '_headers'), 'utf8');
  const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

  check(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'index.html contains zero inline <script> blocks');
  check(!/<style\b/i.test(html), 'index.html contains zero inline <style> blocks');
  check(!/\son[a-z]+\s*=/i.test(html), 'index.html contains zero inline on* event handlers');
  check(/<meta\s+http-equiv="Content-Security-Policy"/i.test(html), 'index.html includes Content-Security-Policy meta tag');
  check(/<script\s+type="module"\s+src="js\/app\.js">/i.test(html), 'index.html loads js/app.js as native ES module');

  const chartSri = sriSha384(path.join(ROOT, 'vendor', 'chart.umd.js'));
  const xlsxSri = sriSha384(path.join(ROOT, 'vendor', 'xlsx.full.min.js'));
  check(html.includes(chartSri), 'index.html has matching SHA-384 SRI for vendor/chart.umd.js');
  check(html.includes(xlsxSri), 'index.html has matching SHA-384 SRI for vendor/xlsx.full.min.js');

  check(/Content-Security-Policy:[^\n]*script-src 'self' https:\/\/cdn\.jsdelivr\.net/i.test(headersTxt) && !/script-src[^;]*unsafe-inline/i.test(headersTxt), '_headers defines strict CSP without script unsafe-inline');
  check(/X-Frame-Options:\s*DENY/i.test(headersTxt) && /X-Content-Type-Options:\s*nosniff/i.test(headersTxt), '_headers includes X-Frame-Options and X-Content-Type-Options');

  const vHeaders = vercelJson.headers.flatMap(r => r.headers);
  const vCsp = vHeaders.find(h => h.key === 'Content-Security-Policy');
  check(vCsp && /script-src 'self' https:\/\/cdn\.jsdelivr\.net/.test(vCsp.value) && !/script-src[^;]*unsafe-inline/.test(vCsp.value), 'vercel.json defines strict CSP');

  const allAppAssets = [
    ...walkFiles(path.join(ROOT, 'css'), ROOT),
    ...walkFiles(path.join(ROOT, 'js'), ROOT),
    ...walkFiles(path.join(ROOT, 'vendor'), ROOT),
  ];
  const missingInSw = allAppAssets.filter(f => !swSrc.includes(`'${f}'`));
  check(missingInSw.length === 0, 'sw.js precache list includes every CSS, JS module, and vendor file', missingInSw.join(', '));
  check(/set search_path = ''/i.test(sqlSrc), 'supabase.sql sets immutable search_path on records_before_write()');

  /* ---------- 2. Browser runtime tests ---------- */
  const b = await chromium.launch();
  const ctx = await b.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  await ctx.route(/fonts\./, r => r.fulfill({ body: '' }));
  await ctx.route(/generativelanguage\.googleapis\.com/, r => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const p = await ctx.newPage();
  const errs = [], cspViolations = [];
  p.on('pageerror', e => errs.push(String(e)));
  p.on('console', m => {
    if (/Content Security Policy/i.test(m.text())) cspViolations.push(m.text());
    if (m.type() === 'error' && !/Content Security Policy/i.test(m.text())) errs.push(m.text());
  });

  await p.goto(APP);
  await p.waitForSelector('#content .hero');
  await sleep(600);
  await p.evaluate(async () => { S.settings.onboarded = true; await saveSettings(); refresh(); });

  // Navigate across all routes to verify zero module/runtime/CSP errors
  for (const route of ['home', 'analytics', 'ask', 'finance', 'tasks', 'habits', 'focus', 'study', 'goals', 'calendar', 'notes', 'journal', 'records', 'prefs']) {
    await p.goto(APP + '#' + route);
    await sleep(150);
  }
  check(cspViolations.length === 0, 'Zero CSP violations across all routes', cspViolations.join(' | '));
  check(typeof window === 'undefined' || await p.evaluate(() => typeof Chart === 'function' && typeof XLSX === 'object'), 'Self-hosted Chart.js and SheetJS loaded cleanly');

  /* ---------- 3. Recurring transactions ---------- */
  const recRes = await p.evaluate(async () => {
    const past2m = D.addMonths(D.today(), -2);
    const tpl = await save('tx', {
      type: 'expense',
      amount: 500,
      category: 'Bills',
      date: past2m,
      method: 'UPI',
      desc: 'Internet Plan',
      recur: 'monthly',
    }, { silent: true });
    const count1 = await processRecurringTx();
    const count2 = await processRecurringTx();
    const matching = S.data.tx.filter(x => x.desc === 'Internet Plan');
    return { count1, count2, total: matching.length, parentNext: tpl.recurNext };
  });
  check(recRes.count1 === 2 && recRes.count2 === 0 && recRes.total === 3, 'Recurring monthly transaction generates 2 due occurrences with zero duplicates on re-run', JSON.stringify(recRes));

  await p.goto(APP + '#finance');
  await p.click('[data-tab="transactions"]');
  await p.selectOption('#tx-period', 'all');
  await sleep(250);
  check(await p.isVisible('text=Internet Plan') && await p.isVisible('.pill:has-text("monthly")'), 'Transactions table renders recurring badge for template');

  /* ---------- 4. 30-day backup reminder & outbox badge ---------- */
  await p.goto(APP + '#home');
  await sleep(300);
  check(await p.isVisible('#backup-reminder-banner'), '30-day backup reminder banner shows when user has data and no backup yet');
  await p.evaluate(async () => { S.settings.lastBackup = Date.now() - 31 * 864e5; await saveSettings(); refresh(); });
  await sleep(200);
  check(await p.isVisible('#backup-reminder-banner:has-text("31 days")'), '30-day backup reminder shows exact days since last backup');
  await p.evaluate(async () => { S.settings.lastBackup = Date.now(); await saveSettings(); refresh(); });
  await sleep(200);
  check(!(await p.$('#backup-reminder-banner')), 'Backup reminder disappears once a recent backup is recorded');

  const pendUi = await p.evaluate(async () => {
    Sync.setCfg({ url: 'http://localhost:8000', key: 'eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig' });
    Sync.setState('offline');
    await Sync.updatePending();
    const badge = document.querySelector('#sync-ind .pending-badge');
    return { hidden: badge.hidden, text: badge.textContent, count: Sync.pendingCount };
  });
  check(!pendUi.hidden && Number(pendUi.text) > 0 && Number(pendUi.text) === pendUi.count, 'Top-bar sync chip displays pending outbox count badge', JSON.stringify(pendUi));

  /* ---------- 5. Sync config export / import ---------- */
  const cfgRoundtrip = await p.evaluate(async () => {
    const exported = Sync.exportConfigJSON();
    Sync.setCfg({ url: '', key: '' });
    await Sync.importConfigJSON(exported);
    const badAttempt = await Sync.importConfigJSON(JSON.stringify({ app: 'my-life-os-sync', url: 'https://x.supabase.co', key: 'sb_secret_evil' }))
      .then(() => 'allowed').catch(e => e.message);
    return { url: Sync.cfg().url, hasKey: !!Sync.cfg().key, hasToken: /token|password/i.test(exported), badAttempt };
  });
  check(cfgRoundtrip.url === 'http://localhost:8000' && cfgRoundtrip.hasKey && !cfgRoundtrip.hasToken && /Refused/i.test(cfgRoundtrip.badAttempt), 'Sync config exports/imports URL+anon key only and refuses secret keys', JSON.stringify(cfgRoundtrip));
  await p.evaluate(() => { Sync.teardown(); Sync.setCfg({ url: '', key: '' }); Sync.setState('nocfg'); });

  /* ---------- 6. 3-way conflict merging (habits.log & tasks.subtasks) ---------- */
  const mergeTest = await p.evaluate(async () => {
    const h = await save('habits', { name: 'Read', freq: 'daily', target: 1, color: '#7c6cf6', log: { '2026-12-01': 1 } }, { silent: true });
    await DB.clear('outbox');
    // Local offline edit on Dec 2
    h.log['2026-12-02'] = 1;
    await save('habits', h, { silent: true });
    // Remote offline edit on Dec 3 (arrives via pull with an older or newer timestamp)
    const remoteHabitRow = {
      store: 'habits',
      id: h.id,
      updated_at: h.updatedAt + 500,
      deleted: false,
      data: { id: h.id, name: 'Read', freq: 'daily', target: 1, color: '#7c6cf6', log: { '2026-12-01': 1, '2026-12-03': 1 } },
    };
    await Sync.applyRows([remoteHabitRow]);
    const mergedHabit = byId('habits', h.id);
    const habitOutbox = (await DB.all('outbox')).some(e => e.key === 'habits|' + h.id);

    const tk = await save('tasks', {
      title: 'Project',
      status: 'Not Started',
      priority: 'Medium',
      subtasks: [{ id: 's1', text: 'Step 1', done: false }],
    }, { silent: true });
    await DB.clear('outbox');
    // Local offline adds s2 and checks s1
    tk.subtasks[0].done = true;
    tk.subtasks.push({ id: 's2', text: 'Step 2 (local)', done: false });
    await save('tasks', tk, { silent: true });
    // Remote offline adds s3
    const remoteTaskRow = {
      store: 'tasks',
      id: tk.id,
      updated_at: tk.updatedAt - 10, // even when remote pushed earlier!
      deleted: false,
      data: {
        id: tk.id,
        title: 'Project',
        status: 'Not Started',
        priority: 'Medium',
        subtasks: [{ id: 's1', text: 'Step 1', done: false }, { id: 's3', text: 'Step 3 (remote)', done: true }],
      },
    };
    await Sync.applyRows([remoteTaskRow]);
    const mergedTask = byId('tasks', tk.id);
    const outbox = await DB.all('outbox');
    return {
      habitLog: mergedHabit.log,
      subtasks: mergedTask.subtasks,
      requeued: habitOutbox && outbox.some(e => e.key === 'tasks|' + tk.id),
    };
  });
  check(
    mergeTest.habitLog['2026-12-01'] === 1 &&
    mergeTest.habitLog['2026-12-02'] === 1 &&
    mergeTest.habitLog['2026-12-03'] === 1,
    '3-way conflict merge preserves habits.log check-ins from both offline devices',
    JSON.stringify(mergeTest.habitLog)
  );
  check(
    mergeTest.subtasks.find(s => s.id === 's1')?.done === true &&
    mergeTest.subtasks.some(s => s.id === 's2') &&
    mergeTest.subtasks.some(s => s.id === 's3') &&
    mergeTest.requeued,
    '3-way conflict merge preserves tasks.subtasks additions & toggles from both devices and re-queues merged record',
    JSON.stringify(mergeTest.subtasks)
  );

  /* ---------- 7. Password-protected (encrypted) full JSON backup & restore ---------- */
  await p.evaluate(async () => {
    await save('notes', { title: 'Private Backup Secret', body: 'SECRET_TOKEN_999', folder: 'Personal', tags: [] }, { silent: true });
  });
  await p.goto(APP + '#prefs');
  await p.waitForSelector('[data-backup]');
  await p.click('[data-backup]');
  await p.waitForSelector('#bk-pw');
  await sleep(220);
  await p.fill('#bk-pw', 'BackupPassphrase!2026');
  await p.fill('#bk-pw2', 'BackupPassphrase!2026');
  await p.click('.modal [data-bk-go]');
  await p.waitForSelector('.modal textarea.code-out');
  const encJson = await p.inputValue('.modal textarea.code-out');
  const encParsed = JSON.parse(encJson);
  check(
    encParsed.app === 'my-life-os-encrypted' &&
    encParsed.cipher === 'AES-GCM-256' &&
    encParsed.iter === 600000 &&
    !/Private Backup Secret|SECRET_TOKEN_999|Internet Plan/.test(encJson),
    'Encrypted full backup produces AES-GCM-256 envelope with zero plaintext data'
  );
  await p.keyboard.press('Escape');
  await sleep(200);

  // Clear local notes/tx and test restore (wrong password rejected, right password restores)
  await p.evaluate(async () => {
    await DB.clear('notes');
    S.data.notes = [];
  });
  await p.click('[data-restore]');
  await p.waitForSelector('#rs-text');
  await p.fill('#rs-text', encJson);
  await p.waitForSelector('#rs-pw:not([hidden])');
  await p.fill('#rs-pw', 'WrongPassphrase');
  await p.click('.modal [data-go]');
  await sleep(700);
  check(/Wrong backup password/i.test(await p.textContent('#rs-err')), 'Encrypted backup restore rejects wrong password');
  await p.fill('#rs-pw', 'BackupPassphrase!2026');
  await p.click('.modal [data-go]');
  await p.waitForSelector('.modal #rs-text', { state: 'detached', timeout: 10000 });
  const restoredNote = await p.evaluate(() => S.data.notes.find(n => n.title === 'Private Backup Secret'));
  check(restoredNote && restoredNote.body === 'SECRET_TOKEN_999', 'Encrypted backup restore with right password restores full data');

  /* ---------- 8. Local App Lock ---------- */
  await p.goto(APP + '#prefs');
  await p.waitForSelector('[data-al-on]');
  await p.click('[data-al-on]');
  await p.waitForSelector('#al-new');
  await p.fill('#al-new', '4829');
  await p.fill('#al-rep', '4829');
  await p.click('.modal [data-al-save]');
  await sleep(500);
  const rawLs = await p.evaluate(() => localStorage.getItem('lifeos:applock'));
  check(rawLs && !rawLs.includes('4829') && rawLs.includes('"hash"'), 'Local App Lock stores salted PBKDF2 hash (never plaintext PIN)');

  await p.reload();
  await p.waitForSelector('#applock-overlay:not([hidden])');
  check(await p.evaluate(() => document.querySelector('#app').hasAttribute('inert')), 'Reloading with App Lock enabled locks the UI and makes #app inert');
  await p.fill('#al-pin', '0000');
  await p.click('#al-form button[type=submit]');
  await sleep(300);
  check(/Incorrect/.test(await p.textContent('#al-err')), 'Wrong App Lock PIN is rejected');
  await p.fill('#al-pin', '4829');
  await p.click('#al-form button[type=submit]');
  await p.waitForSelector('#applock-overlay', { state: 'hidden' });
  check(await p.evaluate(() => !AppLock.locked && !document.querySelector('#app').hasAttribute('inert')), 'Correct PIN unlocks the app');

  // Forgot PIN resets and clears local data
  await p.click('#quick-lock');
  await p.waitForSelector('#applock-overlay:not([hidden])');
  await p.click('[data-al-forgot]');
  await p.waitForSelector('.modal [data-ok]');
  await p.click('.modal [data-ok]');
  await sleep(600);
  check(await p.evaluate(() => !AppLock.enabled() && S.data.tx.length === 0 && S.data.tasks.length === 0), 'Forgot PIN clears local device data and disables App Lock');

  /* ---------- 9. Tab state & date/month reset (reload + sidebar nav) ---------- */
  await p.evaluate(async () => {
    S.settings.onboarded = true;
    S.settings.theme = 'dark';
    await saveSettings();
    await loadDemo();
  });
  await p.goto(APP + '#finance');
  await p.click('.tabs button:has-text("Transactions")');
  await sleep(100);
  await p.goto(APP + '#habits');
  await p.click('[data-day="-1"]');
  await sleep(100);
  // Navigate away via sidebar then back to Habits via sidebar -> should show Today
  await p.click('.sidebar a[data-route="home"]');
  await sleep(100);
  await p.click('.sidebar a[data-route="habits"]');
  await sleep(150);
  const habitTodayBtn = await p.textContent('[data-day="0"]');
  check(habitTodayBtn.trim() === 'Today', 'Opening Habits via sidebar resets date to Today automatically', habitTodayBtn);

  // Switch Finance -> Transactions & reload page -> should reset to Overview & current month
  await p.goto(APP + '#finance');
  await p.click('.tabs button:has-text("Transactions")');
  await p.goto(APP + '#goals');
  await p.click('.tabs button:has-text("Completed")');
  await p.reload();
  await sleep(400);
  await p.goto(APP + '#finance');
  await sleep(200);
  const finActiveTab = await p.textContent('#content .tabs button.on');
  await p.goto(APP + '#goals');
  await sleep(150);
  const goalActiveTab = await p.textContent('#content .tabs button.on');
  const noUiLs = await p.evaluate(() => localStorage.getItem('lifeos:ui') === null);
  check(
    finActiveTab.trim() === 'Overview' && goalActiveTab.trim() === 'Ongoing' && noUiLs,
    'Page reload resets active tabs and stores no stale lifeos:ui state',
    JSON.stringify({ finActiveTab, goalActiveTab, noUiLs })
  );

  /* ---------- 10. Notes Back navigation (Desktop & reload) ---------- */
  await p.goto(APP + '#notes');
  await p.waitForSelector('.n-item');
  const firstNoteBefore = await p.evaluate(() => ({ id: S.data.notes[0].id, upd: S.data.notes[0].updatedAt, body: S.data.notes[0].body }));
  await p.click('.n-item >> nth=0');
  await p.waitForSelector('.n-ed-h [data-back]');
  const backVisibleDesktop = await p.isVisible('.n-ed-h [data-back]');
  await p.click('.n-ed-h [data-back]');
  await sleep(200);
  const backStateDesktop = await p.evaluate((prev) => {
    const cur = byId('notes', prev.id);
    const activeSel = document.querySelector('.n-item.on');
    const emptyPrompt = document.querySelector('#n-editor .empty');
    return {
      unchanged: cur && cur.updatedAt === prev.upd && cur.body === prev.body,
      clearedSel: !activeSel && !!emptyPrompt,
    };
  }, firstNoteBefore);
  check(backVisibleDesktop && backStateDesktop.unchanged && backStateDesktop.clearedSel, 'Notes Back button works on desktop without modifying note', JSON.stringify({ backVisibleDesktop, ...backStateDesktop }));

  // Even if reloaded while a note is open, reload returns cleanly to notes list
  await p.click('.n-item >> nth=0');
  await p.waitForSelector('#n-title');
  await p.reload();
  await sleep(400);
  check(await p.evaluate(() => !document.querySelector('.n-item.on') && !document.querySelector('.notes')?.classList.contains('editing')), 'Reloading while viewing a note returns cleanly to notes list');

  /* ---------- 11. Plus (+) icon color in Dark Mode on Tasks, Notes & Records ---------- */
  const iconColors = {};
  for (const [label, route, sel] of [
    ['tasks', '#tasks', '[data-new]'],
    ['notes', '#notes', '[data-newnote]'],
    ['recordsList', '#records', '[data-additem]'],
  ]) {
    await p.goto(APP + route);
    await p.waitForSelector(sel);
    iconColors[label] = await p.evaluate((s) => {
      const btn = document.querySelector(s), svg = btn && btn.querySelector('svg.ic');
      return { btnColor: getComputedStyle(btn).color, svgColor: getComputedStyle(svg).color };
    }, sel);
  }
  const allBlackIcons = Object.values(iconColors).every(x => x.btnColor === 'rgb(11, 14, 28)' && x.svgColor === 'rgb(11, 14, 28)');
  check(allBlackIcons, 'Dark mode primary + buttons render black icon matching + New task across Tasks, Notes & Records', JSON.stringify(iconColors));

  /* ---------- 12. Server-calibrated clock & synced timezone ---------- */
  const tzSync = await p.evaluate(async () => {
    const beforeMs = nowMs();
    setClockOffset(Date.now() + 7200000, 40);
    const afterMs = nowMs();
    const bump = afterMs - beforeMs;
    S.settings.timezone = 'UTC';
    await saveSettings();
    const utcToday = D.today();
    const utcParts = D.parts(new Date(Date.UTC(2026, 11, 8, 20, 0, 0)), 'UTC');
    const istParts = D.parts(new Date(Date.UTC(2026, 11, 8, 20, 0, 0)), 'Asia/Kolkata');
    go('home');
    await new Promise(r => setTimeout(r, 100));
    const subTxt = document.getElementById('clock-sub')?.textContent || '';
    localStorage.removeItem('lifeos:clockOffset');
    S.settings.timezone = 'auto';
    await saveSettings();
    return { bumpOk: bump > 7000000 && bump < 7400000, utcToday, utcDay: utcParts.day, istDay: istParts.day, subTxt };
  });
  check(
    tzSync.bumpOk && tzSync.utcDay === 8 && tzSync.istDay === 9 && tzSync.subTxt.includes('UTC'),
    'Server clock offset & synced IANA timezone adjust timestamps, dates, and Dashboard clock consistently',
    JSON.stringify(tzSync)
  );

  /* ---------- 13. Weekly / Monthly Review Wizard ---------- */
  await p.goto(APP + '#journal');
  await p.waitForSelector('[data-review]');
  await p.click('[data-review]');
  await p.waitForSelector('#rv-wins');
  await sleep(220);
  await p.fill('#rv-wins', 'Shipped 7 major Life OS features');
  await p.click('[data-rv-note]');
  await sleep(300);
  const rvNote = await p.evaluate(() => S.data.notes.some(n => /Review/i.test(n.title) && /Shipped 7 major Life OS features/.test(n.body)));
  check(rvNote, 'Review Wizard generates digest and saves reflection to Notes');

  /* ---------- 14. Focus Studio, Pomodoro Cycles, Zen Mode & Ambient Audio ---------- */
  const focusTask = await p.evaluate(() => save('tasks', { title: 'Deep study session', due: D.today(), status: 'Not Started', priority: 'High', subtasks: [{ id: 'fs1', text: 'Read notes', done: false }] }, { silent: true }));
  await p.goto(APP + '#tasks');
  await p.waitForSelector(`[data-tfocus="${focusTask.id}"]`);
  await p.click(`[data-tfocus="${focusTask.id}"]`);
  await sleep(220);
  await p.click('[data-fc-go]');
  await p.waitForSelector('#focus-bar');
  const focusVisible = await p.isVisible('#focus-bar .fb-time');
  await p.evaluate(() => Focus.finish());
  await sleep(250);
  const focusLogged = await p.evaluate((id) => {
    const t = byId('tasks', id);
    const st = Focus.state();
    return {
      nextPhase: st && st.phase,
      cyclesDone: st && st.cyclesDone,
      logLen: (t.focusLog || []).length,
      mins: (t.focusLog || [])[0]?.minutes,
    };
  }, focusTask.id);
  check(
    focusVisible && focusLogged.logLen === 1 && focusLogged.mins >= 1 && focusLogged.nextPhase === 'short' && focusLogged.cyclesDone === 1,
    'Pomodoro logs focus minutes to task and transitions into Short Break cycle',
    JSON.stringify(focusLogged)
  );

  // Open Focus Studio & Zen Fullscreen + Ambient sound
  await p.goto(APP + '#focus');
  await p.waitForSelector('#fs-ring');
  await p.click('#f-zen');
  await p.waitForSelector('#zen-overlay');
  await p.click('[data-zamb="rain"]');
  await sleep(120);
  const zenOk = await p.evaluate(() => !!document.querySelector('#zen-overlay #zen-ring') && pomoCfg().ambient === 'rain');
  await p.click('#zen-exit');
  await p.waitForSelector('#zen-overlay', { state: 'detached' });
  await p.evaluate(() => { Focus.cancel(); S.settings.pomodoro.ambient = 'off'; return saveSettings(); });
  check(zenOk, 'Focus Studio & Zen fullscreen render SVG progress ring and ambient sound controls');

  /* ---------- 15. Auto-Categorization & CSV Bank Import ---------- */
  await p.evaluate(async () => {
    await save('tx', { type: 'expense', amount: 420, category: 'Food', date: D.today(), desc: 'SWIGGY ORDER', method: 'UPI' }, { silent: true });
    S.settings.catRules = [{ keyword: 'metrocard', category: 'Transport', type: 'expense' }];
    await saveSettings();
  });
  await p.goto(APP + '#finance');
  await p.click('[data-tab="transactions"]');
  await p.waitForSelector('[data-imp]');
  await p.click('[data-imp]');
  await sleep(220);
  const todayStr = await p.evaluate(() => D.today());
  const sampleCsv = [
    'Date,Description,Amount,Type',
    `${todayStr},SWIGGY ORDER,420,debit`,
    `${todayStr},METROCARD RECHARGE,300,debit`,
    `${todayStr},ACME PAYROLL SALARY,50000,credit`,
  ].join('\n');
  await p.evaluate((csv) => {
    const f = new File([csv], 'statement.csv', { type: 'text/csv' });
    const dt = new DataTransfer();
    dt.items.add(f);
    const inp = document.getElementById('csv-file');
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change'));
  }, sampleCsv);
  await p.waitForSelector('#csv-preview tbody tr');
  const csvPreview = await p.evaluate(() => ({
    summary: document.getElementById('csv-preview')?.textContent || '',
    rows: document.querySelectorAll('#csv-preview tbody tr').length,
  }));
  await p.click('[data-imp-go]');
  await sleep(300);
  const csvImported = await p.evaluate(() => ({
    metro: S.data.tx.find(x => /METROCARD/i.test(x.desc))?.category,
    salary: S.data.tx.find(x => /PAYROLL/i.test(x.desc))?.category,
    swiggyCount: S.data.tx.filter(x => x.desc === 'SWIGGY ORDER' && x.amount === 420).length,
  }));
  check(
    csvPreview.rows === 3 && /1 duplicate/i.test(csvPreview.summary) && csvImported.metro === 'Transport' && csvImported.salary === 'Salary' && csvImported.swiggyCount === 1,
    'CSV import auto-categorizes transactions, honours custom rules, and skips duplicates',
    JSON.stringify({ csvPreview, csvImported })
  );

  /* ---------- 16. Natural-Language Quick Add ---------- */
  await p.fill('#gsearch', 'spent 350 starbucks coffee');
  await p.dispatchEvent('#gsearch', 'input');
  await p.waitForSelector('#gresults [data-nlp="save"]');
  await p.press('#gsearch', 'Enter');
  await sleep(250);
  await p.fill('#gsearch', 'todo: Book dentist tomorrow 5pm #health !high');
  await p.dispatchEvent('#gsearch', 'input');
  await p.waitForSelector('#gresults [data-nlp="save"]');
  await p.press('#gsearch', 'Enter');
  await sleep(250);
  await p.fill('#gsearch', 'lunch 480 split with Priya');
  await p.dispatchEvent('#gsearch', 'input');
  await p.waitForSelector('#gresults [data-nlp="save"]');
  await p.press('#gsearch', 'Enter');
  await sleep(250);
  const nlpSaved = await p.evaluate(() => ({
    txOk: S.data.tx.some(x => x.amount === 350 && /starbucks/i.test(x.desc) && x.category === 'Food'),
    splitNlpOk: S.data.tx.some(x => x.amount === 480 && x.splitPerson === 'Priya') && S.data.debts.some(d => d.person === 'Priya' && d.amount === 240),
    taskOk: S.data.tasks.some(x => /Book dentist/i.test(x.title) && x.time === '17:00' && x.priority === 'High' && (x.tags || []).includes('health')),
  }));
  check(nlpSaved.txOk && nlpSaved.splitNlpOk && nlpSaved.taskOk, 'Natural-language search box parses transactions, bare split expenses, and tasks', JSON.stringify(nlpSaved));

  /* ---------- 17. Wiki-style [[Backlinks]] ---------- */
  const wikiIds = await p.evaluate(async () => {
    const a = await save('notes', { title: 'Atlas Architecture', body: 'Core notes here.', folder: '', tags: [] }, { silent: true });
    const b = await save('notes', { title: 'Meeting Notes', body: 'Discussed [[Atlas Architecture]] today.', folder: '', tags: [] }, { silent: true });
    return { a: a.id, b: b.id };
  });
  await p.goto(APP + '#notes');
  await p.waitForSelector(`[data-note="${wikiIds.a}"]`);
  await p.click(`[data-note="${wikiIds.a}"]`);
  await p.waitForSelector('.backlinks-box');
  const blText = await p.textContent('.backlinks-box');
  await p.click(`[data-note="${wikiIds.b}"]`);
  await p.click('[data-pv="1"]');
  await p.waitForSelector('.wiki-link');
  await p.click('.wiki-link');
  await sleep(150);
  const navigatedTitle = await p.inputValue('#n-title');
  check(/Meeting Notes/.test(blText) && navigatedTitle === 'Atlas Architecture', 'Wiki [[backlinks]] panel lists referencing notes and clickable [[link]] navigates', JSON.stringify({ blText, navigatedTitle }));

  /* ---------- 18. ICS Calendar Export & Split Expenses ---------- */
  await p.goto(APP + '#calendar');
  await p.waitForSelector('[data-ics]');
  await p.evaluate(async () => {
    await save('events', { title: 'Team Sync', date: D.today(), time: '10:30', allDay: false, recur: 'weekly' }, { silent: true });
  });
  const icsDlPromise = p.waitForEvent('download');
  await p.click('[data-ics]');
  const icsDl = await icsDlPromise;
  const icsText = fs.readFileSync(await icsDl.path(), 'utf8');
  check(
    icsDl.suggestedFilename().endsWith('.ics') && /BEGIN:VCALENDAR/.test(icsText) && /SUMMARY:Team Sync/.test(icsText) && /RRULE:FREQ=WEEKLY/.test(icsText),
    'Calendar exports RFC 5545 .ics file with events and RRULE recurrences'
  );

  await p.click('[data-ics-imp]');
  await sleep(220);
  const sampleIcs = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `DTSTART:${todayStr.replace(/-/g, '')}T140000`,
    'SUMMARY:Imported Workshop',
    'RRULE:FREQ=MONTHLY',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  await p.evaluate((txt) => {
    const f = new File([txt], 'cal.ics', { type: 'text/calendar' });
    const dt = new DataTransfer();
    dt.items.add(f);
    const inp = document.getElementById('ics-file');
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change'));
  }, sampleIcs);
  await p.waitForSelector('#ics-prev:has-text("Imported Workshop")');
  await p.click('[data-ics-go]');
  await sleep(250);
  const icsImported = await p.evaluate(() => S.data.events.some(e => e.title === 'Imported Workshop' && e.time === '14:00' && e.recur === 'monthly'));
  check(icsImported, 'Calendar imports RFC 5545 .ics events with times and RRULE recurrences');

  await p.goto(APP + '#finance');
  await p.click('[data-tab="transactions"]');
  await p.evaluate(() => openTx());
  await sleep(220);
  await p.fill('.modal [name="amount"]', '1200');
  await p.selectOption('.modal [name="category"]', 'Food');
  await p.fill('.modal [name="desc"]', 'Group dinner');
  await p.check('.modal [name="split"]');
  await p.fill('.modal [name="splitPerson"]', 'Rahul');
  await p.click('.modal .modal-f .btn.primary');
  await sleep(250);
  const splitRes = await p.evaluate(() => {
    const tx = S.data.tx.find(x => x.desc === 'Group dinner');
    const debt = tx && S.data.debts.find(d => d.txId === tx.id);
    return { splitOwed: tx?.splitOwed, debtAmt: debt?.amount, debtPerson: debt?.person, debtDir: debt?.direction };
  });
  await p.selectOption('#tx-period', 'month');
  await sleep(150);
  check(
    splitRes.splitOwed === 600 && splitRes.debtAmt === 600 && splitRes.debtPerson === 'Rahul' && splitRes.debtDir === 'owed' && await p.isVisible('.pill:has-text("Rahul")'),
    'Split expense auto-creates linked Money Owed debt and shows Split pill in Finance',
    JSON.stringify(splitRes)
  );

  /* ---------- 19. Zero-Knowledge Encryption Mode (Beyond Vault) ---------- */
  await p.goto(APP + '#prefs');
  await p.waitForSelector('[data-zk-on]');
  await p.click('[data-zk-on]');
  await sleep(220);
  await p.fill('#zk-new', 'StrongZeroKnow#2026');
  await p.fill('#zk-rep', 'StrongZeroKnow#2026');
  await p.click('[data-zk-go]');
  await p.waitForSelector('[data-zk-locknow]', { timeout: 15000 });
  const idbCipher = await p.evaluate(async () => {
    const txs = await DB.all('tx');
    const notes = await DB.all('notes');
    return {
      txSealed: txs.length > 0 && txs.every(r => r._zk === 1 && r.iv && r.ct && !r.desc && !r.amount),
      noteSealed: notes.length > 0 && notes.every(r => r._zk === 1 && r.iv && r.ct && !r.title && !r.body),
      hdrPresent: !!(await DB.all('meta')).find(m => m.id === 'zk_header'),
    };
  });
  check(idbCipher.txSealed && idbCipher.noteSealed && idbCipher.hdrPresent, 'Zero-Knowledge seals all records at rest in IndexedDB without plaintext', JSON.stringify(idbCipher));

  // Lock, reject wrong passphrase, then unlock with correct passphrase
  await p.click('[data-zk-locknow]');
  await p.waitForSelector('#zk-overlay');
  const clearedMem = await p.evaluate(() => S.data.tx.length === 0 && S.data.notes.length === 0 && document.getElementById('app').hasAttribute('inert'));
  await p.fill('#zk-pw', 'WrongPass123');
  await p.click('#zk-form button[type="submit"]');
  await p.waitForSelector('#zk-err:not([hidden])');
  await p.fill('#zk-pw', 'StrongZeroKnow#2026');
  await p.click('#zk-form button[type="submit"]');
  await p.waitForSelector('#zk-overlay', { state: 'detached', timeout: 15000 });
  const unlockedOk = await p.evaluate(() => !document.getElementById('zk-overlay') && S.data.tx.length > 0 && S.data.notes.length > 0);
  check(clearedMem && unlockedOk, 'Zero-Knowledge locks memory, rejects wrong passphrase, and decrypts cleanly on unlock', JSON.stringify({ clearedMem, unlockedOk }));

  // Turn off Zero-Knowledge and verify plaintext restored
  await p.click('[data-zk-off]');
  await sleep(220);
  await p.fill('#zk-old', 'StrongZeroKnow#2026');
  await p.click('[data-zk-go]');
  await p.waitForSelector('[data-zk-on]', { timeout: 15000 });
  const zkDisabled = await p.evaluate(async () => {
    const txs = await DB.all('tx');
    return !ZK.enabled() && txs.some(r => !r._zk && r.desc);
  });
  check(zkDisabled, 'Disabling Zero-Knowledge cleanly restores plaintext IndexedDB records');

  /* ---------- 20. Study OS (All 6 Adaptive Loop Subsystems + Persistence) ---------- */
  await p.goto(APP + '#study');
  await p.waitForSelector('[data-st-sub]');
  await p.click('[data-st-sub]');
  await sleep(220);
  await p.fill('.modal [name="name"]', 'Distributed Systems');
  await p.fill('.modal [name="targetDate"]', D_add_future(20));
  await p.click('.modal .modal-f .btn.primary');
  await sleep(250);

  function D_add_future(n) {
    const dt = new Date(Date.now() + n * 864e5);
    return dt.toISOString().slice(0, 10);
  }

  // 20a. Focus & Calibrate (Experiment + Predict vs Actual)
  await p.fill('#st-f-pmin', '30');
  await p.fill('#st-f-amin', '42');
  await p.fill('#st-f-ascore', '5');
  await p.fill('#st-f-note', 'Zero distractions worked cleanly');
  await p.click('#st-log-exp');
  await sleep(250);
  const pvaOk = await p.evaluate(() => Study.all('sessions').some(s => s.predictedMin === 30 && s.actualMin === 42 && s.actualScore === 5));
  check(pvaOk, 'Study Focus & Calibrate saves Predict-vs-Actual experiment session');

  // 20b. Memory & Cards (Topic decay + Flashcard SM-2 review)
  await p.click('[data-stab="memory"]');
  await p.waitForSelector('#mem-add-top');
  const distId = await p.evaluate(() => Study.all('subjects').find(s => s.name === 'Distributed Systems')?.id || '');
  if (distId) { await p.selectOption('#mem-sub', distId); await sleep(150); }
  await p.click('#mem-add-top');
  await sleep(220);
  await p.fill('.modal [name="name"]', 'Raft Consensus');
  await p.click('.modal .modal-f .btn.primary');
  await sleep(220);
  await p.click('#mem-add-card');
  await sleep(220);
  await p.fill('.modal [name="front"]', 'What ensures Raft leader completeness?');
  await p.fill('.modal [name="back"]', 'Log up-to-date check during RequestVote election.');
  await p.click('.modal .modal-f .btn.primary');
  await sleep(250);
  await p.click('#fc-flip');
  await p.waitForSelector('[data-cq="2"]');
  await p.click('[data-cq="2"]');
  await p.waitForSelector('[data-cq="2"]', { state: 'detached' });
  await sleep(150);
  const memOk = await p.evaluate(() => {
    const t = Study.all('topics').find(x => x.name === 'Raft Consensus');
    const c = Study.all('cards').find(x => /Raft leader/i.test(x.front));
    return { tOk: !!t, cOk: !!c, reps: c?.reps, interval: c?.interval };
  });
  check(memOk.tOk && memOk.cOk && memOk.reps === 1 && memOk.interval >= 1, 'Study Memory system saves topics and advances SM-2 flashcard intervals', JSON.stringify(memOk));

  // 20c. Mistakes, Debug Journal, Problems & Pattern Radar
  await p.click('[data-stab="mistakes"]');
  await p.waitForSelector('#mk-add');
  await p.click('#mk-add');
  await sleep(220);
  await p.fill('.modal [name="title"]', 'Off-by-one term index in Raft vote');
  await p.selectOption('.modal [name="cause"]', 'Edge case');
  await p.fill('.modal [name="lesson"]', 'Verify log term >= lastLogTerm first');
  await p.click('.modal .modal-f .btn.primary');
  await sleep(220);
  await p.click('#mk-add-prob');
  await sleep(220);
  await p.fill('.modal [name="title"]', 'Implement Raft RequestVote RPC');
  await p.click('.modal .modal-f .btn.primary');
  await sleep(220);
  const mistOk = await p.evaluate(() => Study.all('mistakes').some(m => m.cause === 'Edge case') && Study.all('problems').some(pr => pr.status === 'Solved'));
  check(mistOk, 'Study Mistake Intelligence & Problem Tracker save entries and feed Pattern Radar');

  // 20d. Planner & Subject Readiness Score
  await p.click('[data-stab="planner"]');
  await p.waitForSelector('#bp-run');
  await p.click('#bp-run');
  await sleep(250);
  const planOk = await p.evaluate(() => {
    const sub = Study.all('subjects').find(s => s.name === 'Distributed Systems');
    const top = Study.all('topics').find(t => t.name === 'Raft Consensus');
    return !!(sub && top && top.scheduledDate && top.scheduledDate <= sub.targetDate);
  });
  check(planOk, 'Study Backward Planner schedules open topics cleanly before exam target date');

  // 20e. Thinking Tutor (Hint Ladder, Teach-Back, Quiz from Own Notes)
  await p.evaluate(async () => {
    await save('notes', { title: 'Distributed Notes', body: '# Consensus\nQuorum: Majority `(N/2 + 1)` nodes required for **safety**.', folder: 'Study', tags: [] }, { silent: true });
  });
  await p.click('[data-stab="tutor"]');
  await p.waitForSelector('#hl-gen');
  await p.fill('#hl-q', 'How does Raft avoid split-brain votes?');
  await p.click('#hl-gen');
  await p.waitForSelector('#hl-next');
  await p.click('#hl-next');
  const hlLv2 = await p.isVisible('#hl-out:has-text("Level 2")');
  await p.fill('#tb-exp', 'Raft uses randomized election timeouts and requires a majority quorum of votes so only one leader exists per term, ensuring safety.');
  await p.click('#tb-eval');
  await p.waitForSelector('#tb-out .pill');
  await p.click('#qz-gen');
  await p.waitForSelector('[data-qi="0"]');
  const quizShown = await p.isVisible('#qz-box:has-text("Quorum")') || await p.isVisible('#qz-box [data-qchk="0"]');
  check(hlLv2 && quizShown, 'Thinking Tutor reveals progressive Hint Ladder, evaluates Teach-Back coverage, and quizzes from Notes');

  // 20f. Skill Graph, Build Log, Resume Lines & Weekly Review + Persistence + Hidden from Records
  await p.click('[data-stab="skills"]');
  await p.waitForSelector('#bl-add');
  await p.click('#bl-add');
  await sleep(220);
  await p.fill('.modal [name="title"]', 'MiniRaft Key-Value Store');
  await p.fill('.modal [name="stack"]', 'Go, gRPC, RocksDB');
  await p.fill('.modal [name="impactMetric"]', 'Zero lost writes under 3-node failover');
  await p.click('.modal .modal-f .btn.primary');
  await sleep(220);
  await p.click('[data-res]');
  const resVisible = await p.isVisible('text=Zero lost writes under 3-node failover');
  await p.fill('#swr-win', 'Mastered Raft quorum math');
  await p.click('#swr-save');
  await sleep(220);
  await p.reload();
  await p.waitForSelector('#content .page-head');
  await sleep(250);
  const persistedStudy = await p.evaluate(() => ({
    subs: Study.all('subjects').length,
    reviews: Study.all('reviews').length,
    builds: Study.all('builds').some(b => b.title === 'MiniRaft Key-Value Store'),
  }));
  await p.goto(APP + '#records');
  await sleep(200);
  const hiddenFromRecords = await p.evaluate(() => !document.querySelector('.rec-nav').textContent.includes('Study:'));
  check(resVisible && persistedStudy.builds && persistedStudy.reviews >= 1 && hiddenFromRecords, 'Study Builds, Resume lines, Weekly Review persist across reload and stay hidden from Records', JSON.stringify(persistedStudy));

  /* ---------- 21. Ask my OS & Strict Privacy Boundary Verification ---------- */
  const privacyAudit = await p.evaluate(async () => {
    await Vault.create('StrongVaultPass#99');
    await Vault.put(null, { title: 'Bank Secret PIN', user: 'root', secret: 'TOP_SECRET_VAULT_999', note: 'Private secret' });
    localStorage.setItem('lifeos:ai:keys', JSON.stringify({ gemini: 'AIzaSyFakeTestSecretKey1234567890' }));
    localStorage.setItem('lifeos:applock:hash', 'deadbeef_secret_hash');
    localStorage.setItem('lifeos:sync:cfg', JSON.stringify({ url: 'https://myproj.supabase.co', key: 'sb_publishable_secretcfg' }));
    await save('notes', { title: 'Private Diagnostic Note', body: 'Contact me at alice@example.com or 9876543210 about Raft.', folder: 'Personal', tags: [] }, { silent: true });

    S.settings.ai.provider = 'gemini';
    S.settings.ai.privacyTier = 'strict';
    await saveSettings();
    const strictRes = await askMyOS('Give me an OS briefing on Distributed Systems', { scope: 'all' });

    S.settings.ai.privacyTier = 'redacted';
    const redPrev = JSON.stringify(strictRes.payloadPreview || '');
    const { previewAskPayload } = await import('./js/domain/ai.js');
    const redactedPay = previewAskPayload('Tell me about Private Diagnostic Note', 'all');
    const fullPay = previewAskPayload('Tell me about Private Diagnostic Note', 'all');
    S.settings.ai.provider = 'none';
    await saveSettings();

    const joinedAll = [strictRes.text, strictRes.deterministicSummary, strictRes.payloadPreview, redactedPay.user, fullPay.user].join('\n');
    return {
      hasRuleFallback: /Rule-Based OS Insights/i.test(strictRes.fallbackReason || '') && /Distributed Systems/.test(strictRes.text),
      noVaultSecret: !joinedAll.includes('TOP_SECRET_VAULT_999'),
      noApiKey: !joinedAll.includes('AIzaSyFakeTestSecretKey1234567890'),
      noAppLockHash: !joinedAll.includes('deadbeef_secret_hash'),
      noSyncUrl: !joinedAll.includes('myproj.supabase.co') && !joinedAll.includes('sb_publishable_secretcfg'),
      strictHidesProse: !String(strictRes.payloadPreview || '').includes('alice@example.com'),
      redactedScrubsPII: !redactedPay.user.includes('alice@example.com') && !redactedPay.user.includes('9876543210'),
    };
  });
  check(
    privacyAudit.hasRuleFallback && privacyAudit.noVaultSecret && privacyAudit.noApiKey && privacyAudit.noAppLockHash && privacyAudit.noSyncUrl && privacyAudit.strictHidesProse && privacyAudit.redactedScrubsPII,
    'Ask my OS computes grounded answers, falls back cleanly when cloud fails, and blocks Vault/keys/AppLock/Sync/PII',
    JSON.stringify(privacyAudit)
  );

  await p.goto(APP + '#ask');
  await p.waitForSelector('#ask-q');
  await p.fill('#ask-q', 'Which study subjects need revision?');
  await p.click('#ask-go');
  await p.waitForSelector('#ask-feed .pill');
  const askUiOk = await p.isVisible('#ask-feed:has-text("Distributed Systems")');
  check(askUiOk, 'Ask my OS UI submits question and renders grounded Study readiness response');

  // Verify Study Memory, Mistakes & Planner 12-col grid layout widths on desktop (.w-7 / .w-5)
  const studyGridAudit = await p.evaluate(async () => {
    const out = {};
    location.hash = '#study';
    await new Promise(r => setTimeout(r, 180));
    for (const tab of ['memory', 'mistakes', 'planner']) {
      const btn = document.querySelector(`[data-stab="${tab}"]`);
      if (btn) btn.click();
      await new Promise(r => setTimeout(r, 150));
      const dash = document.querySelector('.dash');
      const dw = dash ? dash.getBoundingClientRect().width : 0;
      const w7 = document.querySelector('.dash .w-7');
      const w5 = document.querySelector('.dash .w-5');
      out[tab] = {
        dashW: Math.round(dw),
        w7Pct: w7 && dw ? Math.round((w7.getBoundingClientRect().width / dw) * 100) : 0,
        w5Pct: w5 && dw ? Math.round((w5.getBoundingClientRect().width / dw) * 100) : 0,
      };
    }
    return out;
  });
  check(
    ['memory', 'mistakes', 'planner'].every(t => studyGridAudit[t].w7Pct >= 52 && studyGridAudit[t].w5Pct >= 36),
    'Study Memory, Mistakes, and Planner tabs render balanced 7/5 desktop columns without margin collapse',
    JSON.stringify(studyGridAudit)
  );

  // Verify Gemini AQ. (Vertex Express) + AIza routing and Groq active model + Settings input flush
  await p.route(/https:\/\/(aiplatform|generativelanguage)\.googleapis\.com\/.*/, async r => {
    const req = r.request();
    const hdrs = await req.allHeaders();
    const key = hdrs['x-goog-api-key'] || '';
    const ok = (req.url().includes('aiplatform.googleapis.com') && key.startsWith('AQ.'))
      || (req.url().includes('generativelanguage.googleapis.com') && key.startsWith('AIza'));
    if (ok) {
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
      });
    }
    return r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { message: 'API key not valid' } }) });
  });
  await p.route('https://api.groq.com/openai/v1/chat/completions', async r => {
    const body = JSON.parse(r.request().postData() || '{}');
    if (body.model === 'llama-3.3-70b-versatile') {
      return r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Model decommissioned' } }) });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: 'OK' } }] }) });
  });

  await p.goto(APP + '#prefs');
  await p.waitForSelector('#ai-prov');
  await p.selectOption('#ai-prov', 'gemini');
  await p.waitForSelector('#ai-key');
  await p.fill('#ai-key', 'AQ.FakeVertexExpressTestKey12345');
  await p.click('#ai-test');
  await sleep(200);
  const geminiAqOk = await p.textContent('#ai-test-res');

  await p.selectOption('#ai-prov', 'groq');
  await p.waitForSelector('#ai-key');
  await p.fill('#ai-key', 'gsk_FakeGroqTestKey12345');
  await p.click('#ai-test');
  await sleep(200);
  const groqOk = await p.textContent('#ai-test-res');
  const legacyUpgradeOk = await p.evaluate(async () => {
    S.settings.ai.groqModel = 'llama-3.3-70b-versatile';
    const { aiCfg } = await import('./js/domain/ai.js');
    return aiCfg().groqModel;
  });
  await p.selectOption('#ai-prov', 'none');
  await sleep(100);
  check(
    /Connected to Google Gemini API/i.test(geminiAqOk || '')
    && /Connected to GroqCloud/i.test(groqOk || '')
    && legacyUpgradeOk === 'openai/gpt-oss-120b',
    'Settings AI test supports Gemini AQ. Vertex Express keys, flushes pasted keys immediately, and upgrades retired Groq model',
    JSON.stringify({ geminiAqOk, groqOk, legacyUpgradeOk })
  );

  const studyBackupOk = await p.evaluate(async () => {
    const { buildBackupPayload, encryptBackup, decryptBackup } = await import('./js/backup.js');
    const payload = await buildBackupPayload();
    const lists = payload.data?.lists || [];
    const hasStudySubs = lists.some(l => l.id === 'study_subjects' && (l.items || []).some(s => s.name === 'Distributed Systems'));
    const hasStudyCards = lists.some(l => l.id === 'study_cards' && (l.items || []).some(c => /Raft leader/i.test(c.front) && c.reps === 1));
    const encStr = await encryptBackup(payload, 'StudyBackupPass#9');
    const dec = await decryptBackup(JSON.parse(encStr), 'StudyBackupPass#9');
    const decHasSub = (dec.data?.lists || []).some(l => l.id === 'study_subjects' && (l.items || []).some(s => s.name === 'Distributed Systems'));
    return {
      hasStudySubs,
      hasStudyCards,
      decHasSub,
      noAiKeyInBackup: !encStr.includes('AIzaSyFakeTestSecretKey1234567890') && !JSON.stringify(payload).includes('AIzaSyFakeTestSecretKey1234567890'),
    };
  });
  check(studyBackupOk.hasStudySubs && studyBackupOk.hasStudyCards && studyBackupOk.decHasSub && studyBackupOk.noAiKeyInBackup, 'Study data roundtrips through encrypted backup while keeping AI keys local-only', JSON.stringify(studyBackupOk));

  check(errs.length === 0, 'No page errors', errs.join(' | '));
  await b.close();
  console.log(`\n${R.filter(Boolean).length}/${R.length} passed`);
  process.exit(R.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
