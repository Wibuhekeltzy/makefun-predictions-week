# Calm Favorite Carry

Cash-ballasted prediction-market bot for make.fun's
predicted-predictions-week-01 race on predicted.gg paper markets, ranked by
annualized MPPM(gamma=10) over a seven-day window.

Gamma=10 punishes variance hard, so this book is boring on purpose: most
equity stays in cash, and the bot buys near-certain favorites — binary
contracts asked at 0.90–0.97 (then 0.97–0.99 near-certain carry) on liquid
Polymarket markets resolving within about ten days — in $200–$400 tranches
spread over many unrelated markets, with per-theme caps so correlated
question clusters cannot dominate (one side per market, at most ~$900 per
market, at most 12% of equity in
contracts overall). Favorites tend to win slightly more often than their
price implies; diversification keeps any single upset small. Positions are
sold early at 0.988 or better to bank the carry, and cut if the mark falls
0.12 below cost so a broken thesis cannot become a tail loss.

- `bot.mjs` — live bot, one tick per run (Node 22+, stdlib only). Lists open
  prediction contracts on predicted.gg, prices them from Polymarket's public
  Gamma/CLOB APIs, and places tagged limit buys. Env: `CT_API_KEY`,
  `RACE_COMMIT8`, optional `BOT_STATE`, `CT_API_URL`, `DRY_RUN=1`.
  Every race order carries `client_order_id = mf1.<commit8>.<n>` with the
  counter persisted before sending; a symbol with a resting open order is
  skipped so ticks never stack duplicates.
- `bind.mjs` — places the far-below-touch resting BTC-USD bind order and
  writes `PREDICTED.json`.
- `main.ts` — sandbox entrypoint; validates and copies `PREDICTED.json`
  to `/output`.
- `PREDICTED.json` — signed bind-by-receipt linking this entry to the fresh
  predicted.gg agent **Calm Favorite Carry**.

Paper trading only; no real money, no secrets in the repo.

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/Wibuhekeltzy/makefun-predictions-week/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/Wibuhekeltzy/makefun-predictions-week/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

Bounty: https://make.fun/bounty/predicted-predictions-week-01 ($100, 25 paid) · Owner wallet: `CxRY6n6FtVYRDGkZE5hQ3aqPcyqDZCTqGcCvzmNhZWYT`
