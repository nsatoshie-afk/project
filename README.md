# Paper Trojan on Cloudflare (free plan)

Your paper-trading Telegram bot, rebuilt to run 24/7 on Cloudflare Workers'
free plan. No card, no server to keep alive. Same menus, buttons and
messages as the Railway version (v3: buy panel, Buy More, custom % and SOL
sells, USD values, PnL cards, daily stats).

What changed under the hood:
- Telegram now pushes updates to the bot (a webhook) instead of the bot polling.
- Wallets, positions and history are saved in Cloudflare's built-in storage
  (a Durable Object with SQLite), so they survive restarts and redeploys.
- The PnL card is drawn by the bot's own code (no `canvas` package needed).
- Your bot token is a Cloudflare secret. It is never in the code or the repo.

The old Railway data is gone, so every wallet starts fresh at 10 SOL.

---

## Set it up from your phone

You need: a free Cloudflare account, your GitHub account, and your bot
token from @BotFather (`/mybots` → your bot → API Token).

1. Open **dash.cloudflare.com** and sign up (free). If it asks you to pick a
   workers.dev subdomain, pick any name.
2. Go to **Workers & Pages** → **Create** → **Import a repository**
   (it may say **Create application** → **GitHub**).
3. Tap **Connect GitHub**, sign in, and let Cloudflare see the repo with the bot.
4. Pick the repo. Keep the project name **paper-trojan-bot**.
   - If the bot is on a branch of another repo, set **Git branch** (or
     Production branch) to that branch. If the screen doesn't show it,
     deploy anyway; then go to **Settings → Build**, set the branch, and
     tap **Retry build** under Deployments.
5. Tap **Save and Deploy** (or **Deploy**). Wait for "Success".
6. In the Worker, go to **Settings → Variables and Secrets → Add**.
   Type: **Secret**. Name: `BOT_TOKEN`. Value: your bot token. Tap **Deploy**.
7. Open your Worker's address with `/setup` on the end, e.g.
   `https://paper-trojan-bot.YOURNAME.workers.dev/setup`.
   You should see **✅ All set**.
8. In Telegram, send `/start` to your bot.

If you ever change the token in BotFather, update the `BOT_TOKEN` secret
and open `/setup` again.

---

## Or set it up from a Windows PC

Use **Command Prompt** (not PowerShell). Needs Node.js installed.

1. Unzip `paper-trojan-bot.zip`.
2. Open the unzipped `paper-trojan-bot` folder, click the address bar,
   type `cmd` and press Enter.
3. Run: `npm.cmd install`
4. Run: `npx.cmd wrangler login` and tap **Allow** in the browser.
5. Run: `npx.cmd wrangler deploy`
   It prints your address, like `https://paper-trojan-bot.YOURNAME.workers.dev`.
6. Run: `npx.cmd wrangler secret put BOT_TOKEN`
   Paste your bot token when it asks, then press Enter.
7. Open your address with `/setup` on the end in a browser. You should see **✅ All set**.
8. In Telegram, send `/start` to your bot.

---

## BotFather command list (optional, `/setup` sets this too)

```
start - Show wallet and menu
buy - Buy a token
sell - Sell a position
positions - View open positions
history - View closed trades
stats - Daily PnL and streaks
watch - Add token to watchlist
watchlist - View watchlist
pnlcard - Generate PnL card image
reset - Reset demo wallet to 10 SOL
```

## Files

- `src/index.js`: the front door. Checks each update really comes from
  Telegram (secret header), serves `/setup`.
- `src/bot.js`: all bot logic and storage (Durable Object `PaperBot`).
- `src/dexscreener.js`: live prices from DexScreener (free, no key).
- `src/pnlcard.js`, `src/png.js`, `src/glyphs.js`: the PnL card image.
- `src/stats.js`, `src/format.js`: daily stats and number formatting.
- `test/run.mjs`: local end-to-end test (`npm test`) with Telegram and
  DexScreener faked.

## Notes

- Free plan limits are far above what one person's trading uses.
- `/positions` shows up to 20 cards per tap (to stay inside the free
  plan's per-request limits). `/sell` still lists every position.
- `/setrisk` was mentioned in the old buy message but never existed, so
  that line is gone.
- Fixed from the old version: a sell on a position that was already
  closed no longer adds SOL, and a double tap can't sell twice.
- Fonts: Inter, SIL Open Font License 1.1.



