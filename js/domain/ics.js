/* RFC 5545 (.ics) Calendar Exporter for Events, Tasks, and Important Dates. */
import { S } from '../state.js';
import { D, pad } from '../core/utils.js';
import { saveFile, toast } from '../core/ui.js';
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
