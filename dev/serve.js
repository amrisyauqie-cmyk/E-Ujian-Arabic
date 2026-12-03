'use strict';
// Server statis sederhana untuk uji lokal (tanpa dependensi): npm start -> http://localhost:8080
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const port = Number(process.env.PORT) || 8080;
http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.normalize(path.join(root, url === '/' ? 'index.html' : url));
  const rel = path.relative(root, file);
  if (rel.startsWith('..') || rel.startsWith('dev') || rel.startsWith('tests')) { res.writeHead(404).end('Tidak ditemukan'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Tidak ditemukan'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
  });
}).listen(port, () => console.log(`Arabic CBT SMP (statis) di http://localhost:${port}`));
