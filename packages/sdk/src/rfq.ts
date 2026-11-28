// Blind RFQ discovery only. A valid signed quote is not an escrow reservation
// or a settlement receipt. No funds move through this API.
import { constructJubjubPoint } from '@midnight-ntwrk/compact-runtime';
import { pureCircuits, type Rfq_Quote, type Rfq_Request, type Rfq_Terms } from '../../../contracts/index.js';
import { bytesEqual, randomBytes32, sign, toHex, verify, type Signature } from './crypto.js';
import type { WickedAccount } from './account.js';

export type BlindRfqRequest = Rfq_Request;
export type BlindRfqQuote = Rfq_Quote;
export type SignedRfqQuote = { quote: BlindRfqQuote; signature: Signature };
export type RfqOpening = {
  side: bigint;
  lots: bigint;
  limitPrice: bigint;
  owner: Uint8Array;
  salt: Uint8Array;
};

/** Inclusive, versioned buckets, in whole lots. Never infer buckets from balance. */
export const RFQ_BUCKETS = Object.freeze([
  Object.freeze({ min: 1n, max: 10n }),
  Object.freeze({ min: 11n, max: 100n }),
  Object.freeze({ min: 101n, max: 1_000n }),
  Object.freeze({ min: 1_001n, max: 10_000n }),
  Object.freeze({ min: 10_001n, max: 100_000n }),
]);

const uint64 = (value: bigint, label: string): void => {
  if (value <= 0n || value >= 1n << 64n) throw new Error(`wicked: invalid RFQ ${label}`);
};
const id = (value: Uint8Array, label: string): void => {
  if (value.length !== 32 || value.every((b) => b === 0)) throw new Error(`wicked: invalid RFQ ${label}`);
};
const copyRequest = (request: BlindRfqRequest): BlindRfqRequest => ({
  commitment: new Uint8Array(request.commitment),
  // Enumerate the wire fields: spreading an enriched local object could leak
  // private metadata despite the narrower TypeScript annotation.
  terms: { venue: new Uint8Array(request.terms.venue), sizeBucket: request.terms.sizeBucket,
    expiry: request.terms.expiry, assetId: new Uint8Array(request.terms.assetId),
    quoteAssetId: new Uint8Array(request.terms.quoteAssetId) },
});
const copyQuote = (signed: SignedRfqQuote): SignedRfqQuote => structuredClone(signed);

export const validateRfqRequest = (request: BlindRfqRequest, now: bigint): void => {
  const t = request.terms;
  id(t.venue, 'venue');
  id(t.assetId, 'asset');
  id(t.quoteAssetId, 'quote asset');
  id(request.commitment, 'request commitment');
  uint64(t.expiry, 'expiry');
  if (now < 0n || now >= t.expiry) throw new Error('wicked: RFQ request has expired');
  if (bytesEqual(t.assetId, t.quoteAssetId)) throw new Error('wicked: RFQ assets must differ');
  if (t.sizeBucket < 0n || t.sizeBucket >= BigInt(RFQ_BUCKETS.length)) {
    throw new Error('wicked: invalid RFQ size bucket');
  }
};

export const createBlindRfq = (params: {
  venue: Uint8Array;
  assetId: Uint8Array;
  quoteAssetId: Uint8Array;
  expiry: bigint;
  side: bigint;
  lots: bigint;
  limitPrice: bigint;
  owner: Uint8Array;
}, now = BigInt(Math.floor(Date.now() / 1000))): { request: BlindRfqRequest; opening: RfqOpening } => {
  const index = RFQ_BUCKETS.findIndex((bucket) => params.lots >= bucket.min && params.lots <= bucket.max);
  if (index < 0) throw new Error('wicked: RFQ quantity is outside supported buckets');
  if (params.side !== 0n && params.side !== 1n) throw new Error('wicked: invalid RFQ side');
  uint64(params.limitPrice, 'limit price');
  id(params.owner, 'owner');
  const terms: Rfq_Terms = { venue: new Uint8Array(params.venue), assetId: new Uint8Array(params.assetId),
    quoteAssetId: new Uint8Array(params.quoteAssetId), sizeBucket: BigInt(index), expiry: params.expiry };
  const opening: RfqOpening = { side: params.side, lots: params.lots, limitPrice: params.limitPrice,
    owner: new Uint8Array(params.owner), salt: randomBytes32() };
  const request = { terms, commitment: pureCircuits.Rfq_requestCommitment(terms, opening.side,
    opening.lots, opening.limitPrice, opening.owner, opening.salt) };
  validateRfqRequest(request, now);
  return { request, opening };
};

/** This is the only object to broadcast to makers. It carries no opening. */
export const publicRfqRequest = (request: BlindRfqRequest): BlindRfqRequest => copyRequest(request);

export const opensRfqRequest = (request: BlindRfqRequest, opening: RfqOpening): boolean => {
  const bucket = RFQ_BUCKETS[Number(request.terms.sizeBucket)];
  if (!bucket || opening.lots < bucket.min || opening.lots > bucket.max ||
      (opening.side !== 0n && opening.side !== 1n)) return false;
  return bytesEqual(request.commitment, pureCircuits.Rfq_requestCommitment(request.terms,
    opening.side, opening.lots, opening.limitPrice, opening.owner, opening.salt));
};

export const signRfqQuote = (maker: WickedAccount, request: BlindRfqRequest,
  params: { bidPrice: bigint; askPrice: bigint; expiry: bigint; bondId: Uint8Array; revision?: bigint },
  now = BigInt(Math.floor(Date.now() / 1000))): SignedRfqQuote => {
  validateRfqRequest(request, now);
  uint64(params.bidPrice, 'bid');
  uint64(params.askPrice, 'ask');
  uint64(params.expiry, 'quote expiry');
  id(params.bondId, 'bond reference');
  const revision = params.revision ?? 0n;
  if (revision < 0n || revision >= 1n << 32n) throw new Error('wicked: invalid RFQ quote revision');
  if (params.bidPrice > params.askPrice) throw new Error('wicked: RFQ quote is crossed');
  if (params.expiry <= now || params.expiry > request.terms.expiry) throw new Error('wicked: invalid RFQ quote expiry');
  const quote: BlindRfqQuote = { requestCommitment: new Uint8Array(request.commitment),
    maker: new Uint8Array(maker.ownerTag), bidPrice: params.bidPrice, askPrice: params.askPrice,
    expiry: params.expiry, nonce: randomBytes32(), bondId: new Uint8Array(params.bondId), revision };
  return { quote, signature: sign(pureCircuits.Rfq_quoteDigest(request, quote), maker.spend.sk) };
};

/** Operator-supplied discovery policy. The bond reference is not proof of escrow. */
export type RfqMaker = { owner: Uint8Array; vkX: bigint; vkY: bigint; bondId: Uint8Array };

/** Bounded, deterministic quote selection on the taker's device. */
export class BlindRfqBook {
  private readonly request: BlindRfqRequest;
  private readonly makers: Map<string, RfqMaker>;
  private readonly quotes = new Map<string, SignedRfqQuote>();

  constructor(request: BlindRfqRequest, makers: readonly RfqMaker[], now: bigint) {
    validateRfqRequest(request, now);
    if (makers.length === 0 || makers.length > 256) throw new Error('wicked: RFQ maker count out of range');
    this.request = copyRequest(request);
    this.makers = new Map();
    for (const maker of makers) {
      id(maker.owner, 'maker');
      id(maker.bondId, 'bond reference');
      if (!bytesEqual(pureCircuits.Notes_ownerTag(maker.vkX, maker.vkY), maker.owner)) {
        throw new Error('wicked: RFQ maker key does not match owner');
      }
      const key = toHex(maker.owner);
      if (this.makers.has(key)) throw new Error('wicked: duplicate RFQ maker');
      this.makers.set(key, structuredClone(maker));
    }
  }

  addQuote(signed: SignedRfqQuote, now: bigint): void {
    validateRfqRequest(this.request, now);
    const q = signed.quote;
    const maker = this.makers.get(toHex(q.maker));
    if (!maker || !bytesEqual(q.bondId, maker.bondId)) throw new Error('wicked: RFQ maker or bond is not approved');
    if (!bytesEqual(q.requestCommitment, this.request.commitment)) throw new Error('wicked: quote belongs to another RFQ');
    uint64(q.bidPrice, 'bid');
    uint64(q.askPrice, 'ask');
    uint64(q.expiry, 'quote expiry');
    id(q.nonce, 'quote nonce');
    if (q.bidPrice > q.askPrice || q.expiry <= now || q.expiry > this.request.terms.expiry) {
      throw new Error('wicked: RFQ quote is crossed or expired');
    }
    if (!verify(pureCircuits.Rfq_quoteDigest(this.request, q), signed.signature,
      constructJubjubPoint(maker.vkX, maker.vkY))) throw new Error('wicked: invalid RFQ quote signature');
    const previous = this.quotes.get(toHex(q.maker));
    if (previous && q.revision <= previous.quote.revision) {
      if (q.revision === previous.quote.revision &&
          pureCircuits.Rfq_quoteDigest(this.request, q).every((field, i) =>
            field === pureCircuits.Rfq_quoteDigest(this.request, previous.quote)[i])) return;
      throw new Error('wicked: RFQ quote revision is stale or conflicting');
    }
    // One quote per approved maker; repeated delivery cannot grow the book.
    this.quotes.set(toHex(q.maker), copyQuote(signed));
  }

  select(opening: RfqOpening, now: bigint): { signed: SignedRfqQuote; price: bigint } | null {
    validateRfqRequest(this.request, now);
    if (!opensRfqRequest(this.request, opening)) throw new Error('wicked: RFQ opening does not match request');
    const candidates = [...this.quotes.values()].filter(({ quote: q }) => q.expiry > now)
      .map((signed) => ({ signed, price: opening.side === 1n ? signed.quote.askPrice : signed.quote.bidPrice }))
      .filter(({ price }) => opening.side === 1n ? price <= opening.limitPrice : price >= opening.limitPrice);
    candidates.sort((a, b) => {
      if (a.price !== b.price) return (a.price < b.price ? -1 : 1) * (opening.side === 1n ? 1 : -1);
      return toHex(a.signed.quote.maker).localeCompare(toHex(b.signed.quote.maker));
    });
    const best = candidates[0];
    return best ? { signed: copyQuote(best.signed), price: best.price } : null;
  }
}
