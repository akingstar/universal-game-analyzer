# AK Colour Prediction — Live Wingo Analyzer

A browser-based WinGo history and statistical analysis dashboard for the 30-second and 1-minute games.

## What it does

- Reads WinGo result history through the Cloudflare Worker and its configured upstream sources.
- Shows live result history, number, BIG/SMALL and colour analysis as separate markets.
- Maintains local prediction/performance records, including the per-strategy IndexedDB history.
- Provides strategy cards, model consensus, historical analysis, backtests, backup/restore and CSV export.
- Uses a read-only design: it does not place bets, submit wagers, or execute trades.

## Data freshness and limitations

A live signal is allowed only after the feed is verified fresh and the current period has advanced. Cached or stale results are shown as stale/estimate-only and must not authorize a live signal. BIG/SMALL and Number are separate models; colour is evaluated using the game's number-to-colour mapping.

WinGo outcomes may be random. Historical patterns and backtests do not guarantee future results. Accuracy must be interpreted from chronological out-of-sample tests, with sample size and uncertainty shown. Never treat an in-sample hit rate as evidence of a real edge.

The public dashboard does not expose real crowd wagers or pool totals unless a verified public data source is added. It must show DATA UNAVAILABLE rather than infer those values.

## Architecture

- Frontend: static HTML, CSS and JavaScript served by GitHub Pages.
- Live data and persistence: Cloudflare Worker (`wingo-worker.js`) with the upstream API credential stored only as a Cloudflare Worker secret, plus Firebase Realtime Database for history and worker state.
- Local records: browser storage and IndexedDB. Browser data can be lost if site data is cleared; export backups when needed.
- Worker deployment: `.github/workflows/deploy-worker.yml` deploys with GitHub Actions secrets.

## Local regression tests

Requires Node.js 20 or newer.

```sh
node --check app.js
node --check strategy-prediction-history.js
node --check wingo-worker.js
node --check tools/test.js
node tools/test.js
```

## GitHub Pages deployment

1. Push the reviewed changes to `main`.
2. In GitHub, open Settings → Pages and ensure the configured source points to the `main` branch and repository root (or the existing Pages workflow).
3. Wait for the Pages deployment workflow to finish.
4. Open `https://akingstar.github.io/universal-game-analyzer/` and verify the displayed build, feed freshness and console.

## Cloudflare Worker secrets

Do not put API credentials in source files, README, frontend JavaScript, or committed `.env` files. Configure `WINGOBOT_API_KEY` and `FIREBASE_SERVICE_ACCOUNT_JSON` as Cloudflare Worker secrets; keep `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and the same `FIREBASE_SERVICE_ACCOUNT_JSON` value in GitHub Actions secrets. `FIREBASE_SERVICE_ACCOUNT_JSON` must contain a Google service-account JSON with `client_email` and `private_key`; grant that service account the Firebase Realtime Database Admin role for this project. The Worker exchanges a short-lived OAuth token server-side, so browser clients never receive the service-account key. Do not enable public Firebase writes. For local deployment, use `wrangler secret put WINGOBOT_API_KEY` and `wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON`.

## Security and history cleanup

`fetch_data.py` was a stale diagnostic script and has been removed. If an old credential was ever committed, rotating it is essential but does not erase Git history. After backing up the repository, remove the historical file with `git filter-repo` and force-push all rewritten branches/tags as documented in the project handover. Coordinate with collaborators because commit hashes will change.
