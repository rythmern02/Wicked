// Wicked SDK — notes, orders and signed settlement intents.
//
// Every value here comes out of the compiled contract's `pureCircuits`, so the
// SDK and the circuit agree by construction rather than by careful
// maintenance. There is deliberately no hand-written hash in this file.

import { pureCircuits } from '../../../contracts/index.js';
import { randomBytes32, sign, type Signature } from './crypto.js';
import type { WickedAccount } from './account.js';

/** Sides, matching the numeric encoding sealed into an order commitment. */
export const SELL = 0n;
export const BUY = 1n;

/**
 * A shielded position note.
 *
 * `r` is the blinding factor, and it does two jobs: it hides the note's
 * contents, and it pins the note's nullifier. Knowing `r` lets you READ a
 * note; only the spending key lets you MOVE it, which is what makes it safe to
 * hand `r` to the matcher at settlement time.
 */
export type Note = {
  readonly assetId: Uint8Array;
  readonly amount: bigint;
  readonly owner: Uint8Array;
  readonly r: Uint8Array;
  readonly commitment: Uint8Array;
};

/** Builds a note with a fresh blinding factor. */
export const createNote = (assetId: Uint8Array, amount: bigint, owner: Uint8Array): Note => {
  const r = randomBytes32();
  return { assetId, amount, owner, r, commitment: noteCommitment(assetId, amount, owner, r) };
};

/** Rebuilds a note from stored material (for example after decrypting a payload). */
export const noteFrom = (
  assetId: Uint8Array,
  amount: bigint,
  owner: Uint8Array,
  r: Uint8Array,
): Note => ({ assetId, amount, owner, r, commitment: noteCommitment(assetId, amount, owner, r) });

export const noteCommitment = (
  assetId: Uint8Array,
  amount: bigint,
  owner: Uint8Array,
  r: Uint8Array,
): Uint8Array => pureCircuits.Notes_noteCommitment(assetId, amount, owner, r);

/** The note's spend marker. Deterministic in (commitment, r). */
export const nullifierOf = (note: Note): Uint8Array =>
  pureCircuits.Notes_nullifierOf(note.commitment, note.r);

/** Read-only audit opening, derived one-way without revealing the note's r. */
export const auditSaltOf = (note: Pick<Note, 'r'>): bigint => pureCircuits.Notes_auditSalt(note.r);

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export type Order = {
  readonly side: bigint;
  readonly assetId: Uint8Array;
  readonly lots: bigint;
  readonly limitPrice: bigint;
  readonly expiry: bigint;
  readonly owner: Uint8Array;
  /** Secret salt. Without it the commitment is brute-forceable in milliseconds. */
  readonly salt: Uint8Array;
  readonly commitment: Uint8Array;
};

/**
 * Seals an order.
 *
 * The salt is not optional decoration. The fields are low entropy — a side, an
 * asset, a lot count, a price — so an unsalted hash could be inverted by
 * enumeration almost instantly, which would defeat the entire sealed-bid phase
 * and hand the book to anyone reading the chain.
 */
export const createOrder = (params: {
  side: bigint;
  assetId: Uint8Array;
  lots: bigint;
  limitPrice: bigint;
  expiry: bigint;
  owner: Uint8Array;
  salt?: Uint8Array;
}): Order => {
  const salt = params.salt ?? randomBytes32();
  const commitment = pureCircuits.Notes_orderCommitment(
    params.side,
    params.assetId,
    params.lots,
    params.limitPrice,
    params.expiry,
    params.owner,
    salt,
  );
  return { ...params, salt, commitment };
};

// ---------------------------------------------------------------------------
// Settlement intents
// ---------------------------------------------------------------------------

/**
 * What a trader signs to authorise one side of a settlement.
 *
 * This is the mechanism that lets the matcher prove a two-party settlement
 * while holding neither party's spending key. Because the batch auction fixes
 * the price BEFORE anyone signs, each trader's output amounts are fully
 * determined, so they can precompute their own output notes and authorise
 * exactly this settlement and no other.
 */
export type IntentInputs = {
  orderCommitment: Uint8Array;
  nullifier: Uint8Array;
  proceeds: Uint8Array;
  change: Uint8Array;
  price: bigint;
  epochNo: bigint;
};

export const intentDigest = (i: IntentInputs): bigint[] =>
  pureCircuits.Notes_intentDigest(
    i.orderCommitment,
    i.nullifier,
    i.proceeds,
    i.change,
    i.price,
    i.epochNo,
  );

export const signIntent = (account: WickedAccount, i: IntentInputs): Signature =>
  sign(intentDigest(i), account.spend.sk);

/**
 * Builds and signs a complete settlement leg.
 *
 * Returns the two output notes alongside the signature, because the trader
 * must keep their blinding factors: they are the only way to spend those notes
 * later. The matcher receives the commitments and the signature; it receives
 * the input note's `r` so the circuit can re-derive the nullifier, and the
 * output `r`s so the circuit can check the output commitments against amounts
 * IT computes. None of that lets the matcher move anything — spending needs a
 * signature it cannot forge.
 */
export const buildLeg = (
  account: WickedAccount,
  params: {
    order: Order;
    inputNote: Note;
    takeAsset: Uint8Array;
    takeAmount: bigint;
    giveAmount: bigint;
    price: bigint;
    epochNo: bigint;
  },
): {
  proceedsNote: Note;
  changeNote: Note;
  nullifier: Uint8Array;
  signature: Signature;
} => {
  const { order, inputNote, takeAsset, takeAmount, giveAmount, price, epochNo } = params;

  if (inputNote.amount < giveAmount) {
    throw new Error('wicked: input note does not cover the amount given');
  }

  const proceedsNote = createNote(takeAsset, takeAmount, account.ownerTag);
  const changeNote = createNote(inputNote.assetId, inputNote.amount - giveAmount, account.ownerTag);
  const nullifier = nullifierOf(inputNote);

  const signature = signIntent(account, {
    orderCommitment: order.commitment,
    nullifier,
    proceeds: proceedsNote.commitment,
    change: changeNote.commitment,
    price,
    epochNo,
  });

  return { proceedsNote, changeNote, nullifier, signature };
};

// ---------------------------------------------------------------------------
// Withdrawals
// ---------------------------------------------------------------------------

export const withdrawDigest = (
  nullifier: Uint8Array,
  recipient: Uint8Array,
  amount: bigint,
  epochNo: bigint,
): bigint[] => pureCircuits.Notes_withdrawDigest(nullifier, recipient, amount, epochNo);

/**
 * Authorises a withdrawal.
 *
 * Withdrawal has to be signature-gated. The matcher legitimately learns the
 * blinding factor of every output note it helps create, so if `r` alone could
 * move a note, a matcher could drain its own users.
 */
export const signWithdrawal = (
  account: WickedAccount,
  note: Note,
  recipient: Uint8Array,
  epochNo: bigint,
): Signature =>
  sign(withdrawDigest(nullifierOf(note), recipient, note.amount, epochNo), account.spend.sk);

/** Stage this signature and the order's private salt to authorize cancellation. */
export const signCancellation = (
  account: WickedAccount,
  orderCommitment: Uint8Array,
  epochNo: bigint,
): Signature => sign(pureCircuits.Notes_cancelDigest(orderCommitment, epochNo), account.spend.sk);
