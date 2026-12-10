/* ============================================================
   My Life OS — service worker
   ------------------------------------------------------------
   • App shell (index.html): network-first, so a new deploy shows up on
     the next open; falls back to the cached copy when offline.
   • Static assets (CSS, JS modules, self-hosted vendor libs, icons, manifest):
     precached at install and served stale-while-revalidate.
   • CDN libraries (supabase-js, Google Fonts): cache-first.
   • Supabase API calls are never cached: they go straight to the network.
   Your data lives in IndexedDB, not here: clearing this cache never
   deletes records.
   Bump VERSION after changing app files, icons, or the manifest.
   ============================================================ */
const VERSION = 'v5';
const SHELL = `lifeos-shell-${VERSION}`;
const LIBS = 'lifeos-libs-v1';
const SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './vendor/chart.umd.js',
  './vendor/xlsx.full.min.js',
  './js/theme-boot.js',
  './js/state.js',
  './js/db.js',
  './js/backup.js',
  './js/vault.js',
  './js/applock.js',
  './js/zk.js',
  './js/sync.js',
  './js/modals.js',
  './js/quick.js',
  './js/demo.js',
  './js/pwa.js',
  './js/app.js',
  './js/core/utils.js',
  './js/core/icons.js',
  './js/core/ui.js',
  './js/domain/finance.js',
  './js/domain/tasks.js',
  './js/domain/habits.js',
  './js/domain/goals.js',
  './js/domain/calendar.js',
  './js/domain/reminders.js',
  './js/domain/focus.js',
  './js/domain/study.js',
  './js/domain/insights.js',
  './js/domain/ai.js',
  './js/domain/nlp.js',
  './js/domain/csv-import.js',
  './js/domain/ics.js',
  './js/domain/backlinks.js',
  './js/views/registry.js',
  './js/views/dashboard.js',
  './js/views/finance.js',
  './js/views/tasks.js',
  './js/views/focus.js',
  './js/views/study.js',
  './js/views/ask.js',
  './js/views/habits.js',
  './js/views/goals.js',
  './js/views/notes.js',
  './js/views/journal.js',
  './js/views/calendar.js',
  './js/views/records.js',
  './js/views/analytics.js',
  './js/views/review.js',
  './js/views/settings.js',
  './icons/icon.svg',
  './icons/favicon.svg',
  './icons/monochrome-512.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

const LIB_URLS = [
  ['https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap', 'no-cors'],
];
const LIB_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const ROOT = new URL('./', self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(SHELL_FILES.map(u => cache.add(new Request(u, { cache: 'reload' })).catch(() => { })));
    const libs = await caches.open(LIBS);
    await Promise.all(LIB_URLS.map(async ([u, mode]) => {
      if (await libs.match(u)) return;
      try {
        const res = await fetch(new Request(u, { mode, credentials: 'omit' }));
        if (res.ok || res.type === 'opaque') await libs.put(u, res);
      } catch { }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cleanup = async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter(k => k.startsWith('lifeos-shell-') && k !== SHELL).map(k => caches.delete(k)));
    };
    await cleanup();
    await self.clients.claim();
    await new Promise(r => setTimeout(r, 1500));
    await cleanup();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(networkFirstPage(req));
    return;
  }
  if (url.origin === self.location.origin) {
    if (/\/(rest|auth|storage|realtime)\/v1\//.test(url.pathname)) return;
    event.respondWith(staleWhileRevalidate(req));
    return;
  }
  if (LIB_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(req));
    return;
  }
});

async function networkFirstPage(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await withTimeout(fetch(req), 4000);
    if (res && res.ok && res.type === 'basic') cache.put(ROOT, res.clone());
    return res;
  } catch {
    return (await cache.match(ROOT)) || (await cache.match('./index.html')) || (await cache.match(req, { ignoreSearch: true })) ||
      new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Offline · My Life OS</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0e1c;color:#e9ebf5;font-family:system-ui,sans-serif;text-align:center;padding:24px"><div><img src="icons/icon-192.png" width="96" height="96" alt="My Life OS" style="border-radius:22px"><h1 style="font-size:22px;margin:18px 0 6px">You\'re offline</h1><p style="color:#8b92ae;max-width:320px;margin:0 auto">Open My Life OS once while online so it can work offline.</p></div></body>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(req, { ignoreSearch: true });
  const fresh = fetch(req).then(res => { if (res && res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
  return cached || (await fresh) || new Response('', { status: 504 });
}

async function cacheFirst(req) {
  const cache = await caches.open(LIBS);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
  return res;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}
