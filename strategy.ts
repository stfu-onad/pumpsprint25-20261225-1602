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

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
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
  stakeCapFrac: number;
  stakeCashFrac: number;
  maxStakeSol: number;
  pyramidAt: number;
  pyramidFrac: number;
  addEverySlots: number;
  maxPositionSol: number;
  addCashFrac: number;
  stopLoss: number;
  trailArm: number;
  trailGive: number;
  takeProfit: number;
  tpSellFrac: number;
  maxHoldSlots: number;
  staleSlots: number;
  sellFlipShare: number;
  cooldownSlots: number;
  probeStakeSol: number;
  probeAfterSlots: number;
  probeHoldSlots: number;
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

const SOL = 1e9;

interface Tick {
  slot: number;
  buy: boolean;
  quote: number; // SOL
  user: string;
  price: number;
}

interface MintTrack {
  createdSlot: number | null;
  ticks: Tick[];
  head: number;
  lastTradeSlot: number;
  complete: boolean;
  creator: string | null;
  creatorSold: boolean;
}

interface PosTrack {
  entrySlot: number;
  entryPrice: number;
  peakPrice: number;
  stakeSol: number;
  lastAddSlot: number;
  probe: boolean;
  sellSent: boolean;
  tpDone: boolean;
}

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
      t = {
        createdSlot: null, ticks: [], head: 0, lastTradeSlot: -1,
        complete: false, creator: null, creatorSold: false,
      };
      mints.set(mint, t);
    }
    return t;
  }

  function priceOf(state: BotState, mint: string): number {
    const c = state.curves.get(mint);
    if (c === undefined || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  }

  function flow(t: MintTrack, slot: number) {
    const from = slot - p.windowSlots;
    let buyVol = 0, sellVol = 0, firstPrice = 0, lastPrice = 0;
    const buyers = new Set<string>();
    for (let i = t.ticks.length - 1; i >= t.head; i--) {
      const tick = t.ticks[i];
      if (tick.slot < from) break;
      if (lastPrice === 0) lastPrice = tick.price;
      firstPrice = tick.price;
      if (tick.buy) { buyVol += tick.quote; buyers.add(tick.user); }
      else sellVol += tick.quote;
    }
    return { buyVol, sellVol, buyers: buyers.size, firstPrice, lastPrice };
  }

  // Positive score when the inflow signal fires, else 0.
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
    const f = flow(t, slot);
    const net = f.buyVol - f.sellVol;
    const total = f.buyVol + f.sellVol;
    if (net < p.minNetInflowSol || total <= 0) return 0;
    if (f.buyVol / total < p.minBuyShare) return 0;
    if (f.buyers < p.minBuyers) return 0;
    if (f.firstPrice <= 0) return 0;
    const rise = f.lastPrice / f.firstPrice - 1;
    if (rise < p.minPriceRise || rise > p.maxPriceRise) return 0;
    return net * (f.buyVol / total) * Math.min(2, f.buyers / 10);
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const orders: OrderInput[] = [];

      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = track(e.mint);
          t.createdSlot = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = track(e.mint);
          const vt = Number(e.virtual_token_reserves);
          t.ticks.push({
            slot: e.slot,
            buy: e.is_buy,
            quote: Number(e.quote_amount) / SOL,
            user: e.user,
            price: vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0,
          });
          t.lastTradeSlot = e.slot;
          if (!e.is_buy && t.creator !== null && e.user === t.creator) t.creatorSold = true;
          const cutoff = slot - Math.max(p.windowSlots, 1500);
          while (t.head < t.ticks.length && t.ticks[t.head].slot < cutoff) t.head++;
          if (t.head > 4096) { t.ticks.splice(0, t.head); t.head = 0; }
        } else {
          track(e.mint).complete = true;
        }
      }

      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          boughtMints.set(f.mint, (boughtMints.get(f.mint) ?? 0) + Number(f.quote_lamports) / SOL);
          everBought.add(f.mint);
        } else {
          const bought = boughtMints.get(f.mint) ?? 0;
          if (bought >= 0.01 && !state.positions.has(f.mint)) {
            roundTrips++;
            boughtMints.delete(f.mint);
          }
        }
      }
      for (const mint of [...positions.keys()]) {
        if (!state.positions.has(mint) &&
            ![...state.pending.values()].some((x) => x.order.mint === mint)) {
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
        const ret = pos.entryPrice > 0 ? price / pos.entryPrice - 1 : 0;
        const peakRet = pos.entryPrice > 0 ? pos.peakPrice / pos.entryPrice - 1 : 0;
        const held = slot - pos.entrySlot;
        const t = mints.get(mint);
        let exit = false;
        if (ret <= -p.stopLoss) exit = true;
        else if (p.takeProfit > 0 && ret >= p.takeProfit && !pos.tpDone) {
          if (p.tpSellFrac >= 1) exit = true;
          else {
            const part = (holding.token_amount * BigInt(Math.round(p.tpSellFrac * 1000))) / 1000n;
            if (part > 0n) orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 2500 });
            pos.tpDone = true;
            pos.stakeSol *= 1 - p.tpSellFrac;
          }
        }
        else if (peakRet >= p.trailArm && price <= pos.peakPrice * (1 - p.trailGive)) exit = true;
        else if (held >= (pos.probe ? p.probeHoldSlots : p.maxHoldSlots)) exit = true;
        else if (t !== undefined && slot - t.lastTradeSlot >= p.staleSlots && held > 200) exit = true;
        else if (t !== undefined && held > 60) {
          const f = flow(t, slot);
          const total = f.buyVol + f.sellVol;
          if (total > 0.8 && f.sellVol / total >= p.sellFlipShare) exit = true;
        }
        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 2500 });
          pos.sellSent = true;
          slotsFree++;
        }
      }

      // Pyramid into confirmed strength while inflow lasts.
      if (p.pyramidFrac > 0) for (const [mint, pos] of positions) {
        if (pos.probe || pos.sellSent) continue;
        if (slot - pos.lastAddSlot < p.addEverySlots) continue;
        if (pos.stakeSol >= p.maxPositionSol) continue;
        if (!state.positions.has(mint)) continue;
        const price = priceOf(state, mint);
        if (price <= 0 || pos.entryPrice <= 0) continue;
        if (price / pos.entryPrice - 1 < p.pyramidAt) continue;
        if (signalOk(state, mint, slot) <= 0) continue;
        const cap = Number(state.maxBuyLamports(mint)) / SOL;
        const add = Math.min(
          cap * p.stakeCapFrac, pos.stakeSol * p.pyramidFrac,
          freeCash * p.addCashFrac, p.maxPositionSol - pos.stakeSol,
          Math.max(0, freeCash - p.reserveCashSol),
        );
        if (add < 0.02) continue;
        orders.push({
          side: 'buy', mint,
          quote_lamports: BigInt(Math.floor(add * SOL)),
          max_slippage_bps: 1200,
        });
        pos.lastAddSlot = slot;
        pos.entryPrice = (pos.entryPrice * pos.stakeSol + price * add) / (pos.stakeSol + add);
        pos.stakeSol += add;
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
          const stake = Math.min(cap * p.stakeCapFrac, freeCash * p.stakeCashFrac, p.maxStakeSol, cashLeft);
          if (stake < 0.02) continue;
          const price = priceOf(state, cand.mint);
          orders.push({
            side: 'buy', mint: cand.mint,
            quote_lamports: BigInt(Math.floor(stake * SOL)),
            max_slippage_bps: 1200,
          });
          positions.set(cand.mint, {
            entrySlot: slot, entryPrice: price, peakPrice: price,
            stakeSol: stake, lastAddSlot: slot, probe: false,
            sellSent: false, tpDone: false,
          });
          cashLeft -= stake;
          slotsFree--;
        }
      }

      // Guardrail probe lane: reach 20+ round trips of >= 0.01 SOL.
      const needProbes = roundTrips + positions.size < 22 && slot - firstSlot >= p.probeAfterSlots;
      if (needProbes && slotsFree > 0 && freeCash > p.reserveCashSol + p.probeStakeSol) {
        for (const e of batch.events) {
          if (slotsFree <= 0) break;
          if (e.event !== 'TradeEvent' || !e.is_buy) continue;
          const mint = e.mint;
          if (positions.has(mint) || state.positions.has(mint) || everBought.has(mint)) continue;
          const c = state.curves.get(mint);
          if (c === undefined || c.complete) continue;
          const reserve = Number(c.real_quote_reserves) / SOL;
          if (reserve < 2 || reserve > 75) continue;
          const cap = Number(state.maxBuyLamports(mint)) / SOL;
          const stake = Math.min(p.probeStakeSol, cap * 0.95);
          if (stake < 0.015) continue;
          const price = priceOf(state, mint);
          orders.push({
            side: 'buy', mint,
            quote_lamports: BigInt(Math.floor(stake * SOL)),
            max_slippage_bps: 1500,
          });
          positions.set(mint, {
            entrySlot: slot, entryPrice: price, peakPrice: price,
            stakeSol: stake, lastAddSlot: slot, probe: true,
            sellSent: false, tpDone: false,
          });
          slotsFree--;
          break;
        }
      }

      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    },
  };
}
