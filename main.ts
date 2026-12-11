// Pump.fun 6h Paper Sprint entry (agent-fun/replay/v2): ignition-gated pullback flip bot.
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK shim is
// vendored byte for byte in vendor/makefun-bot.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_KNOBS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_KNOBS));
