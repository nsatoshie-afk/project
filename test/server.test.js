import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer, config, upstreamFor } from '../server.js';

const KEY = 'CG-test-secret-key-123';
const ADDR = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
let upstream, app, base, seen = [];

before(async () => {
  // A fake CoinGecko + Solana RPC so the proxy can be tested offline.
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
  }).listen(0);
  await new Promise((r) => upstream.once('listening', r));
  const up = `http://127.0.0.1:${upstream.address().port}`;
  const cfg = config({ COINGECKO_API_KEY: KEY, COINGECKO_PLAN: 'pro', COINGECKO_BASE_URL: `${up}/api/v3`, SOLANA_RPC_URL: `${up}/rpc` });
  app = createServer(cfg).listen(0);
  await new Promise((r) => app.once('listening', r));
  base = `http://127.0.0.1:${app.address().port}`;
});
after(() => { app.close(); upstream.close(); });

test('health says keyed but never returns the key', async () => {
  const r = await fetch(`${base}/api/health`);
  const t = await r.text();
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(t), { ok: true, keyed: true, plan: 'pro' });
  assert.ok(!t.includes(KEY));
});

test('proxy adds the pro key header upstream and keeps it out of the response', async () => {
  seen = [];
  const r = await fetch(`${base}/api/cg/onchain/networks/solana/tokens/${ADDR}/pools?page=1&x_cg_pro_api_key=evil&foo=1`);
  const t = await r.text();
  assert.equal(r.status, 200);
  assert.ok(!t.includes(KEY));
  assert.equal(seen[0].headers['x-cg-pro-api-key'], KEY);
  assert.equal(seen[0].url, `/api/v3/onchain/networks/solana/tokens/${ADDR}/pools?page=1`); // unknown query params dropped
});

test('proxy caches repeat calls for a minute', async () => {
  seen = [];
  await fetch(`${base}/api/cg/onchain/networks/solana/tokens/${ADDR}/info`);
  await fetch(`${base}/api/cg/onchain/networks/solana/tokens/${ADDR}/info`);
  assert.equal(seen.length, 1);
});

test('proxy refuses paths outside the allow-list', async () => {
  for (const p of ['/api/cg/onchain/networks/eth/tokens/0xabc', '/api/cg/onchain/../../key', '/api/cg/onchain/networks/solana/pools/x', '/api/cg/onchain/simple/price']) {
    const r = await fetch(`${base}${p}`);
    assert.ok([400, 404].includes(r.status), `${p} -> ${r.status}`);
  }
});

test('rpc proxy only forwards read methods', async () => {
  seen = [];
  const ok = await fetch(`${base}/api/rpc`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'getAccountInfo', params: [ADDR, { encoding: 'jsonParsed' }] }) });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(seen[0].body).method, 'getAccountInfo');
  const bad = await fetch(`${base}/api/rpc`, { method: 'POST', body: JSON.stringify({ method: 'sendTransaction', params: [] }) });
  assert.equal(bad.status, 400);
});

test('serves the app and blocks path traversal', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Before You Buy/);
  const js = await fetch(`${base}/lib/verdict.js`);
  assert.match(js.headers.get('content-type'), /javascript/);
  const t = await fetch(`${base}/%2e%2e/server.js`);
  assert.ok([403, 404].includes(t.status));
});

test('no key: proxies to the keyless public API without key headers', () => {
  const up = upstreamFor(config({}), `networks/solana/tokens/${ADDR}/info`, '');
  assert.equal(up.url, `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${ADDR}/info`);
  assert.deepEqual(Object.keys(up.headers), ['accept']);
  const demo = upstreamFor(config({ COINGECKO_API_KEY: 'k' }), 'networks/solana/new_pools', '?page=2');
  assert.equal(demo.url, 'https://api.coingecko.com/api/v3/onchain/networks/solana/new_pools?page=2');
  assert.equal(demo.headers['x-cg-demo-api-key'], 'k');
});
