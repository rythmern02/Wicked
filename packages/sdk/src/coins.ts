// Wicked SDK — deposit coins.
//
// ---------------------------------------------------------------------------
// THE ONE RULE FOR DEPOSITS
// ---------------------------------------------------------------------------
// The coin handed to `deposit` is NOT a coin from the depositor's wallet. It
// describes a NEW coin the transaction creates for the contract; the wallet
// balances it from whichever of its own coins it selects and takes change back
// under fresh nonces.
//
// So its nonce must be freshly sampled, uniformly at random, and never copied
// from a wallet coin. That single property is what makes it safe for the
// contract to store the coin publicly in `vault`: the nonce then appears in no
// commitment but the contract's, so the stored coin links to nobody.
//
// Copy a wallet coin's nonce instead and you hand that nonce to everyone who
// already knows the wallet coin — its issuer, for one — and they can then
// follow the deposit and everything derived from it. Re-noncing on the way in
// does not undo this: whoever knows the old nonce can derive the new one.

import { randomBytes32 } from './crypto.js';

/** A shielded coin description, in the shape the generated contract expects. */
export type ShieldedCoin = {
  nonce: Uint8Array;
  color: Uint8Array;
  value: bigint;
};

/**
 * Builds a fresh deposit coin.
 *
 * Any amount works and no coin splitting is needed: the wallet pays for it out
 * of whatever it holds.
 */
export const freshDepositCoin = (color: Uint8Array, value: bigint): ShieldedCoin => {
  if (value <= 0n) throw new Error('wicked: deposit value must be positive');
  if (value >= 1n << 64n) throw new Error('wicked: deposit exceeds the maximum note amount');
  return { nonce: randomBytes32(), color, value };
};
