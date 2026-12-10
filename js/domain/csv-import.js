/* Bank / UPI CSV statement importer with auto-categorization and duplicate detection. */
import { S } from '../state.js';
import { $, esc, D, pad, money } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal } from '../core/ui.js';
import { save } from '../db.js';
import { matchCategoryRule } from './nlp.js';

export function parseCSVRows(text) {
  const rows = [];
  let row = [], cell = '', inQ = false;
  const s = String(text || '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(cell.trim()); cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

export function parseFlexDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && D.valid(s)) return s;
  let m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (m) {
    let a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    // Prefer DD/MM unless second segment > 12 (MM/DD)
    let dd = a, mm = b;
    if (b > 12 && a <= 12) { mm = a; dd = b; }
    const cand = `${y}-${pad(mm)}-${pad(dd)}`;
    if (D.valid(cand)) return cand;
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) {
    const cand = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
    if (D.valid(cand)) return cand;
  }
  return '';
}

function txFingerprint(date, amount, desc) {
  return `${date}|${Math.round(Math.abs(amount) * 100)}|${String(desc || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32)}`;
}

export function detectCSVColumns(csvText) {
  const rows = parseCSVRows(csvText);
  if (!rows.length) return { headers: [], cDate: -1, cDesc: -1, cAmt: -1, cDeb: -1, cCred: -1, cType: -1, cCat: -1, cMeth: -1 };
  const headers = rows[0];
  const hdr = headers.map(h => h.toLowerCase());
  const findCol = (...names) => hdr.findIndex(h => names.some(n => h.includes(n)));
  return {
    headers,
    cDate: findCol('date', 'txn date', 'posted', 'value date'),
    cDesc: findCol('desc', 'narration', 'particular', 'remark', 'memo', 'merchant', 'title', 'detail'),
    cAmt: findCol('amount', 'amt'),
    cDeb: findCol('debit', 'withdrawal', 'dr amt', 'paid'),
    cCred: findCol('credit', 'deposit', 'cr amt', 'received'),
    cType: findCol('type', 'dr/cr'),
    cCat: findCol('category'),
    cMeth: findCol('method', 'mode', 'account'),
  };
}

export function parseBankCSV(csvText, colMap = null) {
  const rows = parseCSVRows(csvText);
  if (rows.length < 2) return [];
  const det = detectCSVColumns(csvText);
  const cDate = colMap && colMap.cDate !== undefined ? colMap.cDate : det.cDate;
  const cDesc = colMap && colMap.cDesc !== undefined ? colMap.cDesc : det.cDesc;
  const cAmt = colMap && colMap.cAmt !== undefined ? colMap.cAmt : det.cAmt;
  const cDeb = colMap && colMap.cDeb !== undefined ? colMap.cDeb : det.cDeb;
  const cCred = colMap && colMap.cCred !== undefined ? colMap.cCred : det.cCred;
  const cType = colMap && colMap.cType !== undefined ? colMap.cType : det.cType;
  const cCat = det.cCat;
  const cMeth = det.cMeth;

  if (cDate < 0 || (cAmt < 0 && cDeb < 0 && cCred < 0)) return [];

  const existing = new Set(S.data.tx.map(t => txFingerprint(t.date, t.amount, t.desc || t.category)));
  const out = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const date = parseFlexDate(r[cDate]);
    if (!date) continue;
    const desc = (cDesc >= 0 ? r[cDesc] : '') || 'Imported transaction';
    let amount = 0, type = 'expense';

    const cleanNum = v => Number(String(v || '').replace(/[₹$€£,\s]/g, ''));
    if (cDeb >= 0 && cleanNum(r[cDeb]) > 0) {
      amount = cleanNum(r[cDeb]); type = 'expense';
    } else if (cCred >= 0 && cleanNum(r[cCred]) > 0) {
      amount = cleanNum(r[cCred]); type = 'income';
    } else if (cAmt >= 0) {
      const raw = cleanNum(r[cAmt]);
      if (!Number.isFinite(raw) || raw === 0) continue;
      if (raw < 0) { amount = Math.abs(raw); type = 'expense'; }
      else {
        amount = raw;
        const tStr = cType >= 0 ? String(r[cType] || '').toLowerCase() : '';
        type = /cr|credit|income|deposit|\+/.test(tStr) ? 'income' : /dr|debit|expense|withdraw|-/.test(tStr) ? 'expense' : (matchCategoryRule(desc)?.type || 'expense');
      }
    }
    if (!(amount > 0)) continue;

    const rule = matchCategoryRule(desc, type);
    const rawCat = cCat >= 0 ? r[cCat] : '';
    const category = rawCat || (rule ? rule.category : (type === 'income' ? (S.settings.incomeCats[0] || 'Other') : (S.settings.expenseCats[0] || 'Other')));
    const method = (cMeth >= 0 && r[cMeth]) ? r[cMeth] : (S.settings.methods[0] || '');
    const fp = txFingerprint(date, amount, desc);
    const dup = existing.has(fp);
    existing.add(fp); // prevent intra-file duplicates too
    out.push({ date, type, amount: Math.round(amount * 100) / 100, desc, category, method, dup, include: !dup });
  }
  return out;
}

export function openCsvImportModal(onDone) {
  let parsed = [];
  openModal({
    title: 'Import bank / UPI CSV',
    size: 'lg',
    body: `<div class="stack" style="gap:12px">
      <p class="muted" style="font-size:13px">Select or paste a CSV statement (columns like <code>Date, Description, Amount</code> or <code>Debit/Credit</code>). Rows are auto-categorized using your rules and checked for duplicates.</p>
      <div class="row"><input type="file" accept=".csv,text/csv" id="csv-file" class="input" style="padding:6px;flex:1"><button type="button" class="btn sm ghost" id="csv-sample">Use sample format</button></div>
      <textarea class="input code-out" id="csv-raw" style="min-height:95px" placeholder="Date,Description,Amount&#10;2026-12-08,Swiggy dinner,-340&#10;2026-12-07,Monthly Salary,50000"></textarea>
      <div id="csv-map" class="frow" hidden style="gap:8px;align-items:end"></div>
      <div id="csv-preview" class="stack" style="gap:8px"></div>
    </div>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-imp-go disabled>${ic('upload')} Import selected</button>`,
    onMount: (el, m) => {
      const raw = $('#csv-raw', el), mapEl = $('#csv-map', el), prev = $('#csv-preview', el), go = el.querySelector('[data-imp-go]');
      const cats = type => type === 'income' ? S.settings.incomeCats : S.settings.expenseCats;
      let colMap = null;

      const renderMapper = () => {
        const det = detectCSVColumns(raw.value);
        if (!det.headers.length) { mapEl.hidden = true; colMap = null; return; }
        if (!colMap) colMap = { cDate: det.cDate, cDesc: det.cDesc, cAmt: det.cAmt, cDeb: det.cDeb, cCred: det.cCred, cType: det.cType };
        mapEl.hidden = false;
        const opt = sel => `<option value="-1">(None)</option>` + det.headers.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h || `Col ${i + 1}`)}</option>`).join('');
        mapEl.innerHTML = `<div class="field"><label for="cm-date">Date col</label><select class="input sm" id="cm-date">${opt(colMap.cDate)}</select></div>
          <div class="field"><label for="cm-desc">Description col</label><select class="input sm" id="cm-desc">${opt(colMap.cDesc)}</select></div>
          <div class="field"><label for="cm-amt">Amount col</label><select class="input sm" id="cm-amt">${opt(colMap.cAmt)}</select></div>
          <div class="field"><label for="cm-deb">Debit col</label><select class="input sm" id="cm-deb">${opt(colMap.cDeb)}</select></div>
          <div class="field"><label for="cm-cred">Credit col</label><select class="input sm" id="cm-cred">${opt(colMap.cCred)}</select></div>`;
        [['#cm-date', 'cDate'], ['#cm-desc', 'cDesc'], ['#cm-amt', 'cAmt'], ['#cm-deb', 'cDeb'], ['#cm-cred', 'cCred']].forEach(([s, k]) => {
          $(s, mapEl).onchange = e => { colMap[k] = +e.target.value; renderPreview(); };
        });
      };

      const renderPreview = () => {
        parsed = parseBankCSV(raw.value, colMap);
        const selCount = parsed.filter(x => x.include).length;
        go.disabled = selCount === 0;
        go.innerHTML = `${ic('upload')} Import ${selCount || ''} selected`;
        if (!raw.value.trim()) { prev.innerHTML = ''; return; }
        if (!parsed.length) { prev.innerHTML = '<div class="banner warn" style="margin:0"><span>Could not recognize Date + Amount/Debit/Credit columns. Check your CSV header row.</span></div>'; return; }
        prev.innerHTML = `<div class="row" style="justify-content:space-between;font-size:12.5px"><span><b>${parsed.length}</b> rows parsed · <b>${parsed.filter(x => x.dup).length}</b> duplicate${parsed.filter(x => x.dup).length === 1 ? '' : 's'} skipped by default</span><span class="muted">${selCount} ready to import</span></div>
          <div class="table-wrap" style="max-height:240px;overflow:auto;border:1px solid var(--border);border-radius:10px">
            <table class="tbl"><thead><tr><th></th><th>Date</th><th>Description</th><th>Category</th><th class="r">Amount</th></tr></thead><tbody>
            ${parsed.map((r, i) => `<tr>
              <td><input type="checkbox" data-ci="${i}" ${r.include ? 'checked' : ''} style="accent-color:var(--accent)"></td>
              <td class="num" style="white-space:nowrap">${esc(D.fmt(r.date))}</td>
              <td><div>${esc(r.desc)}</div>${r.dup ? '<span class="pill warn">Duplicate</span>' : ''}</td>
              <td><select class="input sm" data-cc="${i}" style="min-width:110px">${[...new Set([...cats(r.type), r.category])].map(c => `<option ${c === r.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></td>
              <td class="r money ${r.type === 'income' ? 'good' : ''}" style="white-space:nowrap">${r.type === 'income' ? '+' : '−'}${money(r.amount, { dec: true })}</td>
            </tr>`).join('')}</tbody></table></div>`;
        prev.querySelectorAll('[data-ci]').forEach(cb => cb.onchange = () => {
          parsed[+cb.dataset.ci].include = cb.checked;
          const cnt = parsed.filter(x => x.include).length;
          go.disabled = cnt === 0;
          go.innerHTML = `${ic('upload')} Import ${cnt || ''} selected`;
        });
        prev.querySelectorAll('[data-cc]').forEach(sel => sel.onchange = () => {
          parsed[+sel.dataset.cc].category = sel.value;
        });
      };

      $('#csv-file', el).onchange = ev => {
        const f = ev.target.files[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = () => { raw.value = rd.result; colMap = null; renderMapper(); renderPreview(); };
        rd.readAsText(f);
      };
      $('#csv-sample', el).onclick = () => {
        raw.value = `Date,Description,Amount,Method\n${D.today()},Swiggy Lunch,-280,UPI\n${D.add(D.today(), -1)},Uber Airport Ride,-540,UPI\n${D.add(D.today(), -2)},Acme Payroll Salary,45000,Net banking`;
        colMap = null; renderMapper(); renderPreview();
      };
      raw.oninput = () => { colMap = null; renderMapper(); renderPreview(); };
      go.onclick = async () => {
        const toAdd = parsed.filter(x => x.include);
        if (!toAdd.length) return;
        go.disabled = true;
        for (const r of toAdd) {
          await save('tx', { type: r.type, amount: r.amount, category: r.category, date: r.date, method: r.method, desc: r.desc, recur: 'none' }, { silent: true });
        }
        m.close();
        onDone && onDone();
        toast(`Imported ${toAdd.length} transaction${toAdd.length === 1 ? '' : 's'}`, 'good');
      };
    },
  });
}
