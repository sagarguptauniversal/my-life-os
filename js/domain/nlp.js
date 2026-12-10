/* Natural-language Quick Add parser & keyword-based auto-categorization rules. */
import { S } from '../state.js';
import { D, MONTHS, DOW, pad } from '../core/utils.js';

export const DEFAULT_CAT_RULES = [
  { keyword: 'swiggy', category: 'Food', type: 'expense' },
  { keyword: 'zomato', category: 'Food', type: 'expense' },
  { keyword: 'blinkit', category: 'Food', type: 'expense' },
  { keyword: 'zepto', category: 'Food', type: 'expense' },
  { keyword: 'instamart', category: 'Food', type: 'expense' },
  { keyword: 'bigbasket', category: 'Food', type: 'expense' },
  { keyword: 'starbucks', category: 'Food', type: 'expense' },
  { keyword: 'cafe', category: 'Food', type: 'expense' },
  { keyword: 'lunch', category: 'Food', type: 'expense' },
  { keyword: 'dinner', category: 'Food', type: 'expense' },
  { keyword: 'breakfast', category: 'Food', type: 'expense' },
  { keyword: 'coffee', category: 'Food', type: 'expense' },
  { keyword: 'tea', category: 'Food', type: 'expense' },
  { keyword: 'grocer', category: 'Food', type: 'expense' },
  { keyword: 'supermarket', category: 'Food', type: 'expense' },
  { keyword: 'restaurant', category: 'Food', type: 'expense' },
  { keyword: 'uber', category: 'Travel', type: 'expense' },
  { keyword: 'ola', category: 'Travel', type: 'expense' },
  { keyword: 'rapido', category: 'Travel', type: 'expense' },
  { keyword: 'irctc', category: 'Travel', type: 'expense' },
  { keyword: 'metro', category: 'Travel', type: 'expense' },
  { keyword: 'petrol', category: 'Travel', type: 'expense' },
  { keyword: 'fuel', category: 'Travel', type: 'expense' },
  { keyword: 'flight', category: 'Travel', type: 'expense' },
  { keyword: 'amazon', category: 'Shopping', type: 'expense' },
  { keyword: 'flipkart', category: 'Shopping', type: 'expense' },
  { keyword: 'myntra', category: 'Shopping', type: 'expense' },
  { keyword: 'netflix', category: 'Entertainment', type: 'expense' },
  { keyword: 'spotify', category: 'Entertainment', type: 'expense' },
  { keyword: 'prime', category: 'Entertainment', type: 'expense' },
  { keyword: 'movie', category: 'Entertainment', type: 'expense' },
  { keyword: 'cinema', category: 'Entertainment', type: 'expense' },
  { keyword: 'electricity', category: 'Bills', type: 'expense' },
  { keyword: 'broadband', category: 'Bills', type: 'expense' },
  { keyword: 'wifi', category: 'Bills', type: 'expense' },
  { keyword: 'internet', category: 'Bills', type: 'expense' },
  { keyword: 'airtel', category: 'Bills', type: 'expense' },
  { keyword: 'jio', category: 'Bills', type: 'expense' },
  { keyword: 'recharge', category: 'Bills', type: 'expense' },
  { keyword: 'rent', category: 'Rent', type: 'expense' },
  { keyword: 'pharmacy', category: 'Health', type: 'expense' },
  { keyword: 'medical', category: 'Health', type: 'expense' },
  { keyword: 'hospital', category: 'Health', type: 'expense' },
  { keyword: 'doctor', category: 'Health', type: 'expense' },
  { keyword: 'apollo', category: 'Health', type: 'expense' },
  { keyword: 'meds', category: 'Health', type: 'expense' },
  { keyword: 'gym', category: 'Health', type: 'expense' },
  { keyword: 'tuition', category: 'Education', type: 'expense' },
  { keyword: 'course', category: 'Education', type: 'expense' },
  { keyword: 'udemy', category: 'Education', type: 'expense' },
  { keyword: 'salary', category: 'Salary', type: 'income' },
  { keyword: 'payroll', category: 'Salary', type: 'income' },
  { keyword: 'stipend', category: 'Salary', type: 'income' },
  { keyword: 'bonus', category: 'Salary', type: 'income' },
  { keyword: 'freelance', category: 'Freelancing', type: 'income' },
  { keyword: 'dividend', category: 'Business', type: 'income' },
  { keyword: 'interest', category: 'Business', type: 'income' },
  { keyword: 'refund', category: 'Other', type: 'income' },
  { keyword: 'cashback', category: 'Other', type: 'income' },
];

export function allCatRules() {
  const user = (S.settings.catRules || []).filter(r => r && r.keyword && r.category);
  // User rules take priority, ordered longest keyword first
  const sortLen = arr => [...arr].sort((a, b) => b.keyword.length - a.keyword.length);
  return [...sortLen(user), ...sortLen(DEFAULT_CAT_RULES)];
}

export function matchCategoryRule(text, preferredType = '') {
  const s = String(text || '').toLowerCase();
  if (!s.trim()) return null;
  for (const r of allCatRules()) {
    if (preferredType && r.type && r.type !== preferredType) continue;
    if (s.includes(r.keyword.toLowerCase())) return { category: r.category, type: r.type || preferredType || 'expense' };
  }
  const cats = preferredType === 'income' ? S.settings.incomeCats : preferredType === 'expense' ? S.settings.expenseCats : [...S.settings.expenseCats, ...S.settings.incomeCats];
  for (const c of cats) {
    if (new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(s)) {
      return {
        category: c,
        type: S.settings.incomeCats.includes(c) && !S.settings.expenseCats.includes(c) ? 'income' : (preferredType || 'expense'),
      };
    }
  }
  return null;
}

function extractDateToken(text) {
  let out = text;
  let date = '';
  const t = D.today();
  if (/\btoday\b/i.test(out)) {
    date = t;
    out = out.replace(/\btoday\b/i, ' ');
  } else if (/\byesterday\b/i.test(out)) {
    date = D.add(t, -1);
    out = out.replace(/\byesterday\b/i, ' ');
  } else if (/\btomorrow\b|\btmrw\b/i.test(out)) {
    date = D.add(t, 1);
    out = out.replace(/\b(tomorrow|tmrw)\b/i, ' ');
  } else if (/\b(\d{4}-\d{2}-\d{2})\b/.test(out)) {
    const m = out.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (D.valid(m[1])) { date = m[1]; out = out.replace(m[0], ' '); }
  } else {
    const mNames = MONTHS.map(m => m.slice(0, 3).toLowerCase());
    const dm = out.match(/\b(?:on\s+)?(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/i);
    if (dm) {
      const day = +dm[1], mon = mNames.indexOf(dm[2].slice(0, 3).toLowerCase()) + 1;
      const yr = dm[3] ? +dm[3] : +t.slice(0, 4);
      const cand = `${yr}-${pad(mon)}-${pad(day)}`;
      if (D.valid(cand)) { date = cand; out = out.replace(dm[0], ' '); }
    } else {
      const wdMatch = out.match(/\b(?:next\s+)?(sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)\b/i);
      if (wdMatch) {
        const target = DOW.map(x => x.toLowerCase()).indexOf(wdMatch[1].slice(0, 3).toLowerCase());
        if (target >= 0) {
          const cur = D.parse(t).getDay();
          let diff = (target - cur + 7) % 7;
          if (diff === 0 || /^next\s+/i.test(wdMatch[0])) diff += 7;
          date = D.add(t, diff);
          out = out.replace(wdMatch[0], ' ');
        }
      }
    }
  }
  return { date, text: out };
}

function extractTimeToken(text) {
  let out = text, time = '';
  const m = out.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i) || out.match(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/i);
  if (m) {
    let h = +m[1];
    const min = +(m[2] || 0);
    const ap = m[3] ? m[3].toLowerCase() : '';
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      time = `${pad(h)}:${pad(min)}`;
      out = out.replace(m[0], ' ');
    }
  }
  return { time, text: out };
}

export function parseQuickInput(raw) {
  const s = String(raw || '').trim();
  if (s.length < 3) return null;

  // Explicit prefixes
  if (/^(?:focus|pomodoro|pomo)(?:\s+(\d{1,3})m?)?(?:\s+(.+))?$/i.test(s)) {
    const fm = s.match(/^(?:focus|pomodoro|pomo)(?:\s+(\d{1,3})m?)?(?:\s+(.+))?$/i);
    const minutes = fm[1] ? Math.max(1, Math.min(240, +fm[1])) : (S.settings.pomodoro?.focusMin || 25);
    const title = (fm[2] || '').trim() || 'Deep focus';
    return { kind: 'focus', label: `Start ${minutes}m Focus · ${title}`, data: { minutes, taskTitle: title, phase: 'focus' } };
  }
  if (/^note\s*:\s*(.+)/i.test(s)) {
    const body = s.replace(/^note\s*:\s*/i, '').trim();
    const lines = body.split('\n');
    return { kind: 'note', label: `Note: ${lines[0].slice(0, 40)}`, data: { title: lines[0].slice(0, 80), body: lines.slice(1).join('\n') || body, folder: S.settings.noteFolders[0] || '', tags: [] } };
  }
  if (/^(?:journal|j)\s*:\s*(.+)/i.test(s)) {
    const body = s.replace(/^(?:journal|j)\s*:\s*/i, '').trim();
    return { kind: 'journal', label: `Journal today: "${body.slice(0, 36)}"`, data: { date: D.today(), body } };
  }

  // Money / transaction patterns
  const moneyRe = /^(?:spent|paid|expense|bought|cost)\s+(?:₹|\$|€|£)?\s*([\d,]+(?:\.\d{1,2})?)\b/i;
  const incRe = /^(?:earned|received|income|got|salary)\s+(?:₹|\$|€|£)?\s*([\d,]+(?:\.\d{1,2})?)\b/i;
  const signRe = /^([+-])(?:₹|\$|€|£)?\s*([\d,]+(?:\.\d{1,2})?)\s+(.+)$/;
  const curLeadRe = /^(?:₹|\$|€|£)\s*([\d,]+(?:\.\d{1,2})?)\s+(.+)$/;
  const bareLeadRe = /^([\d,]+(?:\.\d{1,2})?)\s+(?!am\b|pm\b|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)([a-z][a-z0-9\s]+)$/i;
  const bareMidRe = /^([a-z][a-z\s]{1,30}?)\s+(₹|\$|€|£)?([\d,]{2,}(?:\.\d{1,2})?)(?:\s+(.+))?$/i;
  const looksTaskish = /^(?:todo|task|event|meeting)\b|[!#]|\b(?:am|pm|tomorrow|tmrw|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(s);

  let txMatch = s.match(moneyRe) || s.match(incRe);
  let txType = incRe.test(s) ? 'income' : 'expense';
  let amt = null, rest = s;
  if (txMatch) {
    amt = Number(txMatch[1].replace(/,/g, ''));
    rest = s.slice(txMatch[0].length).trim();
  } else if (signRe.test(s)) {
    const sm = s.match(signRe);
    txType = sm[1] === '+' ? 'income' : 'expense';
    amt = Number(sm[2].replace(/,/g, ''));
    rest = sm[3].trim();
  } else if (curLeadRe.test(s)) {
    const cm = s.match(curLeadRe);
    amt = Number(cm[1].replace(/,/g, ''));
    rest = cm[2].trim();
  } else if (!looksTaskish && bareLeadRe.test(s)) {
    const bm = s.match(bareLeadRe);
    amt = Number(bm[1].replace(/,/g, ''));
    rest = bm[2].trim();
  } else if (!looksTaskish && bareMidRe.test(s)) {
    const tm = s.match(bareMidRe);
    const val = Number(tm[3].replace(/,/g, ''));
    const looksYear = !tm[2] && val >= 1900 && val <= 2100 && !/\b(?:split|monthly|weekly|daily|yearly)\b/i.test(s);
    if (!looksYear) {
      amt = val;
      rest = `${tm[1]} ${tm[4] || ''}`.trim();
    }
  }

  if (amt > 0 && amt < 1e11) {
    let split = false, splitPerson = '', splitOwed = '';
    const spm = rest.match(/\bsplit(?:\s+with)?\s+([a-z][a-z0-9]*(?:\s+[a-z][a-z0-9]*)?)\s*$/i);
    if (spm) {
      split = true;
      splitPerson = spm[1].trim();
      splitOwed = Math.round(amt * 50) / 100;
      rest = rest.slice(0, spm.index).trim();
    }
    let recur = 'none';
    const recM = rest.match(/\b(daily|weekly|monthly|yearly)\b/i);
    if (recM) {
      recur = recM[1].toLowerCase();
      rest = rest.replace(recM[0], ' ');
    }
    const dRes = extractDateToken(rest);
    const date = dRes.date || D.today();
    rest = dRes.text;
    let method = S.settings.methods[0] || '';
    for (const m of S.settings.methods) {
      const re = new RegExp(`\\b${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(rest)) { method = m; rest = rest.replace(re, ' '); break; }
    }
    rest = rest.replace(/\b(on|for|via|by|using)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const matched = matchCategoryRule(rest, txType === 'income' ? 'income' : '');
    if (matched && !incRe.test(s) && !signRe.test(s) && matched.type === 'income') txType = 'income';
    const category = matched ? matched.category : (txType === 'income' ? (S.settings.incomeCats[0] || 'Other') : (S.settings.expenseCats[0] || 'Other'));
    const desc = rest || category;
    return {
      kind: 'tx',
      label: `${txType === 'income' ? 'Income' : 'Expense'}: ${desc} · ${category}${split ? ` · Split w/ ${splitPerson}` : ''}${recur !== 'none' ? ` · ${recur}` : ''} · ${D.rel(date)}`,
      data: { type: txType, amount: amt, category, date, method, desc, recur, split, splitPerson, splitOwed },
    };
  }

  // Extract common task/event tokens
  let work = s;
  const tags = [];
  work = work.replace(/#([a-z0-9_-]+)/gi, (_, t) => { tags.push(t.toLowerCase()); return ' '; });
  let priority = 'Medium';
  if (/!(urgent|p0)\b/i.test(work)) { priority = 'Urgent'; work = work.replace(/!(urgent|p0)\b/i, ' '); }
  else if (/!(high|p1)\b/i.test(work)) { priority = 'High'; work = work.replace(/!(high|p1)\b/i, ' '); }
  else if (/!(low|p3)\b/i.test(work)) { priority = 'Low'; work = work.replace(/!(low|p3)\b/i, ' '); }

  const dRes = extractDateToken(work);
  const tRes = extractTimeToken(dRes.text);
  work = tRes.text.replace(/\s+/g, ' ').trim();

  // Explicit event cues
  const isExplicitEvent = /^(?:event|meeting|meet|appointment|call)\b/i.test(s) || (dRes.date && tRes.time && !/^(?:todo|task)\b/i.test(s) && /\b(meeting|appointment|dentist|doctor|call|sync|party|dinner|flight)\b/i.test(s));
  if (isExplicitEvent) {
    const title = work.replace(/^(?:event|meeting)\s*:\s*/i, '').trim() || s;
    const date = dRes.date || D.today();
    return {
      kind: 'event',
      label: `Event: ${title} · ${D.rel(date)}${tRes.time ? ' ' + D.time12(tRes.time) : ''}`,
      data: { title, date, time: tRes.time, allDay: !tRes.time, recur: 'none' },
    };
  }

  // Task (explicit `todo:`/`task:` OR natural task with date/time/tag/priority)
  const explicitTask = /^(?:todo|task)\s*:\s*/i.test(s);
  if (explicitTask || dRes.date || tRes.time || tags.length || priority !== 'Medium') {
    const title = work.replace(/^(?:todo|task)\s*:\s*/i, '').trim() || s;
    let category = S.settings.taskCats[0] || 'Personal';
    for (const c of S.settings.taskCats) {
      if (tags.includes(c.toLowerCase()) || new RegExp(`\\b${c}\\b`, 'i').test(title)) { category = c; break; }
    }
    return {
      kind: 'task',
      label: `Task: ${title}${dRes.date ? ' · ' + D.rel(dRes.date) : ''}${tRes.time ? ' ' + D.time12(tRes.time) : ''}${priority !== 'Medium' ? ' · ' + priority : ''}`,
      data: { title, due: dRes.date || '', time: tRes.time || '', priority, category, tags, status: 'Not Started', subtasks: [], recur: 'none' },
    };
  }

  return null;
}
