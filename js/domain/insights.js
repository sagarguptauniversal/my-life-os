/* Deterministic OS-wide Cross-Module Insights & Rule-Based "Ask my OS" Engine.
   Computes ALL numbers strictly in code across Finance, Tasks, Habits, Goals, Notes, Journal, Calendar, Lists, Projects, and Study.
   Never reads Vault, App Lock hashes, API keys, Sync config, Auth tokens, or ZK secrets. */
import { S } from '../state.js';
import { D, sum, pct, money } from '../core/utils.js';
import { F } from './finance.js';
import { T } from './tasks.js';
import { H } from './habits.js';
import { G } from './goals.js';
import { E } from './calendar.js';
import { focusMinutesInRange } from './focus.js';
import {
  Study, fadingTopicsBoard, dueCards, mistakePatternRadar,
  subjectReadiness, focusProfileStats, weeklyStudyDigest,
} from './study.js';

const AI_KEY_PREFIX = 'lifeos:ai:';

export function redactSecrets(input, extraNames = []) {
  let s = String(input || '');
  // Scrub API keys, JWTs, bearer tokens, Supabase URLs, emails, phone/account digit runs
  s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]');
  s = s.replace(/\b(?:AIza[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z]{16,}|sk-or-[0-9A-Za-z_-]{16,}|sk-[0-9A-Za-z]{20,}|sb_secret_[0-9A-Za-z_-]+|sb_publishable_[0-9A-Za-z_-]+)\b/g, '[REDACTED_KEY]');
  s = s.replace(/https?:\/\/[a-z0-9-]+\.supabase\.co[^\s)"']*/gi, '[REDACTED_SYNC_URL]');
  s = s.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]');
  s = s.replace(/(?:\+?\d[\d\s-]{6,}\d)/g, '[REDACTED_NUMBER]');
  for (const name of extraNames) {
    const clean = String(name || '').trim();
    if (clean.length >= 3) {
      const re = new RegExp(`\\b${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
      s = s.replace(re, '[Person]');
    }
  }
  return s;
}

function personNamesList() {
  const names = new Set();
  for (const d of (S.data.debts || [])) { if (d.person) names.add(d.person); }
  const contacts = (S.data.lists || []).find(l => l.kind === 'contacts');
  if (contacts) { for (const c of (contacts.items || [])) { if (c.name) names.add(c.name); } }
  return [...names];
}

export function computeOSFacts({ query = '', scope = 'all', privacyTier = 'strict' } = {}) {
  const today = D.today();
  const ym = D.ym(today);
  const weekStart = D.add(today, -6);
  const monthStart = ym + '-01';
  const people = personNamesList();
  const scrub = (txt) => privacyTier === 'full_local' ? redactSecrets(txt) : redactSecrets(txt, people);

  // 1. Finance
  const finMonth = F.totals(F.inMonth(ym));
  const topCats = F.byCategory(F.inMonth(ym)).slice(0, 4);
  const overBudgets = F.budgetStatus(ym).filter(b => b.spent > b.limit);
  const openDebtsOwed = F.owedToMe();
  const openDebtsIOwe = F.iOwe();
  const educationSpendMonth = Math.round(sum(F.inMonth(ym).filter(t => t.type === 'expense' && /edu|study|book|course/i.test(t.category)), t => t.amount));

  // 2. Tasks & Focus
  const openTasks = T.open();
  const overdueTasks = T.overdue();
  const dueTodayTasks = T.today();
  const doneWeekTasks = S.data.tasks.filter(t => { const c = T.completedOn(t); return c && c >= weekStart && c <= today; });
  const focusMins7d = focusMinutesInRange(weekStart, today);

  // 3. Habits
  const activeHabits = H.active();
  const habitsTodayPct = H.dayPct(today);
  const topStreakHabit = activeHabits.length ? activeHabits.reduce((b, h) => H.streak(h) > H.streak(b) ? h : b, activeHabits[0]) : null;
  const lowHabits7d = activeHabits.filter(h => {
    const doneDays = D.range(weekStart, today).filter(k => H.doneOn(h, k)).length;
    return h.freq === 'daily' && doneDays <= 2;
  }).length;

  // 4. Goals & Projects / Builds
  const activeGoals = S.data.goals.filter(g => !G.done(g));
  const doneGoals = S.data.goals.filter(g => G.done(g));
  const avgGoalProgressPct = activeGoals.length ? Math.round(sum(activeGoals, g => G.progress(g)) / activeGoals.length) : 0;
  const builds = Study.all('builds');
  const activeBuilds = builds.filter(b => b.status === 'Building');
  const shippedBuilds = builds.filter(b => b.status === 'Shipped');

  // 5. Study
  const subjects = Study.all('subjects').map(s => subjectReadiness(s.id, today)).filter(Boolean);
  const fadingAll = fadingTopicsBoard('', today);
  const criticalFading = fadingAll.filter(t => t.urgency === 'critical').length;
  const fadingTopicsCount = fadingAll.filter(t => t.urgency !== 'fresh').length;
  const dueFlashcards = dueCards('', today).length;
  const radar = mistakePatternRadar();
  const focusProf = focusProfileStats();
  const studyDigest = weeklyStudyDigest(today);
  const skills = Study.all('skills');
  const verifiedSkillsCount = skills.filter(s => (s.verifiedProofs || []).length > 0).length;

  // 6. Calendar & Dates
  const upcomingEvents7d = [];
  for (let i = 0; i < 7; i++) {
    const k = D.add(today, i);
    for (const ev of E.on(k)) upcomingEvents7d.push({ date: k, title: ev.title, time: ev.time || '' });
  }

  // 7. Notes, Journal & Lists/Records (excluding Vault and _study internals)
  const userLists = (S.data.lists || []).filter(l => l.kind !== '_study');
  const subsList = userLists.find(l => l.kind === 'subscriptions');
  const subMonthlyTotal = subsList ? Math.round(sum((subsList.items || []).filter(x => x.active !== false), s => s.cycle === 'Yearly' ? s.amount / 12 : s.cycle === 'Quarterly' ? s.amount / 3 : s.cycle === 'Weekly' ? s.amount * 52 / 12 : s.amount)) : 0;
  const j30 = (S.data.journal || []).filter(j => j.id >= D.add(today, -29) && j.mood);
  const avgMood30d = j30.length ? +(sum(j30, j => j.mood) / j30.length).toFixed(2) : null;

  // 8. Cross-Module Correlations (100% code-computed!)
  const studySessions = Study.all('sessions');
  const moodMap = new Map((S.data.journal || []).filter(j => j.mood).map(j => [j.id, Number(j.mood)]));
  const highMoodSess = studySessions.filter(s => (moodMap.get(s.date) || 0) >= 4);
  const lowMoodSess = studySessions.filter(s => moodMap.has(s.date) && moodMap.get(s.date) <= 2);
  const highHabitDays = new Set(D.range(D.add(today, -29), today).filter(k => (H.dayPct(k) ?? 0) >= 70));
  const highHabitSess = studySessions.filter(s => highHabitDays.has(s.date));
  const lowHabitSess = studySessions.filter(s => !highHabitDays.has(s.date));

  const facts = {
    generatedOn: today,
    scope,
    privacyTier,
    currency: S.settings.currency || 'INR',
    finance: {
      balance: Math.round(F.balance()),
      monthIncome: Math.round(finMonth.inc),
      monthExpense: Math.round(finMonth.exp),
      monthNet: Math.round(finMonth.net),
      savingsRatePct: finMonth.inc ? finMonth.rate : 0,
      topSpendingCategories: topCats.map(([c, v]) => ({ category: c, amount: Math.round(v) })),
      overBudgetCount: overBudgets.length,
      overBudgetCategories: overBudgets.map(b => b.category),
      owedToMe: Math.round(openDebtsOwed),
      iOwe: Math.round(openDebtsIOwe),
      subscriptionsMonthly: subMonthlyTotal,
      educationSpendMonth,
    },
    tasks: {
      openCount: openTasks.length,
      overdueCount: overdueTasks.length,
      dueTodayCount: dueTodayTasks.length,
      completedLast7Days: doneWeekTasks.length,
      pomodoroMinutesLast7Days: focusMins7d,
    },
    habits: {
      activeCount: activeHabits.length,
      todayCompletionPct: habitsTodayPct,
      topStreakName: privacyTier === 'strict' ? (topStreakHabit ? 'Top habit' : 'None') : (topStreakHabit ? scrub(topStreakHabit.name) : 'None'),
      topStreakDays: topStreakHabit ? H.streak(topStreakHabit) : 0,
      habitsUnder2DaysThisWeek: lowHabits7d,
    },
    goalsAndProjects: {
      activeGoalsCount: activeGoals.length,
      completedGoalsCount: doneGoals.length,
      avgActiveProgressPct: avgGoalProgressPct,
      totalBuilds: builds.length,
      activeBuildsCount: activeBuilds.length,
      shippedBuildsCount: shippedBuilds.length,
    },
    study: {
      subjectCount: subjects.length,
      avgReadinessPct: studyDigest.avgReadiness,
      subjects: subjects.map(s => ({ name: s.name, readinessPct: s.score, label: s.label, daysLeft: s.daysLeft, overdueTopics: s.overdueTopics })),
      totalTopics: fadingAll.length,
      criticalFadingTopicsCount: criticalFading,
      fadingTopicsCount,
      dueFlashcardsCount: dueFlashcards,
      mistakesTotal: radar.totalMistakes,
      mistakesOpen: radar.openMistakes,
      topMistakeCause: radar.topCause[0],
      topMistakeCauseCount: radar.topCause[1],
      problemsSolved: radar.solvedProblems,
      problemsTotal: radar.totalProblems,
      studySessions7d: studyDigest.sessionCount,
      studyMinutes7d: studyDigest.totalMinutes,
      focusCalibrationDeltaMin: focusProf.avgTimeDeltaMin,
      focusBestWindow: focusProf.bestWindow,
      focusBestExperiment: focusProf.bestExperiment,
      skillsCount: skills.length,
      verifiedSkillsCount,
    },
    journalAndCalendar: {
      journalEntriesCount: (S.data.journal || []).length,
      avgMood30d,
      upcomingEvents7dCount: upcomingEvents7d.length,
      notesCount: (S.data.notes || []).length,
      listsCount: userLists.length,
      listItemsTotal: sum(userLists, l => (l.items || []).length),
    },
    crossModuleLinks: {
      highMoodFocusAvgScore: highMoodSess.length ? +(sum(highMoodSess, s => s.actualScore || 3) / highMoodSess.length).toFixed(2) : null,
      lowMoodFocusAvgScore: lowMoodSess.length ? +(sum(lowMoodSess, s => s.actualScore || 3) / lowMoodSess.length).toFixed(2) : null,
      highHabitFocusAvgScore: highHabitSess.length ? +(sum(highHabitSess, s => s.actualScore || 3) / highHabitSess.length).toFixed(2) : null,
      lowHabitFocusAvgScore: lowHabitSess.length ? +(sum(lowHabitSess, s => s.actualScore || 3) / lowHabitSess.length).toFixed(2) : null,
      openGoalLinkedTasks: openTasks.filter(t => !!t.goalId).length,
      dueRevisionPlusOverdueWork: fadingTopicsCount + dueFlashcards + overdueTasks.length,
    },
  };

  // Tier 2 ('redacted') & Tier 3 ('full_local'): include query-scoped context (strictly excluding Vault, Journal body in Tier 2, secrets)
  if (privacyTier !== 'strict') {
    const qTerms = String(query || '').toLowerCase().split(/\s+/).filter(w => w.length >= 3);
    const matchesQ = txt => !qTerms.length || qTerms.some(k => String(txt || '').toLowerCase().includes(k));
    facts.scopedContext = {
      overdueTaskTitles: overdueTasks.slice(0, 6).map(t => scrub(t.title)),
      dueTodayTaskTitles: dueTodayTasks.slice(0, 6).map(t => scrub(t.title)),
      activeGoalTitles: activeGoals.slice(0, 6).map(g => `${scrub(g.title)} (${G.progress(g)}%)`),
      fadingTopicNames: fadingAll.filter(t => t.urgency !== 'fresh').slice(0, 8).map(t => `${scrub(t.name)} (${t.retentionPct}% · ${scrub(t.subjectName)})`),
      openMistakeSummary: Study.all('mistakes').filter(m => !m.resolved).slice(0, 6).map(m => `${scrub(m.title)} [${m.cause}]`),
      buildTitles: builds.slice(0, 6).map(b => `${scrub(b.title)} [${b.status}]`),
      upcomingEvents: upcomingEvents7d.slice(0, 6).map(e => `${e.date}: ${scrub(e.title)}`),
      matchingNotes: (S.data.notes || [])
        .filter(n => matchesQ(`${n.title} ${n.body}`))
        .slice(0, 4)
        .map(n => ({ title: scrub(n.title || 'Untitled'), snippet: scrub(String(n.body || '').slice(0, privacyTier === 'full_local' ? 400 : 180)) })),
    };
    if (privacyTier === 'full_local') {
      facts.scopedContext.recentJournalSnippets = [...(S.data.journal || [])]
        .sort((a, b) => b.id.localeCompare(a.id))
        .slice(0, 3)
        .map(j => ({ date: j.id, mood: j.mood || 0, snippet: redactSecrets(String(j.body || '').slice(0, 220)) }));
    }
  }

  return facts;
}

export function answerRuleBased(query, scope = 'all') {
  const q = String(query || '').trim().toLowerCase();
  const facts = computeOSFacts({ query, scope, privacyTier: 'redacted' });
  const sections = [];
  const routes = new Set();
  const badges = [];

  const subjectMatched = Study.all('subjects').some(s => s.name && q.includes(s.name.toLowerCase()));
  const askAll0 = scope === 'all' && (!q || /\b(summary|overview|brief(?:ing)?|connect(?:ions?)?|pattern|why|all|everything|week|status|how am i|what(?:'s| is))\b/.test(q));
  const askStudy0 = scope === 'study' || askAll0 || subjectMatched || /\b(study|exam|readiness|fade|fading|topic|flashcard|card|mistake|debug|problem|tutor|quiz|focus|pomodoro|calib|skill|resume|build)\b/.test(q);
  const askFin0 = scope === 'finance' || askAll0 || /\b(money|finance|spend|expense|income|save|saving|budget|debt|owe|owed|subscription|bill|balance)\b/.test(q);
  const askProd0 = scope === 'productivity' || askAll0 || /\b(task|overdue|todo|habit|streak|goal|project|calendar|event|schedule|mood|journal|note|backlog)\b/.test(q);
  const noSpecificMatch = scope === 'all' && !askStudy0 && !askFin0 && !askProd0;
  const askStudy = askStudy0 || noSpecificMatch;
  const askFinance = askFin0 || noSpecificMatch;
  const askProd = askProd0 || noSpecificMatch;

  if (askStudy) {
    routes.add('study');
    const st = facts.study;
    const subText = st.subjects.length
      ? st.subjects.map(s => `${s.name}: ${s.readinessPct}% (${s.label}${s.daysLeft != null ? `, ${s.daysLeft}d left` : ''})`).join('; ')
      : 'No study subjects created yet';
    sections.push({
      heading: 'Study & Exam Readiness',
      bullets: [
        `Overall readiness: ${st.avgReadinessPct}% across ${st.subjectCount} subject(s) — ${subText}.`,
        `Memory queue: ${st.fadingTopicsCount} fading topic(s) (${st.criticalFadingTopicsCount} critical <45% retention) and ${st.dueFlashcardsCount} flashcard(s) due today.`,
        `Mistakes & problems: ${st.mistakesOpen} open mistake(s) (${st.mistakesTotal} logged; top cause: ${st.topMistakeCause} × ${st.topMistakeCauseCount}); ${st.problemsSolved}/${st.problemsTotal} practice problems solved.`,
        `Focus calibration (7d): ${st.studySessions7d} session(s) totaling ${st.studyMinutes7d} min; avg time estimate error ${st.focusCalibrationDeltaMin >= 0 ? '+' : ''}${st.focusCalibrationDeltaMin}m; best window: ${st.focusBestWindow}.`,
      ],
    });
    badges.push(`${st.avgReadinessPct}% Readiness`, `${st.fadingTopicsCount} Fading`, `${st.dueFlashcardsCount} Due Cards`);
  }

  if (askFinance) {
    routes.add('finance');
    const f = facts.finance;
    const topStr = f.topSpendingCategories.length
      ? f.topSpendingCategories.map(c => `${c.category}: ${money(c.amount)}`).join(', ')
      : 'no expenses logged this month';
    sections.push({
      heading: 'Finance & Cashflow',
      bullets: [
        `Current balance ${money(f.balance)} · This month: Income ${money(f.monthIncome)}, Expenses ${money(f.monthExpense)}, Net ${money(f.monthNet, { sign: true })} (${f.savingsRatePct}% savings rate).`,
        `Top spending: ${topStr}. Subscriptions average ${money(f.subscriptionsMonthly)}/month; Education spend this month ${money(f.educationSpendMonth)}.`,
        f.overBudgetCount ? `Budget alert: ${f.overBudgetCount} category(ies) over limit (${f.overBudgetCategories.join(', ')}).` : 'All tracked monthly budgets are within limit.',
        `Money owed / lent: Others owe you ${money(f.owedToMe)}, you owe ${money(f.iOwe)}.`,
      ],
    });
    badges.push(`Balance ${money(f.balance)}`, `Net ${money(f.monthNet, { sign: true })}`);
  }

  if (askProd) {
    routes.add('tasks');
    routes.add('habits');
    routes.add('goals');
    const tk = facts.tasks, hb = facts.habits, gp = facts.goalsAndProjects, jc = facts.journalAndCalendar;
    sections.push({
      heading: 'Tasks, Habits, Goals & Projects',
      bullets: [
        `Tasks: ${tk.openCount} open (${tk.overdueCount} overdue, ${tk.dueTodayCount} due today), ${tk.completedLast7Days} completed in the last 7 days, ${tk.pomodoroMinutesLast7Days} Pomodoro min logged.`,
        `Habits: ${hb.activeCount} active (${hb.todayCompletionPct == null ? '—' : hb.todayCompletionPct + '%'} completed today); top streak ${hb.topStreakDays}d; ${hb.habitsUnder2DaysThisWeek} daily habit(s) below 3 check-ins this week.`,
        `Goals & Projects: ${gp.activeGoalsCount} active goal(s) averaging ${gp.avgActiveProgressPct}% progress (${gp.openGoalLinkedTasks} goal-linked task(s) open); ${gp.shippedBuildsCount}/${gp.totalBuilds} build log projects shipped, ${facts.study.verifiedSkillsCount} skills verified with proof.`,
        `Notes, Journal & Calendar: ${jc.notesCount} note(s), ${jc.journalEntriesCount} journal entry(ies) (30d avg mood: ${jc.avgMood30d ?? '—'}/5), ${jc.upcomingEvents7dCount} calendar event(s) in the next 7 days.`,
      ],
    });
    badges.push(`${tk.overdueCount} Overdue`, `${gp.shippedBuildsCount} Builds`);
  }

  // Cross-module synthesis
  const cx = facts.crossModuleLinks;
  const crossBullets = [];
  if (cx.highMoodFocusAvgScore != null && cx.lowMoodFocusAvgScore != null) {
    crossBullets.push(`Mood ↔ Study link: On Good/Great mood days (>=4), your focus comprehension averaged ${cx.highMoodFocusAvgScore}/5 vs ${cx.lowMoodFocusAvgScore}/5 on low mood days.`);
  }
  if (cx.highHabitFocusAvgScore != null && cx.lowHabitFocusAvgScore != null) {
    crossBullets.push(`Habits ↔ Focus link: On >=70% habit-completion days, focus quality averaged ${cx.highHabitFocusAvgScore}/5 vs ${cx.lowHabitFocusAvgScore}/5 otherwise.`);
  }
  if (facts.study.overdueTopics > 0 || facts.tasks.overdueCount > 0 || facts.study.dueFlashcardsCount > 0) {
    crossBullets.push(`Combined backlog: ${cx.dueRevisionPlusOverdueWork} actionable items across OS (${facts.tasks.overdueCount} overdue tasks + ${facts.study.fadingTopicsCount} fading topics + ${facts.study.dueFlashcardsCount} due flashcards).`);
  }
  if (facts.finance.educationSpendMonth > 0 || facts.study.subjectCount > 0) {
    crossBullets.push(`Learning ROI: ${money(facts.finance.educationSpendMonth)} spent on Education this month alongside ${facts.study.studyMinutes7d} study min in the past 7 days (${facts.study.avgReadinessPct}% avg readiness).`);
  }
  if (crossBullets.length) {
    sections.push({ heading: 'Cross-Module Connections', bullets: crossBullets });
  }

  const mdLines = sections.map(s => `### ${s.heading}\n` + s.bullets.map(b => `- ${b}`).join('\n')).join('\n\n');
  return {
    mode: 'rule-based',
    providerLabel: 'Rule-Based OS Insights (Offline)',
    text: mdLines || 'Ask about your Study readiness, fading topics, mistakes, Finances, Tasks, Habits, Projects, or cross-OS patterns.',
    badges,
    routes: [...routes],
    facts,
  };
}
