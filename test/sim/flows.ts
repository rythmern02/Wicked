// Wicked — shared end-to-end flows for the simulator suites.
//
// Kept out of a *.test.ts file on purpose: importing a test file would
// re-register and re-run its suites in every file that imports it.

import {
  CLEAN,
  EQUITY,
  EQUITY_COLOR,
  FEE_BPS,
  QUOTE,
  QUOTE_COLOR,
  attestCurrentEpoch,
  deposit,
  deployVenue,
  eligibilityPath,
  notePath,
  onboard,
  openEpoch,
  type Venue,
} from './fixture.js';
import {
  buildLeg,
  createAccount,
  createOrder,
  settlementAmounts,
  SELL,
  BUY,
  type WickedAccount,
} from '../../packages/sdk/src/index.js';
import { BatchMatcher } from '../../packages/matcher/src/index.js';
import { createWickedPrivateState } from '../../contracts/witnesses.js';

export const EQUITY_HELD = 1_000n;
export const QUOTE_HELD = 500_000n;
export const LOTS = 500n;

/**
 * Walks a full epoch: onboard, deposit, open, order, match, settle.
 *
 * Returns everything a test might want to assert on, so each test can focus on
 * one property rather than rebuilding the world.
 */
export const runEpoch = async (
  venue: Venue,
  opts: { bid: bigint; ask: bigint; sellLimit: bigint; buyLimit: bigint; marketOpen?: boolean; lots?: bigint },
) => {
  const lots = opts.lots ?? LOTS;
  const alice = createAccount(); // the seller
  const bob = createAccount(); // the buyer

  const aliceCred = await onboard(venue, alice, CLEAN);
  const bobCred = await onboard(venue, bob, CLEAN);

  const aliceNote = await deposit(venue, alice, aliceCred, EQUITY, EQUITY_COLOR, EQUITY_HELD);
  const bobNote = await deposit(venue, bob, bobCred, QUOTE, QUOTE_COLOR, QUOTE_HELD);

  const { price, epochNo } = await openEpoch(venue, {
    bid: opts.bid,
    ask: opts.ask,
    marketOpen: opts.marketOpen,
  });
  const economics = settlementAmounts(lots, price, FEE_BPS);

  const sellOrder = createOrder({
    side: SELL,
    assetId: EQUITY,
    lots,
    limitPrice: opts.sellLimit,
    expiry: venue.farFuture,
    owner: alice.ownerTag,
  });
  const buyOrder = createOrder({
    side: BUY,
    assetId: EQUITY,
    lots,
    limitPrice: opts.buyLimit,
    expiry: venue.farFuture,
    owner: bob.ownerTag,
  });

  const submit = async (account: WickedAccount, cred: typeof aliceCred, order: typeof sellOrder) => {
    venue.sim.privateState = createWickedPrivateState(account.localSecret, {
      caller: { ...cred, eligibilityPath: eligibilityPath(venue, account.ownerTag) },
      order,
    });
    await venue.sim.call('submitOrder', order.commitment);
  };
  await submit(alice, aliceCred, sellOrder);
  await submit(bob, bobCred, buyOrder);

  // Each trader signs their own half, on their own machine. The matcher never
  // sees a spending key.
  const aliceLeg = buildLeg(alice, {
    order: sellOrder,
    inputNote: aliceNote,
    takeAsset: QUOTE,
    takeAmount: economics.sellerTake,
    giveAmount: lots,
    price,
    epochNo,
  });
  const bobLeg = buildLeg(bob, {
    order: buyOrder,
    inputNote: bobNote,
    takeAsset: EQUITY,
    takeAmount: lots,
    giveAmount: economics.buyerGive,
    price,
    epochNo,
  });

  const matcher = new BatchMatcher(FEE_BPS, opts.marketOpen === false);
  const pairs = matcher.match(
    [
      {
        order: sellOrder,
        vkX: alice.spend.x,
        vkY: alice.spend.y,
        inputNote: { amount: aliceNote.amount, r: aliceNote.r },
        proceedsR: aliceLeg.proceedsNote.r,
        changeR: aliceLeg.changeNote.r,
        signature: aliceLeg.signature,
        notePath: notePath(venue, aliceNote.commitment),
        credential: { ...aliceCred, eligibilityPath: eligibilityPath(venue, alice.ownerTag) },
      },
      {
        order: buyOrder,
        vkX: bob.spend.x,
        vkY: bob.spend.y,
        inputNote: { amount: bobNote.amount, r: bobNote.r },
        proceedsR: bobLeg.proceedsNote.r,
        changeR: bobLeg.changeNote.r,
        signature: bobLeg.signature,
        notePath: notePath(venue, bobNote.commitment),
        credential: { ...bobCred, eligibilityPath: eligibilityPath(venue, bob.ownerTag) },
      },
    ],
    price,
  );

  return {
    alice,
    bob,
    aliceCred,
    bobCred,
    aliceNote,
    bobNote,
    aliceLeg,
    bobLeg,
    sellOrder,
    buyOrder,
    price,
    epochNo,
    economics,
    pairs,
  };
};

/** Submits a matched pair, staging exactly what the matcher holds. */
export const settle = async (
  venue: Venue,
  epoch: Awaited<ReturnType<typeof runEpoch>>,
  marketOpen = true,
) => {
  const pair = epoch.pairs[0];
  if (!pair) throw new Error('wicked(test): the matcher produced no pair');

  const attested = await attestCurrentEpoch(venue, {
    bid: epoch.price,
    ask: epoch.price,
    marketOpen,
  });

  venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
    legs: [pair.sellerSecrets, pair.buyerSecrets],
    price: attested,
  });

  return venue.sim.call('settleMatch', pair.assetId, pair.sellerLeg, pair.buyerLeg);
};

