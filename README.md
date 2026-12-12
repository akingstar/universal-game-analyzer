# Universal Game Analyzer
Browser-based WinGo (30s / 1m) history viewer and research tool. Static site on GitHub Pages.

- Live result history fetched from the WinGo API (auto refresh)
- Historical pattern match (exact + fuzzy, Wilson lower bound)
- Strategy lab: walk-forward backtests, per-strategy live HIT / MISS log (IndexedDB), CSV export
- JSON backup / restore, PWA (installable, offline shell)

## Deploy
Settings -> Pages -> Deploy from branch `main`, folder `/ (root)`.

## Notes
Outcomes of a random game cannot be predicted; all numbers are descriptive statistics, not guarantees.
Research only: no betting or order execution. Do not store passwords or API secrets in this repo.
