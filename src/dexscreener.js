// dexscreener.js — live Solana token data.
// DexScreener first (newer endpoint, then the older one), one short retry when
// it says "too many requests" (HTTP 429), a 20-second cache so the same token
// isn't asked for again and again, and GeckoTerminal as a backup source.

const DS_NEW = 'https://api.dexscreener.com/tokens/v1/solana/';
const DS_OLD = 'https://api.dexscreener.com/latest/dex/tokens/';
const GT = 'https://api.geckoterminal.com/api/v2/networks/solana/tokens/';
const WSOL = 'So11111111111111111111111111111111111111112';
const CACHE_MS = 20000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cache = new Map(); // ca -> { data, at }

function cached(ca) {
  const hit = cache.get(ca);
  return hit && Date.now() - hit.at < CACHE_MS ? hit : null;
}
function remember(ca, data) {
  cache.set(ca, { data, at: Date.now() });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
}

function pickBest(pairs, ca) {
  if (!pairs || pairs.length === 0) return null;
  const sol = pairs.filter((p) => p.chainId === 'solana');
  let pool = sol.length > 0 ? sol : pairs;
  // Prefer pairs where this token is the base token, so priceNative is its price.
  const base = pool.filter((p) => p.baseToken && p.baseToken.address === ca);
  if (base.length > 0) pool = base;
  return pool.reduce((a, b) => (((b.liquidity && b.liquidity.usd) || 0) > ((a.liquidity && a.liquidity.usd) || 0) ? b : a));
}

function toData(best, ca) {
  return {
    symbol: best.baseToken.symbol,
    name: best.baseToken.name,
    ca,
    priceUsd: parseFloat(best.priceUsd),
    priceNative: parseFloat(best.priceNative), // price in SOL
    liquidityUsd: (best.liquidity && best.liquidity.usd) || 0,
    marketCap: best.marketCap || best.fdv || 0,
    volume24h: (best.volume && best.volume.h24) || 0,
  };
}

async function getJson(url) {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'paper-trojan-bot/1.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) return res.json();
    lastStatus = res.status;
    if (res.status !== 429 && res.status < 500) break;
    await sleep(1200);
  }
  throw new Error(`HTTP ${lastStatus}`);
}

async function fetchPairs(addresses) {
  const list = addresses.join(',');
  try {
    const body = await getJson(DS_NEW + list);
    return Array.isArray(body) ? body : (body && body.pairs) || [];
  } catch (e) {
    const body = await getJson(DS_OLD + list);
    return (body && body.pairs) || [];
  }
}

// Backup source. priceNative is worked out from the SOL price.
async function geckoToken(ca, solUsd) {
  const body = await getJson(GT + ca);
  const a = body && body.data && body.data.attributes;
  const priceUsd = a ? parseFloat(a.price_usd) : 0;
  if (!(priceUsd > 0)) return null;
  const priceNative = ca === WSOL ? 1 : solUsd > 0 ? priceUsd / solUsd : 0;
  if (!(priceNative > 0)) return null;
  return {
    symbol: a.symbol,
    name: a.name,
    ca,
    priceUsd,
    priceNative,
    liquidityUsd: parseFloat(a.total_reserve_in_usd) || 0,
    marketCap: parseFloat(a.market_cap_usd) || parseFloat(a.fdv_usd) || 0,
    volume24h: (a.volume_usd && parseFloat(a.volume_usd.h24)) || 0,
  };
}

/** One token. Returns null when no source has a usable price. */
export async function getTokenData(ca) {
  const hit = cached(ca);
  if (hit) return hit.data;
  let dsError = null;
  try {
    const best = pickBest(await fetchPairs([ca]), ca);
    if (best && parseFloat(best.priceNative) > 0) {
      const data = toData(best, ca);
      remember(ca, data);
      return data;
    }
  } catch (e) {
    dsError = e;
  }
  try {
    const solUsd = ca === WSOL ? 0 : await getSolPriceUsd();
    const data = await geckoToken(ca, solUsd);
    if (data) {
      remember(ca, data);
      return data;
    }
  } catch (e) {
    // fall through
  }
  if (dsError) throw new Error(`price sources are busy (DexScreener ${dsError.message}), try again in a minute`);
  remember(ca, null);
  return null;
}

/** Several tokens in one request (DexScreener takes up to 30). Returns Map ca -> data|null. */
export async function getManyTokenData(cas) {
  const out = new Map();
  const unique = [...new Set(cas)];
  const need = [];
  for (const ca of unique) {
    const hit = cached(ca);
    if (hit) out.set(ca, hit.data);
    else need.push(ca);
  }
  for (let i = 0; i < need.length; i += 30) {
    const chunk = need.slice(i, i + 30);
    let pairs = null;
    try {
      pairs = await fetchPairs(chunk);
    } catch (e) {
      pairs = null;
    }
    for (const ca of chunk) {
      let data = null;
      if (pairs) {
        const mine = pairs.filter(
          (p) => (p.baseToken && p.baseToken.address === ca) || (p.quoteToken && p.quoteToken.address === ca)
        );
        const best = pickBest(mine, ca);
        data = best && parseFloat(best.priceNative) > 0 ? toData(best, ca) : null;
      }
      if (!data) {
        try {
          data = await getTokenData(ca);
        } catch (e) {
          data = null;
        }
      }
      if (data) remember(ca, data);
      out.set(ca, data);
    }
  }
  return out;
}

let solCache = { price: 0, at: 0 };

/** SOL/USD, cached for a minute. Falls back to 150 like the original. */
export async function getSolPriceUsd() {
  if (solCache.price && Date.now() - solCache.at < 60000) return solCache.price;
  try {
    const data = await getTokenData(WSOL);
    if (data && data.priceUsd > 0) {
      solCache = { price: data.priceUsd, at: Date.now() };
      return data.priceUsd;
    }
  } catch (e) {
    // fall through
  }
  return solCache.price || 150;
}
