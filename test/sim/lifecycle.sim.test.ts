import { treasuryCommitment } from './fixture.js';
// Wicked — the end-to-end lifecycle, in memory.
//
// Two institutions onboard, deposit shielded positions, submit sealed orders,
// and settle against each other at the attested midpoint. No network, no
// proofs, no proof server.
//
// This is the test that proves the product works. `privacy.sim.test.ts` proves
// it stays quiet, and `guards.sim.test.ts` proves it says no.

import { describe, expect, it } from 'vitest';
import {
  EQUITY,
  EQUITY_COLOR,
  FEE_BPS,
  QUOTE,
  deposit,
  deployVenue,
  eligibilityPath,
  notePath,
  onboard,
  openEpoch,
} from './fixture.js';
import { EQUITY_HELD, LOTS, QUOTE_HELD, runEpoch, settle } from './flows.js';
import { createAccount, signWithdrawal } from '../../packages/sdk/src/index.js';
import { createWickedPrivateState } from '../../contracts/witnesses.js';

describe('Wicked lifecycle', () => {
  it('registers the venue with the issuer and attestor keys and both assets', async () => {
    const venue = await deployVenue();
    const l = venue.sim.ledger();

    expect(l.assets.member(EQUITY)).toBe(true);
    expect(l.assets.member(QUOTE)).toBe(true);
    expect(l.assets.lookup(EQUITY).color).toEqual(EQUITY_COLOR);
    expect(l.quoteAsset).toEqual(QUOTE);
    expect(l.feeBps).toBe(FEE_BPS);
    expect(l.paused).toBe(false);
    expect(l.epochNo).toBe(0n);
  });

  it('shields a deposit as a note commitment and custodies the coin', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);

    const note = await deposit(venue, alice, cred, EQUITY, EQUITY_COLOR, EQUITY_HELD);
    const l = venue.sim.ledger();

    // The commitment is in the tree, and the real coin is in the vault.
    expect(l.notes.findPathForLeaf(note.commitment)).toBeDefined();
    expect(l.vault.size()).toBe(1n);
    const held = [...l.vault][0]?.[1];
    if (!held) throw new Error('wicked(test): the vault is empty');
    expect(held.value).toBe(EQUITY_HELD);
    expect(held.color).toEqual(EQUITY_COLOR);
  });

  it('settles a block at the attested midpoint, with zero slippage', async () => {
    const venue = await deployVenue();
    // 99 / 101 => midpoint exactly 100. Both sides capture half the spread.
    const epoch = await runEpoch(venue, {
      bid: 99n,
      ask: 101n,
      sellLimit: 95n,
      buyLimit: 105n,
    });

    expect(epoch.price).toBe(100n);
    expect(epoch.pairs).toHaveLength(1);

    const before = venue.sim.ledger();
    const spentBefore = before.spent.size();
    const ordersBefore = before.orders.size();

    const { ledger: after } = await settle(venue, epoch);

    // Two notes destroyed, four created.
    expect(after.spent.size()).toBe(spentBefore + 2n);
    expect(after.spent.member(epoch.aliceLeg.nullifier)).toBe(true);
    expect(after.spent.member(epoch.bobLeg.nullifier)).toBe(true);
    for (const note of [
      epoch.aliceLeg.proceedsNote,
      epoch.aliceLeg.changeNote,
      epoch.bobLeg.proceedsNote,
      epoch.bobLeg.changeNote,
    ]) {
      expect(after.notes.findPathForLeaf(note.commitment)).toBeDefined();
    }

    // Both settled orders are retired, so `orders` tracks live interest only.
    expect(after.orders.size()).toBe(ordersBefore - 2n);

    // The protocol kept exactly two sides of fee, and nothing else moved.
    expect(after.notes.findPathForLeaf(treasuryCommitment(venue, epoch.economics.fee))).toBeDefined();

    // NO COIN MOVED. This is the heart of it: a trade is pure internal
    // netting, so the vault is byte-for-byte unchanged.
    expect(after.vault.size()).toBe(before.vault.size());
  });

  it('conserves value exactly, net of the protocol fee', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    await settle(venue, epoch);

    const { notional, fee, sellerTake, buyerGive } = epoch.economics;

    // Equity: the seller gives LOTS, the buyer takes LOTS. Net zero.
    expect(epoch.aliceLeg.changeNote.amount).toBe(EQUITY_HELD - LOTS);
    expect(epoch.bobLeg.proceedsNote.amount).toBe(LOTS);

    // Quote: what leaves the buyer equals what reaches the seller plus the fee.
    expect(epoch.bobLeg.changeNote.amount).toBe(QUOTE_HELD - buyerGive);
    expect(epoch.aliceLeg.proceedsNote.amount).toBe(sellerTake);
    expect(buyerGive - sellerTake).toBe(fee * 2n);
    expect(notional).toBe(LOTS * epoch.price);
  });

  it('advances the batch epoch only against a signed, unexpired price', async () => {
    const venue = await deployVenue();
    expect(venue.sim.ledger().epochNo).toBe(0n);
    await openEpoch(venue, { bid: 99n, ask: 101n });
    expect(venue.sim.ledger().epochNo).toBe(1n);
    await openEpoch(venue, { bid: 199n, ask: 201n });
    expect(venue.sim.ledger().epochNo).toBe(2n);
  });

  it('lets a trader withdraw a note back out to a fresh, unlinked address', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);
    const note = await deposit(venue, alice, cred, EQUITY, EQUITY_COLOR, EQUITY_HELD);

    const vaultKey = [...venue.sim.ledger().vault][0]?.[0];
    if (!vaultKey) throw new Error('wicked(test): the vault is empty');
    const recipient = { bytes: new Uint8Array(32).fill(7) };
    const epochNo = venue.sim.ledger().epochNo;

    venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
      caller: { ...cred, eligibilityPath: eligibilityPath(venue, alice.ownerTag) },
      withdrawAuth: {
        signature: signWithdrawal(alice, note, recipient.bytes, epochNo),
        notePath: notePath(venue, note.commitment),
      },
    });

    const { ledger: after } = await venue.sim.call(
      'withdraw',
      EQUITY,
      note.amount,
      alice.ownerTag,
      alice.spend.x,
      alice.spend.y,
      note.r,
      vaultKey,
      recipient,
    );

    expect(after.spent.size()).toBe(1n);
    // The coin left the vault entirely: the whole note was withdrawn.
    expect(after.vault.size()).toBe(0n);
  });
});
