// Wicked SDK — selective disclosure: scoped auditor view keys and the
// completeness proof.
//
// This is the compliance product, and the moat. Privacy that cannot be audited
// is unsellable to a regulated institution; an audit that cannot be proven
// complete is worthless to a regulator. Wicked gives both.
//
// ---------------------------------------------------------------------------
// THE KEY LADDER, AND WHY IT ONLY GOES DOWN
// ---------------------------------------------------------------------------
//
//   spend key        signs intents and withdrawals. A Jubjub scalar, in an HSM.
//        │
//        ╳           NO derivation path. Entirely separate key material.
//        │
//   view key         32 secret bytes. Decrypts this account's own history.
//        │
//        ▼  HMAC-SHA256 over the scope — one-way
//   audit key        for an exact selected [epochStart, epochEnd, asset] export.
//        │
//        ▼  HMAC-SHA256 over the note commitment — one-way
//   payload key      decrypts exactly one trade record.
//
// Every arrow is a one-way HMAC, so an auditor key cannot climb back to the
// view key, and the view key is not derived from the spend key at all. An
// auditor key is therefore read-only AND window-bound by construction, not by
// policy — there is nothing to misconfigure.
//
// ---------------------------------------------------------------------------
// THE COMPLETENESS PROOF
// ---------------------------------------------------------------------------
// A disclosed trade log is only worth something if the institution could not
// have quietly dropped the inconvenient rows. Each settlement folds the spent
// nullifier into an on-chain hash chain for that account. The auditor replays
// the disclosed log through the SAME `journalStep` the circuit used and
// compares the result with the head on chain. Omit a trade and the heads
// disagree. The institution cannot rewrite history, because the chain is
// advanced by the contract, not by the client.

import { pureCircuits } from '../../../contracts/index.js';
import { bytesEqual } from './crypto.js';

/** The window an auditor key is good for. */
export type AuditScope = {
  epochStart: bigint;
  epochEnd: bigint;
  assetId: Uint8Array;
};

const enc = new TextEncoder();

const u64 = (v: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, v, false);
  return out;
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const hmac = async (key: Uint8Array, message: Uint8Array): Promise<Uint8Array> => {
  const k = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, message));
};

/**
 * Derives a time- and asset-scoped auditor view key.
 *
 * This key opens envelopes sealed for this exact scope; it cannot query arbitrary
 * ranges of envelopes previously sealed under different scopes.
 * One-way: holding the result tells you nothing about the view key it came
 * from, and nothing at all about the spending key. Hand this to an auditor and
 * they can read exactly the window you granted and not a day more.
 */
export const deriveAuditKey = async (viewKey: Uint8Array, scope: AuditScope): Promise<Uint8Array> => {
  if (viewKey.length !== 32 || scope.assetId.length !== 32 || scope.epochStart < 0n ||
      scope.epochEnd >= 1n << 64n || scope.epochStart > scope.epochEnd) {
    throw new Error('wicked: invalid audit scope or viewing key');
  }
  return hmac(
    viewKey,
    concat(enc.encode('wicked:audit:v1'), u64(scope.epochStart), u64(scope.epochEnd), scope.assetId),
  );
};

const payloadKey = (auditKey: Uint8Array, commitment: Uint8Array): Promise<Uint8Array> =>
  hmac(auditKey, concat(enc.encode('wicked:payload:v1'), commitment));

/** A single disclosed trade, as it appears in an audit export. */
export type TradeRecord = {
  epochNo: bigint;
  assetId: Uint8Array;
  side: bigint;
  lots: bigint;
  price: bigint;
  /** The nullifier this settlement spent — the link to the on-chain journal. */
  nullifier: Uint8Array;
  /** The note commitment the record is keyed by. */
  commitment: Uint8Array;
  /** One-way `auditSaltOf(inputNote)`; disclosed only to the auditor. */
  auditSalt: bigint;
};

const recordToBytes = (r: TradeRecord): Uint8Array =>
  enc.encode(
    JSON.stringify({
      version: 2,
      epochNo: r.epochNo.toString(),
      assetId: Array.from(r.assetId),
      side: r.side.toString(),
      lots: r.lots.toString(),
      price: r.price.toString(),
      nullifier: Array.from(r.nullifier),
      commitment: Array.from(r.commitment),
      auditSalt: r.auditSalt.toString(),
    }),
  );

const recordFromBytes = (b: Uint8Array): TradeRecord => {
  const o = JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>;
  if (o['version'] !== 2) throw new Error('wicked: unsupported audit record version');
  return {
    epochNo: BigInt(o['epochNo'] as string),
    assetId: Uint8Array.from(o['assetId'] as number[]),
    side: BigInt(o['side'] as string),
    lots: BigInt(o['lots'] as string),
    price: BigInt(o['price'] as string),
    nullifier: Uint8Array.from(o['nullifier'] as number[]),
    commitment: Uint8Array.from(o['commitment'] as number[]),
    auditSalt: BigInt(o['auditSalt'] as string),
  };
};

export type SealedRecord = {
  commitment: Uint8Array;
  iv: Uint8Array;
  ciphertext: Uint8Array;
};

/** Encrypts one trade record so that exactly the matching audit scope can open it. */
export const sealRecord = async (
  viewKey: Uint8Array,
  scope: AuditScope,
  record: TradeRecord,
): Promise<SealedRecord> => {
  if (record.epochNo < scope.epochStart || record.epochNo > scope.epochEnd ||
      !bytesEqual(record.assetId, scope.assetId)) {
    throw new Error('wicked: record is outside the audit scope');
  }
  const auditKey = await deriveAuditKey(viewKey, scope);
  const raw = await payloadKey(auditKey, record.commitment);
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
    'encrypt',
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv },
      key,
      recordToBytes(record),
    ),
  );
  return { commitment: record.commitment, iv, ciphertext };
};

/**
 * Opens a sealed record with an auditor key.
 *
 * Returns `null` rather than throwing when the key is out of scope, because
 * "this key does not open this record" is the expected outcome for everything
 * outside the granted window — the caller walks the whole stream and keeps
 * what opens.
 */
export const openRecord = async (
  auditKey: Uint8Array,
  sealed: SealedRecord,
): Promise<TradeRecord | null> => {
  try {
    const raw = await payloadKey(auditKey, sealed.commitment);
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
      'decrypt',
    ]);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.iv },
        key,
        sealed.ciphertext,
      ),
    );
    const record = recordFromBytes(plain);
    return bytesEqual(record.commitment, sealed.commitment) ? record : null;
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// Completeness
// ---------------------------------------------------------------------------

export const EMPTY_JOURNAL_HEAD = new Uint8Array(32);

/** Replays a sequence of spent nullifiers through the contract's own chain step. */
export const tradeRecordDigest = (record: TradeRecord): Uint8Array => pureCircuits.tradeRecordDigest(
  record.nullifier, record.commitment, record.assetId, record.epochNo,
  record.side, record.lots, record.price, record.auditSalt,
);

export const replayJournal = (
  records: TradeRecord[],
  from: Uint8Array = EMPTY_JOURNAL_HEAD,
): Uint8Array => records.reduce((head, record) => pureCircuits.journalStep(head, tradeRecordDigest(record)), from);

export type CompletenessResult =
  | { complete: true; head: Uint8Array }
  | { complete: false; head: Uint8Array; expected: Uint8Array; reason: string };

/**
 * Checks a disclosed whole settlement-history log against an authenticated journal head.
 * Deposits and withdrawals are not included in the current journal.
 * This is a disclosed hash-chain verification, not a zero-knowledge range proof.
 *
 * `records` must be in settlement order — the chain is order-dependent, which
 * is deliberate: reordering is as detectable as omitting.
 */
export const verifyCompleteness = (
  records: TradeRecord[],
  onChainHead: Uint8Array,
): CompletenessResult => {
  const head = replayJournal(records);
  if (bytesEqual(head, onChainHead)) return { complete: true, head };
  return {
    complete: false,
    head,
    expected: onChainHead,
    reason:
      'The disclosed log does not reproduce the on-chain journal head. ' +
      'At least one settlement is missing, altered, or out of order.',
  };
};
