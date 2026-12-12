import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, summarisePools, priceImpact, fmtUsd, fmtAge } from '../public/lib/verdict.js';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const pool = (o = {}) => ({ attributes: {
  name: 'TOK / SOL', reserve_in_usd: '2500000', base_token_price_usd: '0.5', fdv_usd: '50000000', market_cap_usd: '40000000',
  pool_created_at: '2025-01-01T00:00:00Z', volume_usd: { h24: '900000' },
  price_change_percentage: { h1: '0.4', h24: '-2.1' },
  transactions: { h1: { buys: 120, sells: 110, buyers: 80, sellers: 70 }, h24: { buys: 3000, sells: 2900 } }, ...o } });
const cleanMint = { program: 'token', mintAuthority: null, freezeAuthority: null, extensions: {} };
const healthyInfo = { name: 'Tok', symbol: 'TOK', gt_score: 78, gt_verified: true, websites: ['https://x.example'],
  holders: { count: 25000, distribution_percentage: { top_10: '22.5' } }, mint_authority: 'no', freeze_authority: 'no', is_honeypot: false, developer_holding_percentage: '1.2' };

test('healthy established token gets no red flags', () => {
  const v = assess({ info: healthyInfo, pools: summarisePools([pool()], NOW), mint: cleanMint });
  assert.equal(v.level, 'green');
  assert.equal(v.flags.length, 0);
  assert.ok(v.good.some((g) => g.includes('print')));
  assert.ok(v.impact.usd100 > 0 && v.impact.usd100 < 0.001);
});

test('fresh rug-style launch is high risk with reasons', () => {
  const pools = summarisePools([pool({ reserve_in_usd: '3200', pool_created_at: '2026-12-12T11:20:00Z', transactions: { h1: { buys: 10, sells: 45 }, h24: {} } })], NOW);
  const v = assess({
    info: { holders: { count: 40, distribution_percentage: { top_10: '82' } }, developer_holding_percentage: '31', gt_score: 12, websites: [] },
    pools, mint: { program: 'token', mintAuthority: 'Creator111111111111111111111111111111111111', freezeAuthority: 'Creator111111111111111111111111111111111111', extensions: {} },
  });
  assert.equal(v.level, 'red');
  const titles = v.flags.map((f) => f.title).join(' | ');
  for (const s of ['print more', 'freeze your tokens', 'Almost no money', 'Brand new', 'Top 10 wallets hold 82%', 'creator holds 31.0%', 'Heavy selling', 'Only 40 holders', 'No website']) assert.ok(titles.includes(s), `missing: ${s} in ${titles}`);
  assert.equal(v.flags[0].level, 'red'); // reds sorted first
});

test('Token-2022 permanent delegate and big transfer tax are red', () => {
  const v = assess({ pools: summarisePools([pool()], NOW), mint: { program: 'token-2022', mintAuthority: null, freezeAuthority: null,
    extensions: { permanentDelegate: true, transferFeeBps: 1000, transferHook: true } } });
  assert.equal(v.level, 'red');
  const t = v.flags.map((f) => f.title);
  assert.ok(t.some((x) => x.includes('take tokens out of your wallet')));
  assert.ok(t.some((x) => x.includes('10% tax')));
  assert.ok(t.some((x) => x.includes('Custom code')));
});

test('big verified stablecoin with freeze power is a warning, not red', () => {
  const v = assess({ info: { ...healthyInfo, coingecko_coin_id: 'usd-coin' }, pools: summarisePools([pool({ reserve_in_usd: '400000000' })], NOW),
    mint: { program: 'token', mintAuthority: 'Issuer', freezeAuthority: 'Issuer', extensions: {} } });
  assert.equal(v.level, 'yellow');
  assert.ok(v.flags.every((f) => f.level === 'yellow'));
});

test('falls back to CoinGecko authority fields when Solana is unreachable', () => {
  const v = assess({ info: { ...healthyInfo, mint_authority: 'yes' } });
  assert.equal(v.level, 'red');
  assert.match(v.flags[0].detail, /from CoinGecko/);
});

test('honeypot, no pools and bonding curve', () => {
  assert.equal(assess({ info: { is_honeypot: true } }).level, 'red');
  const v = assess({ info: { launchpad_details: { completed: false, graduation_percentage: 42 }, gt_verified: true }, pools: { count: 0, liquidity: 0, ageMs: null } });
  assert.ok(v.flags.some((f) => f.title.includes('No trading pool')));
  assert.ok(v.flags.some((f) => f.title.includes('bonding curve') && f.detail.includes('42%')));
});

test('wallet-scan mode: no market listed', () => {
  const v = assess({ mint: cleanMint, noMarket: true });
  assert.equal(v.level, 'yellow');
  assert.equal(assess({}).level, 'unknown');
});

test('summarisePools adds up pools and finds the oldest', () => {
  const s = summarisePools([pool({ reserve_in_usd: '100' }), pool({ reserve_in_usd: '50', pool_created_at: '2024-06-01T00:00:00Z' })], NOW);
  assert.equal(s.liquidity, 150);
  assert.equal(s.topReserve, 100);
  assert.equal(s.count, 2);
  assert.equal(s.ageMs, NOW - Date.parse('2024-06-01T00:00:00Z'));
  assert.equal(summarisePools([]), null);
});

test('formatters', () => {
  assert.equal(fmtUsd(2_500_000), '$2.50M');
  assert.equal(fmtUsd(0.000123), '$0.000123');
  assert.equal(fmtUsd(null), 'unknown');
  assert.equal(fmtAge(3 * 3.6e6), '3 hours');
  assert.equal(fmtAge(10 * 86.4e6), '10 days');
  assert.ok(Math.abs(priceImpact(100, 10_000) - 100 / 5100) < 1e-12);
  assert.equal(priceImpact(100, 0), null);
});

test('summarisePools reads the token side of each pool and ignores a mispriced giant pool', () => {
  const me = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const rel = (base, quote) => ({ base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } } });
  const quotePool = { ...pool({ reserve_in_usd: '2000000', base_token_price_usd: '0.12', quote_token_price_usd: '1.0001', volume_usd: { h24: '900000' },
    transactions: { h1: { buys: 30, sells: 10 }, h24: {} } }), relationships: rel('OTHER', me) };
  const bogus = { ...pool({ reserve_in_usd: '43880000000', volume_usd: { h24: '20' } }), relationships: rel('JUNK', me) };
  const s = summarisePools([bogus, quotePool], NOW, me);
  assert.equal(s.count, 1);
  assert.equal(s.liquidity, 2000000);
  assert.equal(s.priceUsd, 1.0001);
  assert.equal(s.buys1, 10); // pool buys of the base token are sells of ours
  assert.equal(s.sells1, 30);
  assert.equal(s.change1h, null); // the pool's price change is the other token's
});
