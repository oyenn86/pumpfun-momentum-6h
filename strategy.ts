// Momentum-with-confirmation strategy for the pump.fun 6h paper replay.
//
// Idea: round-trip fees are roughly 2.5% plus slippage over the 2-slot
// latency, so only coins already moving on broad buy flow are worth chasing,
// and only in small size (0.04 SOL of 10 SOL paper capital). Exits are fast:
// take-profit, a trailing stop once in profit, a hard stop-loss, and time
// stops, because pump.fun momentum decays in minutes. Each mint is entered
// at most once, which also builds the 20 distinct round trips the
// guardrails ask for; late in the window the entry bar drops and size
// shrinks if that count is still short. Fully deterministic: no clock, no
// randomness, decisions depend only on harness messages.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const WINDOW_SLOTS = 160; // flow / momentum lookback (~64 seconds)
const BASE_SIZE = 40_000_000n; // 0.04 SOL
const QUAL_SIZE = 18_000_000n; // 0.018 SOL while chasing the round-trip count
const MIN_SIZE = 12_000_000n; // safely above the 0.01 SOL round-trip floor
const TAKE_PROFIT = 0.18;
const TRAIL_ARM = 0.1;
const TRAIL_GIVEBACK = 0.06;
const STOP_LOSS = -0.12;
const SOFT_TIME_SLOTS = 900;
const HARD_TIME_SLOTS = 2400;

interface TradeTick {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface MintTrack {
  ticks: TradeTick[];
  lastSlot: number;
}

interface PositionMeta {
  sinceSlot: number;
  peakRatio: number;
  sellSent: boolean;
}

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken <= 0n || virtualQuote <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

export function createStrategy(): Bot {
  const tracks = new Map<Pubkey, MintTrack>();
  const entered = new Set<Pubkey>();
  const roundTripped = new Set<Pubkey>();
  const boughtCost = new Map<Pubkey, bigint>();
  const meta = new Map<Pubkey, PositionMeta>();
  let startSlot: number | null = null;

  function track(mint: Pubkey): MintTrack {
    let t = tracks.get(mint);
    if (t === undefined) {
      t = { ticks: [], lastSlot: 0 };
      tracks.set(mint, t);
    }
    return t;
  }

  function ingest(state: BotState, batch: Batch): Set<Pubkey> {
    const traded = new Set<Pubkey>();
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy') {
        boughtCost.set(fill.mint, (boughtCost.get(fill.mint) ?? 0n) + BigInt(fill.quote_lamports));
        if (!meta.has(fill.mint)) {
          meta.set(fill.mint, { sinceSlot: batch.slot, peakRatio: 0, sellSent: false });
        }
      } else {
        const cost = boughtCost.get(fill.mint) ?? 0n;
        if (cost >= 10_000_000n) roundTripped.add(fill.mint);
        if (!state.positions.has(fill.mint)) {
          meta.delete(fill.mint);
          boughtCost.delete(fill.mint);
        }
      }
    }
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const t = track(e.mint);
      t.lastSlot = batch.slot;
      t.ticks.push({
        slot: batch.slot,
        isBuy: e.is_buy,
        sol: Number(BigInt(e.quote_amount)) / 1e9,
        user: e.user,
        price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
      });
      while (t.ticks.length > 0 && batch.slot - t.ticks[0].slot > WINDOW_SLOTS) t.ticks.shift();
      if (t.ticks.length > 400) t.ticks.splice(0, t.ticks.length - 400);
      traded.add(e.mint);
    }
    // Keep memory bounded on a 6h stream: drop stale, unheld tracks.
    if (tracks.size > 6000) {
      for (const [mint, t] of tracks) {
        if (batch.slot - t.lastSlot > 4000 && !state.positions.has(mint)) tracks.delete(mint);
      }
    }
    return traded;
  }

  function flow(mint: Pubkey, slot: number): { buy: number; sell: number; buyers: number; change: number } {
    const t = tracks.get(mint);
    if (t === undefined || t.ticks.length === 0) return { buy: 0, sell: 0, buyers: 0, change: 0 };
    let buy = 0;
    let sell = 0;
    const buyers = new Set<string>();
    for (const tick of t.ticks) {
      if (tick.isBuy) {
        buy += tick.sol;
        buyers.add(tick.user);
      } else {
        sell += tick.sol;
      }
    }
    // Momentum versus the oldest tick at least 40 slots back.
    const now = t.ticks[t.ticks.length - 1].price;
    let ref = 0;
    for (const tick of t.ticks) {
      if (slot - tick.slot >= 40 && tick.price > 0) {
        ref = tick.price;
        break;
      }
    }
    const change = ref > 0 && now > 0 ? now / ref - 1 : 0;
    return { buy, sell, buyers: buyers.size, change };
  }

  function exits(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const m = meta.get(mint) ?? { sinceSlot: batch.slot, peakRatio: 0, sellSent: false };
      meta.set(mint, m);
      if (m.sellSent) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || holding.cost_lamports <= 0n) continue;
      const value = Number(holding.token_amount) * price;
      const ratio = value / Number(holding.cost_lamports) - 1;
      if (ratio > m.peakRatio) m.peakRatio = ratio;
      const held = batch.slot - m.sinceSlot;
      const f = flow(mint, batch.slot);
      const flowTurned = held > 120 && f.sell > f.buy * 1.6 && f.sell > 0.25;
      const shouldSell =
        ratio >= TAKE_PROFIT ||
        ratio <= STOP_LOSS ||
        (m.peakRatio >= TRAIL_ARM && ratio <= m.peakRatio - TRAIL_GIVEBACK) ||
        (held >= SOFT_TIME_SLOTS && ratio < 0.05) ||
        held >= HARD_TIME_SLOTS ||
        (flowTurned && ratio < 0.03);
      if (shouldSell) {
        m.sellSent = true;
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: 900,
        });
      }
    }
    return orders;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      if (startSlot === null) startSlot = batch.slot;
      const elapsed = batch.slot - startSlot;
      const traded = ingest(state, batch);
      const orders = exits(state, batch);

      // Equity guard: stop opening normal positions well before the 50%
      // drawdown guardrail could ever be threatened.
      let equity = Number(state.cash);
      for (const [mint, holding] of state.positions) {
        const curve = state.curves.get(mint);
        if (curve !== undefined) {
          equity += Number(holding.token_amount) * priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        }
      }
      const qualifying = elapsed > 25_000 && roundTripped.size + state.positions.size < 20;
      if (elapsed > 52_000) return orders;
      if (equity < Number(7n * SOL) && !qualifying) return orders;

      const maxPositions = state.hello.caps.max_open_positions;
      let committed = state.committedPositionCount();
      let freeCash = state.freeCashLamports();
      const candidates: { mint: Pubkey; score: number; size: bigint }[] = [];

      for (const mint of traded) {
        if (entered.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const reserve = curve.real_quote_reserves;
        const minReserve = qualifying ? 1_400_000_000n : 2_000_000_000n;
        if (reserve < minReserve || reserve > 70n * SOL) continue;
        if (curve.trades < (qualifying ? 5 : 8)) continue;
        const f = flow(mint, batch.slot);
        const minChange = qualifying ? 0.02 : 0.06;
        const maxChange = qualifying ? 0.9 : 0.7;
        if (f.change < minChange || f.change > maxChange) continue;
        if (f.buy < (qualifying ? 0.15 : 0.3)) continue;
        if (f.buy > 8) continue; // overheated window: likely buying the top
        if (f.buy < f.sell * (qualifying ? 1.3 : 1.8)) continue;
        if (f.buyers < (qualifying ? 3 : 4)) continue;
        const cap = (state.maxBuyLamports(mint) * 9n) / 10n;
        let size = qualifying ? QUAL_SIZE : BASE_SIZE;
        if (size > cap) size = cap;
        if (size < MIN_SIZE) continue;
        candidates.push({ mint, score: f.change * Math.min(f.buy, 3), size });
      }

      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      for (const c of candidates) {
        if (committed >= maxPositions) break;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (c.size + state.txFeeLamports() > freeCash) continue;
        entered.add(c.mint);
        committed += 1;
        freeCash -= c.size + state.txFeeLamports();
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: c.size, max_slippage_bps: 600 });
      }
      return orders;
    },
  };
}
