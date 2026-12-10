/* Free-Only, Privacy-First AI Adapter ("Ask my OS" & Thinking Tutor).
   Supports only: Rule-Based (none), On-Device Browser AI, Local Ollama Server,
   or user-supplied keys for Free Tiers (Google Gemini Developer API, Groq, OpenRouter :free).
   Never stores keys in synced settings/IDB/backups; never includes Vault, App Lock, Sync config, or secrets in prompts. */
import { S, DEFAULT_SETTINGS } from '../state.js';
import { lsGet, lsSet } from '../core/utils.js';
import { computeOSFacts, answerRuleBased, redactSecrets } from './insights.js';

const KEYS_LS = 'ai:keys';

export const PRIVACY_TIERS = {
  strict: {
    id: 'strict',
    label: 'Strict (Numbers & Counts Only)',
    short: 'Strict',
    desc: 'Shares only deterministic aggregates, percentages, counts, and subject/category labels. Zero personal note text, journal entries, descriptions, or names leave the device.',
  },
  redacted: {
    id: 'redacted',
    label: 'Redacted (Scoped + PII Scrubbed)',
    short: 'Redacted',
    desc: 'Includes relevant task/topic/note titles and short study snippets with emails, keys, URLs, numbers (6+ digits), and person names automatically scrubbed. Excludes Journal prose.',
  },
  full_local: {
    id: 'full_local',
    label: 'Full Workspace (Local Only Default)',
    short: 'Full (Local)',
    desc: 'Includes full unredacted text across modules (except Vault, App Lock, Sync config, and API keys which NEVER enter any prompt). Restricted to On-Device/Ollama unless explicitly overridden.',
  },
};

export const AI_PROVIDERS = {
  none: {
    id: 'none',
    label: 'No AI (Rule-Based OS Insights)',
    kind: 'local',
    needsKey: false,
    limits: 'Deterministic local analytics only; zero generative rephrasing. Works 100% offline with zero external requests.',
    privacyNote: 'Nothing leaves your browser.',
  },
  ondevice: {
    id: 'ondevice',
    label: 'Browser On-Device AI (Chrome Prompt API)',
    kind: 'local',
    needsKey: false,
    limits: 'Requires a browser exposing LanguageModel / ai.languageModel (e.g. Chrome desktop with built-in Gemini Nano enabled). Context window is smaller than cloud models.',
    privacyNote: 'Runs locally on your hardware. Zero cloud traffic.',
  },
  ollama: {
    id: 'ollama',
    label: 'Local Ollama Server (localhost)',
    kind: 'local',
    needsKey: false,
    limits: 'Requires Ollama running locally on your machine with CORS allowed for this origin (e.g. OLLAMA_ORIGINS=*). Speed depends on your CPU/GPU.',
    privacyNote: 'Stays on localhost (127.0.0.1 / localhost). Zero cloud upload.',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini API (Free Tier Key)',
    kind: 'cloud',
    needsKey: true,
    keyPlaceholder: 'AIza… or AQ.… (AI Studio / Vertex Express free key)',
    limits: 'Supports both AIza… (Google AI Studio) and AQ.… (Vertex AI Express Mode) keys. Free-tier rate limits and model availability may change without notice. Model does not perform arithmetic; numbers come from OS code.',
    privacyNote: 'Cloud tier: unpaid Google AI Studio tier prompts may be logged or reviewed to improve Google products under their free-tier terms. Keep Privacy Tier on Strict or Redacted.',
  },
  groq: {
    id: 'groq',
    label: 'GroqCloud (Free Tier Key)',
    kind: 'cloud',
    needsKey: true,
    keyPlaceholder: 'gsk_… (from console.groq.com — no card required)',
    limits: 'Free-tier requests-per-minute / token-per-day limits may change at any time per Groq terms. Needs internet access.',
    privacyNote: 'Cloud tier: untrusted third-party API. Never send unredacted secrets or private notes on free cloud tiers.',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (:free Models Only)',
    kind: 'cloud',
    needsKey: true,
    keyPlaceholder: 'sk-or-… (openrouter.ai — free models, no card needed)',
    limits: 'Only ":free" models require zero balance/billing. Upstream model availability and rate caps vary dynamically.',
    privacyNote: 'Cloud free endpoints may log prompts and allow human review by model hosts. Use Strict/Redacted privacy tier.',
  },
};

export function aiCfg() {
  const cfg = Object.assign({}, DEFAULT_SETTINGS.ai, S.settings.ai || {});
  if (cfg.groqModel === 'llama-3.3-70b-versatile') cfg.groqModel = DEFAULT_SETTINGS.ai.groqModel;
  return cfg;
}

export function getAIKeys() {
  return Object.assign({ gemini: '', groq: '', openrouter: '' }, lsGet(KEYS_LS, {}));
}

export function setAIKey(provider, key) {
  const cur = getAIKeys();
  cur[provider] = String(key || '').trim();
  lsSet(KEYS_LS, cur);
}

export function clearAllAIKeys() {
  lsSet(KEYS_LS, { gemini: '', groq: '', openrouter: '' });
}

export function effectivePrivacyTier(cfg = aiCfg()) {
  const p = AI_PROVIDERS[cfg.provider] || AI_PROVIDERS.none;
  if (p.kind === 'cloud' && cfg.privacyTier === 'full_local' && !cfg.cloudFullConsent) {
    return 'redacted';
  }
  return PRIVACY_TIERS[cfg.privacyTier] ? cfg.privacyTier : 'strict';
}

function buildSystemPrompt(tier) {
  return [
    'You are "Ask my OS", the personal analytical assistant inside My Life OS.',
    'STRICT ACCURACY RULE: Every numeric figure, score, percentage, balance, date, or count MUST come verbatim from VERIFIED_OS_FACTS below. NEVER invent numbers or do mental arithmetic.',
    'If a figure or detail is not present in VERIFIED_OS_FACTS (for example due to Privacy Tier filtering), explicitly state that it is not available under the current privacy settings.',
    'Do not output HTML tags; respond in clean concise Markdown bullets connecting insights across modules (Finance, Study, Tasks, Habits, Goals, Journal, Calendar, Projects).',
    `Active Privacy Tier: ${tier}.`,
  ].join(' ');
}

function assertSafeLocalhostUrl(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || 'http://127.0.0.1:11434').trim()); }
  catch { throw new Error('Invalid Ollama server URL.'); }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) {
    throw new Error('Local Ollama URL must point to localhost or 127.0.0.1.');
  }
  return u.origin;
}

async function readProviderError(res, label, secretKey = '') {
  let detail = '';
  try {
    const raw = await res.text();
    try {
      const j = JSON.parse(raw);
      detail = (j && j.error && (j.error.message || j.error.status)) || j.message || raw;
    } catch {
      detail = raw;
    }
  } catch { }
  let clean = redactSecrets(String(detail || '').replace(/\s+/g, ' ').trim()).slice(0, 180);
  if (secretKey && clean.includes(secretKey)) clean = clean.split(secretKey).join('[redacted-key]');
  return new Error(clean ? `${label} HTTP ${res.status}: ${clean}` : `${label} HTTP ${res.status}`);
}

function extractGeminiText(data) {
  const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
  if (!Array.isArray(parts)) return '';
  const nonThought = parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('\n').trim();
  if (nonThought) return nonThought;
  return parts.map(p => p.text || '').join('\n').trim();
}

async function callProvider(provider, systemText, userText) {
  const cfg = aiCfg();
  const keys = getAIKeys();
  const cleanSys = redactSecrets(systemText);
  const cleanUser = redactSecrets(userText);

  if (provider === 'ondevice') {
    const lm = window.LanguageModel || (window.ai && window.ai.languageModel);
    if (!lm || typeof lm.create !== 'function') {
      throw new Error('On-device browser AI (Prompt API) is not available in this browser.');
    }
    const sess = await lm.create({ systemPrompt: cleanSys });
    try {
      return await sess.prompt(cleanUser);
    } finally {
      sess.destroy && sess.destroy();
    }
  }

  if (provider === 'ollama') {
    const base = assertSafeLocalhostUrl(cfg.ollamaUrl);
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cfg.ollamaModel || 'llama3.2',
        stream: false,
        messages: [
          { role: 'system', content: cleanSys },
          { role: 'user', content: cleanUser },
        ],
      }),
    });
    if (!res.ok) throw await readProviderError(res, 'Ollama');
    const data = await res.json();
    return data && data.message && data.message.content ? data.message.content : '';
  }

  if (provider === 'gemini') {
    const key = String(keys.gemini || '').trim();
    if (!key) throw new Error('No Google Gemini free-tier API key configured on this device.');
    const modelName = String(cfg.geminiModel || 'gemini-2.5-flash').trim().replace(/^models\//i, '');
    const model = encodeURIComponent(modelName);
    const payload = JSON.stringify({
      system_instruction: { parts: [{ text: cleanSys }] },
      contents: [{ role: 'user', parts: [{ text: cleanUser }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
    });
    const vertexUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`;
    const studioUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const endpoints = key.startsWith('AQ.') ? [vertexUrl, studioUrl] : [studioUrl, vertexUrl];

    let lastErr = null;
    for (let i = 0; i < endpoints.length; i++) {
      const res = await fetch(endpoints[i], {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': key,
        },
        body: payload,
      });
      if (res.ok) {
        const data = await res.json();
        const text = extractGeminiText(data);
        if (!text) throw new Error('Gemini returned an empty response.');
        return text;
      }
      lastErr = await readProviderError(res, endpoints[i] === vertexUrl ? 'Gemini (Vertex Express)' : 'Gemini API', key);
      if (i === 0 && [400, 401, 403, 404].includes(res.status)) continue;
      throw lastErr;
    }
    throw lastErr || new Error('Gemini request failed.');
  }

  if (provider === 'groq' || provider === 'openrouter') {
    const key = String(keys[provider] || '').trim();
    if (!key) throw new Error(`No ${AI_PROVIDERS[provider].label} API key configured on this device.`);
    const endpoint = provider === 'groq'
      ? 'https://api.groq.com/openai/v1/chat/completions'
      : 'https://openrouter.ai/api/v1/chat/completions';
    let model = provider === 'groq'
      ? String(cfg.groqModel || 'openai/gpt-oss-120b').trim()
      : String(cfg.openrouterModel || 'meta-llama/llama-3.3-70b-instruct:free').trim();
    if (provider === 'openrouter' && !/:free$/i.test(model)) {
      throw new Error('Only free OpenRouter models ending in ":free" are permitted.');
    }
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    };
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 1024,
        messages: [
          { role: 'system', content: cleanSys },
          { role: 'user', content: cleanUser },
        ],
      }),
    });
    if (!res.ok) throw await readProviderError(res, AI_PROVIDERS[provider].label, key);
    const data = await res.json();
    const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!text) throw new Error('Provider returned an empty response.');
    return text;
  }

  throw new Error('No AI provider selected.');
}

export async function testAIConnection() {
  const cfg = aiCfg();
  if (cfg.provider === 'none') return { ok: true, msg: 'Rule-based offline engine is always ready.' };
  const reply = await callProvider(cfg.provider, 'Respond with exactly OK.', 'Ping');
  return { ok: true, msg: `Connected to ${AI_PROVIDERS[cfg.provider].label}: ${String(reply).slice(0, 40)}` };
}

export function previewAskPayload(query, scope = 'all') {
  const cfg = aiCfg();
  const tier = effectivePrivacyTier(cfg);
  const facts = computeOSFacts({ query, scope, privacyTier: tier });
  const sys = buildSystemPrompt(tier);
  const usr = `Question: ${redactSecrets(query || 'Give me an OS briefing')}\n\nVERIFIED_OS_FACTS:\n${JSON.stringify(facts, null, 2)}`;
  return { provider: cfg.provider, tier, system: redactSecrets(sys), user: redactSecrets(usr), facts };
}

export async function askMyOS(query, { scope = 'all' } = {}) {
  const cfg = aiCfg();
  const tier = effectivePrivacyTier(cfg);
  const ruleRes = answerRuleBased(query, scope);

  if (cfg.provider === 'none') {
    return { ...ruleRes, privacyTier: tier, payloadPreview: null };
  }

  const facts = computeOSFacts({ query, scope, privacyTier: tier });
  const sys = buildSystemPrompt(tier);
  const usr = `User question: ${query || 'Summarize my OS state and key connections.'}\n\nVERIFIED_OS_FACTS (all calculations done by code — never alter or invent numbers):\n${JSON.stringify(facts, null, 2)}`;

  try {
    const aiText = await callProvider(cfg.provider, sys, usr);
    return {
      mode: 'ai',
      provider: cfg.provider,
      providerLabel: AI_PROVIDERS[cfg.provider].label,
      privacyTier: tier,
      text: aiText,
      deterministicSummary: ruleRes.text,
      badges: ruleRes.badges,
      routes: ruleRes.routes,
      facts,
      payloadPreview: usr,
    };
  } catch (err) {
    return {
      ...ruleRes,
      privacyTier: tier,
      fallbackReason: `${AI_PROVIDERS[cfg.provider]?.label || cfg.provider} unavailable (${err.message}). Showing deterministic Rule-Based OS Insights.`,
      payloadPreview: usr,
    };
  }
}

export async function askStudyTutor(mode, { subjectName = '', topicName = '', contextText = '', userInput = '' } = {}) {
  const cfg = aiCfg();
  const tier = effectivePrivacyTier(cfg);
  if (cfg.provider === 'none') return null;

  const cleanCtx = tier === 'strict' ? '' : redactSecrets(String(contextText || '').slice(0, tier === 'redacted' ? 500 : 1400));
  const cleanUser = redactSecrets(String(userInput || '').slice(0, 800));
  const sys = `You are a Socratic Study Tutor in My Life OS. Never do arithmetic or invent personal metrics. Respond cleanly in plain Markdown without HTML. Privacy tier: ${tier}.`;
  let usr = '';
  if (mode === 'hint') {
    usr = `Give 4 progressive hints (Level 1 gentle nudge -> Level 4 worked approach without skipping thinking steps) for Subject "${subjectName}", Topic "${topicName}". Prompt: ${cleanUser}${cleanCtx ? `\nContext:\n${cleanCtx}` : ''}`;
  } else if (mode === 'teachback') {
    usr = `Critique this student teach-back explanation for "${topicName || subjectName}". Point out 1 strength, any missing conceptual link, and ask 1 probing follow-up question.\nStudent explanation: ${cleanUser}${cleanCtx ? `\nReference summary:\n${cleanCtx}` : ''}`;
  } else if (mode === 'quiz') {
    usr = `Generate 3 concise conceptual recall questions (Q & Answer format: "Q: ... | A: ...") for "${topicName || subjectName}".${cleanCtx ? `\nSource notes:\n${cleanCtx}` : ''}`;
  }
  try {
    return await callProvider(cfg.provider, sys, usr);
  } catch {
    return null;
  }
}
