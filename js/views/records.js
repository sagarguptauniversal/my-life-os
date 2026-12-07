/* Records & Lists + Encrypted Vault screens. */
import { S } from '../state.js';
import { $, esc, uid, D, sum, debounce, lsSet, clone, money, pct } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal, confirmBox, confirmDelete, formModal, empty, progressBar, ui, setUI } from '../core/ui.js';
import { save, removeItem, byId } from '../db.js';
import { nextRenewal } from '../domain/calendar.js';
import { openTx } from '../modals.js';
import { LIST_KINDS } from '../demo.js';
import { Vault, VAULT_CATS } from '../vault.js';
import { Sync } from '../sync.js';
import { VIEWS, refresh } from './registry.js';

export function openList(l) {
  formModal({
    title: l ? 'Edit list' : 'New list',
    values: l ? { name: l.name, kind: l.kind } : { kind: 'custom' },
    submitText: l ? 'Save' : 'Create list',
    fields: [
      { name: 'name', label: 'List name', required: true, placeholder: 'e.g. Books to read, Packing list' },
      ...(l ? [] : [{ name: 'kind', label: 'Template', type: 'select', options: Object.entries(LIST_KINDS).map(([k, v]) => ({ value: k, label: k === 'custom' ? 'Simple checklist' : v.label })), hint: 'Templates come with suitable fields.' }]),
    ],
    onSubmit: async v => {
      if (l) { l.name = v.name; await save('lists', l); }
      else { const n = await save('lists', { name: v.name, kind: v.kind, items: [], order: S.data.lists.length }, { silent: true }); setUI('listSel', n.id); refresh(); }
      toast(l ? 'List renamed' : 'List created');
    },
    onDelete: l ? () => confirmBox({ title: 'Delete list?', message: `"${l.name}" and its ${(l.items || []).length} items will be removed permanently.` }).then(async ok => { if (ok) { await removeItem('lists', l.id); setUI('listSel', ''); refresh(); toast('List deleted'); } return ok; }) : null,
  });
}

export function openListItem(l, it) {
  const K = LIST_KINDS[l.kind] || LIST_KINDS.custom;
  formModal({
    title: it ? 'Edit item' : `Add to ${l.name}`,
    fields: K.fields,
    values: it ? clone(it) : {},
    submitText: it ? 'Save' : 'Add',
    onSubmit: async v => {
      l.items = l.items || [];
      if (it) Object.assign(l.items.find(x => x.id === it.id), v);
      else l.items.push({ id: uid(), done: false, createdAt: Date.now(), ...v });
      await save('lists', l);
      toast(it ? 'Saved' : 'Added');
    },
    onDelete: it ? () => confirmBox({ title: 'Delete item?', message: `"${it[K.title] || 'This item'}" will be removed.` }).then(async ok => { if (ok) { l.items = l.items.filter(x => x.id !== it.id); await save('lists', l); } return ok; }) : null,
  });
}

function drawList(el, l) {
  const K = LIST_KINDS[l.kind] || LIST_KINDS.custom;
  const q = (ui('listQ', '') || '').toLowerCase(), hideDone = ui('hideDone', false);
  let items = (l.items || []).filter(it => !q || Object.values(it).join(' ').toLowerCase().includes(q)).filter(it => !(K.check && hideDone && it.done));
  const nextOf = it => { const d = it.date; if (!d) return '9999'; if (it.yearly === false) return d; const t = D.today(); let k = t.slice(0, 4) + d.slice(4); if (k < t) k = (+t.slice(0, 4) + 1) + d.slice(4); return k; };
  if (l.kind === 'dates') items.sort((a, b) => nextOf(a).localeCompare(nextOf(b)));
  else if (l.kind === 'subscriptions') items.sort((a, b) => (nextRenewal(a) || '9').localeCompare(nextRenewal(b) || '9'));
  else if (K.check) items.sort((a, b) => (a.done - b.done) || (b.createdAt || 0) - (a.createdAt || 0));
  else items.sort((a, b) => String(a[K.title] || '').localeCompare(String(b[K.title] || '')));

  let summary = '';
  if (l.kind === 'subscriptions') {
    const act = (l.items || []).filter(s => s.active !== false);
    const mo = sum(act, s => s.cycle === 'Yearly' ? s.amount / 12 : s.cycle === 'Quarterly' ? s.amount / 3 : s.cycle === 'Weekly' ? s.amount * 52 / 12 : s.amount);
    summary = `<div class="row" style="gap:24px;padding:14px 16px;border-bottom:1px solid var(--border)"><div><div class="eyebrow">Per month</div><div class="num" style="font-size:20px;font-weight:600">${money(mo)}</div></div><div><div class="eyebrow">Per year</div><div class="num" style="font-size:20px;font-weight:600">${money(mo * 12)}</div></div><div><div class="eyebrow">Active</div><div class="num" style="font-size:20px;font-weight:600">${act.length}</div></div></div>`;
  }
  if (l.kind === 'wishlist') {
    const open = (l.items || []).filter(x => !x.done);
    summary = `<div class="row" style="gap:24px;padding:14px 16px;border-bottom:1px solid var(--border)"><div><div class="eyebrow">Wishlist total</div><div class="num" style="font-size:20px;font-weight:600">${money(sum(open, x => x.price))}</div></div><div><div class="eyebrow">Items</div><div class="num" style="font-size:20px;font-weight:600">${open.length}</div></div></div>`;
  }
  if (K.check && !['wishlist'].includes(l.kind) && (l.items || []).length) {
    const d = l.items.filter(x => x.done).length;
    summary = `<div style="padding:12px 16px;border-bottom:1px solid var(--border)"><div class="row nowrap" style="justify-content:space-between;font-size:12.5px;margin-bottom:6px"><span class="muted">${d} of ${l.items.length} done</span><span class="num">${pct(d, l.items.length)}%</span></div>${progressBar(pct(d, l.items.length), 'good')}</div>`;
  }
  const extra = it => {
    if (l.kind === 'dates' && it.date) { const n = nextOf(it), dd = D.diff(D.today(), n); return `<span class="pill ${dd <= 7 ? 'warn' : ''}">${dd === 0 ? 'Today' : dd < 0 ? D.fmt(n) : `in ${dd}d`}</span><span class="muted num hide-sm" style="font-size:12px">${D.short(n)}</span>`; }
    if (l.kind === 'subscriptions') { const n = nextRenewal(it); return `${it.active === false ? '<span class="pill">Paused</span>' : n ? `<span class="pill ${D.diff(D.today(), n) <= 7 ? 'warn' : ''}">Due ${D.rel(n)}</span>` : ''}<button class="btn sm" data-paid="${esc(it.id)}" title="Log a payment as an expense">Log payment</button>`; }
    if (l.kind === 'documents' && it.expiry) { const dd = D.diff(D.today(), it.expiry); return `<span class="pill ${dd < 0 ? 'bad' : dd <= 60 ? 'warn' : ''}">${dd < 0 ? 'Expired' : 'Expires ' + D.fmt(it.expiry)}</span>`; }
    if (l.kind === 'contacts') return [it.phone, it.email].filter(Boolean).map(v => `<button class="btn ghost sm" data-copy="${esc(v)}" title="Copy">${ic('copy')}<span class="hide-sm">${esc(v)}</span></button>`).join('');
    if (l.kind === 'wishlist' && it.link && /^https?:\/\//.test(it.link)) return `<a class="btn ghost icon sm" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer" title="Open link">${ic('link')}</a>`;
    return '';
  };

  const colsFormatted = it => {
    if (l.kind === 'wishlist') return [it.priority, it.price ? money(it.price) : ''];
    if (l.kind === 'subscriptions') return [it.cycle, money(it.amount)];
    return K.cols(it);
  };

  el.innerHTML = `<div class="card"><div class="card-h" style="flex-wrap:wrap;padding-bottom:12px"><span style="color:var(--accent);display:flex">${ic(K.icon)}</span><h3 style="font-size:15px">${esc(l.name)}</h3><button class="btn ghost icon sm" data-editlist aria-label="Rename or delete list">${ic('edit')}</button><span class="spacer"></span><div class="search-inp" style="min-width:140px">${ic('search')}<input class="input sm" id="li-q" placeholder="Search…" value="${esc(ui('listQ', ''))}"></div>${K.check ? `<label class="row nowrap" style="gap:6px;font-size:12.5px"><button class="switch ${hideDone ? 'on' : ''}" role="switch" aria-checked="${!!hideDone}" data-hd aria-label="Hide completed"></button>Hide done</label>` : ''}<button class="btn primary sm" data-additem>${ic('plus')} Add</button></div>
    ${summary}
    ${K.check ? `<form class="row nowrap" data-quick style="padding:10px 16px;border-bottom:1px solid var(--border)"><input class="input sm" id="li-quick" placeholder="Quick add: type and press Enter"><button class="btn sm">Add</button></form>` : ''}
    <div class="card-b flush">${items.length ? items.map(it => `<div class="list-row ${K.check && it.done ? 'done' : ''}">${K.check ? `<button class="check ${it.done ? 'on' : ''}" data-tg="${esc(it.id)}" aria-label="${K.checkLabel || 'Done'}">${ic('check')}</button>` : ''}<div class="t clickable" data-it="${esc(it.id)}"><div>${esc(it[K.title] || 'Untitled')}</div><div class="meta">${colsFormatted(it).filter(Boolean).map(esc).join(' · ')}${it.note && l.kind !== 'custom' ? ` · ${esc(String(it.note).slice(0, 60))}` : ''}</div></div>${extra(it)}<button class="btn ghost icon sm" data-dit="${esc(it.id)}" aria-label="Delete">${ic('trash')}</button></div>`).join('') : empty(K.icon, q ? 'No matches' : 'This list is empty', q ? 'Try a different search.' : 'Add your first item.')}</div></div>`;

  el.querySelector('[data-editlist]').onclick = () => openList(l);
  el.querySelector('[data-additem]').onclick = () => openListItem(l);
  el.querySelectorAll('[data-it]').forEach(r => r.onclick = () => openListItem(l, l.items.find(x => x.id === r.dataset.it)));
  el.querySelectorAll('[data-tg]').forEach(b => b.onclick = () => { const it = l.items.find(x => x.id === b.dataset.tg); it.done = !it.done; save('lists', l); });
  el.querySelectorAll('[data-dit]').forEach(b => b.onclick = () => { const it = l.items.find(x => x.id === b.dataset.dit); confirmDelete('item', async () => { l.items = l.items.filter(x => x.id !== it.id); await save('lists', l); }); });
  el.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => { try { navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied'), () => toast(b.dataset.copy, 'info')); } catch { toast(b.dataset.copy, 'info'); } });
  el.querySelectorAll('[data-paid]').forEach(b => b.onclick = () => {
    const it = l.items.find(x => x.id === b.dataset.paid);
    openTx(null, { type: 'expense', amount: it.amount, category: S.settings.expenseCats.includes('Bills') ? 'Bills' : '', desc: it.name, method: it.method || S.settings.methods[0] });
    const n = nextRenewal(it);
    if (n && n <= D.add(D.today(), 7)) {
      it.next = it.cycle === 'Yearly' ? D.addMonths(n, 12) : it.cycle === 'Weekly' ? D.add(n, 7) : it.cycle === 'Quarterly' ? D.addMonths(n, 3) : D.addMonths(n, 1);
      save('lists', l, { silent: true });
    }
  });
  const hd = el.querySelector('[data-hd]'); if (hd) hd.onclick = () => { setUI('hideDone', !hideDone); refresh(); };
  const qf = el.querySelector('[data-quick]');
  if (qf) qf.onsubmit = async e => {
    e.preventDefault();
    const v = $('#li-quick', el).value.trim();
    if (!v) return;
    l.items = l.items || [];
    l.items.push({ id: uid(), [K.title]: v, done: false, createdAt: Date.now() });
    await save('lists', l);
    setTimeout(() => { const i = $('#li-quick'); i && i.focus(); }, 30);
  };
  $('#li-q', el).oninput = debounce(e => {
    setUI('listQ', e.target.value);
    drawList(el, l);
    setTimeout(() => { const i = $('#li-q', el); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 0);
  }, 200);
}

/* ---------- Vault UI ---------- */
const vtHost = u => { try { return new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, ''); } catch { return ''; } };

function vaultModal(opts) {
  const m = openModal(opts);
  Vault.modals.add(m);
  const c = m.close;
  m.close = () => { Vault.modals.delete(m); c(); };
  return m;
}

function pwMeter(inp, meter, label) {
  const upd = () => {
    const v = inp.value, r = Vault.rate(v);
    meter.firstElementChild.style.width = v ? r.pct + '%' : '0';
    meter.firstElementChild.style.background = `var(--${r.cls})`;
    label.textContent = v ? r.label : '';
    label.className = 'hint ' + (v ? r.cls : '');
  };
  inp.addEventListener('input', upd);
  upd();
}

function openVaultSetup() {
  const m = vaultModal({
    title: 'Create your vault',
    size: 'sm',
    body: `<form novalidate class="stack" style="gap:14px"><p class="muted" style="font-size:13px">Choose a master password. It never leaves this device and it can't be recovered or reset.</p>
      <div class="field"><label for="vs-a">Master password</label><input class="input" type="password" id="vs-a" autocomplete="new-password" autocapitalize="off" spellcheck="false"><div class="vt-meter"><i></i></div><div class="hint" id="vs-l"></div></div>
      <div class="field"><label for="vs-b">Repeat it</label><input class="input" type="password" id="vs-b" autocomplete="new-password" autocapitalize="off" spellcheck="false"></div>
      <label class="row nowrap" style="gap:10px;align-items:flex-start;font-size:13px"><input type="checkbox" id="vs-ok" style="margin-top:3px"><span>I understand that if I forget this password, my vault <b>cannot be recovered</b>. A different password from my Supabase login is best.</span></label>
      <div class="errmsg" id="vs-err" hidden></div><button type="submit" hidden></button></form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-go>${ic('lock')} Create vault</button>`,
    onMount: el => {
      const a = $('#vs-a', el), b = $('#vs-b', el), err = $('#vs-err', el), go = el.querySelector('[data-go]');
      pwMeter(a, el.querySelector('.vt-meter'), $('#vs-l', el));
      const run = async () => {
        err.hidden = true;
        const p = Vault.problem(a.value);
        const fail = t => { err.textContent = t; err.hidden = false; };
        if (p) return fail(p);
        if (a.value !== b.value) return fail("The two passwords don't match.");
        if (!$('#vs-ok', el).checked) return fail('Please tick the box to confirm you understand.');
        go.disabled = true;
        go.textContent = 'Creating…';
        try { await Vault.create(a.value); m.close(); refresh(); toast('Vault created and unlocked'); }
        catch (e) { console.error(e); fail('Could not create the vault: ' + e.message); go.disabled = false; go.innerHTML = `${ic('lock')} Create vault`; }
      };
      go.onclick = run;
      el.querySelector('form').onsubmit = e => { e.preventDefault(); run(); };
    },
  });
}

function openVaultItem(rec, d) {
  const isNew = !rec;
  d = d || {};
  const m = vaultModal({
    title: isNew ? 'Add to Vault' : 'Edit vault item',
    body: `<form novalidate class="stack" style="gap:14px" autocomplete="off">
      <div class="field"><label for="vi-t">Title</label><input class="input" id="vi-t" autocomplete="off" placeholder="e.g. GitHub, Wi-Fi at home, Locker code" value="${esc(d.title || '')}"></div>
      <div class="field"><label for="vi-c">Category</label><select class="input" id="vi-c">${VAULT_CATS.map(c => `<option ${c === (d.cat || 'Login') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div class="frow"><div class="field"><label for="vi-u">Username / email</label><input class="input" id="vi-u" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(d.user || '')}"></div><div class="field"><label for="vi-w">Website</label><input class="input" id="vi-w" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="example.com" value="${esc(d.url || '')}"></div></div>
      <div class="field"><label for="vi-s">Password / secret</label><div class="row nowrap" style="gap:6px"><input class="input" id="vi-s" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" value="${esc(d.secret || '')}"><button class="btn icon" type="button" data-show aria-label="Show password" title="Show">${ic('eye')}</button><button class="btn icon" type="button" data-cs aria-label="Copy password" title="Copy">${ic('copy')}</button></div>
        <div class="row" style="gap:8px"><button class="btn sm" type="button" data-gen>${ic('refresh')} Generate</button><label class="row nowrap" style="gap:6px;font-size:12.5px;color:var(--muted)">Length <input class="input sm" id="vi-len" type="number" min="8" max="64" value="20" style="width:64px"></label></div></div>
      <div class="field"><label for="vi-n">Private notes</label><textarea class="input" id="vi-n" rows="4" autocomplete="off" spellcheck="false" placeholder="Recovery codes, security answers, anything private">${esc(d.note || '')}</textarea></div>
      <div class="errmsg" id="vi-err" hidden></div></form>`,
    footer: `${isNew ? '' : `<button class="btn danger" data-del style="margin-right:auto">${ic('trash')} Delete</button>`}<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>${isNew ? 'Add' : 'Save'}</button>`,
    onMount: el => {
      const s = $('#vi-s', el), err = $('#vi-err', el), ok = el.querySelector('[data-ok]');
      el.querySelector('[data-show]').onclick = e => { const on = s.type === 'password'; s.type = on ? 'text' : 'password'; e.currentTarget.innerHTML = ic(on ? 'eyeoff' : 'eye'); e.currentTarget.setAttribute('aria-label', on ? 'Hide password' : 'Show password'); };
      el.querySelector('[data-cs]').onclick = () => { if (s.value) Vault.copy(s.value, 'Password'); };
      el.querySelector('[data-gen]').onclick = () => { s.value = Vault.gen(+$('#vi-len', el).value || 20); s.type = 'text'; el.querySelector('[data-show]').innerHTML = ic('eyeoff'); };
      ok.onclick = async () => {
        err.hidden = true;
        const v = { title: $('#vi-t', el).value.trim(), cat: $('#vi-c', el).value, user: $('#vi-u', el).value.trim(), url: $('#vi-w', el).value.trim(), secret: s.value, note: $('#vi-n', el).value };
        if (!v.title) { err.textContent = 'Give it a title.'; err.hidden = false; return; }
        if (!v.user && !v.secret && !v.note.trim()) { err.textContent = 'Add a username, password or note.'; err.hidden = false; return; }
        if (!Vault.key) return;
        ok.disabled = true;
        try { await Vault.put(rec, v); m.close(); refresh(); toast(isNew ? 'Added to Vault' : 'Saved'); }
        catch (e) { console.error(e); err.textContent = 'Could not save: ' + e.message; err.hidden = false; ok.disabled = false; }
      };
      el.querySelectorAll('input:not([type=number])').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok.click(); } }));
      const del = el.querySelector('[data-del]');
      if (del) del.onclick = () => confirmBox({ title: 'Delete vault item?', message: `"${d.title || 'This item'}" will be removed permanently.` }).then(async okd => { if (okd) { await removeItem('vault', rec.id); m.close(); toast('Deleted'); } });
    },
  });
}

function openVaultChangePw() {
  const m = vaultModal({
    title: 'Change master password',
    size: 'sm',
    body: `<form novalidate class="stack" style="gap:14px"><div class="field"><label for="cp-o">Current master password</label><input class="input" type="password" id="cp-o" autocomplete="current-password"></div>
      <div class="field"><label for="cp-a">New master password</label><input class="input" type="password" id="cp-a" autocomplete="new-password"><div class="vt-meter"><i></i></div><div class="hint" id="cp-l"></div></div>
      <div class="field"><label for="cp-b">Repeat the new one</label><input class="input" type="password" id="cp-b" autocomplete="new-password"></div>
      <div class="hint">Every item is re-encrypted. If vault sync is on, other devices need the new password the next time they unlock.</div><div class="errmsg" id="cp-err" hidden></div><button type="submit" hidden></button></form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-go>Change password</button>`,
    onMount: el => {
      const err = $('#cp-err', el), go = el.querySelector('[data-go]');
      pwMeter($('#cp-a', el), el.querySelector('.vt-meter'), $('#cp-l', el));
      const run = async () => {
        err.hidden = true;
        const fail = t => { err.textContent = t; err.hidden = false; };
        const o = $('#cp-o', el).value, a = $('#cp-a', el).value, b = $('#cp-b', el).value, p = Vault.problem(a);
        if (!o) return fail('Enter your current master password.');
        if (p) return fail(p);
        if (a !== b) return fail("The new passwords don't match.");
        if (a === o) return fail('The new password is the same as the old one.');
        go.disabled = true;
        go.textContent = 'Re-encrypting…';
        try { const r = await Vault.changePassword(o, a); m.close(); refresh(); toast('Master password changed' + (r.skipped ? ` (${r.skipped} unreadable item${r.skipped === 1 ? '' : 's'} left as is)` : '')); }
        catch (e) { fail(e.bad ? "The current master password isn't right." : 'Could not change it: ' + e.message); go.disabled = false; go.textContent = 'Change password'; }
      };
      go.onclick = run;
      el.querySelector('form').onsubmit = e => { e.preventDefault(); run(); };
    },
  });
}

function openVaultSettings() {
  const sync = Sync.cfg().vault;
  const m = vaultModal({
    title: 'Vault settings',
    body: `<div class="stack" style="gap:18px">
      <div class="field"><label>Auto-lock after</label><div class="seg" id="vs-al">${[[1, '1 min'], [5, '5 min'], [15, '15 min'], [0, 'Never']].map(([v, l]) => `<button data-v="${v}" class="${Vault.autolock() === v ? 'on' : ''}">${l}</button>`).join('')}</div><div class="hint">Locks after this long without touching the app. The key is wiped from memory when it locks.</div></div>
      <div class="field"><label>Cloud sync</label>${Sync.ready() ? `<label class="row nowrap" style="gap:10px"><button class="switch ${sync ? 'on' : ''}" role="switch" aria-checked="${!!sync}" data-vsync aria-label="Sync the encrypted vault"></button><span>Sync the <b>encrypted</b> vault to my cloud</span></label><div class="hint">Off by default. Only ciphertext is uploaded, so your Supabase project never sees a password or your master password. Turning it off keeps the cloud copy.</div>` : `<div class="hint">Sign in to Cloud sync (Settings) to be able to sync the vault. Until then it stays on this device. Backups include it as encrypted data.</div>`}</div>
      <div class="row"><button class="btn" data-chg>${ic('lock')} Change master password</button><button class="btn danger" data-wipe>${ic('trash')} Delete vault</button></div></div>`,
    footer: `<button class="btn primary" data-close>Done</button>`,
    onMount: el => {
      el.querySelectorAll('#vs-al button').forEach(b => b.onclick = () => { lsSet('vault:autolock', +b.dataset.v); Vault.touch(); el.querySelectorAll('#vs-al button').forEach(x => x.classList.toggle('on', x === b)); });
      const sw = el.querySelector('[data-vsync]');
      if (sw) sw.onclick = async () => {
        const want = !Sync.cfg().vault;
        sw.disabled = true;
        try {
          const done = await Sync.setVault(want);
          if (done) {
            sw.classList.toggle('on', want);
            sw.setAttribute('aria-checked', String(want));
            toast(want ? 'Encrypted vault will sync' : 'Vault sync is off. The cloud copy is kept.', 'info');
            refresh();
          }
        } catch (e) { console.error(e); Sync.setCfg({ vault: false }); toast("Couldn't turn on vault sync: " + Sync.describeError(e), 'bad'); }
        sw.disabled = false;
      };
      el.querySelector('[data-chg]').onclick = () => { m.close(); openVaultChangePw(); };
      el.querySelector('[data-wipe]').onclick = () => confirmBox({ title: 'Delete the vault?', message: `All ${Vault.items().length} item${Vault.items().length === 1 ? '' : 's'} will be deleted permanently${Sync.cfg().vault && Sync.ready() ? ', on your other devices too' : ''}. This can't be undone.`, okText: 'Delete vault' }).then(async ok => { if (ok) { m.close(); await Vault.wipe(); refresh(); toast('Vault deleted'); } });
    },
  });
}

async function drawVault(el) {
  const tok = ++Vault.rtok, h = Vault.header(), n = Vault.items().length;
  const gate = (icon, title, text, inner) => `<div class="card vault-gate"><div class="badge-ic">${ic(icon)}</div><div><h3 style="font-size:17px;margin-bottom:4px">${title}</h3><p class="muted" style="font-size:13.5px">${text}</p></div>${inner}</div>`;
  if (!Vault.supported()) { el.innerHTML = gate('lock', 'Vault not available here', 'Encryption needs a secure page. Open My Life OS from https (or localhost), not from an insecure address.', ''); return; }
  if (!h) {
    el.innerHTML = gate('lock', 'Set up your Vault', 'Keep passwords, PINs and private notes here. They are encrypted on this device with a master password that only you know.', `<ul class="vault-pts"><li>Everything is encrypted before it is saved. Even a backup file or the cloud copy is unreadable without your master password.</li><li><b>There is no password reset.</b> If you forget the master password, the vault cannot be opened by anyone, including me.</li></ul><button class="btn primary" data-vsetup>${ic('lock')} Create vault</button>${Sync.ready() ? `<div class="vault-cloud" hidden><div class="hint" style="margin-bottom:8px">${ic('cloud')} <span data-vc-msg></span></div><button class="btn" data-vcloud>${ic('refresh')} Get my vault from the cloud</button></div>` : ''}`);
    el.querySelector('[data-vsetup]').onclick = openVaultSetup;
    const vc = el.querySelector('.vault-cloud');
    if (vc) {
      const cb = vc.querySelector('[data-vcloud]');
      cb.onclick = async () => {
        cb.disabled = true;
        try { if (await Sync.setVault(true)) { await Sync.whenIdle(); refresh(); toast(Vault.header() ? 'Vault downloaded. Unlock it with its master password.' : 'No vault found in your cloud account.', Vault.header() ? 'good' : 'info'); } }
        catch (e) { console.error(e); Sync.setCfg({ vault: false }); toast("Couldn't get the vault: " + Sync.describeError(e), 'bad'); }
        cb.disabled = false;
      };
      Sync.q(Sync.client.from('records').select('id', { count: 'exact', head: true }).eq('user_id', Sync.user.id).eq('store', 'vault').eq('deleted', false)).then(r => {
        if (tok !== Vault.rtok || !vc.isConnected) return;
        vc.hidden = false;
        vc.querySelector('[data-vc-msg]').textContent = r.count > 0 ? 'A vault exists in your cloud account. Create a new one only if you want a separate vault.' : 'No vault found in your cloud account yet. If you made one on another device, turn on its vault sync first (Vault → settings).';
        if (r.count > 0) { cb.classList.add('primary'); vc.parentElement.querySelector('[data-vsetup]').classList.remove('primary'); }
      }).catch(() => { });
    }
    return;
  }
  if (!Vault.key) {
    el.innerHTML = gate('lock', 'Vault is locked', `${n} saved item${n === 1 ? '' : 's'}. Enter your master password to open it.`, `<form id="vt-unlock" novalidate><div class="field"><label for="vt-pw">Master password</label><input class="input" type="password" id="vt-pw" autocomplete="current-password" autocapitalize="off" spellcheck="false"><div class="errmsg" id="vt-err" hidden></div></div><button class="btn primary" type="submit">${ic('unlock')} Unlock</button></form><button class="btn ghost sm" data-vforgot style="margin:0 auto">Forgot your master password?</button>`);
    const form = $('#vt-unlock', el), inp = $('#vt-pw', el), err = $('#vt-err', el);
    form.onsubmit = async e => {
      e.preventDefault();
      err.hidden = true;
      const btn = form.querySelector('button[type=submit]');
      if (!inp.value) { err.textContent = 'Enter your master password.'; err.hidden = false; return; }
      btn.disabled = true;
      try { await Vault.unlock(inp.value); inp.value = ''; refresh(); }
      catch (x) { err.textContent = x.wait ? `Too many attempts. Try again in ${x.wait} s.` : x.bad ? "That isn't the right master password." : 'Could not unlock: ' + x.message; err.hidden = false; btn.disabled = false; inp.select(); }
    };
    el.querySelector('[data-vforgot]').onclick = () => confirmBox({ title: 'Forgot the master password?', message: `The vault can't be recovered without it. The only option is to delete the vault and its ${n} item${n === 1 ? '' : 's'} (on every synced device) and start again.`, okText: 'Delete vault', danger: true }).then(async ok => { if (ok) { await Vault.wipe(); refresh(); toast('Vault deleted. You can create a new one.'); } });
    setTimeout(() => inp.focus(), 30);
    return;
  }

  const rows = [];
  let bad = 0;
  for (const rec of Vault.items()) { try { rows.push({ rec, d: await Vault.read(rec) }); } catch { bad++; } }
  if (tok !== Vault.rtok || !Vault.key) return;
  const q = Vault.q.trim().toLowerCase();
  const shown = rows.filter(r => !q || [r.d.title, r.d.user, r.d.url, r.d.cat].join(' ').toLowerCase().includes(q)).sort((a, b) => String(a.d.title || '').localeCompare(String(b.d.title || '')));
  const byid = new Map(rows.map(r => [r.rec.id, r]));
  const vaultSyncWarn = Sync.ready() && !Sync.cfg().vault
    ? `<div class="banner warn" style="margin:0 0 12px">${ic('cloudOff')}<span>Vault cloud sync is <b>off</b>. Items here are stored on this device only unless you enable sync in Vault settings or export a JSON backup.</span><span class="spacer"></span><button class="btn sm" data-vset2>Vault settings</button></div>`
    : '';
  el.innerHTML = `${vaultSyncWarn}<div class="card"><div class="card-h" style="flex-wrap:wrap;padding-bottom:12px"><span style="color:var(--accent);display:flex">${ic('unlock')}</span><h3 style="font-size:15px">Vault</h3><span class="pill good">Unlocked</span><span class="spacer"></span><div class="search-inp" style="min-width:140px">${ic('search')}<input class="input sm" id="vt-q" placeholder="Search…" autocomplete="off" value="${esc(Vault.q)}"></div><button class="btn sm" data-vlock>${ic('lock')} Lock now</button><button class="btn ghost icon sm" data-vset aria-label="Vault settings">${ic('sliders')}</button><button class="btn primary sm" data-vadd>${ic('plus')} Add</button></div>
    ${bad ? `<div class="banner warn" style="margin:0 16px 10px">${ic('alert')}<span>${bad} item${bad === 1 ? " can't" : "s can't"} be opened with this master password. ${bad === 1 ? 'It was' : 'They were'} probably saved under a different one.</span><span class="spacer"></span><button class="btn sm" data-vbad>Delete ${bad === 1 ? 'it' : 'them'}</button></div>` : ''}
    <div class="card-b flush">${shown.length ? shown.map(({ rec, d }) => `<div class="list-row"><span class="vt-ic">${ic(d.cat === 'Private note' ? 'note' : d.cat === 'Bank & cards' ? 'card' : 'key')}</span><div class="t clickable" data-vit="${esc(rec.id)}"><div>${esc(d.title || 'Untitled')}</div><div class="meta">${[d.user, vtHost(d.url), d.cat && d.cat !== 'Login' ? d.cat : ''].filter(Boolean).map(esc).join(' · ') || '<span class="faint">No details</span>'}</div></div>${d.user ? `<button class="btn ghost icon sm" data-vcu="${esc(rec.id)}" aria-label="Copy username" title="Copy username">${ic('contact')}</button>` : ''}${d.secret ? `<button class="btn ghost icon sm" data-vcp="${esc(rec.id)}" aria-label="Copy password" title="Copy password">${ic('copy')}</button>` : ''}<button class="btn ghost icon sm" data-vdel="${esc(rec.id)}" aria-label="Delete">${ic('trash')}</button></div>`).join('') : empty('lock', q ? 'No matches' : 'Your vault is empty', q ? 'Try a different search.' : 'Add a password, PIN or private note. It is encrypted before it is saved.')}</div></div>
    <p class="muted" style="font-size:12px;margin-top:10px">Auto-locks after ${Vault.autolock() ? Vault.autolock() + ' min of inactivity' : 'you press Lock (auto-lock is off)'}. The vault isn't included in search.</p>`;
  el.querySelector('[data-vadd]').onclick = () => openVaultItem();
  el.querySelector('[data-vlock]').onclick = () => Vault.lock('Vault locked');
  el.querySelectorAll('[data-vset],[data-vset2]').forEach(b => b.onclick = openVaultSettings);
  el.querySelectorAll('[data-vit]').forEach(r => r.onclick = () => { const x = byid.get(r.dataset.vit); if (x) openVaultItem(x.rec, x.d); });
  el.querySelectorAll('[data-vcu]').forEach(b => b.onclick = () => Vault.copy(byid.get(b.dataset.vcu).d.user, 'Username'));
  el.querySelectorAll('[data-vcp]').forEach(b => b.onclick = () => Vault.copy(byid.get(b.dataset.vcp).d.secret, 'Password'));
  el.querySelectorAll('[data-vdel]').forEach(b => b.onclick = () => { const x = byid.get(b.dataset.vdel); confirmBox({ title: 'Delete vault item?', message: `"${x.d.title || 'This item'}" will be removed permanently.` }).then(async ok => { if (ok) { await removeItem('vault', x.rec.id); toast('Deleted'); } }); });
  const vb = el.querySelector('[data-vbad]');
  if (vb) vb.onclick = () => confirmBox({ title: 'Delete unreadable items?', message: `${bad} item${bad === 1 ? '' : 's'} that this master password can't open will be deleted. This can't be undone.` }).then(async ok => { if (ok) { for (const r of Vault.items()) { try { await Vault.read(r); } catch { await removeItem('vault', r.id, { silent: true }); } } refresh(); } });
  $('#vt-q', el).oninput = debounce(e => { Vault.q = e.target.value; drawVault(el).then(() => { const i = $('#vt-q', el); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); }, 150);
}

VIEWS.records = {
  title: 'Records & Lists',
  icon: 'folder',
  render(el) {
    const lists = [...S.data.lists].sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.createdAt - b.createdAt);
    const vaultSel = ui('listSel', '') === '__vault', vaultN = Vault.items().length;
    const cur = vaultSel ? null : (byId('lists', ui('listSel', '')) || lists[0]);
    el.innerHTML = `<div class="page-head"><div><h2>Records &amp; Lists</h2><p>Contacts, shopping, wishlist, bills, important dates, document locations, ideas, your own lists and a password-protected Vault.</p></div><span class="spacer"></span><button class="btn" data-newlist>${ic('plus')} New list</button></div>
      ${vaultSel ? '' : `<div class="banner">${ic('shield')}<span>Lists are for everyday info and are not encrypted. Keep passwords, PINs and other secrets in the <b>Vault</b>.</span><span class="spacer"></span><button class="btn sm" data-ls="__vault">${ic('lock')} Open Vault</button></div>`}
      <div class="records"><div class="card rec-nav"><select class="input sm only-mobile" id="rec-sel" style="margin-bottom:6px"><option value="__vault" ${vaultSel ? 'selected' : ''}>Vault (private)</option>${lists.map(l => `<option value="${esc(l.id)}" ${cur && l.id === cur.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select><div class="hide-mobile-nav"><button class="${vaultSel ? 'on' : ''}" data-ls="__vault">${ic(Vault.key ? 'unlock' : 'lock')}<span>Vault</span><span class="num">${vaultN}</span></button>${lists.map(l => `<button class="${cur && l.id === cur.id ? 'on' : ''}" data-ls="${esc(l.id)}">${ic((LIST_KINDS[l.kind] || LIST_KINDS.custom).icon)}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.name)}</span><span class="num">${(l.items || []).length}</span></button>`).join('')}</div></div>
      <div id="rec-body">${cur || vaultSel ? '' : `<div class="card">${empty('folder', 'No lists yet', 'Create a list to start organising.', '<button class="btn primary" data-newlist>Create a list</button>')}</div>`}</div></div>`;
    el.querySelectorAll('[data-newlist]').forEach(b => b.onclick = () => openList());
    el.querySelectorAll('[data-ls]').forEach(b => b.onclick = () => { setUI('listSel', b.dataset.ls); refresh(); });
    $('#rec-sel', el).onchange = e => { setUI('listSel', e.target.value); refresh(); };
    if (window.innerWidth <= 900) el.querySelectorAll('.hide-mobile-nav').forEach(x => x.hidden = true);
    if (vaultSel) drawVault($('#rec-body', el));
    else if (cur) drawList($('#rec-body', el), cur);
  },
};
