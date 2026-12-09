/* Journal view: daily entries, mood tracker, prompts, 30-day mood trend. */
import { S } from '../state.js';
import { $, esc, clamp, D, DOW, debounce, pct } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, confirmDelete, mkChart, cssv, ui, setUI } from '../core/ui.js';
import { save, removeItem, byId } from '../db.js';
import { extractWikiLinks, attachWikiAutocomplete, wireWikiLinks } from '../domain/backlinks.js';
import { openReviewWizard } from './review.js';
import { VIEWS, refresh } from './registry.js';

export const MOODS = [
  { v: 1, label: 'Awful', color: '#e5484d' },
  { v: 2, label: 'Low', color: '#e8893a' },
  { v: 3, label: 'Okay', color: '#d9b43a' },
  { v: 4, label: 'Good', color: '#56c08a' },
  { v: 5, label: 'Great', color: '#1f9e70' },
];
const PROMPTS = ['What went well today?', 'What am I grateful for?', 'What drained my energy?', 'What did I learn?', 'What will I do differently tomorrow?'];
const moodFor = v => MOODS[clamp(Math.round(Number(v) || 3), 1, 5) - 1];

function miniCal(ym, sel, dotFn) {
  const start = D.weekStart(ym + '-01'), cells = [];
  for (let k = start; cells.length < 42; k = D.add(k, 1)) cells.push(k);
  const rows = D.ym(cells[35]) !== ym ? cells.slice(0, 35) : cells;
  return `<div class="mini-cal">${D.dowOrder().map(d => `<div class="dw">${DOW[d].slice(0, 2)}</div>`).join('')}${rows.map(k => { const c = dotFn(k); return `<button data-k="${k}" class="${D.ym(k) !== ym ? 'out' : ''} ${k === D.today() ? 'today' : ''} ${k === sel ? 'sel' : ''}">${D.parse(k).getDate()}${c ? `<i style="background:${c}"></i>` : ''}</button>`; }).join('')}</div>`;
}

VIEWS.journal = {
  title: 'Journal',
  icon: 'book',
  render(el) {
    const day = ui('jDate', D.today()), ym = ui('jMonth', D.ym(day));
    const entry = byId('journal', day);
    const q = ui('jQ', '');
    const entries = [...S.data.journal].sort((a, b) => b.id.localeCompare(a.id));
    let streak = 0, guard = 0;
    for (let k = byId('journal', D.today()) ? D.today() : D.add(D.today(), -1); byId('journal', k) && guard++ < 4000; k = D.add(k, -1)) streak++;
    const last30 = entries.filter(e => e.id >= D.add(D.today(), -29) && e.mood);
    el.innerHTML = `<div class="page-head"><div><h2>Journal</h2><p>${entries.length} entries · ${streak}-day writing streak</p></div><span class="spacer"></span><button class="btn" data-review>${ic('sparkle')} Review</button><button class="btn" data-jtoday>Today's entry</button></div>
      <div class="journal"><div class="stack" style="gap:16px">
        <div class="card"><div class="card-h"><h3>${D.ymLabel(ym)}</h3><span class="spacer"></span><button class="btn icon sm ghost" data-jm="-1" aria-label="Previous month">${ic('left')}</button><button class="btn icon sm ghost" data-jm="1" aria-label="Next month">${ic('right')}</button></div><div class="card-b">${miniCal(ym, day, k => { const e = byId('journal', k); return e ? (e.mood ? moodFor(e.mood).color : 'var(--faint)') : ''; })}</div></div>
        <div class="card"><div class="card-h"><h3>Mood · last 30 days</h3></div><div class="card-b">${last30.length ? `<div class="stack" style="gap:8px">${MOODS.slice().reverse().map(m => { const c = last30.filter(e => e.mood === m.v).length; return `<div class="row nowrap" style="font-size:13px"><span class="mood-dot" style="background:${m.color}"></span><span style="width:52px">${m.label}</span><div class="bar" style="flex:1"><i style="width:${pct(c, last30.length)}%;background:${m.color}"></i></div><span class="num muted" style="width:20px;text-align:right">${c}</span></div>`; }).join('')}</div>` : '<p class="muted" style="font-size:13px">Pick a mood with your entries to see patterns.</p>'}</div></div>
        <div class="card"><div class="card-h"><h3>Browse entries</h3></div><div class="card-b" style="padding-top:8px"><div class="search-inp" style="max-width:none;margin-bottom:8px">${ic('search')}<input class="input sm" id="j-q" placeholder="Search your journal…" value="${esc(q)}"></div><div id="j-list" style="max-height:300px;overflow-y:auto"></div></div></div>
      </div>
      <div class="stack" style="gap:16px"><div class="card"><div class="card-h" style="padding-bottom:8px"><button class="btn icon sm" data-jd="-1" aria-label="Previous day">${ic('left')}</button><h3 style="font-size:15px">${D.long(day)}</h3><button class="btn icon sm" data-jd="1" ${day >= D.today() ? 'disabled' : ''} aria-label="Next day">${ic('right')}</button><span class="spacer"></span><span class="faint" id="j-saved" style="font-size:12px">${entry ? 'Saved' : ''}</span>${entry ? `<button class="btn ghost icon sm danger" data-jdel aria-label="Delete entry">${ic('trash')}</button>` : ''}</div>
        <div class="card-b"><div class="field" style="margin-bottom:16px"><label>How are you feeling?</label><div class="seg-mood">${MOODS.map(m => `<button class="mood-btn ${entry && entry.mood === m.v ? 'on' : ''}" data-mood="${m.v}"><span class="mood-dot" style="background:${m.color}"></span>${m.label}</button>`).join('')}</div></div>
        <textarea class="j-text" id="j-text" placeholder="${esc(PROMPTS[D.parse(day).getDate() % PROMPTS.length])} Write freely. Only you can see this.">${esc(entry ? entry.body : '')}</textarea>
        <div class="row" id="j-links" style="gap:6px;margin-top:6px" hidden></div>
        <div class="row" style="justify-content:space-between;border-top:1px solid var(--border);padding-top:10px;margin-top:6px"><span class="muted" style="font-size:12px" id="j-wc"></span><div class="row" style="gap:6px">${PROMPTS.slice(0, 3).map(p => `<button class="btn sm ghost" data-prompt="${esc(p)}">${esc(p)}</button>`).join('')}</div></div></div></div>
        <div class="card"><div class="card-h"><h3>Mood trend</h3></div><div class="card-b"><div class="chart-box sm"><canvas id="ch-mood"></canvas></div></div></div></div></div>`;

    const setDay = k => { setUI('jDate', k); setUI('jMonth', D.ym(k)); refresh(); };
    el.querySelector('[data-review]').onclick = () => openReviewWizard('week');
    el.querySelector('[data-jtoday]').onclick = () => setDay(D.today());
    el.querySelectorAll('[data-jm]').forEach(b => b.onclick = () => { setUI('jMonth', D.ymAdd(ym, +b.dataset.jm)); refresh(); });
    el.querySelectorAll('[data-jd]').forEach(b => b.onclick = () => setDay(D.add(day, +b.dataset.jd)));
    el.querySelectorAll('.mini-cal [data-k]').forEach(b => b.onclick = () => { if (b.dataset.k > D.today()) return toast("You can't write entries for future dates.", 'info'); setDay(b.dataset.k); });

    const ta = $('#j-text', el);
    const wc = () => { const n = (ta.value.trim().match(/\S+/g) || []).length; $('#j-wc', el).textContent = `${n} word${n !== 1 ? 's' : ''}`; };
    const drawLinks = () => {
      const box = $('#j-links', el);
      if (!box) return;
      const ls = extractWikiLinks(ta.value);
      box.hidden = !ls.length;
      box.innerHTML = ls.length ? `<span class="muted" style="font-size:12px">Links:</span>${ls.map(t => `<button type="button" class="wiki-link" data-wiki="${esc(t)}">[[${esc(t)}]]</button>`).join('')}` : '';
      wireWikiLinks(box);
    };
    const getE = () => byId('journal', day) || { id: day, date: day, body: '', mood: 0 };
    let deleted = false;

    const drawJList = () => {
      if (!$('#j-q', el)) return;
      const qq = ($('#j-q', el).value || '').toLowerCase();
      const l = [...S.data.journal].sort((a, b) => b.id.localeCompare(a.id)).filter(e => !qq || (e.body || '').toLowerCase().includes(qq));
      $('#j-list', el).innerHTML = l.length ? l.slice(0, 60).map(e => `<div class="list-row clickable" data-je="${esc(e.id)}" style="padding:7px 6px">${e.mood ? `<span class="mood-dot" style="background:${moodFor(e.mood).color}"></span>` : '<span class="mood-dot" style="background:var(--surface-3)"></span>'}<div class="t"><div style="font-size:13px">${D.fmt(e.id)}</div><div class="meta">${esc((e.body || '').slice(0, 60)) || 'Mood only'}</div></div></div>`).join('') : `<p class="muted" style="font-size:13px">${qq ? 'No entries match.' : 'Your entries will appear here.'}</p>`;
      $('#j-list', el).querySelectorAll('[data-je]').forEach(r => r.onclick = () => setDay(r.dataset.je));
    };

    const persist = debounce(async () => {
      if (deleted || !el.isConnected) return;
      const e = getE();
      e.body = ta.value;
      if (!e.body.trim() && !e.mood) { if (byId('journal', day)) await removeItem('journal', day, { silent: true }); }
      else await save('journal', e, { silent: true });
      const js = $('#j-saved', el);
      if (js) js.textContent = 'Saved';
      drawJList();
    }, 500);

    ta.oninput = () => { $('#j-saved', el).textContent = 'Saving…'; wc(); drawLinks(); persist(); };
    wc();
    drawLinks();
    attachWikiAutocomplete(ta, { onInsert: () => ta.dispatchEvent(new Event('input')) });
    el.querySelectorAll('[data-mood]').forEach(b => b.onclick = async () => {
      persist.cancel();
      const e = getE();
      e.body = ta.value;
      e.mood = e.mood === +b.dataset.mood ? 0 : +b.dataset.mood;
      await save('journal', e);
    });
    el.querySelectorAll('[data-prompt]').forEach(b => b.onclick = () => {
      ta.value += (ta.value && !ta.value.endsWith('\n') ? '\n\n' : '') + b.dataset.prompt + '\n';
      ta.focus();
      ta.dispatchEvent(new Event('input'));
    });
    const del = el.querySelector('[data-jdel]');
    if (del) del.onclick = () => confirmDelete('journal entry', () => {
      deleted = true;
      persist.cancel();
      return removeItem('journal', day);
    });
    $('#j-q', el).oninput = debounce(e => { setUI('jQ', e.target.value); drawJList(); }, 150);
    drawJList();

    const days = D.range(D.add(D.today(), -29), D.today());
    mkChart($('#ch-mood', el), {
      type: 'line',
      data: {
        labels: days.map(D.short),
        datasets: [{
          data: days.map(k => { const e = byId('journal', k); return e && e.mood ? clamp(Number(e.mood), 1, 5) : null; }),
          borderColor: cssv('--accent'),
          backgroundColor: days.map(k => { const e = byId('journal', k); return e && e.mood ? moodFor(e.mood).color : 'transparent'; }),
          pointRadius: 5, pointBorderWidth: 0, tension: .3, spanGaps: true, borderWidth: 2,
        }],
      },
      options: {
        scales: { y: { min: 1, max: 5, ticks: { stepSize: 1, callback: v => (MOODS[v - 1] || {}).label || '' } }, x: { ticks: { maxTicksLimit: 6 } } },
        plugins: { tooltip: { callbacks: { label: c => ' ' + moodFor(c.raw).label } } },
      },
    });
  },
};
