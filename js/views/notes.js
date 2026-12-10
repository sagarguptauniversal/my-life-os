/* Notes view: folders, search, markdown editor, live preview. */
import { S } from '../state.js';
import { $, esc, D, debounce } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { confirmDelete, formModal, md, stripMd, empty, ui, setUI } from '../core/ui.js';
import { save, removeItem, saveSettings, byId } from '../db.js';
import { attachWikiAutocomplete, extractWikiLinks, findBacklinks, wireWikiLinks } from '../domain/backlinks.js';
import { openTask } from '../modals.js';
import { goalDetail } from './goals.js';
import { VIEWS, go, refresh } from './registry.js';

function filteredNotes() {
  const folder = ui('noteFolder', 'all'), q = ui('noteQ', '').toLowerCase();
  return S.data.notes
    .filter(n => (folder === 'all' || (folder === 'pinned' ? n.pinned : folder === '__none' ? !n.folder : n.folder === folder)) && (!q || [n.title, n.body, (n.tags || []).join(' ')].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => (b.pinned - a.pinned) || b.updatedAt - a.updatedAt);
}

function drawNoteList() {
  const box = $('#n-items');
  if (!box) return;
  const l = filteredNotes(), sel = ui('noteSel', '');
  box.innerHTML = l.length
    ? l.map(n => `<div class="n-item ${n.id === sel ? 'on' : ''}" data-note="${esc(n.id)}"><div class="tt">${n.pinned ? `<span style="color:var(--accent);display:flex">${ic('pin')}</span>` : ''}<span>${esc(n.title || 'Untitled')}</span></div><div class="ex">${esc(stripMd(n.body).slice(0, 140)) || '<span class="faint">Empty note</span>'}</div><div class="dt">${new Date(n.updatedAt).toLocaleDateString()}${n.folder ? ' · ' + esc(n.folder) : ''}${(n.tags || []).map(t => ' · #' + esc(t)).join('')}</div></div>`).join('')
    : empty('note', S.data.notes.length ? 'No notes found' : 'No notes yet', S.data.notes.length ? 'Try a different search or folder.' : 'Capture ideas, lecture notes, plans and checklists.');
  box.querySelectorAll('[data-note]').forEach(r => r.onclick = () => { setUI('noteSel', r.dataset.note); setUI('notePreview', false); refresh(); });
}

export async function newNote() {
  const folder = ui('noteFolder', 'all');
  const n = await save('notes', { title: '', body: '', folder: !['all', 'pinned', '__none'].includes(folder) ? folder : '', tags: [], pinned: folder === 'pinned' }, { silent: true });
  setUI('noteSel', n.id);
  setUI('notePreview', false);
  if (S.route !== 'notes') go('notes');
  else refresh();
  setTimeout(() => { const t = $('.n-title'); t && t.focus(); }, 60);
}

function drawEditor(n) {
  const box = $('#n-editor');
  if (!box) return;
  if (!n) {
    box.innerHTML = `<div style="margin:auto">${empty('note', 'Select a note', 'Choose a note from the list or create a new one.', '<button class="btn primary sm" data-nn>New note</button>')}</div>`;
    box.querySelector('[data-nn]').onclick = newNote;
    return;
  }
  const preview = ui('notePreview', false);
  const folders = [...new Set([...S.settings.noteFolders, n.folder].filter(Boolean))];
  const bls = findBacklinks(n.title, n.id);
  const outLinks = extractWikiLinks(n.body);
  box.innerHTML = `<div class="n-ed-h"><button class="btn ghost sm" data-back aria-label="Back to notes list">${ic('left')} Back</button>
    <div class="md-tools" ${preview ? 'hidden' : ''}>${[['bold', '**', '**'], ['italic', '*', '*'], ['heading', '## ', ''], ['list', '- ', ''], ['checklist', '- [ ] ', ''], ['code', '`', '`']].map(([i, a, b]) => `<button class="btn ghost icon sm" data-md="${esc(a)}|${esc(b)}" title="${i}" aria-label="${i}">${ic(i)}</button>`).join('')}</div>
    <span class="spacer"></span><span class="faint" style="font-size:12px" id="n-saved">Saved</span>
    <div class="tabs"><button class="${!preview ? 'on' : ''}" data-pv="0">Write</button><button class="${preview ? 'on' : ''}" data-pv="1">${ic('eye')} Preview</button></div>
    <button class="btn ghost icon sm" data-pin aria-label="${n.pinned ? 'Unpin' : 'Pin'}" title="${n.pinned ? 'Unpin' : 'Pin'}" style="color:${n.pinned ? 'var(--accent)' : ''}">${ic('pin')}</button>
    <button class="btn ghost icon sm danger" data-ndel aria-label="Delete note">${ic('trash')}</button></div>
    <input class="n-title" id="n-title" placeholder="Untitled" value="${esc(n.title)}">
    <div class="n-meta"><select class="input sm" id="n-folder"><option value="">No folder</option>${folders.map(f => `<option value="${esc(f)}" ${n.folder === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select><div class="row nowrap" style="gap:6px;flex:1 1 160px;min-width:0">${ic('tag')}<input class="input sm" id="n-tags" placeholder="Tags, comma separated" value="${esc((n.tags || []).join(', '))}"></div></div>
    ${preview ? `<div class="md">${md(n.body) || '<p class="muted">Nothing to preview yet.</p>'}</div>` : `<textarea class="n-body" id="n-body" placeholder="Start writing… Type [[ to link notes, goals, or tasks">${esc(n.body)}</textarea>`}
    <div class="row" id="n-outlinks" style="gap:6px;padding:8px 18px;border-top:1px solid var(--border)" ${!preview && outLinks.length ? '' : 'hidden'}>${outLinks.length ? `<span class="muted" style="font-size:12px">Links:</span>${outLinks.map(t => `<button type="button" class="wiki-link" data-wiki="${esc(t)}">[[${esc(t)}]]</button>`).join('')}` : ''}</div>
    ${bls.length ? `<div class="backlinks-box"><div class="bl-h"><span>Linked references (${bls.length})</span></div><div class="bl-list">${bls.map(r => `<button type="button" class="bl-item" data-bl-kind="${esc(r.kind)}" data-bl-id="${esc(r.id)}">${ic(r.icon)}<span class="ellipsis">${esc(r.title)}</span><span class="muted">${esc(r.sub)}</span></button>`).join('')}</div></div>` : ''}`;

  const st = $('#n-saved');
  let deleted = false;
  const persist = debounce(async () => {
    if (deleted || !box.isConnected || !byId('notes', n.id)) return;
    n.title = $('#n-title').value;
    if ($('#n-body')) n.body = $('#n-body').value;
    n.folder = $('#n-folder').value;
    n.tags = $('#n-tags').value.split(',').map(s => s.trim()).filter(Boolean);
    await save('notes', n, { silent: true });
    if (st.isConnected) st.textContent = 'Saved';
    drawNoteList();
  }, 400);

  const dirty = () => {
    st.textContent = 'Saving…';
    const ol = $('#n-outlinks', box);
    if (ol && $('#n-body')) {
      const ls = extractWikiLinks($('#n-body').value);
      ol.hidden = !ls.length;
      ol.innerHTML = ls.length ? `<span class="muted" style="font-size:12px">Links:</span>${ls.map(t => `<button type="button" class="wiki-link" data-wiki="${esc(t)}">[[${esc(t)}]]</button>`).join('')}` : '';
      wireWikiLinks(ol);
    }
    persist();
  };
  ['n-title', 'n-body', 'n-tags'].forEach(id => { const x = $('#' + id); if (x) x.oninput = dirty; });
  $('#n-folder').onchange = dirty;
  box.querySelectorAll('[data-pv]').forEach(b => b.onclick = async () => {
    persist.cancel();
    n.title = $('#n-title').value;
    if ($('#n-body')) n.body = $('#n-body').value;
    await save('notes', n, { silent: true });
    setUI('notePreview', b.dataset.pv === '1');
    drawEditor(n);
    drawNoteList();
  });
  box.querySelector('[data-pin]').onclick = async () => { persist.cancel(); n.pinned = !n.pinned; await save('notes', n); };
  box.querySelector('[data-ndel]').onclick = () => confirmDelete('note', async () => {
    deleted = true;
    persist.cancel();
    setUI('noteSel', '');
    await removeItem('notes', n.id);
  });
  const back = box.querySelector('[data-back]');
  if (back) back.onclick = () => { persist.cancel(); setUI('noteSel', ''); setUI('notePreview', false); refresh(); };
  wireWikiLinks(box);
  box.querySelectorAll('[data-bl-kind]').forEach(b => b.onclick = () => {
    const { blKind: k, blId: id } = b.dataset;
    if (k === 'note') { setUI('noteSel', id); setUI('notePreview', false); refresh(); }
    else if (k === 'journal') { setUI('jDate', id); setUI('jMonth', D.ym(id)); go('journal'); }
    else if (k === 'task') openTask(byId('tasks', id));
    else if (k === 'goal') goalDetail(byId('goals', id));
  });
  if ($('#n-body')) attachWikiAutocomplete($('#n-body'), { excludeNoteId: n.id, onInsert: dirty });
  box.querySelectorAll('[data-md]').forEach(b => b.onclick = () => {
    const ta = $('#n-body');
    const [a, z] = b.dataset.md.split('|');
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    if (!z) { const ls = v.lastIndexOf('\n', s - 1) + 1; ta.value = v.slice(0, ls) + a + v.slice(ls); ta.selectionStart = ta.selectionEnd = e + a.length; }
    else { ta.value = v.slice(0, s) + a + (v.slice(s, e) || 'text') + z + v.slice(e); ta.selectionStart = s + a.length; ta.selectionEnd = s + a.length + (e - s || 4); }
    ta.focus();
    dirty();
  });
}

VIEWS.notes = {
  title: 'Notes',
  icon: 'note',
  render(el) {
    const folder = ui('noteFolder', 'all');
    const notes = S.data.notes;
    const folders = [...new Set([...S.settings.noteFolders, ...notes.map(n => n.folder).filter(Boolean)])];
    const sel = byId('notes', ui('noteSel', '')) || null;
    el.innerHTML = `<div class="page-head"><div><h2>Notes</h2><p>${notes.length} note${notes.length !== 1 ? 's' : ''} · Markdown supported</p></div><span class="spacer"></span><button class="btn primary" data-newnote>${ic('plus')} New note</button></div>
      <div class="notes ${sel ? 'editing' : ''}">
        <div class="n-folders">
          ${[['all', 'note', 'All notes', notes.length], ['pinned', 'pin', 'Pinned', notes.filter(n => n.pinned).length]].map(([k, i, l, c]) => `<button class="f ${folder === k ? 'on' : ''}" data-folder="${k}">${ic(i)}${l}<span class="num">${c}</span></button>`).join('')}
          <div class="nav-sec" style="padding-left:9px">Folders</div>
          ${folders.map(f => `<button class="f ${folder === f ? 'on' : ''}" data-folder="${esc(f)}">${ic('folder')}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f)}</span><span class="num">${notes.filter(n => n.folder === f).length}</span></button>`).join('')}
          ${notes.some(n => !n.folder) ? `<button class="f ${folder === '__none' ? 'on' : ''}" data-folder="__none">${ic('file')}Unfiled<span class="num">${notes.filter(n => !n.folder).length}</span></button>` : ''}
          <button class="btn ghost sm" data-newfolder style="justify-content:flex-start;margin-top:6px">${ic('plus')} New folder</button>
        </div>
        <div class="n-list"><div class="n-list-h"><div class="search-inp" style="max-width:none">${ic('search')}<input class="input sm" id="n-q" placeholder="Search notes…" value="${esc(ui('noteQ', ''))}"></div><select class="input sm only-mobile" id="n-fsel" style="width:auto;max-width:40%"><option value="all">All</option><option value="pinned" ${folder === 'pinned' ? 'selected' : ''}>Pinned</option>${folders.map(f => `<option value="${esc(f)}" ${folder === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}${notes.some(n => !n.folder) ? `<option value="__none" ${folder === '__none' ? 'selected' : ''}>Unfiled</option>` : ''}</select><button class="btn ghost icon sm only-mobile" data-newfolder aria-label="New folder" title="New folder">${ic('folder')}</button></div><div class="n-items" id="n-items"></div></div>
        <div class="n-editor" id="n-editor"></div>
      </div>`;
    el.querySelector('[data-newnote]').onclick = newNote;
    el.querySelectorAll('[data-folder]').forEach(b => b.onclick = () => { setUI('noteFolder', b.dataset.folder); refresh(); });
    const fs = $('#n-fsel', el);
    fs.onchange = () => { setUI('noteFolder', fs.value); refresh(); };
    el.querySelectorAll('[data-newfolder]').forEach(b => b.onclick = () => formModal({
      title: 'New folder',
      fields: [{ name: 'name', label: 'Folder name', required: true, validate: v => S.settings.noteFolders.includes(v) ? 'A folder with that name exists.' : '' }],
      submitText: 'Create',
      onSubmit: async v => { S.settings.noteFolders.push(v.name); await saveSettings(); setUI('noteFolder', v.name); refresh(); },
    }));
    $('#n-q', el).oninput = debounce(e => { setUI('noteQ', e.target.value); drawNoteList(); }, 120);
    drawNoteList();
    drawEditor(sel);
  },
};
