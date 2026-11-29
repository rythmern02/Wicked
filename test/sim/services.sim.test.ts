import { describe, expect, it } from 'vitest';
import { PriceAttestor, StaticPriceFeed } from '../../packages/attestor/src/index.js';
import { BatchMatcher, type RevealedIntent } from '../../packages/matcher/src/index.js';
import { createAccount, settlementAmounts } from '../../packages/sdk/src/index.js';
import { EQUITY, FEE_BPS, QUOTE, deployVenue } from './fixture.js';
import { runEpoch } from './flows.js';

describe('service boundary validation', () => {
  it('rejects feed asset substitution and out-of-range prices', async () => {
    const attestor = new PriceAttestor({ latest: async () => ({ assetId: QUOTE,
      bid: 100n, ask: 101n, marketOpen: true }) });
    await expect(attestor.attest(EQUITY, 1n)).rejects.toThrow('different asset');
    const feed = new StaticPriceFeed();
    feed.set({ assetId: EQUITY, bid: 1n << 64n, ask: 1n << 64n, marketOpen: true });
    await expect(new PriceAttestor(feed).attest(EQUITY, 1n)).rejects.toThrow('exceeds Uint<64>');
    expect(() => new PriceAttestor(feed, { validitySeconds: -1, closedBandBps: 1 })).toThrow('configuration');
  });

  it('reproduces private epoch salts across oracle restarts and separates epochs', async () => {
    const feed = new StaticPriceFeed();
    feed.set({ assetId: EQUITY, bid: 99n, ask: 101n, marketOpen: true });
    const first = new PriceAttestor(feed);
    const restarted = new PriceAttestor(feed, undefined, first.key.sk);
    const a = await first.attest(EQUITY, 1n);
    expect((await restarted.attest(EQUITY, 1n)).bindingSalt).toEqual(a.bindingSalt);
    expect((await first.attest(EQUITY, 2n)).bindingSalt).not.toEqual(a.bindingSalt);
  });

  it('refuses negative fees and lot counts outside the circuit range', () => {
    expect(() => settlementAmounts(1n, 100n, -1n)).toThrow('must not be negative');
    expect(() => settlementAmounts(1n << 32n, 100n, 1n)).toThrow('Uint<32>');
    expect(() => new BatchMatcher(-1n)).toThrow('must not be negative');
  });

  it('does not schedule the same consumed note twice in one batch', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    const pair = epoch.pairs[0]!;
    const makeIntent = (account: typeof epoch.alice, order: typeof epoch.sellOrder,
      note: typeof epoch.aliceNote, leg: typeof epoch.aliceLeg,
      secrets: typeof pair.sellerSecrets): RevealedIntent => ({ order,
      vkX: account.spend.x, vkY: account.spend.y, inputNote: { amount: note.amount, r: note.r },
      proceedsR: leg.proceedsNote.r, changeR: leg.changeNote.r,
      signature: leg.signature, notePath: secrets.notePath, credential: secrets.credential });
    const sell = makeIntent(epoch.alice, epoch.sellOrder, epoch.aliceNote, epoch.aliceLeg, pair.sellerSecrets);
    const buy = makeIntent(epoch.bob, epoch.buyOrder, epoch.bobNote, epoch.bobLeg, pair.buyerSecrets);
    const matcher = new BatchMatcher(FEE_BPS);
    expect(matcher.match([sell, sell, buy, buy], epoch.price)).toHaveLength(1);
    expect(matcher.match([{ ...sell, order: { ...sell.order, expiry: 1n } }, buy], epoch.price)).toHaveLength(0);
    const stranger = createAccount();
    expect(() => matcher.match([{ ...sell, order: { ...sell.order, owner: stranger.ownerTag, side: 2n } }], epoch.price))
      .toThrow('invalid order side');
  });
});
