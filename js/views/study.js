/* Study OS View: 6 adaptive study systems:
   1) Focus System (Experiment Mode, Predict-vs-Actual, Focus Profile)
   2) Memory System (Fading-Topics Board, Revision Queue, Micro-Sessions, SM-2 Flashcards)
   3) Mistake Intelligence (Mistake Notebook, Debug Journal, Problem Tracker, Pattern Radar)
   4) Planner & Readiness (Subject Readiness Score, Backward Planner, Smart Rescheduler)
   5) Thinking Tutor (4-Stage Hint Ladder, Teach-Back Mode, Quiz From My Own Notes)
   6) Skill Evidence & Review (Skill Graph with Proof, Build Log, Resume Lines, Weekly Review) */
import { S } from '../state.js';
import { $, esc, clamp, D, sum, lsGet, lsSet, lsDel, pct, safeColor } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, openModal, formModal, confirmBox, confirmDelete, mkChart, cssv, SERIES, empty, progressBar, ring, md, ui, setUI } from '../core/ui.js';
import { save, byId } from '../db.js';
import { Focus, focusElapsedSec } from '../domain/focus.js';
import {
  Study, MISTAKE_CAUSES, EXPERIMENT_TAGS,
  focusProfileStats, fadingTopicsBoard, reviewTopic, dueCards, reviewCard,
  dueMicroQueue, mistakePatternRadar, subjectReadiness, backwardPlanSubject,
  rescheduleOverdueTopics, hintLadderFor, evaluateTeachBack,
  noteToQuizQuestions, checkQuizAnswer, generateResumeLines, weeklyStudyDigest,
} from '../domain/study.js';
import { askStudyTutor } from '../domain/ai.js';
import { VIEWS, go, refresh } from './registry.js';

const ACTIVE_EXP_KEY = 'study:activeExp';

function subOptions(sel = '') {
  const subs = Study.all('subjects');
  return `<option value="">Choose subject…</option>${subs.map(s => `<option value="${esc(s.id)}" ${sel === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}`;
}

function topicOptions(subId = '', sel = '') {
  const topics = Study.all('topics').filter(t => !subId || t.subjectId === subId);
  return `<option value="">Optional topic…</option>${topics.map(t => `<option value="${esc(t.id)}" ${sel === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}`;
}

/* ---------- Reusable Study Create/Edit Modals ---------- */
export function openSubjectModal(sub = null) {
  const isNew = !sub;
  formModal({
    title: isNew ? 'Add subject' : 'Edit subject',
    values: sub || { targetDate: D.add(D.today(), 30), weeklyHoursTarget: 8, color: '#7c6cf6' },
    submitText: isNew ? 'Add subject' : 'Save',
    fields: [
      { name: 'name', label: 'Subject / Exam name', required: true, placeholder: 'e.g. Operating Systems, DSA, Microeconomics' },
      { type: 'row', fields: [
        { name: 'code', label: 'Code (optional)', placeholder: 'e.g. CS301' },
        { name: 'targetDate', label: 'Target exam / deadline', type: 'date' },
      ] },
      { type: 'row', fields: [
        { name: 'weeklyHoursTarget', label: 'Weekly hours target', type: 'number', step: '1' },
        { name: 'color', label: 'Accent color', type: 'color' },
      ] },
    ],
    onSubmit: async v => {
      await Study.save('subjects', Object.assign(sub || {}, v));
      toast(isNew ? 'Subject added' : 'Subject saved', 'good');
      refresh();
    },
    onDelete: sub ? () => confirmBox({ title: 'Delete subject?', message: `Deletes "${sub.name}" and its topics, flashcards, mistakes, problems & study sessions.` }).then(async ok => {
      if (ok) { await Study.removeSubject(sub.id); toast('Subject removed'); refresh(); }
      return ok;
    }) : null,
  });
}

function openTopicModal(topic = null, presetSubId = '') {
  const subs = Study.all('subjects');
  if (!subs.length) { toast('Add a subject first.', 'info'); return openSubjectModal(); }
  const isNew = !topic;
  formModal({
    title: isNew ? 'Add study topic' : 'Edit topic',
    values: topic || { subjectId: presetSubId || subs[0].id, difficulty: 2, status: 'learning', targetHours: 2, noteId: '', scheduledDate: D.today() },
    submitText: isNew ? 'Add topic' : 'Save',
    fields: [
      { name: 'subjectId', label: 'Subject', type: 'select', required: true, options: subs.map(s => ({ value: s.id, label: s.name })) },
      { name: 'name', label: 'Topic name', required: true, placeholder: 'e.g. CPU Scheduling & Deadlocks' },
      { type: 'row', fields: [
        { name: 'difficulty', label: 'Difficulty (1–3)', type: 'select', options: [{ value: '1', label: '1 · Easy' }, { value: '2', label: '2 · Medium' }, { value: '3', label: '3 · Hard' }] },
        { name: 'status', label: 'Status', type: 'select', options: [{ value: 'pending', label: 'Not started' }, { value: 'learning', label: 'Learning' }, { value: 'mastered', label: 'Mastered' }] },
      ] },
      { type: 'row', fields: [
        { name: 'scheduledDate', label: 'Planned date', type: 'date' },
        { name: 'noteId', label: 'Linked note (for Tutor/Quiz)', type: 'select', empty: 'None', options: (S.data.notes || []).map(n => ({ value: n.id, label: n.title || 'Untitled note' })) },
      ] },
    ],
    onSubmit: async v => {
      v.difficulty = Number(v.difficulty) || 2;
      if (isNew && v.status !== 'pending') { v.lastReviewed = D.today(); v.reviewCount = 1; v.intervalDays = 2; }
      await Study.save('topics', Object.assign(topic || {}, v));
      toast(isNew ? 'Topic added' : 'Topic saved', 'good');
      refresh();
    },
    onDelete: topic ? () => confirmDelete('topic', async () => { await Study.remove('topics', topic.id); refresh(); }) : null,
  });
}

function openCardModal(card = null, presetSubId = '') {
  const subs = Study.all('subjects');
  if (!subs.length) { toast('Add a subject first.', 'info'); return openSubjectModal(); }
  const isNew = !card;
  formModal({
    title: isNew ? 'New flashcard' : 'Edit flashcard',
    values: card || { subjectId: presetSubId || subs[0].id, due: D.today() },
    submitText: isNew ? 'Add card' : 'Save',
    fields: [
      { name: 'subjectId', label: 'Subject', type: 'select', required: true, options: subs.map(s => ({ value: s.id, label: s.name })) },
      { name: 'front', label: 'Prompt / Question (Front)', type: 'textarea', rows: 2, required: true, placeholder: 'What condition defines Belady’s anomaly?' },
      { name: 'back', label: 'Answer / Explanation (Back)', type: 'textarea', rows: 3, required: true },
    ],
    onSubmit: async v => {
      await Study.save('cards', Object.assign(card || { ease: 2.5, interval: 0, reps: 0, lapses: 0, due: D.today() }, v));
      toast(isNew ? 'Flashcard added' : 'Flashcard saved', 'good');
      refresh();
    },
    onDelete: card ? () => confirmDelete('flashcard', async () => { await Study.remove('cards', card.id); refresh(); }) : null,
  });
}

function openMistakeModal(rec = null, kind = 'mistake') {
  const subs = Study.all('subjects');
  const topics = Study.all('topics');
  const isNew = !rec;
  const k = rec ? (rec.kind || 'mistake') : kind;
  formModal({
    title: isNew ? (k === 'debug' ? 'New debug journal entry' : 'Log mistake') : (k === 'debug' ? 'Edit debug entry' : 'Edit mistake'),
    values: rec || { kind: k, subjectId: subs[0]?.id || '', topicId: '', cause: k === 'debug' ? 'Setup/API' : 'Concept gap', severity: 'Medium', date: D.today(), resolved: false },
    submitText: isNew ? 'Save entry' : 'Save',
    fields: [
      { name: 'title', label: k === 'debug' ? 'Bug / Failure title' : 'Mistake summary', required: true, placeholder: k === 'debug' ? 'NullPointer in OrderController on empty cart' : 'Forgot base case when n === 0' },
      { type: 'row', fields: [
        { name: 'subjectId', label: 'Subject', type: 'select', empty: 'General', options: subs.map(s => ({ value: s.id, label: s.name })) },
        { name: 'topicId', label: 'Topic (optional)', type: 'select', empty: 'None', options: topics.map(t => ({ value: t.id, label: t.name })) },
      ] },
      { type: 'row', fields: [
        { name: 'cause', label: 'Root cause', type: 'select', options: MISTAKE_CAUSES },
        { name: 'severity', label: 'Severity', type: 'select', options: ['Low', 'Medium', 'High'] },
      ] },
      ...(k === 'debug' ? [
        { name: 'symptom', label: 'Symptom / Error trace', type: 'textarea', rows: 2, placeholder: 'What broke and how was it observed?' },
        { name: 'fix', label: 'Fix applied', type: 'textarea', rows: 2 },
        { name: 'prevention', label: 'Prevention rule', placeholder: 'e.g. Add null-guard unit test for empty payload' },
      ] : [
        { name: 'lesson', label: 'Key correction / Takeaway', type: 'textarea', rows: 2, placeholder: 'How to avoid this next time' },
      ]),
      { name: 'resolved', label: 'Resolved / Verified fixed', type: 'checkbox' },
    ],
    onSubmit: async v => {
      const payload = Object.assign(rec || { kind: k, date: D.today() }, v);
      if (payload.resolved && !payload.resolvedAt) payload.resolvedAt = Date.now();
      if (!payload.resolved) payload.resolvedAt = 0;
      await Study.save('mistakes', payload);
      toast('Saved to Mistake Intelligence', 'good');
      refresh();
    },
    onDelete: rec ? () => confirmDelete('entry', async () => { await Study.remove('mistakes', rec.id); refresh(); }) : null,
  });
}

function openProblemModal(prob = null) {
  const subs = Study.all('subjects');
  const topics = Study.all('topics');
  const isNew = !prob;
  formModal({
    title: isNew ? 'Log practice problem' : 'Edit problem',
    values: prob || { subjectId: subs[0]?.id || '', topicId: '', platform: 'LeetCode', difficulty: 'Medium', status: 'Solved', minutes: 25, date: D.today(), pattern: '' },
    submitText: isNew ? 'Add problem' : 'Save',
    fields: [
      { name: 'title', label: 'Problem name', required: true, placeholder: 'e.g. Course Schedule II / Normal Form 3NF Q4' },
      { type: 'row', fields: [
        { name: 'subjectId', label: 'Subject', type: 'select', empty: 'General', options: subs.map(s => ({ value: s.id, label: s.name })) },
        { name: 'topicId', label: 'Topic', type: 'select', empty: 'None', options: topics.map(t => ({ value: t.id, label: t.name })) },
      ] },
      { type: 'row', fields: [
        { name: 'platform', label: 'Platform / Source', placeholder: 'LeetCode, Gate PYQ, Textbook' },
        { name: 'pattern', label: 'Pattern / Technique', placeholder: 'Topological sort, DP, Binary search' },
      ] },
      { type: 'row', fields: [
        { name: 'difficulty', label: 'Difficulty', type: 'select', options: ['Easy', 'Medium', 'Hard'] },
        { name: 'status', label: 'Status', type: 'select', options: ['Solved', 'Revisit', 'Unsolved'] },
        { name: 'minutes', label: 'Minutes', type: 'number' },
      ] },
    ],
    onSubmit: async v => {
      v.minutes = Number(v.minutes) || 0;
      await Study.save('problems', Object.assign(prob || { date: D.today() }, v));
      toast(isNew ? 'Problem logged' : 'Problem saved', 'good');
      refresh();
    },
    onDelete: prob ? () => confirmDelete('problem', async () => { await Study.remove('problems', prob.id); refresh(); }) : null,
  });
}

function openBuildModal(b = null) {
  const isNew = !b;
  formModal({
    title: isNew ? 'Log build / project' : 'Edit build',
    values: b || { status: 'Building', date: D.today(), goalId: '' },
    submitText: isNew ? 'Save build' : 'Save',
    fields: [
      { name: 'title', label: 'Project / Build name', required: true, placeholder: 'e.g. Distributed Rate Limiter in Java' },
      { type: 'row', fields: [
        { name: 'stack', label: 'Tech / Skill stack', placeholder: 'Java, Spring Boot, Redis, JUnit' },
        { name: 'status', label: 'Status', type: 'select', options: ['Building', 'Shipped', 'Archived'] },
      ] },
      { type: 'row', fields: [
        { name: 'goalId', label: 'Linked Goal', type: 'select', empty: 'None', options: (S.data.goals || []).map(g => ({ value: g.id, label: g.title })) },
        { name: 'impactMetric', label: 'Measured impact / outcome', placeholder: 'e.g. <12ms p99 latency, 94% test coverage' },
      ] },
      { name: 'summary', label: 'What you built & architecture', type: 'textarea', rows: 2 },
      { name: 'url', label: 'Repo / Demo URL (optional)', type: 'url', placeholder: 'https://' },
    ],
    onSubmit: async v => {
      await Study.save('builds', Object.assign(b || { date: D.today() }, v));
      toast(isNew ? 'Build logged' : 'Build saved', 'good');
      refresh();
    },
    onDelete: b ? () => confirmDelete('build', async () => { await Study.remove('builds', b.id); refresh(); }) : null,
  });
}

function openSkillModal(sk = null) {
  const skills = Study.all('skills').filter(x => !sk || x.id !== sk.id);
  const builds = Study.all('builds');
  const notes = S.data.notes || [];
  const goals = S.data.goals || [];
  const isNew = !sk;
  const curProof = sk && sk.verifiedProofs && sk.verifiedProofs[0] ? `${sk.verifiedProofs[0].kind}:${sk.verifiedProofs[0].id}` : '';
  const proofOpts = [
    ...builds.map(b => ({ value: `build:${b.id}`, label: `Build: ${b.title}` })),
    ...goals.map(g => ({ value: `goal:${g.id}`, label: `Goal: ${g.title}` })),
    ...notes.map(n => ({ value: `note:${n.id}`, label: `Note: ${n.title || 'Untitled'}` })),
  ];
  formModal({
    title: isNew ? 'Add skill node' : 'Edit skill',
    values: sk ? { ...sk, level: String(sk.level || 2), proofRef: curProof } : { category: 'Technical', level: '2', proofRef: '' },
    submitText: isNew ? 'Add skill' : 'Save',
    fields: [
      { name: 'name', label: 'Skill name', required: true, placeholder: 'e.g. SQL Query Optimization, Dynamic Programming' },
      { type: 'row', fields: [
        { name: 'category', label: 'Domain', placeholder: 'Backend, Systems, CS Theory' },
        { name: 'level', label: 'Proficiency (1–5)', type: 'select', options: [{ value: '1', label: '1 · Beginner' }, { value: '2', label: '2 · Familiar' }, { value: '3', label: '3 · Proficient' }, { value: '4', label: '4 · Strong' }, { value: '5', label: '5 · Expert' }] },
      ] },
      { type: 'row', fields: [
        { name: 'prereqId', label: 'Prerequisite skill', type: 'select', empty: 'None', options: skills.map(s => ({ value: s.id, label: s.name })) },
        { name: 'proofRef', label: 'Verified proof link', type: 'select', empty: 'Unverified (add proof)', options: proofOpts },
      ] },
      { name: 'notes', label: 'Evidence summary', type: 'textarea', rows: 2, placeholder: 'Link to shipped work, problems solved, or notes' },
    ],
    onSubmit: async v => {
      const verifiedProofs = [];
      if (v.proofRef && v.proofRef.includes(':')) {
        const idx = v.proofRef.indexOf(':');
        const kind = v.proofRef.slice(0, idx);
        const id = v.proofRef.slice(idx + 1);
        const match = proofOpts.find(o => o.value === v.proofRef);
        verifiedProofs.push({ kind, id, label: match ? match.label : id });
      }
      await Study.save('skills', {
        ...(sk || {}),
        name: v.name,
        category: v.category || 'Technical',
        level: clamp(Number(v.level) || 2, 1, 5),
        prereqs: v.prereqId ? [v.prereqId] : [],
        verifiedProofs,
        notes: v.notes || '',
      });
      toast(isNew ? 'Skill added' : 'Skill saved', 'good');
      refresh();
    },
    onDelete: sk ? () => confirmDelete('skill', async () => { await Study.remove('skills', sk.id); refresh(); }) : null,
  });
}

/* ---------- Tab Renderers ---------- */
const STUDY_TABS = {
  focus(el) {
    const subs = Study.all('subjects');
    const prof = focusProfileStats();
    const activeExp = lsGet(ACTIVE_EXP_KEY, null);
    const fst = Focus.state();
    const sessions = [...Study.all('sessions')].sort((a, b) => (b.at || 0) - (a.at || 0));
    const defaultActMin = fst ? Math.max(1, Math.round(focusElapsedSec(fst) / 60)) : (activeExp ? activeExp.predictedMin : 25);

    el.innerHTML = `<div class="dash">
      <div class="w-6 stack" style="gap:16px">
        <div class="card">
          <div class="card-h">${ic('timer')}<h3>Experiment &amp; Predict-vs-Actual Focus</h3></div>
          <div class="card-b stack" style="gap:14px">
            <p class="muted" style="font-size:13px">Test block sizes &amp; environments, predict how long and how well you'll focus, then log actual outcomes to build your calibration profile.</p>
            <div class="frow">
              <div class="field"><label for="st-f-sub">Subject</label><select class="input sm" id="st-f-sub">${subOptions(activeExp?.subjectId || '')}</select></div>
              <div class="field"><label for="st-f-top">Topic</label><select class="input sm" id="st-f-top">${topicOptions(activeExp?.subjectId || '', activeExp?.topicId || '')}</select></div>
            </div>
            <div class="frow">
              <div class="field"><label for="st-f-exp">Experiment mode</label><select class="input sm" id="st-f-exp">${EXPERIMENT_TAGS.map(t => `<option value="${esc(t)}" ${(activeExp?.experimentTag || '25m Pomodoro') === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
              <div class="field"><label for="st-f-pmin">Predicted min</label><input class="input sm" id="st-f-pmin" type="number" min="1" max="240" value="${activeExp?.predictedMin || 25}"></div>
              <div class="field"><label for="st-f-pconf">Predicted confidence (1–5)</label><input class="input sm" id="st-f-pconf" type="number" min="1" max="5" value="${activeExp?.predictedConf || 4}"></div>
            </div>
            <div class="row" style="gap:8px">
              <button type="button" class="btn primary sm" id="st-start-exp">${ic('play')} ${activeExp ? 'Restart timer with experiment' : 'Start timed experiment'}</button>
              ${activeExp ? `<span class="pill accent">Tracking: ${esc(activeExp.experimentTag)}</span>` : ''}
            </div>
            <div class="study-divider"></div>
            <h4 style="font-size:13.5px;font-weight:620">Log actual outcome (Predict vs Actual)</h4>
            <div class="frow">
              <div class="field"><label for="st-f-amin">Actual min</label><input class="input sm" id="st-f-amin" type="number" min="1" max="300" value="${defaultActMin}"></div>
              <div class="field"><label for="st-f-ascore">Actual comprehension (1–5)</label><input class="input sm" id="st-f-ascore" type="number" min="1" max="5" value="4"></div>
              <div class="field"><label for="st-f-dist">Distractions count</label><input class="input sm" id="st-f-dist" type="number" min="0" max="50" value="0"></div>
            </div>
            <div class="field"><label for="st-f-note">Calibration note (optional)</label><input class="input sm" id="st-f-note" placeholder="e.g. Underestimated tricky proofs; zero phone interruptions helped"></div>
            <div class="row"><button type="button" class="btn sm" id="st-log-exp">${ic('check')} Save Predict-vs-Actual session</button></div>
          </div>
        </div>

        <div class="card">
          <div class="card-h">${ic('chart')}<h3>Experiment &amp; Window Profile</h3></div>
          <div class="card-b">
            ${prof.byExperiment.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Experiment / Window</th><th class="r">Sessions</th><th class="r">Avg Score</th><th class="r">Avg Distractions</th></tr></thead><tbody>
              ${prof.byExperiment.map(x => `<tr><td>${esc(x.name)}</td><td class="r num">${x.count}</td><td class="r num">${x.avgScore}/5</td><td class="r num">${x.avgDistractions}</td></tr>`).join('')}
              ${prof.byWindow.map(x => `<tr><td class="muted">${esc(x.name)}</td><td class="r num">${x.count}</td><td class="r num">${x.avgScore}/5</td><td class="r num">${x.avgDistractions}</td></tr>`).join('')}
            </tbody></table></div>` : '<p class="muted" style="font-size:13px">Log at least 1 study experiment to compare block sizes and time windows.</p>'}
          </div>
        </div>
      </div>

      <div class="w-6 stack" style="gap:16px">
        <div class="kpis k4" style="grid-template-columns:repeat(2,minmax(0,1fr));margin:0">
          <div class="card kpi"><div class="lbl">Best study window</div><div class="val" style="font-size:17px">${esc(prof.bestWindow)}</div><div class="sub">Best mode: ${esc(prof.bestExperiment)}</div></div>
          <div class="card kpi"><div class="lbl">Time calibration</div><div class="val ${Math.abs(prof.avgTimeDeltaMin) > 10 ? 'warn' : 'good'}">${prof.avgTimeDeltaMin >= 0 ? '+' : ''}${prof.avgTimeDeltaMin}m</div><div class="sub">${prof.timeAccuracyPct}% within 20% target</div></div>
          <div class="card kpi"><div class="lbl">Avg comprehension</div><div class="val">${prof.count ? prof.avgScore + '/5' : '—'}</div><div class="sub">Confidence bias: ${prof.confBias >= 0 ? '+' : ''}${prof.confBias} (${prof.overconfidentCount} overconfident)</div></div>
          <div class="card kpi"><div class="lbl">Deep study logged</div><div class="val">${prof.totalMinutes}m</div><div class="sub">${prof.count} calibrated session${prof.count === 1 ? '' : 's'}</div></div>
        </div>

        <div class="card">
          <div class="card-h">${ic('chart')}<h3>Predict vs Actual Duration</h3></div>
          <div class="card-b">${sessions.length ? `<div class="chart-box sm"><canvas id="ch-pva"></canvas></div>` : empty('timer', 'No study sessions logged', 'Run an experiment or log a session to visualize prediction calibration.')}</div>
        </div>

        <div class="card">
          <div class="card-h">${ic('clock')}<h3>Recent study sessions</h3></div>
          <div class="card-b flush" style="max-height:260px;overflow-y:auto">
            ${sessions.length ? sessions.slice(0, 12).map(s => {
              const sub = Study.byId('subjects', s.subjectId);
              return `<div class="list-row"><div class="t"><div>${esc(sub ? sub.name : 'General Study')} · <span class="pill accent">${esc(s.experimentTag || 'Standard')}</span></div><div class="meta">${D.fmt(s.date)} · Pred ${s.predictedMin || '?'}m (${s.predictedConf || '?'}/5) → Actual ${s.actualMin}m (${s.actualScore}/5)${s.notes ? ' · ' + esc(s.notes) : ''}</div></div><button type="button" class="btn ghost icon sm" data-rmsess="${esc(s.id)}" aria-label="Delete session">${ic('trash')}</button></div>`;
            }).join('') : '<p class="muted" style="padding:14px 16px;font-size:13px">No calibrated sessions yet.</p>'}
          </div>
        </div>
      </div>
    </div>`;

    const subSel = $('#st-f-sub', el), topSel = $('#st-f-top', el);
    subSel.onchange = () => { topSel.innerHTML = topicOptions(subSel.value, ''); };

    $('#st-start-exp', el).onclick = () => {
      const pMin = Math.max(1, Math.min(240, Number($('#st-f-pmin', el).value) || 25));
      const pConf = clamp(Number($('#st-f-pconf', el).value) || 4, 1, 5);
      const expTag = $('#st-f-exp', el).value;
      const subId = subSel.value, topId = topSel.value;
      lsSet(ACTIVE_EXP_KEY, { subjectId: subId, topicId: topId, experimentTag: expTag, predictedMin: pMin, predictedConf: pConf, startedAt: Date.now() });
      const subName = Study.byId('subjects', subId)?.name || 'Study';
      const topName = Study.byId('topics', topId)?.name;
      Focus.start({ phase: 'focus', minutes: pMin, taskTitle: `${subName}${topName ? ' · ' + topName : ''} (${expTag})` });
      refresh();
    };

    $('#st-log-exp', el).onclick = async () => {
      const pMin = Math.max(1, Number($('#st-f-pmin', el).value) || 25);
      const pConf = clamp(Number($('#st-f-pconf', el).value) || 4, 1, 5);
      const aMin = Math.max(1, Number($('#st-f-amin', el).value) || pMin);
      const aScore = clamp(Number($('#st-f-ascore', el).value) || 4, 1, 5);
      const dist = Math.max(0, Number($('#st-f-dist', el).value) || 0);
      const note = $('#st-f-note', el).value.trim();
      const subId = subSel.value, topId = topSel.value, expTag = $('#st-f-exp', el).value;
      await Study.save('sessions', {
        date: D.today(),
        at: Date.now(),
        hour: new Date().getHours(),
        subjectId: subId,
        topicId: topId,
        experimentTag: expTag,
        predictedMin: pMin,
        predictedConf: pConf,
        actualMin: aMin,
        actualScore: aScore,
        distractions: dist,
        notes: note,
      });
      if (topId) await reviewTopic(topId, aScore);
      lsDel(ACTIVE_EXP_KEY);
      if (Focus.state()) Focus.cancel();
      toast(`Logged ${aMin}m session (${aScore}/5 comprehension)`, 'good');
      refresh();
    };

    el.querySelectorAll('[data-rmsess]').forEach(b => b.onclick = () => confirmDelete('study session', async () => {
      await Study.remove('sessions', b.dataset.rmsess);
      refresh();
    }));

    if (sessions.length) {
      const last8 = sessions.slice(0, 8).reverse();
      mkChart($('#ch-pva', el), {
        type: 'bar',
        data: {
          labels: last8.map(s => D.short(s.date)),
          datasets: [
            { label: 'Predicted (m)', data: last8.map(s => s.predictedMin || 0), backgroundColor: cssv('--border-strong'), borderRadius: 5 },
            { label: 'Actual (m)', data: last8.map(s => s.actualMin || 0), backgroundColor: cssv('--accent'), borderRadius: 5 },
          ],
        },
        options: { plugins: { legend: { display: true, position: 'bottom' } }, scales: { y: { beginAtZero: true } } },
      });
    }
  },

  memory(el) {
    const subFilter = ui('studySub', '');
    const subs = Study.all('subjects');
    const fading = fadingTopicsBoard(subFilter);
    const dueC = dueCards(subFilter);
    const allC = Study.all('cards').filter(c => !subFilter || c.subjectId === subFilter);
    const mq = dueMicroQueue(subFilter);
    const microIdx = clamp(ui('microIdx', 0), 0, Math.max(0, mq.items.length - 1));
    const microOn = ui('microOn', false);
    const cardShowBack = ui('cardFlip', false);
    const curCard = dueC[0] || null;

    el.innerHTML = `<div class="toolbar">
      <select class="input sm" id="mem-sub" aria-label="Filter by subject">${subOptions(subFilter).replace('Choose subject…', 'All subjects')}</select>
      <span class="spacer"></span>
      <button type="button" class="btn sm" id="mem-micro-btn">${ic('zap')} ${microOn ? 'Close micro-session' : `Start 5m micro-session (${mq.items.length})`}</button>
      <button type="button" class="btn sm" id="mem-add-top">${ic('plus')} Topic</button>
      <button type="button" class="btn primary sm" id="mem-add-card">${ic('plus')} Flashcard</button>
    </div>

    ${microOn ? `<div class="card" style="margin-bottom:16px;border-color:var(--accent)">
      <div class="card-h">${ic('zap')}<h3>5-Minute Micro-Session</h3><span class="spacer"></span><span class="muted num">${mq.items.length ? `${microIdx + 1} / ${mq.items.length}` : 'Complete'}</span></div>
      <div class="card-b">${mq.items.length ? (() => {
        const it = mq.items[microIdx];
        return `<div class="stack" style="gap:10px">
          <div class="row"><span class="pill ${it.kind === 'mistake' ? 'bad' : 'warn'}">${it.kind === 'mistake' ? 'Open Mistake' : 'Fading Topic'}</span><b>${esc(it.label)}</b></div>
          <p class="muted" style="font-size:13px">${esc(it.detail)} · Suggested drill: ${it.mins}m quick recall.</p>
          <div class="row" style="gap:6px">
            <span class="muted" style="font-size:12.5px">Rate active recall:</span>
            ${it.kind === 'topic' ? [1, 2, 3, 4, 5].map(sc => `<button type="button" class="btn sm" data-mscore="${esc(it.id)}:${sc}">${sc}/5</button>`).join('')
              : `<button type="button" class="btn sm primary" data-mresolve="${esc(it.id)}">${ic('check')} Reviewed &amp; Resolved</button><button type="button" class="btn sm" data-mnext>Next item</button>`}
          </div>
        </div>`;
      })() : '<p class="good" style="font-size:13.5px">Micro-session complete! Nothing urgent left in today’s queue.</p>'}</div>
    </div>` : ''}

    <div class="dash">
      <div class="w-7 stack" style="gap:16px">
        <div class="card">
          <div class="card-h">${ic('flame')}<h3>Fading-Topics Board</h3><span class="spacer"></span><span class="muted num" style="font-size:12px">${fading.filter(t => t.urgency !== 'fresh').length} fading · ${fading.length} total</span></div>
          <div class="card-b flush">
            ${fading.length ? fading.map(t => `<div class="list-row">
              <div class="t clickable" data-etop="${esc(t.id)}">
                <div class="row" style="gap:6px"><span>${esc(t.name)}</span><span class="pill ${t.urgency === 'critical' ? 'bad' : t.urgency === 'fading' ? 'warn' : 'good'}">${t.retentionPct}% retention</span></div>
                <div class="meta">${esc(t.subjectName)} · ${t.daysSince}d since review · Next ${D.rel(t.nextDue)}${t.status === 'mastered' ? ' · Mastered' : ''}</div>
              </div>
              <div class="row nowrap" style="gap:4px">
                <button type="button" class="btn sm ghost" data-trev="${esc(t.id)}:2" title="Needs work">Hard</button>
                <button type="button" class="btn sm" data-trev="${esc(t.id)}:4" title="Recalled well">${ic('check')} Revised</button>
              </div>
            </div>`).join('') : empty('brain', 'No study topics yet', 'Add topics under your subjects to track memory decay and schedule revisions.', '<button class="btn primary sm" id="mem-empty-top">Add topic</button>')}
          </div>
        </div>
      </div>

      <div class="w-5 stack" style="gap:16px">
        <div class="card">
          <div class="card-h">${ic('layers')}<h3>Spaced-Repetition Flashcards</h3><span class="spacer"></span><span class="pill ${dueC.length ? 'warn' : 'good'}">${dueC.length} due</span></div>
          <div class="card-b stack" style="gap:12px">
            ${curCard ? `<div class="fc-deck" data-card-id="${esc(curCard.id)}">
              <div class="eyebrow">${esc(subs.find(s => s.id === curCard.subjectId)?.name || 'Flashcard')} · Interval ${curCard.interval || 0}d</div>
              <div class="fc-front">${esc(curCard.front)}</div>
              ${cardShowBack ? `<div class="fc-back">${esc(curCard.back)}</div>
                <div class="row" style="justify-content:center;gap:6px;margin-top:8px">
                  <button type="button" class="btn sm danger" data-cq="0">Again (1)</button>
                  <button type="button" class="btn sm" data-cq="1">Hard (2)</button>
                  <button type="button" class="btn sm primary" data-cq="2">Good (3)</button>
                  <button type="button" class="btn sm" data-cq="3">Easy (4)</button>
                </div>` : `<button type="button" class="btn primary" id="fc-flip">Show answer</button>`}
            </div>` : empty('check', allC.length ? 'All cards caught up!' : 'No flashcards yet', allC.length ? `${allC.length} card(s) scheduled for future days.` : 'Create flashcards manually or import from your Notes.', '')}
            <div class="row" style="justify-content:space-between;border-top:1px solid var(--border);padding-top:10px">
              <span class="muted" style="font-size:12px">${allC.length} cards in deck</span>
              <button type="button" class="btn sm ghost" id="fc-imp-notes">${ic('note')} Generate from Notes</button>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-h">${ic('checklist')}<h3>Revision Queue</h3></div>
          <div class="card-b flush" style="max-height:220px;overflow-y:auto">
            ${mq.items.length ? mq.items.map(it => `<div class="list-row"><div class="t"><div>${esc(it.label)}</div><div class="meta">${esc(it.detail)}</div></div><span class="pill">${it.mins}m</span></div>`).join('') : '<p class="muted" style="padding:12px 16px;font-size:13px">Nothing urgent queued.</p>'}
          </div>
        </div>
      </div>
    </div>`;

    $('#mem-sub', el).onchange = e => { setUI('studySub', e.target.value); refresh(); };
    $('#mem-micro-btn', el).onclick = () => { setUI('microOn', !microOn); setUI('microIdx', 0); refresh(); };
    $('#mem-add-top', el).onclick = () => openTopicModal(null, subFilter);
    const etBtn = $('#mem-empty-top', el); if (etBtn) etBtn.onclick = () => openTopicModal(null, subFilter);
    $('#mem-add-card', el).onclick = () => openCardModal(null, subFilter);

    el.querySelectorAll('[data-etop]').forEach(r => r.onclick = () => openTopicModal(Study.byId('topics', r.dataset.etop)));
    el.querySelectorAll('[data-trev]').forEach(b => b.onclick = async () => {
      const [id, sc] = b.dataset.trev.split(':');
      await reviewTopic(id, +sc);
      toast('Topic retention updated', 'good');
      refresh();
    });

    el.querySelectorAll('[data-mscore]').forEach(b => b.onclick = async () => {
      const [id, sc] = b.dataset.mscore.split(':');
      await reviewTopic(id, +sc);
      setUI('microIdx', microIdx + 1);
      refresh();
    });
    el.querySelectorAll('[data-mresolve]').forEach(b => b.onclick = async () => {
      const m = Study.byId('mistakes', b.dataset.mresolve);
      if (m) await Study.save('mistakes', { ...m, resolved: true, resolvedAt: Date.now() }, { silent: true });
      setUI('microIdx', microIdx + 1);
      refresh();
    });
    const mNext = el.querySelector('[data-mnext]');
    if (mNext) mNext.onclick = () => { setUI('microIdx', microIdx + 1); refresh(); };

    const flip = $('#fc-flip', el);
    if (flip) flip.onclick = () => { setUI('cardFlip', true); refresh(); };
    el.querySelectorAll('[data-cq]').forEach(b => b.onclick = async () => {
      if (!curCard) return;
      await reviewCard(curCard.id, +b.dataset.cq);
      setUI('cardFlip', false);
      refresh();
    });

    $('#fc-imp-notes', el).onclick = async () => {
      const qs = noteToQuizQuestions([], subFilter, 6);
      if (!qs.length) return toast('Write notes with definitions (`Term: details` or **bold** terms) first.', 'info');
      const targetSub = subFilter || subs[0]?.id || '';
      const cards = qs.filter(q => !q.cardId).map(q => ({
        subjectId: targetSub, front: q.question, back: q.answer, ease: 2.5, interval: 0, reps: 0, lapses: 0, due: D.today(),
      }));
      if (!cards.length) return toast('No new card pairs extracted from notes.', 'info');
      await Study.saveMany('cards', cards);
      toast(`Added ${cards.length} flashcard(s) from your notes`, 'good');
      refresh();
    };
  },

  mistakes(el) {
    const subFilter = ui('studySub', '');
    const mFilter = ui('mistFilter', 'all');
    const radar = mistakePatternRadar(subFilter);
    const mistakes = Study.all('mistakes')
      .filter(m => (!subFilter || m.subjectId === subFilter)
        && (mFilter === 'all' || (mFilter === 'open' && !m.resolved) || (mFilter === 'debug' && m.kind === 'debug') || (mFilter === 'mistake' && m.kind !== 'debug')))
      .sort((a, b) => (a.resolved - b.resolved) || (b.createdAt || 0) - (a.createdAt || 0));
    const problems = Study.all('problems')
      .filter(p => !subFilter || p.subjectId === subFilter)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    el.innerHTML = `<div class="toolbar">
      <select class="input sm" id="mk-sub" aria-label="Filter by subject">${subOptions(subFilter).replace('Choose subject…', 'All subjects')}</select>
      <div class="tabs">${[['all', 'All'], ['open', 'Open'], ['mistake', 'Mistakes'], ['debug', 'Debug journal']].map(([k, l]) => `<button type="button" class="${mFilter === k ? 'on' : ''}" data-mf="${k}">${l}</button>`).join('')}</div>
      <span class="spacer"></span>
      <button type="button" class="btn sm" id="mk-add-prob">${ic('plus')} Problem</button>
      <button type="button" class="btn sm" id="mk-add-dbg">${ic('bug')} Debug entry</button>
      <button type="button" class="btn primary sm" id="mk-add">${ic('plus')} Log mistake</button>
    </div>

    <div class="dash">
      <div class="card w-5">
        <div class="card-h">${ic('chart')}<h3>Mistake Pattern Radar</h3><span class="spacer"></span><span class="pill ${radar.openMistakes ? 'warn' : 'good'}">${radar.openMistakes} open</span></div>
        <div class="card-b stack" style="gap:12px">
          <div class="chart-box sm" style="height:210px"><canvas id="ch-radar"></canvas></div>
          <div style="font-size:12.5px" class="muted">Top root cause: <b style="color:var(--fg)">${esc(radar.topCause[0])}</b> (${radar.topCause[1]}) · Problems solved: <b>${radar.solvedProblems}/${radar.totalProblems}</b></div>
          ${radar.hotspots.length ? `<div class="stack" style="gap:4px"><div class="eyebrow">Hotspot topics</div>${radar.hotspots.map(h => `<div class="row nowrap" style="justify-content:space-between;font-size:12.5px"><span>${esc(h.topicName)}</span><span class="pill bad">${h.count}</span></div>`).join('')}</div>` : ''}
        </div>
      </div>

      <div class="w-7 stack" style="gap:16px">
        <div class="card">
          <div class="card-h">${ic('alert')}<h3>Mistake Notebook &amp; Debug Journal</h3></div>
          <div class="card-b flush" style="max-height:320px;overflow-y:auto">
            ${mistakes.length ? mistakes.map(m => `<div class="list-row ${m.resolved ? 'done' : ''}">
              <button type="button" class="check ${m.resolved ? 'on' : ''}" data-mres="${esc(m.id)}" aria-label="Mark mistake resolved">${ic('check')}</button>
              <div class="t clickable" data-med="${esc(m.id)}">
                <div class="row" style="gap:6px"><span>${esc(m.title)}</span><span class="pill ${m.kind === 'debug' ? 'info' : m.severity === 'High' ? 'bad' : 'warn'}">${esc(m.kind === 'debug' ? 'Debug' : m.cause)}</span></div>
                <div class="meta">${esc(m.kind === 'debug' ? [m.symptom, m.fix, m.prevention].filter(Boolean).join(' → ') : (m.lesson || m.cause))}</div>
              </div>
              <span class="muted hide-sm" style="font-size:12px">${esc(m.severity || 'Medium')}</span>
            </div>`).join('') : empty('bug', 'Clean slate', 'Log mistakes and debug sessions so the Pattern Radar exposes recurring blind spots.')}
          </div>
        </div>

        <div class="card">
          <div class="card-h">${ic('code')}<h3>Problem Tracker</h3><span class="spacer"></span><span class="muted num" style="font-size:12px">${radar.solvedProblems}/${radar.totalProblems} solved</span></div>
          <div class="card-b flush" style="max-height:280px;overflow-y:auto">
            ${problems.length ? problems.map(p => `<div class="list-row">
              <div class="t clickable" data-ped="${esc(p.id)}">
                <div class="row" style="gap:6px"><span>${esc(p.title)}</span><span class="pill ${p.status === 'Solved' ? 'good' : p.status === 'Revisit' ? 'warn' : ''}">${esc(p.status)}</span></div>
                <div class="meta">${[p.platform, p.difficulty, p.pattern, p.minutes ? p.minutes + 'm' : ''].filter(Boolean).map(esc).join(' · ')}</div>
              </div>
              <button type="button" class="btn sm ghost" data-ptog="${esc(p.id)}">${p.status === 'Solved' ? 'Solved' : 'Mark Solved'}</button>
            </div>`).join('') : empty('code', 'No problems tracked', 'Track LeetCode, exam past papers, and textbook exercises with pattern tags.')}
          </div>
        </div>
      </div>
    </div>`;

    $('#mk-sub', el).onchange = e => { setUI('studySub', e.target.value); refresh(); };
    el.querySelectorAll('[data-mf]').forEach(b => b.onclick = () => { setUI('mistFilter', b.dataset.mf); refresh(); });
    $('#mk-add', el).onclick = () => openMistakeModal(null, 'mistake');
    $('#mk-add-dbg', el).onclick = () => openMistakeModal(null, 'debug');
    $('#mk-add-prob', el).onclick = () => openProblemModal();
    el.querySelectorAll('[data-med]').forEach(r => r.onclick = () => openMistakeModal(Study.byId('mistakes', r.dataset.med)));
    el.querySelectorAll('[data-mres]').forEach(b => b.onclick = async () => {
      const m = Study.byId('mistakes', b.dataset.mres);
      const next = !m.resolved;
      await Study.save('mistakes', { ...m, resolved: next, resolvedAt: next ? Date.now() : 0 });
      refresh();
    });
    el.querySelectorAll('[data-ped]').forEach(r => r.onclick = () => openProblemModal(Study.byId('problems', r.dataset.ped)));
    el.querySelectorAll('[data-ptog]').forEach(b => b.onclick = async () => {
      const pr = Study.byId('problems', b.dataset.ptog);
      await Study.save('problems', { ...pr, status: pr.status === 'Solved' ? 'Revisit' : 'Solved' });
      refresh();
    });

    mkChart($('#ch-radar', el), {
      type: 'radar',
      data: {
        labels: MISTAKE_CAUSES,
        datasets: [{
          label: 'Mistakes',
          data: MISTAKE_CAUSES.map(c => radar.causeCounts[c] || 0),
          borderColor: cssv('--bad'),
          backgroundColor: cssv('--bad-soft'),
          pointBackgroundColor: cssv('--bad'),
        }],
      },
      options: { scales: { r: { beginAtZero: true, ticks: { stepSize: 1, precision: 0 }, grid: { color: cssv('--border') } } } },
    });
  },

  planner(el) {
    const subs = Study.all('subjects');
    const readiness = subs.map(s => subjectReadiness(s.id)).filter(Boolean);
    const totalOverdue = sum(readiness, r => r.overdueTopics);
    const scheduled = Study.all('topics')
      .filter(t => t.scheduledDate && t.status !== 'mastered')
      .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
    const subMap = new Map(subs.map(s => [s.id, s]));

    el.innerHTML = `${totalOverdue ? `<div class="banner warn" style="margin:0 0 16px">${ic('alert')}<span><b>${totalOverdue}</b> scheduled study topic(s) are overdue.</span><span class="spacer"></span><button type="button" class="btn sm primary" id="pl-resched">Reschedule cleanly</button></div>` : ''}
      <div class="dash">
        <div class="w-12">
          <div class="grid g-auto">
            ${readiness.length ? readiness.map(r => {
              const s = subMap.get(r.subjectId);
              return `<div class="card" style="padding:16px;display:flex;flex-direction:column;gap:12px">
                <div class="row nowrap"><span class="dotc" style="background:${safeColor(s?.color, 'var(--accent)')}"></span><b style="flex:1">${esc(r.name)}</b><span class="pill ${r.score >= 75 ? 'good' : r.score >= 45 ? 'warn' : 'bad'}">${esc(r.label)}</span><button type="button" class="btn ghost icon sm" data-esub="${esc(r.subjectId)}" aria-label="Edit subject">${ic('edit')}</button></div>
                <div class="row nowrap" style="gap:14px;align-items:center">${ring(r.score, safeColor(s?.color, 'var(--accent)'), 66)}
                  <div style="flex:1;min-width:0">
                    <div style="font-size:12.5px" class="muted">${r.targetDate ? `Target: ${D.fmt(r.targetDate)} (${r.daysLeft >= 0 ? r.daysLeft + 'd left' : Math.abs(r.daysLeft) + 'd past'})` : 'No target date set'}</div>
                    <div style="font-size:12px;margin-top:4px">${r.topicCount} topics · ${r.focusMin}m focus logged</div>
                  </div>
                </div>
                <div class="stack" style="gap:5px;font-size:12px">
                  <div class="row nowrap" style="justify-content:space-between"><span>Coverage</span><span class="num">${r.coveragePct}%</span></div>${progressBar(r.coveragePct)}
                  <div class="row nowrap" style="justify-content:space-between"><span>Retention</span><span class="num">${r.retentionPct}%</span></div>${progressBar(r.retentionPct, 'good')}
                  <div class="row nowrap" style="justify-content:space-between"><span>Practice &amp; Mistakes</span><span class="num">${Math.round((r.practicePct + r.mistakeResPct) / 2)}%</span></div>${progressBar(Math.round((r.practicePct + r.mistakeResPct) / 2), 'warn')}
                </div>
              </div>`;
            }).join('') : `<div class="card">${empty('target', 'No subjects yet', 'Add your exam or skill subjects to compute Readiness Scores and generate backward schedules.', '<button class="btn primary sm" id="pl-add-sub">Add subject</button>')}</div>`}
          </div>
        </div>

        <div class="card w-5">
          <div class="card-h">${ic('calendar')}<h3>Backward Planner</h3></div>
          <div class="card-b stack" style="gap:12px">
            <p class="muted" style="font-size:13px">Pick an exam or deadline date and distribute all remaining unmastered topics backward so the hardest concepts arrive first with a buffer day.</p>
            <div class="field"><label for="bp-sub">Subject</label><select class="input sm" id="bp-sub">${subOptions(subs[0]?.id || '')}</select></div>
            <div class="field"><label for="bp-date">Target exam / deadline date</label><input class="input sm" id="bp-date" type="date" value="${esc(subs[0]?.targetDate || D.add(D.today(), 21))}"></div>
            <label class="row nowrap" style="gap:8px;font-size:13px"><input type="checkbox" id="bp-tasks" style="accent-color:var(--accent)">Also create tasks in Tasks list</label>
            <button type="button" class="btn primary sm" id="bp-run">${ic('zap')} Generate backward plan</button>
          </div>
        </div>

        <div class="card w-7">
          <div class="card-h">${ic('checklist')}<h3>Scheduled Revision Plan</h3><span class="spacer"></span><span class="muted num" style="font-size:12px">${scheduled.length} open</span></div>
          <div class="card-b flush" style="max-height:300px;overflow-y:auto">
            ${scheduled.length ? scheduled.map(t => `<div class="list-row">
              <div class="t clickable" data-ptop="${esc(t.id)}">
                <div>${esc(t.name)}</div>
                <div class="meta">${esc(subMap.get(t.subjectId)?.name || 'Subject')} · Planned <span class="${t.scheduledDate < D.today() ? 'bad' : ''}">${D.rel(t.scheduledDate)}</span></div>
              </div>
              <button type="button" class="btn sm ghost" data-pdone="${esc(t.id)}">${ic('check')} Mastered</button>
            </div>`).join('') : '<p class="muted" style="padding:14px 16px;font-size:13px">Run the Backward Planner to schedule your upcoming topics.</p>'}
          </div>
        </div>
      </div>`;

    const addEmpty = $('#pl-add-sub', el); if (addEmpty) addEmpty.onclick = () => openSubjectModal();
    const resBtn = $('#pl-resched', el);
    if (resBtn) resBtn.onclick = async () => {
      const res = await rescheduleOverdueTopics();
      toast(`Rescheduled ${res.moved} topic(s) cleanly before exams`, 'good');
      refresh();
    };
    el.querySelectorAll('[data-esub]').forEach(b => b.onclick = () => openSubjectModal(Study.byId('subjects', b.dataset.esub)));
    el.querySelectorAll('[data-ptop]').forEach(r => r.onclick = () => openTopicModal(Study.byId('topics', r.dataset.ptop)));
    el.querySelectorAll('[data-pdone]').forEach(b => b.onclick = async () => {
      const t = Study.byId('topics', b.dataset.pdone);
      if (t) await Study.save('topics', { ...t, status: 'mastered', lastReviewed: D.today(), reviewCount: (t.reviewCount || 0) + 1 });
      refresh();
    });

    const bpSub = $('#bp-sub', el), bpDate = $('#bp-date', el);
    bpSub.onchange = () => { const s = Study.byId('subjects', bpSub.value); if (s && s.targetDate) bpDate.value = s.targetDate; };
    $('#bp-run', el).onclick = async () => {
      if (!bpSub.value || !bpDate.value) return toast('Choose a subject and target date.', 'bad');
      const res = await backwardPlanSubject(bpSub.value, bpDate.value);
      if ($('#bp-tasks', el).checked) {
        const subName = Study.byId('subjects', bpSub.value)?.name || 'Study';
        const tops = Study.all('topics').filter(t => t.subjectId === bpSub.value && t.status !== 'mastered' && t.scheduledDate);
        for (const t of tops) {
          if (!S.data.tasks.some(tk => tk.title === `Study: ${t.name}` && tk.due === t.scheduledDate)) {
            await save('tasks', { title: `Study: ${t.name}`, category: 'Study', due: t.scheduledDate, priority: t.difficulty === 3 ? 'High' : 'Medium', status: 'Not Started', subtasks: [], tags: ['study'] }, { silent: true });
          }
        }
      }
      toast(`Scheduled ${res.scheduled} topic(s) across ${res.spanDays || 1} day(s)`, 'good');
      refresh();
    };
  },

  tutor(el) {
    const subs = Study.all('subjects');
    const topics = Study.all('topics');
    const notes = S.data.notes || [];
    const selSub = ui('tutorSub', subs[0]?.id || '');
    const selTop = ui('tutorTop', '');
    const selNote = ui('tutorNote', notes[0]?.id || '');

    el.innerHTML = `<div class="toolbar">
      <select class="input sm" id="tt-sub" aria-label="Subject">${subOptions(selSub).replace('Choose subject…', 'Any subject')}</select>
      <select class="input sm" id="tt-top" aria-label="Topic">${topicOptions(selSub, selTop)}</select>
      <select class="input sm" id="tt-note" aria-label="Linked Note"><option value="">Choose note (optional)…</option>${notes.map(n => `<option value="${esc(n.id)}" ${selNote === n.id ? 'selected' : ''}>${esc(n.title || 'Untitled note')}</option>`).join('')}</select>
    </div>

    <div class="dash">
      <div class="card w-6">
        <div class="card-h">${ic('bulb')}<h3>4-Stage Hint Ladder</h3></div>
        <div class="card-b stack" style="gap:10px">
          <p class="muted" style="font-size:12.5px">Get progressive hints without spoiling the solution immediately. Works offline from your topic/mistakes, or refined by your configured free AI provider.</p>
          <div class="field"><label for="hl-q">Problem or question you’re stuck on</label><textarea class="input sm" id="hl-q" rows="2" placeholder="Paste the problem statement or concept question…"></textarea></div>
          <div class="row" style="gap:8px">
            <button type="button" class="btn primary sm" id="hl-gen">Build Hint Ladder</button>
            <button type="button" class="btn sm ghost" id="hl-ai">${ic('bot')} Ask AI Hints</button>
          </div>
          <div id="hl-out" class="stack" style="gap:8px"></div>
        </div>
      </div>

      <div class="card w-6">
        <div class="card-h">${ic('book')}<h3>Teach-Back Mode (Feynman Check)</h3></div>
        <div class="card-b stack" style="gap:10px">
          <p class="muted" style="font-size:12.5px">Explain the selected Topic or Note in your own words. Code checks exact concept coverage &amp; missing terms; AI gives optional Socratic feedback.</p>
          <div class="field"><label for="tb-exp">Your explanation</label><textarea class="input sm" id="tb-exp" rows="4" placeholder="Explain how it works and why, using a concrete example…"></textarea></div>
          <div class="row" style="gap:8px">
            <button type="button" class="btn primary sm" id="tb-eval">Evaluate Teach-Back</button>
            <button type="button" class="btn sm ghost" id="tb-ai">${ic('bot')} AI Critique</button>
          </div>
          <div id="tb-out"></div>
        </div>
      </div>

      <div class="card w-12">
        <div class="card-h">${ic('checklist')}<h3>Quiz From My Own Notes</h3><span class="spacer"></span><button type="button" class="btn primary sm" id="qz-gen">${ic('sparkle')} Generate quiz from note</button></div>
        <div class="card-b" id="qz-box"><p class="muted" style="font-size:13px">Select a note or subject above and click <b>Generate quiz from note</b> to turn your own Markdown headings, definitions (<code>Term: description</code>), <b>bold</b> phrases, and flashcards into active recall questions.</p></div>
      </div>
    </div>`;

    $('#tt-sub', el).onchange = e => { setUI('tutorSub', e.target.value); setUI('tutorTop', ''); refresh(); };
    $('#tt-top', el).onchange = e => { setUI('tutorTop', e.target.value); };
    $('#tt-note', el).onchange = e => { setUI('tutorNote', e.target.value); };

    const activeRefText = () => {
      const t = Study.byId('topics', $('#tt-top', el).value);
      const n = byId('notes', $('#tt-note', el).value || t?.noteId);
      return [t ? `${t.name}` : '', n ? `${n.title}\n${n.body}` : ''].filter(Boolean).join('\n');
    };

    // Hint Ladder
    let ladder = [], revealed = 1;
    const renderLadder = (aiNote = '') => {
      const box = $('#hl-out', el);
      if (!ladder.length && !aiNote) { box.innerHTML = ''; return; }
      box.innerHTML = ladder.slice(0, revealed).map(h => `<div class="hint-step"><b>${esc(h.title)}</b><div class="md" style="padding:4px 0 0">${md(h.body)}</div></div>`).join('')
        + (revealed < ladder.length ? `<button type="button" class="btn sm" id="hl-next">Reveal Level ${revealed + 1} Hint</button>` : '')
        + (aiNote ? `<div class="hint-step" style="border-color:var(--accent)"><b>AI Tutor Hints</b><div class="md" style="padding:4px 0 0">${md(aiNote)}</div></div>` : '');
      const nxt = $('#hl-next', box);
      if (nxt) nxt.onclick = () => { revealed++; renderLadder(aiNote); };
    };
    $('#hl-gen', el).onclick = () => {
      ladder = hintLadderFor({ topicId: $('#tt-top', el).value, promptText: $('#hl-q', el).value });
      revealed = 1;
      renderLadder();
    };
    $('#hl-ai', el).onclick = async () => {
      const q = $('#hl-q', el).value.trim() || Study.byId('topics', $('#tt-top', el).value)?.name || 'this problem';
      const subName = Study.byId('subjects', $('#tt-sub', el).value)?.name || '';
      const topName = Study.byId('topics', $('#tt-top', el).value)?.name || '';
      $('#hl-out', el).innerHTML = '<p class="muted" style="font-size:13px">Generating progressive hints…</p>';
      ladder = hintLadderFor({ topicId: $('#tt-top', el).value, promptText: q });
      revealed = 1;
      const aiTxt = await askStudyTutor('hint', { subjectName: subName, topicName: topName, contextText: activeRefText(), userInput: q });
      if (!aiTxt) toast('No AI provider active/reachable — showing deterministic Hint Ladder.', 'info');
      renderLadder(aiTxt || '');
    };

    // Teach-Back
    const runTeachEval = async (useAI = false) => {
      const exp = $('#tb-exp', el).value.trim();
      if (exp.length < 10) return toast('Write a short explanation first.', 'info');
      const ref = activeRefText() || Study.all('cards').filter(c => c.subjectId === $('#tt-sub', el).value).map(c => `${c.front} ${c.back}`).join('\n');
      const res = evaluateTeachBack(ref, exp);
      const out = $('#tb-out', el);
      out.innerHTML = `<div class="hint-step">
        <div class="row" style="justify-content:space-between"><b>Concept Coverage</b><span class="pill ${res.coveragePct >= 70 ? 'good' : res.coveragePct >= 40 ? 'warn' : 'bad'}">${res.coveragePct}%</span></div>
        <p style="font-size:13px;margin:6px 0">${esc(res.verdict)}</p>
        <div class="muted" style="font-size:12px">Words: ${res.wordCount} · Example included: ${res.hasExample ? 'Yes' : 'Add one'} · Explains why: ${res.hasWhy ? 'Yes' : 'Add reasoning'}</div>
        ${res.matched.length ? `<div style="font-size:12px;margin-top:6px"><b>Covered:</b> ${res.matched.map(esc).join(', ')}</div>` : ''}
        ${res.missing.length ? `<div style="font-size:12px;margin-top:4px;color:var(--warn)"><b>Missing cues:</b> ${res.missing.map(esc).join(', ')}</div>` : ''}
        <div id="tb-ai-res"></div>
      </div>`;
      if (useAI) {
        $('#tb-ai-res', out).innerHTML = '<p class="muted" style="font-size:12.5px;margin-top:6px">Requesting AI Socratic critique…</p>';
        const txt = await askStudyTutor('teachback', {
          subjectName: Study.byId('subjects', $('#tt-sub', el).value)?.name || '',
          topicName: Study.byId('topics', $('#tt-top', el).value)?.name || '',
          contextText: ref,
          userInput: exp,
        });
        $('#tb-ai-res', out).innerHTML = txt ? `<div class="md" style="margin-top:8px;padding:8px 0 0;border-top:1px solid var(--border)">${md(txt)}</div>` : '<p class="muted" style="font-size:12px;margin-top:6px">AI unavailable; deterministic evaluation shown above.</p>';
      }
    };
    $('#tb-eval', el).onclick = () => runTeachEval(false);
    $('#tb-ai', el).onclick = () => runTeachEval(true);

    // Note Quiz
    $('#qz-gen', el).onclick = () => {
      const nid = $('#tt-note', el).value;
      const qs = noteToQuizQuestions(nid ? [nid] : [], $('#tt-sub', el).value, 8);
      const qzBox = $('#qz-box', el);
      if (!qs.length) {
        qzBox.innerHTML = '<p class="warn" style="font-size:13px">Could not extract quiz items from this note yet. Add bullet definitions (`Term: Explanation`) or `**bold terms**` in Notes, or add Flashcards.</p>';
        return;
      }
      qzBox.innerHTML = `<div class="stack" style="gap:12px">${qs.map((q, i) => `<div class="hint-step" data-qi="${i}">
        <div class="row" style="justify-content:space-between;gap:8px"><b>Q${i + 1}. ${esc(q.question)}</b><span class="muted" style="font-size:11.5px">${esc(q.source)}</span></div>
        <div class="row nowrap" style="margin-top:8px;gap:8px"><input class="input sm" id="qza-${i}" placeholder="Type your recall answer…"><button type="button" class="btn sm" data-qchk="${i}">Check</button></div>
        <div id="qzr-${i}" style="margin-top:6px;font-size:12.5px"></div>
      </div>`).join('')}</div>`;
      qzBox.querySelectorAll('[data-qchk]').forEach(b => b.onclick = async () => {
        const i = +b.dataset.qchk;
        const ans = $(`#qza-${i}`, qzBox).value;
        const r = checkQuizAnswer(qs[i], ans);
        $(`#qzr-${i}`, qzBox).innerHTML = `<span class="pill ${r.pass ? 'good' : 'bad'}">${r.scorePct}% match</span> <span class="muted">Expected: ${esc(qs[i].answer)}</span>`;
        const topId = $('#tt-top', el).value;
        if (topId) {
          const t = Study.byId('topics', topId);
          if (t) await Study.save('topics', { ...t, quizTotal: (t.quizTotal || 0) + 1, quizCorrect: (t.quizCorrect || 0) + (r.pass ? 1 : 0) }, { silent: true });
        }
      });
    };
  },

  skills(el) {
    const skills = Study.all('skills');
    const builds = Study.all('builds');
    const digest = weeklyStudyDigest();
    const reviews = [...Study.all('reviews')].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const skillMap = new Map(skills.map(s => [s.id, s]));

    el.innerHTML = `<div class="dash">
      <div class="card w-6">
        <div class="card-h">${ic('award')}<h3>Skill Graph with Proof</h3><span class="spacer"></span><button type="button" class="btn primary sm" id="sk-add">${ic('plus')} Skill</button></div>
        <div class="card-b stack" style="gap:10px">
          ${skills.length ? skills.map(sk => {
            const prereqNames = (sk.prereqs || []).map(pid => skillMap.get(pid)?.name).filter(Boolean);
            const verified = (sk.verifiedProofs || []).length > 0;
            return `<div class="hint-step clickable" data-esk="${esc(sk.id)}">
              <div class="row nowrap" style="justify-content:space-between;gap:8px">
                <b>${esc(sk.name)}</b>
                <span class="pill ${verified ? 'good' : ''}">${verified ? `${sk.verifiedProofs.length} proof` : 'No proof yet'}</span>
                <span class="pill accent num">L${sk.level || 1}/5</span>
              </div>
              <div class="meta" style="margin-top:4px">${esc(sk.category || 'Skill')}${prereqNames.length ? ` · Prereq: ${prereqNames.map(esc).join(', ')}` : ''}${sk.verifiedProofs?.[0] ? ` · Evidence: ${esc(sk.verifiedProofs[0].label)}` : ''}</div>
              ${progressBar((sk.level || 1) * 20, verified ? 'good' : '')}
            </div>`;
          }).join('') : empty('award', 'No skills mapped yet', 'Add skills and link them to builds, goals, or study notes as verified proof.')}
        </div>
      </div>

      <div class="card w-6">
        <div class="card-h">${ic('code')}<h3>Build Log &amp; Resume Lines</h3><span class="spacer"></span><button type="button" class="btn primary sm" id="bl-add">${ic('plus')} Build</button></div>
        <div class="card-b stack" style="gap:10px">
          ${builds.length ? builds.map(b => `<div class="hint-step">
            <div class="row nowrap" style="justify-content:space-between;gap:8px">
              <b class="clickable" data-ebl="${esc(b.id)}">${esc(b.title)}</b>
              <span class="pill ${b.status === 'Shipped' ? 'good' : b.status === 'Building' ? 'info' : ''}">${esc(b.status)}</span>
              <button type="button" class="btn sm ghost" data-res="${esc(b.id)}">Resume lines</button>
            </div>
            <div class="meta" style="margin-top:4px">${[b.stack, b.impactMetric].filter(Boolean).map(esc).join(' · ')}</div>
            <div id="res-out-${esc(b.id)}" style="margin-top:6px" hidden></div>
          </div>`).join('') : empty('code', 'No builds logged', 'Track projects shipped and generate proof-backed resume bullet lines.')}
        </div>
      </div>

      <div class="card w-12">
        <div class="card-h">${ic('sparkle')}<h3>Weekly Study Review</h3><span class="spacer"></span><span class="muted" style="font-size:12px">${D.short(digest.from)} – ${D.short(digest.to)}</span></div>
        <div class="card-b stack" style="gap:12px">
          <div class="kpis k4" style="margin:0">
            <div class="card kpi"><div class="lbl">Study sessions</div><div class="val">${digest.sessionCount}</div><div class="sub">${digest.totalMinutes} min · avg ${digest.avgScore || '—'}/5</div></div>
            <div class="card kpi"><div class="lbl">Cards &amp; Problems</div><div class="val">${digest.cardsReviewed} / ${digest.solvedProblems}</div><div class="sub">cards revised · problems solved</div></div>
            <div class="card kpi"><div class="lbl">Mistakes resolved</div><div class="val">${digest.resolvedMistakes}</div><div class="sub">${digest.openMistakes} open remaining</div></div>
            <div class="card kpi"><div class="lbl">Avg readiness</div><div class="val">${digest.avgReadiness}%</div><div class="sub">${digest.subjects.length} subject(s)</div></div>
          </div>
          <div class="frow">
            <div class="field"><label for="swr-win">Top study win</label><input class="input sm" id="swr-win" placeholder="What clicked this week?"></div>
            <div class="field"><label for="swr-blk">Bottleneck / Next week focus</label><input class="input sm" id="swr-blk" placeholder="One adjustment for next week"></div>
          </div>
          <div class="row"><button type="button" class="btn primary sm" id="swr-save">${ic('check')} Save Weekly Study Review</button></div>
          ${reviews.length ? `<div class="stack" style="gap:6px;border-top:1px solid var(--border);padding-top:10px">${reviews.slice(0, 4).map(r => `<div class="row" style="justify-content:space-between;font-size:12.5px"><span><b>Week of ${D.fmt(r.weekOf)}:</b> ${esc(r.wins || '—')} ${r.nextPlan ? '→ ' + esc(r.nextPlan) : ''}</span><span class="pill">${r.statsSnapshot?.avgReadiness ?? 0}% ready · ${r.statsSnapshot?.totalMinutes ?? 0}m</span></div>`).join('')}</div>` : ''}
        </div>
      </div>
    </div>`;

    $('#sk-add', el).onclick = () => openSkillModal();
    el.querySelectorAll('[data-esk]').forEach(c => c.onclick = () => openSkillModal(Study.byId('skills', c.dataset.esk)));
    $('#bl-add', el).onclick = () => openBuildModal();
    el.querySelectorAll('[data-ebl]').forEach(c => c.onclick = () => openBuildModal(Study.byId('builds', c.dataset.ebl)));

    el.querySelectorAll('[data-res]').forEach(b => b.onclick = () => {
      const bd = Study.byId('builds', b.dataset.res);
      const out = $(`#res-out-${bd.id}`, el);
      const lines = generateResumeLines(bd, skills);
      out.hidden = !out.hidden;
      if (!out.hidden) {
        out.innerHTML = lines.map(l => `<div class="row nowrap" style="gap:6px;padding:4px 0;font-size:12.5px"><span style="flex:1">• ${esc(l)}</span><button type="button" class="btn ghost icon sm" data-cpline="${esc(l)}" aria-label="Copy bullet">${ic('copy')}</button></div>`).join('');
        out.querySelectorAll('[data-cpline]').forEach(cb => cb.onclick = () => {
          try { navigator.clipboard.writeText(cb.dataset.cpline).then(() => toast('Bullet copied')); } catch { toast('Copied text ready'); }
        });
      }
    });

    $('#swr-save', el).onclick = async () => {
      await Study.save('reviews', {
        weekOf: digest.from,
        wins: $('#swr-win', el).value.trim(),
        nextPlan: $('#swr-blk', el).value.trim(),
        statsSnapshot: { totalMinutes: digest.totalMinutes, avgReadiness: digest.avgReadiness, sessionCount: digest.sessionCount },
      });
      toast('Weekly study review saved', 'good');
      refresh();
    };
  },
};

VIEWS.study = {
  title: 'Study OS',
  icon: 'brain',
  render(el) {
    const tab = ui('studyTab', 'focus');
    const subs = Study.all('subjects');
    const fadingN = fadingTopicsBoard().filter(t => t.urgency !== 'fresh').length;
    const dueN = dueCards().length;
    const readiness = subs.map(s => subjectReadiness(s.id)).filter(Boolean);
    const avgR = readiness.length ? Math.round(sum(readiness, r => r.score) / readiness.length) : 0;

    el.innerHTML = `<div class="page-head">
        <div><h2>Study OS</h2><p>${subs.length} subject${subs.length === 1 ? '' : 's'} · ${avgR}% avg readiness · ${dueN} due card${dueN === 1 ? '' : 's'} · ${fadingN} fading topic${fadingN === 1 ? '' : 's'}</p></div>
        <span class="spacer"></span>
        <button type="button" class="btn" data-st-ask>${ic('bot')} Ask OS</button>
        <button type="button" class="btn primary" data-st-sub>${ic('plus')} Subject</button>
      </div>
      <div class="toolbar"><div class="tabs">${[
        ['focus', 'Focus & Calibrate'],
        ['memory', `Memory & Cards${dueN + fadingN ? ` (${dueN + fadingN})` : ''}`],
        ['mistakes', 'Mistakes & Radar'],
        ['planner', 'Planner & Readiness'],
        ['tutor', 'Thinking Tutor'],
        ['skills', 'Skills & Review'],
      ].map(([k, l]) => `<button type="button" class="${tab === k ? 'on' : ''}" data-stab="${k}">${l}</button>`).join('')}</div></div>
      <div id="st-body"></div>`;

    el.querySelector('[data-st-ask]').onclick = () => go('ask');
    el.querySelector('[data-st-sub]').onclick = () => openSubjectModal();
    el.querySelectorAll('[data-stab]').forEach(b => b.onclick = () => { setUI('studyTab', b.dataset.stab); refresh(); });
    (STUDY_TABS[tab] || STUDY_TABS.focus)($('#st-body', el));
  },
};
