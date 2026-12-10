/* Study Loop Domain Engine:
   Persisted inside indexedDB 'lists' buckets (kind: '_study') for IDB v3 + full Sync + 3-way merge + Backup + ZK compatibility.
   All scores, decay curves, SM-2 intervals, readiness %, radar counts, quiz extraction & teach-back metrics are deterministic. */
import { S } from '../state.js';
import { uid, clamp, sum, D, nowMs, clone } from '../core/utils.js';
import { save } from '../db.js';

export const STUDY_BUCKETS = ['subjects', 'topics', 'cards', 'mistakes', 'problems', 'sessions', 'builds', 'skills', 'reviews'];
export const MISTAKE_CAUSES = ['Concept gap', 'Careless', 'Time pressure', 'Edge case', 'Setup/API'];
export const EXPERIMENT_TAGS = ['25m Pomodoro', '50m Deep Block', '90m Marathon', 'Micro 10m', 'No Audio', 'Rain / Brown Noise', 'Teach-First'];

const STOPWORDS = new Set([
  'that', 'this', 'with', 'from', 'they', 'them', 'their', 'there', 'these', 'those',
  'have', 'has', 'had', 'were', 'been', 'being', 'will', 'would', 'could', 'should',
  'what', 'when', 'where', 'which', 'while', 'about', 'into', 'over', 'under', 'also',
  'more', 'most', 'some', 'such', 'only', 'than', 'then', 'very', 'just', 'like', 'make',
  'made', 'used', 'using', 'each', 'other', 'both', 'because', 'between', 'after', 'before',
]);

function bucketId(bucket) {
  return `study_${bucket}`;
}

export function isStudyList(rec) {
  return !!(rec && rec.kind === '_study');
}

export const Study = {
  all(bucket) {
    const rec = (S.data.lists || []).find(l => l.id === bucketId(bucket));
    return rec && Array.isArray(rec.items) ? rec.items : [];
  },

  byId(bucket, id) {
    return Study.all(bucket).find(x => x && x.id === id) || null;
  },

  async save(bucket, obj, opts = {}) {
    if (!STUDY_BUCKETS.includes(bucket)) throw new Error('Unknown study bucket: ' + bucket);
    const id = bucketId(bucket);
    let rec = (S.data.lists || []).find(l => l.id === id);
    if (!rec) {
      rec = { id, name: `Study: ${bucket}`, kind: '_study', items: [], order: 999 };
    }
    rec.items = Array.isArray(rec.items) ? rec.items : [];
    const now = nowMs();
    if (obj.id) {
      const idx = rec.items.findIndex(x => x.id === obj.id);
      if (idx >= 0) {
        rec.items[idx] = { ...rec.items[idx], ...obj, updatedAt: now };
        await save('lists', rec, opts);
        return rec.items[idx];
      }
    }
    const created = { id: obj.id || uid(), createdAt: now, updatedAt: now, ...obj };
    rec.items.push(created);
    await save('lists', rec, opts);
    return created;
  },

  async saveMany(bucket, arr, opts = {}) {
    if (!arr || !arr.length) return [];
    const id = bucketId(bucket);
    let rec = (S.data.lists || []).find(l => l.id === id);
    if (!rec) rec = { id, name: `Study: ${bucket}`, kind: '_study', items: [], order: 999 };
    rec.items = Array.isArray(rec.items) ? rec.items : [];
    const now = nowMs();
    const out = [];
    for (const obj of arr) {
      const idx = obj.id ? rec.items.findIndex(x => x.id === obj.id) : -1;
      if (idx >= 0) {
        rec.items[idx] = { ...rec.items[idx], ...obj, updatedAt: now };
        out.push(rec.items[idx]);
      } else {
        const created = { id: obj.id || uid(), createdAt: now, updatedAt: now, ...obj };
        rec.items.push(created);
        out.push(created);
      }
    }
    await save('lists', rec, opts);
    return out;
  },

  async remove(bucket, itemId, opts = {}) {
    const id = bucketId(bucket);
    const rec = (S.data.lists || []).find(l => l.id === id);
    if (!rec || !Array.isArray(rec.items)) return;
    const before = rec.items.length;
    rec.items = rec.items.filter(x => x.id !== itemId);
    if (rec.items.length !== before) await save('lists', rec, opts);
  },

  async removeSubject(subjectId) {
    await Study.remove('subjects', subjectId, { silent: true });
    for (const b of ['topics', 'cards', 'mistakes', 'problems', 'sessions']) {
      const id = bucketId(b);
      const rec = (S.data.lists || []).find(l => l.id === id);
      if (rec && Array.isArray(rec.items) && rec.items.some(x => x.subjectId === subjectId)) {
        rec.items = rec.items.filter(x => x.subjectId !== subjectId);
        await save('lists', rec, { silent: true });
      }
    }
  },
};

/* ---------- 1. Focus System: Calibration, Experiment Mode & Profile ---------- */
export function hourWindow(hour) {
  const h = Number(hour);
  if (h >= 5 && h < 12) return 'Morning (5–12)';
  if (h >= 12 && h < 17) return 'Afternoon (12–17)';
  if (h >= 17 && h < 22) return 'Evening (17–22)';
  return 'Night (22–5)';
}

export function focusProfileStats(sessions = Study.all('sessions')) {
  const list = sessions.filter(s => (Number(s.actualMin) || 0) > 0);
  if (!list.length) {
    return {
      count: 0,
      totalMinutes: 0,
      avgScore: 0,
      avgDistractions: 0,
      bestWindow: '—',
      bestExperiment: '—',
      avgTimeDeltaMin: 0,
      timeAccuracyPct: 0,
      confBias: 0,
      overconfidentCount: 0,
      byExperiment: [],
      byWindow: [],
    };
  }

  const totalMinutes = Math.round(sum(list, s => Number(s.actualMin) || 0));
  const avgScore = +(sum(list, s => Number(s.actualScore) || 3) / list.length).toFixed(2);
  const avgDistractions = +(sum(list, s => Number(s.distractions) || 0) / list.length).toFixed(1);

  const calList = list.filter(s => Number(s.predictedMin) > 0);
  const avgTimeDeltaMin = calList.length
    ? Math.round(sum(calList, s => (Number(s.actualMin) || 0) - Number(s.predictedMin)) / calList.length)
    : 0;
  const accurateCount = calList.filter(s => Math.abs((Number(s.actualMin) || 0) - Number(s.predictedMin)) <= Math.max(5, Number(s.predictedMin) * 0.2)).length;
  const timeAccuracyPct = calList.length ? Math.round((accurateCount / calList.length) * 100) : 0;

  const confList = list.filter(s => Number(s.predictedConf) > 0 && Number(s.actualScore) > 0);
  const confBias = confList.length
    ? +(sum(confList, s => Number(s.actualScore) - Number(s.predictedConf)) / confList.length).toFixed(2)
    : 0;
  const overconfidentCount = confList.filter(s => (Number(s.predictedConf) - Number(s.actualScore)) >= 1).length;

  const groupAgg = (arr, keyFn) => {
    const map = new Map();
    for (const x of arr) {
      const k = keyFn(x);
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(x);
    }
    return [...map.entries()].map(([name, items]) => ({
      name,
      count: items.length,
      totalMin: Math.round(sum(items, i => Number(i.actualMin) || 0)),
      avgScore: +(sum(items, i => Number(i.actualScore) || 3) / items.length).toFixed(2),
      avgDistractions: +(sum(items, i => Number(i.distractions) || 0) / items.length).toFixed(1),
    })).sort((a, b) => b.avgScore - a.avgScore || b.count - a.count);
  };

  const byExperiment = groupAgg(list, s => s.experimentTag || 'Standard');
  const byWindow = groupAgg(list, s => hourWindow(s.hour ?? new Date(s.at || Date.now()).getHours()));

  return {
    count: list.length,
    totalMinutes,
    avgScore,
    avgDistractions,
    bestWindow: byWindow[0] ? byWindow[0].name : '—',
    bestExperiment: byExperiment[0] ? byExperiment[0].name : '—',
    avgTimeDeltaMin,
    timeAccuracyPct,
    confBias,
    overconfidentCount,
    byExperiment,
    byWindow,
  };
}

/* ---------- 2. Memory System: Decay, SM-2 Flashcards & Micro-Sessions ---------- */
export function topicDecay(topic, today = D.today()) {
  const diffFactor = topic.difficulty === 3 ? 2.2 : topic.difficulty === 2 ? 3.5 : 5;
  const baseStab = Math.max(diffFactor, (Number(topic.intervalDays) || 1) * (1 + (Number(topic.reviewCount) || 0) * 0.2));
  const accMult = topic.quizTotal > 0 ? clamp(0.6 + 0.8 * ((Number(topic.quizCorrect) || 0) / Number(topic.quizTotal)), 0.5, 1.4) : 1;
  const stabilityDays = +(baseStab * accMult).toFixed(1);
  const lastDay = topic.lastReviewed || (topic.createdAt ? D.dayOfEpoch(topic.createdAt) : today);
  const daysSince = Math.max(0, D.diff(lastDay, today));
  const rawPct = 100 * Math.exp(-daysSince / Math.max(1, stabilityDays * (topic.status === 'mastered' ? 1.45 : 1)));
  const retentionPct = topic.status === 'pending' && !topic.lastReviewed ? 0 : Math.round(clamp(rawPct, 0, 100));
  const urgency = retentionPct < 45 ? 'critical' : retentionPct < 75 ? 'fading' : 'fresh';
  const nextDue = topic.lastReviewed ? D.add(topic.lastReviewed, Math.max(1, Math.round(stabilityDays * 0.7))) : today;
  return { daysSince, stabilityDays, retentionPct, urgency, nextDue };
}

export function fadingTopicsBoard(subjectId = '', today = D.today()) {
  const subs = new Map(Study.all('subjects').map(s => [s.id, s]));
  return Study.all('topics')
    .filter(t => !subjectId || t.subjectId === subjectId)
    .map(t => ({
      ...t,
      subjectName: subs.get(t.subjectId)?.name || 'General',
      ...topicDecay(t, today),
    }))
    .sort((a, b) => a.retentionPct - b.retentionPct || b.daysSince - a.daysSince);
}

export async function reviewTopic(topicId, score1to5) {
  const t = Study.byId('topics', topicId);
  if (!t) return null;
  const sc = clamp(Math.round(Number(score1to5) || 3), 1, 5);
  const reviews = (Number(t.reviewCount) || 0) + 1;
  const curInt = Number(t.intervalDays) || 1;
  const nextInt = sc >= 4 ? Math.min(60, Math.max(2, Math.round(curInt * 1.8))) : sc === 3 ? Math.max(1, Math.round(curInt * 1.1)) : 1;
  const status = sc >= 4 && reviews >= 2 ? 'mastered' : 'learning';
  return Study.save('topics', {
    ...t,
    lastReviewed: D.today(),
    reviewCount: reviews,
    intervalDays: nextInt,
    status,
  }, { silent: true });
}

export function dueCards(subjectId = '', today = D.today()) {
  return Study.all('cards')
    .filter(c => (!subjectId || c.subjectId === subjectId) && (!c.due || c.due <= today))
    .sort((a, b) => (a.due || '').localeCompare(b.due || ''));
}

export async function reviewCard(cardId, quality0to3) {
  const c = Study.byId('cards', cardId);
  if (!c) return null;
  const q = clamp(Math.round(Number(quality0to3)), 0, 3);
  let ease = Number(c.ease) || 2.5;
  let interval = Number(c.interval) || 0;
  let reps = Number(c.reps) || 0;
  let lapses = Number(c.lapses) || 0;

  if (q === 0) {
    reps = 0;
    interval = 1;
    lapses += 1;
    ease = Math.max(1.3, +(ease - 0.2).toFixed(2));
  } else {
    reps += 1;
    if (reps === 1) interval = q === 3 ? 4 : 1;
    else if (reps === 2) interval = q === 3 ? 8 : 6;
    else {
      const mult = q === 1 ? 1.2 : q === 3 ? ease * 1.3 : ease;
      interval = Math.max(1, Math.round(interval * mult));
    }
    if (q === 1) ease = Math.max(1.3, +(ease - 0.1).toFixed(2));
    if (q === 3) ease = Math.min(3.2, +(ease + 0.15).toFixed(2));
  }
  const today = D.today();
  const nextDue = D.add(today, interval);
  return Study.save('cards', {
    ...c,
    ease,
    interval,
    reps,
    lapses,
    lastReviewed: today,
    due: nextDue,
  }, { silent: true });
}

export function dueMicroQueue(subjectId = '', today = D.today()) {
  const fading = fadingTopicsBoard(subjectId, today)
    .filter(t => t.urgency !== 'fresh' || t.nextDue <= today)
    .slice(0, 6)
    .map(t => ({ kind: 'topic', id: t.id, subjectId: t.subjectId, label: t.name, detail: `${t.retentionPct}% retention · ${t.subjectName}`, mins: 5 }));
  const cards = dueCards(subjectId, today);
  const mistakes = Study.all('mistakes')
    .filter(m => !m.resolved && (!subjectId || m.subjectId === subjectId) && (m.severity === 'High' || !m.resolved))
    .slice(0, 4)
    .map(m => ({ kind: 'mistake', id: m.id, subjectId: m.subjectId, label: m.title, detail: `${m.cause} · ${m.severity} severity`, mins: 3 }));
  return {
    dueCardCount: cards.length,
    items: [...fading, ...mistakes].slice(0, 8),
  };
}

/* ---------- 3. Mistake Intelligence & Pattern Radar ---------- */
export function mistakePatternRadar(subjectId = '') {
  const mistakes = Study.all('mistakes').filter(m => !subjectId || m.subjectId === subjectId);
  const problems = Study.all('problems').filter(p => !subjectId || p.subjectId === subjectId);
  const topics = new Map(Study.all('topics').map(t => [t.id, t]));

  const causeCounts = {};
  MISTAKE_CAUSES.forEach(c => { causeCounts[c] = 0; });
  for (const m of mistakes) {
    const c = MISTAKE_CAUSES.includes(m.cause) ? m.cause : 'Concept gap';
    causeCounts[c] = (causeCounts[c] || 0) + 1;
  }

  const openMistakes = mistakes.filter(m => !m.resolved);
  const resolvedMistakes = mistakes.filter(m => m.resolved);

  // Hotspot topics with repeated mistakes
  const topicCounts = new Map();
  for (const m of mistakes) {
    if (!m.topicId) continue;
    topicCounts.set(m.topicId, (topicCounts.get(m.topicId) || 0) + 1);
  }
  const hotspots = [...topicCounts.entries()]
    .map(([tid, cnt]) => ({ topicId: tid, topicName: topics.get(tid)?.name || 'Unknown topic', count: cnt }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const solvedProblems = problems.filter(p => p.status === 'Solved').length;
  const revisitProblems = problems.filter(p => p.status === 'Revisit').length;

  return {
    totalMistakes: mistakes.length,
    openMistakes: openMistakes.length,
    resolvedMistakes: resolvedMistakes.length,
    debugEntries: mistakes.filter(m => m.kind === 'debug').length,
    causeCounts,
    topCause: Object.entries(causeCounts).sort((a, b) => b[1] - a[1])[0] || ['Concept gap', 0],
    hotspots,
    totalProblems: problems.length,
    solvedProblems,
    revisitProblems,
  };
}

/* ---------- 4. Planner & Subject Readiness Score ---------- */
export function subjectReadiness(subjectId, today = D.today()) {
  const sub = Study.byId('subjects', subjectId);
  if (!sub) return null;
  const topics = Study.all('topics').filter(t => t.subjectId === subjectId);
  const cards = Study.all('cards').filter(c => c.subjectId === subjectId);
  const mistakes = Study.all('mistakes').filter(m => m.subjectId === subjectId);
  const problems = Study.all('problems').filter(p => p.subjectId === subjectId);
  const sessions = Study.all('sessions').filter(s => s.subjectId === subjectId);

  const coveragePct = topics.length
    ? Math.round(sum(topics, t => t.status === 'mastered' ? 100 : t.status === 'learning' ? 50 : 0) / topics.length)
    : 0;
  const retentionPct = topics.length
    ? Math.round(sum(topics, t => topicDecay(t, today).retentionPct) / topics.length)
    : (cards.length ? Math.round((cards.filter(c => !c.due || c.due > today).length / cards.length) * 100) : 0);
  const practicePct = problems.length
    ? Math.round((problems.filter(p => p.status === 'Solved').length / problems.length) * 100)
    : (sessions.length ? clamp(Math.round((sum(sessions, s => Number(s.actualMin) || 0) / 180) * 100), 0, 100) : coveragePct);
  const mistakeResPct = mistakes.length
    ? Math.round((mistakes.filter(m => m.resolved).length / mistakes.length) * 100)
    : 100;

  const hasActivity = topics.length || problems.length || sessions.length || cards.length;
  const score = hasActivity
    ? Math.round(coveragePct * 0.3 + retentionPct * 0.3 + practicePct * 0.25 + mistakeResPct * 0.15)
    : 0;
  const label = score >= 80 ? 'Exam ready' : score >= 60 ? 'On track' : score >= 35 ? 'Needs revision' : 'Early stage';
  const daysLeft = sub.targetDate ? D.diff(today, sub.targetDate) : null;
  const overdueTopics = topics.filter(t => t.scheduledDate && t.scheduledDate < today && t.status !== 'mastered').length;

  return {
    subjectId,
    name: sub.name,
    targetDate: sub.targetDate || '',
    daysLeft,
    score,
    label,
    coveragePct,
    retentionPct,
    practicePct,
    mistakeResPct,
    topicCount: topics.length,
    overdueTopics,
    focusMin: Math.round(sum(sessions, s => Number(s.actualMin) || 0)),
  };
}

export async function backwardPlanSubject(subjectId, targetDate, today = D.today()) {
  const sub = Study.byId('subjects', subjectId);
  if (!sub || !targetDate) return { scheduled: 0 };
  if (sub.targetDate !== targetDate) {
    await Study.save('subjects', { ...sub, targetDate }, { silent: true });
  }
  const open = Study.all('topics').filter(t => t.subjectId === subjectId && t.status !== 'mastered');
  if (!open.length) return { scheduled: 0 };

  const endDay = targetDate > today ? D.add(targetDate, -1) : today;
  const totalDays = Math.max(1, D.diff(today, endDay) + 1);
  // Schedule higher-difficulty & unreviewed topics earlier with buffer day before targetDate
  const ordered = [...open].sort((a, b) => (b.difficulty || 2) - (a.difficulty || 2));
  const updates = ordered.map((t, idx) => {
    const dayOffset = Math.min(totalDays - 1, Math.floor((idx * totalDays) / ordered.length));
    return { ...t, scheduledDate: D.add(today, dayOffset) };
  });
  await Study.saveMany('topics', updates, { silent: true });
  return { scheduled: updates.length, spanDays: totalDays };
}

export async function rescheduleOverdueTopics(subjectId = '', today = D.today()) {
  const subs = new Map(Study.all('subjects').map(s => [s.id, s]));
  const overdue = Study.all('topics').filter(t =>
    (!subjectId || t.subjectId === subjectId) &&
    t.status !== 'mastered' &&
    t.scheduledDate &&
    t.scheduledDate < today
  );
  if (!overdue.length) return { moved: 0 };

  const updates = overdue.map((t, idx) => {
    const sub = subs.get(t.subjectId);
    const maxDay = sub && sub.targetDate && sub.targetDate > today ? D.add(sub.targetDate, -1) : D.add(today, 10);
    const span = Math.max(1, D.diff(today, maxDay) + 1);
    const offset = Math.min(span - 1, Math.floor((idx * span) / overdue.length));
    return { ...t, scheduledDate: D.add(today, offset) };
  });
  await Study.saveMany('topics', updates, { silent: true });
  return { moved: updates.length };
}

/* ---------- 5. Thinking Tutor: Hint Ladder, Teach-Back & Note Quiz ---------- */
export function extractKeywords(text) {
  const words = String(text || '').toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || [];
  const freq = new Map();
  for (const w of words) {
    if (STOPWORDS.has(w)) continue;
    freq.set(w, (freq.get(w) || 0) + 1);
  }
  return [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w);
}

export function hintLadderFor({ topicId = '', promptText = '' } = {}) {
  const topic = topicId ? Study.byId('topics', topicId) : null;
  const note = topic && topic.noteId ? (S.data.notes || []).find(n => n.id === topic.noteId) : null;
  const relMistakes = Study.all('mistakes').filter(m =>
    (topicId && m.topicId === topicId) ||
    (promptText && m.title && promptText.toLowerCase().includes(m.title.toLowerCase().slice(0, 12)))
  );
  const keywords = extractKeywords(`${topic ? topic.name : ''} ${note ? note.body : ''} ${promptText}`).slice(0, 6);

  return [
    {
      level: 1,
      title: 'Level 1 · Frame the constraint',
      body: topic
        ? `Before solving "${topic.name}", state what inputs/constraints are fixed and what exact invariant or definition governs this problem.`
        : `Break "${promptText.slice(0, 80) || 'the problem'}" into: given facts, required output, and boundary constraints.`,
    },
    {
      level: 2,
      title: 'Level 2 · Core principle & keywords',
      body: keywords.length
        ? `Check how these core concepts connect: ${keywords.join(', ')}.${note ? ` (Referenced in your note "${note.title || 'Untitled'}")` : ''}`
        : 'Identify whether the bottleneck is a missing definition, state transition, complexity bound, or edge case.',
    },
    {
      level: 3,
      title: 'Level 3 · Step-by-step skeleton',
      body: note && note.body
        ? `Follow the structure from your note:\n${note.body.split('\n').filter(l => /^#+\s|^[-*]\s/.test(l.trim())).slice(0, 5).join('\n') || '1) State base case -> 2) Define core step -> 3) Verify boundary condition.'}`
        : '1) Solve the smallest non-trivial example by hand.\n2) Write the invariant or equation.\n3) Check complexity / edge cases against constraints.',
    },
    {
      level: 4,
      title: 'Level 4 · Verification & known traps',
      body: relMistakes.length
        ? `Watch out for your logged pitfall(s): ${relMistakes.slice(0, 2).map(m => `[${m.cause}] ${m.lesson || m.title}`).join(' · ')}`
        : 'Dry-run empty, single-element, and maximum boundary cases before marking solved.',
    },
  ];
}

export function evaluateTeachBack(referenceText, explanationText) {
  const exp = String(explanationText || '').trim();
  const refKeys = extractKeywords(referenceText).slice(0, 14);
  const expWords = new Set(extractKeywords(exp));
  const expLower = exp.toLowerCase();

  const matched = refKeys.filter(k => expWords.has(k) || expLower.includes(k));
  const missing = refKeys.filter(k => !matched.includes(k));
  const coveragePct = refKeys.length ? Math.round((matched.length / refKeys.length) * 100) : (exp.length > 30 ? 75 : 20);
  const wordCount = (exp.match(/\S+/g) || []).length;
  const hasExample = /\b(for example|e\.g\.|suppose|if|like|consider|when)\b/i.test(exp);
  const hasWhy = /\b(because|since|therefore|so that|reason|causes)\b/i.test(exp);

  return {
    wordCount,
    coveragePct,
    matched,
    missing: missing.slice(0, 6),
    hasExample,
    hasWhy,
    verdict: coveragePct >= 70 && wordCount >= 25
      ? 'Strong explanation — covers core concepts clearly.'
      : coveragePct >= 40
        ? 'Partial recall — review the missing concepts and add a concrete example.'
        : 'Needs another pass — explain why it works and address missing terms.',
  };
}

export function noteToQuizQuestions(noteIds = [], subjectId = '', maxQ = 8) {
  const qs = [];
  const notes = noteIds.length
    ? (S.data.notes || []).filter(n => noteIds.includes(n.id))
    : (S.data.notes || []).filter(n => !subjectId || (n.folder || '').toLowerCase().includes('study'));

  for (const n of notes) {
    const lines = String(n.body || '').split(/\r?\n/);
    for (const rawLine of lines) {
      if (qs.length >= maxQ) break;
      const line = rawLine.replace(/^[-*]\s*(?:\[[ x]\]\s*)?/i, '').trim();
      if (line.length < 12 || line.startsWith('#')) continue;

      // Pattern 1: Term: Definition or Term - Definition
      const defM = line.match(/^`?([A-Za-z0-9_@() /-]{3,40})`?\s*[:—-]\s+(.{6,140})$/);
      if (defM) {
        const term = defM[1].replace(/[*`]/g, '').trim();
        const def = defM[2].replace(/[*`]/g, '').trim();
        qs.push({ id: uid(), source: n.title || 'Note', question: `What is/does "${term}" in "${n.title || 'Untitled'}"?`, answer: def, keywords: extractKeywords(`${term} ${def}`).slice(0, 5) });
        continue;
      }

      // Pattern 2: Cloze on **bold** or `code`
      const emphM = line.match(/(?:\*\*([^*]{3,35})\*\*|`([^`]{3,35})`)/);
      if (emphM) {
        const target = (emphM[1] || emphM[2]).trim();
        const prompt = line.replace(emphM[0], '_____').replace(/[*`]/g, '');
        qs.push({ id: uid(), source: n.title || 'Note', question: `Fill in the blank (${n.title || 'Note'}): ${prompt}`, answer: target, keywords: [target.toLowerCase(), ...extractKeywords(target)] });
      }
    }
  }

  // Fallback / augment with subject flashcards
  if (qs.length < maxQ) {
    const cards = Study.all('cards').filter(c => !subjectId || c.subjectId === subjectId);
    for (const c of cards) {
      if (qs.length >= maxQ) break;
      qs.push({ id: uid(), cardId: c.id, source: 'Flashcard', question: c.front, answer: c.back, keywords: extractKeywords(c.back).slice(0, 5) });
    }
  }
  return qs.slice(0, maxQ);
}

export function checkQuizAnswer(qObj, userAnswer) {
  const ans = String(userAnswer || '').trim().toLowerCase();
  if (!ans) return { scorePct: 0, pass: false };
  const exact = String(qObj.answer || '').trim().toLowerCase();
  if (ans === exact || exact.includes(ans) && ans.length >= Math.min(8, exact.length * 0.6)) {
    return { scorePct: 100, pass: true };
  }
  const keys = qObj.keywords && qObj.keywords.length ? qObj.keywords : extractKeywords(exact);
  const hits = keys.filter(k => ans.includes(k));
  const scorePct = keys.length ? Math.round((hits.length / keys.length) * 100) : 0;
  return { scorePct, pass: scorePct >= 50 };
}

/* ---------- 6. Skill Evidence, Resume Lines & Weekly Review ---------- */
export function generateResumeLines(build, skills = Study.all('skills')) {
  if (!build) return [];
  const verifiedSkills = skills.filter(s => (s.verifiedProofs || []).some(p => p.id === build.id || p.label === build.title));
  const stackStr = build.stack ? build.stack : verifiedSkills.map(s => s.name).slice(0, 4).join(', ');
  const problemsCount = Study.all('problems').filter(p => p.status === 'Solved').length;
  const lines = [];

  lines.push(`Built ${build.title}${stackStr ? ` using ${stackStr}` : ''}${build.impactMetric ? `, achieving ${build.impactMetric}` : ''}.`);
  if (build.summary) {
    lines.push(`Designed and shipped ${build.title}: ${build.summary.replace(/\.$/, '')}${stackStr ? ` (${stackStr})` : ''}.`);
  }
  if (verifiedSkills.length || problemsCount > 0) {
    const skillNames = verifiedSkills.map(s => s.name).slice(0, 3).join(', ') || stackStr || 'core engineering';
    lines.push(`Applied ${skillNames} in production-style build workflows${problemsCount ? ` alongside ${problemsCount} solved practice problems` : ''}.`);
  }
  return lines;
}

export function weeklyStudyDigest(today = D.today()) {
  const from = D.add(today, -6);
  const sessions = Study.all('sessions').filter(s => s.date >= from && s.date <= today);
  const cardsReviewed = Study.all('cards').filter(c => c.lastReviewed >= from && c.lastReviewed <= today).length;
  const resolvedMistakes = Study.all('mistakes').filter(m => m.resolved && m.resolvedAt && D.dayOfEpoch(m.resolvedAt) >= from).length;
  const openMistakes = Study.all('mistakes').filter(m => !m.resolved).length;
  const solvedProblems = Study.all('problems').filter(p => p.status === 'Solved' && p.date >= from && p.date <= today).length;
  const subjects = Study.all('subjects').map(s => subjectReadiness(s.id, today)).filter(Boolean);
  const prof = focusProfileStats(sessions);

  return {
    from,
    to: today,
    sessionCount: sessions.length,
    totalMinutes: prof.totalMinutes,
    avgScore: prof.avgScore,
    avgTimeDeltaMin: prof.avgTimeDeltaMin,
    cardsReviewed,
    resolvedMistakes,
    openMistakes,
    solvedProblems,
    avgReadiness: subjects.length ? Math.round(sum(subjects, s => s.score) / subjects.length) : 0,
    subjects,
  };
}
