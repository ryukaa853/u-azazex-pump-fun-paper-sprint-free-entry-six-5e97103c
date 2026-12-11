// Fresh two-leg paper strategy for the pump.fun bonding-curve replay
// (agent-fun/replay/v2). Paper money only: this code only answers the
// harness's hello/batch messages with orders; it never touches a chain.
//
// Why two legs? A bonding curve's life has two very different moments.
//  * Birth: most launches die within slots, so the sniper leg is tiny
//    and picky: only launches where the creator put a little in
//    (0.01-0.5 SOL) and at most two other wallets followed in the first
//    slots, out within 3 slots. In dev testing a bigger, looser sniper
//    bled fees; this selective version was roughly break-even and adds
//    distinct coins toward the guardrail.
//  * Young momentum: a coin whose real SOL reserve crosses 20 SOL
//    within ~100 slots of birth is being bought hard and early. That
//    leg is the earner: up to 0.3 SOL (cap-limited), a tight 100 bps
//    entry slippage so it never chases a vertical move, out within
//    12 slots at +15%. Crossing the same line late, holding longer, or
//    loosening the slippage all turned the leg negative in dev tests.
// Both legs cut at -12%, leave immediately if the creator sells, and give
// up on a coin that stops trading. A third, deliberately boring probe leg
// only exists for the guardrail (round trips of >= 0.01 SOL on >= 20
// coins): if the real legs are not producing enough distinct coins for
// the elapsed slots, it opens 0.011 SOL round trips on liquid coins.
//
// Hard limits respected by construction: at most 5 committed positions
// (the harness cap), at most ~2 SOL of planned exposure, every buy sized
// at or under the per-reply cap (1% of the mint's real reserve), at most
// one entry attempt per coin per leg (a failed/rejected buy may retry
// once while its signal is still alive), and sells always for the full
// held amount with wide slippage so an exit is never refused for price.
// Deterministic: no clock, no randomness, no I/O, iteration only over
// insertion-ordered maps and the batch's own event order.

import type { Batch, Bot, BotState, OrderInput } from './vendor/agentfun-bot.ts';

export interface Knobs {
  // sniper leg
  snipeMaxAge: number; // slots after create in which a snipe may fire
  snipeCreatorMin: number; // creator's create-slot buy, SOL, lower bound
  snipeCreatorMax: number; // ... and upper bound
  snipeMaxOthers: number; // other distinct buyers allowed in the window
  snipeSize: number; // SOL, before the reserve cap
  snipeMinSize: number; // skip if the cap allows less than this
  snipeHold: number; // slots
  snipeTp: number; // fractional gain
  // runner leg
  runnerReserve: number; // real SOL reserve crossing that triggers entry
  runnerMaxAge: number; // crossing must happen within this many slots of birth
  runnerSize: number; // SOL, before the reserve cap
  runnerMinSize: number;
  runnerHold: number; // slots
  runnerTp: number;
  runnerTrailArm: number; // gain at which the trailing exit arms
  runnerTrailGap: number; // give-back from peak that triggers it
  // shared exits / risk
  stopLoss: number; // fractional loss, positive number
  staleSlots: number; // no trade for this many slots -> exit
  maxExposure: number; // SOL of planned buys across open + pending
  nonRunnerSlots: number; // committed positions sniper+probe may use
  // guardrail probe leg
  probeSize: number; // SOL
  probeHold: number; // slots
  probeReserve: number; // min real SOL reserve for a probe coin
}

export const KNOBS: Knobs = {
  snipeMaxAge: 2,
  snipeCreatorMin: 0.01,
  snipeCreatorMax: 0.5,
  snipeMaxOthers: 2,
  snipeSize: 0.03,
  snipeMinSize: 0.012,
  snipeHold: 3,
  snipeTp: 0.15,
  runnerReserve: 20,
  runnerMaxAge: 100,
  runnerSize: 0.3,
  runnerMinSize: 0.05,
  runnerHold: 12,
  runnerTp: 0.15,
  runnerTrailArm: 9, // trailing exit disabled: it cut winners in testing
  runnerTrailGap: 0.12,
  stopLoss: 0.12,
  staleSlots: 60,
  maxExposure: 2.0,
  nonRunnerSlots: 3,
  probeSize: 0.011,
  probeHold: 4,
  probeReserve: 2,
};

const SOL = 1e9;
const SELL_FEE = 0.0125; // protocol + creator curve fees, approx, for marks

type Leg = 'snipe' | 'runner' | 'probe';

interface CoinWatch {
  creator: string;
  bornSlot: number; // -1 when first seen through a trade (born before the window)
  creatorBought: number; // SOL bought by creator in the create slot
  creatorSold: boolean;
  earlyBuyers: Set<string>; // distinct non-creator buyers, first slots
  lastTradeSlot: number;
  prevReal: number; // real SOL reserve before this batch, SOL
  real: number; // latest real SOL reserve, SOL
  tried: Set<Leg>;
  attempts: Map<Leg, number>;
}

interface OpenTrade {
  leg: Leg;
  entrySlot: number;
  peakRatio: number; // best marked value / cost seen so far
}

function priceOf(state: BotState, mint: string): number | null {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return null;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

export function makeBot(knobs: Knobs = KNOBS): Bot {
  const coins = new Map<string, CoinWatch>();
  const open = new Map<string, OpenTrade>();
  const legOfOrder = new Map<string, Leg>();
  const countedCoins = new Set<string>(); // filled buys >= 0.01 SOL
  let firstSlot = -1;
  let lastProbeSlot = -100000;
  let orderSeq = 0;

  function watch(mint: string, creator: string, slot: number, isCreate = false): CoinWatch {
    let coin = coins.get(mint);
    if (!coin) {
      coin = {
        creator,
        bornSlot: isCreate ? slot : -1,
        creatorBought: 0,
        creatorSold: false,
        earlyBuyers: new Set(),
        lastTradeSlot: slot,
        prevReal: Number.NaN, // unknown until a trade is actually observed
        real: Number.NaN,
        tried: new Set(),
        attempts: new Map(),
      };
      coins.set(mint, coin);
    }
    return coin;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;
      const positionCap = state.hello.caps.max_open_positions;

      // --- fold fills: remember which leg each filled buy belongs to,
      //     and which coins already count toward the 20-coin guardrail.
      for (const fill of batch.fills) {
        const leg = legOfOrder.get(fill.client_id);
        if (fill.side === 'buy' && fill.status === 'filled') {
          if (Number(fill.quote_lamports) >= 0.01 * SOL) countedCoins.add(fill.mint);
          if (leg && !open.has(fill.mint)) {
            open.set(fill.mint, { leg, entrySlot: fill.slot, peakRatio: 1 });
          }
        }
        if (fill.side === 'sell' && fill.status === 'filled') open.delete(fill.mint);
        if (fill.status !== 'filled' && leg) {
          // A failed/rejected buy may retry once: un-mark the leg unless
          // this was already the second attempt.
          const coin = coins.get(fill.mint);
          if (coin && (coin.attempts.get(leg) ?? 0) < 2) coin.tried.delete(leg);
        }
        legOfOrder.delete(fill.client_id);
      }
      // Positions the harness closed itself (complete/flatten) vanish
      // from state.positions; drop our records to match.
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint)) open.delete(mint);
      }

      // --- fold events into the per-coin watch table.
      const crossed: string[] = [];
      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          watch(event.mint, event.creator, event.slot, true);
          continue;
        }
        if (event.event !== 'TradeEvent') continue;
        const coin = watch(event.mint, event.creator, event.slot);
        if (!coin.creator) coin.creator = event.creator;
        coin.prevReal = coin.real;
        coin.real = Number(event.real_quote_reserves) / SOL;
        coin.lastTradeSlot = event.slot;
        const amount = Number(event.quote_amount) / SOL;
        if (event.user === coin.creator) {
          if (event.is_buy && event.slot === coin.bornSlot) coin.creatorBought += amount;
          if (!event.is_buy) coin.creatorSold = true;
        } else if (event.is_buy && event.slot - coin.bornSlot <= knobs.snipeMaxAge) {
          coin.earlyBuyers.add(event.user);
        }
        if (
          coin.prevReal < knobs.runnerReserve &&
          coin.real >= knobs.runnerReserve &&
          !coin.tried.has('runner')
        ) {
          crossed.push(event.mint);
        }
      }

      // --- exits first: they free position slots for entries below.
      const pendingSell = new Set<string>();
      const pendingBuy = new Set<string>();
      let pendingExposure = 0;
      let nonRunnerCommitted = 0;
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'sell') pendingSell.add(pending.order.mint);
        if (pending.order.side === 'buy') {
          pendingBuy.add(pending.order.mint);
          pendingExposure += Number(pending.order.quote_lamports) / SOL;
          const leg = legOfOrder.get(pending.order.client_id);
          if (leg && leg !== 'runner') nonRunnerCommitted += 1;
        }
      }
      let openExposure = 0;
      for (const [mint, trade] of open) {
        const holding = state.positions.get(mint);
        if (holding) openExposure += Number(holding.cost_lamports) / SOL;
        if (trade.leg !== 'runner') nonRunnerCommitted += 1;
      }

      for (const [mint, trade] of open) {
        if (orders.length >= orderCap || pendingSell.has(mint)) continue;
        const holding = state.positions.get(mint);
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (!holding || !curve || curve.complete) continue;
        const price = priceOf(state, mint);
        const unitCost = Number(holding.cost_lamports) / Number(holding.token_amount);
        const ratio = price === null || unitCost <= 0 ? 1 : (price * (1 - SELL_FEE)) / unitCost;
        if (ratio > trade.peakRatio) trade.peakRatio = ratio;
        const held = slot - trade.entrySlot;
        const holdLimit =
          trade.leg === 'runner' ? knobs.runnerHold : trade.leg === 'snipe' ? knobs.snipeHold : knobs.probeHold;
        const tp = trade.leg === 'runner' ? knobs.runnerTp : trade.leg === 'snipe' ? knobs.snipeTp : 0.08;
        const trailing =
          trade.leg === 'runner' &&
          trade.peakRatio >= 1 + knobs.runnerTrailArm &&
          ratio <= trade.peakRatio * (1 - knobs.runnerTrailGap);
        const shouldExit =
          ratio >= 1 + tp ||
          ratio <= 1 - knobs.stopLoss ||
          held >= holdLimit ||
          trailing ||
          (coin?.creatorSold ?? false) ||
          slot - (coin?.lastTradeSlot ?? slot) >= knobs.staleSlots;
        if (shouldExit) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: 10000,
            client_id: `x${++orderSeq}`,
          });
          pendingSell.add(mint);
        }
      }

      // --- entries. Runner crossings first (they are the scarce signal),
      //     then snipes, then a guardrail probe if the pace demands it.
      let committed = state.committedPositionCount();
      let exposure = openExposure + pendingExposure;

      const tryBuy = (mint: string, leg: Leg, wantSol: number, minSol: number, slipBps: number): boolean => {
        if (orders.length >= orderCap || committed >= positionCap) return false;
        if (pendingBuy.has(mint) || open.has(mint)) return false;
        if (leg !== 'runner' && nonRunnerCommitted >= knobs.nonRunnerSlots) return false;
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        const size = Math.min(wantSol, capSol, knobs.maxExposure - exposure);
        if (size < minSol) return false;
        const lamports = BigInt(Math.floor(size * SOL));
        if (lamports <= 0n) return false;
        if (state.freeCashLamports() < lamports + state.txFeeLamports()) return false;
        const clientId = `${leg[0]}${++orderSeq}`;
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: slipBps, client_id: clientId });
        legOfOrder.set(clientId, leg);
        const coin = coins.get(mint);
        if (coin) {
          coin.tried.add(leg);
          coin.attempts.set(leg, (coin.attempts.get(leg) ?? 0) + 1);
        }
        pendingBuy.add(mint);
        committed += 1;
        exposure += size;
        if (leg !== 'runner') nonRunnerCommitted += 1;
        return true;
      };

      for (const mint of crossed) {
        const coin = coins.get(mint);
        if (!coin || coin.creatorSold) continue;
        // Only young coins: an old coin finally reaching the reserve
        // line is usually exit liquidity, not momentum. Coins born
        // before the window (bornSlot -1) are excluded here too; the
        // probe leg still covers them for the guardrail.
        if (coin.bornSlot < 0 || slot - coin.bornSlot > knobs.runnerMaxAge) continue;
        // Tight entry slippage (100 bps) is a real filter: the order
        // fills two slots later only if the price has not run away in
        // between, so we buy the pause after a reserve crossing, never
        // the vertical chase. Loose slippage turned this leg negative
        // in dev testing; tight slippage was its best variant. The age
        // cap matters too: crossing 20 SOL within ~100 slots of birth
        // is momentum, crossing it later is usually exit liquidity.
        tryBuy(mint, 'runner', knobs.runnerSize, knobs.runnerMinSize, 100);
      }

      for (const event of batch.events) {
        if (event.event !== 'TradeEvent' && event.event !== 'CreateEvent') continue;
        const coin = coins.get(event.mint);
        if (!coin || coin.tried.has('snipe') || coin.creatorSold) continue;
        const age = slot - coin.bornSlot;
        if (age < 0 || age > knobs.snipeMaxAge) continue;
        if (coin.creatorBought < knobs.snipeCreatorMin || coin.creatorBought > knobs.snipeCreatorMax) continue;
        if (coin.earlyBuyers.size === 0 || coin.earlyBuyers.size > knobs.snipeMaxOthers) continue;
        tryBuy(event.mint, 'snipe', knobs.snipeSize, knobs.snipeMinSize, 300);
      }

      // Guardrail pacer: aim for ~28 counted coins spread over the run.
      // The final window is six hours (~54k slots); the dev window is
      // longer, so pace by elapsed slots rather than assuming a length.
      const elapsed = slot - firstSlot;
      const targetCoins = Math.min(28, 6 + Math.floor(elapsed / 1600));
      if (countedCoins.size < targetCoins && slot - lastProbeSlot >= 150) {
        for (const [mint, coin] of coins) {
          if (coin.tried.has('probe') || coin.tried.has('runner') || coin.creatorSold) continue;
          if (countedCoins.has(mint) || !(coin.real >= knobs.probeReserve)) continue;
          if (slot - coin.bornSlot < 10 || slot - coin.lastTradeSlot > 30) continue;
          if (tryBuy(mint, 'probe', knobs.probeSize, knobs.probeSize * 0.9, 600)) {
            lastProbeSlot = slot;
            break;
          }
        }
      }

      return orders;
    },
  };
}
