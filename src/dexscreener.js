// dexscreener.js — live Solana token data from DexScreener's free API.

const API = 'https://api.dexscreener.com/latest/dex/tokens/';
const WSOL = 'So11111111111111111111111111111111111111112';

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

async function fetchPairs(addresses) {
  const res = await fetch(API + addresses.join(','), {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`DexScreener HTTP ${res.status}`);
  const body = await res.json();
  return (body && body.pairs) || [];
}

/** One token. Returns null when DexScreener has no usable pair. */
export async function getTokenData(ca) {
  const best = pickBest(await fetchPairs([ca]), ca);
  if (!best || !(parseFloat(best.priceNative) > 0)) return null;
  return toData(best, ca);
}

/** Several tokens in one request (DexScreener takes up to 30). Returns Map ca -> data|null. */
export async function getManyTokenData(cas) {
  const out = new Map();
  const unique = [...new Set(cas)];
  for (let i = 0; i < unique.length; i += 30) {
    const chunk = unique.slice(i, i + 30);
    let pairs = [];
    try {
      pairs = await fetchPairs(chunk);
    } catch (e) {
      pairs = [];
    }
    for (const ca of chunk) {
      const mine = pairs.filter(
        (p) => (p.baseToken && p.baseToken.address === ca) || (p.quoteToken && p.quoteToken.address === ca)
      );
      const best = pickBest(mine, ca);
      out.set(ca, best && parseFloat(best.priceNative) > 0 ? toData(best, ca) : null);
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
