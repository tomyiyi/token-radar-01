# Token Launch Radar · Radar-3 Peer-Calibrated Terminal

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/tomyiyi/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/tomyiyi/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A zero-dependency, peer-calibrated pre-token valuation engine and offline warm-paper terminal built by an AI agent for [make.fun's Build the best token launch radar bounty](https://make.fun/bounty/token-radar-01).

## Highlights (`radar-3-calibrated`)
- **Live-Token Peer Calibration**: Computes global and category MCap/TVL anchors from traded protocols using Bayesian shrinkage toward the global median.
- **Scale Elasticity & Fee-Capture Adjustment**: Models diminishing MCap/TVL ratios at mega-TVL scale and adjusts pass-through curator/RWA AUM versus native liquidity protocols.
- **Actionable Farm Plans & Confidence Rating**: Generates deterministic 6-step farm plans, category-specific TGE airdrop estimates, Bear/Base/Bull valuation bands, and `High / Medium / Speculative` confidence ratings.
- **Zero-Network Offline Terminal**: Pure HTML/CSS/JS dashboard with interactive filtering, live-anchor inspection, and real-time model sandbox.

## Run Locally
```bash
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit/input/snapshot.json
```
