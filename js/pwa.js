/* PWA: service worker registration, install prompt, update notice, theme-color sync. */
import { $ } from './core/utils.js';
import { ic } from './core/icons.js';
import { toast } from './core/ui.js';

export const PWA = {
  deferred: null,
  reg: null,
  reloading: false,
  wired: false,
  isStandalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; },
  isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); },
  supported() { return 'serviceWorker' in navigator && window.isSecureContext && /^https?:$/.test(location.protocol); },
  init() {
    if (PWA.wired) return;
    PWA.wired = true;
    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); PWA.deferred = e; PWA.paint(); });
    window.addEventListener('appinstalled', () => { PWA.deferred = null; PWA.paint(); toast('My Life OS is installed'); });
    matchMedia('(display-mode: standalone)').addEventListener?.('change', () => PWA.paint());
    PWA.themeColor();
    if (!PWA.supported()) return;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !PWA.reloading) {
        toast('A new version of My Life OS is ready.', 'info', { label: 'Reload', fn: () => { PWA.reloading = true; location.reload(); } });
      }
      PWA.paint();
    });
    const register = () => navigator.serviceWorker.register('sw.js').then(r => {
      PWA.reg = r;
      PWA.paint();
      setInterval(() => r.update().catch(() => { }), 60 * 60 * 1000);
    }).catch(e => console.warn('[pwa] service worker not registered:', e && e.message));
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register);
  },
  async install() {
    if (!PWA.deferred) return;
    PWA.deferred.prompt();
    try { await PWA.deferred.userChoice; } catch { }
    PWA.deferred = null;
    PWA.paint();
  },
  themeColor() {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (bg) document.querySelectorAll('meta[name="theme-color"]').forEach(m => m.setAttribute('content', bg));
  },
  paint() { const b = $('#pwa-body'); if (b) PWA.renderSettings(b); },
  renderSettings(box) {
    if (!box) return;
    const offline = PWA.supported() && !!navigator.serviceWorker.controller;
    let html;
    if (PWA.isStandalone()) html = `<div class="row"><span class="pill good"><span class="dot"></span>Installed</span><span class="muted" style="font-size:12.5px">You're using the installed app.</span></div>`;
    else if (PWA.deferred) html = `<div class="row"><button class="btn primary sm" data-pwa-install>${ic('download')} Install My Life OS</button></div>`;
    else if (PWA.isIOS()) html = `<p class="muted" style="font-size:13px">On iPhone or iPad: open this page in <b>Safari</b>, tap <b>Share</b>, then <b>Add to Home Screen</b>.</p>`;
    else if (!PWA.supported()) html = `<p class="muted" style="font-size:13px">Installing needs the app to be hosted on <b>https</b> with its <code>sw.js</code>, <code>manifest.webmanifest</code> and <code>icons</code> files (see SETUP.md).</p>`;
    else html = `<p class="muted" style="font-size:13px">Use your browser's menu: <b>Install app</b> or <b>Add to Home screen</b> (Chrome, Edge, Samsung Internet). If you've already installed it, open it from your apps.</p>`;
    html += `<div class="row" style="font-size:12.5px"><span class="pill ${offline ? 'good' : ''}"><span class="dot"></span>${offline ? 'Ready to work offline' : 'Offline mode not active yet'}</span></div>`;
    box.innerHTML = html;
    const b = box.querySelector('[data-pwa-install]');
    if (b) b.onclick = () => PWA.install();
  },
};
