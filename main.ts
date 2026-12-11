// Entrypoint for the pump.fun paper-trading sprint (agent-fun/replay/v2).
//
// The grader runs `node /bot/main.ts`. The bot speaks the replay protocol
// on stdin/stdout: it reads the hello (capital, caps, fees, latency),
// then answers every batch of chain events for a slot with orders, until
// done. All decisions live in strategy.ts; vendor/agentfun-bot.ts is the
// kit's SDK shim (sdk/ts/makefun-bot.ts), vendored byte for byte, which
// tracks curves, positions, pending orders and the size caps.
//
// Strategy in one breath: snipe quiet launches where the creator bought
// a little and at most two others followed, ride coins whose real SOL
// reserve crosses 20 SOL within ~100 slots of birth for up to 12 slots
// (tight 100 bps entry slippage, +15% take-profit), cut both at -12% or
// on a creator sell, and open tiny probe round trips only if the
// 20-coin guardrail pace falls behind. Paper money only — no real SOL,
// no network, no randomness, so two runs produce identical action logs.

import { runBot } from './vendor/agentfun-bot.ts';
import { makeBot } from './strategy.ts';

await runBot(makeBot());
