// Per-mint trade-flow tracking for the inflow signal.
//
// The strategy keeps, for every mint it has seen, a rolling list of
// recent trades (slot, side, SOL size, trader, post-trade price). The
// entry gate then asks one question of that list: over the lookback
// window, was the flow a broad-based buy wave -- net inflow, a high
// buy share, many distinct buyers, price rising but not vertical?
//
// Ticks older than the window are pruned lazily with a head index so
// appending stays O(1); the array is compacted only once the dead
// prefix grows large. Everything here is a pure function of the batch
// stream: no clock, no randomness, no I/O, so the grader's two
// executions see identical inputs and produce identical orders.

export interface Tick {
  slot: number;
  buy: boolean;
  quote: number; // SOL
  user: string;
  price: number;
}

export interface MintTrack {
  createdSlot: number | null;
  ticks: Tick[];
  head: number;
  lastTradeSlot: number;
  complete: boolean;
  creator: string | null;
  creatorSold: boolean;
}

export function newMintTrack(): MintTrack {
  return {
    createdSlot: null,
    ticks: [],
    head: 0,
    lastTradeSlot: -1,
    complete: false,
    creator: null,
    creatorSold: false,
  };
}

// Bonding-curve spot price from virtual reserves, in SOL per token
// (scaled by the reserves' own units; only ratios are ever used).
export function priceFromReserves(
  virtualQuoteReserves: number,
  virtualTokenReserves: number,
): number {
  if (virtualTokenReserves <= 0) return 0;
  return virtualQuoteReserves / virtualTokenReserves;
}

// Append one trade and drop ticks that have aged out of every window
// the strategy reads (the flow window, with a floor so the sell-flip
// exit still sees a little history on quiet coins).
export function recordTick(
  track: MintTrack,
  tick: Tick,
  nowSlot: number,
  windowSlots: number,
): void {
  track.ticks.push(tick);
  track.lastTradeSlot = tick.slot;
  const cutoff = nowSlot - Math.max(windowSlots, 1500);
  while (track.head < track.ticks.length && track.ticks[track.head].slot < cutoff) {
    track.head++;
  }
  if (track.head > 4096) {
    track.ticks.splice(0, track.head);
    track.head = 0;
  }
}

export interface FlowWindow {
  buyVol: number;
  sellVol: number;
  buyers: number;
  firstPrice: number;
  lastPrice: number;
}

// Aggregate the trades inside [slot - windowSlots, slot]. Walks the
// tick list backwards from the newest trade and stops at the first
// tick older than the window, so the cost is proportional to the
// window's trade count, not the mint's whole history. firstPrice is
// the oldest in-window trade price, lastPrice the newest; both stay
// 0 when the window is empty, which callers treat as "no signal".
export function flowWindow(
  track: MintTrack,
  slot: number,
  windowSlots: number,
): FlowWindow {
  const from = slot - windowSlots;
  let buyVol = 0;
  let sellVol = 0;
  let firstPrice = 0;
  let lastPrice = 0;
  const buyers = new Set<string>();
  for (let i = track.ticks.length - 1; i >= track.head; i--) {
    const tick = track.ticks[i];
    if (tick.slot < from) break;
    if (lastPrice === 0) lastPrice = tick.price;
    firstPrice = tick.price;
    if (tick.buy) {
      buyVol += tick.quote;
      buyers.add(tick.user);
    } else {
      sellVol += tick.quote;
    }
  }
  return { buyVol, sellVol, buyers: buyers.size, firstPrice, lastPrice };
}

// Share of in-window volume that was buying; 0 on an empty window.
export function buyShare(flow: FlowWindow): number {
  const total = flow.buyVol + flow.sellVol;
  return total > 0 ? flow.buyVol / total : 0;
}

// Price change across the window as a fraction (0.1 = +10%).
export function windowRise(flow: FlowWindow): number {
  if (flow.firstPrice <= 0) return 0;
  return flow.lastPrice / flow.firstPrice - 1;
}
