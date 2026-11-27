// Wicked SDK — keys and signatures.
//
// Every signature Wicked verifies in-circuit is produced here, by the SAME
// runtime primitive the circuit verifies with (`jubjubSchnorrSign` /
// `jubjubSchnorrVerify` from `@midnight-ntwrk/compact-runtime`). Nothing about
// the Schnorr scheme is reimplemented in TypeScript, so there is no second
// implementation that could drift out of agreement with the circuit.
//
// Likewise, every commitment, nullifier and signing digest comes from the
// compiled contract's own `pureCircuits`, not from a hand-written hash. If a
// domain tag or a field order changes in the .compact source, this side
// changes with it automatically.

import {
  CompactTypeField,
  CompactTypeVector,
  type JubjubPoint,
  jubjubPointX,
  jubjubPointY,
  jubjubSampleScalar,
  jubjubSchnorrSign,
  jubjubSchnorrVerify,
  jubjubSchnorrVerifyingKey,
} from '@midnight-ntwrk/compact-runtime';

/** The runtime descriptor for `Vector<4, Field>`, which is what every Wicked digest is. */
export const DIGEST_TYPE = new CompactTypeVector(4, CompactTypeField);

/** A Jubjub Schnorr signature, in the shape the generated contract expects. */
export type Signature = {
  announcement: JubjubPoint;
  response: bigint;
};

/** A four-element field digest, as produced by the contract's pure circuits. */
export type Digest = bigint[];

/**
 * A Jubjub Schnorr keypair.
 *
 * `x` and `y` are the verifying key's affine coordinates, because `JubjubPoint`
 * is opaque in Compact: circuits take the coordinates and rebuild the point
 * with `constructJubjubPoint`, and points must be compared coordinate-wise
 * rather than with `==`, which would compile to reference equality.
 */
export type KeyPair = {
  /** The signing scalar. Never leaves the holder; in production, an HSM holds it. */
  readonly sk: bigint;
  readonly vk: JubjubPoint;
  readonly x: bigint;
  readonly y: bigint;
};

/** Derives the full keypair from a signing scalar. */
export const keyPairFromScalar = (sk: bigint): KeyPair => {
  const vk = jubjubSchnorrVerifyingKey(sk);
  return { sk, vk, x: jubjubPointX(vk), y: jubjubPointY(vk) };
};

/** Generates a fresh Jubjub Schnorr keypair. */
export const generateKeyPair = (): KeyPair => keyPairFromScalar(jubjubSampleScalar());

/** Signs a four-field digest. */
export const sign = (digest: Digest, sk: bigint): Signature =>
  jubjubSchnorrSign(DIGEST_TYPE, digest, sk);

/** Verifies a four-field digest off-chain, exactly as the circuit does on-chain. */
export const verify = (digest: Digest, sig: Signature, vk: JubjubPoint): boolean =>
  jubjubSchnorrVerify(DIGEST_TYPE, digest, vk, sig);

// ---------------------------------------------------------------------------
// Randomness
// ---------------------------------------------------------------------------

/**
 * 32 uniformly random bytes from the platform CSPRNG.
 *
 * Used for note blinding factors, order salts and deposit coin nonces. Every
 * one of those MUST be fresh: reusing a blinding factor across notes links the
 * commitments, and reusing a coin nonce is what turns a stored coin into a
 * trail back to the wallet that funded it.
 */
export const randomBytes32 = (): Uint8Array => {
  const out = new Uint8Array(32);
  crypto.getRandomValues(out);
  return out;
};

/** Left-pads/truncates a UTF-8 string into a fixed-width byte field. */
export const bytes32FromString = (s: string): Uint8Array => {
  const out = new Uint8Array(32);
  out.set(new TextEncoder().encode(s).slice(0, 32));
  return out;
};

export const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
