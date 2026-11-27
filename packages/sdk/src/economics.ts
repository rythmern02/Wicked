// Wicked SDK — settlement arithmetic.
//
// This MUST agree with `settleMatch` exactly, down to the rounding. The
// contract recomputes every one of these amounts in-circuit from the lot count
// and the attested price, so a client that computes them differently does not
// get a worse fill — it gets a transaction that fails. Keeping the arithmetic
// in one place, named, is how that stays true.

export type Settlement = {
  /** lots x price, in quote minor units. */
  notional: bigint;
  /** Protocol fee per side: floor(notional x feeBps / 10000). */
  fee: bigint;
  /** What the seller receives in the quote asset. */
  sellerTake: bigint;
  /** What the buyer pays in the quote asset. */
  buyerGive: bigint;
};

const MAX_NOTE_AMOUNT = 1n << 64n;

/**
 * The economics of one settlement.
 *
 * Both sides pay the fee, so the protocol collects `2 x fee` and the note
 * system is short exactly that much — which is why the contract mints a
 * blinded treasury note for that amount. Value is conserved: the quote asset leaving the buyer's notes
 * equals what arrives in the seller's notes plus what the protocol keeps.
 *
 * Floor division matches the circuit's witness-assisted division, which is
 * constrained so only the floor passes.
 */
export const settlementAmounts = (lots: bigint, price: bigint, feeBps: bigint): Settlement => {
  if (lots <= 0n || lots >= 1n << 32n) throw new Error('wicked: lots must fit a positive Uint<32>');
  if (price <= 0n || price >= MAX_NOTE_AMOUNT) throw new Error('wicked: price must fit a positive Uint<64>');
  if (feeBps < 0n) throw new Error('wicked: fee rate must not be negative');
  if (feeBps > 500n) throw new Error('wicked: fee rate may not exceed 500 bps');

  const notional = lots * price;
  if (notional >= MAX_NOTE_AMOUNT) {
    throw new Error('wicked: notional exceeds the maximum note amount');
  }

  const fee = (notional * feeBps) / 10_000n;
  if (fee * 2n >= notional) throw new Error('wicked: fee would consume the trade');

  const buyerGive = notional + fee;
  if (buyerGive >= MAX_NOTE_AMOUNT) {
    throw new Error('wicked: notional plus fee exceeds the maximum note amount');
  }

  return { notional, fee, sellerTake: notional - fee, buyerGive };
};
