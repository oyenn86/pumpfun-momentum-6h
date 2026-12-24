// Clean Pump.fun 6H paper-trading entry (agent-fun/replay/v2).
// The grader runs `node main.ts`; strategy lives in strategy.ts and the wire
// shim is the kit SDK vendored under vendor/.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
