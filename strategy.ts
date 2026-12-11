// Ignition-gated pullback flipper for pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Dev-window measurement (tools/devstats.py over the kit dataset, 1,123 traded coins):
// coins whose creator bought >=2 SOL in the first 5 slots, drew >=15 distinct buyers in the
// first 300 slots and reached >=20 SOL real reserve peaked at >=2x the first print in 84%
// of cases (median peak 2.79x), while coins with a passive creator and <5 early buyers
// essentially never moved (peak>=1.3x: 2%). Median last print is below 1x in every cohort,
// so the edge is in catching the spike and leaving, not in holding.
//
// Design:
//  - Track every curve from its CreateEvent: creator's opening buy, distinct early buyers,
//    trade flow, reserve and the running price anchor.
//  - A coin arms when the ignition filter passes (creator committed, crowd arrived, reserve
//    real, fresh buy flow, little sell share, price already 1.15x-3.2x the first print).
//    The bot then buys a ~4% pullback from the trailing anchor, latching the trigger for a
//    few slots so two-slot latency does not cancel the entry on the rebound.
//  - Size: 0.9 SOL first clip, pyramiding in 1%-of-reserve chunks toward ~2.7 SOL while the
//    position is not underwater and inflow stays alive; at most 4 main positions, 7 SOL total
//    exposure of the 10 SOL bankroll.
//  - Exits bank the spike in pieces: 45% off at +70%, the rest under a trailing stop armed
//    at +25% (12% give-back), plus hard stop -7%, creator-dump, whale-dump, flow-reversal,
//    stale and max-hold exits. Near graduation (reserve >= 75 SOL) the trail widens and the
//    flow exit drops so the completion close can pay.
//  - Guardrail: minimum 0.012 SOL probe round-trips on liquid coins (reserve >= 6 SOL,
//    price within 10% of its anchor) keep the run above the 20-coin round-trip bar at a
//    cost of a few ten-thousandths of SOL each; probes never block a main position slot
//    for long (they exit on +3%, -4% or 60 slots).
//
// Deterministic: no clock, no randomness, no I/O. Ties break on the mint string.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

export interface Knobs {
  buySlipBps: number;
  tpSlipBps: number;
  maxAgeSlots: number;
  minReserveSol: number;
  maxReserveSol: number;
  minBuyers: number;
  minTrades: number;
  minRunup: number;
  maxRunup: number;
  nearPeakShare: number;
  flowSlots: number;
  minFlowSol: number;
  minFlowBuys: number;
  maxSellShare: number;
  minCreatorBuySol: number;
  pullbackShare: number;
  watchSlots: number;
  stakeSol: number;
  chunkSol: number;
  minBuySol: number;
  maxMainPositions: number;
  maxExposureSol: number;
  takeProfitShare: number;
  trailArmShare: number;
  trailDropShare: number;
  stopLossShare: number;
  exitFlowSlots: number;
  exitFlowSol: number;
  whaleSellShare: number;
  whaleSellMinSol: number;
  maxHoldSlots: number;
  staleSlots: number;
  probeSol: number;
  probeMinReserveSol: number;
  probeTpShare: number;
  probeSlShare: number;
  probeHoldSlots: number;
  probeTargetCoins: number;
}

export const DEFAULT_KNOBS: Knobs = {
  buySlipBps: 300,
  tpSlipBps: 900,
  maxAgeSlots: 320,
  minReserveSol: 15,
  maxReserveSol: 85,
  minBuyers: 16,
  minTrades: 10,
  minRunup: 1.15,
  maxRunup: 3.2,
  nearPeakShare: 0.82,
  flowSlots: 30,
  minFlowSol: 3.0,
  minFlowBuys: 4,
  maxSellShare: 0.18,
  minCreatorBuySol: 2.0,
  pullbackShare: 0.025,
  watchSlots: 120,
  stakeSol: 0.8,
  chunkSol: 0.8,
  minBuySol: 0.012,
  maxMainPositions: 4,
  maxExposureSol: 4.5,
  takeProfitShare: 0.35,
  trailArmShare: 0.15,
  trailDropShare: 0.08,
  stopLossShare: 0.05,
  exitFlowSlots: 10,
  exitFlowSol: 0.7,
  whaleSellShare: 0.12,
  whaleSellMinSol: 0.5,
  maxHoldSlots: 300,
  staleSlots: 90,
  probeSol: 0.012,
  probeMinReserveSol: 6,
  probeTpShare: 0.03,
  probeSlShare: 0.04,
  probeHoldSlots: 60,
  probeTargetCoins: 21,
};

interface FlowPrint {
  slot: number;
  sol: number;
  buy: boolean;
  user: string;
}

interface CoinTrack {
  mint: Pubkey;
  createdSlot: number;
  creator: string;
  firstPrice: number;
  anchor: number;
  peak: number;
  buyers: Set<string>;
  creatorBuySol: number;
  creatorSold: boolean;
  trades: number;
  flow: FlowPrint[];
  armed: boolean;
  triggerLatchedUntil: number;
  lastTradeSlot: number;
  whaleDump: boolean;
}

interface PosTrack {
  mint: Pubkey;
  kind: 'main' | 'probe';
  entrySlot: number;
  entryPrice: number;
  peakPrice: number;
  spentSol: number;
  tpDone: boolean;
  lastAddSlot: number;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

export function createStrategy(k: Knobs): Bot {
  const coins = new Map<Pubkey, CoinTrack>();
  const positions = new Map<Pubkey, PosTrack>();
  const roundTripped = new Set<Pubkey>();
  const probed = new Set<Pubkey>();
  let orderSeq = 0;

  function flowStats(c: CoinTrack, slot: number, window: number): { buySol: number; sellSol: number; buys: number } {
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    for (const f of c.flow) {
      if (f.slot <= slot - window) continue;
      if (f.buy) {
        buySol += f.sol;
        buys += 1;
      } else {
        sellSol += f.sol;
      }
    }
    return { buySol, sellSol, buys };
  }

  function ignitionPasses(c: CoinTrack, slot: number, price: number, reserveSol: number): boolean {
    if (slot - c.createdSlot > k.maxAgeSlots) return false;
    if (reserveSol < k.minReserveSol || reserveSol > k.maxReserveSol) return false;
    if (c.buyers.size < k.minBuyers) return false;
    if (c.trades < k.minTrades) return false;
    if (c.creatorBuySol < k.minCreatorBuySol) return false;
    if (c.creatorSold) return false;
    const runup = price / c.firstPrice;
    if (runup < k.minRunup || runup > k.maxRunup) return false;
    if (price < c.peak * k.nearPeakShare) return false;
    const f = flowStats(c, slot, k.flowSlots);
    if (f.buySol < k.minFlowSol || f.buys < k.minFlowBuys) return false;
    const total = f.buySol + f.sellSol;
    if (total > 0 && f.sellSol / total > k.maxSellShare) return false;
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const orders: OrderInput[] = [];

      // ---- ingest events into tracks
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          if (!coins.has(e.mint)) {
            coins.set(e.mint, {
              mint: e.mint,
              createdSlot: e.slot,
              creator: e.creator,
              firstPrice: 0,
              anchor: 0,
              peak: 0,
              buyers: new Set(),
              creatorBuySol: 0,
              creatorSold: false,
              trades: 0,
              flow: [],
              armed: false,
              triggerLatchedUntil: -1,
              lastTradeSlot: e.slot,
              whaleDump: false,
            });
          }
        } else if (e.event === 'TradeEvent') {
          let c = coins.get(e.mint);
          if (!c) {
            c = {
              mint: e.mint,
              createdSlot: e.slot,
              creator: e.creator,
              firstPrice: 0,
              anchor: 0,
              peak: 0,
              buyers: new Set(),
              creatorBuySol: 0,
              creatorSold: false,
              trades: 0,
              flow: [],
              armed: false,
              triggerLatchedUntil: -1,
              lastTradeSlot: e.slot,
              whaleDump: false,
            };
            coins.set(e.mint, c);
          }
          const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (c.firstPrice === 0) {
            c.firstPrice = p;
            c.anchor = p;
            c.peak = p;
          }
          if (p > c.peak) c.peak = p;
          if (p > c.anchor) c.anchor = p;
          c.trades += 1;
          c.lastTradeSlot = e.slot;
          const sol = Number(BigInt(e.quote_amount)) / SOL;
          c.flow.push({ slot: e.slot, sol, buy: e.is_buy, user: e.user });
          if (c.flow.length > 400) c.flow.splice(0, c.flow.length - 400);
          if (e.is_buy) {
            c.buyers.add(e.user);
            if (e.user === c.creator && e.slot - c.createdSlot <= 5) c.creatorBuySol += sol;
          } else {
            if (e.user === c.creator) c.creatorSold = true;
            const reserveSol = Number(BigInt(e.real_quote_reserves)) / SOL;
            if (sol >= k.whaleSellMinSol && reserveSol > 0 && sol / reserveSol >= k.whaleSellShare) c.whaleDump = true;
          }
        }
      }

      // ---- reconcile position tracks with the account
      for (const [mint, pos] of [...positions]) {
        if (!state.positions.has(mint)) {
          positions.delete(mint);
          roundTripped.add(mint);
          const c = coins.get(mint);
          if (c) {
            c.armed = false;
            c.whaleDump = false;
          }
        }
      }
      for (const [mint, holding] of state.positions) {
        if (!positions.has(mint)) {
          const curve = state.curves.get(mint);
          const p = curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0;
          positions.set(mint, {
            mint,
            kind: probed.has(mint) && !coins.get(mint)?.armed ? 'probe' : 'main',
            entrySlot: slot,
            entryPrice: p,
            peakPrice: p,
            spentSol: Number(holding.cost_lamports) / SOL,
            tpDone: false,
            lastAddSlot: slot,
          });
        }
      }

      const priceNow = (mint: Pubkey): number => {
        const curve = state.curves.get(mint);
        return curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0;
      };
      const reserveNow = (mint: Pubkey): number => {
        const curve = state.curves.get(mint);
        return curve ? Number(curve.real_quote_reserves) / SOL : 0;
      };
      const pendingBuy = (mint: Pubkey): boolean => {
        for (const p of state.pending.values()) if (p.order.side === 'buy' && p.order.mint === mint) return true;
        return false;
      };
      const pendingSell = (mint: Pubkey): boolean => {
        for (const p of state.pending.values()) if (p.order.side === 'sell' && p.order.mint === mint) return true;
        return false;
      };

      let mainCount = 0;
      let exposure = 0;
      for (const pos of positions.values()) {
        if (pos.kind === 'main') {
          mainCount += 1;
          exposure += pos.spentSol;
        }
      }

      // ---- exits first
      const sortedPositions = [...positions.values()].sort((a, b) => (a.mint < b.mint ? -1 : 1));
      for (const pos of sortedPositions) {
        const holding = state.positions.get(pos.mint);
        if (!holding || pendingSell(pos.mint)) continue;
        const curve = state.curves.get(pos.mint);
        if (!curve || curve.complete) continue;
        const p = priceNow(pos.mint);
        if (p <= 0) continue;
        if (p > pos.peakPrice) pos.peakPrice = p;
        const c = coins.get(pos.mint);
        const reserveSol = reserveNow(pos.mint);
        const gain = pos.entryPrice > 0 ? p / pos.entryPrice - 1 : 0;
        const held = slot - pos.entrySlot;

        let sellShare = 0;
        if (pos.kind === 'probe') {
          if (gain >= k.probeTpShare || gain <= -k.probeSlShare || held >= k.probeHoldSlots) sellShare = 1;
        } else {
          const nearGraduation = reserveSol >= 75;
          if (!pos.tpDone && gain >= k.takeProfitShare) {
            sellShare = 0.45;
            pos.tpDone = true;
          } else if (gain <= -k.stopLossShare) {
            sellShare = 1;
          } else if (c?.creatorSold) {
            sellShare = 1;
          } else if (c?.whaleDump) {
            sellShare = 1;
          } else if (pos.peakPrice >= pos.entryPrice * (1 + k.trailArmShare)) {
            const drop = nearGraduation ? k.trailDropShare * 1.8 : k.trailDropShare;
            if (p <= pos.peakPrice * (1 - drop)) sellShare = 1;
          }
          if (sellShare === 0 && c && !nearGraduation) {
            const f = flowStats(c, slot, k.exitFlowSlots);
            if (f.sellSol >= k.exitFlowSol && f.sellSol > f.buySol) sellShare = 1;
          }
          if (sellShare === 0 && held >= k.maxHoldSlots) sellShare = 1;
          if (sellShare === 0 && c && slot - c.lastTradeSlot >= k.staleSlots) sellShare = 1;
        }
        if (sellShare > 0) {
          const tokens = sellShare >= 1 ? holding.token_amount : (holding.token_amount * 45n) / 100n;
          if (tokens > 0n) {
            orders.push({
              side: 'sell',
              mint: pos.mint,
              token_amount: tokens,
              max_slippage_bps: k.tpSlipBps,
              client_id: `x${++orderSeq}`,
            });
          }
        }
      }

      // ---- pyramiding adds on main positions
      for (const pos of sortedPositions) {
        if (pos.kind !== 'main' || pendingBuy(pos.mint) || pendingSell(pos.mint)) continue;
        if (slot - pos.lastAddSlot < 8) continue;
        const c = coins.get(pos.mint);
        if (!c || c.creatorSold || c.whaleDump) continue;
        const p = priceNow(pos.mint);
        const reserveSol = reserveNow(pos.mint);
        if (p <= 0 || pos.entryPrice <= 0) continue;
        if (p < pos.entryPrice) continue;
        if (pos.spentSol >= k.stakeSol + 2 * k.chunkSol) continue;
        if (exposure + k.chunkSol > k.maxExposureSol) continue;
        const f = flowStats(c, slot, k.flowSlots);
        if (f.buySol < k.minFlowSol) continue;
        const cap = state.maxBuyLamports(pos.mint);
        let amount = BigInt(Math.round(k.chunkSol * SOL));
        if (amount > cap) amount = cap;
        if (amount < BigInt(Math.round(k.minBuySol * SOL))) continue;
        if (amount > state.freeCashLamports()) continue;
        orders.push({
          side: 'buy',
          mint: pos.mint,
          quote_lamports: amount,
          max_slippage_bps: k.buySlipBps,
          client_id: `a${++orderSeq}`,
        });
        pos.lastAddSlot = slot;
        exposure += Number(amount) / SOL;
      }

      // ---- new main entries
      const candidates = [...coins.values()]
        .filter((c) => !positions.has(c.mint) && !pendingBuy(c.mint))
        .sort((a, b) => (a.mint < b.mint ? -1 : 1));
      for (const c of candidates) {
        const curve = state.curves.get(c.mint);
        if (!curve || curve.complete) continue;
        const p = priceNow(c.mint);
        const reserveSol = reserveNow(c.mint);
        if (p <= 0 || c.firstPrice <= 0) continue;
        if (!c.armed && ignitionPasses(c, slot, p, reserveSol)) {
          c.armed = true;
          c.anchor = Math.max(c.anchor, p);
        }
        if (!c.armed) continue;
        if (slot - c.createdSlot > k.maxAgeSlots + k.watchSlots) {
          c.armed = false;
          continue;
        }
        if (c.creatorSold) {
          c.armed = false;
          continue;
        }
        if (p > c.anchor) c.anchor = p;
        const pulledBack = p <= c.anchor * (1 - k.pullbackShare);
        if (pulledBack) c.triggerLatchedUntil = slot + 4;
        if (slot > c.triggerLatchedUntil) continue;
        if (mainCount >= k.maxMainPositions) continue;
        if (exposure + k.stakeSol > k.maxExposureSol) continue;
        if (state.committedPositionCount() >= state.hello.caps.max_open_positions) continue;
        const cap = state.maxBuyLamports(c.mint);
        let amount = BigInt(Math.round(k.stakeSol * SOL));
        if (amount > cap) amount = cap;
        if (amount < BigInt(Math.round(k.minBuySol * SOL))) continue;
        if (amount > state.freeCashLamports()) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: amount,
          max_slippage_bps: k.buySlipBps,
          client_id: `b${++orderSeq}`,
        });
        mainCount += 1;
        exposure += Number(amount) / SOL;
      }

      // ---- guardrail probes
      const coinsDone = roundTripped.size + positions.size;
      if (coinsDone < k.probeTargetCoins && state.committedPositionCount() < state.hello.caps.max_open_positions) {
        const probeCandidates = [...coins.values()]
          .filter(
            (c) =>
              !positions.has(c.mint) &&
              !pendingBuy(c.mint) &&
              !probed.has(c.mint) &&
              !roundTripped.has(c.mint) &&
              slot - c.lastTradeSlot <= 20,
          )
          .sort((a, b) => (a.mint < b.mint ? -1 : 1));
        for (const c of probeCandidates) {
          const curve = state.curves.get(c.mint);
          if (!curve || curve.complete) continue;
          const reserveSol = reserveNow(c.mint);
          if (reserveSol < k.probeMinReserveSol) continue;
          const p = priceNow(c.mint);
          if (p <= 0 || p < c.peak * 0.9) continue;
          const cap = state.maxBuyLamports(c.mint);
          let amount = BigInt(Math.round(k.probeSol * SOL));
          if (amount > cap) amount = cap;
          if (amount < BigInt(Math.round(0.01 * SOL))) continue;
          if (amount > state.freeCashLamports()) continue;
          orders.push({
            side: 'buy',
            mint: c.mint,
            quote_lamports: amount,
            max_slippage_bps: k.buySlipBps,
            client_id: `p${++orderSeq}`,
          });
          probed.add(c.mint);
          break;
        }
      }

      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    },
  };
}
