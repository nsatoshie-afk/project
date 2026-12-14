// index.js — the Worker in front. It checks that a request really comes
// from Telegram, then hands the update to the PaperBot Durable Object.
//
//   GET  /        -> status page
//   GET  /setup   -> points Telegram at this Worker (open once after deploy)
//   POST /telegram -> Telegram webhook

import { Telegram } from './telegram.js';
export { PaperBot } from './bot.js';

const COMMANDS = [
  ['start', 'Show wallet and menu'],
  ['buy', 'Buy a token'],
  ['sell', 'Sell a position'],
  ['positions', 'View open positions'],
  ['history', 'View closed trades'],
  ['stats', 'Daily PnL and streaks'],
  ['watch', 'Add token to watchlist'],
  ['watchlist', 'View watchlist'],
  ['pnlcard', 'Generate PnL card image'],
  ['reset', 'Reset demo wallet to 10 SOL'],
];

// The webhook secret is derived from the bot token, so there's only one
// secret to set. Telegram sends it back in a header on every update.
async function webhookSecret(token) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`paper-trojan-webhook:${token}`));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const page = (body, status = 200) =>
  new Response(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<body style="font:18px/1.5 system-ui,sans-serif;padding:24px;max-width:640px">${body}</body>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8' } }
  );

async function setup(request, env) {
  const tg = new Telegram(env.BOT_TOKEN);
  let me;
  try {
    me = await tg.call('getMe', {});
  } catch (e) {
    return page(`❌ Telegram didn't accept the BOT_TOKEN secret. Check it in Settings → Variables and Secrets, then open this page again.`, 400);
  }
  const url = new URL('/telegram', request.url).toString();
  await tg.call('setWebhook', {
    url,
    secret_token: await webhookSecret(env.BOT_TOKEN),
    allowed_updates: ['message', 'callback_query'],
    max_connections: 1,
    drop_pending_updates: true,
  });
  await tg.call('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
  return page(`✅ All set. <b>@${me.username}</b> now runs here, 24/7.<br><br>Open Telegram and send /start to your bot.`);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (!env.BOT_TOKEN) {
      return page('⚠️ The BOT_TOKEN secret isn\'t set yet. Add it in Settings → Variables and Secrets, then open /setup.', 500);
    }

    if (pathname === '/telegram' && request.method === 'POST') {
      const got = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
      if (!timingSafeEqual(got, await webhookSecret(env.BOT_TOKEN))) return new Response('forbidden', { status: 403 });
      const stub = env.BOT.get(env.BOT.idFromName('bot'));
      await stub.fetch('https://bot/update', { method: 'POST', body: await request.text() });
      return new Response('ok');
    }

    if (pathname === '/setup' && request.method === 'GET') return setup(request, env);

    if (pathname === '/') return page('🐴 Paper Trojan is running. After a new deploy, open <a href="/setup">/setup</a> once.');

    return new Response('not found', { status: 404 });
  },
};
