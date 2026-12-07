// Shared test environment helper: locates playwright/playwright-core, Chrome, temp dir, and local node_modules.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRATCH_NM = path.resolve(
  'C:/Users/sagar/.gemini/antigravity/brain/79ae89f9-d5dc-4f3c-a5be-a1258ed0532f/scratch/test-deps/node_modules'
);
const LOCAL_NM = path.resolve(__dirname, 'node_modules');
const INFRA_NM = '/home/claude/infra/node_modules';

function findNM() {
  for (const dir of [LOCAL_NM, SCRATCH_NM, INFRA_NM]) {
    if (fs.existsSync(dir)) return dir;
  }
  return SCRATCH_NM;
}

const NM = findNM();

function loadPlaywright() {
  for (const mod of ['playwright', 'playwright-core']) {
    try { return require(mod); } catch { }
    try { return require(path.join(NM, mod)); } catch { }
  }
  throw new Error('Could not find playwright or playwright-core');
}

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p));
}

const { chromium } = loadPlaywright();
const origLaunch = chromium.launch.bind(chromium);
chromium.launch = (opts = {}) => {
  const exe = findChromeExecutable();
  return origLaunch({ ...(exe && !opts.executablePath ? { executablePath: exe } : {}), ...opts });
};
const origPersist = chromium.launchPersistentContext.bind(chromium);
chromium.launchPersistentContext = (userDataDir, opts = {}) => {
  const exe = findChromeExecutable();
  return origPersist(userDataDir, { ...(exe && !opts.executablePath ? { executablePath: exe } : {}), ...opts });
};

function loadSupabaseCreateClient() {
  for (const p of ['@supabase/supabase-js', path.join(NM, '@supabase/supabase-js')]) {
    try { return require(p).createClient; } catch { }
  }
  return null;
}

module.exports = {
  chromium,
  createClient: loadSupabaseCreateClient(),
  NM: NM.endsWith(path.sep) ? NM : NM + path.sep,
  OUT: process.env.TEST_OUT || os.tmpdir(),
  ROOT: path.resolve(__dirname, '..'),
  APP: process.env.APP_URL || 'http://localhost:8000/',
};
