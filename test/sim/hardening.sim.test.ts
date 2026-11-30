import { auditSaltOf } from '../../packages/sdk/src/notes.js';
import { CompactTypeField } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';
import { Contract } from '../../contracts/index.js';
import { createWickedPrivateState } from '../../contracts/witnesses.js';
import {
  buildLeg, createAccount, createOrder, govern, noteFrom, randomBytes32,
  signCancellation, signWithdrawal, verifyCompleteness, type TradeRecord,
} from '../../packages/sdk/src/index.js';
import {
  EQUITY, EQUITY_COLOR, QUOTE, QUOTE_COLOR, attestCurrentEpoch, deposit,
  deployVenue, eligibilityPath, notePath, onboard, openEpoch, treasuryCommitment,
} from './fixture.js';
import { runEpoch, settle } from './flows.js';
import { assertNotInPublicState, expectRejects } from './harness.js';

const OPEN = { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n };

describe('order authority and epoch integrity', () => {
  it('prevents duplicate eligibility leaves and permits readmission only after revocation', async () => {
    const venue = await deployVenue();
    const account = createAccount();
    await onboard(venue, account);
    await expectRejects(() => venue.sim.call('govern', ...govern.admitAccount(account.ownerTag)),
      'already admitted');
    await venue.sim.call('govern', ...govern.revokeAccount(0n));
    await expectRejects(() => venue.sim.call('govern', ...govern.revokeAccount(0n)), 'unknown eligibility index');
    await venue.sim.call('govern', ...govern.admitAccount(account.ownerTag));
    expect(venue.sim.ledger().eligibilityNext).toBe(2n);
    expect(venue.sim.ledger().eligibilityByIndex.lookup(1n)).toEqual(account.ownerTag);
    expect(venue.sim.ledger().eligibility.findPathForLeaf(account.ownerTag)).toBeDefined();
  });

  it('refuses settlement when the quote asset is disabled', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
    await venue.sim.call('govern', ...govern.setAssetActive(QUOTE, false));
    await expectRejects(() => settle(venue, epoch), 'quote asset is not active');
    expect(venue.sim.ledger().spent.size()).toBe(0n);
  });
  it('rejects cancellation by another key and a forged signature, preserving the order', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const attacker = createAccount();
    venue.sim.privateState = createWickedPrivateState(attacker.localSecret, {
      cancelAuth: { signature: signCancellation(attacker, epoch.sellOrder.commitment, epoch.epochNo),
        salt: epoch.sellOrder.salt },
    });
    await expectRejects(() => venue.sim.call('cancelOrder', epoch.sellOrder.commitment,
      attacker.spend.x, attacker.spend.y), 'does not own the order');
    await expectRejects(() => venue.sim.call('cancelOrder', epoch.sellOrder.commitment,
      epoch.alice.spend.x, epoch.alice.spend.y), 'cancellation is not authorised');
    expect(venue.sim.ledger().orders.member(epoch.sellOrder.commitment)).toBe(true);
  });

  it('lets only the owner cancel during a pause and retires its authority', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
    await venue.sim.call('govern', ...govern.setPaused(true));
    venue.sim.privateState = createWickedPrivateState(epoch.alice.localSecret, {
      cancelAuth: { signature: signCancellation(epoch.alice, epoch.sellOrder.commitment, epoch.epochNo),
        salt: epoch.sellOrder.salt },
    });
    await venue.sim.call('cancelOrder', epoch.sellOrder.commitment, epoch.alice.spend.x, epoch.alice.spend.y);
    expect(venue.sim.ledger().orders.member(epoch.sellOrder.commitment)).toBe(false);
    expect(venue.sim.ledger().orderAuthorities.member(epoch.sellOrder.commitment)).toBe(false);
    await expectRejects(() => venue.sim.call('cancelOrder', epoch.sellOrder.commitment,
      epoch.alice.spend.x, epoch.alice.spend.y), 'unknown order');
  });

  it('prevents an eligible attacker from reserving someone else’s public commitment', async () => {
    const venue = await deployVenue();
    const victim = createAccount();
    const attacker = createAccount();
    const credential = await onboard(venue, attacker);
    const order = createOrder({ side: 0n, assetId: EQUITY, lots: 1n, limitPrice: 100n,
      expiry: venue.farFuture, owner: victim.ownerTag });
    venue.sim.privateState = createWickedPrivateState(attacker.localSecret, { caller: credential, order });
    await expectRejects(() => venue.sim.call('submitOrder', order.commitment), 'not bound to the submitting account');
  });

  it('rejects the wrong next epoch and leaves epoch state untouched', async () => {
    const venue = await deployVenue();
    await openEpoch(venue, OPEN);
    const price = await venue.attestor.attest(EQUITY, 50n);
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret, { price });
    await expectRejects(() => venue.sim.call('advanceEpoch'), 'must name the next epoch');
    expect(venue.sim.ledger().epochNo).toBe(1n);
  });

  it('clears expired book state on rollover without removing spend markers', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    await settle(venue, epoch);
    // Add still-unmatched interest to distinguish pruning from settlement retirement.
    venue.sim.privateState = createWickedPrivateState(epoch.alice.localSecret, {
      caller: { ...epoch.aliceCred, eligibilityPath: eligibilityPath(venue, epoch.alice.ownerTag) },
      order: epoch.sellOrder,
    });
    await venue.sim.call('submitOrder', epoch.sellOrder.commitment);
    await openEpoch(venue, { bid: 199n, ask: 201n });
    expect(venue.sim.ledger().orders.size()).toBe(0n);
    expect(venue.sim.ledger().orderAuthorities.size()).toBe(0n);
    expect(venue.sim.ledger().spent.member(epoch.aliceLeg.nullifier)).toBe(true);
  });

  it('rejects a second genuinely signed midpoint for the same epoch', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const pair = epoch.pairs[0]!;
    const price = await attestCurrentEpoch(venue, { bid: 101n, ask: 101n });
    venue.sim.privateState = createWickedPrivateState(randomBytes32(), {
      price, legs: [pair.sellerSecrets, pair.buyerSecrets],
    });
    await expectRejects(() => venue.sim.call('settleMatch', EQUITY, pair.sellerLeg, pair.buyerLeg),
      'differs from the fixed epoch midpoint');
    expect(venue.sim.ledger().spent.size()).toBe(0n);
  });

  it('rejects an incorrect price commitment opening even with a valid attestation', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const pair = epoch.pairs[0]!;
    const price = await attestCurrentEpoch(venue, OPEN);
    venue.sim.privateState = createWickedPrivateState(randomBytes32(), {
      price: { ...price, bindingSalt: randomBytes32() }, legs: [pair.sellerSecrets, pair.buyerSecrets],
    });
    await expectRejects(() => venue.sim.call('settleMatch', EQUITY, pair.sellerLeg, pair.buyerLeg),
      'differs from the fixed epoch midpoint');
  });

  it('refuses asset re-registration that would change the backing of existing notes', async () => {
    const venue = await deployVenue();
    await expectRejects(() => venue.sim.call('govern', ...govern.registerAsset(EQUITY, QUOTE_COLOR, 100n)),
      'asset is already registered');
    expect(venue.sim.ledger().assets.lookup(EQUITY).color).toEqual(EQUITY_COLOR);
  });
});

