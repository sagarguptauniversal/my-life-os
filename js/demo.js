/* Demo data generator, removal, and built-in default lists seeding. */
import { S, STORES } from './state.js';
import { D, uid, pad, lsGet, lsSet } from './core/utils.js';
import { toast, confirmBox, PALETTE } from './core/ui.js';
import { DB, save, saveSettings, nextTs } from './db.js';
import { PRIORITIES } from './domain/tasks.js';
import { Sync } from './sync.js';
import { refresh } from './views/registry.js';

export const LIST_KINDS = {
  contacts: { label: 'Important contacts', icon: 'contact', title: 'name', fields: [{ name: 'name', label: 'Name', required: true }, { type: 'row', fields: [{ name: 'phone', label: 'Phone', type: 'tel' }, { name: 'email', label: 'Email', type: 'email' }] }, { type: 'row', fields: [{ name: 'relation', label: 'Relation / role', placeholder: 'e.g. Family doctor' }, { name: 'birthday', label: 'Birthday', type: 'date' }] }, { name: 'note', label: 'Notes', type: 'textarea', rows: 2 }], cols: it => [it.relation, it.phone, it.email] },
  shopping: { label: 'Shopping list', icon: 'cart', check: true, title: 'text', fields: [{ name: 'text', label: 'Item', required: true }, { type: 'row', fields: [{ name: 'qty', label: 'Quantity', placeholder: 'e.g. 2 kg' }, { name: 'store', label: 'Where to buy' }] }], cols: it => [it.qty, it.store] },
  wishlist: { label: 'Wishlist', icon: 'gift', check: true, checkLabel: 'Bought', title: 'text', fields: [{ name: 'text', label: 'Item', required: true }, { type: 'row', fields: [{ name: 'price', label: 'Price', type: 'money' }, { name: 'priority', label: 'Priority', type: 'select', options: ['Someday', 'Want', 'Need'] }] }, { name: 'link', label: 'Link', type: 'url', placeholder: 'https://' }], cols: it => [it.priority, it.price ? String(it.price) : ''] },
  subscriptions: { label: 'Subscriptions & bills', icon: 'card', title: 'name', fields: [{ name: 'name', label: 'Name', required: true, placeholder: 'e.g. Spotify, Electricity' }, { type: 'row', fields: [{ name: 'amount', label: 'Amount', type: 'money', required: true }, { name: 'cycle', label: 'Billing cycle', type: 'select', options: ['Monthly', 'Quarterly', 'Yearly', 'Weekly'] }] }, { type: 'row', fields: [{ name: 'next', label: 'Next due date', type: 'date', required: true }, { name: 'method', label: 'Paid via', type: 'select', options: () => S.settings.methods }] }, { name: 'active', label: 'Active', type: 'checkbox', default: true }], cols: it => [it.cycle, String(it.amount ?? '')] },
  dates: { label: 'Important dates', icon: 'cake', title: 'title', fields: [{ name: 'title', label: 'What', required: true, placeholder: "e.g. Mom's birthday" }, { type: 'row', fields: [{ name: 'date', label: 'Date', type: 'date', required: true }, { name: 'type', label: 'Type', type: 'select', options: ['Birthday', 'Anniversary', 'Holiday', 'Exam', 'Other'] }] }, { name: 'yearly', label: 'Repeats every year', type: 'checkbox', default: true }, { name: 'note', label: 'Notes', type: 'textarea', rows: 2 }], cols: it => [it.type] },
  documents: { label: 'Documents index', icon: 'file', title: 'name', fields: [{ name: 'name', label: 'Document', required: true, placeholder: 'e.g. Passport, Degree certificate' }, { type: 'row', fields: [{ name: 'type', label: 'Type', type: 'select', options: ['ID', 'Academic', 'Certificate', 'Insurance', 'Warranty', 'Property', 'Medical', 'Other'] }, { name: 'expiry', label: 'Expiry / renewal', type: 'date' }] }, { name: 'location', label: 'Where it is kept', placeholder: 'e.g. Blue file in cupboard, DigiLocker, Google Drive/Docs' }, { name: 'note', label: 'Notes', type: 'textarea', rows: 2, hint: 'Keep passwords, PINs and ID numbers in the Vault, not here.' }], cols: it => [it.type, it.location] },
  ideas: { label: 'Ideas & future plans', icon: 'bulb', title: 'title', fields: [{ name: 'title', label: 'Idea', required: true }, { name: 'status', label: 'Status', type: 'select', options: ['New', 'Exploring', 'Planned', 'Done', 'Dropped'] }, { name: 'note', label: 'Details', type: 'textarea', rows: 4 }], cols: it => [it.status] },
  custom: { label: 'Custom list', icon: 'list', check: true, title: 'text', fields: [{ name: 'text', label: 'Item', required: true }, { name: 'note', label: 'Notes', type: 'textarea', rows: 2 }], cols: it => [it.note] },
};

export async function ensureDefaultLists() {
  if (S.data.lists.some(l => l.kind !== '_study') || lsGet('listsSeeded', false)) return;
  const kinds = ['contacts', 'shopping', 'wishlist', 'subscriptions', 'dates', 'documents', 'ideas'];
  for (const [i, k] of kinds.entries()) await save('lists', { name: LIST_KINDS[k].label, kind: k, items: [], order: i }, { silent: true });
  lsSet('listsSeeded', true);
}

export function hasDemo() {
  return STORES.some(s => s !== 'meta' && S.data[s].some(x => x.demo));
}

export async function removeDemo() {
  if (!(await confirmBox({ title: 'Remove demo data?', message: 'All sample records will be deleted. Anything you added yourself stays.', okText: 'Remove demo data', danger: true }))) return;
  for (const s of STORES.filter(x => x !== 'meta')) {
    const demo = S.data[s].filter(x => x.demo);
    for (const d of demo) { await DB.del(s, d.id); await Sync.track(s, d.id, 'del', d); }
    S.data[s] = S.data[s].filter(x => !x.demo);
  }
  for (const l of S.data.lists) {
    const before = (l.items || []).length;
    l.items = (l.items || []).filter(i => !i.demo);
    if (l.items.length !== before) {
      l.updatedAt = nextTs(l.updatedAt);
      await DB.put('lists', l);
      await Sync.track('lists', l.id, 'put');
    }
  }
  refresh();
  toast('Demo data removed');
}

export async function loadDemo() {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = a => a[Math.floor(rnd() * a.length)];
  const rint = (a, b) => Math.round(a + rnd() * (b - a));
  const t0 = D.today(), batch = { tx: [], budgets: [], debts: [], savings: [], tasks: [], habits: [], goals: [], notes: [], journal: [], events: [] };
  const mk = (s, o) => {
    const now = Date.now();
    batch[s].push({ id: uid() + batch[s].length, createdAt: now, updatedAt: now, demo: true, ...o });
    return batch[s][batch[s].length - 1];
  };
  const methods = S.settings.methods;
  for (let mo = -3; mo <= 0; mo++) {
    const ym = D.ymAdd(D.ym(t0), mo);
    const d1 = ym + '-01'; if (d1 <= t0) mk('tx', { type: 'income', amount: 9000, category: 'Pocket money', date: d1, method: 'UPI', desc: 'Monthly allowance' });
    const d2 = ym + '-12'; if (d2 <= t0) mk('tx', { type: 'income', amount: rint(10, 16) * 1000, category: 'Freelancing', date: d2, method: 'Net banking', desc: pick(['Website project', 'Logo design', 'Python tutoring']) });
    const d3 = ym + '-05'; if (d3 <= t0) mk('tx', { type: 'expense', amount: 4500, category: 'Rent', date: d3, method: 'UPI', desc: 'PG share' });
    const d4 = ym + '-08'; if (d4 <= t0) mk('tx', { type: 'expense', amount: 699, category: 'Bills', date: d4, method: 'UPI', desc: 'Mobile + internet' });
    for (let d = 1; d <= D.daysInMonth(ym); d++) {
      const k = `${ym}-${pad(d)}`; if (k > t0) break;
      if (rnd() < .75) mk('tx', { type: 'expense', amount: rint(60, 320), category: 'Food', date: k, method: pick(methods), desc: pick(['Canteen lunch', 'Chai & snacks', 'Dinner', 'Swiggy order', 'Groceries']) });
      if (rnd() < .35) mk('tx', { type: 'expense', amount: rint(20, 180), category: 'Travel', date: k, method: 'UPI', desc: pick(['Local train pass top-up', 'Auto', 'Metro', 'Bus']) });
      if (rnd() < .05) mk('tx', { type: 'expense', amount: rint(250, 1400), category: 'Shopping', date: k, method: pick(methods), desc: pick(['T-shirt', 'Earphones', 'Stationery', 'Shoes']) });
      if (rnd() < .07) mk('tx', { type: 'expense', amount: rint(150, 700), category: 'Entertainment', date: k, method: 'UPI', desc: pick(['Movie', 'Bowling with friends', 'Concert ticket']) });
      if (rnd() < .03) mk('tx', { type: 'expense', amount: rint(200, 900), category: 'Education', date: k, method: 'Debit card', desc: pick(['Udemy course', 'Reference book', 'Exam fee']) });
    }
  }
  [['Food', 6000], ['Shopping', 2000], ['Entertainment', 1200], ['Travel', 1500]].forEach(([category, limit]) => {
    if (!S.data.budgets.some(b => b.category === category)) mk('budgets', { category, limit });
  });
  mk('savings', { name: 'New laptop', target: 65000, deadline: D.addMonths(t0, 6), color: PALETTE[0], contributions: [{ id: uid(), amount: 8000, date: D.add(t0, -60), note: 'Freelance payment' }, { id: uid(), amount: 5000, date: D.add(t0, -25) }] });
  mk('savings', { name: 'Emergency fund', target: 20000, color: PALETTE[2], contributions: [{ id: uid(), amount: 3000, date: D.add(t0, -40) }] });
  mk('debts', { direction: 'owed', person: 'Rahul', amount: 450, date: D.add(t0, -6), due: D.add(t0, 2), note: 'Movie tickets', settled: false });
  mk('debts', { direction: 'owe', person: 'Priya', amount: 1200, date: D.add(t0, -10), due: D.add(t0, 5), note: 'Trip share', settled: false });
  const g1 = mk('goals', { title: 'Become placement-ready as a Java backend developer', desc: 'Strong DSA, Spring Boot projects and a polished resume before campus drives.', category: 'Career', term: 'long', target: D.addMonths(t0, 8), mode: 'auto', manual: 0, status: 'Active', milestones: [{ id: uid(), text: 'Finish Core Java + OOP', done: true }, { id: uid(), text: 'Solve 150 DSA problems', done: false }, { id: uid(), text: 'Build REST API project with Spring Boot', done: false }, { id: uid(), text: 'Mock interviews x5', done: false }], updates: [{ date: D.add(t0, -5), text: 'Completed collections framework revision.' }] });
  mk('goals', { title: 'Save ₹65,000 for a laptop', category: 'Financial', term: 'short', target: D.addMonths(t0, 6), mode: 'manual', manual: 20, status: 'Active', milestones: [], updates: [] });
  mk('goals', { title: 'Run a 5K under 30 minutes', category: 'Fitness', term: 'short', target: D.addMonths(t0, 2), mode: 'auto', status: 'Active', milestones: [{ id: uid(), text: 'Run 3 times a week for 4 weeks', done: true }, { id: uid(), text: 'Complete 5K without stopping', done: false }, { id: uid(), text: 'Sub-30 timed run', done: false }], updates: [] });
  const task = (title, o) => mk('tasks', { title, desc: '', priority: 'Medium', status: 'Not Started', category: 'Study', tags: [], subtasks: [], recur: 'none', remind: '', ...o });
  task('Submit DBMS assignment', { due: t0, time: '17:00', priority: 'High', tags: ['college'], subtasks: [{ id: uid(), text: 'ER diagram', done: true }, { id: uid(), text: 'Normalization questions', done: false }] });
  task('Solve 3 LeetCode problems', { due: t0, priority: 'Medium', recur: 'daily', category: 'Study', goalId: g1.id, tags: ['dsa'] });
  task('Pay mobile recharge', { due: D.add(t0, -1), priority: 'Urgent', category: 'Errands' });
  task('Revise OS scheduling algorithms', { due: D.add(t0, 2), priority: 'High', status: 'In Progress', tags: ['exam'] });
  task('Build Spring Boot CRUD API', { due: D.add(t0, 6), priority: 'High', status: 'In Progress', category: 'Study', goalId: g1.id, subtasks: [{ id: uid(), text: 'Set up project', done: true }, { id: uid(), text: 'Entity + repository', done: true }, { id: uid(), text: 'Controller + validation', done: false }, { id: uid(), text: 'Write tests', done: false }] });
  task('Update resume with projects', { due: D.add(t0, 9), priority: 'Medium', category: 'Work', goalId: g1.id });
  task('Clean room & do laundry', { due: D.add(t0, 1), priority: 'Low', category: 'Home', recur: 'weekly' });
  task('Book train tickets for holidays', { priority: 'Medium', status: 'On Hold', category: 'Personal' });
  for (let i = 1; i <= 12; i++) {
    const d = D.add(t0, -i);
    mk('tasks', { title: pick(['Read chapter notes', 'Lab record write-up', 'Gym session', 'Grocery run', 'Practice SQL queries', 'Watch lecture recording']), priority: pick(PRIORITIES), status: 'Completed', category: pick(S.settings.taskCats), tags: [], subtasks: [], recur: 'none', due: d, completedOn: d, completedAt: D.parse(d).getTime() + 15 * 3600e3, createdAt: D.parse(D.add(d, -2)).getTime() });
  }
  [['Exercise', 1, .7], ['Read 20 pages', 1, .65], ['Meditate', 1, .5], ['Drink water', 8, .75], ['Sleep before 12', 1, .55]].forEach(([name, target, p], i) => {
    const log = {};
    for (let d = 60; d >= 1; d--) {
      const k = D.add(t0, -d);
      if (rnd() < p + (d < 10 ? .15 : 0)) log[k] = target;
      else if (target > 1) log[k] = rint(2, target - 1);
    }
    if (i < 2) log[t0] = target;
    mk('habits', { name, freq: 'daily', target, color: PALETTE[i], log, createdAt: D.parse(D.add(t0, -60)).getTime() });
  });
  mk('habits', { name: 'Call parents', freq: 'weekly', target: 2, color: PALETTE[5], log: { [D.add(t0, -2)]: 1, [D.add(t0, -9)]: 1, [D.add(t0, -11)]: 1, [D.add(t0, -16)]: 1, [D.add(t0, -18)]: 1 }, createdAt: D.parse(D.add(t0, -30)).getTime() });
  mk('notes', { title: 'Spring Boot cheat sheet', folder: 'Study', tags: ['java', 'backend'], pinned: true, body: '# Spring Boot essentials\n\n## Annotations\n- `@RestController` for REST endpoints\n- `@Service`, `@Repository` for layers\n- `@Autowired` / constructor injection\n\n## Todo\n- [x] Understand DI\n- [ ] JPA relationships\n- [ ] Exception handling with `@ControllerAdvice`\n\n> Build one small project per concept.' });
  mk('notes', { title: 'Project ideas', folder: 'Ideas', tags: ['side-project'], pinned: false, body: '1. Expense splitter for hostel friends\n2. Campus lost & found app\n3. **Placement prep tracker** with spaced repetition' });
  mk('notes', { title: 'Things to buy for semester', folder: 'Personal', tags: [], pinned: false, body: '- Lab coat\n- Scientific calculator\n- Notebook set' });
  for (let d = 20; d >= 1; d--) {
    if (rnd() < .7) {
      const k = D.add(t0, -d);
      mk('journal', { id: k, date: k, mood: rint(2, 5), body: pick(['Productive day. Finished the assignment early and went for a run.', 'Felt a bit tired, but managed to revise two chapters.', 'Great coding session today, finally understood recursion properly.', 'Lazy morning. Need to sleep earlier.', 'Hung out with friends after college. Good break.']) });
    }
  }
  mk('events', { title: 'Data Structures lecture', date: D.weekStart(t0), time: '10:00', end: '11:00', recur: 'weekly', remind: '15', color: PALETTE[1], location: 'Room 304' });
  mk('events', { title: 'Mid-semester exam: OS', date: D.add(t0, 4), time: '09:30', end: '12:30', recur: 'none', remind: '1440', color: PALETTE[4] });
  mk('events', { title: 'Coding club meetup', date: D.add(t0, 2), time: '16:00', end: '18:00', recur: 'none', remind: '60', color: PALETTE[0] });
  mk('events', { title: 'Family dinner', date: D.add(t0, 6), allDay: true, recur: 'none', remind: '', color: PALETTE[3] });

  for (const s in batch) {
    await DB.putMany(s, batch[s]);
    S.data[s].push(...batch[s]);
    for (const r of batch[s]) await Sync.track(s, r.id, 'put');
  }
  await ensureDefaultLists();
  const L = k => S.data.lists.find(l => l.kind === k);
  const add = (k, items) => {
    const l = L(k);
    if (l) { l.items = l.items || []; items.forEach(i => l.items.push({ id: uid(), done: false, createdAt: Date.now(), demo: true, ...i })); }
  };
  add('contacts', [{ name: 'Dr. Mehta', relation: 'Family doctor', phone: '+91 98200 00000' }, { name: 'Hostel warden', relation: 'College', phone: '+91 22 0000 0000' }]);
  add('shopping', [{ text: 'Milk', qty: '1 L' }, { text: 'Notebooks', qty: '3' }, { text: 'Toothpaste', done: true }]);
  add('wishlist', [{ text: 'Mechanical keyboard', price: 4500, priority: 'Want' }, { text: 'Clean Code (book)', price: 650, priority: 'Need' }]);
  add('subscriptions', [{ name: 'Spotify', amount: 119, cycle: 'Monthly', next: D.add(t0, 3), method: 'UPI', active: true }, { name: 'Gym membership', amount: 1500, cycle: 'Monthly', next: D.add(t0, 12), method: 'UPI', active: true }, { name: 'Domain renewal', amount: 899, cycle: 'Yearly', next: D.addMonths(t0, 4), method: 'Debit card', active: true }]);
  add('dates', [{ title: "Mom's birthday", date: (+t0.slice(0, 4) - 30) + D.add(t0, 5).slice(4), type: 'Birthday', yearly: true }, { title: 'Parents anniversary', date: '2000-02-14', type: 'Anniversary', yearly: true }]);
  add('documents', [{ name: 'Passport', type: 'ID', location: 'Blue folder, top shelf', expiry: D.addMonths(t0, 30) }, { name: 'SSC & HSC marksheets', type: 'Academic', location: 'DigiLocker + original in file' }]);
  add('ideas', [{ title: 'Start a tech blog', status: 'Exploring', note: 'Write about what I learn each week.' }, { title: 'Trip to Gokarna after exams', status: 'Planned' }]);
  const mkStudy = (bucket, items) => {
    const id = `study_${bucket}`;
    let rec = S.data.lists.find(l => l.id === id);
    if (!rec) { rec = { id, name: `Study: ${bucket}`, kind: '_study', items: [], order: 999, createdAt: Date.now(), updatedAt: Date.now() }; S.data.lists.push(rec); }
    items.forEach(it => rec.items.push({ id: uid(), createdAt: Date.now(), updatedAt: Date.now(), demo: true, ...it }));
  };
  const s1Id = uid(), s2Id = uid();
  mkStudy('subjects', [
    { id: s1Id, name: 'DSA & Algorithms', code: 'CS201', targetDate: D.add(t0, 24), weeklyHoursTarget: 10, color: PALETTE[0] },
    { id: s2Id, name: 'Operating Systems', code: 'CS302', targetDate: D.add(t0, 12), weeklyHoursTarget: 8, color: PALETTE[1] },
  ]);
  const t1Id = uid(), t2Id = uid();
  mkStudy('topics', [
    { id: t1Id, subjectId: s1Id, name: 'Dynamic Programming on Trees', difficulty: 3, status: 'learning', lastReviewed: D.add(t0, -9), intervalDays: 3, reviewCount: 2, scheduledDate: D.add(t0, 1) },
    { subjectId: s1Id, name: 'Graph Shortest Paths (Dijkstra)', difficulty: 2, status: 'mastered', lastReviewed: D.add(t0, -2), intervalDays: 7, reviewCount: 3 },
    { id: t2Id, subjectId: s2Id, name: 'Deadlocks & Banker Algorithm', difficulty: 3, status: 'learning', lastReviewed: D.add(t0, -6), intervalDays: 2, reviewCount: 1, scheduledDate: t0 },
    { subjectId: s2Id, name: 'Virtual Memory & Page Replacement', difficulty: 2, status: 'learning', lastReviewed: D.add(t0, -4), intervalDays: 3, reviewCount: 2, scheduledDate: D.add(t0, 2) },
  ]);
  mkStudy('cards', [
    { subjectId: s2Id, front: 'What are the 4 Coffman conditions for deadlock?', back: 'Mutual exclusion, Hold and wait, No preemption, Circular wait.', ease: 2.5, interval: 1, reps: 1, lapses: 0, due: t0 },
    { subjectId: s1Id, front: 'What is the time complexity of Dijkstra with a binary heap?', back: 'O((V + E) log V) using priority queue.', ease: 2.5, interval: 2, reps: 1, lapses: 0, due: t0 },
  ]);
  mkStudy('mistakes', [
    { kind: 'mistake', subjectId: s1Id, topicId: t1Id, title: 'Missed negative weight cycle guard in shortest path', cause: 'Edge case', severity: 'High', lesson: 'Use Bellman-Ford instead of Dijkstra whenever edges can be negative.', date: D.add(t0, -3), resolved: false },
    { kind: 'debug', subjectId: s2Id, topicId: t2Id, title: 'Fork child shared buffer race condition', cause: 'Concept gap', severity: 'Medium', symptom: 'Intermittent corrupted output after wait()', fix: 'Flushed stdout before fork() and guarded critical section with mutex.', prevention: 'Always flush buffered streams before fork.', date: D.add(t0, -1), resolved: true, resolvedAt: Date.now() },
  ]);
  mkStudy('problems', [
    { subjectId: s1Id, topicId: t1Id, title: 'House Robber III', platform: 'LeetCode', difficulty: 'Medium', status: 'Solved', minutes: 28, pattern: 'Tree DP', date: D.add(t0, -2) },
    { subjectId: s1Id, title: 'Network Delay Time', platform: 'LeetCode', difficulty: 'Medium', status: 'Revisit', minutes: 35, pattern: 'Dijkstra', date: D.add(t0, -1) },
  ]);
  mkStudy('sessions', [
    { date: D.add(t0, -2), at: Date.now() - 2 * 864e5, hour: 9, subjectId: s1Id, topicId: t1Id, experimentTag: '50m Deep Block', predictedMin: 45, predictedConf: 4, actualMin: 52, actualScore: 5, distractions: 0, notes: 'Clean morning session' },
    { date: D.add(t0, -1), at: Date.now() - 864e5, hour: 21, subjectId: s2Id, topicId: t2Id, experimentTag: '25m Pomodoro', predictedMin: 25, predictedConf: 4, actualMin: 30, actualScore: 3, distractions: 2, notes: 'Slightly tired at night' },
  ]);
  const bId = uid();
  mkStudy('builds', [
    { id: bId, title: 'Spring Boot CRUD API', stack: 'Java, Spring Boot, PostgreSQL', status: 'Building', goalId: g1.id, impactMetric: '12 REST endpoints + JUnit integration tests', summary: 'Designed layered REST API with validation & DTO mapping.', date: t0 },
  ]);
  mkStudy('skills', [
    { name: 'Spring Boot & REST APIs', category: 'Backend', level: 3, prereqs: [], verifiedProofs: [{ kind: 'build', id: bId, label: 'Build: Spring Boot CRUD API' }], notes: 'Backed by CRUD API project and cheat sheet note.' },
    { name: 'Tree Dynamic Programming', category: 'Algorithms', level: 2, prereqs: [], verifiedProofs: [], notes: 'Practicing House Robber III & Diameter variants.' },
  ]);
  for (const l of S.data.lists) { await DB.put('lists', l); await Sync.track('lists', l.id, 'put'); }
  S.settings.onboarded = true;
  await saveSettings();
  refresh();
  toast('Demo data loaded. Remove it anytime from the dashboard or Settings.', 'info');
}
