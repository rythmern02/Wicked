import { describe, expect, it } from 'vitest';
import {
  BlindRfqBook, RFQ_BUCKETS, bytes32FromString, createAccount, createBlindRfq,
  opensRfqRequest, publicRfqRequest, randomBytes32, signRfqQuote,
  type RfqMaker,
} from '../../packages/sdk/src/index.js';

const NOW = 1_000n;
const fixture = (side = 1n) => {
  const taker = createAccount();
  const maker = createAccount();
  const secondMaker = createAccount();
  const { request, opening } = createBlindRfq({ venue: bytes32FromString('venue-A'),
    assetId: bytes32FromString('NVDA'), quoteAssetId: bytes32FromString('USDG'),
    side, lots: 50n, limitPrice: side === 1n ? 105n : 95n,
    expiry: NOW + 60n, owner: taker.ownerTag }, NOW);
  const policy = (account: typeof maker): RfqMaker => ({ owner: account.ownerTag,
    vkX: account.spend.x, vkY: account.spend.y, bondId: randomBytes32() });
  const makers = [policy(maker), policy(secondMaker)];
  const book = new BlindRfqBook(request, makers, NOW);
  const quote = (bid = 99n, ask = 101n, revision = 0n) => signRfqQuote(maker, request,
    { bidPrice: bid, askPrice: ask, bondId: makers[0]!.bondId, expiry: NOW + 30n, revision }, NOW);
  return { taker, maker, secondMaker, request, opening, makers, book, quote };
};

describe('Tier 2 blind RFQ discovery (no escrow or execution)', () => {
  it('broadcasts only pair, bucket, venue, expiry and salted commitment', () => {
    const { request, opening } = fixture();
    const broadcast = publicRfqRequest(request);
    expect(Object.keys(broadcast).sort()).toEqual(['commitment', 'terms']);
    expect(Object.keys(broadcast.terms).sort()).toEqual(['assetId', 'expiry', 'quoteAssetId', 'sizeBucket', 'venue']);
    expect(broadcast.terms.sizeBucket).toBe(1n);
    expect(opensRfqRequest(request, opening)).toBe(true);
    expect(opensRfqRequest(request, { ...opening, lots: 51n })).toBe(false);
    expect(opensRfqRequest(request, { ...opening, owner: randomBytes32() })).toBe(false);
    const enriched = { ...request, opening, terms: { ...request.terms, lots: opening.lots, owner: opening.owner } };
    const scrubbed = publicRfqRequest(enriched);
    expect(Object.keys(scrubbed)).not.toContain('opening');
    expect(Object.keys(scrubbed.terms)).not.toContain('lots');
    expect(Object.keys(scrubbed.terms)).not.toContain('owner');
    broadcast.terms.assetId.fill(0);
    expect(request.terms.assetId).not.toEqual(broadcast.terms.assetId);
  });

  it('quotes both sides without passing direction, quantity, limit or taker identity to the maker', () => {
    const { request, book, opening, quote } = fixture();
    const signed = quote();
    expect(signed.quote.requestCommitment).toEqual(request.commitment);
    expect(Object.keys(signed.quote)).not.toContain('lots');
    expect(Object.keys(signed.quote)).not.toContain('side');
    expect(Object.keys(signed.quote)).not.toContain('owner');
    book.addQuote(signed, NOW);
    expect(book.select(opening, NOW)?.price).toBe(101n);
  });

  it.each([0n, 1n])('selects the best executable price for side %s', (side) => {
    const { book, opening, quote, secondMaker, request, makers } = fixture(side);
    book.addQuote(quote(), NOW);
    const better = signRfqQuote(secondMaker, request, { bidPrice: 100n, askPrice: 100n,
      expiry: NOW + 30n, bondId: makers[1]!.bondId }, NOW);
    book.addQuote(better, NOW);
    expect(book.select(opening, NOW)?.signed.quote.maker).toEqual(secondMaker.ownerTag);
    expect(book.select(opening, NOW)?.price).toBe(100n);
  });

  it('rejects signatures tampered after signing', () => {
    const { book, quote } = fixture();
    const signed = quote();
    signed.quote.askPrice = 102n;
    expect(() => book.addQuote(signed, NOW)).toThrow('invalid RFQ quote signature');
  });

  it('rejects unapproved makers and substituted bond references', () => {
    const { book, quote, request } = fixture();
    const rogue = createAccount();
    expect(() => book.addQuote(signRfqQuote(rogue, request, { bidPrice: 99n, askPrice: 101n,
      bondId: randomBytes32(), expiry: NOW + 30n }, NOW), NOW)).toThrow('not approved');
    const signed = quote();
    signed.quote.bondId = randomBytes32();
    expect(() => book.addQuote(signed, NOW)).toThrow('not approved');
  });

  it('binds every quote to the venue, request commitment, pair and bucket', () => {
    const { request, makers, quote } = fixture();
    for (const terms of [
      { ...request.terms, venue: bytes32FromString('venue-B') },
      { ...request.terms, assetId: bytes32FromString('AAPL') },
      { ...request.terms, sizeBucket: 2n },
    ]) {
      const alteredBook = new BlindRfqBook({ ...request, terms }, makers, NOW);
      expect(() => alteredBook.addQuote(quote(), NOW)).toThrow('invalid RFQ quote signature');
    }
    expect(() => new BlindRfqBook({ ...request, commitment: randomBytes32() }, makers, NOW)
      .addQuote(quote(), NOW)).toThrow('another RFQ');
  });

  it('expires quotes and requests and never selects a price outside the signed limit', () => {
    const { book, opening, quote } = fixture();
    book.addQuote(quote(100n, 110n), NOW);
    expect(book.select(opening, NOW)).toBeNull();
    expect(book.select(opening, NOW + 30n)).toBeNull();
    expect(() => book.select(opening, NOW + 60n)).toThrow('request has expired');
    expect(() => book.addQuote(quote(), NOW + 30n)).toThrow('crossed or expired');
  });

  it('prevents stale signed quotes from replacing a newer maker revision', () => {
    const { book, quote, opening } = fixture();
    const old = quote();
    book.addQuote(old, NOW);
    book.addQuote(old, NOW); // identical retry is harmless
    const updated = quote(100n, 100n, 1n);
    book.addQuote(updated, NOW);
    updated.quote.askPrice = 999n; // caller mutation cannot alter the stored quote
    expect(book.select(opening, NOW)?.price).toBe(100n);
    expect(() => book.addQuote(old, NOW)).toThrow('revision is stale');
  });

  it('bounds configuration and rejects malformed requests and crossed quotes', () => {
    const { request, quote } = fixture();
    expect(() => quote(102n, 100n)).toThrow('crossed');
    expect(() => new BlindRfqBook(request, [], NOW)).toThrow('maker count');
    expect(() => createBlindRfq({ ...request.terms, sizeBucket: undefined,
      side: 1n, lots: RFQ_BUCKETS.at(-1)!.max + 1n, limitPrice: 100n,
      owner: randomBytes32() } as Parameters<typeof createBlindRfq>[0], NOW)).toThrow('outside supported buckets');
  });
});
