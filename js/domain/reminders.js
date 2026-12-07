/* Alerts, reminders, and 30-day backup reminder logic. */
import { S, STORES } from '../state.js';
import { D, money } from '../core/utils.js';
import { toast, setUI } from '../core/ui.js';
import { saveSettings } from '../db.js';
import { F } from './finance.js';
import { T } from './tasks.js';
import { G } from './goals.js';
import { E, importantDatesOn, renewalsOn } from './calendar.js';

const hooks = { go: null, renderBell: null };
export function registerReminderHooks(h) { Object.assign(hooks, h); }

export const BACKUP_REMINDER_DAYS = 30;

export function backupReminderDue() {
  const hasRealData = STORES.some(s => s !== 'meta' && S.data[s].some(r => !r.demo && !(s === 'lists' && !(r.items || []).length)));
  if (!hasRealData) return false;
  const now = Date.now();
  const threshold = BACKUP_REMINDER_DAYS * 864e5;
  const dismissed = Number(S.settings.backupDismissedAt) || 0;
  if (dismissed && now - dismissed < 7 * 864e5) return false;
  const last = Number(S.settings.lastBackup) || 0;
  if (!last) return true;
  return (now - last) >= threshold;
}

export function computeAlerts() {
  const out = [], today = D.today(), ym = D.ym(today);
  const go = r => hooks.go && hooks.go(r);
  const od = T.overdue();
  if (od.length) {
    out.push({ lvl: 'bad', icon: 'alert', text: `${od.length} overdue task${od.length > 1 ? 's' : ''}`, sub: od.slice(0, 2).map(t => t.title).join(', '), go: () => { setUI('taskList', 'overdue'); go('tasks'); } });
  }
  F.budgetStatus(ym).filter(b => b.pct >= 80).forEach(b => {
    out.push({ lvl: b.level, icon: 'wallet', text: `${b.category} budget ${b.pct >= 100 ? 'exceeded' : 'at ' + b.pct + '%'}`, sub: `${money(b.spent)} of ${money(b.limit)} spent this month`, go: () => { setUI('finTab', 'budgets'); go('finance'); } });
  });
  for (let i = 0; i <= 7; i++) {
    const k = D.add(today, i);
    renewalsOn(k).forEach(s => out.push({ lvl: 'warn', icon: 'card', text: `${s.name} renews ${D.rel(k).toLowerCase() === 'today' ? 'today' : D.rel(k)}`, sub: money(s.amount) + (s.method ? ' · ' + s.method : ''), go: () => go('records') }));
  }
  for (let i = 0; i <= 7; i++) {
    const k = D.add(today, i);
    importantDatesOn(k).forEach(d => out.push({ lvl: 'info', icon: 'cake', text: `${d.title} ${i === 0 ? 'is today' : 'on ' + D.rel(k)}`, sub: d.type || '', go: () => go('records') }));
  }
  E.on(today).forEach(e => out.push({ lvl: 'info', icon: 'calendar', text: e.title, sub: e.allDay || !e.time ? 'Today' : 'Today at ' + D.time12(e.time), go: () => go('calendar') }));
  S.data.debts.filter(d => !d.settled && d.due && d.due <= D.add(today, 3)).forEach(d => {
    out.push({ lvl: d.due < today ? 'bad' : 'warn', icon: 'swap', text: d.direction === 'owe' ? `Pay ${d.person} ${money(d.amount)}` : `${d.person} owes you ${money(d.amount)}`, sub: 'Due ' + D.rel(d.due), go: () => { setUI('finTab', 'debts'); go('finance'); } });
  });
  S.data.goals.filter(g => !G.done(g) && g.target && g.target >= today && g.target <= D.add(today, 7)).forEach(g => {
    out.push({ lvl: 'warn', icon: 'target', text: `Goal due ${D.rel(g.target)}: ${g.title}`, sub: G.progress(g) + '% complete', go: () => go('goals') });
  });
  if (backupReminderDue()) {
    const last = Number(S.settings.lastBackup) || 0;
    const days = last ? Math.floor((Date.now() - last) / 864e5) : null;
    out.push({ lvl: 'warn', icon: 'download', text: days ? `Last backup was ${days} days ago` : 'No JSON backup exported yet', sub: 'Export a full backup from Settings', go: () => go('prefs') });
  }
  return out;
}

export const REMIND_OPTS = [
  { value: '', label: 'No reminder' },
  { value: '0', label: 'At time' },
  { value: '15', label: '15 minutes before' },
  { value: '60', label: '1 hour before' },
  { value: '1440', label: '1 day before' },
];

export function reminderCandidates() {
  const out = [];
  S.data.tasks.filter(t => !T.done(t) && t.remind !== '' && t.remind != null && t.due).forEach(t => {
    const at = D.parse(t.due);
    const [h, m] = (t.time || '09:00').split(':').map(Number);
    at.setHours(h, m, 0, 0);
    out.push({ key: `t:${t.id}:${t.due}:${t.time || ''}:${t.remind}`, at: at.getTime() - Number(t.remind) * 60000, title: t.title, body: `Task due ${D.rel(t.due)}${t.time ? ' at ' + D.time12(t.time) : ''}`, route: 'tasks' });
  });
  const today = D.today();
  [today, D.add(today, 1)].forEach(k => E.on(k).forEach(e => {
    if (e.remind === '' || e.remind == null) return;
    const at = D.parse(k);
    const [h, m] = (e.allDay || !e.time ? '09:00' : e.time).split(':').map(Number);
    at.setHours(h, m, 0, 0);
    out.push({ key: `e:${e.id}:${k}:${e.remind}`, at: at.getTime() - Number(e.remind) * 60000, title: e.title, body: `Event ${D.rel(k).toLowerCase() === 'today' ? 'today' : D.rel(k)}${e.time && !e.allDay ? ' at ' + D.time12(e.time) : ''}`, route: 'calendar' });
  }));
  return out;
}

export async function checkReminders() {
  const now = Date.now();
  let changed = false;
  for (const r of reminderCandidates()) {
    if (S.settings.notified[r.key]) continue;
    if (now >= r.at && now - r.at < 36 * 3600e3) {
      S.settings.notified[r.key] = now;
      changed = true;
      S.notifs.unshift({ ...r, time: now });
      toast(`${r.title}: ${r.body}`, 'warn', { label: 'View', fn: () => hooks.go && hooks.go(r.route) });
      try { if ('Notification' in window && Notification.permission === 'granted') new Notification(r.title, { body: r.body }); } catch { }
    }
  }
  if (changed) {
    const cutoff = now - 30 * 864e5;
    Object.keys(S.settings.notified).forEach(k => { if (S.settings.notified[k] < cutoff) delete S.settings.notified[k]; });
    await saveSettings();
    hooks.renderBell && hooks.renderBell();
  }
}
