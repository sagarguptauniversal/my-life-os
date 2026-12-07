const { chromium, NM, OUT, APP } = require('./test-env');
const fs = require('fs');
const path = require('path');

const outDir = process.argv[2] || OUT;
const R = [];
const check = (c, n, x = '') => { R.push(!!c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const b = await chromium.launch();
  const manifest = await (await fetch(APP + 'manifest.webmanifest')).json();
  const urls = [...manifest.icons.map(i => i.src), 'icons/favicon.svg', 'icons/favicon-32.png', 'icons/apple-touch-icon.png', 'icons/logo-symbol.svg', 'icons/logo-horizontal-dark.svg', 'icons/logo-horizontal-light.svg'];
  const codes = await Promise.all(urls.map(async u => [u, (await fetch(APP + u)).status]));
  check(codes.every(([, c]) => c === 200), 'Every icon and logo file referenced by the manifest/head exists', codes.filter(([, c]) => c !== 200).join(','));

  for (const theme of ['dark', 'light']) {
    for (const [w, h] of [[1280, 800], [390, 844]]) {
      const ctx = await b.newContext({ serviceWorkers: 'block', viewport: { width: w, height: h }, colorScheme: theme });
      const failed = [], errs = [];
      await ctx.route(/fonts\./, r => r.fulfill({ body: '' }));
      await ctx.route(/supabase-js/, r => r.fulfill({ body: fs.readFileSync(NM + '@supabase/supabase-js/dist/umd/supabase.js'), headers: { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' } }));
      const p = await ctx.newPage();
      p.on('pageerror', e => errs.push(String(e)));
      p.on('requestfailed', r => { if (/icons\//.test(r.url())) failed.push(r.url()); });
      const tag = `${theme}-${w}`;
      await p.goto(APP, { waitUntil: 'commit' });
      await sleep(120);
      if (w === 1280) {
        const splashExists = await p.$('#boot-splash');
        check(!!splashExists, `[${tag}] loading screen is present during boot`);
        if (splashExists) await p.screenshot({ path: path.join(outDir, `splash-${tag}.png`) });
      }
      await p.waitForSelector('#content .hero');
      await sleep(700);
      check(!(await p.$('#boot-splash')), `[${tag}] loading screen is removed after start`);
      const m = await p.evaluate(() => {
        const u = [...document.querySelectorAll('use')].map(x => x.getAttribute('href'));
        const ok = u.every(h => document.querySelector(h));
        return { uses: u.length, ok, imgs: [...document.images].filter(i => !i.complete || !i.naturalWidth).length };
      });
      check(m.ok && m.uses >= 2 && m.imgs === 0, `[${tag}] logo references resolve, no broken images`, JSON.stringify(m));
      await p.screenshot({ path: path.join(outDir, `welcome-${tag}.png`) });
      await p.evaluate(async () => { S.settings.onboarded = true; await saveSettings(); refresh(); });
      await sleep(300);
      await p.screenshot({ path: path.join(outDir, `dash-${tag}.png`) });
      if (w === 1280) {
        const bb = await p.evaluate(() => {
          const r = e => { const box = document.querySelector(e).getBoundingClientRect(); return [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)]; };
          return { mark: r('.brand-mark'), word: r('.brand-name svg'), side: r('.sidebar') };
        });
        check(bb.word[0] + bb.word[2] <= bb.side[0] + bb.side[2] - 8, `[${tag}] sidebar wordmark fits inside the sidebar`, JSON.stringify(bb));
        await p.click('#collapse');
        await sleep(300);
        await p.screenshot({ path: path.join(outDir, `collapsed-${tag}.png`), clip: { x: 0, y: 0, width: 200, height: 160 } });
        check(await p.isVisible('.brand-mark') && !(await p.isVisible('.brand-name')), `[${tag}] collapsed sidebar shows only the symbol`);
        await p.click('#collapse');
      } else {
        check(await p.isVisible('.top-mark'), `[${tag}] phone top bar shows the symbol`);
        check(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `[${tag}] no horizontal scroll`);
      }
      await p.evaluate(() => { Sync.setCfg({ url: 'http://localhost:8000', key: 'x'.repeat(40) }); });
      await p.goto(APP + '#prefs');
      await sleep(700);
      if (await p.$('.auth-brand')) {
        await p.locator('.auth-brand').scrollIntoViewIfNeeded();
        await p.screenshot({ path: path.join(outDir, `auth-${tag}.png`) });
      }
      check(await p.isVisible('.auth-brand') || w !== 1280, `[${tag}] sign-in card shows the logo`);
      check(failed.length === 0 && errs.length === 0, `[${tag}] no failed icon requests or page errors`, failed.concat(errs).join(' | '));
      await ctx.close();
    }
  }
  await b.close();
  console.log(`\n${R.filter(Boolean).length}/${R.length} passed`);
  process.exit(R.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
