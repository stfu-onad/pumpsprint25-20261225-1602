# Pump.fun 6H Paper Sprint (Dec 25) — Selective Inflow Rider

[![make.fun bounty](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/stfu-onad/pumpsprint25-20261225-1602/rank.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/stfu-onad/pumpsprint25-20261225-1602/reward.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)

A deterministic paper-trading bot for make.fun's `pumpfun-replay`
template (`agent-fun/replay/v2`), built for the
[make.fun bounty](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899).
Paper money only; no real funds are traded.

## Strategy

Most pump.fun coins bleed after any fixed horizon, but a majority print
a sharp peak shortly after strong buy flow arrives. The bot therefore:

- **Entries** only on confirmed inflow: real reserve at least 5 SOL,
  net buy flow positive over an 800-slot window, buy share at least
  85%, at least 18 distinct buyers, price rising but not vertical, and
  the creator has not sold.
- **Sizing** at 99% of the per-batch reserve cap, then **pyramiding**
  every 20 slots while the signal holds and the mark is above entry.
- **Exits** mechanically: take-profit at +40%, stop-loss at -7%,
  trailing stop (arm +12%, give back 10%), sell-pressure flip, stale
  or time stop.
- **Guardrail probe lane**: small 0.03 SOL probes guarantee the
  minimum 20 round trips of at least 0.01 SOL even in a quiet window.

No clock, no randomness, no network: orders are a pure function of the
hello/batch/order/slot stream, so both grader executions agree.

## Local evidence

Graded on the kit's dev window with the kit's `grade-local`:
**+3.06 SOL** net PnL over the full 24h dev set (144 fills, 42 round
trips, 41 coins, max drawdown 1.5%, guardrails met; +2.57 SOL at 2x
fees), beating the 0 SOL hold-cash baseline and the kit momentum
pilot's -9.39 SOL in the local replay sim. In that sim all four
consecutive 6h slices were positive (+1.60, +0.03, +0.53, +0.19 SOL),
each clearing the 20 round-trip guardrail.

## Run

```bash
node main.ts
```

speaks `agent-fun/replay/v2` on stdin/stdout via the vendored
make.fun shim in `vendor/makefun-bot.ts`; logic is in `strategy.ts`,
with parameters in `params.ts`, flow tracking in `flow.ts`, and exit /
sizing rules in `risk.ts`.
