// PWA checks: manifest validity, installability, service worker, offline start (modular files + vendor), update flow.
const { chromium, NM, OUT, ROOT, APP } = require('./test-env');
const fs = require('fs');
const os = require('os');
const path = require('path');

const results = [];
const check = (c, n, x = '') => { results.push(!!c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-pwa-'));
  const ctx = await chromium.launchPersistentContext(userDir, { serviceWorkers: 'allow' });
  await ctx.route(/supabase-js@2\.119\.0/, r => r.fulfill({ body: fs.readFileSync(NM + '@supabase/supabase-js/dist/umd/supabase.js'), headers: { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' } }));
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ body: '/* font stub */', headers: { 'content-type': 'text/css' } }));
  const p = ctx.pages()[0] || await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await p.goto(APP);
  await p.waitForSelector('#content .hero');

  const cdp = await ctx.newCDPSession(p);
  const man = await cdp.send('Page.getAppManifest');
  check(man.url.endsWith('/manifest.webmanifest') && man.errors.length === 0, 'Manifest found and parses with no errors', man.errors.map(e => e.message).join('; '));
  await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(() => { });
  const inst = await cdp.send('Page.getInstallabilityErrors');
  check(inst.installabilityErrors.length === 0, 'Chrome reports the app as installable', JSON.stringify(inst.installabilityErrors));

  const sw = await p.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    return { active: !!(r && r.active), scope: r && r.scope, ctrl: !!navigator.serviceWorker.controller };
  });
  check(sw.active && sw.scope === APP && sw.ctrl, 'Service worker registered, active and controlling the page', JSON.stringify(sw));

  const caches = await p.evaluate(async () => {
    const out = {};
    for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map(r => r.url.replace(location.origin, ''));
    return out;
  });
  const shell = caches['lifeos-shell-v5'] || [];
  check(
    shell.includes('/') &&
    shell.includes('/css/styles.css') &&
    shell.includes('/js/app.js') &&
    shell.includes('/js/zk.js') &&
    shell.includes('/js/domain/focus.js') &&
    shell.includes('/vendor/chart.umd.js') &&
    shell.includes('/vendor/xlsx.full.min.js') &&
    shell.includes('/icons/icon-512.png'),
    'App shell, CSS, JS modules, self-hosted vendor libs, and icons precached in lifeos-shell-v5',
    JSON.stringify(Object.keys(caches))
  );

  check(!(await p.$('.hero [data-customize]')) && !(await p.$('#content button:has-text("Customize")')), 'Dashboard has no "Customize" button');
  await p.goto(APP + '#prefs');
  await p.waitForSelector('#pwa-body');
  check(await p.isVisible('[data-cust]'), 'Settings still has "Customize dashboard"');
  await p.click('[data-cust]');
  await sleep(300);
  check(await p.isVisible('.modal'), 'Settings → Customize dashboard opens the widget editor');
  await p.keyboard.press('Escape');
  const pwaTxt = await p.textContent('#pwa-body');
  check(/Ready to work offline/.test(pwaTxt), 'Settings → Install app shows "Ready to work offline"', pwaTxt.trim().slice(0, 120));
  await p.screenshot({ path: path.join(OUT, 'pwa-settings.png') });

  // Load analytics + supabase-js online, then go fully offline
  await p.goto(APP + '#analytics');
  await sleep(800);
  await p.evaluate(() => save('tasks', { title: 'Made before going offline', status: 'Not Started', tags: [], subtasks: [] }));
  await p.evaluate(() => Sync.loadLib());
  await sleep(300);
  await ctx.unrouteAll({ behavior: 'ignoreErrors' });
  await ctx.setOffline(true);
  await p.reload();
  await p.waitForSelector('#content .page-head, #content .hero', { timeout: 10000 });
  const off = await p.evaluate(() => ({ chart: typeof Chart, xlsx: typeof XLSX, tasks: S.data.tasks.some(t => t.title === 'Made before going offline'), title: document.title }));
  check(/My Life OS/.test(off.title) && off.tasks, 'Fully offline: modular app reopens from cache with its data', JSON.stringify(off));
  check(off.chart === 'function' && off.xlsx === 'object', 'Fully offline: self-hosted Chart.js and SheetJS served from cache');
  const lib = await p.evaluate(() => Sync.loadLib());
  check(lib === true, 'Fully offline: supabase-js loads from cache and passes its SRI check');

  await p.goto(APP + '#finance'); await sleep(300);
  await p.goto(APP + '#tasks'); await sleep(300);
  const txt = await p.evaluate(() => document.querySelector('#content').innerText);
  check(/1 open/.test(txt) && /All\s*\/\s*1/.test(txt.replace(/\n/g, ' / ')), 'Fully offline: routes render and data is there', txt.slice(0, 160).replace(/\n/g, ' / '));

  await p.goto(APP + '?code=abc#home');
  await p.waitForSelector('#content .hero', { timeout: 10000 });
  check(true, 'Offline: URL with a query string falls back to the cached app');
  await ctx.setOffline(false);

  // Update flow
  const swPath = path.join(ROOT, 'sw.js'), orig = fs.readFileSync(swPath, 'utf8');
  fs.writeFileSync(swPath, orig.replace("const VERSION = 'v5';", "const VERSION = 'v6';"));
  try {
    await p.goto(APP);
    await p.waitForSelector('#content .hero');
    await p.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await p.waitForSelector('.toast:has-text("A new version")', { timeout: 10000 });
    check(await p.isVisible('.toast .act:has-text("Reload")'), 'New version → "A new version is ready" toast with a Reload button (no forced reload)');
    await sleep(2500);
    const keys = await p.evaluate(() => caches.keys());
    check(keys.includes('lifeos-shell-v6') && !keys.includes('lifeos-shell-v5'), 'Old app cache removed when the new version activates', keys.join(','));
  } finally {
    fs.writeFileSync(swPath, orig);
  }

  check(errs.length === 0, 'No page errors', errs.join(' | '));
  await ctx.close();
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch { }
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
