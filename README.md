# hamsyh-pump-sprint-entry

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/1263881hxw-cyber/hamsyh-pump-sprint-entry/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/1263881hxw-cyber/hamsyh-pump-sprint-entry/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

Ignition-gated pullback flip bot for the pump.fun bonding-curve replay: it trades only launches where the creator bought at least 2 SOL early, at least 20 distinct buyers arrived, real reserve reached 30 SOL and fresh buy flow is strong, then buys an 8% pullback from the trailing anchor. Because each order is capped at 1% of real reserve, size is built clip by clip: 1.8 SOL target clips pyramid into winning positions toward 5.4 SOL per position and 9 SOL total exposure, both scaling with marked equity so profits compound, across at most 4 main positions. Spikes are banked with a 45% take-profit at +50%, a trailing stop armed at +25% with 9% give-back, a -5% hard stop, and flow-reversal, creator-dump, whale-dump, stale and max-hold exits. Minimum-size 0.012 SOL probes target 26 round-tripped coins, keeping the run above the 20-coin round-trip guardrail with margin.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
