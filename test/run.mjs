// Local end-to-end test: runs the real bundled Worker + Durable Object in
// Miniflare (Cloudflare's workerd runtime) with Telegram and DexScreener faked.
import { Miniflare } from 'miniflare';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';

const STATE_DIR = '.wrangler/test-state';
rmSync(STATE_DIR, { recursive: true, force: true });

const TOKEN = '123456:TEST_TOKEN_not_real';
const SECRET = createHash('sha256').update(`paper-trojan-webhook:${TOKEN}`).digest('hex');
const CA = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const CA2 = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
const WSOL = 'So11111111111111111111111111111111111111112';

let price = 0.000001; // token price in SOL
const sent = [];
let failMarkdownOnce = false;

function pair(addr, symbol, priceNative, priceUsd, mc) {
  return {
    chainId: 'solana',
    baseToken: { address: addr, symbol, name: symbol + ' Coin' },
    quoteToken: { address: WSOL, symbol: 'SOL' },
    priceNative: String(priceNative),
    priceUsd: String(priceUsd),
    liquidity: { usd: 50000 },
    marketCap: mc,
    volume: { h24: 120000 },
  };
}

async function outbound(req) {
  const url = new URL(req.url);
  if (url.hostname === 'api.dexscreener.com') {
    const addrs = url.pathname.split('/').pop().split(',');
    const pairs = [];
    for (const a of addrs) {
      if (a === WSOL) pairs.push(pair(WSOL, 'SOL', 1, 200, 1e11));
      if (a === CA) pairs.push(pair(CA, 'BONK_X', price, price * 200, price * 1e9 * 200));
      if (a === CA2) pairs.push(pair(CA2, 'WIF', 0.01, 2, 2e9));
    }
    return Response.json({ pairs: pairs.length ? pairs : null });
  }
  if (url.hostname === 'api.telegram.org') {
    const method = url.pathname.split('/').pop();
    let body;
    if (method === 'sendPhoto') {
      const form = await req.formData();
      const photo = form.get('photo');
      body = { chat_id: form.get('chat_id'), caption: form.get('caption'), photo: new Uint8Array(await photo.arrayBuffer()) };
    } else body = await req.json();
    if (!url.pathname.includes(TOKEN)) return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' });
    if (method === 'sendMessage' && body.parse_mode && failMarkdownOnce) {
      failMarkdownOnce = false;
      return Response.json({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" });
    }
    sent.push({ method, body });
    if (method === 'getMe') return Response.json({ ok: true, result: { username: 'Bemmapaperbot' } });
    return Response.json({ ok: true, result: true });
  }
  return new Response('blocked', { status: 599 });
}

const options = () => ({
  modules: true,
  scriptPath: 'dist/index.js',
  compatibilityDate: '2026-07-01',
  durableObjects: { BOT: { className: 'PaperBot', useSQLite: true } },
  bindings: { BOT_TOKEN: TOKEN },
  outboundService: outbound,
  durableObjectsPersist: STATE_DIR,
});
const mf = new Miniflare(options());

let updateId = 1000;
async function post(update, secret = SECRET) {
  const res = await mf.dispatchFetch('https://paper-trojan-bot.example.workers.dev/telegram', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify(update),
  });
  return res;
}
const from = { id: 42, first_name: 'N' };
const chat = { id: 42, type: 'private' };
const msg = (text) => ({ update_id: ++updateId, message: { message_id: updateId, from, chat, text } });
const tap = (data) => ({ update_id: ++updateId, callback_query: { id: 'cb' + updateId, from, data, message: { message_id: 1, chat } } });
function take() { const out = sent.splice(0); return out; }
const texts = (calls) => calls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text);
const last = (calls) => texts(calls).at(-1);
let passed = 0;
async function step(name, fn) { await fn(); passed++; console.log('✓', name); }

try {
  await step('status page', async () => {
    const r = await mf.dispatchFetch('https://x.workers.dev/');
    assert.equal(r.status, 200);
    assert.match(await r.text(), /running/);
  });

  await step('/setup sets webhook with secret + commands', async () => {
    const r = await mf.dispatchFetch('https://paper-trojan-bot.example.workers.dev/setup');
    assert.match(await r.text(), /@Bemmapaperbot/);
    const calls = take();
    const wh = calls.find((c) => c.method === 'setWebhook').body;
    assert.equal(wh.url, 'https://paper-trojan-bot.example.workers.dev/telegram');
    assert.equal(wh.secret_token, SECRET);
    assert.equal(wh.max_connections, 1);
    assert.equal(calls.find((c) => c.method === 'setMyCommands').body.commands.length, 10);
  });

  await step('wrong secret is rejected (403) and does nothing', async () => {
    const r = await post(msg('/start'), 'nope');
    assert.equal(r.status, 403);
    assert.equal(take().length, 0);
  });

  await step('/start shows wallet + 5-row menu', async () => {
    await post(msg('/start'));
    const c = take().filter((x) => x.method === 'sendMessage')[0];
    assert.match(c.body.text, /Balance: \*10\.000 SOL\* \(~\$2,000\.00\)/);
    assert.equal(c.body.reply_markup.inline_keyboard.length, 5);
  });

  await step('pasting a CA opens buy panel with quick amounts', async () => {
    await post(msg(CA));
    const c = take().filter((x) => x.method === 'sendMessage')[0];
    assert.match(c.body.text, /Buy \$BONK_X/);
    assert.equal(c.body.reply_markup.inline_keyboard[0][0].callback_data, 'buypanel_amt_0.02');
  });

  await step('tap 1 SOL buys; same update twice only buys once', async () => {
    const u = tap('buypanel_amt_1');
    await post(u);
    await post(u); // Telegram retry
    const t = texts(take());
    assert.equal(t.filter((x) => x.includes('Paper buy filled')).length, 1);
    assert.match(t[0], /Spent: 1\.000 SOL \(\$200\.00\)/);
  });

  await step('custom amount flow buys 0.5 SOL', async () => {
    await post(tap('buypanel_custom'));
    assert.match(last(take()), /How much paper SOL/);
    await post(msg('0.5'));
    assert.match(last(take()), /Spent: 0\.500 SOL/);
  });

  await step('buying more than balance is refused', async () => {
    await post(msg(`/buy ${CA} 50`));
    assert.match(last(take()), /Not enough paper SOL/);
  });

  await step('/positions sends header + cards with sell buttons', async () => {
    price = 0.000002; // token doubled
    const calls = take(); void calls;
    await post(msg('/positions'));
    const out = take().filter((x) => x.method === 'sendMessage');
    assert.match(out[0].body.text, /Open Positions \(2\)/);
    assert.match(out[1].body.text, /PnL: \+1\.000 SOL \(\$200\.00\) — \+100\.0%/);
    const kb = out[1].body.reply_markup.inline_keyboard;
    assert.equal(kb[0][1].text, '🔄 Refresh');
    assert.equal(kb[3][1].text, '💰 Custom SOL amount');
  });

  let posId;
  await step('sell 50% via button', async () => {
    await post(tap('menu_sell'));
    const picker = take().find((x) => x.method === 'sendMessage').body.reply_markup.inline_keyboard;
    posId = picker[0][0].callback_data.replace('sell_pick_', '');
    await post(tap(`sell_pct_${posId}_50`));
    assert.match(last(take()), /Paper sell filled — 50\.0% of \$BONK_X[\s\S]*Returned: 1\.000 SOL[\s\S]*\+0\.500 SOL/);
  });

  await step('custom SOL sell, and too-large SOL sell refused', async () => {
    await post(tap(`sell_custom_sol_${posId}`));
    take();
    await post(msg('5'));
    assert.match(last(take()), /only worth 1\.000 SOL/);
    await post(tap(`sell_custom_sol_${posId}`));
    take();
    await post(msg('0.25'));
    assert.match(last(take()), /25\.0% of \$BONK_X/);
  });

  await step('custom % sells the rest and closes the position', async () => {
    await post(tap(`sell_custom_pct_${posId}`));
    take();
    await post(msg('100'));
    assert.match(last(take()), /100\.0% of/);
    await post(tap(`sell_pct_${posId}_100`)); // already closed
    assert.match(last(take()), /Position not found/);
  });

  await step('PnL card is a valid PNG photo', async () => {
    await post(tap('menu_pnlcard'));
    const p = take().find((x) => x.method === 'sendPhoto');
    assert.ok(p, 'sendPhoto called');
    assert.deepEqual([...p.body.photo.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.match(p.body.caption, /\$BONK_X — \+100\.0% \(paper trade\)/);
  });

  await step('/history, /stats, watchlist', async () => {
    await post(msg('/history'));
    assert.match(last(take()), /Total trades:\* 3/);
    await post(msg('/stats'));
    assert.match(last(take()), /Day 1[\s\S]*Win rate:\* 100\.0% across 3 trades/);
    await post(msg(`/watch ${CA2}`));
    take();
    await post(tap('menu_watchlist'));
    assert.match(last(take()), new RegExp(CA2));
  });

  await step('Markdown failure falls back to plain text', async () => {
    failMarkdownOnce = true;
    await post(msg('/start'));
    const c = take().filter((x) => x.method === 'sendMessage');
    assert.equal(c.length, 1);
    assert.equal(c[0].body.parse_mode, undefined);
  });

  await step('/sell by symbol with %, /buy with amount', async () => {
    await post(msg(`/buy ${CA2} 0.1`));
    assert.match(last(take()), /\$WIF/);
    await post(msg('/sell wif 100'));
    assert.match(last(take()), /100\.0% of \$WIF/);
  });

  await step('data survives a restart (stored in SQLite)', async () => {
    await mf.setOptions(options());
    await post(msg('/history'));
    assert.match(last(take()), /Total trades:\* 4/);
  });

  await step('/reset', async () => {
    await post(tap('menu_reset'));
    assert.match(last(take()), /reset to 10 SOL/);
    await post(msg('/start'));
    assert.match(last(take()), /Balance: \*10\.000 SOL\*/);
  });

  console.log(`\nAll ${passed} checks passed.`);
} finally {
  await mf.dispose();
}
