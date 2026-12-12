# Before You Buy

**A plain-English safety check for Solana tokens, built for people who are new to crypto.**

Paste a token address and get a green, yellow or red call in seconds, with the reasons in everyday words: *"The creator can print more tokens"*, *"Only $3.1K in the pool, so selling will crash the price"*, *"Top 10 wallets hold 79%"*. Paste a wallet address, or connect Phantom or Solflare, and it scans every token you already hold.

- **Live app:** https://nsatoshie-afk.github.io/project/
- **Demo video (3 min):** _VIDEO_LINK_
- Track: **Long Tail: Consumer Apps with CoinGecko Data** (CoinGecko × Superteam, December 2026)

| Check any token | A brand-new launch | An established memecoin |
| --- | --- | --- |
| ![Home screen](docs/screenshots/home.png) | ![High risk: brand-new launch](docs/screenshots/new-launch-high-risk.png) | ![Be careful: BONK](docs/screenshots/bonk-be-careful.png) |

Screenshots are from the live site on real data (December 12, 2026).

## Why

Most people who lose money on Solana memecoins don't lose it to price swings. They lose it to things they could have checked in ten seconds: a creator who can still mint or freeze, a pool with $2K of liquidity, a token that's 40 minutes old, or ten wallets holding 80% of supply. The tools that show this today are built for traders and full of jargon. Before You Buy turns the same data into one call and a few sentences anyone can read, right before they hit swap.

## How to use it

1. Open the live app (or run it locally, below).
2. Paste a **token mint address** and press **Check**. You get:
   - a verdict: **High risk**, **Be careful**, or **No red flags found**
   - each red and yellow flag explained in one sentence
   - the numbers that matter: price, money in pools, 24h volume, age, holders, market cap
   - how much a **$100** and **$1,000** buy would move the price
   - buys vs sells in the last hour
3. Or paste a **wallet address** / press **Connect wallet** to scan up to 30 tokens you hold, sorted by value, each with its call. Tap any token for the full check.
4. Press **A brand-new launch** to check a token that just started trading on Solana.
5. **Copy share link** gives a link like `…/#<mint>` that opens the same check, so you can send it to a friend before they buy.

## How CoinGecko API is used

CoinGecko's onchain data drives every verdict. The app uses these endpoints (network `solana`):

| Endpoint | What we use it for |
|---|---|
| `GET /onchain/networks/solana/tokens/{address}/info` | Holder count and top-10 share, developer holding %, mint/freeze authority (fallback), honeypot flag, GeckoTerminal trust score (`gt_score`), verified status, launchpad bonding-curve status, socials |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Liquidity across pools, age of the oldest pool, 1h buys vs sells, 1h and 24h price change, 24h volume, price, market cap / FDV, price-impact estimate |
| `GET /onchain/networks/solana/tokens/multi/{addresses}` | One call to price and size the liquidity of up to 30 tokens in a wallet scan |
| `GET /onchain/networks/solana/new_pools` | The "brand-new launch" demo button |

Two ways it calls the API, and **no API key ever reaches the browser**:

- **Hosted (GitHub Pages):** the static site calls CoinGecko's [keyless public API](https://docs.coingecko.com/docs/keyless-public-api) (`api.geckoterminal.com/api/v2`, the same onchain data) directly. There is no key to leak.
- **Local server (`npm start`):** `server.js` proxies `/api/cg/onchain/...` to `api.coingecko.com` (Demo key) or `pro-api.coingecko.com` (Analyst/Pro key), adding the key header on the server. It only forwards an allow-list of Solana onchain paths, drops unknown query parameters, and caches responses for 60 seconds to save rate limit. Without a key it falls back to the keyless API.

Every screen that shows CoinGecko data carries "Data by CoinGecko API".

## How Solana is used

- **Onchain mint checks.** For every token, the app reads the mint account from Solana mainnet (`getAccountInfo`, `jsonParsed`) and checks **mint authority** and **freeze authority** itself rather than trusting a cached value.
- **Token-2022 traps.** It decodes Token-2022 extensions that most checkers miss: **permanent delegate** (someone can move tokens out of your wallet), **transfer fee** (a tax on every sell), **transfer hook** (custom code on each transfer), **non-transferable**, **default frozen accounts**, and **pausable** transfers.
- **Wallet connection and scan.** Connect Phantom or Solflare (or paste any address). The app reads every SPL Token and Token-2022 balance (`getTokenAccountsByOwner`), batch-reads all those mints (`getMultipleAccounts`), and joins them with CoinGecko prices and liquidity. Nothing is signed and no transaction is sent.

## How the verdict works

All logic lives in [`public/lib/verdict.js`](public/lib/verdict.js) and is covered by tests.

| Check | Red (High risk) | Yellow (Be careful) |
|---|---|---|
| Mint authority | still set | set, but token is CoinGecko-verified with $10M+ liquidity (e.g. USDC) |
| Freeze authority | still set | same exception as above |
| Token-2022 | permanent delegate, non-transferable, default frozen, transfer fee ≥ 5% | transfer hook, pausable, transfer fee under 5% |
| Honeypot | CoinGecko flags it | |
| Liquidity | under $5K, or no pool | under $50K, or no CoinGecko market (wallet scan) |
| Age | | under 24 hours, under 7 days |
| Top 10 holders | over 60% | over 35% |
| Creator holding | over 25% | over 10% |
| Holders | | fewer than 100 |
| Trading now | | 1h sells over 2× buys (20+ sells), price down 50% in 24h or 30% in 1h |
| CoinGecko signals | | trust score under 30, still on launchpad bonding curve, no website or socials |

Any red flag gives **High risk**; any yellow gives **Be careful**; otherwise **No red flags found**. Green never says "safe". Price impact uses a constant-product estimate on the largest pool, so it is labelled as rough.

## Setup (run it locally)

You need **Node.js 18 or newer**. There are **no dependencies** to install.

```bash
git clone https://github.com/nsatoshie-afk/project
cd project
cp .env.example .env      # optional: add a CoinGecko key here
npm start                 # opens on http://localhost:3000
```

`.env` options (see [`.env.example`](.env.example)):

| Variable | Meaning |
|---|---|
| `COINGECKO_API_KEY` | Optional. Your CoinGecko key. Without it the keyless public API is used (about 5 calls a minute). |
| `COINGECKO_PLAN` | `demo` for a free Demo key, `pro` for an Analyst/Lite/Pro key |
| `SOLANA_RPC_URL` | Optional. Your own RPC URL; defaults to `https://api.mainnet-beta.solana.com` |
| `PORT` | Defaults to `3000` |

Run the tests (no network needed):

```bash
npm test
```

The tests cover the verdict rules, Token-2022 parsing, wallet balance merging, and the server proxy (key added only upstream, never returned; path allow-list; read-only RPC methods; caching; path traversal).

To host it yourself, publish the `public/` folder as static files. The live demo serves `public/` from this repo's `gh-pages` branch on GitHub Pages.

## Project structure

```
public/            the web app (plain HTML, CSS and ES modules, no build step)
  app.js           UI
  lib/verdict.js   scoring rules and plain-English explanations
  lib/solana.js    mint and Token-2022 parsing, wallet balances
  lib/data.js      CoinGecko + Solana RPC calls (server proxy or keyless direct)
server.js          optional zero-dependency server that keeps the API key server-side
test/              node:test suites
```

## Built during the hackathon

Everything in this repo was written from scratch during the Long Tail hackathon, starting December 2026. It is not based on a Builder Kit recipe.

## Limitations

- Top-10 holder share comes from CoinGecko and includes pool and exchange wallets, so big tokens can look more concentrated than they are.
- The keyless API is rate limited (about 5 calls a minute shared per IP); the app retries with backoff and the local server caches.
- Price impact is an estimate; concentrated-liquidity pools behave differently.
- On the static site, Solana reads go to free public RPCs (`api.mainnet-beta.solana.com`, then `solana-rpc.publicnode.com`). Token checks work on either. The wallet scan needs `getTokenAccountsByOwner`, which only the Solana Foundation endpoint allows for free, and that endpoint refuses some cloud and VPN IPs. If it does, the app says so and token checks keep working. Running `server.js` with your own `SOLANA_RPC_URL` removes this limit.
- If Solana can't be reached at all, creator powers fall back to CoinGecko's `mint_authority` / `freeze_authority` fields (Token-2022 extensions then can't be checked).
- Not financial advice. "No red flags found" means the data showed nothing alarming, not that a token is safe.

## Attribution

Data by [CoinGecko API](https://www.coingecko.com/en/api). Onchain checks read from Solana mainnet.

## License

MIT
