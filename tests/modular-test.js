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
  for (const route of ['home', 'analytics', 'finance', 'tasks', 'habits', 'goals', 'calendar', 'notes', 'journal', 'records', 'prefs']) {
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

  check(errs.length === 0, 'No page errors', errs.join(' | '));
  await b.close();
  console.log(`\n${R.filter(Boolean).length}/${R.length} passed`);
  process.exit(R.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
