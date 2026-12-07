// Local stand-in for the static host + Supabase API gateway:
// /rest/v1 -> PostgREST (:3000) and /auth/v1 -> Supabase Auth (:9999).
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIR = path.resolve(process.env.DIR || path.join(__dirname, '..'));
const PORT = Number(process.env.PORT || 8000);
let down = false; // toggle via /__down and /__up to simulate an unreachable backend

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  if (req.url === '/__down') { down = true; return res.end('down'); }
  if (req.url === '/__up') { down = false; return res.end('up'); }
  const m = req.url.match(/^\/(rest|auth)\/v1(\/.*)?$/);
  if (m) {
    if (down) { req.socket.destroy(); return; }
    if (!req.headers.apikey) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{"message":"No API key found in request"}');
    }
    const port = m[1] === 'rest' ? 3000 : 9999;
    const headers = { ...req.headers, host: '127.0.0.1:' + port };
    if (!headers.authorization) headers.authorization = 'Bearer ' + req.headers.apikey;
    const p = http.request({ host: '127.0.0.1', port, path: m[2] || '/', method: req.method, headers }, pr => {
      res.writeHead(pr.statusCode, pr.headers);
      pr.pipe(res);
    });
    p.on('error', e => { res.writeHead(502); res.end(String(e)); });
    req.pipe(p);
    return;
  }

  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  const safeRel = path.normalize(rel).replace(/^(\.\.[\/\\])+/, '').replace(/^[\/\\]+/, '');
  const file = path.join(DIR, safeRel);
  if (file.startsWith(DIR) && fs.existsSync(file) && fs.statSync(file).isFile()) {
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'content-type': TYPES[ext] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    return res.end(fs.readFileSync(file));
  }
  res.writeHead(404);
  res.end();
});

if (require.main === module) {
  server.listen(PORT, () => console.log('gateway on :' + PORT));
}
module.exports = { server };
