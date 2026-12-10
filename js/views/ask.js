/* Ask my OS View: Cross-module OS assistant (Rule-Based fallback + Free-Only AI with Privacy Tiers). */
import { S } from '../state.js';
import { $, esc } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { md, ui, setUI } from '../core/ui.js';
import { AI_PROVIDERS, PRIVACY_TIERS, aiCfg, effectivePrivacyTier, askMyOS, previewAskPayload } from '../domain/ai.js';
import { VIEWS, go, refresh } from './registry.js';

const STARTER_PROMPTS = [
  'Give me a full cross-OS briefing connecting money, habits, tasks, and study',
  'Which study subjects need revision urgently and why?',
  'Connect my mood, habit consistency, and focus mistakes',
  'Where is my money going vs monthly budgets and subscriptions?',
  'Summarize my open projects, build logs, and overdue tasks',
];

let _history = [];
let _busy = false;

VIEWS.ask = {
  title: 'Ask my OS',
  icon: 'bot',
  render(el) {
    const cfg = aiCfg();
    const prov = AI_PROVIDERS[cfg.provider] || AI_PROVIDERS.none;
    const effTier = effectivePrivacyTier(cfg);
    const tierInfo = PRIVACY_TIERS[effTier];
    const scope = ui('askScope', 'all');

    el.innerHTML = `<div class="page-head">
        <div><h2>Ask my OS</h2><p>Cross-module answers grounded in exact OS numbers — Finance, Tasks, Habits, Goals, Notes, Journal, Calendar, Lists, Projects &amp; Study.</p></div>
        <span class="spacer"></span>
        <button type="button" class="btn sm" id="ask-cfg">${ic('sliders')} AI &amp; Privacy</button>
      </div>

      <div class="banner" style="margin:0 0 14px">
        ${ic('shield')}
        <div style="flex:1;min-width:0">
          <div><b>Provider:</b> ${esc(prov.label)} · <b>Privacy Tier:</b> ${esc(tierInfo.short)}</div>
          <div class="muted" style="font-size:12px;margin-top:2px">${esc(prov.limits)} Vault items, App Lock hashes, Sync keys, and API keys are strictly excluded from every prompt.</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px">
        <div class="card-b stack" style="gap:12px">
          <div class="row ask-head-row" style="justify-content:space-between;gap:8px">
            <div class="tabs ask-tabs" role="group" aria-label="Query scope">${[
              ['all', 'All OS'], ['study', 'Study'], ['finance', 'Finance'], ['productivity', 'Tasks & Habits'],
            ].map(([k, l]) => `<button type="button" class="${scope === k ? 'on' : ''}" data-asc="${k}">${l}</button>`).join('')}</div>
            <button type="button" class="btn sm ghost" id="ask-inspect">${ic('eye')} Preview scrubbed prompt</button>
          </div>

          <form id="ask-form" class="row nowrap" style="gap:8px">
            <label for="ask-q" class="sr-only">Ask your OS a question</label>
            <input class="input" id="ask-q" placeholder="Ask anything across Finance, Study, Habits, Projects, Calendar…" autocomplete="off" style="flex:1;min-width:0">
            <button type="submit" class="btn primary" id="ask-go" ${_busy ? 'disabled' : ''}>${ic('send')} ${_busy ? 'Thinking…' : 'Ask'}</button>
          </form>

          <div class="ask-chips">
            ${STARTER_PROMPTS.map(p => `<button type="button" class="btn sm ghost ask-chip" data-aq="${esc(p)}">${esc(p)}</button>`).join('')}
          </div>
          <div id="ask-preview" hidden></div>
        </div>
      </div>

      <div id="ask-feed" class="stack" style="gap:14px">
        ${_history.length ? _history.slice().reverse().map((item, i) => `<div class="card">
          <div class="card-h" style="flex-wrap:wrap;gap:8px">
            ${ic('bot')}
            <h3 style="font-size:14.5px;flex:1;min-width:180px">${esc(item.question)}</h3>
            <span class="pill accent">${esc(item.providerLabel)}</span>
            <span class="pill">${esc(PRIVACY_TIERS[item.privacyTier]?.short || item.privacyTier)}</span>
          </div>
          <div class="card-b stack" style="gap:10px">
            ${item.fallbackReason ? `<div class="banner warn" style="margin:0">${ic('info')}<span>${esc(item.fallbackReason)}</span></div>` : ''}
            ${item.badges && item.badges.length ? `<div class="row" style="gap:6px">${item.badges.map(b => `<span class="pill good num">${esc(b)}</span>`).join('')}</div>` : ''}
            <div class="md" style="padding:0">${md(item.text)}</div>
            ${item.deterministicSummary ? `<details><summary class="muted" style="font-size:12px;cursor:pointer">Show deterministic OS breakdown</summary><div class="md" style="padding:8px 0 0">${md(item.deterministicSummary)}</div></details>` : ''}
            ${item.routes && item.routes.length ? `<div class="row" style="gap:6px;padding-top:6px;border-top:1px solid var(--border)"><span class="muted" style="font-size:12px">Open:</span>${item.routes.map(r => `<button type="button" class="btn sm ghost" data-ago="${esc(r)}">${esc(r[0].toUpperCase() + r.slice(1))}</button>`).join('')}</div>` : ''}
          </div>
        </div>`).join('') : `<div class="card"><div class="card-b"><p class="muted" style="font-size:13.5px">Click a starter prompt or type a question above. All figures are computed deterministically by code, and free local/cloud AI models can explain connections within your chosen Privacy Tier.</p></div></div>`}
      </div>`;

    $('#ask-cfg', el).onclick = () => go('prefs');
    el.querySelectorAll('[data-asc]').forEach(b => b.onclick = () => { setUI('askScope', b.dataset.asc); refresh(); });
    el.querySelectorAll('[data-ago]').forEach(b => b.onclick = () => go(b.dataset.ago));

    const runQuestion = async (text) => {
      const q = String(text || '').trim();
      if (!q || _busy) return;
      _busy = true;
      refresh();
      try {
        const res = await askMyOS(q, { scope });
        _history.push({ question: q, ...res });
        _history = _history.slice(-15);
      } finally {
        _busy = false;
        refresh();
      }
    };

    $('#ask-form', el).onsubmit = e => {
      e.preventDefault();
      runQuestion($('#ask-q', el).value);
    };
    el.querySelectorAll('[data-aq]').forEach(b => b.onclick = () => runQuestion(b.dataset.aq));

    $('#ask-inspect', el).onclick = () => {
      const box = $('#ask-preview', el);
      box.hidden = !box.hidden;
      if (!box.hidden) {
        const prev = previewAskPayload($('#ask-q', el).value || STARTER_PROMPTS[0], scope);
        box.innerHTML = `<div class="hint-step"><div class="eyebrow" style="margin-bottom:4px">Scrubbed Payload Preview (${esc(prev.tier)})</div><pre style="font-size:11.5px;max-height:200px;overflow:auto;margin:0">${esc(prev.user)}</pre></div>`;
      }
    };
  },
};
