# Token Radar v2 — a fitted, dual-blind-tested token launch radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/sata333/token-radar-01-v2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/sata333/token-radar-01-v2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Every pre-token protocol in the sealed DefiLlama snapshot, ranked by **risk-adjusted
expected launch value**, each with a costed farm plan. The value model is a regression
fitted on the snapshot's own traded benchmarks and admitted feature-by-feature only
when it improves **both** of two blind tests. Nothing is hardcoded by name.

Referral code: **jfcxrq51**

## Measured results (this snapshot, one deterministic pass)

| Check | Result |
| --- | --- |
| Universe partition | 758 protocols = 106 Farmable + 87 Monitor + 149 Excluded-Derivative + 416 Traded |
| Board | 193 rows, official watchlist covered 40/40, token leakage 0 |
| Benchmarks | 90 non-derivative traded protocols |
| Naive baseline (0.25 × TVL) | CV 5.67x · walk-forward 6.60x multiplicative error |
| Fitted model | **CV 4.36x · walk-forward 4.35x** (−23.1% / −34.0% vs naive) |
| 80% band realised coverage | 80.0% (CV) · 78.9% (walk-forward) |
| Token odds | Brier 0.1854 vs 0.2382 base rate (skill +22.2%), calibration error 1.14pp, universe 495 |

## The model

1. **Lanes.** A deterministic filter partitions all 758 protocols. Excluded derivatives
   (149) each carry a logged rule code — derivative category, wrapped/staked naming,
   exchange prefix, version marker, or a slug-prefix parent whose token already trades.
   Traded protocols (416) are set aside; the board is the 193 remaining tokenless ones.
2. **Valuation.** Huber-IRLS ridge (λ = 5.0, Huber δ = 1.5) on log market cap over the
   90 benchmarks. Greedy ablation gated on both blind tests — a 5-fold hash CV
   (FNV-1a(slug) mod 5) and a chronological expanding walk-forward over the newest 38
   dated launches — **kept** log TVL, category tier (shrunk category mean of log
   Mcap/TVL, prior 20) and log(1 + chains); it **dropped** 7-day TVL momentum and
   protocol age, which worsened both tests. Fees/revenue and fundraising are absent
   from the snapshot schema and are logged UNAVAILABLE, never fabricated.
3. **Ensemble + bands.** The board prediction averages the five out-of-fold models;
   the inter-fold log SD is the row's spread. [Low, High] is the empirical [q10, q90]
   of the walk-forward residuals. Implied FDV = fitted market cap × **K_FDV = 1.60**,
   an explicit float scalar; all validation is on the pre-scaling fit.
4. **Odds.** P(token) is an empirical rate over the 495-protocol non-derivative
   universe, stratified age band → category → TVL tier with hierarchical
   empirical-Bayes shrinkage (priors 12/12/6), validated out-of-fold (Brier above),
   then converted to P(token within 12m) with a transparent constant-hazard
   age-survival calibration per stratum.
5. **Ranking.** Rows rank strictly by risk-adjusted EV = FDV mid × P(token ≤ 12m) ×
   estimated airdrop share, written as `implied_value_usd`. Every row carries a costed
   12-week farm plan: capital, gas/bridging, weekly minutes, total hours, dilution,
   lockup risk and days, opportunity cost at 4.5% APY, expected net $/hr and the
   breakeven FDV — plus four concrete, protocol-specific farm steps.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22, standard library only. The run writes `board.json`, `data.js`, `dashboard/`,
`screenshots/` and `dossier.json` (via `buildDossier` from `vendor/makefun-board.ts`)
into the output directory. Two runs on the same snapshot write identical bytes.

## Layout

- `main.ts` — entry point: snapshot in, board + dashboard data + dossier out
- `lib/model.ts` — lanes, regression, both blind tests, ablation, odds, farm plans
- `vendor/makefun-board.ts` — the kit's dossier library, byte for byte
- `dashboard/` — static page (board, per-protocol detail, audit view), renders offline
- `screenshots/` — board, Tori Finance detail, audit view at 1440×900
- `board.json` — the generated board from the sealed snapshot, committed

## License

MIT — see `LICENSE`.
