// Wicked SDK — the account key hierarchy.
//
// ---------------------------------------------------------------------------
// ONE SECRET PER JOB
// ---------------------------------------------------------------------------
// If identity, spending authority and commitment blinding all came from one
// secret, then opening any single commitment would hand over the rest. So a
// Wicked account derives three independent keys, and they are not
// interchangeable:
//
//   spend   — a Jubjub Schnorr scalar. Signs settlement intents and
//             withdrawals. In production this lives in an HSM or MPC cluster
//             and never leaves it. It is the ONLY key that can move value.
//
//   view    — the master viewing key. Decrypts the account's own note history
//             so a client can show a balance. It cannot spend, by
//             construction: it is not a Jubjub scalar at all.
//
//   local   — the 32-byte secret the contract hashes into an admin tag. Only
//             the operator's own account uses it for anything.
//
// `vk_audit` is derived FROM the viewing key, downward, for a fixed window and
// asset. A one-way derivation means an auditor key cannot climb back up to the
// viewing key, let alone to the spending key. See `viewkeys.ts`.

import { pureCircuits } from '../../../contracts/index.js';
import {
  generateKeyPair,
  keyPairFromScalar,
  randomBytes32,
  type KeyPair,
} from './crypto.js';

export type WickedAccount = {
  /** Signs intents and withdrawals. The only key that can move value. */
  readonly spend: KeyPair;
  /** Decrypts this account's note history. Cannot spend. */
  readonly viewKey: Uint8Array;
  /** 32-byte local secret, hashed in-circuit into the admin tag. */
  readonly localSecret: Uint8Array;
  /**
   * The account's on-chain tag: `persistentHash("wicked:owner:v1", vkX, vkY)`.
   *
   * It is simultaneously the owner field sealed inside every note this account
   * holds, and the `accountTag` the issuer binds a credential to. Those being
   * the same value is what stops a credential from acting as a generic venue
   * pass that could be presented alongside somebody else's note.
   */
  readonly ownerTag: Uint8Array;
};

const deriveOwnerTag = (spend: KeyPair): Uint8Array =>
  pureCircuits.Notes_ownerTag(spend.x, spend.y);

/** Creates an account with freshly generated keys. */
export const createAccount = (): WickedAccount => {
  const spend = generateKeyPair();
  return {
    spend,
    viewKey: randomBytes32(),
    localSecret: randomBytes32(),
    ownerTag: deriveOwnerTag(spend),
  };
};

/** Rebuilds an account from stored key material. */
export const accountFromKeys = (
  spendScalar: bigint,
  viewKey: Uint8Array,
  localSecret: Uint8Array,
): WickedAccount => {
  const spend = keyPairFromScalar(spendScalar);
  return { spend, viewKey, localSecret, ownerTag: deriveOwnerTag(spend) };
};

/** The admin identity the contract pins at construction. */
export const adminTagOf = (localSecret: Uint8Array): Uint8Array =>
  pureCircuits.adminTag(localSecret);
