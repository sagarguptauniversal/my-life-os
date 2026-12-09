/* Reusable UI primitives: toasts, accessible modals, form builder, charts, markdown, exports. */
import { S } from '../state.js';
import { $, $$, esc, safeColor, uid, clamp, D, lsDel, money, curSym } from './utils.js';
import { ic } from './icons.js';

export const PALETTE = ['#7c6cf6', '#4f8df7', '#22b07d', '#e5a23b', '#e5484d', '#e05fb0', '#14b8c4', '#8a94b3'];

/* ---------- Toast ---------- */
export function toast(msg, type = 'good', action) {
  const box = $('#toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = `${ic(type === 'bad' ? 'alert' : type === 'warn' ? 'bell' : type === 'info' ? 'info' : 'check')}<span>${esc(msg)}</span>${action ? `<button class="act">${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('.act').onclick = () => { action.fn(); el.remove(); };
  box.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .3s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, action ? 6000 : 3200);
}

/* ---------- Modals (with focus trap & focus restore) ---------- */
export const modalStack = [];

export function openModal({ title, body = '', footer = '', size = '', onMount, onClose }) {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="modal ${esc(size)}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-h"><h3>${esc(title)}</h3><button class="btn ghost icon sm" data-close aria-label="Close">${ic('x')}</button></div>
    <div class="modal-b">${body}</div>${footer ? `<div class="modal-f">${footer}</div>` : ''}</div>`;
  document.body.appendChild(ov);

  const trap = (e) => {
    if (e.key !== 'Tab' || modalStack[modalStack.length - 1] !== m) return;
    const focusables = $$('button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])', ov)
      .filter(el => el.offsetParent !== null && !el.hidden);
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  ov.addEventListener('keydown', trap);

  const m = {
    el: ov,
    close: () => {
      if (!ov.isConnected) return;
      ov.removeEventListener('keydown', trap);
      ov.remove();
      const i = modalStack.indexOf(m);
      if (i >= 0) modalStack.splice(i, 1);
      onClose && onClose();
      if (opener && opener.isConnected) {
        try { opener.focus(); } catch { }
      }
    },
  };
  modalStack.push(m);
  ov.addEventListener('mousedown', e => { if (e.target === ov) m.close(); });
  ov.querySelectorAll('[data-close]').forEach(b => b.onclick = () => m.close());
  onMount && onMount(ov.querySelector('.modal'), m);
  setTimeout(() => {
    const f = ov.querySelector('[autofocus], .modal-b input:not([type=hidden]):not([type=checkbox]), .modal-b textarea');
    f && f.focus();
  }, 30);
  return m;
}

export function confirmBox({ title = 'Are you sure?', message = '', okText = 'Delete', danger = true }) {
  return new Promise(res => {
    let done = false;
    openModal({
      title,
      size: 'sm',
      body: `<p class="muted">${esc(message)}</p>`,
      footer: `<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger solid' : 'primary'}" data-ok>${esc(okText)}</button>`,
      onMount: (el, mm) => {
        el.querySelector('[data-ok]').onclick = () => { done = true; res(true); mm.close(); };
        setTimeout(() => el.querySelector('[data-ok]').focus(), 40);
      },
      onClose: () => { if (!done) res(false); },
    });
  });
}

export function choiceBox({ title, message = '', choices }) {
  return new Promise(res => {
    let done = false;
    openModal({
      title,
      size: 'sm',
      body: `${message ? `<p class="muted" style="margin-bottom:12px">${esc(message)}</p>` : ''}<div class="sync-choice">${choices.map((c, i) => `<button class="btn ${c.danger ? 'danger' : i === 0 ? 'primary' : ''}" data-choice="${esc(c.value)}"><b>${esc(c.label)}</b>${c.hint ? `<span>${esc(c.hint)}</span>` : ''}</button>`).join('')}</div>`,
      footer: `<button class="btn" data-close>Cancel</button>`,
      onMount: (el, mm) => {
        el.querySelectorAll('[data-choice]').forEach(b => b.onclick = () => { done = true; res(b.dataset.choice); mm.close(); });
      },
      onClose: () => { if (!done) res(null); },
    });
  });
}

export async function confirmDelete(what, fn) {
  if (await confirmBox({ title: `Delete ${what}?`, message: `This permanently removes the ${what}. You can't undo this.` })) {
    await fn();
    toast(`Deleted ${what}`);
  }
}

/* ---------- Form builder ---------- */
const clItem = it => `<div class="cl-item" data-id="${esc(it.id || uid())}"><input type="checkbox" ${it.done ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--accent)"><input class="input" value="${esc(it.text || '')}" placeholder="Describe it"><button type="button" class="btn ghost icon sm" data-cl-del aria-label="Remove">${ic('x')}</button></div>`;
const flatFields = fields => fields.flatMap(f => f.type === 'row' ? f.fields : [f]);

export function fieldHTML(f, v) {
  if (f.type === 'row') return `<div class="frow">${f.fields.map(x => fieldHTML(x, v)).join('')}</div>`;
  const val = v[f.name] ?? f.default ?? '';
  const id = 'f_' + f.name;
  let inp = '';
  switch (f.type) {
    case 'textarea':
      inp = `<textarea class="input" id="${id}" name="${esc(f.name)}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(val)}</textarea>`;
      break;
    case 'money':
      inp = `<div class="money-inp"><span>${esc(curSym())}</span><input class="input" id="${id}" name="${esc(f.name)}" type="number" inputmode="decimal" step="0.01" min="0" value="${esc(val)}" placeholder="0"></div>`;
      break;
    case 'select': {
      const opts = (typeof f.options === 'function' ? f.options(v) : f.options).map(o => typeof o === 'object' ? o : { value: o, label: o });
      const has = opts.some(o => String(o.value) === String(val));
      inp = `<select class="input" id="${id}" name="${esc(f.name)}">${f.empty ? `<option value="">${esc(f.empty)}</option>` : ''}${opts.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(val) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}${!has && val ? `<option selected value="${esc(val)}">${esc(val)}</option>` : ''}${f.allowNew ? '<option value="__new">+ New…</option>' : ''}</select>${f.allowNew ? `<input class="input" style="margin-top:6px" hidden data-new-for="${esc(f.name)}" placeholder="New ${esc((f.label || '').toLowerCase())} name">` : ''}`;
      break;
    }
    case 'seg': {
      const opts = f.options.map(o => typeof o === 'object' ? o : { value: o, label: o });
      inp = `<div class="seg ${esc(f.cls || '')}" data-seg="${esc(f.name)}">${opts.map(o => `<button type="button" data-v="${esc(o.value)}" class="${String(o.value) === String(val) ? 'on' : ''}">${esc(o.label)}</button>`).join('')}</div><input type="hidden" name="${esc(f.name)}" value="${esc(val)}">`;
      break;
    }
    case 'tags':
      inp = `<input class="input" id="${id}" name="${esc(f.name)}" value="${esc(Array.isArray(val) ? val.join(', ') : val)}" placeholder="${esc(f.placeholder || 'Comma separated')}">`;
      break;
    case 'checkbox':
      return `<label class="row nowrap" style="gap:8px;font-weight:500" data-field="${esc(f.name)}"><input type="checkbox" name="${esc(f.name)}" ${val ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--accent)"> ${esc(f.label)}</label>`;
    case 'checklist': {
      const items = Array.isArray(val) ? val : [];
      inp = `<div class="cl-list" data-cl="${esc(f.name)}">${items.map(it => clItem(it)).join('')}</div><button type="button" class="btn sm ghost" data-cl-add="${esc(f.name)}" style="align-self:flex-start">${ic('plus')} Add ${esc(f.itemLabel || 'item')}</button>`;
      break;
    }
    case 'color': {
      const col = safeColor(val || PALETTE[0], PALETTE[0]);
      inp = `<div class="row" data-colors="${esc(f.name)}">${PALETTE.map(c => `<button type="button" data-c="${c}" style="width:26px;height:26px;border-radius:8px;border:2px solid ${c === col ? 'var(--fg)' : 'transparent'};background:${c}" aria-label="Color ${c}"></button>`).join('')}</div><input type="hidden" name="${esc(f.name)}" value="${esc(col)}">`;
      break;
    }
    default:
      inp = `<input class="input" id="${id}" name="${esc(f.name)}" type="${esc(f.type || 'text')}" value="${esc(val)}" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} ${f.step ? `step="${f.step}"` : ''} placeholder="${esc(f.placeholder || '')}"${f.type === 'number' ? ' inputmode="decimal"' : ''}>`;
  }
  return `<div class="field" data-field="${esc(f.name)}"><label for="${id}">${esc(f.label || '')}${f.required ? ' <span class="bad">*</span>' : ''}</label>${inp}${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ''}<div class="errmsg" hidden></div></div>`;
}

export function readForm(root, fields) {
  const v = {};
  flatFields(fields).forEach(f => {
    if (f.type === 'checklist') {
      v[f.name] = $$(`[data-cl="${f.name}"] .cl-item`, root)
        .map(r => ({ id: r.dataset.id, text: r.querySelector('.input').value.trim(), done: r.querySelector('input[type=checkbox]').checked }))
        .filter(x => x.text);
      return;
    }
    const el = root.querySelector(`[name="${f.name}"]`);
    if (!el) return;
    if (f.type === 'checkbox') v[f.name] = el.checked;
    else if (f.type === 'tags') v[f.name] = el.value.split(',').map(s => s.trim()).filter(Boolean);
    else if (f.type === 'money' || f.type === 'number') v[f.name] = el.value === '' ? '' : Number(el.value);
    else if (f.type === 'select' && el.value === '__new') v[f.name] = (root.querySelector(`[data-new-for="${f.name}"]`)?.value || '').trim();
    else v[f.name] = typeof el.value === 'string' ? el.value.trim() : el.value;
  });
  return v;
}

export function formModal({ title, fields, values = {}, submitText = 'Save', onSubmit, onDelete, size = '', extraFooter = '' }) {
  const v = Object.assign({}, values);
  const body = `<form novalidate>${fields.map(f => fieldHTML(f, v)).join('')}<button type="submit" hidden></button></form>`;
  return openModal({
    title,
    size,
    body,
    footer: `${onDelete ? `<button class="btn danger" data-del style="margin-right:auto">${ic('trash')} Delete</button>` : ''}${extraFooter}<button class="btn" data-close>Cancel</button><button class="btn primary" data-submit>${esc(submitText)}</button>`,
    onMount: (el, m) => {
      const form = el.querySelector('form');
      form.style.cssText = 'display:flex;flex-direction:column;gap:14px';
      const applyWhen = () => {
        const cur = readForm(form, fields);
        flatFields(fields).forEach(f => {
          if (f.when) {
            const w = form.querySelector(`[data-field="${f.name}"]`);
            if (w) w.hidden = !f.when(cur);
          }
        });
      };
      form.addEventListener('click', e => {
        const sb = e.target.closest('[data-seg] button');
        if (sb) {
          const seg = sb.parentElement;
          seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === sb));
          form.querySelector(`[name="${seg.dataset.seg}"]`).value = sb.dataset.v;
          form.dispatchEvent(new Event('change'));
        }
        const cb = e.target.closest('[data-colors] button');
        if (cb) {
          const w = cb.parentElement;
          w.querySelectorAll('button').forEach(b => b.style.borderColor = b === cb ? 'var(--fg)' : 'transparent');
          form.querySelector(`[name="${w.dataset.colors}"]`).value = cb.dataset.c;
        }
        const add = e.target.closest('[data-cl-add]');
        if (add) {
          const list = form.querySelector(`[data-cl="${add.dataset.clAdd}"]`);
          list.insertAdjacentHTML('beforeend', clItem({ id: uid() }));
          list.lastElementChild.querySelector('.input').focus();
        }
        const del = e.target.closest('[data-cl-del]');
        if (del) del.parentElement.remove();
      });
      form.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.matches('.cl-item .input')) {
          e.preventDefault();
          const list = e.target.closest('.cl-list');
          list.insertAdjacentHTML('beforeend', clItem({ id: uid() }));
          list.lastElementChild.querySelector('.input').focus();
        }
      });
      form.addEventListener('change', e => {
        if (e.target.tagName === 'SELECT') {
          const n = form.querySelector(`[data-new-for="${e.target.name}"]`);
          if (n) { n.hidden = e.target.value !== '__new'; if (!n.hidden) n.focus(); }
        }
        applyWhen();
        fields._onChange && fields._onChange(form);
      });
      applyWhen();
      const submit = async () => {
        const vals = readForm(form, fields);
        let ok = true;
        form.querySelectorAll('.errmsg').forEach(x => { x.hidden = true; });
        form.querySelectorAll('.input.err').forEach(x => x.classList.remove('err'));
        flatFields(fields).forEach(f => {
          const w = form.querySelector(`[data-field="${f.name}"]`);
          if (!w || w.hidden) return;
          let err = '';
          const val = vals[f.name];
          if (f.required && (val === '' || val == null || (Array.isArray(val) && !val.length))) err = `${f.label} is required.`;
          else if (f.type === 'money' && val !== '' && (!(val > 0))) err = 'Enter an amount greater than zero.';
          else if (f.type === 'money' && val > 1e12) err = 'That amount is too large.';
          else if (f.type === 'number' && val !== '' && f.min != null && val < f.min) err = `Must be at least ${f.min}.`;
          else if (f.validate) err = f.validate(val, vals) || '';
          if (err) {
            ok = false;
            const em = w.querySelector('.errmsg');
            if (em) { em.textContent = err; em.hidden = false; }
            const sel = w.querySelector('select.input');
            const newInp = sel && sel.value === '__new' ? w.querySelector(`[data-new-for="${f.name}"]`) : null;
            const inp = newInp || w.querySelector('.input');
            inp && inp.classList.add('err');
          }
        });
        if (!ok) { const first = form.querySelector('.input.err'); first && first.focus(); return; }
        try {
          const r = await onSubmit(vals);
          if (r !== false) m.close();
        } catch (e) {
          console.error(e);
          toast('Something went wrong while saving.', 'bad');
        }
      };
      el.querySelector('[data-submit]').onclick = submit;
      form.addEventListener('submit', e => { e.preventDefault(); submit(); });
      if (onDelete) el.querySelector('[data-del]').onclick = async () => { if (await onDelete()) m.close(); };
    },
  });
}

/* ---------- Charts ---------- */
export function cssv(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
export const SERIES = () => [cssv('--accent'), cssv('--accent-2'), cssv('--good'), cssv('--warn'), cssv('--bad'), '#e05fb0', '#14b8c4', '#a3a9c4', '#9a7b4f', '#6bbf59'];
export function destroyCharts() { S.charts.forEach(c => { try { c.destroy(); } catch { } }); S.charts = []; }

function deepMerge(a, b) {
  const o = Array.isArray(a) ? [...a] : { ...a };
  for (const k in b) {
    o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object'
      ? deepMerge(a[k], b[k])
      : b[k];
  }
  return o;
}

export function mkChart(el, cfg) {
  if (!el || typeof window.Chart === 'undefined') {
    if (el) el.parentElement.innerHTML = '<div class="empty"><p>Charts need the chart library to load.</p></div>';
    return null;
  }
  const fg = cssv('--muted'), grid = cssv('--border');
  window.Chart.defaults.font.family = cssv('--font');
  window.Chart.defaults.color = fg;
  const base = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 500 },
    plugins: {
      legend: { display: false, labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true, color: fg } },
      tooltip: { backgroundColor: cssv('--fg'), titleColor: cssv('--bg'), bodyColor: cssv('--bg'), padding: 10, cornerRadius: 8, displayColors: true, boxPadding: 4 },
    },
  };
  if (cfg.type === 'bar' || cfg.type === 'line') {
    base.scales = {
      x: { grid: { display: false }, border: { color: grid }, ticks: { color: fg, maxRotation: 0, autoSkipPadding: 10 } },
      y: { grid: { color: grid }, border: { display: false }, ticks: { color: fg }, beginAtZero: true },
    };
  }
  const c = new window.Chart(el, { ...cfg, options: deepMerge(base, cfg.options || {}) });
  S.charts.push(c);
  return c;
}
export const moneyTick = { callback: v => money(v, { compact: true }) };

/* ---------- Markdown (safe: escape first) ---------- */
export function md(src) {
  const lines = esc(src || '').split('\n');
  let out = '', list = null, inCode = false, para = [];
  const inline = s => s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\[\[([^[\]\n]+)\]\]/g, '<button type="button" class="wiki-link" data-wiki="$1">[[$1]]</button>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const flushP = () => { if (para.length) { out += `<p>${inline(para.join('<br>'))}</p>`; para = []; } };
  const closeL = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const l of lines) {
    if (l.trim().startsWith('```')) { flushP(); closeL(); out += inCode ? '</code></pre>' : '<pre><code>'; inCode = !inCode; continue; }
    if (inCode) { out += l + '\n'; continue; }
    let m;
    if (!l.trim()) { flushP(); closeL(); continue; }
    if ((m = l.match(/^(#{1,3})\s+(.*)/))) { flushP(); closeL(); out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; continue; }
    if (/^(-{3,}|\*{3,})$/.test(l.trim())) { flushP(); closeL(); out += '<hr>'; continue; }
    if ((m = l.match(/^&gt;\s?(.*)/))) { flushP(); closeL(); out += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
    if ((m = l.match(/^\s*[-*]\s+\[( |x)\]\s+(.*)/i))) { flushP(); if (list !== 'ul') { closeL(); out += '<ul>'; list = 'ul'; } out += `<li class="task"><input type="checkbox" disabled ${m[1].toLowerCase() === 'x' ? 'checked' : ''}>${inline(m[2])}</li>`; continue; }
    if ((m = l.match(/^\s*[-*]\s+(.*)/))) { flushP(); if (list !== 'ul') { closeL(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { flushP(); if (list !== 'ol') { closeL(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; continue; }
    closeL();
    para.push(l);
  }
  flushP(); closeL();
  if (inCode) out += '</code></pre>';
  return out;
}
export const stripMd = s => String(s || '').replace(/[#*`>\-\[\]_~]/g, '').replace(/\s+/g, ' ').trim();

/* ---------- Small render helpers ---------- */
export const empty = (icon, title, text, btn) => `<div class="empty">${ic(icon)}<b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ''}${btn || ''}</div>`;
export const progressBar = (p, cls = '') => `<div class="bar ${esc(cls)}"><i style="width:${clamp(p, 0, 100)}%"></i></div>`;
export function ring(p, color = 'var(--accent)', size = 64, label) {
  const cCol = safeColor(color, 'var(--accent)');
  const r = (size - 8) / 2, c = 2 * Math.PI * r;
  return `<div class="ring" style="width:${size}px;height:${size}px"><svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="var(--surface-3)" stroke-width="7" fill="none"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${cCol}" stroke-width="7" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - clamp(p, 0, 100) / 100)}" style="transition:stroke-dashoffset .6s ease"/></svg><b>${label ?? p + '%'}</b></div>`;
}

/* Ephemeral in-memory UI state (resets on page reload so tabs and dates never go stale). */
lsDel('ui');
export const UI = {};
export const setUI = (k, v) => { UI[k] = v; };
export const ui = (k, d) => UI[k] ?? d;
export const clearUI = (...keys) => { keys.forEach(k => delete UI[k]); };

export const monthNav = (key, label) => `<div class="row nowrap" style="gap:4px"><button class="btn icon sm" data-mnav="-1" aria-label="Previous month">${ic('left')}</button><button class="btn sm" data-mnav="0" style="min-width:130px">${esc(label)}</button><button class="btn icon sm" data-mnav="1" aria-label="Next month">${ic('right')}</button></div>`;
export function wireMonthNav(el, key, onRefresh) {
  el.querySelectorAll('[data-mnav]').forEach(b => b.onclick = () => {
    const n = +b.dataset.mnav;
    const todayYm = D.ym(D.today());
    const cur = ui(key, todayYm);
    const [y, m] = cur.split('-').map(Number);
    const nextYm = n === 0 ? todayYm : (() => { const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
    setUI(key, nextYm);
    onRefresh && onRefresh();
  });
}

/* ---------- Export helpers ---------- */
export function exportModal(title, filename, content, mime = 'text/plain') {
  openModal({
    title,
    size: 'lg',
    body: `<p class="muted">Download <b>${esc(filename)}</b>, or copy the text and save it yourself.</p><textarea class="input code-out" readonly>${esc(content)}</textarea>`,
    footer: `<button class="btn" data-dl>${ic('download')} Download</button><button class="btn primary" data-cp>${ic('copy')} Copy</button>`,
    onMount: (el) => {
      const ta = el.querySelector('textarea');
      el.querySelector('[data-cp]').onclick = () => {
        const fallback = () => { ta.focus(); ta.select(); toast('Text selected. Press Ctrl+C (or ⌘C) to copy.', 'info'); };
        try { navigator.clipboard.writeText(content).then(() => toast('Copied to clipboard'), fallback); } catch { fallback(); }
      };
      el.querySelector('[data-dl]').onclick = () => saveFile(filename, content, mime);
    },
  });
}

export const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export const toCSV = rows => rows.map(r => r.map(csvCell).join(',')).join('\n');

let _dl = null;
export const getDL = () => _dl || (_dl = (window.claude && window.claude.use) ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null));

export async function saveFile(filename, data, mime = 'application/octet-stream') {
  const dl = await getDL();
  if (dl) {
    try { await dl.save({ filename, data }); toast('Saved ' + filename); }
    catch (e) {
      if (e && e.code === 'declined') return;
      toast(e && e.code === 'host_unavailable' ? 'This app can\'t save files. Open My Life OS in a browser to download.' : 'Could not save the file here. Use Copy instead.', 'warn');
    }
    return;
  }
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: mime }));
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  } catch {
    toast('Download blocked here. Use Copy instead.', 'warn');
  }
}

export function excelExport(filename, rows, sheet = 'Sheet1') {
  if (typeof window.XLSX === 'undefined') {
    exportModal('Export (CSV)', filename.replace(/\.xlsx$/, '.csv'), toCSV(rows), 'text/csv');
    return;
  }
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(rows), sheet.slice(0, 31));
  saveFile(filename, window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}
