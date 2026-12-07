// Vault + cloud sync: opt-in, ciphertext only, second device, conflict between two separate vaults.
const { chromium, createClient, NM, APP } = require('./test-env');
const fs = require('fs');
const [ANON, SERVICE] = fs.readFileSync(__dirname + '/keys.txt', 'utf8').trim().split('\n');
const admin = createClient(APP.replace(/\/$/, ''), SERVICE, { auth: { persistSession: false } });
const R = []; const check = (c, n, x = '') => { R.push(!!c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EMAIL = `vault-${Date.now().toString(36)}@example.com`;
let browser;
async function device(name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route(/supabase-js@2\.119\.0\/dist\/umd\/supabase\.js/, r => r.fulfill({ body: fs.readFileSync(NM + '@supabase/supabase-js/dist/umd/supabase.js'), headers: { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' } }));
  await ctx.route(/fonts\./, r => r.fulfill({ body: '' }));
  const p = await ctx.newPage(); p.errors = []; p.on('pageerror', e => p.errors.push(String(e)));
  await p.goto(APP); await p.waitForSelector('#content'); await sleep(1800);
  await p.evaluate(async () => { S.settings.onboarded = true; await saveSettings(); });
  return p;
}
async function connect(p, mode) {
  await p.goto(APP + '#prefs'); await p.waitForSelector('#sy-url');
  await p.fill('#sy-url', 'http://localhost:8000'); await p.fill('#sy-key', ANON); await p.click('[data-sync-cfg] button[type=submit]');
  await p.waitForSelector('#sy-email', { timeout: 15000 });
  await p.fill('#sy-email', EMAIL); await p.fill('#sy-pass', 'secret123');
  await p.click(mode === 'up' ? '[data-sync-signup]' : '[data-sync-auth] button[type=submit]');
  await p.waitForFunction(() => Sync.state === 'synced' || Sync.state === 'choose', null, { timeout: 25000 });
}
async function cloudVault() { const { data: u } = await admin.auth.admin.listUsers({ perPage: 1000 }); const user = u.users.find(x => x.email === EMAIL); return user ? (await admin.from('records').select('*').eq('user_id', user.id).eq('store', 'vault')).data : []; }
const setVaultSync = async (p, on) => { await p.evaluate(on => Sync.setVault(on), on); await p.evaluate(() => Sync.whenIdle()); await p.evaluate(() => Sync.run('t')); await p.evaluate(() => Sync.whenIdle()); };

(async () => {
  browser = await chromium.launch();
  const A = await device('A');
  // A: create a vault + item, then sign up for sync. Vault sync is off by default.
  await A.evaluate(async () => { await Vault.create('alpha bravo charlie 1'); await Vault.put(null, { title: 'Bank', user: 'sagar', secret: 'PIN-9876-XYZ', note: 'zebra note', cat: 'Bank & cards' }); });
  await connect(A, 'up'); await sleep(800);
  await A.evaluate(() => Sync.whenIdle());
  check((await cloudVault()).length === 0, 'Vault is NOT uploaded by default after sign-in');
  check(await A.evaluate(() => Sync.cfg().vault) === false, 'Vault sync defaults to off');
  // a normal record syncs, the vault doesn't
  await A.evaluate(() => save('tasks', { title: 'normal task', status: 'todo', priority: 'Medium', category: 'Personal', due: '', tags: [], subtasks: [] }));
  await A.evaluate(() => Sync.run('t')); await A.evaluate(() => Sync.whenIdle());
  check((await cloudVault()).length === 0, 'Normal changes sync while the vault stays local');
  // Turn on vault sync
  await setVaultSync(A, true);
  const rows = await cloudVault();
  check(rows.length === 2 && rows.some(r => r.id === 'header'), 'Turning vault sync on uploads header + item', String(rows.length));
  const dump = JSON.stringify(rows);
  check(!/PIN-9876|zebra|sagar|Bank|alpha bravo/.test(dump) && /"ct"/.test(dump), 'Cloud rows contain only ciphertext (no title, user, PIN, note, master password)');
  check(await A.evaluate(() => DB.tx('outbox', 'readonly', os => os.count())) === 0, 'Outbox is empty after the vault upload');

  // Device B: fresh, signs in. Vault sync off → no vault; turn on → vault arrives, opens with the master password.
  const B = await device('B'); await connect(B, 'in'); await sleep(500);
  check(await B.evaluate(() => S.data.vault.length) === 0, 'Second device does not receive the vault while its vault sync is off');
  await B.evaluate(() => { setUI('listSel', '__vault'); }); await B.goto(APP + '#records'); await sleep(600); await B.evaluate(() => refresh()); await sleep(1500);
  check(await B.isVisible('[data-vcloud].primary'), 'New device: Vault screen offers "Get my vault from the cloud" when one exists');
  await B.click('[data-vcloud]'); await B.waitForSelector('text=Vault is locked', { timeout: 15000 });
  check(await B.evaluate(() => Sync.cfg().vault) === true, 'That button turns vault sync on and downloads the vault, then asks for the master password');
  await B.evaluate(() => Sync.setCfg({ vault: false })); await B.evaluate(async () => { await DB.clear('vault'); S.data.vault = []; });
  await setVaultSync(B, true);
  check(await B.evaluate(() => S.data.vault.length) === 2, 'Turning vault sync on pulls the encrypted vault');
  const okB = await B.evaluate(async () => { try { await Vault.unlock('alpha bravo charlie 1'); const it = Vault.items()[0]; const d = await Vault.read(it); return d.secret + '|' + d.title; } catch (e) { return 'ERR ' + e.message; } });
  check(okB === 'PIN-9876-XYZ|Bank', 'Device B decrypts it with the master password', okB);
  // edit on B → reaches A
  await B.evaluate(async () => { const it = Vault.items()[0]; const d = await Vault.read(it); d.secret = 'NEW-PIN-1111'; await Vault.put(it, d); });
  await B.evaluate(() => Sync.run('t')); await B.evaluate(() => Sync.whenIdle());
  await A.evaluate(() => Sync.run('t')); await A.evaluate(() => Sync.whenIdle());
  const onA = await A.evaluate(async () => { await Vault.unlock('alpha bravo charlie 1'); return (await Vault.read(Vault.items()[0])).secret; });
  check(onA === 'NEW-PIN-1111', 'Edit on B reaches A');
  // password change on B locks A when it syncs
  await B.evaluate(async () => { await Vault.changePassword('alpha bravo charlie 1', 'delta echo foxtrot 2'); });
  await B.evaluate(() => Sync.run('t')); await B.evaluate(() => Sync.whenIdle());
  await A.evaluate(() => Sync.run('t')); await A.evaluate(() => Sync.whenIdle()); await sleep(300);
  check(await A.evaluate(() => Vault.key === null), 'Password changed on B → A locks itself when the change syncs');
  const okA2 = await A.evaluate(async () => { try { await Vault.unlock('delta echo foxtrot 2'); return (await Vault.read(Vault.items()[0])).secret; } catch (e) { return 'ERR'; } });
  check(okA2 === 'NEW-PIN-1111', 'A unlocks with the new master password', okA2);
  // turning sync off keeps cloud copy and stops pushing
  await A.evaluate(() => Sync.setVault(false));
  await A.evaluate(async () => { await Vault.put(null, { title: 'Local only', secret: 'L1' }); });
  await A.evaluate(() => Sync.run('t')); await A.evaluate(() => Sync.whenIdle());
  const after = await cloudVault();
  check(after.length === 2 && !after.some(r => r.deleted), 'Turning it off keeps the cloud copy and stops uploading new items', String(after.length));
  // Erase all on A (device only) must not touch cloud
  // Conflict: C has its own different vault and enables vault sync
  const C = await device('C');
  await C.evaluate(async () => { await Vault.create('other vault pass 33'); await Vault.put(null, { title: 'C item', secret: 'c1' }); });
  await connect(C, 'in'); await sleep(500);
  // C has no other data, cloud has data -> silently replaced with cloud data; vault kept (device-only)
  check(await C.evaluate(() => S.data.vault.length) === 2, "First sign-in 'replace' does not wipe a device-only vault");
  await C.evaluate(() => Sync.setCfg({ vault: false }));
  const pr = C.evaluate(() => Sync.setVault(true));
  await C.waitForSelector('.modal:has-text("Two different vaults")', { timeout: 15000 });
  check(true, 'Two different vaults → the app asks which one to keep');
  await C.click('.modal [data-choice="cloud"]'); await pr; await C.evaluate(() => Sync.whenIdle());
  const cOpen = await C.evaluate(async () => { try { await Vault.unlock('delta echo foxtrot 2'); return Vault.items().length + ':' + (await Vault.read(Vault.items()[0])).title; } catch (e) { return 'ERR'; } });
  check(/^1:/.test(cOpen), "Choosing 'Use the cloud vault' replaces C's vault with the cloud one", cOpen);
  // Backup → restore merge with a different vault is skipped
  const bk = await B.evaluate(() => JSON.stringify({ app: 'my-life-os', version: 1, data: { vault: S.data.vault }, settings: {} }));
  check(!/NEW-PIN|Bank/.test(bk), 'Backup of a synced vault is ciphertext');
  // Cloud erase tombstones vault too
  const { data: u } = await admin.auth.admin.listUsers({ perPage: 1000 });
  check([A, B, C].every(p => p.errors.length === 0), 'No page errors on any device', [A, B, C].flatMap(p => p.errors).join(' | '));
  await browser.close(); console.log(`\n${R.filter(Boolean).length}/${R.length} passed`); process.exit(R.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
