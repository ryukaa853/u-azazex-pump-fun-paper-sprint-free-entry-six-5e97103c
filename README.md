# u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/ryukaa853/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/ryukaa853/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A deterministic two-leg paper-trading bot for the pump.fun bonding-curve replay: a selective launch sniper (creator bought 0.01–0.5 SOL, at most two other early buyers, out within 3 slots) plus a young-momentum runner (buys up to 0.3 SOL when a coin's real SOL reserve crosses 20 SOL within ~100 slots of birth, tight 100 bps entry slippage so it never chases a vertical move, holds up to 12 slots with a +15% take-profit and a −12% stop), under the harness's 5-position cap and a 2 SOL exposure limit, with tiny probe round trips only if the 20-coin guardrail pace falls behind. Paper money only — no real SOL moves.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` (Node 22, standard library only, no build step, no install). `strategy.ts` holds the strategy; `vendor/agentfun-bot.ts` is the kit's SDK shim, vendored byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?ref=8tc4hwe6&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
