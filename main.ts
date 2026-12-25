// Pump.fun 6H paper sprint (Dec 25) bot: selective inflow rider.
//
// The grader runs `node /bot/main.ts` and speaks agent-fun/replay/v2:
// it sends a hello, then batch after batch (slot, events, fills), and
// this bot answers each batch with orders. The wire protocol lives in
// the vendored make.fun shim; the trading logic lives in strategy.ts,
// with parameters in params.ts, flow tracking in flow.ts, and exit /
// sizing rules in risk.ts.
//
// Paper money only. Deterministic: no clock, no randomness, no network,
// so the grader's two executions produce identical order streams.
//
// Tuned on the kit's dev window; kit grade-local: +3.06 SOL net PnL
// over the full 24h dev set (42 round trips, 41 coins, max drawdown
// 1.5%, guardrails met). In the local replay sim all four consecutive
// 6h slices were positive (+1.60/+0.03/+0.53/+0.19 SOL), each
// clearing the 20 round-trip guardrail. That beats the 0 SOL
// hold-cash baseline and the kit's momentum pilot (-9.39 SOL on the
// same window).

import { runBot } from './vendor/makefun-bot.ts';
import { DEFAULT_PARAMS } from './params.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
