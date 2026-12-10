/* RFC 5545 (.ics) Calendar Exporter for Events, Tasks, and Important Dates. */
import { S } from '../state.js';
import { $, esc, D, pad } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { saveFile, toast, openModal } from '../core/ui.js';
import { save } from '../db.js';
import { importantDatesOn } from './calendar.js';

function icsEsc(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function icsDateBasic(k) {
  return String(k || '').replace(/-/g, '');
}

function icsDateTimeLocal(k, hm) {
  const [h, m] = String(hm || '09:00').split(':').map(Number);
  return `${icsDateBasic(k)}T${pad(h)}${pad(m)}00`;
}

function rruleFor(recur, until) {
  if (!recur || recur === 'none') return '';
  const freq = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' }[recur];
  if (!freq) return '';
  return `RRULE:FREQ=${freq}` + (until ? `;UNTIL=${icsDateBasic(until)}T235959Z` : '');
}

export function buildICS({ events = S.data.events, tasks = S.data.tasks, includeTasks = true, includeDates = true } = {}) {
  const stamp = new Date(D.now().getTime()).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//My Life OS//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];

  for (const e of events) {
    if (!e || !e.date) continue;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:event-${e.id}@mylifeos.local`);
    lines.push(`DTSTAMP:${stamp}`);
    if (e.allDay || !e.time) {
      lines.push(`DTSTART;VALUE=DATE:${icsDateBasic(e.date)}`);
      lines.push(`DTEND;VALUE=DATE:${icsDateBasic(D.add(e.date, 1))}`);
    } else {
      lines.push(`DTSTART:${icsDateTimeLocal(e.date, e.time)}`);
      const endHm = e.end || `${pad(Math.min(23, Number(e.time.slice(0, 2)) + 1))}:${e.time.slice(3, 5)}`;
      lines.push(`DTEND:${icsDateTimeLocal(e.date, endHm)}`);
    }
    const rr = rruleFor(e.recur, e.until);
    if (rr) lines.push(rr);
    lines.push(`SUMMARY:${icsEsc(e.title)}`);
    if (e.location) lines.push(`LOCATION:${icsEsc(e.location)}`);
    if (e.note) lines.push(`DESCRIPTION:${icsEsc(e.note)}`);
    lines.push('END:VEVENT');
  }

  if (includeTasks) {
    for (const t of tasks) {
      if (!t || !t.due || t.status === 'Completed') continue;
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:task-${t.id}@mylifeos.local`);
      lines.push(`DTSTAMP:${stamp}`);
      if (t.time) {
        lines.push(`DTSTART:${icsDateTimeLocal(t.due, t.time)}`);
        lines.push(`DTEND:${icsDateTimeLocal(t.due, t.time)}`);
      } else {
        lines.push(`DTSTART;VALUE=DATE:${icsDateBasic(t.due)}`);
        lines.push(`DTEND;VALUE=DATE:${icsDateBasic(D.add(t.due, 1))}`);
      }
      lines.push(`SUMMARY:${icsEsc('[Task] ' + t.title)}`);
      if (t.desc) lines.push(`DESCRIPTION:${icsEsc(t.desc)}`);
      lines.push('END:VEVENT');
    }
  }

  if (includeDates) {
    const year = D.parts(D.now()).year;
    for (const l of S.data.lists.filter(x => x.kind === 'dates')) {
      for (const it of (l.items || [])) {
        if (!it || !it.date) continue;
        lines.push('BEGIN:VEVENT');
        lines.push(`UID:date-${it.id}@mylifeos.local`);
        lines.push(`DTSTAMP:${stamp}`);
        lines.push(`DTSTART;VALUE=DATE:${icsDateBasic(it.yearly === false ? it.date : `${year}${it.date.slice(4)}`)}`);
        if (it.yearly !== false) lines.push('RRULE:FREQ=YEARLY');
        lines.push(`SUMMARY:${icsEsc(it.title + (it.type ? ` (${it.type})` : ''))}`);
        lines.push('END:VEVENT');
      }
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export async function exportCalendarICS(opts = {}) {
  const ics = buildICS(opts);
  const name = opts.filename || `my-life-os-calendar-${D.today()}.ics`;
  await saveFile(name, ics, 'text/calendar;charset=utf-8');
  toast('Calendar exported (.ics)', 'good');
}

function unescapeICS(s) {
  return String(s || '').replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

function parseICSDateVal(v) {
  const s = String(v || '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!D.valid(date)) return null;
  const time = m[4] && m[5] ? `${m[4]}:${m[5]}` : '';
  return { date, time };
}

export function parseICS(icsText) {
  // Unfold RFC 5545 folded lines
  const lines = String(icsText || '').replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const existing = new Set(S.data.events.map(e => `${e.date}|${String(e.title || '').toLowerCase()}`));
  const events = [];
  let cur = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (cur && cur.date && cur.title) {
        const key = `${cur.date}|${cur.title.toLowerCase()}`;
        events.push({ ...cur, dup: existing.has(key) });
        existing.add(key);
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const rawKey = line.slice(0, colon).split(';')[0].toUpperCase();
    const val = line.slice(colon + 1);
    if (rawKey === 'SUMMARY') cur.title = unescapeICS(val).trim();
    else if (rawKey === 'LOCATION') cur.location = unescapeICS(val).trim();
    else if (rawKey === 'DESCRIPTION') cur.note = unescapeICS(val).trim();
    else if (rawKey === 'DTSTART') {
      const p = parseICSDateVal(val);
      if (p) { cur.date = p.date; cur.time = p.time; cur.allDay = !p.time; }
    } else if (rawKey === 'DTEND') {
      const p = parseICSDateVal(val);
      if (p && p.time) cur.end = p.time;
    } else if (rawKey === 'RRULE') {
      const rm = val.match(/FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/i);
      if (rm) cur.recur = rm[1].toLowerCase();
    }
  }
  return events;
}

export function openIcsImportModal(onDone) {
  let list = [];
  openModal({
    title: 'Import .ics calendar',
    size: 'md',
    body: `<div class="stack" style="gap:12px">
      <p class="muted" style="font-size:13px">Import events exported from Google Calendar, Apple Calendar, or Outlook (<code>.ics</code>).</p>
      <input type="file" accept=".ics,text/calendar" id="ics-file" class="input" style="padding:6px">
      <div id="ics-prev" class="stack" style="gap:6px"></div>
    </div>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-ics-go disabled>${ic('upload')} Import events</button>`,
    onMount: (el, m) => {
      const prev = $('#ics-prev', el), goBtn = el.querySelector('[data-ics-go]');
      $('#ics-file', el).onchange = ev => {
        const f = ev.target.files[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = () => {
          list = parseICS(rd.result).filter(x => !x.dup);
          goBtn.disabled = !list.length;
          goBtn.innerHTML = `${ic('upload')} Import ${list.length || ''} event${list.length === 1 ? '' : 's'}`;
          prev.innerHTML = list.length
            ? `<p class="muted" style="font-size:12.5px">Found <b>${list.length}</b> new event${list.length === 1 ? '' : 's'} ready to import.</p>` + list.slice(0, 8).map(e => `<div class="row nowrap" style="font-size:13px;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--border)"><span class="ellipsis">${esc(e.title)}</span><span class="muted num">${esc(e.date)}${e.recur ? ' · ' + esc(e.recur) : ''}</span></div>`).join('')
            : '<div class="banner warn" style="margin:0"><span>No new events found in this file (or all events already exist).</span></div>';
        };
        rd.readAsText(f);
      };
      goBtn.onclick = async () => {
        if (!list.length) return;
        goBtn.disabled = true;
        for (const e of list) {
          await save('events', { title: e.title, date: e.date, time: e.time || '', end: e.end || '', allDay: !!e.allDay, location: e.location || '', note: e.note || '', recur: e.recur || 'none' }, { silent: true });
        }
        m.close();
        onDone && onDone();
        toast(`Imported ${list.length} event${list.length === 1 ? '' : 's'}`, 'good');
      };
    },
  });
}
