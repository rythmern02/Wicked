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

describe('private fees and authenticated disclosure', () => {
  it('mints a private treasury note that the treasury can actually withdraw', async () => {
    const venue = await deployVenue();
    const treasuryCredential = await onboard(venue, venue.admin);
    const epoch = await runEpoch(venue, OPEN);
    await settle(venue, epoch);
    const feeNote = noteFrom(QUOTE, epoch.economics.fee * 2n, venue.admin.ownerTag,
      venue.sim.privateState.lastTreasuryR!);
    expect(feeNote.commitment).toEqual(treasuryCommitment(venue, epoch.economics.fee));
    expect(venue.sim.ledger().notes.findPathForLeaf(feeNote.commitment)).toBeDefined();
    expect(Object.keys(venue.sim.ledger())).not.toContain('feesAccrued');
    assertNotInPublicState(venue.sim.ledger(), { 'treasury note blinding factor': feeNote.r });
    const vaultCoin = [...venue.sim.ledger().vault].find(([, coin]) =>
      Buffer.from(coin.color).equals(Buffer.from(QUOTE_COLOR)))!;
    const recipient = { bytes: randomBytes32() };
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret, {
      caller: { ...treasuryCredential, eligibilityPath: eligibilityPath(venue, venue.admin.ownerTag) },
      withdrawAuth: { signature: signWithdrawal(venue.admin, feeNote, recipient.bytes, epoch.epochNo),
        notePath: notePath(venue, feeNote.commitment) },
    });
    await venue.sim.call('withdraw', QUOTE, feeNote.amount, venue.admin.ownerTag,
      venue.admin.spend.x, venue.admin.spend.y, feeNote.r, vaultCoin[0], recipient);
    expect(venue.sim.ledger().spent.size()).toBe(3n);
  });

  it.each(['price', 'lots', 'assetId', 'epochNo', 'side', 'commitment', 'auditSalt'] as const)(
    'rejects a disclosure with its %s altered but the correct nullifier', async (field) => {
      const venue = await deployVenue();
      const epoch = await runEpoch(venue, OPEN);
      await settle(venue, epoch);
      const record: TradeRecord = { epochNo: epoch.epochNo, assetId: EQUITY, side: 0n, lots: 500n,
        price: epoch.price, nullifier: epoch.aliceLeg.nullifier, commitment: epoch.aliceNote.commitment, auditSalt: auditSaltOf(epoch.aliceNote) };
      const head = venue.sim.ledger().journalHeads.lookup(epoch.alice.ownerTag);
      expect(verifyCompleteness([record], head).complete).toBe(true);
      const altered = { ...record, [field]: field === 'side' ? 1n : typeof record[field] === 'bigint' ? 999n : randomBytes32() };
      expect(verifyCompleteness([altered], head).complete).toBe(false);
    });
});

describe('registered lot size', () => {
  it('moves lotSize minor units per lot and authenticates those output notes', async () => {
    const venue = await deployVenue();
    const asset = randomBytes32();
    const color = randomBytes32();
    await venue.sim.call('govern', ...govern.registerAsset(asset, color, 10n));
    const seller = createAccount();
    const buyer = createAccount();
    const sc = await onboard(venue, seller);
    const bc = await onboard(venue, buyer);
    const sn = await deposit(venue, seller, sc, asset, color, 100n);
    const bn = await deposit(venue, buyer, bc, QUOTE, QUOTE_COLOR, 10_000n);
    venue.feed.set({ assetId: asset, bid: 100n, ask: 100n, marketOpen: true });
    const price = await venue.attestor.attest(asset, 1n);
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret, { price });
    await venue.sim.call('advanceEpoch');
    const makeOrder = (side: bigint, owner: Uint8Array) => createOrder({ side, assetId: asset,
      lots: 5n, limitPrice: 100n, expiry: venue.farFuture, owner });
    const so = makeOrder(0n, seller.ownerTag);
    const bo = makeOrder(1n, buyer.ownerTag);
    for (const [account, credential, order] of [[seller, sc, so], [buyer, bc, bo]] as const) {
      venue.sim.privateState = createWickedPrivateState(account.localSecret, {
        caller: { ...credential, eligibilityPath: eligibilityPath(venue, account.ownerTag) }, order,
      });
      await venue.sim.call('submitOrder', order.commitment);
    }
    const sl = buildLeg(seller, { order: so, inputNote: sn, takeAsset: QUOTE, takeAmount: 500n,
      giveAmount: 50n, price: 100n, epochNo: 1n });
    const bl = buildLeg(buyer, { order: bo, inputNote: bn, takeAsset: asset, takeAmount: 50n,
      giveAmount: 500n, price: 100n, epochNo: 1n });
    const toLeg = (account: typeof seller, order: typeof so, input: typeof sn, output: typeof sl) => ({
      side: order.side, lots: order.lots, limitPrice: order.limitPrice, orderExpiry: order.expiry,
      orderSalt: order.salt, owner: account.ownerTag, vkX: account.spend.x, vkY: account.spend.y,
      inAmount: input.amount, inR: input.r, proceedsR: output.proceedsNote.r, changeR: output.changeNote.r,
    });
    venue.sim.privateState = createWickedPrivateState(randomBytes32(), { price, legs: [
      { intentSig: sl.signature, notePath: notePath(venue, sn.commitment),
        credential: { ...sc, eligibilityPath: eligibilityPath(venue, seller.ownerTag) } },
      { intentSig: bl.signature, notePath: notePath(venue, bn.commitment),
        credential: { ...bc, eligibilityPath: eligibilityPath(venue, buyer.ownerTag) } },
    ] });
    await venue.sim.call('settleMatch', asset, toLeg(seller, so, sn, sl), toLeg(buyer, bo, bn, bl));
    expect(venue.sim.ledger().notes.findPathForLeaf(bl.proceedsNote.commitment)).toBeDefined();
    expect(bl.proceedsNote.amount).toBe(50n);
    // Private transcript outputs and circuit input are deliberately excluded.
    const publicTranscript = venue.sim.lastContext!.callProofDataTrace.flatMap((call) => call.publicTranscript);
    const auditSaltBytes = CompactTypeField.toValue(auditSaltOf(sn))[0]!;
    expect(auditSaltBytes).not.toEqual(sn.r);
    assertNotInPublicState(publicTranscript, { 'seller input r': sn.r, 'buyer input r': bn.r,
      'seller order salt': so.salt, 'buyer order salt': bo.salt, 'price opening salt': price.bindingSalt,
      'private audit salt': auditSaltBytes });
    assertNotInPublicState(venue.sim.ledger(), { 'private audit salt': auditSaltBytes });
    expect(venue.sim.contract).toBeInstanceOf(Contract);
  });
});
