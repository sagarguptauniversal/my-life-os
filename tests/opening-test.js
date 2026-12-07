// Opening balance + pot warning: replays the "start on 1 Dec with ₹2,200 already saved" scenario.
const { chromium, OUT, APP } = require('./test-env');
const path = require('path');

const results = [];
const check = (c, n, x = '') => { results.push(!!c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  await ctx.route(/fonts\./, r => r.fulfill({ body: '' }));
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await p.goto(APP);
  await p.waitForSelector('#content');
  await sleep(800);
  await p.evaluate(async () => { S.settings.onboarded = true; await saveSettings(); refresh(); });

  const kpi = async label => p.evaluate(l => {
    const c = [...document.querySelectorAll('#content .kpi')].find(k => k.querySelector('.lbl').textContent.includes(l));
    return c ? { val: c.querySelector('.val').textContent.trim(), sub: (c.querySelector('.sub') || {}).textContent, bad: c.querySelector('.val').classList.contains('bad') } : null;
  }, label);

  await p.goto(APP + '#finance');
  await sleep(300);
  check(await p.isVisible('.banner:has-text("Starting fresh?")'), 'Fresh Finance overview suggests setting an opening balance');

  await p.evaluate(() => save('savings', { name: 'Savings', target: 50000, color: '#5b4be0', contributions: [] }));
  await p.evaluate(() => openContribution(S.data.savings[0]));
  await p.fill('.modal input[name="amount"]', '2200');
  await p.click('.modal [data-submit]');
  await p.waitForSelector('.modal:has-text("More than you have available")');
  const msg = await p.textContent('.modal:has-text("More than you have available")');
  check(/recorded balance is ₹0/.test(msg) && /opening balance/.test(msg), 'Adding ₹2,200 to a pot with ₹0 recorded → warning that points to opening balance');
  await p.screenshot({ path: path.join(OUT, 'ob-warning.png') });

  await p.click('.modal:has-text("More than you have available") [data-close]');
  await sleep(250);
  check(await p.evaluate(() => F.saved()) === 0 && await p.isVisible('.modal input[name="amount"]'), 'Cancel → nothing added, pot form still open');

  await p.click('.modal [data-submit]');
  await p.waitForSelector('.modal [data-ok]');
  await p.click('.modal [data-ok]');
  await sleep(400);
  await p.goto(APP + '#finance');
  await sleep(300);
  let a = await kpi('Available balance');
  check(a.val === '−₹2,200' || a.val === '-₹2,200', 'Add anyway → Available −₹2,200', a.val);
  check(a.bad, 'Negative Available is shown in red');
  await p.screenshot({ path: path.join(OUT, 'ob-negative.png') });

  await p.click('.toolbar [data-opening]');
  await p.waitForSelector('.modal input[name="amount"]');
  check(/never as income/.test(await p.textContent('.modal')), 'Opening balance dialog explains it is not income');
  await p.fill('.modal input[name="amount"]', '2200');
  await p.fill('.modal input[name="date"]', '2026-12-01');
  await p.screenshot({ path: path.join(OUT, 'ob-modal.png') });
  await p.click('.modal [data-submit]');
  await sleep(400);
  a = await kpi('Available balance');
  const net = await kpi('Net savings'), inc = await kpi('Total income');
  check(a.val === '₹0' && !a.bad && /Balance ₹2,200 − saved ₹2,200/.test(a.sub), 'With opening ₹2,200 + pot ₹2,200 → Available ₹0 (Balance ₹2,200 − saved ₹2,200)', a.sub);
  check(net.val.replace('+', '') === '₹0' && inc.val === '₹0', 'Opening balance is not income: December income ₹0, net savings ₹0', `${inc.val} / ${net.val}`);
  check(!(await p.isVisible('.banner:has-text("Starting fresh?")')), 'Suggestion banner disappears once set');
  await p.screenshot({ path: path.join(OUT, 'ob-after.png') });

  await p.goto(APP + '#home');
  await sleep(300);
  const cb = await kpi('Current balance');
  check(cb.val === '₹2,200', 'Dashboard Current balance ₹2,200', cb.val);

  await p.evaluate(() => save('tx', { type: 'income', amount: 500, category: 'Gift', date: '2026-11-30', method: 'UPI', desc: 'already in opening' }));
  check(await p.evaluate(() => F.balance()) === 2200, 'Transaction dated before the opening date is not counted twice');
  await p.evaluate(() => save('tx', { type: 'expense', amount: 150, category: 'Food', date: '2026-12-01', method: 'UPI', desc: 'tea' }));
  check(await p.evaluate(() => F.balance()) === 2050, 'Transaction on/after the opening date changes the balance (2,200 − 150)');

  await p.evaluate(() => save('tx', { type: 'income', amount: 1000, category: 'Pocket money', date: '2026-12-01', method: 'UPI', desc: 'allowance' }));
  await p.evaluate(() => openContribution(S.data.savings[0]));
  await p.fill('.modal input[name="amount"]', '500');
  await p.click('.modal [data-submit]');
  await sleep(400);
  check(!(await p.isVisible('.modal:has-text("More than you have available")')) && await p.evaluate(() => F.saved()) === 2700, 'Contribution within Available → saved without a warning');

  await p.goto(APP + '#prefs');
  await p.waitForSelector('.set-sec:has-text("Opening balance")');
  check(/₹2,200/.test(await p.textContent('.set-sec:has-text("Opening balance")')), 'Settings → Opening balance shows ₹2,200 and its date');
  check(await p.evaluate(() => JSON.parse(Sync.settingsPayload ? JSON.stringify(Sync.settingsPayload()) : '{}').openingBalance) === 2200, 'Opening balance is part of the synced settings record');
  await p.click('.set-sec:has-text("Opening balance") [data-opening]');
  await p.waitForSelector('.modal [data-del]');
  await p.click('.modal [data-del]');
  await sleep(300);
  check(await p.evaluate(() => F.opening()) === 0 && await p.evaluate(() => F.balance()) === 500 + 1000 - 150, 'Removing the opening balance falls back to transactions only');

  await p.evaluate(async () => { S.settings.openingBalance = 0; await saveSettings(); });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(APP + '#finance');
  await sleep(300);
  check(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'Phone width: no horizontal scroll on Finance');
  await p.screenshot({ path: path.join(OUT, 'ob-mobile.png') });

  check(errs.length === 0, 'No page errors', errs.join(' | '));
  await browser.close();
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
