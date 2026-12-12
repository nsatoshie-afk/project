// Before You Buy: tiny zero-dependency server (Node 18+).
// Serves the web app from ./public and proxies CoinGecko + Solana RPC so the API key
// stays on the server. Run: `npm start`, then open http://localhost:3000

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');

// Minimal .env loader (no dotenv dependency). Real env vars win.
export function loadEnv(file = join(ROOT, '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

export function config(env = process.env) {
  const key = (env.COINGECKO_API_KEY || '').trim();
  const plan = (env.COINGECKO_PLAN || 'demo').trim().toLowerCase() === 'pro' ? 'pro' : 'demo';
  const keyedBase = env.COINGECKO_BASE_URL || (plan === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3');
  return {
    key,
    plan,
    keyedBase,
    keylessBase: env.COINGECKO_KEYLESS_BASE_URL || 'https://api.geckoterminal.com/api/v2',
    rpcUrl: env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
    port: Number(env.PORT) || 3000,
  };
}

// Only these CoinGecko paths may be proxied, so the server is not an open proxy.
const ADDR = '[1-9A-HJ-NP-Za-km-z]{32,44}';
const CG_PATH = new RegExp(`^networks/solana/(new_pools|tokens/(${ADDR}(/info|/pools)?|multi/${ADDR}(,${ADDR}){0,49}))$`);
const CG_QUERY_KEYS = new Set(['page', 'include', 'sort']);
const RPC_METHODS = new Set(['getAccountInfo', 'getMultipleAccounts', 'getTokenAccountsByOwner']);

export function upstreamFor(cfg, onchainPath, search) {
  if (!CG_PATH.test(onchainPath)) return null;
  const q = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search)) if (CG_QUERY_KEYS.has(k)) q.set(k, v);
  const qs = q.toString() ? `?${q}` : '';
  if (cfg.key) {
    const header = cfg.plan === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
    return { url: `${cfg.keyedBase}/onchain/${onchainPath}${qs}`, headers: { [header]: cfg.key, accept: 'application/json' } };
  }
  return { url: `${cfg.keylessBase}/${onchainPath}${qs}`, headers: { accept: 'application/json' } };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createServer(cfg = config(), fetchImpl = fetch) {
  const cache = new Map(); // url -> { at, status, body }
  return http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://localhost');
      const p = u.pathname;

      if (p === '/api/health') return send(res, 200, { ok: true, keyed: !!cfg.key, plan: cfg.key ? cfg.plan : 'keyless' });

      if (p.startsWith('/api/cg/onchain/') && req.method === 'GET') {
        const up = upstreamFor(cfg, p.slice('/api/cg/onchain/'.length), u.search);
        if (!up) return send(res, 400, { error: 'path not allowed' });
        const hit = cache.get(up.url);
        if (hit && Date.now() - hit.at < 60_000) return send(res, hit.status, hit.body);
        const r = await fetchImpl(up.url, { headers: up.headers });
        const body = await r.text();
        if (r.ok) cache.set(up.url, { at: Date.now(), status: r.status, body });
        return send(res, r.status, body);
      }

      if (p === '/api/rpc' && req.method === 'POST') {
        let msg;
        try { msg = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'bad json' }); }
        if (!msg || Array.isArray(msg) || !RPC_METHODS.has(msg.method)) return send(res, 400, { error: 'method not allowed' });
        const r = await fetchImpl(cfg.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: msg.id ?? 1, method: msg.method, params: msg.params }) });
        return send(res, r.status, await r.text());
      }

      if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });

      // static files
      const rel = normalize(decodeURIComponent(p === '/' ? '/index.html' : p)).replace(/^([/\\])+/, '');
      if (rel.startsWith('..')) return send(res, 403, 'forbidden', 'text/plain');
      const file = join(PUBLIC, rel);
      if (!file.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
      const s = await stat(file).catch(() => null);
      if (!s || !s.isFile()) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      return res.end(await readFile(file));
    } catch (e) {
      return send(res, 502, { error: 'upstream error' });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadEnv();
  const cfg = config();
  createServer(cfg).listen(cfg.port, () => {
    console.log(`Before You Buy running at http://localhost:${cfg.port}`);
    console.log(cfg.key ? `Using your CoinGecko ${cfg.plan} API key (kept on the server).` : 'No CoinGecko key set: using the keyless public API (about 5 calls a minute).');
  });
}
