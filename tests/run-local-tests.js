// Starts the local static server from gateway.js and runs all non-Supabase browser test suites sequentially.
const { spawn } = require('child_process');
const path = require('path');
const { server } = require('./gateway');

const PORT = Number(process.env.PORT || 8765);
const TESTS = ['modular-test.js', 'brand-test.js', 'opening-test.js', 'vault-test.js', 'pwa-test.js', 'mobile-test.js'];

function runTest(file) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, file)], {
      stdio: 'inherit',
      env: { ...process.env, APP_URL: `http://127.0.0.1:${PORT}/` },
    });
    child.on('exit', code => resolve(code ?? 1));
  });
}

server.listen(PORT, '127.0.0.1', async () => {
  console.log(`Static test server listening on http://127.0.0.1:${PORT}/`);
  let allOk = true;
  const summary = [];
  for (const t of TESTS) {
    console.log(`\n=== Running ${t} ===`);
    const code = await runTest(t);
    if (code !== 0) allOk = false;
    summary.push({ test: t, code });
  }
  console.log('\n=== Summary ===');
  for (const s of summary) console.log(`${s.code === 0 ? 'PASS' : 'FAIL'}  ${s.test} (exit ${s.code})`);
  server.close(() => process.exit(allOk ? 0 : 1));
});
