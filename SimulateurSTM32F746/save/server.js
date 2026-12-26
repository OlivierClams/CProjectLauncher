#!/usr/bin/env node
// Serveur du simulateur STM32F746G-DISCO — Node.js >= 18, aucune dépendance.
// Sert uniquement des fichiers statiques (lecture seule) : tout le calcul se fait dans le navigateur.
// Usage : node server.js        (PORT et HOST par variables d'environnement, voir simstm32.service)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 3101;
const HOST = process.env.HOST || '127.0.0.1';      // écoute locale : Apache fait le HTTPS devant
const ROOT = path.join(__dirname, 'page');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

// Tous les fichiers sont chargés en mémoire au démarrage (environ 1 Mo) : rien n'est lu sur disque ensuite.
const FILES = new Map();
(function charger(dir, base) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name), u = base + e.name;
    if (e.isDirectory()) charger(f, u + '/');
    else if (TYPES[path.extname(e.name)]) {
      const data = fs.readFileSync(f);
      FILES.set(u, { data, type: TYPES[path.extname(e.name)], etag: '"' + crypto.createHash('sha1').update(data).digest('base64url').slice(0, 16) + '"' });
    }
  }
})(ROOT, '/');

function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': CSP, ...extra });
  res.end(body);
}

http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Méthode non autorisée', undefined, { Allow: 'GET, HEAD' });
  let u;
  try { u = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(res, 400, 'Requête invalide'); }
  if (u.endsWith('/')) u += 'index.html';
  const f = FILES.get(u);                       // seuls les fichiers connus sont servis : pas de « ../ » possible
  if (!f) return send(res, 404, 'Introuvable');
  // revalidation à chaque visite : une mise à jour est vue immédiatement, sinon réponse 304 sans contenu
  const h = { 'Cache-Control': 'no-cache', ETag: f.etag };
  if (req.headers['if-none-match'] === f.etag) return send(res, 304, undefined, f.type, h);
  send(res, 200, req.method === 'HEAD' ? undefined : f.data, f.type, { ...h, 'Content-Length': f.data.length });
}).listen(PORT, HOST, () => console.log(`Simulateur STM32F746G-DISCO : http://${HOST}:${PORT}/  (${FILES.size} fichiers)`));
