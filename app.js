import { assess, summarisePools, fmtUsd, fmtAge, LEVEL } from './lib/verdict.js?v=3ffd7aa';
import { looksLikeAddress, parseMint } from './lib/solana.js?v=3ffd7aa';
import * as D from './lib/data.js?v=3ffd7aa';

{
const $ = (s) => document.querySelector(s);
const form = $('#form'), q = $('#q'), status = $('#status'), result = $('#result');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const safeImg = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : '');
const pct = (x) => (x === null || x === undefined ? 'unknown' : `${x < 0.001 ? '<0.1' : (x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);

const EXAMPLES = [
  { label: 'USDC', addr: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
  { label: 'BONK', addr: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
  { label: 'JUP', addr: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
  { label: 'WIF', addr: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
];

let mode = 'direct';
const setStatus = (t, err = false) => { status.textContent = t; status.classList.toggle('err', err); };
const onWait = (s) => setStatus(`CoinGecko's free tier is busy. Trying again in ${s}s…`);

const ICON = {
  red: '<svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true"><path d="M24 4 2 44h44L24 4Z" fill="currentColor"/><path d="M24 18v12M24 35v1" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>',
  yellow: '<svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true"><circle cx="24" cy="24" r="21" fill="currentColor"/><path d="M24 13v14M24 33v1" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>',
  green: '<svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true"><circle cx="24" cy="24" r="21" fill="currentColor"/><path d="m14 24 7 7 13-14" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  unknown: '<svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true"><circle cx="24" cy="24" r="21" fill="currentColor"/><path d="M18 18a6 6 0 1 1 8 6c-1.5.8-2 1.8-2 3.5M24 34v1" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>',
};

function pill(level, text) {
  return `<span class="pill lv-${esc(level)}">${esc(text)}</span>`;
}

function renderToken(addr, info, poolsRaw, mintAcc, rpcErr) {
  const mint = parseMint(mintAcc);
  if (rpcErr) console.warn('Solana lookup failed:', rpcErr);
  const pools = poolsRaw ? summarisePools(poolsRaw, Date.now(), addr) : null;
  const v = assess({ info, pools, mint });
  const name = info?.name || pools?.topPoolName?.split(' / ')[0] || 'Unknown token';
  const sym = info?.symbol && info.symbol.toLowerCase() !== String(name).toLowerCase() ? ` <span class="sym">${esc(info.symbol)}</span>` : '';
  const img = safeImg(info?.image_url || info?.image?.small);
  const flow = pools ? pools.buys1 + pools.sells1 : 0;
  const bw = flow ? (pools.buys1 / flow) * 100 : 50;
  const share = `${location.origin}${location.pathname}#${addr}`;

  result.innerHTML = `
    <div class="tok">
      ${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ''}
      <div><h2>${esc(name)}${sym}</h2><div class="addr">${esc(addr)}</div></div>
      <div class="tools"><button type="button" id="copy">Copy share link</button><button type="button" id="again">Check again</button></div>
    </div>
    <div class="grid">
      <div>
        <div class="verdict lv-${v.level}">${ICON[v.level]}<div><p class="big">${esc(v.headline)}</p><p>${esc(v.advice)}</p></div></div>
        ${v.flags.length ? `<ul class="flags">${v.flags.map((f) => `<li class="${f.level}"><b>${esc(f.title)}</b><span>${esc(f.detail)}</span></li>`).join('')}</ul>` : ''}
        ${v.good.length ? `<ul class="good" aria-label="Good signs">${v.good.map((g) => `<li>✓ ${esc(g)}</li>`).join('')}</ul>` : ''}
        <p class="attr">Creator powers ${mint ? `checked directly on Solana (${mint.program === 'token-2022' ? 'Token-2022' : 'SPL Token'} program)` : `from CoinGecko data, because Solana's free public server didn't answer just now`}.</p>
      </div>
      <div class="panel">
        <h3>The numbers</h3>
        <dl class="facts">
          <div><dt>Price</dt><dd>${esc(fmtUsd(pools?.priceUsd))}</dd></div>
          <div><dt>Money in pools</dt><dd>${esc(fmtUsd(pools?.liquidity))}</dd></div>
          <div><dt>Volume (24h)</dt><dd>${esc(fmtUsd(pools?.vol24))}</dd></div>
          <div><dt>Trading for</dt><dd>${esc(fmtAge(pools?.ageMs))}</dd></div>
          <div><dt>Holders</dt><dd>${esc(info?.holders?.count != null ? Number(info.holders.count).toLocaleString('en-US') : 'unknown')}</dd></div>
          <div><dt>Market cap</dt><dd>${esc(fmtUsd(pools?.marketCapUsd ?? pools?.fdvUsd))}</dd></div>
        </dl>
        <div class="impact">
          <h3>If you buy now, the price moves about</h3>
          ${[['$100', v.impact.usd100], ['$1,000', v.impact.usd1000]].map(([l, x]) => `
            <div class="row"><span>${l} buy</span><span class="meter"><i style="width:${x == null ? 0 : Math.min(100, x * 100 * 4)}%"></i></span><b>${esc(pct(x))}</b></div>`).join('')}
          <p class="attr">Rough estimate from the biggest pool's liquidity. You lose about this much again when you sell.</p>
        </div>
        ${pools ? `<div class="impact"><h3>Last hour of trading</h3>
          <div class="flow" role="img" aria-label="${pools.buys1} buys and ${pools.sells1} sells"><span class="b" style="width:${bw}%"></span><span class="s" style="width:${100 - bw}%"></span></div>
          <div class="flowkey"><span>${pools.buys1} ${pools.buys1 === 1 ? 'buy' : 'buys'}</span><span>${pools.sells1} ${pools.sells1 === 1 ? 'sell' : 'sells'}</span></div></div>` : ''}
        <p class="attr"><a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">Data by CoinGecko API</a></p>
      </div>
    </div>`;
  result.hidden = false;
  $('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(share); $('#copy').textContent = 'Link copied'; } catch { $('#copy').textContent = share; }
  };
  $('#again').onclick = () => run(addr, true);
}

// Pools we already fetched (e.g. from the new-launch list), used when the per-token pools call has nothing yet.
const seedPools = new Map();

async function checkToken(addr, mintAcc, rpcErr) {
  setStatus('Checking CoinGecko data…');
  let cgErr = '';
  const fail = (e) => { console.warn(e); cgErr = e.message; return null; };
  const [info, pools] = await Promise.all([
    D.getTokenInfo(mode, addr, { onWait }).catch(fail),
    D.getTokenPools(mode, addr, { onWait }).catch(fail),
  ]);
  renderToken(addr, info, pools && pools.length ? pools : seedPools.get(addr) || pools, mintAcc, rpcErr);
  if (cgErr) setStatus(`CoinGecko didn't answer (${cgErr}). Press "Check again" in a minute.`, true);
  else setStatus(info || pools ? '' : 'CoinGecko has no data for this token yet. The Solana checks below still apply.');
}

async function scanWallet(owner) {
  setStatus('Reading your wallet from Solana…');
  let all;
  try { all = await D.getWallet(mode, owner); } catch (e) {
    console.warn(e);
    result.hidden = true;
    return setStatus('Solana\'s free public server didn\'t answer for this wallet just now. Try again in a minute. Checking a single token still works.', true);
  }
  if (!all.length) { result.hidden = true; return setStatus('No tokens found in this wallet (SOL itself is not a token, so it isn\'t listed).'); }
  const holdings = all.slice(0, 30);
  setStatus(`Checking ${holdings.length} token${holdings.length > 1 ? 's' : ''}…`);
  const mints = holdings.map((h) => h.mint);
  const [mintMap, market] = await Promise.all([
    D.getMints(mode, mints),
    D.getTokensMulti(mode, mints, { onWait }).catch((e) => { console.warn(e); return []; }),
  ]);
  const byAddr = new Map(market.map((t) => [t.attributes?.address, t.attributes]));
  const rows = holdings.map((h) => {
    const m = byAddr.get(h.mint) || null;
    const price = m ? Number(m.price_usd) : null;
    const v = assess({ mint: mintMap.get(h.mint), market: m ? { liquidity: m.total_reserve_in_usd, priceUsd: price } : null, noMarket: !m && market.length > 0 });
    return { ...h, name: m?.name || null, symbol: m?.symbol || null, value: price ? price * h.amount : null, liquidity: m ? Number(m.total_reserve_in_usd) : null, v };
  }).sort((a, b) => (b.value || 0) - (a.value || 0));
  const count = (lv) => rows.filter((r) => r.v.level === lv).length;
  result.innerHTML = `
    <h2>Wallet ${esc(short(owner))}</h2>
    <div class="summary">${pill('red', `${count(LEVEL.RED)} high risk`)}${pill('yellow', `${count(LEVEL.YELLOW)} be careful`)}${pill('green', `${count(LEVEL.GREEN)} no red flags`)}${count(LEVEL.UNKNOWN) ? pill('unknown', `${count(LEVEL.UNKNOWN)} no data`) : ''}</div>
    <p class="fine">Quick scan of creator powers and liquidity. Tap a token for the full check.${all.length > 30 ? ` Showing the first 30 of ${all.length} tokens.` : ''}</p>
    <div class="scroll"><table>
      <thead><tr><th>Token</th><th>Call</th><th class="num">Your value</th><th class="num hide-sm">Liquidity</th><th class="hide-sm">Main reason</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="click" data-mint="${esc(r.mint)}">
        <td><button class="linkbtn" type="button" data-mint="${esc(r.mint)}">${esc(r.symbol || short(r.mint))}</button><div class="addr">${esc(r.name || r.mint)}</div></td>
        <td>${pill(r.v.level, r.v.headline)}</td>
        <td class="num">${esc(r.value == null ? '–' : fmtUsd(r.value))}</td>
        <td class="num hide-sm">${esc(r.liquidity == null ? '–' : fmtUsd(r.liquidity))}</td>
        <td class="hide-sm">${esc(r.v.flags[0]?.title || '')}</td></tr>`).join('')}</tbody>
    </table></div>
    <p class="attr"><a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">Data by CoinGecko API</a>. Balances and creator powers read from Solana.</p>`;
  result.hidden = false;
  result.querySelectorAll('tr.click').forEach((tr) => { tr.onclick = () => run(tr.dataset.mint); });
  setStatus('');
}

let busy = false;
async function run(input, force = false) {
  const addr = String(input || '').trim();
  if (!looksLikeAddress(addr)) return setStatus('That doesn\'t look like a Solana address. It should be 32 to 44 letters and numbers.', true);
  if (busy && !force) return;
  busy = true;
  q.value = addr;
  if (location.hash.slice(1) !== addr) history.replaceState(null, '', `#${addr}`);
  try {
    setStatus('Looking it up on Solana…');
    let acc = null, rpcErr = '';
    try { acc = await D.getMintAccount(mode, addr); } catch (e) { console.warn(e); acc = undefined; rpcErr = e.message; }
    if (acc && parseMint(acc)) await checkToken(addr, acc);
    else if (acc === undefined) await checkToken(addr, null, rpcErr); // RPC down: still use CoinGecko
    else if (acc === null && await D.isKnownToken(mode, addr)) await checkToken(addr, null, 'Solana returned no account'); // RPC gave no answer for a token CoinGecko knows
    else await scanWallet(addr);
    result.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  } catch (e) {
    console.error(e);
    setStatus(e.message || 'Something went wrong. Try again in a minute.', true);
  } finally { busy = false; }
}

async function newestLaunch() {
  setStatus('Finding a brand-new Solana token on CoinGecko…');
  try {
    const j = await D.getJson(D.onchainUrl(mode, 'networks/solana/new_pools?page=1'), { onWait });
    const pool = (j?.data || []).find((p) => p.relationships?.base_token?.data?.id);
    const id = pool?.relationships?.base_token?.data?.id || '';
    const addr = id.replace(/^solana_/, '');
    if (!looksLikeAddress(addr)) return setStatus('Couldn\'t get new launches right now.', true);
    seedPools.set(addr, [pool]);
    run(addr);
  } catch (e) { setStatus(e.message, true); }
}

function provider() {
  const p = window.phantom?.solana || window.solana || window.solflare;
  return p && typeof p.connect === 'function' ? p : null;
}

$('#connect').onclick = async () => {
  const p = provider();
  if (!p) return setStatus('No Solana wallet found in this browser. Install Phantom or Solflare, or paste your wallet address instead.', true);
  try {
    const r = await p.connect();
    const pk = (r?.publicKey || p.publicKey)?.toString();
    if (pk) { $('#connect').textContent = short(pk); run(pk); }
  } catch { setStatus('Wallet connection was cancelled.', true); }
};

const ex = $('#examples');
ex.innerHTML = EXAMPLES.map((e) => `<button type="button" data-a="${esc(e.addr)}">${esc(e.label)}</button>`).join('') + '<button type="button" id="newest">A brand-new launch</button>';
ex.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => run(b.dataset.a); });
$('#newest').onclick = newestLaunch;
form.addEventListener('submit', (e) => { e.preventDefault(); run(q.value); });
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (looksLikeAddress(h) && h !== q.value) run(h); });

D.detectMode().then((m) => {
  mode = m.mode;
  $('#mode').textContent = m.mode === 'server'
    ? (m.keyed ? 'Running on the app server with a CoinGecko API key (kept on the server).' : 'Running on the app server with CoinGecko\'s keyless public API.')
    : 'Running in your browser with CoinGecko\'s keyless public API. No API key is used or exposed.';
  const h = location.hash.slice(1);
  if (looksLikeAddress(h)) run(h);
});
}
