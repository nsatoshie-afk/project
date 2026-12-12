// Data layer. Two modes:
//  - "server": the page is served by server.js, which holds the CoinGecko key and proxies
//    requests at /api/cg/... and /api/rpc. The key never reaches the browser.
//  - "direct": the page is hosted as static files (e.g. GitHub Pages). It calls CoinGecko's
//    keyless public onchain API and a public Solana RPC straight from the browser. No key exists.

import { rpcBody, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, parseMint, walletHoldings } from './solana.js';

export const KEYLESS_ONCHAIN_BASE = 'https://api.geckoterminal.com/api/v2';
// Free public Solana RPCs tried in order from the browser (no keys).
export const PUBLIC_RPCS = ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com', 'https://solana.drpc.org'];
let rpcIndex = 0;

// Build the URL for an onchain path like "networks/solana/tokens/<addr>/info".
export function onchainUrl(mode, path) {
  const clean = String(path).replace(/^\/+/, '');
  return mode === 'server' ? `api/cg/onchain/${clean}` : `${KEYLESS_ONCHAIN_BASE}/${clean}`;
}

let modePromise = null;
export function detectMode(fetchImpl = fetch) {
  if (!modePromise) {
    modePromise = fetchImpl('api/health', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j && j.ok ? { mode: 'server', keyed: !!j.keyed } : { mode: 'direct', keyed: false }))
      .catch(() => ({ mode: 'direct', keyed: false }));
  }
  return modePromise;
}

const cache = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function getJson(url, { onWait, tries = 3, fetchImpl = fetch } = {}) {
  if (cache.has(url)) return cache.get(url);
  let delay = 4000;
  for (let i = 0; i < tries; i++) {
    const r = await fetchImpl(url, { headers: { accept: 'application/json' } });
    if (r.status === 429 && i < tries - 1) {
      onWait?.(Math.round(delay / 1000));
      await sleep(delay);
      delay *= 2;
      continue;
    }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`CoinGecko answered ${r.status}`);
    const j = await r.json();
    cache.set(url, j);
    return j;
  }
  throw new Error('CoinGecko is busy right now (rate limit). Try again in a minute.');
}

export async function rpc(mode, method, params, fetchImpl = fetch) {
  const body = JSON.stringify(rpcBody(method, params));
  const urls = mode === 'server' ? ['api/rpc'] : PUBLIC_RPCS.slice(rpcIndex).concat(PUBLIC_RPCS.slice(0, rpcIndex));
  let lastErr;
  for (const url of urls) {
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      if (!r.ok) throw new Error(`Solana RPC answered ${r.status}`);
      const j = await r.json();
      if (j.error) throw new Error(`Solana RPC: ${j.error.message || 'error'}`);
      if (mode !== 'server') rpcIndex = PUBLIC_RPCS.indexOf(url); // stick with the one that works
      return j.result;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Solana RPC unreachable');
}

export async function getMintAccount(mode, address) {
  const res = await rpc(mode, 'getAccountInfo', [address, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  return res?.value || null;
}

// True when CoinGecko has onchain data (token info or trading pools) for this address as a Solana token.
export async function isKnownToken(mode, address, opts) {
  try { if (await getTokenInfo(mode, address, opts)) return true; } catch { /* try pools */ }
  try { const pools = await getTokenPools(mode, address, opts); return !!(pools && pools.length); } catch { return false; }
}

export async function getTokenInfo(mode, address, opts) {
  const j = await getJson(onchainUrl(mode, `networks/solana/tokens/${address}/info`), opts);
  return j?.data?.attributes || null;
}

export async function getTokenPools(mode, address, opts) {
  const j = await getJson(onchainUrl(mode, `networks/solana/tokens/${address}/pools?page=1`), opts);
  return j ? (j.data || []) : null;
}

export async function getTokensMulti(mode, addresses, opts) {
  if (!addresses.length) return [];
  const j = await getJson(onchainUrl(mode, `networks/solana/tokens/multi/${addresses.join(',')}`), opts);
  return j?.data || [];
}

export async function getWallet(mode, owner) {
  const [a, b] = await Promise.all([
    rpc(mode, 'getTokenAccountsByOwner', [owner, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed' }]),
    rpc(mode, 'getTokenAccountsByOwner', [owner, { programId: TOKEN_2022_PROGRAM }, { encoding: 'jsonParsed' }]),
  ]);
  return walletHoldings(a, b);
}

export async function getMints(mode, mints) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    const res = await rpc(mode, 'getMultipleAccounts', [chunk, { encoding: 'jsonParsed' }]);
    (res?.value || []).forEach((acc, j) => out.set(chunk[j], parseMint(acc)));
  }
  return out;
}
