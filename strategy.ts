// Selective inflow rider for the pump.fun replay (agent-fun/replay/v2).
//
// Why this shape: in the dev window most young bonding curves bleed
// after any fixed horizon, yet a majority print a sharp peak shortly
// after strong buy flow arrives. So entries need confirmed inflow --
// net buy flow over a lookback window, a high buy share, many distinct
// buyers, price rising but not vertical, creator not selling -- and
// exits are mechanical: hard stop, trailing stop off the peak mark,
// take-profit, sell-pressure flip, stale and time stops. Winners get
// pyramided while the signal holds. A tiny probe lane guarantees the
// guardrail (round trips of at least 0.01 SOL on at least 20 coins)
// even when the main signal stays quiet. Pure function of the batch
// stream: no clock, no randomness, no I/O.
//
// Layout: parameters in params.ts, per-mint flow tracking in flow.ts,
// exit rules and sizing in risk.ts; this file wires them to the
// hello/batch/orders/slot protocol the vendored shim speaks.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';
import type { Params } from './params.ts';
import {
  buyShare,
  flowWindow,
  newMintTrack,
  priceFromReserves,
  recordTick,
  windowRise,
  type MintTrack,
} from './flow.ts';
import {
  blendedEntryPrice,
  entryStakeSol,
  exitDecision,
  newPosition,
  partialSellAmount,
  positionReturn,
  probeStakeSol,
  pyramidAddSol,
  type PosTrack,
} from './risk.ts';

export type { Params } from './params.ts';
export { DEFAULT_PARAMS } from './params.ts';

const SOL = 1e9;

export function createStrategy(p: Params): Bot {
  const mints = new Map<string, MintTrack>();
  const positions = new Map<string, PosTrack>();
  const cooldownUntil = new Map<string, number>();
  const everBought = new Set<string>();
  const boughtMints = new Map<string, number>();
  let firstSlot = -1;
  let roundTrips = 0;

  function track(mint: string): MintTrack {
    let t = mints.get(mint);
    if (t === undefined) {
      t = newMintTrack();
      mints.set(mint, t);
    }
    return t;
  }

  function priceOf(state: BotState, mint: string): number {
    const c = state.curves.get(mint);
    if (c === undefined || c.virtual_token_reserves === 0n) return 0;
    return priceFromReserves(
      Number(c.virtual_quote_reserves),
      Number(c.virtual_token_reserves),
    );
  }

  // Positive score when the inflow signal fires, else 0. The score
  // ranks same-batch candidates: more net inflow, purer buy share,
  // and broader participation all rank higher.
  function signalOk(state: BotState, mint: string, slot: number): number {
    const t = mints.get(mint);
    const c = state.curves.get(mint);
    if (t === undefined || c === undefined || c.complete || t.complete) return 0;
    if (t.creatorSold) return 0;
    const reserve = Number(c.real_quote_reserves) / SOL;
    if (reserve < p.minReserveSol || reserve > p.maxReserveSol) return 0;
    const age = t.createdSlot === null ? slot : slot - t.createdSlot;
    if (age < p.minAgeSlots || age > p.maxAgeSlots) return 0;
    if (slot - t.lastTradeSlot > 120) return 0;
    const f = flowWindow(t, slot, p.windowSlots);
    const net = f.buyVol - f.sellVol;
    const total = f.buyVol + f.sellVol;
    if (net < p.minNetInflowSol || total <= 0) return 0;
    if (buyShare(f) < p.minBuyShare) return 0;
    if (f.buyers < p.minBuyers) return 0;
    if (f.firstPrice <= 0) return 0;
    const rise = windowRise(f);
    if (rise < p.minPriceRise || rise > p.maxPriceRise) return 0;
    return net * buyShare(f) * Math.min(2, f.buyers / 10);
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const orders: OrderInput[] = [];

      // Fold this batch's events into the per-mint flow tracks.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = track(e.mint);
          t.createdSlot = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = track(e.mint);
          recordTick(
            t,
            {
              slot: e.slot,
              buy: e.is_buy,
              quote: Number(e.quote_amount) / SOL,
              user: e.user,
              price: priceFromReserves(
                Number(e.virtual_quote_reserves),
                Number(e.virtual_token_reserves),
              ),
            },
            slot,
            p.windowSlots,
          );
          if (!e.is_buy && t.creator !== null && e.user === t.creator) {
            t.creatorSold = true;
          }
        } else {
          track(e.mint).complete = true;
        }
      }

      // Round-trip accounting for the guardrail: a mint counts once
      // at least 0.01 SOL was bought and the position is fully sold.
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          const bought = boughtMints.get(f.mint) ?? 0;
          boughtMints.set(f.mint, bought + Number(f.quote_lamports) / SOL);
          everBought.add(f.mint);
        } else {
          const bought = boughtMints.get(f.mint) ?? 0;
          if (bought >= 0.01 && !state.positions.has(f.mint)) {
            roundTrips++;
            boughtMints.delete(f.mint);
          }
        }
      }
      // Positions the account no longer holds (and with nothing in
      // flight) are closed: forget them and start the cooldown.
      for (const mint of [...positions.keys()]) {
        const stillHeld = state.positions.has(mint);
        const inFlight = [...state.pending.values()].some(
          (x) => x.order.mint === mint,
        );
        if (!stillHeld && !inFlight) {
          positions.delete(mint);
          cooldownUntil.set(mint, slot + p.cooldownSlots);
        }
      }

      const freeCash = Number(state.freeCashLamports()) / SOL;
      const maxPos = state.hello.caps.max_open_positions;
      let slotsFree = maxPos - state.committedPositionCount();

      // Exits first: free position slots and cash for entries.
      for (const [mint, pos] of positions) {
        const holding = state.positions.get(mint);
        if (holding === undefined || pos.sellSent) continue;
        const price = priceOf(state, mint);
        if (price <= 0) continue;
        if (price > pos.peakPrice) pos.peakPrice = price;
        const t = mints.get(mint);
        let sellShare: number | null = null;
        let windowVolume = 0;
        if (t !== undefined) {
          const f = flowWindow(t, slot, p.windowSlots);
          windowVolume = f.buyVol + f.sellVol;
          sellShare = windowVolume > 0 ? f.sellVol / windowVolume : 0;
        }
        const decision = exitDecision(p, pos, {
          price,
          heldSlots: slot - pos.entrySlot,
          slotsSinceTrade: t === undefined ? null : slot - t.lastTradeSlot,
          sellShare,
          windowVolumeSol: windowVolume,
        });
        if (decision === 'partial-tp') {
          const part = partialSellAmount(holding.token_amount, p.tpSellFrac);
          if (part > 0n) {
            orders.push({
              side: 'sell',
              mint,
              token_amount: part,
              max_slippage_bps: 2500,
            });
          }
          pos.tpDone = true;
          pos.stakeSol *= 1 - p.tpSellFrac;
        } else if (decision === 'exit') {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: 2500,
          });
          pos.sellSent = true;
          slotsFree++;
        }
      }

      // Pyramid into confirmed strength while inflow lasts.
      if (p.pyramidFrac > 0) {
        for (const [mint, pos] of positions) {
          if (pos.probe || pos.sellSent) continue;
          if (slot - pos.lastAddSlot < p.addEverySlots) continue;
          if (pos.stakeSol >= p.maxPositionSol) continue;
          if (!state.positions.has(mint)) continue;
          const price = priceOf(state, mint);
          if (price <= 0 || pos.entryPrice <= 0) continue;
          if (positionReturn(pos, price) < p.pyramidAt) continue;
          if (signalOk(state, mint, slot) <= 0) continue;
          const cap = Number(state.maxBuyLamports(mint)) / SOL;
          const add = pyramidAddSol(p, cap, pos, freeCash);
          if (add < 0.02) continue;
          orders.push({
            side: 'buy',
            mint,
            quote_lamports: BigInt(Math.floor(add * SOL)),
            max_slippage_bps: 1200,
          });
          pos.lastAddSlot = slot;
          pos.entryPrice = blendedEntryPrice(pos, price, add);
          pos.stakeSol += add;
        }
      }

      // Fresh entries, best signal first.
      if (slotsFree > 0 && freeCash > p.reserveCashSol + 0.05) {
        const candidates: { mint: string; score: number }[] = [];
        for (const e of batch.events) {
          if (e.event !== 'TradeEvent' || !e.is_buy) continue;
          const mint = e.mint;
          if (positions.has(mint) || state.positions.has(mint)) continue;
          if ((cooldownUntil.get(mint) ?? 0) > slot) continue;
          if (candidates.some((c) => c.mint === mint)) continue;
          const score = signalOk(state, mint, slot);
          if (score > 0) candidates.push({ mint, score });
        }
        candidates.sort((a, b) => b.score - a.score);
        let cashLeft = freeCash - p.reserveCashSol;
        for (const cand of candidates) {
          if (slotsFree <= 0 || cashLeft < 0.05) break;
          const cap = Number(state.maxBuyLamports(cand.mint)) / SOL;
          const stake = entryStakeSol(p, cap, freeCash, cashLeft);
          if (stake < 0.02) continue;
          const price = priceOf(state, cand.mint);
          orders.push({
            side: 'buy',
            mint: cand.mint,
            quote_lamports: BigInt(Math.floor(stake * SOL)),
            max_slippage_bps: 1200,
          });
          positions.set(cand.mint, newPosition(slot, price, stake, false));
          cashLeft -= stake;
          slotsFree--;
        }
      }

      // Guardrail probe lane: reach 20+ round trips of >= 0.01 SOL.
      // One small probe per batch on a fresh, liquid-enough coin,
      // only while the trip count (plus open positions) is short.
      const needProbes =
        roundTrips + positions.size < 22 &&
        slot - firstSlot >= p.probeAfterSlots;
      if (
        needProbes &&
        slotsFree > 0 &&
        freeCash > p.reserveCashSol + p.probeStakeSol
      ) {
        for (const e of batch.events) {
          if (slotsFree <= 0) break;
          if (e.event !== 'TradeEvent' || !e.is_buy) continue;
          const mint = e.mint;
          if (positions.has(mint) || state.positions.has(mint)) continue;
          if (everBought.has(mint)) continue;
          const c = state.curves.get(mint);
          if (c === undefined || c.complete) continue;
          const reserve = Number(c.real_quote_reserves) / SOL;
          if (reserve < 2 || reserve > 75) continue;
          const cap = Number(state.maxBuyLamports(mint)) / SOL;
          const stake = probeStakeSol(p, cap);
          if (stake < 0.015) continue;
          const price = priceOf(state, mint);
          orders.push({
            side: 'buy',
            mint,
            quote_lamports: BigInt(Math.floor(stake * SOL)),
            max_slippage_bps: 1500,
          });
          positions.set(mint, newPosition(slot, price, stake, true));
          slotsFree--;
          break;
        }
      }

      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    },
  };
}
