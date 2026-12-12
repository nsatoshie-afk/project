// Turns CoinGecko onchain data + Solana mint data into a plain-English verdict.
// Pure functions only, so it runs the same in the browser and in Node tests.

export const LEVEL = { RED: 'red', YELLOW: 'yellow', GREEN: 'green', UNKNOWN: 'unknown' };

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function fmtUsd(n) {
  n = num(n);
  if (n === null) return 'unknown';
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${n.toFixed(2)}`;
  if (a === 0) return '$0';
  return `$${n.toPrecision(3)}`;
}

export function fmtAge(ms) {
  if (ms === null || ms === undefined) return 'unknown';
  const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const h = ms / 3.6e6;
  if (h < 1) return unit(Math.max(1, Math.round(ms / 6e4)), 'minute');
  if (h < 48) return unit(Math.round(h), 'hour');
  const d = h / 24;
  if (d < 60) return unit(Math.round(d), 'day');
  if (d < 730) return unit(Math.round(d / 30), 'month');
  return `${(d / 365).toFixed(1)} years`;
}

// Rough price impact of a market buy of `usd` into a pool with total reserve `reserveUsd`
// (constant-product approximation: the quote side is about half the reserve).
export function priceImpact(usd, reserveUsd) {
  const r = num(reserveUsd);
  if (!r || r <= 0) return null;
  const side = r / 2;
  return usd / (side + usd);
}

// Summarise the pools list from CoinGecko's /tokens/{address}/pools endpoint.
// A pool whose reserve is huge but barely trades is usually a mispriced or spam pool. Ignore it.
function credible(a) {
  const reserve = num(a.reserve_in_usd) || 0;
  const vol = num(a.volume_usd?.h24) || 0;
  return !(reserve > 10_000_000 && reserve > 1000 * Math.max(vol, 1));
}

// pools: CoinGecko onchain pool objects for one token. address: that token's mint, used to read
// the right side of each pool (the token can be the base or the quote).
export function summarisePools(pools, now = Date.now(), address = null) {
  if (!Array.isArray(pools) || pools.length === 0) return null;
  const id = address ? `solana_${address}` : null;
  const side = (p) => {
    if (!id) return 'base';
    if (p?.relationships?.base_token?.data?.id === id) return 'base';
    if (p?.relationships?.quote_token?.data?.id === id) return 'quote';
    return null;
  };
  const usable = pools.filter((p) => credible(p?.attributes || {}));
  const list = usable.length ? usable : pools;
  let liquidity = 0, vol24 = 0, buys1 = 0, sells1 = 0, sellers1 = 0, buyers1 = 0, buys24 = 0, sells24 = 0;
  let oldest = null, top = null, asBase = null, priceUsd = null;
  for (const p of list) {
    const a = p?.attributes || {};
    const reserve = num(a.reserve_in_usd) || 0;
    liquidity += reserve;
    vol24 += num(a.volume_usd?.h24) || 0;
    const t1 = a.transactions?.h1 || {}, t24 = a.transactions?.h24 || {};
    // Buys and sells are counted for the pool's base token. Flip them when our token is the quote.
    const flip = side(p) === 'quote';
    buys1 += num(flip ? t1.sells : t1.buys) || 0; sells1 += num(flip ? t1.buys : t1.sells) || 0;
    buyers1 += num(flip ? t1.sellers : t1.buyers) || 0; sellers1 += num(flip ? t1.buyers : t1.sellers) || 0;
    buys24 += num(flip ? t24.sells : t24.buys) || 0; sells24 += num(flip ? t24.buys : t24.sells) || 0;
    const c = Date.parse(a.pool_created_at);
    if (Number.isFinite(c) && (oldest === null || c < oldest)) oldest = c;
    if (!top || reserve > (num(top.reserve_in_usd) || 0)) top = a;
    if (side(p) === 'base' && (!asBase || reserve > (num(asBase.reserve_in_usd) || 0))) asBase = a;
    if (priceUsd === null) {
      const s = side(p);
      priceUsd = s === 'base' ? num(a.base_token_price_usd) : s === 'quote' ? num(a.quote_token_price_usd) : null;
    }
  }
  top = top || {};
  return {
    count: list.length,
    liquidity,
    topReserve: num(top.reserve_in_usd) || 0,
    topPoolName: top.name || null,
    vol24,
    buys1, sells1, buyers1, sellers1, buys24, sells24,
    // Price change, FDV and market cap describe a pool's base token, so only read them from a pool where ours is the base.
    change1h: asBase ? num(asBase.price_change_percentage?.h1) : null,
    change24h: asBase ? num(asBase.price_change_percentage?.h24) : null,
    priceUsd,
    fdvUsd: asBase ? num(asBase.fdv_usd) : null,
    marketCapUsd: asBase ? num(asBase.market_cap_usd) : null,
    ageMs: oldest === null ? null : Math.max(0, now - oldest),
  };
}

// assess({ info, pools, mint, market })
//   info:   CoinGecko token info attributes (or null)
//   pools:  output of summarisePools (or null)
//   mint:   output of parseMint from solana.js (or null)
//   market: { liquidity, priceUsd } from the multi-token endpoint, used by wallet scans (or null)
export function assess({ info = null, pools = null, mint = null, market = null, noMarket = false } = {}) {
  const flags = [];
  const good = [];
  const add = (level, title, detail) => flags.push({ level, title, detail });

  const liquidity = pools ? pools.liquidity : num(market?.liquidity);
  const bigAndVerified = !!(info?.gt_verified && info?.coingecko_coin_id && (liquidity || 0) >= 10_000_000);

  // 1. Creator powers (checked on Solana itself when we can, CoinGecko as fallback)
  const mintAuth = mint ? mint.mintAuthority !== null : yesNo(info?.mint_authority);
  const freezeAuth = mint ? mint.freezeAuthority !== null : yesNo(info?.freeze_authority);
  const src = mint ? 'checked directly on Solana' : 'from CoinGecko';

  if (mintAuth === true) {
    if (bigAndVerified) add(LEVEL.YELLOW, 'The issuer can create more tokens', `This is normal for big issuers like stablecoins, but it means supply isn't fixed (${src}).`);
    else add(LEVEL.RED, 'The creator can print more tokens', `Someone still holds the "mint" key, so they can create new tokens and dump them on buyers (${src}).`);
  } else if (mintAuth === false) good.push('Nobody can print more tokens');

  if (freezeAuth === true) {
    if (bigAndVerified) add(LEVEL.YELLOW, 'The issuer can freeze wallets', `Regulated issuers like Circle keep this power for legal reasons. Small tokens shouldn't (${src}).`);
    else add(LEVEL.RED, 'The creator can freeze your tokens', `Someone holds the "freeze" key, so they could lock your tokens and stop you from selling (${src}).`);
  } else if (freezeAuth === false) good.push('Nobody can freeze your tokens');

  // 2. Token-2022 extensions (only visible onchain)
  if (mint?.program === 'token-2022') {
    const ext = mint.extensions || {};
    if (ext.permanentDelegate) add(LEVEL.RED, 'Someone can take tokens out of your wallet', 'This token has a "permanent delegate": one address can move or burn anyone\'s balance.');
    if (ext.nonTransferable) add(LEVEL.RED, 'You can\'t send or sell this token', 'It is marked non-transferable onchain.');
    if (ext.defaultFrozen) add(LEVEL.RED, 'New holders start frozen', 'Wallets that receive this token are frozen by default until the creator unfreezes them.');
    if (ext.pausable) add(LEVEL.YELLOW, 'Transfers can be paused', 'The creator can pause all transfers of this token.');
    if (ext.transferHook) add(LEVEL.YELLOW, 'Custom code runs on every transfer', 'A "transfer hook" program runs each time it moves. It can block sells if it is written to.');
    if (ext.transferFeeBps !== null && ext.transferFeeBps !== undefined && ext.transferFeeBps > 0) {
      const pct = ext.transferFeeBps / 100;
      add(pct >= 5 ? LEVEL.RED : LEVEL.YELLOW, `Every transfer pays a ${pct}% tax`, 'A cut of each buy, sell or send goes to the creator\'s fee account.');
    }
  }

  // 3. Honeypot check from CoinGecko
  if (info?.is_honeypot === true) add(LEVEL.RED, 'Flagged as a honeypot', 'CoinGecko flags this token as one you can buy but not sell.');

  // 4. Can you actually sell? Liquidity.
  if (pools && pools.count === 0) add(LEVEL.RED, 'No trading pool found', 'CoinGecko has no market for this token, so you may not be able to sell it.');
  if (liquidity !== null) {
    if (liquidity < 5_000) add(LEVEL.RED, 'Almost no money in the pool', `Only ${fmtUsd(liquidity)} of liquidity. Selling even a small amount will crash the price.`);
    else if (liquidity < 50_000) add(LEVEL.YELLOW, 'Thin liquidity', `Only ${fmtUsd(liquidity)} in its pools, so bigger buys and sells move the price a lot.`);
    else if (liquidity >= 1_000_000) good.push(`Deep liquidity (${fmtUsd(liquidity)})`);
  } else if (noMarket) {
    add(LEVEL.YELLOW, 'No market on CoinGecko', 'CoinGecko lists no trading pool for it. It may be an airdropped spam token you can\'t sell.');
  }

  // 5. How new is it?
  if (pools?.ageMs !== null && pools?.ageMs !== undefined) {
    if (pools.ageMs < 3.6e6 * 24) add(LEVEL.YELLOW, `Brand new: trading for ${fmtAge(pools.ageMs)}`, 'Most rug pulls happen in the first day. There\'s no track record yet.');
    else if (pools.ageMs < 3.6e6 * 24 * 7) add(LEVEL.YELLOW, `Less than a week old (${fmtAge(pools.ageMs)})`, 'Young tokens swing hard and many go to zero.');
    else if (pools.ageMs > 3.6e6 * 24 * 90) good.push(`Has traded for ${fmtAge(pools.ageMs)}`);
  }

  // 6. Who holds it?
  const top10 = num(info?.holders?.distribution_percentage?.top_10);
  if (top10 !== null) {
    if (top10 > 60) add(LEVEL.RED, `Top 10 wallets hold ${top10.toFixed(0)}%`, 'A few wallets can sell and crash the price. (Pool and exchange wallets are counted too.)');
    else if (top10 > 35) add(LEVEL.YELLOW, `Top 10 wallets hold ${top10.toFixed(0)}%`, 'Ownership is concentrated. (Pool and exchange wallets are counted too.)');
    else good.push(`Spread out: top 10 wallets hold ${top10.toFixed(0)}%`);
  }
  const holders = num(info?.holders?.count);
  if (holders !== null && holders < 100) add(LEVEL.YELLOW, `Only ${holders} holders`, 'Very few people own this token.');
  else if (holders !== null && holders >= 10_000) good.push(`${holders.toLocaleString('en-US')} holders`);

  const dev = num(info?.developer_holding_percentage);
  if (dev !== null) {
    if (dev > 25) add(LEVEL.RED, `The creator holds ${dev.toFixed(1)}%`, 'The developer wallet could dump a big share of supply on buyers.');
    else if (dev > 10) add(LEVEL.YELLOW, `The creator holds ${dev.toFixed(1)}%`, 'The developer wallet still owns a large share.');
  }

  // 7. What are people doing right now?
  if (pools) {
    if (pools.sells1 >= 20 && pools.sells1 > pools.buys1 * 2) add(LEVEL.YELLOW, 'Heavy selling in the last hour', `${pools.sells1} sells vs ${pools.buys1} buys in the past hour.`);
    if (pools.change24h !== null && pools.change24h <= -50) add(LEVEL.YELLOW, `Price down ${Math.abs(pools.change24h).toFixed(0)}% today`, 'It has lost more than half its price in 24 hours.');
    else if (pools.change1h !== null && pools.change1h <= -30) add(LEVEL.YELLOW, `Price down ${Math.abs(pools.change1h).toFixed(0)}% this hour`, 'A sharp drop is happening right now.');
  }

  // 8. CoinGecko trust signals
  const gt = num(info?.gt_score);
  if (gt !== null) {
    if (gt < 30) add(LEVEL.YELLOW, `Low CoinGecko trust score (${gt.toFixed(0)}/100)`, 'GeckoTerminal scores pool health, trading, age, info and holders.');
    else if (gt >= 70) good.push(`Good CoinGecko trust score (${gt.toFixed(0)}/100)`);
  }
  if (info?.gt_verified) good.push('Verified on CoinGecko\'s GeckoTerminal');
  if (info?.launchpad_details && info.launchpad_details.completed === false) {
    const g = num(info.launchpad_details.graduation_percentage);
    add(LEVEL.YELLOW, 'Still on its launchpad bonding curve', `It hasn't graduated to a normal pool yet${g !== null ? ` (${g.toFixed(0)}% there)` : ''}.`);
  }
  if (info && !info.gt_verified && !(info.websites?.length) && !info.twitter_handle && !info.telegram_handle) {
    add(LEVEL.YELLOW, 'No website or socials listed', 'There\'s no public team or community to check.');
  }

  const reds = flags.filter((f) => f.level === LEVEL.RED).length;
  const yellows = flags.filter((f) => f.level === LEVEL.YELLOW).length;
  const haveData = !!(info || pools || mint || market || noMarket);
  let level, headline, advice;
  if (!haveData) { level = LEVEL.UNKNOWN; headline = 'Not enough data'; advice = 'We couldn\'t find this token. Double-check the address.'; }
  else if (reds) { level = LEVEL.RED; headline = 'High risk'; advice = `${reds} serious red flag${reds > 1 ? 's' : ''}. Most people should not buy this.`; }
  else if (yellows) { level = LEVEL.YELLOW; headline = 'Be careful'; advice = `${yellows} warning${yellows > 1 ? 's' : ''}. Only use money you can afford to lose.`; }
  else { level = LEVEL.GREEN; headline = 'No red flags found'; advice = 'Nothing alarming in the data. That still doesn\'t make it a safe bet.'; }

  // sort: red first, then yellow
  const order = { red: 0, yellow: 1 };
  flags.sort((a, b) => order[a.level] - order[b.level]);

  const reserveForImpact = pools ? pools.topReserve : num(market?.liquidity);
  return {
    level, headline, advice, flags, good,
    impact: {
      usd100: priceImpact(100, reserveForImpact),
      usd1000: priceImpact(1000, reserveForImpact),
    },
  };
}

function yesNo(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v;
  const s = String(v).toLowerCase();
  if (s === 'no' || s === 'false' || s === 'none') return false;
  if (s === 'yes' || s === 'true') return true;
  return null;
}
