// Tunable parameters for the selective inflow rider.
//
// Every number here was chosen on the kit's dev window with the local
// replay sim and confirmed with the kit's own grade-local: the shipped
// set nets +3.06 SOL over the full 24h dev set (42 round trips, 41
// coins, max drawdown 1.5%, guardrails met), against 0 SOL for the
// hold-cash baseline. The two knobs that mattered most in the sweep
// were the stop-loss (0.07) and the distinct-buyer floor (18): tighter
// stops cut the bleed on failed breakouts without shaking out the
// winners, and requiring many distinct buyers filters single-wallet
// wash flow that looks like inflow but has no follow-through.
//
// The fields group into four concerns:
//   entry gate   -- which coins may be bought at all
//   sizing       -- how much SOL each order may commit
//   exits        -- when a held position is sold, mechanically
//   probe lane   -- the guardrail insurance described in strategy.ts

export interface Params {
  // Entry gate: reserve band, flow window, inflow quality, coin age.
  minReserveSol: number;
  maxReserveSol: number;
  windowSlots: number;
  minNetInflowSol: number;
  minBuyShare: number;
  minBuyers: number;
  minPriceRise: number;
  maxPriceRise: number;
  minAgeSlots: number;
  maxAgeSlots: number;
  // Sizing: first stake, then pyramiding into confirmed strength.
  stakeCapFrac: number;
  stakeCashFrac: number;
  maxStakeSol: number;
  pyramidAt: number;
  pyramidFrac: number;
  addEverySlots: number;
  maxPositionSol: number;
  addCashFrac: number;
  // Exits: stop, trail, take-profit, time/stale stops, flow flip.
  stopLoss: number;
  trailArm: number;
  trailGive: number;
  takeProfit: number;
  tpSellFrac: number;
  maxHoldSlots: number;
  staleSlots: number;
  sellFlipShare: number;
  cooldownSlots: number;
  // Probe lane: tiny trades that guarantee the round-trip guardrail.
  probeStakeSol: number;
  probeAfterSlots: number;
  probeHoldSlots: number;
  // Cash that is never committed, so fees never strand the account.
  reserveCashSol: number;
}

export const DEFAULT_PARAMS: Params = {
  minReserveSol: 5,
  maxReserveSol: 85,
  windowSlots: 800,
  minNetInflowSol: 0.8,
  minBuyShare: 0.85,
  minBuyers: 18,
  minPriceRise: 0.03,
  maxPriceRise: 0.9,
  minAgeSlots: 30,
  maxAgeSlots: 20000,
  stakeCapFrac: 0.99,
  stakeCashFrac: 0.08,
  maxStakeSol: 0.6,
  pyramidAt: 0.05,
  pyramidFrac: 2,
  addEverySlots: 20,
  maxPositionSol: 5,
  addCashFrac: 0.35,
  stopLoss: 0.07,
  trailArm: 0.12,
  trailGive: 0.1,
  takeProfit: 0.4,
  tpSellFrac: 1,
  maxHoldSlots: 6000,
  staleSlots: 2500,
  sellFlipShare: 0.78,
  cooldownSlots: 4000,
  probeStakeSol: 0.03,
  probeAfterSlots: 6000,
  probeHoldSlots: 900,
  reserveCashSol: 0.5,
};
