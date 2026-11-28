// Wicked — the batch auction matcher.
//
// The matcher runs the epoch state machine off-chain and submits one
// `settleMatch` transaction per matched pair. It is deliberately the dumbest
// privileged component in the system:
//
//   * it holds NO keys — not a spending key, not a viewing key;
//   * it holds NO funds — output notes are committed to the traders' own tags;
//   * it has NO price discretion — execution is at the Schnorr-signed oracle
//     midpoint, so there is no price it could choose and nothing to extract;
//   * it CANNOT forge — settlement requires a valid signature from each trader
//     over that exact settlement;
//   * it CANNOT front-run within an epoch — orders are sealed commitments
//     until the reveal deadline, by which time the price is already fixed.
//
// WHAT IT DOES SEE, stated honestly: the revealed orders of an epoch, exactly
// as every dark pool operator sees its book, and the blinding factors of the
// notes involved. So it can infer aggregate direction across epochs. The
// mitigations, in deployment order, are: run it in a TEE; allow self-matching
// so a trader can prove their own pair; and the ledger 9 `claimContractCall`
// split-prover path, which removes its visibility entirely.
//
// Why pairwise and not an N-way batch: Compact unrolls every loop at compile
// time, so an N-way settlement circuit would hold N copies of the settlement
// body. Pairwise keeps proving cost constant no matter how deep the book gets.
// The auction is here; the chain settles pairs.

import { settlementAmounts, type Settlement } from '@wicked/sdk';
import type { Leg } from '../../../contracts/index.js';
import type { LegSecrets, MerklePath, SigBundle } from '../../../contracts/witnesses.js';

/** What a trader sends the matcher after the epoch price is fixed. */
export type RevealedIntent = {
  /** The opened order. The circuit re-seals it and checks it is live. */
  order: {
    side: bigint;
    assetId: Uint8Array;
    lots: bigint;
    limitPrice: bigint;
    expiry: bigint;
    owner: Uint8Array;
    salt: Uint8Array;
  };
  /** The trading key, as coordinates: JubjubPoint is opaque in Compact. */
  vkX: bigint;
  vkY: bigint;
  /** The note being consumed, with its blinding factor so the circuit can re-derive. */
  inputNote: { amount: bigint; r: Uint8Array };
  /** Blinding factors for the two outputs the trader precomputed. */
  proceedsR: Uint8Array;
  changeR: Uint8Array;
  /** Schnorr signature over `Notes_intentDigest(...)`. */
  signature: SigBundle;
  notePath: MerklePath;
  credential: LegSecrets['credential'];
};

export type MatchedPair = {
  assetId: Uint8Array;
  sellerLeg: Leg;
  buyerLeg: Leg;
  sellerSecrets: LegSecrets;
  buyerSecrets: LegSecrets;
  settlement: Settlement;
};

const toLeg = (i: RevealedIntent): Leg => ({
  side: i.order.side,
  lots: i.order.lots,
  limitPrice: i.order.limitPrice,
  orderExpiry: i.order.expiry,
  orderSalt: i.order.salt,
  owner: i.order.owner,
  vkX: i.vkX,
  vkY: i.vkY,
  inAmount: i.inputNote.amount,
  inR: i.inputNote.r,
  proceedsR: i.proceedsR,
  changeR: i.changeR,
});

const toSecrets = (i: RevealedIntent): LegSecrets => ({
  intentSig: i.signature,
  notePath: i.notePath,
  credential: i.credential,
});

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

export const SELL = 0n;
export const BUY = 1n;

/**
 * Pairs complementary revealed intents at the fixed midpoint.
 *
 * ALL-OR-NOTHING in whole lots, so only equal-size orders pair. Partial fills
 * would force every trader to pre-authorise a combinatorial set of output
 * notes at signing time, for flexibility block desks do not want — they
 * already trade in clips. Deleting the requirement deletes the complexity.
 *
 * Matching is price-time within a lot bucket: both sides execute at the same
 * exogenous midpoint, so there is no allocation advantage to trade away and
 * nothing for the matcher to sell.
 */
export class BatchMatcher {
  constructor(
    private readonly feeBps: bigint,
    private readonly marketClosed: boolean = false,
  ) {
    settlementAmounts(1n, 1n, feeBps);
  }

  match(intents: RevealedIntent[], price: bigint, now = BigInt(Math.floor(Date.now() / 1000))): MatchedPair[] {
    if (now < 0n) throw new Error('wicked: invalid matcher timestamp');
    const sells: RevealedIntent[] = [];
    const buys: RevealedIntent[] = [];
    for (const i of intents) {
      if (i.order.side !== SELL && i.order.side !== BUY) throw new Error('wicked: invalid order side');
      if (i.order.expiry <= now) continue;
      settlementAmounts(i.order.lots, price, this.feeBps);
      (i.order.side === SELL ? sells : buys).push(i);
    }

    // Best-priced first: the keenest seller and the keenest buyer pair first.
    sells.sort((a, b) => a.order.limitPrice < b.order.limitPrice ? -1 : a.order.limitPrice > b.order.limitPrice ? 1 : 0);
    buys.sort((a, b) => a.order.limitPrice > b.order.limitPrice ? -1 : a.order.limitPrice < b.order.limitPrice ? 1 : 0);

    const pairs: MatchedPair[] = [];
    const takenSellers = new Set<number>();
    const spentInputs = new Set<string>();
    const inputId = (intent: RevealedIntent): string => hex(intent.notePath.leaf);

    for (const buy of buys) {
      if (spentInputs.has(inputId(buy))) continue;
      const index = sells.findIndex(
        (sell, n) =>
          !takenSellers.has(n) &&
          !spentInputs.has(inputId(sell)) &&
          inputId(sell) !== inputId(buy) &&
          hex(sell.order.assetId) === hex(buy.order.assetId) &&
          sell.order.lots === buy.order.lots &&
          // A trader matching themselves would move value with no economic
          // content and is rejected by the contract anyway.
          hex(sell.order.owner) !== hex(buy.order.owner) &&
          this.priceAcceptable(sell.order.limitPrice, buy.order.limitPrice, price),
      );
      if (index < 0) continue;

      const sell = sells[index]!;
      takenSellers.add(index);
      spentInputs.add(inputId(sell));
      spentInputs.add(inputId(buy));

      pairs.push({
        assetId: buy.order.assetId,
        sellerLeg: toLeg(sell),
        buyerLeg: toLeg(buy),
        sellerSecrets: toSecrets(sell),
        buyerSecrets: toSecrets(buy),
        settlement: settlementAmounts(buy.order.lots, price, this.feeBps),
      });
    }

    return pairs;
  }

  /**
   * The matching rule, mirroring the circuit exactly.
   *
   * While the underlying market is open, both sides execute at the exogenous
   * midpoint. Once it closes, a Friday midpoint is a stale quote an informed
   * counterparty can pick off all weekend, so the contract stops honouring it
   * on its own and demands that the counterparties' limits overlap. Matching
   * anything the circuit would reject only wastes a proof, so this check is
   * kept identical rather than merely similar.
   */
  private priceAcceptable(sellLimit: bigint, buyLimit: bigint, price: bigint): boolean {
    if (this.marketClosed) {
      return buyLimit >= sellLimit && buyLimit >= price && price >= sellLimit;
    }
    return buyLimit >= price && price >= sellLimit;
  }
}
