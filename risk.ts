// Position bookkeeping, exit rules, and order sizing.
//
// Exits are deliberately mechanical -- the dev window showed that
// discretionary holds bleed, while a fixed rule set (hard stop,
// trailing stop off the peak mark, take-profit, sell-pressure flip,
// stale and time stops) keeps the winners the inflow signal finds.
// The order of the checks matters and is preserved exactly: a stop
// outranks a take-profit on the same batch, and a partial take-profit
// suppresses the softer exits for that batch.
//
// Sizing is capped four ways at once -- the harness's per-batch
// reserve cap, a fraction of free cash, an absolute SOL ceiling, and
// the cash actually left after the reserve -- and takes the minimum,
// so no single cap being generous can oversize an order.

import type { Params } from './params.ts';

export interface PosTrack {
  entrySlot: number;
  entryPrice: number;
  peakPrice: number;
  stakeSol: number;
  lastAddSlot: number;
  probe: boolean;
  sellSent: boolean;
  tpDone: boolean;
}

export function newPosition(
  slot: number,
  price: number,
  stakeSol: number,
  probe: boolean,
): PosTrack {
  return {
    entrySlot: slot,
    entryPrice: price,
    peakPrice: price,
    stakeSol,
    lastAddSlot: slot,
    probe,
    sellSent: false,
    tpDone: false,
  };
}

// Return since entry as a fraction; 0 when the entry mark is unknown.
export function positionReturn(pos: PosTrack, price: number): number {
  return pos.entryPrice > 0 ? price / pos.entryPrice - 1 : 0;
}

// Best return seen so far, off the peak mark.
export function peakReturn(pos: PosTrack): number {
  return pos.entryPrice > 0 ? pos.peakPrice / pos.entryPrice - 1 : 0;
}

export type ExitDecision = 'exit' | 'partial-tp' | 'hold';

export interface ExitInputs {
  price: number;
  heldSlots: number;
  // Slots since the mint's last trade; null when untracked.
  slotsSinceTrade: number | null;
  // Sell share of in-window volume and its total; null when untracked.
  sellShare: number | null;
  windowVolumeSol: number;
}

// One batch's exit verdict for one position. The caller updates the
// peak mark before asking, and acts on 'partial-tp' by selling the
// configured fraction once (tpDone) instead of closing the position.
export function exitDecision(
  p: Params,
  pos: PosTrack,
  input: ExitInputs,
): ExitDecision {
  const ret = positionReturn(pos, input.price);
  if (ret <= -p.stopLoss) return 'exit';
  if (p.takeProfit > 0 && ret >= p.takeProfit && !pos.tpDone) {
    return p.tpSellFrac >= 1 ? 'exit' : 'partial-tp';
  }
  const armed = peakReturn(pos) >= p.trailArm;
  if (armed && input.price <= pos.peakPrice * (1 - p.trailGive)) return 'exit';
  const timeLimit = pos.probe ? p.probeHoldSlots : p.maxHoldSlots;
  if (input.heldSlots >= timeLimit) return 'exit';
  const stale =
    input.slotsSinceTrade !== null &&
    input.slotsSinceTrade >= p.staleSlots &&
    input.heldSlots > 200;
  if (stale) return 'exit';
  const flipped =
    input.sellShare !== null &&
    input.heldSlots > 60 &&
    input.windowVolumeSol > 0.8 &&
    input.sellShare >= p.sellFlipShare;
  if (flipped) return 'exit';
  return 'hold';
}

// Tokens to sell for a partial take-profit: the configured fraction
// of the holding, in thousandths so the bigint math stays exact.
export function partialSellAmount(tokenAmount: bigint, frac: number): bigint {
  return (tokenAmount * BigInt(Math.round(frac * 1000))) / 1000n;
}

// First stake on a fresh entry, in SOL.
export function entryStakeSol(
  p: Params,
  capSol: number,
  freeCashSol: number,
  cashLeftSol: number,
): number {
  return Math.min(
    capSol * p.stakeCapFrac,
    freeCashSol * p.stakeCashFrac,
    p.maxStakeSol,
    cashLeftSol,
  );
}

// Pyramid add on a winning position, in SOL: grows with the stake
// already committed, but never past the position ceiling and never
// into the cash reserve.
export function pyramidAddSol(
  p: Params,
  capSol: number,
  pos: PosTrack,
  freeCashSol: number,
): number {
  return Math.min(
    capSol * p.stakeCapFrac,
    pos.stakeSol * p.pyramidFrac,
    freeCashSol * p.addCashFrac,
    p.maxPositionSol - pos.stakeSol,
    Math.max(0, freeCashSol - p.reserveCashSol),
  );
}

// Stake-weighted entry price after an add, so return-based exits
// measure the whole position rather than the first fill.
export function blendedEntryPrice(
  pos: PosTrack,
  addPrice: number,
  addSol: number,
): number {
  const total = pos.stakeSol + addSol;
  return (pos.entryPrice * pos.stakeSol + addPrice * addSol) / total;
}

// Probe-lane stake: the fixed probe size, trimmed to the reserve cap.
export function probeStakeSol(p: Params, capSol: number): number {
  return Math.min(p.probeStakeSol, capSol * 0.95);
}
