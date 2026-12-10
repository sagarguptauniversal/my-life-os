/* Finance view: Overview, Transactions (including recurring), Budgets, Savings, Debts, Reports. */
import { S } from '../state.js';
import { $, esc, safeColor, splitPair, D, sum, groupBy, debounce, money, pct } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { openModal, confirmBox, confirmDelete, mkChart, cssv, SERIES, moneyTick, empty, progressBar, ring, ui, setUI, monthNav, wireMonthNav, exportModal, toCSV, excelExport } from '../core/ui.js';
import { save, removeItem, byId } from '../db.js';
import { F } from '../domain/finance.js';
import { openCsvImportModal } from '../domain/csv-import.js';
import { openTx, openBudget, openDebt, openSavings, openOpeningBalance, availableHint, openContribution, wireTxRows } from '../modals.js';
import { VIEWS, refresh } from './registry.js';

export function exportTransactions(list) {
  const rows = [
    ['Date', 'Type', 'Category', 'Description', 'Amount', 'Payment method', 'Notes'],
    ...[...list].sort((a, b) => a.date.localeCompare(b.date)).map(t => [t.date, t.type, t.category, t.desc || '', t.amount, t.method || '', t.note || '']),
  ];
  openModal({
    title: 'Export transactions',
    size: 'sm',
    body: `<p class="muted">${list.length} transactions (current filters). Choose a format.</p>`,
    footer: `<button class="btn" data-x="xls">Excel (.xlsx)</button><button class="btn primary" data-x="csv">CSV</button>`,
    onMount: (el, m) => el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => {
      m.close();
      b.dataset.x === 'csv'
        ? exportModal('Transactions (CSV)', `transactions-${D.today()}.csv`, toCSV(rows), 'text/csv')
        : excelExport(`transactions-${D.today()}.xlsx`, rows, 'Transactions');
    }),
  });
}

const FIN = {
  overview(el) {
    const ym = ui('finMonth', D.ym(D.today())), list = F.inMonth(ym), m = F.totals(list), prev = F.totals(F.inMonth(D.ymAdd(ym, -1)));
    const delta = (a, b) => b ? Math.round((a - b) / b * 100) : null;
    const de = delta(m.exp, prev.exp);
    const cats = F.byCategory(list);
    const bs = F.budgetStatus(ym);
    const needOpening = !F.opening() && (!S.data.tx.length || F.available() < 0);
    el.innerHTML = `<div class="toolbar">${monthNav('finMonth', D.ymLabel(ym))}<span class="spacer"></span><button class="btn sm" data-opening>${ic('wallet')} ${F.opening() ? `Opening balance: ${money(F.opening())}` : 'Set opening balance'}</button></div>
      ${needOpening ? `<div class="banner ${F.available() < 0 ? 'warn' : ''}" style="margin:0 0 16px">${ic('info')}<span><b>Starting fresh?</b> Enter the money you already have as your opening balance. It counts towards your balance without showing up as income.</span><button class="btn sm primary" data-opening style="margin-left:auto">Set opening balance</button></div>` : F.available() < 0 ? `<div class="banner warn" style="margin:0 0 16px">${ic('alert')}<span>${esc(availableHint())}</span></div>` : ''}
      <div class="kpis" style="margin-bottom:16px">
        <div class="card kpi"><div class="lbl">${ic('income')} Total income</div><div class="val good">${money(m.inc)}</div><div class="sub">${prev.inc ? `${delta(m.inc, prev.inc) >= 0 ? '▲' : '▼'} ${Math.abs(delta(m.inc, prev.inc))}% vs last month` : 'This month'}</div></div>
        <div class="card kpi"><div class="lbl">${ic('expense')} Total expenses</div><div class="val">${money(m.exp)}</div><div class="sub">${de == null ? 'This month' : `<span class="${de > 0 ? 'bad' : 'good'}">${de > 0 ? '▲' : '▼'} ${Math.abs(de)}%</span> vs last month`}</div></div>
        <div class="card kpi"><div class="lbl">${ic('piggy')} Net savings</div><div class="val ${m.net < 0 ? 'bad' : ''}">${money(m.net, { sign: true })}</div><div class="sub">Income minus expenses</div></div>
        <div class="card kpi"><div class="lbl">${ic('chart')} Savings rate</div><div class="val">${m.inc ? m.rate + '%' : '—'}</div><div class="sub">${m.inc ? (m.rate >= 20 ? 'Healthy' : m.rate >= 0 ? 'Room to improve' : 'Spending exceeds income') : 'Add income to calculate'}</div></div>
        <div class="card kpi ${F.available() < 0 ? '' : 'accent'}"><div class="lbl">${ic('wallet')} Available balance</div><div class="val ${F.available() < 0 ? 'bad' : ''}">${money(F.available())}</div><div class="sub">Balance ${money(F.balance())} − saved ${money(F.saved())}${F.opening() ? ` · incl. opening ${money(F.opening())}` : ''}</div></div>
        <div class="card kpi"><div class="lbl">${ic('swap')} Owed to you</div><div class="val">${money(F.owedToMe())}</div><div class="sub">You owe ${money(F.iOwe())}</div></div>
      </div>
      <div class="dash">
        <div class="card w-8"><div class="card-h"><h3>Income vs expenses</h3><span class="spacer"></span><span class="muted" style="font-size:12px">Last 6 months</span></div><div class="card-b"><div class="chart-box"><canvas id="ch-ive"></canvas></div></div></div>
        <div class="card w-4"><div class="card-h"><h3>By category</h3></div><div class="card-b">${cats.length ? `<div class="chart-box sm" style="height:160px"><canvas id="ch-cat"></canvas></div><div class="legend" style="margin-top:12px">${cats.slice(0, 6).map(([c, v], i) => `<div class="li"><span class="dotc" style="background:${SERIES()[i % 10]}"></span>${esc(c)} <span class="faint">${pct(v, m.exp)}%</span><span class="v">${money(v)}</span></div>`).join('')}</div>` : empty('wallet', 'No expenses', `Nothing spent in ${D.ymLabel(ym)}.`)}</div></div>
        <div class="card w-8"><div class="card-h"><h3>Spending trend</h3><span class="spacer"></span><span class="muted" style="font-size:12px">Cumulative, this vs last month</span></div><div class="card-b"><div class="chart-box"><canvas id="ch-trend"></canvas></div></div></div>
        <div class="card w-4"><div class="card-h"><h3>Budgets</h3><span class="spacer"></span><button class="btn sm ghost" data-gob>Manage</button></div><div class="card-b">${bs.length ? `<div class="stack">${bs.slice(0, 6).map(b => `<div><div class="row nowrap" style="justify-content:space-between;font-size:13px;margin-bottom:5px"><span style="font-weight:550">${esc(b.category)}</span><span class="num ${b.level === 'good' ? 'muted' : b.level}">${money(b.spent)} / ${money(b.limit)}</span></div>${progressBar(b.pct, b.level)}</div>`).join('')}</div>` : empty('target', 'No budgets set', 'Set monthly limits to get warnings before you overspend.', '<button class="btn sm primary" data-addb>Set a budget</button>')}</div></div>
      </div>`;
    wireMonthNav(el, 'finMonth', refresh);
    el.querySelectorAll('[data-opening]').forEach(b => b.onclick = openOpeningBalance);
    const gb = el.querySelector('[data-gob]'); if (gb) gb.onclick = () => { setUI('finTab', 'budgets'); refresh(); };
    const ab = el.querySelector('[data-addb]'); if (ab) ab.onclick = () => openBudget();
    const months = [-5, -4, -3, -2, -1, 0].map(n => D.ymAdd(ym, n)), mt = months.map(x => F.totals(F.inMonth(x)));
    mkChart($('#ch-ive', el), { type: 'bar', data: { labels: months.map(x => D.ymLabel(x, true)), datasets: [{ label: 'Income', data: mt.map(x => x.inc), backgroundColor: cssv('--good'), borderRadius: 6, maxBarThickness: 26 }, { label: 'Expenses', data: mt.map(x => x.exp), backgroundColor: cssv('--accent'), borderRadius: 6, maxBarThickness: 26 }] }, options: { plugins: { legend: { display: true, position: 'bottom' }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${money(c.raw)}` } } }, scales: { y: { ticks: moneyTick } } } });
    if (cats.length) mkChart($('#ch-cat', el), { type: 'doughnut', data: { labels: cats.map(c => c[0]), datasets: [{ data: cats.map(c => c[1]), backgroundColor: SERIES(), borderWidth: 0 }] }, options: { cutout: '68%', plugins: { tooltip: { callbacks: { label: c => ` ${c.label}: ${money(c.raw)}` } } } } });
    const cum = (mm) => { const n = D.daysInMonth(mm), arr = []; let acc = 0; const by = groupBy(F.inMonth(mm).filter(t => t.type === 'expense'), t => +t.date.slice(8)); const lim = mm === D.ym(D.today()) ? +D.today().slice(8) : n; for (let d = 1; d <= n; d++) { acc += sum(by[d] || [], t => t.amount); arr.push(d <= lim ? acc : null); } return arr; };
    const cur = cum(ym), pv = cum(D.ymAdd(ym, -1));
    mkChart($('#ch-trend', el), { type: 'line', data: { labels: Array.from({ length: Math.max(cur.length, pv.length) }, (_, i) => i + 1), datasets: [{ label: D.ymLabel(ym, true), data: cur, borderColor: cssv('--accent'), backgroundColor: cssv('--accent-soft'), fill: true, tension: .3, pointRadius: 0, borderWidth: 2.5 }, { label: D.ymLabel(D.ymAdd(ym, -1), true), data: pv, borderColor: cssv('--faint'), borderDash: [5, 4], tension: .3, pointRadius: 0, borderWidth: 1.5 }] }, options: { interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: true, position: 'bottom' }, tooltip: { callbacks: { title: c => 'Day ' + c[0].label, label: c => ` ${c.dataset.label}: ${money(c.raw)}` } } }, scales: { y: { ticks: moneyTick }, x: { ticks: { maxTicksLimit: 10 } } } } });
  },

  transactions(el) {
    const f = ui('txFilter', { q: '', type: '', cat: '', method: '', period: 'month', sort: 'date-desc' });
    const ym = ui('finMonth', D.ym(D.today()));
    const allCats = [...new Set([...S.settings.expenseCats, ...S.settings.incomeCats, ...S.data.tx.map(t => t.category)])];
    el.innerHTML = `<div class="toolbar">
      <div class="search-inp">${ic('search')}<input class="input sm" id="tx-q" placeholder="Search description, notes…" value="${esc(f.q)}"></div>
      <select class="input sm" id="tx-period"><option value="month" ${f.period === 'month' ? 'selected' : ''}>${D.ymLabel(ym)}</option><option value="year" ${f.period === 'year' ? 'selected' : ''}>Year ${ym.slice(0, 4)}</option><option value="all" ${f.period === 'all' ? 'selected' : ''}>All time</option></select>
      ${f.period === 'month' ? monthNav('finMonth', '').replace('style="min-width:130px"', 'hidden') : ''}
      <select class="input sm" id="tx-type"><option value="">All types</option><option value="income" ${f.type === 'income' ? 'selected' : ''}>Income</option><option value="expense" ${f.type === 'expense' ? 'selected' : ''}>Expenses</option></select>
      <select class="input sm" id="tx-cat"><option value="">All categories</option>${allCats.map(c => `<option ${f.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <select class="input sm" id="tx-method"><option value="">All methods</option>${S.settings.methods.map(c => `<option ${f.method === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <select class="input sm" id="tx-sort"><option value="date-desc">Newest first</option><option value="date-asc">Oldest first</option><option value="amt-desc">Largest amount</option><option value="amt-asc">Smallest amount</option></select>
      <span class="spacer"></span><button class="btn sm" data-imp>${ic('upload')} Import CSV</button><button class="btn sm" data-exp>${ic('download')} Export</button></div>
      <div class="card"><div id="tx-sum" class="row" style="padding:12px 16px;border-bottom:1px solid var(--border);gap:20px;font-size:13px"></div><div class="table-wrap" id="tx-table"></div></div>`;
    $('#tx-sort', el).value = f.sort;
    wireMonthNav(el, 'finMonth', refresh);
    const filtered = () => {
      let l = S.data.tx;
      if (f.period === 'month') l = l.filter(t => D.ym(t.date) === ym);
      else if (f.period === 'year') l = l.filter(t => t.date.startsWith(ym.slice(0, 4)));
      if (f.type) l = l.filter(t => t.type === f.type);
      if (f.cat) l = l.filter(t => t.category === f.cat);
      if (f.method) l = l.filter(t => t.method === f.method);
      if (f.q) { const q = f.q.toLowerCase(); l = l.filter(t => [t.desc, t.note, t.category, t.method, String(t.amount)].join(' ').toLowerCase().includes(q)); }
      const [k, d] = f.sort.split('-');
      const s = d === 'asc' ? 1 : -1;
      return [...l].sort((a, b) => k === 'amt' ? s * (a.amount - b.amount) : s * (a.date.localeCompare(b.date) || a.createdAt - b.createdAt));
    };
    const draw = () => {
      const l = filtered(), t = F.totals(l);
      $('#tx-sum', el).innerHTML = `<span><span class="muted">${l.length} transactions</span></span><span>Income <b class="money good">${money(t.inc, { dec: true })}</b></span><span>Expenses <b class="money">${money(t.exp, { dec: true })}</b></span><span>Net <b class="money ${t.net < 0 ? 'bad' : ''}">${money(t.net, { sign: true, dec: true })}</b></span>`;
      $('#tx-table', el).innerHTML = l.length ? `<table class="tbl"><thead><tr><th>Date</th><th>Description</th><th>Category</th><th class="hide-sm">Method</th><th class="r">Amount</th><th></th></tr></thead><tbody>${l.map(tx => `<tr data-tx="${esc(tx.id)}" class="clickable"><td class="num" style="white-space:nowrap">${D.fmt(tx.date)}</td><td><div style="font-weight:520">${esc(tx.desc || '—')}${tx.recur && tx.recur !== 'none' ? ` <span class="pill accent" title="Repeats ${esc(tx.recur)}">${ic('repeat')} ${esc(tx.recur)}</span>` : ''}${tx.split && tx.splitOwed > 0 ? ` <span class="pill info" title="Shared expense">${ic('split')} ${esc(tx.splitPerson || 'Split')} · ${money(tx.splitOwed)}</span>` : ''}</div>${tx.note ? `<div class="muted" style="font-size:12px">${esc(tx.note)}</div>` : ''}</td><td><span class="pill ${tx.type === 'income' ? 'good' : ''}">${esc(tx.category)}</span></td><td class="muted hide-sm">${esc(tx.method || '')}</td><td class="r money ${tx.type === 'income' ? 'good' : ''}" style="font-weight:600;white-space:nowrap">${tx.type === 'income' ? '+' : '−'}${money(tx.amount, { dec: true })}</td><td class="acts"><button class="btn ghost icon sm" data-del-tx="${esc(tx.id)}" aria-label="Delete">${ic('trash')}</button></td></tr>`).join('')}</tbody></table>` : empty('search', S.data.tx.length ? 'No matching transactions' : 'No transactions yet', S.data.tx.length ? 'Try a different search or filter.' : 'Add income or an expense to get started.', S.data.tx.length ? '' : '<button class="btn primary sm" data-new>Add transaction</button>');
      wireTxRows(el);
      el.querySelectorAll('[data-del-tx]').forEach(b => b.onclick = e => {
        e.stopPropagation();
        const tx = byId('tx', b.dataset.delTx);
        confirmDelete('transaction', () => removeItem('tx', tx.id));
      });
      const n = el.querySelector('[data-new]');
      if (n) n.onclick = () => openTx();
    };
    const upd = () => { setUI('txFilter', f); draw(); };
    $('#tx-q', el).oninput = debounce(e => { f.q = e.target.value; upd(); }, 150);
    [['tx-type', 'type'], ['tx-cat', 'cat'], ['tx-method', 'method'], ['tx-sort', 'sort']].forEach(([id, k]) => $('#' + id, el).onchange = e => { f[k] = e.target.value; upd(); });
    $('#tx-period', el).onchange = e => { f.period = e.target.value; setUI('txFilter', f); refresh(); };
    el.querySelector('[data-imp]').onclick = () => openCsvImportModal(refresh);
    el.querySelector('[data-exp]').onclick = () => exportTransactions(filtered());
    draw();
  },

  budgets(el) {
    const ym = ui('finMonth', D.ym(D.today())), bs = F.budgetStatus(ym);
    const cats = F.byCategory(F.inMonth(ym)).filter(([c]) => !S.data.budgets.some(b => b.category === c));
    const tl = sum(bs, b => b.limit), ts = sum(bs, b => b.spent);
    const dim = D.daysInMonth(ym), dayN = ym === D.ym(D.today()) ? +D.today().slice(8) : dim;
    el.innerHTML = `<div class="toolbar">${monthNav('finMonth', D.ymLabel(ym))}<span class="spacer"></span><button class="btn primary sm" data-addb>${ic('plus')} Add budget</button></div>
      ${bs.length ? `<div class="card" style="padding:18px;margin-bottom:16px"><div class="row" style="justify-content:space-between;margin-bottom:10px"><div><div class="eyebrow">Total budgeted</div><div class="num" style="font-size:22px;font-weight:600">${money(ts)} <span class="muted" style="font-size:14px">of ${money(tl)}</span></div></div><div style="text-align:right"><div class="eyebrow">Remaining</div><div class="num ${tl - ts < 0 ? 'bad' : 'good'}" style="font-size:22px;font-weight:600">${money(tl - ts)}</div></div></div>${progressBar(pct(ts, tl), pct(ts, tl) >= 100 ? 'bad' : pct(ts, tl) >= 80 ? 'warn' : '')}<div class="muted" style="font-size:12px;margin-top:8px">${dayN} of ${dim} days elapsed (${pct(dayN, dim)}%). Pace-wise you should be under ${pct(dayN, dim)}% spent.</div></div>
      <div class="grid g-auto">${bs.map(b => `<div class="card" style="padding:16px"><div class="row nowrap" style="margin-bottom:10px"><b style="flex:1">${esc(b.category)}</b>${b.level !== 'good' ? `<span class="pill ${b.level}">${b.pct >= 100 ? 'Over budget' : 'Near limit'}</span>` : ''}<button class="btn ghost icon sm" data-eb="${esc(b.id)}" aria-label="Edit budget">${ic('edit')}</button></div><div class="row nowrap" style="justify-content:space-between;align-items:baseline;margin-bottom:8px"><span class="num" style="font-size:20px;font-weight:600">${money(b.spent)}</span><span class="muted num">of ${money(b.limit)}</span></div>${progressBar(b.pct, b.level)}<div class="row" style="justify-content:space-between;margin-top:8px;font-size:12px"><span class="muted">${b.pct}% used</span><span class="${b.limit - b.spent < 0 ? 'bad' : 'muted'}">${b.limit - b.spent < 0 ? money(b.spent - b.limit) + ' over' : money(b.limit - b.spent) + ' left'}</span></div></div>`).join('')}</div>` : `<div class="card">${empty('target', 'No budgets yet', 'Give each spending category a monthly limit. You will see warnings at 80% and when you go over.', '<button class="btn primary" data-addb>Set your first budget</button>')}</div>`}
      ${cats.length ? `<div class="card" style="margin-top:16px"><div class="card-h"><h3>Spending without a budget</h3></div><div class="card-b flush">${cats.map(([c, v]) => `<div class="list-row"><div class="t"><div>${esc(c)}</div></div><span class="money">${money(v)}</span><button class="btn sm" data-qb="${esc(c)}">Set budget</button></div>`).join('')}</div></div>` : ''}`;
    wireMonthNav(el, 'finMonth', refresh);
    el.querySelectorAll('[data-addb]').forEach(b => b.onclick = () => openBudget());
    el.querySelectorAll('[data-eb]').forEach(b => b.onclick = () => openBudget(byId('budgets', b.dataset.eb)));
    el.querySelectorAll('[data-qb]').forEach(b => b.onclick = () => openBudget({ category: b.dataset.qb }));
  },

  savings(el) {
    const pots = S.data.savings, total = F.saved(), target = sum(pots, p => p.target);
    el.innerHTML = `<div class="toolbar"><div class="row" style="gap:24px"><div><div class="eyebrow">Total saved</div><div class="num" style="font-size:22px;font-weight:600">${money(total)}</div></div><div><div class="eyebrow">Combined target</div><div class="num" style="font-size:22px;font-weight:600">${money(target)}</div></div><div><div class="eyebrow">Available to spend</div><div class="num" style="font-size:22px;font-weight:600${F.available() < 0 ? ';color:var(--bad)' : ''}">${money(F.available())}</div></div></div><span class="spacer"></span><button class="btn primary sm" data-adds>${ic('plus')} New savings pot</button></div>
      <p class="muted" style="margin:-6px 0 16px;font-size:12.5px">Money you move into a pot is set aside from your balance, so "Available to spend" goes down.</p>
      ${F.available() < 0 ? `<div class="banner warn" style="margin:0 0 16px">${ic('alert')}<span>${esc(availableHint())}</span>${!F.opening() ? `<button class="btn sm" data-opening style="margin-left:auto">Set opening balance</button>` : ''}</div>` : ''}
      ${pots.length ? `<div class="grid g-auto">${pots.map(p => { const s = sum(p.contributions || [], c => c.amount), pc = pct(s, p.target); const left = p.deadline ? D.diff(D.today(), p.deadline) : null; const perMonth = left > 0 && p.target > s ? (p.target - s) / Math.max(1, left / 30.4) : 0; const pCol = safeColor(p.color, 'var(--accent)'); return `<div class="card" style="padding:16px;display:flex;flex-direction:column;gap:12px"><div class="row nowrap"><span class="dotc" style="background:${pCol};width:12px;height:12px"></span><b style="flex:1">${esc(p.name)}</b>${pc >= 100 ? '<span class="pill good">Reached</span>' : ''}<button class="btn ghost icon sm" data-es="${esc(p.id)}" aria-label="Edit">${ic('edit')}</button></div><div class="row nowrap" style="align-items:center;gap:14px">${ring(pc, pCol, 64)}<div><div class="num" style="font-size:19px;font-weight:600">${money(s)}</div><div class="muted" style="font-size:12.5px">of ${money(p.target)}${p.deadline ? ` · by ${D.fmt(p.deadline)}` : ''}</div>${perMonth ? `<div class="muted" style="font-size:12px">Save ~${money(perMonth)}/month to hit it</div>` : ''}</div></div><div class="row"><button class="btn sm primary" data-cs="${esc(p.id)}">${ic('plus')} Add / withdraw</button><button class="btn sm ghost" data-hs="${esc(p.id)}">History (${(p.contributions || []).length})</button></div><div data-hist="${esc(p.id)}" hidden>${(p.contributions || []).slice().reverse().map(c => `<div class="row nowrap" style="font-size:12.5px;padding:4px 0;border-top:1px solid var(--border)"><span class="muted num">${D.fmt(c.date)}</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis">${esc(c.note || '')}</span><span class="money ${c.amount < 0 ? 'bad' : 'good'}">${money(c.amount, { sign: true })}</span><button class="btn ghost icon sm" data-dc="${esc(p.id)}:${esc(c.id)}" aria-label="Remove entry">${ic('x')}</button></div>`).join('') || '<div class="muted" style="font-size:12px">No entries yet</div>'}</div></div>`; }).join('')}</div>` : `<div class="card">${empty('piggy', 'No savings pots yet', 'Create pots for goals like an emergency fund, a laptop or a trip, then add money as you save.', '<button class="btn primary" data-adds>Create a savings pot</button>')}</div>`}`;
    el.querySelectorAll('[data-adds]').forEach(b => b.onclick = () => openSavings());
    el.querySelectorAll('[data-opening]').forEach(b => b.onclick = openOpeningBalance);
    el.querySelectorAll('[data-es]').forEach(b => b.onclick = () => openSavings(byId('savings', b.dataset.es)));
    el.querySelectorAll('[data-cs]').forEach(b => b.onclick = () => openContribution(byId('savings', b.dataset.cs)));
    el.querySelectorAll('[data-hs]').forEach(b => b.onclick = () => { const h = el.querySelector(`[data-hist="${b.dataset.hs}"]`); h.hidden = !h.hidden; });
    el.querySelectorAll('[data-dc]').forEach(b => b.onclick = async () => {
      const [pid, cid] = splitPair(b.dataset.dc);
      const p = byId('savings', pid);
      if (await confirmBox({ title: 'Remove entry?', message: 'This contribution will be removed from the pot.', okText: 'Remove' })) {
        p.contributions = p.contributions.filter(c => c.id !== cid);
        save('savings', p);
      }
    });
  },

  debts(el) {
    const showSettled = ui('showSettled', false);
    const list = S.data.debts.filter(d => showSettled || !d.settled);
    const col = (dir, title, total, cls) => {
      const items = list.filter(d => d.direction === dir).sort((a, b) => (a.settled - b.settled) || (a.due || '9').localeCompare(b.due || '9'));
      return `<div class="card"><div class="card-h"><h3>${title}</h3><span class="spacer"></span><span class="money ${cls}" style="font-weight:600">${money(total)}</span></div><div class="card-b flush">${items.length ? items.map(d => `<div class="list-row ${d.settled ? 'done' : ''}"><button class="check round ${d.settled ? 'on' : ''}" data-settle="${esc(d.id)}" aria-label="Mark settled">${ic('check')}</button><div class="t clickable" data-ed="${esc(d.id)}"><div>${esc(d.person)}${d.txId ? ` <span class="pill info" style="height:18px;font-size:10.5px">${ic('split')} Split</span>` : ''}</div><div class="meta">${esc(d.note || '')}${d.due ? ` · <span class="${!d.settled && d.due < D.today() ? 'bad' : ''}">due ${D.rel(d.due)}</span>` : ''}${d.date ? ' · ' + D.fmt(d.date) : ''}</div></div><span class="money" style="font-weight:600">${money(d.amount)}</span></div>`).join('') : empty('swap', 'Nothing here', dir === 'owed' ? 'Money you lent will show up here.' : 'Money you borrowed will show up here.')}</div></div>`;
    };
    el.innerHTML = `<div class="toolbar"><button class="btn primary sm" data-ad="owed">${ic('plus')} Someone owes me</button><button class="btn sm" data-ad="owe">${ic('plus')} I owe someone</button><span class="spacer"></span><label class="row nowrap" style="gap:8px;font-size:13px"><button class="switch ${showSettled ? 'on' : ''}" role="switch" aria-checked="${!!showSettled}" data-ss aria-label="Show settled"></button>Show settled</label></div>
      <div class="grid g2">${col('owed', 'Others owe me', F.owedToMe(), 'good')}${col('owe', 'I owe others', F.iOwe(), 'bad')}</div>`;
    el.querySelectorAll('[data-ad]').forEach(b => b.onclick = () => openDebt(null, b.dataset.ad));
    el.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => openDebt(byId('debts', b.dataset.ed)));
    el.querySelectorAll('[data-settle]').forEach(b => b.onclick = () => { const d = byId('debts', b.dataset.settle); d.settled = !d.settled; save('debts', d); if (d.settled) toast(`Marked ${d.person} as settled`); });
    el.querySelector('[data-ss]').onclick = () => { setUI('showSettled', !showSettled); refresh(); };
  },

  reports(el) {
    const years = [...new Set([String(D.parts(D.now()).year), ...S.data.tx.map(t => t.date.slice(0, 4))])].sort().reverse();
    const y = ui('repYear', years[0]);
    const months = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
    const rows = months.map(m => ({ m, ...F.totals(F.inMonth(m)) }));
    const yt = F.totals(S.data.tx.filter(t => t.date.startsWith(y)));
    const cats = F.byCategory(S.data.tx.filter(t => t.date.startsWith(y)));
    const incCats = Object.entries(groupBy(S.data.tx.filter(t => t.date.startsWith(y) && t.type === 'income'), t => t.category)).map(([c, l]) => [c, sum(l, t => t.amount)]).sort((a, b) => b[1] - a[1]);
    const active = rows.filter(r => r.inc || r.exp);
    el.innerHTML = `<div class="toolbar"><select class="input sm" id="rep-y">${years.map(x => `<option ${x === y ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select><span class="spacer"></span><button class="btn sm" data-csv>${ic('download')} CSV report</button><button class="btn sm" data-xls>${ic('download')} Excel report</button></div>
      <div class="kpis k4">
        <div class="card kpi"><div class="lbl">Income ${esc(y)}</div><div class="val good">${money(yt.inc)}</div></div>
        <div class="card kpi"><div class="lbl">Expenses ${esc(y)}</div><div class="val">${money(yt.exp)}</div></div>
        <div class="card kpi"><div class="lbl">Net savings ${esc(y)}</div><div class="val ${yt.net < 0 ? 'bad' : ''}">${money(yt.net, { sign: true })}</div></div>
        <div class="card kpi"><div class="lbl">Avg monthly spend</div><div class="val">${money(active.length ? yt.exp / active.length : 0)}</div><div class="sub">Savings rate ${yt.inc ? yt.rate + '%' : '—'}</div></div>
      </div>
      <div class="dash"><div class="card w-8"><div class="card-h"><h3>Monthly summary · ${esc(y)}</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>Month</th><th class="r">Income</th><th class="r">Expenses</th><th class="r">Net</th><th class="r">Savings rate</th></tr></thead><tbody>${rows.map(r => `<tr class="${r.inc || r.exp ? 'clickable' : ''}" data-rm="${r.m}"><td>${D.ymLabel(r.m)}</td><td class="r money good">${r.inc ? money(r.inc) : '<span class="faint">—</span>'}</td><td class="r money">${r.exp ? money(r.exp) : '<span class="faint">—</span>'}</td><td class="r money ${r.net < 0 ? 'bad' : ''}">${r.inc || r.exp ? money(r.net, { sign: true }) : '<span class="faint">—</span>'}</td><td class="r num">${r.inc ? r.rate + '%' : '<span class="faint">—</span>'}</td></tr>`).join('')}<tr style="font-weight:650"><td>Total</td><td class="r money good">${money(yt.inc)}</td><td class="r money">${money(yt.exp)}</td><td class="r money">${money(yt.net, { sign: true })}</td><td class="r num">${yt.inc ? yt.rate + '%' : '—'}</td></tr></tbody></table></div></div>
      <div class="w-4 stack" style="gap:16px"><div class="card"><div class="card-h"><h3>Expenses by category</h3></div><div class="card-b">${cats.length ? `<div class="stack" style="gap:10px">${cats.map(([c, v]) => `<div><div class="row nowrap" style="justify-content:space-between;font-size:13px;margin-bottom:4px"><span>${esc(c)}</span><span class="num">${money(v)} <span class="faint">${pct(v, yt.exp)}%</span></span></div>${progressBar(pct(v, cats[0][1]))}</div>`).join('')}</div>` : '<p class="muted">No expenses this year.</p>'}</div></div>
      <div class="card"><div class="card-h"><h3>Income sources</h3></div><div class="card-b">${incCats.length ? `<div class="legend">${incCats.map(([c, v], i) => `<div class="li"><span class="dotc" style="background:${SERIES()[i]}"></span>${esc(c)}<span class="v">${money(v)}</span></div>`).join('')}</div>` : '<p class="muted">No income this year.</p>'}</div></div></div></div>`;
    $('#rep-y', el).onchange = e => { setUI('repYear', e.target.value); refresh(); };
    el.querySelectorAll('[data-rm]').forEach(r => r.onclick = () => { if (!r.classList.contains('clickable')) return; setUI('finMonth', r.dataset.rm); setUI('finTab', 'overview'); refresh(); });
    const table = [['Month', 'Income', 'Expenses', 'Net', 'Savings rate %'], ...rows.map(r => [D.ymLabel(r.m), r.inc, r.exp, r.net, r.inc ? r.rate : '']), ['Total', yt.inc, yt.exp, yt.net, yt.inc ? yt.rate : ''], [], ['Category', 'Spent'], ...cats];
    el.querySelector('[data-csv]').onclick = () => exportModal(`Financial report ${y} (CSV)`, `finance-report-${y}.csv`, toCSV(table), 'text/csv');
    el.querySelector('[data-xls]').onclick = () => excelExport(`finance-report-${y}.xlsx`, table, `Report ${y}`);
  },
};

VIEWS.finance = {
  title: 'Finance',
  icon: 'wallet',
  render(el) {
    const tab = ui('finTab', 'overview');
    const tabs = [['overview', 'Overview'], ['transactions', 'Transactions'], ['budgets', 'Budgets'], ['savings', 'Savings'], ['debts', 'Owed & lent'], ['reports', 'Reports']];
    el.innerHTML = `<div class="page-head"><div><h2>Finance</h2><p>Income, spending, budgets and savings in ${esc(S.settings.currency)}.</p></div><span class="spacer"></span><button class="btn" data-add="income">${ic('income')} Income</button><button class="btn primary" data-add="expense">${ic('expense')} Expense</button></div>
      <div class="toolbar"><div class="tabs">${tabs.map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div></div><div id="fin-body"></div>`;
    el.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { setUI('finTab', b.dataset.tab); refresh(); });
    el.querySelectorAll('[data-add]').forEach(b => b.onclick = () => openTx(null, { type: b.dataset.add }));
    FIN[tab]($('#fin-body', el));
  },
};
