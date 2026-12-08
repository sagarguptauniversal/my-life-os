const { chromium, OUT, APP } = require('./test-env');
const path = require('path');

const R = [];
const check = (c, n, x = '') => { R.push(!!c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  await ctx.route(/fonts\./, r => r.fulfill({ body: '' }));
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await p.goto(APP);
  await p.waitForSelector('#content');
  await sleep(800);
  await p.evaluate(async () => { S.settings.onboarded = true; await saveSettings(); });
  await p.goto(APP + '#records');
  await sleep(400);
  check(await p.evaluate(() => DB.db.version) === 3, 'DB upgraded to version 3');
  check(await p.isVisible('.rec-nav button:has-text("Vault")'), 'Vault appears in Records & Lists navigation');
  await p.click('.rec-nav button:has-text("Vault")');
  await sleep(300);
  check(await p.isVisible('text=Set up your Vault'), 'Fresh vault shows setup');

  await p.click('[data-vsetup]');
  await p.waitForSelector('#vs-a');
  await sleep(250);
  await p.fill('#vs-a', 'short');
  await p.fill('#vs-b', 'short');
  await p.check('#vs-ok');
  await p.click('.modal [data-go]');
  check(/at least 10/.test(await p.textContent('#vs-err')), 'Rejects a short master password');
  await p.fill('#vs-a', 'correct horse battery');
  await p.fill('#vs-b', 'different horse battery');
  await p.click('.modal [data-go]');
  check(/don't match/.test(await p.textContent('#vs-err')), 'Rejects mismatched passwords');
  await p.fill('#vs-b', 'correct horse battery');
  await p.uncheck('#vs-ok');
  await p.click('.modal [data-go]');
  check(/tick the box/.test(await p.textContent('#vs-err')), 'Requires the no-recovery acknowledgement');
  await p.check('#vs-ok');
  await p.click('.modal [data-go]');
  await p.waitForSelector('text=Vault created');
  await sleep(500);
  check(await p.isVisible('.pill:has-text("Unlocked")'), 'Vault created and unlocked');

  await p.click('[data-vadd]');
  await p.waitForSelector('#vi-t');
  await p.fill('#vi-t', 'GitHub <img src=x onerror="window.__xss=1">');
  await p.fill('#vi-u', 'sagar@example.com');
  await p.fill('#vi-w', 'github.com');
  await p.fill('#vi-s', 'S3cret-PW-12345');
  await p.fill('#vi-n', 'recovery code ZEBRA-42');
  await p.click('.modal [data-ok]');
  await sleep(600);
  check(await p.isVisible('.list-row:has-text("GitHub")') && !(await p.evaluate(() => window.__xss)), 'Item saved; HTML in title shown as text, not run');

  const dump = await p.evaluate(async () => JSON.stringify(await DB.all('vault')));
  check(!/S3cret|ZEBRA|sagar@example|github\.com|GitHub/.test(dump) && /"ct"/.test(dump), 'IndexedDB holds only ciphertext (no title, user, password, note, site)');
  const bk = await p.evaluate(() => { const o = {}; STORES.filter(s => s !== 'meta').forEach(s => o[s] = S.data[s]); return JSON.stringify(o); });
  check(!/S3cret|ZEBRA/.test(bk) && /"vault"/.test(bk), 'Backup JSON contains the vault only as ciphertext');

  await p.fill('#vt-q', 'git'); await sleep(500); check(await p.isVisible('.list-row:has-text("GitHub")'), 'Vault search works while unlocked');
  await p.fill('#vt-q', 'nomatch'); await sleep(500); check(await p.isVisible('text=No matches'), 'Vault search shows no matches');
  await p.fill('#vt-q', ''); await sleep(400);

  await p.click('.list-row:has-text("GitHub") .clickable');
  await p.waitForSelector('#vi-s');
  check(await p.getAttribute('#vi-s', 'type') === 'password' && await p.inputValue('#vi-s') === 'S3cret-PW-12345', 'Edit opens with password masked, value decrypted');
  await p.click('[data-gen]');
  const g = await p.inputValue('#vi-s');
  check(g.length === 20 && /[a-z]/.test(g) && /[A-Z]/.test(g) && /\d/.test(g) && /[^A-Za-z0-9]/.test(g), 'Generator makes a 20-char mixed password', g);
  await p.click('.modal [data-ok]');
  await sleep(500);

  await p.keyboard.press('Escape');
  const found = await p.evaluate(() => { try { return typeof searchAll === 'function' ? JSON.stringify(searchAll('GitHub')) : 'n/a'; } catch { return 'n/a'; } });
  check(!/GitHub/.test(found), 'Global search does not index the vault', found.slice(0, 40));

  await p.click('[data-vlock]');
  await sleep(400);
  check(await p.isVisible('text=Vault is locked') && !(await p.content()).includes('recovery code'), 'Lock now → locked screen, nothing readable in the page');
  check(await p.evaluate(() => Vault.key === null), 'Key dropped from memory on lock');
  await p.fill('#vt-pw', 'wrong password!!'); await p.click('#vt-unlock button[type=submit]'); await sleep(900);
  check(/isn't the right/.test(await p.textContent('#vt-err')), 'Wrong master password rejected');
  await p.fill('#vt-pw', 'correct horse battery'); await p.click('#vt-unlock button[type=submit]'); await sleep(900);
  check(await p.isVisible('.list-row:has-text("GitHub")'), 'Correct master password unlocks');

  await p.evaluate(() => { lsSet('vault:autolock', 1); Vault.last = Date.now() - 61000; Vault.tick(); });
  await sleep(400);
  check(await p.isVisible('text=Vault is locked'), 'Auto-lock after inactivity');
  await p.evaluate(() => lsSet('vault:autolock', 5));

  await p.fill('#vt-pw', 'correct horse battery'); await p.click('#vt-unlock button[type=submit]'); await sleep(900);
  await p.click('[data-vadd]'); await p.waitForSelector('#vi-t'); await p.fill('#vi-t', 'half typed');
  await p.evaluate(() => Vault.lock());
  await sleep(300);
  check(!(await p.isVisible('#vi-t')), 'An open vault form is closed when the vault locks');

  await p.fill('#vt-pw', 'correct horse battery'); await p.click('#vt-unlock button[type=submit]'); await p.waitForSelector('[data-vset]', { timeout: 10000 });
  await p.click('[data-vset]'); await p.click('[data-chg]'); await p.waitForSelector('#cp-o');
  await p.fill('#cp-o', 'nope nope nope'); await p.fill('#cp-a', 'new horse battery 9'); await p.fill('#cp-b', 'new horse battery 9'); await p.click('.modal [data-go]'); await p.waitForSelector('#cp-err:not([hidden])', { timeout: 10000 });
  check(/isn't right/.test(await p.textContent('#cp-err')), 'Change password needs the current password');
  await p.fill('#cp-o', 'correct horse battery'); await p.click('.modal [data-go]'); await p.waitForSelector('.modal #cp-o', { state: 'detached', timeout: 15000 });
  await p.evaluate(() => Vault.lock()); await p.waitForSelector('#vt-pw', { timeout: 5000 });
  await p.fill('#vt-pw', 'correct horse battery'); await p.click('#vt-unlock button[type=submit]'); await sleep(1200);
  check(await p.isVisible('text=Vault is locked'), 'Old master password no longer works');
  await p.fill('#vt-pw', 'new horse battery 9'); await p.click('#vt-unlock button[type=submit]'); await p.waitForSelector('.list-row:has-text("GitHub")', { timeout: 10000 });
  check(await p.isVisible('.list-row:has-text("GitHub")'), 'New master password opens the re-encrypted items');

  await p.evaluate(async () => { await Vault.put(null, { title: 'Second', secret: 'x2' }); });
  const sw = await p.evaluate(async () => { const it = Vault.items(); const a = it[0], b = it[1]; try { await Vault.open(Vault.key, Vault.kid, b.id, { iv: a.iv, ct: a.ct }); return 'opened'; } catch { return 'rejected'; } });
  check(sw === 'rejected', 'Ciphertext moved to another record id is rejected (bound by AAD)');

  await p.reload();
  await p.waitForSelector('#content');
  await sleep(900);
  await p.click('.rec-nav button:has-text("Vault")');
  await sleep(250);
  check(await p.evaluate(() => Vault.key === null) && await p.isVisible('text=Vault is locked'), 'After reload the vault is locked again');

  await p.click('.rec-nav button:has-text("Contacts")');
  await sleep(300);
  check(await p.isVisible('.banner:has-text("Vault")'), 'Lists show a hint pointing secrets to the Vault');

  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(APP + '#records');
  await sleep(500);
  await p.selectOption('#rec-sel', '__vault');
  await sleep(400);
  check(await p.isVisible('text=Vault is locked'), 'Mobile: Vault is in the list picker');
  await p.fill('#vt-pw', 'new horse battery 9'); await p.click('#vt-unlock button[type=submit]'); await sleep(900);
  check(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'Mobile: no horizontal scroll in the unlocked vault');
  await p.click('[data-vadd]'); await sleep(300);
  check(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'Mobile: no horizontal scroll in the item form');
  await p.screenshot({ path: path.join(OUT, 'vault-mobile.png') });

  check(errs.length === 0, 'No page errors', errs.join(' | '));
  await b.close();
  console.log(`\n${R.filter(Boolean).length}/${R.length} passed`);
  process.exit(R.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
