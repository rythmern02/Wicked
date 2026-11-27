// Wicked — private state and witness implementations.
//
// Everything in this file runs on the prover's own machine and never reaches
// the chain. The contract treats every value returned from here as UNTRUSTED
// prover-chosen input and re-derives or signature-checks all of it, which is
// exactly how it should be read: these functions supply evidence, they do not
// grant authority.
//
// This file also runs in the browser, so it must not import `node:*`.

import type { Witnesses, Attest_Credential, OrderOpening } from './managed/wicked/contract/index.js';
import type { JubjubPoint } from '@midnight-ntwrk/compact-runtime';

/** A Jubjub Schnorr signature, in the shape the generated contract expects. */
export type SigBundle = {
  announcement: JubjubPoint;
  response: bigint;
};

/** A Merkle path, in the shape the generated contract expects. */
export type MerklePath = {
  leaf: Uint8Array;
  path: { sibling: { field: bigint }; goes_left: boolean }[];
};

/** Everything needed to prove one account is eligible to use the venue. */
export type CredentialBundle = {
  credential: Attest_Credential;
  signature: SigBundle;
  eligibilityPath: MerklePath;
};

/** One trader's half of a settlement, as the matcher receives it. */
export type LegSecrets = {
  /** Schnorr signature over `Notes_intentDigest(...)`, by the note owner. */
  intentSig: SigBundle;
  /** Merkle path proving the consumed note is in the commitment tree. */
  notePath: MerklePath;
  credential: CredentialBundle;
};

export type PriceBundle = {
  bindingSalt: Uint8Array;
  attestation: {
    assetId: Uint8Array;
    midpoint: bigint;
    epochNo: bigint;
    marketClosed: boolean;
    bandBps: bigint;
    expiry: bigint;
  };
  signature: SigBundle;
};

/**
 * Private state.
 *
 * `secretKey` is the only long-lived secret here; everything else is material
 * staged for the circuit that is about to run. The matcher stages `legs` and
 * `price`; a trader stages `caller` and `withdrawAuth`.
 */
export type WickedPrivateState = {
  /** 32-byte local secret. Identity is derived from it in-circuit. */
  secretKey: Uint8Array;
  /** The caller's own credential, for deposit / withdraw / submitOrder. */
  caller?: CredentialBundle;
  /** Index 0 is the seller leg, index 1 the buyer leg. */
  legs: (LegSecrets | undefined)[];
  price?: PriceBundle;
  withdrawAuth?: { signature: SigBundle; notePath: MerklePath };
  cancelAuth?: { signature: SigBundle; salt: Uint8Array };
  /** Retain this with the treasury's note payload after successful settlement. */
  treasuryR: Uint8Array;
  lastTreasuryR?: Uint8Array;
  order?: OrderOpening;
};

export const createWickedPrivateState = (
  secretKey: Uint8Array,
  rest: Omit<Partial<WickedPrivateState>, 'secretKey'> = {},
): WickedPrivateState => ({ secretKey, legs: [], treasuryR: crypto.getRandomValues(new Uint8Array(32)), ...rest });

/**
 * Fail loudly when the caller forgot to stage something.
 *
 * Returning a zero-filled placeholder instead would turn a programming error
 * into a confusing in-circuit assertion failure several steps later, so this
 * throws with the name of what is missing.
 */
const require_ = <T>(value: T | undefined, what: string): T => {
  if (value === undefined || value === null) {
    throw new Error(
      `wicked: private state is missing ${what}. Stage it before calling this circuit.`,
    );
  }
  return value;
};

const leg = (ps: WickedPrivateState, which: bigint): LegSecrets => {
  const index = Number(which);
  if (index !== 0 && index !== 1) {
    throw new Error(`wicked: leg index must be 0 (seller) or 1 (buyer), got ${which}`);
  }
  return require_(ps.legs[index], `leg ${index} (${index === 0 ? 'seller' : 'buyer'}) secrets`);
};

export const witnesses: Witnesses<WickedPrivateState> = {
  localSecretKey: ({ privateState }) => [privateState, privateState.secretKey],

  legIntentSig: ({ privateState }, which) => [privateState, leg(privateState, which).intentSig],

  legNotePath: ({ privateState }, which) => [privateState, leg(privateState, which).notePath],

  legCredential: ({ privateState }, which) => [
    privateState,
    leg(privateState, which).credential.credential,
  ],

  legCredentialSig: ({ privateState }, which) => [
    privateState,
    leg(privateState, which).credential.signature,
  ],

  legEligibilityPath: ({ privateState }, which) => [
    privateState,
    leg(privateState, which).credential.eligibilityPath,
  ],

  // Witness-assisted division: division is cheap here and expensive in-circuit,
  // so we compute it and the circuit only CHECKS the pair. `feeSplit` constrains
  // (quotient, remainder) tightly enough that only this answer passes, so a
  // dishonest implementation of this function cannot shade the protocol fee —
  // it can only make the transaction fail.
  feeQuotient: ({ privateState }, numerator) => [
    privateState,
    [numerator / 10_000n, numerator % 10_000n],
  ],

  priceAttestation: ({ privateState }) => [
    privateState,
    require_(privateState.price, 'a signed price attestation').attestation,
  ],

  priceAttestationSig: ({ privateState }) => [
    privateState,
    require_(privateState.price, 'a signed price attestation').signature,
  ],

  priceBindingSalt: ({ privateState }) => [
    privateState,
    require_(privateState.price, 'a signed price attestation').bindingSalt,
  ],

  cancelSignature: ({ privateState }) => [privateState, require_(privateState.cancelAuth, 'order cancellation signature').signature],
  cancelOrderSalt: ({ privateState }) => [privateState, require_(privateState.cancelAuth, 'order cancellation salt').salt],
  treasuryBlinding: ({ privateState }) => [
    { ...privateState, lastTreasuryR: privateState.treasuryR,
      treasuryR: crypto.getRandomValues(new Uint8Array(32)) },
    privateState.treasuryR,
  ],
  submittedOrder: ({ privateState }) => [privateState, require_(privateState.order, 'the sealed order opening')],

  callerCredential: ({ privateState }) => [
    privateState,
    require_(privateState.caller, "the caller's compliance credential").credential,
  ],

  callerCredentialSig: ({ privateState }) => [
    privateState,
    require_(privateState.caller, "the caller's compliance credential").signature,
  ],

  callerEligibilityPath: ({ privateState }) => [
    privateState,
    require_(privateState.caller, "the caller's compliance credential").eligibilityPath,
  ],

  withdrawSig: ({ privateState }) => [
    privateState,
    require_(privateState.withdrawAuth, "the owner's withdrawal authorisation").signature,
  ],

  withdrawNotePath: ({ privateState }) => [
    privateState,
    require_(privateState.withdrawAuth, "the owner's withdrawal authorisation").notePath,
  ],
};
