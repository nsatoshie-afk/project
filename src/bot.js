// bot.js — Paper Trojan as a Durable Object. All bot logic and storage live
// here: one object holds every user's paper wallet in its built-in SQLite
// storage (free plan), and it handles one Telegram update per request.
// Same menus, buttons and messages as the Railway version.

import { DurableObject } from 'cloudflare:workers';
import { Telegram } from './telegram.js';
import { getTokenData, getManyTokenData, getSolPriceUsd } from './dexscreener.js';
import { generatePnlCard } from './pnlcard.js';
import { buildEquityCurve, currentStreak } from './stats.js';
import { STARTING_BALANCE, fmt, fmtUsd, mcapLabel, holdTimeLabel, sign } from './format.js';

const QUICK_BUY_AMOUNTS = [0.02, 0.05, 0.1, 0.25, 0.5, 1];
const SOLANA_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_POSITION_CARDS = 20; // keeps one tap under the free plan's request limits
const RECENT_UPDATES = 300;

const newUser = () => ({
  solBalance: STARTING_BALANCE,
  startingBalance: STARTING_BALANCE,
  positions: [],
  history: [],
  watchlist: [],
});

// ---------- keyboards ----------

function mainMenuKeyboard() {
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: 'Buy', callback_data: 'menu_buy' }, { text: 'Sell', callback_data: 'menu_sell' }],
        [{ text: 'Positions', callback_data: 'menu_positions' }, { text: 'Watchlist', callback_data: 'menu_watchlist' }],
        [{ text: 'PnL Card', callback_data: 'menu_pnlcard' }, { text: 'History', callback_data: 'menu_history' }],
        [{ text: '📅 Daily Stats', callback_data: 'menu_stats' }],
        [{ text: 'Reset Demo Wallet', callback_data: 'menu_reset' }, { text: '🔄 Refresh', callback_data: 'menu_refresh' }],
      ],
    },
  };
}

function buyPanelKeyboard() {
  const rows = [];
  for (let i = 0; i < QUICK_BUY_AMOUNTS.length; i += 3) {
    rows.push(QUICK_BUY_AMOUNTS.slice(i, i + 3).map((amt) => ({ text: `${amt} SOL`, callback_data: `buypanel_amt_${amt}` })));
  }
  rows.push([{ text: '✏️ Custom amount', callback_data: 'buypanel_custom' }]);
  rows.push([{ text: '🔄 Refresh', callback_data: 'buypanel_refresh' }, { text: '← Back', callback_data: 'menu_refresh' }]);
  return { reply_markup: { inline_keyboard: rows } };
}

function sellOptionsKeyboard(posId) {
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: '25%', callback_data: `sell_pct_${posId}_25` }, { text: '50%', callback_data: `sell_pct_${posId}_50` }],
        [{ text: '75%', callback_data: `sell_pct_${posId}_75` }, { text: '100%', callback_data: `sell_pct_${posId}_100` }],
        [
          { text: '✏️ Custom %', callback_data: `sell_custom_pct_${posId}` },
          { text: '💰 Custom SOL amount', callback_data: `sell_custom_sol_${posId}` },
        ],
      ],
    },
  };
}

const MD = { parse_mode: 'Markdown' };

export class PaperBot extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.tg = new Telegram(env.BOT_TOKEN);
  }

  // ---------- storage ----------

  async getUser(userId) {
    return (await this.ctx.storage.get(`user:${userId}`)) || newUser();
  }
  async updateUser(userId, fn) {
    const u = await this.getUser(userId);
    const result = fn(u);
    await this.ctx.storage.put(`user:${userId}`, u);
    return result;
  }
  // Per-chat state: pending prompt, current buy-panel CA, last closed trade.
  async getChat(chatId) {
    return (await this.ctx.storage.get(`chat:${chatId}`)) || {};
  }
  async updateChat(chatId, fn) {
    const c = await this.getChat(chatId);
    fn(c);
    await this.ctx.storage.put(`chat:${chatId}`, c);
  }
  setPending(chatId, pending) {
    return this.updateChat(chatId, (c) => {
      if (pending) c.pending = pending;
      else delete c.pending;
    });
  }

  // Telegram re-sends an update if it doesn't get a quick 200; remember the
  // recent ones so a retry never buys or sells twice.
  async seenBefore(updateId) {
    const recent = (await this.ctx.storage.get('recentUpdates')) || [];
    if (recent.includes(updateId)) return true;
    recent.push(updateId);
    if (recent.length > RECENT_UPDATES) recent.splice(0, recent.length - RECENT_UPDATES);
    await this.ctx.storage.put('recentUpdates', recent);
    return false;
  }

  send(chatId, text, opts) {
    return this.tg.sendMessage(chatId, text, opts);
  }

  // ---------- entry point (called by the Worker with one Telegram update) ----------

  async fetch(request) {
    const update = await request.json();
    if (typeof update.update_id === 'number' && (await this.seenBefore(update.update_id))) {
      return new Response('duplicate');
    }
    try {
      if (update.callback_query) await this.onCallback(update.callback_query);
      else if (update.message) await this.onMessage(update.message);
    } catch (e) {
      console.error('update failed', e && e.stack ? e.stack : e);
    }
    return new Response('ok');
  }

  // ---------- screens ----------

  async sendWalletHome(chatId, userId) {
    const user = await this.getUser(userId);
    const solPrice = await getSolPriceUsd();
    const text =
      `🐴 *Paper Trojan* — Demo Trading (no real funds)\n\n` +
      `Balance: *${fmt(user.solBalance)} SOL* (~$${fmt(user.solBalance * solPrice, 2)})\n` +
      `Open positions: ${user.positions.length}\n` +
      `Started with: ${STARTING_BALANCE} SOL\n\n` +
      `Paste a token contract address any time to trade it, or use the menu below.`;
    return this.send(chatId, text, { ...MD, ...mainMenuKeyboard() });
  }

  async showBuyPanel(chatId, userId, ca) {
    let data;
    try {
      data = await getTokenData(ca);
    } catch (e) {
      return this.send(chatId, `⚠️ Couldn't fetch token data: ${e.message}`);
    }
    if (!data) {
      return this.send(chatId, '⚠️ No pair found for that address on DexScreener. Check the contract address.');
    }
    await this.updateChat(chatId, (c) => {
      c.buyCa = ca;
    });
    const user = await this.getUser(userId);
    const text =
      `*Buy $${data.symbol}* — ${data.name}\n` +
      `\`${ca}\`\n\n` +
      `Price: $${data.priceUsd < 0.01 ? data.priceUsd.toExponential(2) : fmt(data.priceUsd, 4)}\n` +
      `Liquidity: ${mcapLabel(data.liquidityUsd)}  |  MC: ${mcapLabel(data.marketCap)}\n` +
      `24h Volume: ${mcapLabel(data.volume24h)}\n\n` +
      `Paper balance: *${fmt(user.solBalance)} SOL*\n\n` +
      `Tap an amount to buy instantly (paper funds):`;
    return this.send(chatId, text, { ...MD, ...buyPanelKeyboard() });
  }

  async positionCardText(position, data) {
    const currentValue = position.tokenAmount * data.priceNative;
    const pnlSol = currentValue - position.solSpent;
    const pnlPct = position.solSpent > 0 ? (pnlSol / position.solSpent) * 100 : 0;
    const solPrice = await getSolPriceUsd();
    return (
      `${pnlSol >= 0 ? '🟢' : '🔴'} *$${position.symbol}*\n` +
      `Entry MC: ${mcapLabel(position.entryMcap)} → Now: ${mcapLabel(data.marketCap)}\n` +
      `Spent: ${fmt(position.solSpent)} SOL (${fmtUsd(position.solSpent * solPrice)}) | ` +
      `Value: ${fmt(currentValue)} SOL (${fmtUsd(currentValue * solPrice)})\n` +
      `PnL: ${sign(pnlSol)}${fmt(pnlSol)} SOL (${fmtUsd(pnlSol * solPrice)}) — ${sign(pnlPct)}${fmt(pnlPct, 1)}%`
    );
  }

  async sendPositionCard(chatId, position, data) {
    if (data === undefined) {
      try {
        data = await getTokenData(position.ca);
      } catch (e) {
        data = null;
      }
    }
    if (!data) return this.send(chatId, `$${position.symbol} — ⚠️ price unavailable right now.`);
    const keyboard = {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🟢 Buy More', callback_data: `buymore_${position.id}` },
            { text: '🔄 Refresh', callback_data: `posrefresh_${position.id}` },
          ],
          ...sellOptionsKeyboard(position.id).reply_markup.inline_keyboard,
        ],
      },
    };
    return this.send(chatId, await this.positionCardText(position, data), { ...MD, ...keyboard });
  }

  async sendAllPositionCards(chatId, userId) {
    const user = await this.getUser(userId);
    if (user.positions.length === 0) {
      return this.send(chatId, 'No open positions. Paste a contract address to buy.');
    }
    const shown = user.positions.slice(0, MAX_POSITION_CARDS);
    await this.send(chatId, `*📊 Open Positions (${user.positions.length})*`, MD);
    await getSolPriceUsd();
    const prices = await getManyTokenData(shown.map((p) => p.ca));
    for (const p of shown) await this.sendPositionCard(chatId, p, prices.get(p.ca) || null);
    if (user.positions.length > shown.length) {
      await this.send(chatId, `Showing ${shown.length} of ${user.positions.length}. Use /sell to pick any position.`);
    }
  }

  sendSellPicker(chatId, user) {
    if (user.positions.length === 0) return this.send(chatId, 'No open positions to sell.');
    const keyboard = user.positions.map((p) => [{ text: `$${p.symbol}`, callback_data: `sell_pick_${p.id}` }]);
    return this.send(chatId, 'Pick a position to sell:', { reply_markup: { inline_keyboard: keyboard } });
  }

  historyText(user, withSummary) {
    const recent = user.history.slice(-10).reverse();
    let text = '*📜 Recent Closed Trades*\n\n';
    for (const h of recent) {
      text += `${h.pnlSol >= 0 ? '🟢' : '🔴'} $${h.symbol}: ${sign(h.pnlSol)}${fmt(h.pnlSol)} SOL`;
      text += withSummary ? ` (${sign(h.pnlPct)}${fmt(h.pnlPct, 1)}%)\n` : '\n';
    }
    if (withSummary) {
      const wins = user.history.filter((h) => h.pnlSol >= 0).length;
      text += `\n*Total trades:* ${user.history.length}  |  *Win rate:* ${fmt((wins / user.history.length) * 100, 1)}%`;
    }
    return text;
  }

  buildStatsText(user) {
    if (user.history.length === 0) return 'No closed trades yet — nothing to report. Close a position first.';
    const curve = buildEquityCurve(user.history, user.startingBalance);
    const streak = currentStreak(user.history);
    let text = '*📅 Daily Trading Journal*\n\n';
    curve.forEach((d, i) => {
      text +=
        `*Day ${i + 1}* (${d.dayLabel}) — ${d.trades} trade${d.trades > 1 ? 's' : ''}, ${d.wins}W/${d.losses}L\n` +
        `  ${d.pnlSol >= 0 ? '🟢' : '🔴'} ${sign(d.pnlSol)}${fmt(d.pnlSol)} SOL day  |  ` +
        `Wallet: ${fmt(d.walletAfter)} SOL (${sign(d.pctFromStart)}${fmt(d.pctFromStart, 1)}% since day 1)\n\n`;
    });
    const streakEmoji = streak.type === 'win' ? '🔥' : streak.type === 'loss' ? '⚠️' : '';
    const streakLabel =
      streak.type === 'none' ? 'No streak yet' : `${streak.count} ${streak.type}${streak.count > 1 ? 's' : ''} in a row`;
    const totalPnl = user.history.reduce((s, h) => s + h.pnlSol, 0);
    const totalPct = (totalPnl / user.startingBalance) * 100;
    const winRate = (user.history.filter((h) => h.pnlSol >= 0).length / user.history.length) * 100;
    text +=
      `━━━━━━━━━━━━━━\n` +
      `*Current streak:* ${streakEmoji} ${streakLabel}\n` +
      `*Total:* ${sign(totalPnl)}${fmt(totalPnl)} SOL (${sign(totalPct)}${fmt(totalPct, 1)}% overall)\n` +
      `*Win rate:* ${fmt(winRate, 1)}% across ${user.history.length} trades`;
    return text;
  }

  async sendPnlCard(chatId, noTradeText) {
    const { lastTrade } = await this.getChat(chatId);
    if (!lastTrade) return this.send(chatId, noTradeText);
    const png = await generatePnlCard(lastTrade);
    return this.tg.sendPhoto(
      chatId,
      png,
      `$${lastTrade.symbol} — ${sign(lastTrade.pnlSol)}${fmt(lastTrade.pnlPct, 1)}% (paper trade)`
    );
  }

  async resetWallet(chatId, userId) {
    await this.updateUser(userId, (u) => {
      u.solBalance = STARTING_BALANCE;
      u.positions = [];
      u.history = [];
      u.watchlist = [];
    });
    return this.send(chatId, `🔄 Demo wallet reset to ${STARTING_BALANCE} SOL.`);
  }

  async sendWatchlist(chatId, userId) {
    const user = await this.getUser(userId);
    if (user.watchlist.length === 0) return this.send(chatId, 'Watchlist empty. /watch <contract address> to add one.');
    return this.send(chatId, `⭐ Watchlist:\n${user.watchlist.join('\n')}`);
  }

  // ---------- trading ----------

  async executeBuy(chatId, userId, ca, solAmount) {
    if (!(solAmount > 0)) return this.send(chatId, '⚠️ Enter an amount greater than 0.');
    const before = await this.getUser(userId);
    if (solAmount > before.solBalance + 1e-9) {
      return this.send(chatId, `⚠️ Not enough paper SOL. Balance: ${fmt(before.solBalance)} SOL.`);
    }
    let data;
    try {
      data = await getTokenData(ca);
    } catch (e) {
      return this.send(chatId, `⚠️ Couldn't fetch token data: ${e.message}`);
    }
    if (!data) {
      return this.send(chatId, '⚠️ No pair found for that address on DexScreener. Check the contract address.');
    }
    const ok = await this.updateUser(userId, (u) => {
      if (solAmount > u.solBalance + 1e-9) return false; // balance changed meanwhile
      u.solBalance = Math.max(0, u.solBalance - solAmount);
      u.positions.push({
        id: `${Date.now()}`,
        ca,
        symbol: data.symbol,
        name: data.name,
        entryPrice: data.priceNative,
        entryMcap: data.marketCap,
        solSpent: solAmount,
        tokenAmount: solAmount / data.priceNative,
        stopLoss: null,
        takeProfit: null,
        openedAt: Date.now(),
      });
      return true;
    });
    if (!ok) return this.send(chatId, '⚠️ Not enough paper SOL.');
    return this.send(
      chatId,
      `✅ *Paper buy filled*\n\n` +
        `Token: $${data.symbol} (${data.name})\n` +
        `Spent: ${fmt(solAmount)} SOL (${fmtUsd(solAmount * (await getSolPriceUsd()))})\n` +
        `Entry MC: ${mcapLabel(data.marketCap)}\n` +
        `Liquidity: ${mcapLabel(data.liquidityUsd)}\n` +
        `24h Volume: ${mcapLabel(data.volume24h)}`,
      MD
    );
  }

  /** opts is { pct } or { solAmount }. Saves the trade as this chat's last trade (for the PnL card). */
  async executeSell(chatId, userId, posId, opts) {
    const current = (await this.getUser(userId)).positions.find((p) => p.id === posId);
    if (!current) return this.send(chatId, 'Position not found (already closed?).');
    let data;
    try {
      data = await getTokenData(current.ca);
    } catch (e) {
      return this.send(chatId, `⚠️ Couldn't fetch live price: ${e.message}`);
    }
    if (!data) return this.send(chatId, '⚠️ Could not fetch current price for this token.');

    // Re-read inside the update so a double tap can't sell the same tokens twice.
    const result = await this.updateUser(userId, (u) => {
      const pos = u.positions.find((p) => p.id === posId);
      if (!pos) return { error: 'Position not found (already closed?).' };
      const currentValue = pos.tokenAmount * data.priceNative;
      let pct;
      if (opts.solAmount != null) {
        if (opts.solAmount > currentValue) {
          return {
            error: `⚠️ Position is only worth ${fmt(currentValue)} SOL right now — can't sell ${fmt(opts.solAmount)} SOL of it.`,
          };
        }
        pct = (opts.solAmount / currentValue) * 100;
      } else {
        pct = opts.pct;
      }
      const full = pct >= 99.999;
      const sellTokenAmount = full ? pos.tokenAmount : pos.tokenAmount * (pct / 100);
      const solReturned = sellTokenAmount * data.priceNative;
      const proportionalSpent = full ? pos.solSpent : pos.solSpent * (pct / 100);
      const pnlSol = solReturned - proportionalSpent;
      const pnlPct = proportionalSpent > 0 ? (pnlSol / proportionalSpent) * 100 : 0;

      u.solBalance += solReturned;
      if (full) u.positions = u.positions.filter((p) => p.id !== posId);
      else {
        pos.tokenAmount -= sellTokenAmount;
        pos.solSpent -= proportionalSpent;
      }
      const now = Date.now();
      u.history.push({
        id: `${now}`,
        ca: pos.ca,
        symbol: pos.symbol,
        name: pos.name,
        entryPrice: pos.entryPrice,
        exitPrice: data.priceNative,
        entryMcap: pos.entryMcap,
        exitMcap: data.marketCap,
        solSpent: proportionalSpent,
        solReturned,
        pnlSol,
        pnlPct,
        pctSold: pct,
        openedAt: pos.openedAt,
        closedAt: now,
      });
      return {
        pct,
        trade: {
          symbol: pos.symbol,
          name: pos.name,
          entryPrice: pos.entryPrice,
          exitPrice: data.priceNative,
          entryLabel: mcapLabel(pos.entryMcap),
          exitLabel: mcapLabel(data.marketCap),
          solSpent: proportionalSpent,
          solReturned,
          pnlSol,
          pnlPct,
          holdTimeLabel: holdTimeLabel(pos.openedAt, now),
        },
      };
    });
    if (result.error) return this.send(chatId, result.error);

    const { trade, pct } = result;
    await this.updateChat(chatId, (c) => {
      c.lastTrade = trade;
    });
    const solPrice = await getSolPriceUsd();
    return this.send(
      chatId,
      `${trade.pnlSol >= 0 ? '🟢' : '🔴'} *Paper sell filled — ${fmt(pct, 1)}% of $${trade.symbol}*\n\n` +
        `Returned: ${fmt(trade.solReturned)} SOL (${fmtUsd(trade.solReturned * solPrice)})\n` +
        `PnL: ${sign(trade.pnlSol)}${fmt(trade.pnlSol)} SOL (${fmtUsd(trade.pnlSol * solPrice)}) — ${sign(trade.pnlPct)}${fmt(trade.pnlPct, 1)}%`,
      MD
    );
  }

  // ---------- commands and free text ----------

  async onMessage(msg) {
    if (!msg.text || !msg.from) return;
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const text = msg.text.trim();

    if (text.startsWith('/')) {
      const [rawCmd, ...args] = text.split(/\s+/);
      const cmd = rawCmd.slice(1).split('@')[0].toLowerCase();
      return this.onCommand(chatId, userId, cmd, args);
    }

    const { pending } = await this.getChat(chatId);

    if (pending && (pending.type === 'awaiting_buy_ca' || pending.type === 'awaiting_buy_ca_for_panel')) {
      if (!SOLANA_ADDR_RE.test(text)) {
        return this.send(chatId, "⚠️ That doesn't look like a valid Solana address. Try again.");
      }
      await this.setPending(chatId, null);
      return this.showBuyPanel(chatId, userId, text);
    }

    if (pending && pending.type === 'awaiting_buy_amount') {
      const amount = parseFloat(text);
      if (isNaN(amount) || amount <= 0) return this.send(chatId, '⚠️ Enter a number greater than 0.');
      await this.setPending(chatId, null);
      return this.executeBuy(chatId, userId, pending.ca, amount);
    }

    if (pending && pending.type === 'awaiting_sell_custom_pct') {
      const pct = parseFloat(text);
      if (isNaN(pct) || pct <= 0 || pct > 100) return this.send(chatId, '⚠️ Enter a percentage between 0 and 100.');
      await this.setPending(chatId, null);
      return this.executeSell(chatId, userId, pending.posId, { pct });
    }

    if (pending && pending.type === 'awaiting_sell_custom_sol') {
      const solAmount = parseFloat(text);
      if (isNaN(solAmount) || solAmount <= 0) return this.send(chatId, '⚠️ Enter a SOL amount greater than 0.');
      await this.setPending(chatId, null);
      return this.executeSell(chatId, userId, pending.posId, { solAmount });
    }

    if (SOLANA_ADDR_RE.test(text)) return this.showBuyPanel(chatId, userId, text);
  }

  async onCommand(chatId, userId, cmd, args) {
    switch (cmd) {
      case 'start':
        return this.sendWalletHome(chatId, userId);
      case 'positions':
        return this.sendAllPositionCards(chatId, userId);
      case 'history': {
        const user = await this.getUser(userId);
        if (user.history.length === 0) return this.send(chatId, 'No closed trades yet.');
        return this.send(chatId, this.historyText(user, true), MD);
      }
      case 'stats':
        return this.send(chatId, this.buildStatsText(await this.getUser(userId)), MD);
      case 'reset':
        return this.resetWallet(chatId, userId);
      case 'buy': {
        const ca = args[0];
        const amount = args[1] && /^[\d.]+$/.test(args[1]) ? parseFloat(args[1]) : null;
        if (!ca) {
          await this.setPending(chatId, { type: 'awaiting_buy_ca' });
          return this.send(chatId, '📥 Paste the token contract address to buy:');
        }
        if (!amount) return this.showBuyPanel(chatId, userId, ca);
        return this.executeBuy(chatId, userId, ca, amount);
      }
      case 'sell': {
        const symbol = args[0];
        const pct = args[1] && /^\d+$/.test(args[1]) ? parseInt(args[1], 10) : 100;
        const user = await this.getUser(userId);
        if (!symbol) return this.sendSellPicker(chatId, user);
        const clean = symbol.replace(/^\$/, '').toLowerCase();
        const position = user.positions.find((p) => String(p.symbol).toLowerCase() === clean);
        if (!position) return this.send(chatId, `No open position found for $${symbol}.`);
        if (!(pct > 0 && pct <= 100)) return this.send(chatId, '⚠️ Enter a percentage between 0 and 100.');
        return this.executeSell(chatId, userId, position.id, { pct });
      }
      case 'pnlcard':
        return this.sendPnlCard(chatId, 'No recent closed trade to render. Close a position with /sell first.');
      case 'watchlist':
        return this.sendWatchlist(chatId, userId);
      case 'watch': {
        const ca = args[0];
        if (!ca) return this.send(chatId, 'Usage: /watch <contract address>');
        await this.updateUser(userId, (u) => {
          if (!u.watchlist.includes(ca)) u.watchlist.push(ca);
        });
        return this.send(chatId, `⭐ Added to watchlist: ${ca}`);
      }
      default:
        return undefined; // unknown commands are ignored, like before
    }
  }

  // ---------- buttons ----------

  async onCallback(query) {
    await this.tg.answerCallbackQuery(query.id);
    if (!query.message || !query.from) return;
    const chatId = query.message.chat.id;
    const userId = query.from.id;
    const data = query.data || '';

    if (data === 'menu_buy') {
      await this.setPending(chatId, { type: 'awaiting_buy_ca_for_panel' });
      return this.send(chatId, '📥 Paste the token contract address to buy:');
    }
    if (data === 'menu_sell') return this.sendSellPicker(chatId, await this.getUser(userId));
    if (data === 'menu_positions') return this.sendAllPositionCards(chatId, userId);
    if (data === 'menu_watchlist') return this.sendWatchlist(chatId, userId);
    if (data === 'menu_pnlcard') return this.sendPnlCard(chatId, 'No recent closed trade to render. Sell a position first.');
    if (data === 'menu_history') {
      const user = await this.getUser(userId);
      if (user.history.length === 0) return this.send(chatId, 'No closed trades yet.');
      return this.send(chatId, this.historyText(user, false), MD);
    }
    if (data === 'menu_stats') return this.send(chatId, this.buildStatsText(await this.getUser(userId)), MD);
    if (data === 'menu_reset') return this.resetWallet(chatId, userId);
    if (data === 'menu_refresh') return this.sendWalletHome(chatId, userId);

    if (data === 'buypanel_refresh' || data === 'buypanel_custom' || data.startsWith('buypanel_amt_')) {
      const { buyCa } = await this.getChat(chatId);
      if (!buyCa) return this.send(chatId, 'No active buy panel. Paste a contract address again.');
      if (data === 'buypanel_refresh') return this.showBuyPanel(chatId, userId, buyCa);
      if (data === 'buypanel_custom') {
        await this.setPending(chatId, { type: 'awaiting_buy_amount', ca: buyCa });
        return this.send(chatId, 'How much paper SOL to spend?');
      }
      return this.executeBuy(chatId, userId, buyCa, parseFloat(data.replace('buypanel_amt_', '')));
    }

    const findPos = async (posId) => (await this.getUser(userId)).positions.find((p) => p.id === posId);

    if (data.startsWith('buymore_')) {
      const position = await findPos(data.replace('buymore_', ''));
      if (!position) return this.send(chatId, 'Position not found (already closed?).');
      return this.showBuyPanel(chatId, userId, position.ca);
    }
    if (data.startsWith('sell_pick_')) {
      const posId = data.replace('sell_pick_', '');
      const position = await findPos(posId);
      if (!position) return this.send(chatId, 'Position not found (already closed?).');
      return this.send(chatId, `Sell how much of $${position.symbol}?`, sellOptionsKeyboard(posId));
    }
    if (data.startsWith('sell_pct_')) {
      const [posId, pctStr] = data.replace('sell_pct_', '').split('_');
      return this.executeSell(chatId, userId, posId, { pct: parseInt(pctStr, 10) });
    }
    if (data.startsWith('sell_custom_pct_')) {
      await this.setPending(chatId, { type: 'awaiting_sell_custom_pct', posId: data.replace('sell_custom_pct_', '') });
      return this.send(chatId, 'What % do you want to sell? (e.g. 40)');
    }
    if (data.startsWith('sell_custom_sol_')) {
      await this.setPending(chatId, { type: 'awaiting_sell_custom_sol', posId: data.replace('sell_custom_sol_', '') });
      return this.send(chatId, 'How much SOL worth do you want to sell? (e.g. 0.15)');
    }
    if (data.startsWith('posrefresh_')) {
      const position = await findPos(data.replace('posrefresh_', ''));
      if (!position) return this.send(chatId, 'Position not found (already closed?).');
      return this.sendPositionCard(chatId, position);
    }
  }
}
