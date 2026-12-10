/* Wiki-style [[Backlinks]] between Notes, Goals, and Tasks + inline autocomplete. */
import { S } from '../state.js';
import { esc } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { toast, setUI, confirmBox } from '../core/ui.js';
import { byId, save } from '../db.js';
import { go } from '../views/registry.js';

const WIKI_RE = /\[\[([^[\]\n]+)\]\]/g;

export function linkCandidates(query = '', excludeNoteId = '') {
  const q = String(query || '').trim().toLowerCase();
  const out = [];
  for (const n of S.data.notes) {
    if (n.id === excludeNoteId) continue;
    const t = n.title || 'Untitled';
    if (!q || t.toLowerCase().includes(q)) out.push({ kind: 'note', icon: 'note', id: n.id, title: t, sub: n.folder || 'Note' });
  }
  for (const g of S.data.goals) {
    if (!q || g.title.toLowerCase().includes(q)) out.push({ kind: 'goal', icon: 'target', id: g.id, title: g.title, sub: `Goal · ${g.category}` });
  }
  for (const t of S.data.tasks) {
    if (!q || t.title.toLowerCase().includes(q)) out.push({ kind: 'task', icon: 'tasks', id: t.id, title: t.title, sub: `Task · ${t.status}` });
  }
  return out.slice(0, 12);
}

export function extractWikiLinks(text) {
  const found = [];
  const seen = new Set();
  const s = String(text || '');
  let m;
  WIKI_RE.lastIndex = 0;
  while ((m = WIKI_RE.exec(s))) {
    const t = m[1].trim();
    const k = t.toLowerCase();
    if (t && !seen.has(k)) { seen.add(k); found.push(t); }
  }
  return found;
}

export function resolveWikiTarget(raw) {
  let q = String(raw || '').trim();
  let force = '';
  if (/^(note|goal|task):/i.test(q)) {
    force = q.slice(0, q.indexOf(':')).toLowerCase();
    q = q.slice(q.indexOf(':') + 1).trim();
  }
  const ql = q.toLowerCase();
  if (!ql) return null;
  if (!force || force === 'note') {
    const n = S.data.notes.find(x => (x.title || '').trim().toLowerCase() === ql);
    if (n) return { kind: 'note', rec: n };
  }
  if (!force || force === 'goal') {
    const g = S.data.goals.find(x => (x.title || '').trim().toLowerCase() === ql);
    if (g) return { kind: 'goal', rec: g };
  }
  if (!force || force === 'task') {
    const t = S.data.tasks.find(x => (x.title || '').trim().toLowerCase() === ql);
    if (t) return { kind: 'task', rec: t };
  }
  return null;
}

export async function openWikiTarget(raw) {
  const clean = String(raw || '').trim();
  const hit = resolveWikiTarget(clean);
  if (!hit) {
    const title = clean.replace(/^(note|goal|task):/i, '').trim();
    if (!title) return;
    if (await confirmBox({ title: `Create linked note?`, message: `"${title}" was not found. Create a new note with this title and open it?`, okText: 'Create & open' })) {
      const n = await save('notes', { title, body: '', folder: '', tags: [], pinned: false });
      setUI('noteSel', n.id);
      setUI('noteFolder', 'all');
      setUI('notePreview', false);
      go('notes');
    } else {
      toast(`No linked item named "${title}" found.`, 'info');
    }
    return;
  }
  if (hit.kind === 'note') {
    setUI('noteSel', hit.rec.id);
    setUI('noteFolder', 'all');
    setUI('notePreview', false);
    go('notes');
    return;
  }
  if (hit.kind === 'goal') {
    const { goalDetail } = await import('../views/goals.js');
    goalDetail(byId('goals', hit.rec.id));
    return;
  }
  if (hit.kind === 'task') {
    const { openTask } = await import('../modals.js');
    openTask(byId('tasks', hit.rec.id));
  }
}

export function wireWikiLinks(container) {
  if (!container) return;
  container.querySelectorAll('[data-wiki]').forEach(btn => {
    btn.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      openWikiTarget(btn.dataset.wiki);
    };
  });
}

export function findBacklinks(title, excludeNoteId = '') {
  const tl = String(title || '').trim().toLowerCase();
  if (!tl) return [];
  const matches = (txt) => extractWikiLinks(txt).some(x => x.toLowerCase().replace(/^(note|goal|task):/i, '').trim() === tl);
  const refs = [];

  for (const n of S.data.notes) {
    if (n.id === excludeNoteId) continue;
    if (matches(n.body)) refs.push({ kind: 'note', icon: 'note', id: n.id, title: n.title || 'Untitled', sub: 'Note' });
  }
  for (const j of S.data.journal) {
    if (matches(j.body)) refs.push({ kind: 'journal', icon: 'book', id: j.id, title: j.id, sub: 'Journal entry' });
  }
  for (const t of S.data.tasks) {
    if (matches(t.desc)) refs.push({ kind: 'task', icon: 'tasks', id: t.id, title: t.title, sub: 'Task' });
  }
  for (const g of S.data.goals) {
    if (matches(g.desc) || (g.updates || []).some(u => matches(u.text))) {
      refs.push({ kind: 'goal', icon: 'target', id: g.id, title: g.title, sub: 'Goal' });
    }
  }
  return refs;
}

export function attachWikiAutocomplete(textarea, { excludeNoteId = '', onInsert } = {}) {
  if (!textarea || !textarea.parentElement) return;
  const host = textarea.parentElement;
  let box = null, items = [], sel = 0, startIdx = -1;

  const close = () => {
    if (box) { box.remove(); box = null; }
    startIdx = -1; items = [];
  };

  const applyPick = (idx) => {
    const it = items[idx];
    if (!it || startIdx < 0) return;
    const pos = textarea.selectionStart;
    const before = textarea.value.slice(0, startIdx);
    const after = textarea.value.slice(pos);
    const insert = `[[${it.title}]]`;
    textarea.value = before + insert + after;
    const nextPos = before.length + insert.length;
    textarea.selectionStart = textarea.selectionEnd = nextPos;
    textarea.focus();
    close();
    onInsert && onInsert();
  };

  const renderBox = () => {
    if (!items.length) { close(); return; }
    if (!box) {
      box = document.createElement('div');
      box.className = 'wiki-ac';
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      host.appendChild(box);
    }
    box.innerHTML = items.map((it, i) => `<button type="button" class="wiki-ac-it ${i === sel ? 'on' : ''}" data-wi="${i}">${ic(it.icon)}<span class="ellipsis">${esc(it.title)}</span><span class="muted">${esc(it.sub)}</span></button>`).join('');
    box.querySelectorAll('[data-wi]').forEach(b => {
      b.onmousedown = e => { e.preventDefault(); applyPick(+b.dataset.wi); };
    });
  };

  textarea.addEventListener('input', () => {
    const pos = textarea.selectionStart;
    const slice = textarea.value.slice(0, pos);
    const idx = slice.lastIndexOf('[[');
    if (idx < 0 || slice.slice(idx + 2).includes(']]') || slice.slice(idx + 2).includes('\n')) {
      close();
      return;
    }
    const q = slice.slice(idx + 2);
    startIdx = idx;
    items = linkCandidates(q, excludeNoteId);
    sel = 0;
    renderBox();
  });

  textarea.addEventListener('keydown', e => {
    if (!box || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % items.length; renderBox(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; renderBox(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applyPick(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });

  textarea.addEventListener('blur', () => setTimeout(close, 150));
}
