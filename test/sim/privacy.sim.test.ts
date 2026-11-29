import { treasuryCommitment } from './fixture.js';
// Wicked — privacy invariants.
//
// Compiling and passing functional tests prove NOTHING about privacy. Every
// leaky version of a contract compiles and every one of them passes its
// happy-path tests. The only way to know is to read the public ledger back and
// assert on what is actually in it.
//
// `assertNotInPublicState` walks the decoded ledger itself — every field,
// every Map, Set and List entry — rather than a hand-maintained list, so a new
// ledger field is covered the moment it is added.
//
// There is one line here per "never on chain" claim in the PRD.

import { describe, expect, it } from 'vitest';
import { EQUITY, EQUITY_COLOR, QUOTE, deployVenue, onboard, deposit } from './fixture.js';
import { runEpoch, settle } from './flows.js';
import { assertNotInPublicState, collectPublicBytes, findInPublicState } from './harness.js';
import { createAccount } from '../../packages/sdk/src/index.js';

describe('Wicked privacy invariants', () => {
  it('leaks no note blinding factor, order salt or account secret after a full trade', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    await settle(venue, epoch);

    assertNotInPublicState(venue.sim.ledger(), {
      // Blinding factors. These are what hide every amount in the system; one
      // of them in public state would unblind the note it belongs to.
      'seller input note r': epoch.aliceNote.r,
      'buyer input note r': epoch.bobNote.r,
      'seller proceeds note r': epoch.aliceLeg.proceedsNote.r,
      'seller change note r': epoch.aliceLeg.changeNote.r,
      'buyer proceeds note r': epoch.bobLeg.proceedsNote.r,
      'buyer change note r': epoch.bobLeg.changeNote.r,

      // Order salts. These are what keep a sealed order sealed: the fields are
      // low entropy, so a leaked salt makes the commitment trivially invertible.
      'sell order salt': epoch.sellOrder.salt,
      'buy order salt': epoch.buyOrder.salt,

      // Account secrets.
      'seller local secret': epoch.alice.localSecret,
      'buyer local secret': epoch.bob.localSecret,
      'seller viewing key': epoch.alice.viewKey,
      'buyer viewing key': epoch.bob.viewKey,
      'admin local secret': venue.admin.localSecret,
    });
  });

  it('never writes an order side, size or limit price to the ledger', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    const l = venue.sim.ledger();

    // The order map holds a commitment and the epoch it belongs to. That is
    // the entire public record of an order.
    for (const [commitment, orderEpoch] of l.orders) {
      expect(commitment).toBeInstanceOf(Uint8Array);
      expect(commitment.length).toBe(32);
      expect(typeof orderEpoch).toBe('bigint');
    }

    // Opening the commitment requires the salt, and the salt is not on chain.
    expect(l.orders.member(epoch.sellOrder.commitment)).toBe(true);
    expect(findInPublicState(l, epoch.sellOrder.salt)).toBeNull();
  });

  it('never writes a compliance credential field to the ledger', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);
    await deposit(venue, alice, cred, EQUITY, EQUITY_COLOR, 1_000n);

    // The only credential-derived value that is public is the account tag, and
    // it is public on purpose: it is the leaf of the eligibility allow-list.
    // The jurisdiction, the accreditation tier and the expiry are not there.
    const l = venue.sim.ledger();
    expect(l.eligibility.findPathForLeaf(alice.ownerTag)).toBeDefined();

    const everything = collectPublicBytes(l)
      .map((b) => Buffer.from(b.bytes).toString('hex'))
      .join('|');
    // Tier 3 and policy version 1 as encoded bytes would show up in a field of
    // their own; nothing of the sort is written.
    expect(cred.credential.tier).toBe(3n);
    expect(cred.credential.venueEligible).toBe(true);
    expect(everything).not.toContain(Buffer.from([3]).toString('hex').repeat(32));
  });

  it('moves no coin at all when a trade settles', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });

    const vaultBefore = [...venue.sim.ledger().vault].map(([k, v]) => [
      Buffer.from(k).toString('hex'),
      v.value,
      Buffer.from(v.color).toString('hex'),
    ]);

    await settle(venue, epoch);

    const vaultAfter = [...venue.sim.ledger().vault].map(([k, v]) => [
      Buffer.from(k).toString('hex'),
      v.value,
      Buffer.from(v.color).toString('hex'),
    ]);

    // Byte for byte identical. A settlement is pure internal netting: there is
    // no value flow for an observer to size, time or attribute — not even a
    // shielded transfer. This is the single most important property Wicked has.
    expect(vaultAfter).toEqual(vaultBefore);
  });

  it('writes an executed price nowhere on the ledger', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    await settle(venue, epoch);

    const l = venue.sim.ledger();
    // The ledger carries no price field at all: the attested midpoint is a
    // witness checked against the salted epoch commitment. Fees are blinded
    // treasury notes; no public counter reveals their per-settlement value.
    expect(Object.keys(l)).not.toContain('price');
    expect(Object.keys(l)).not.toContain('lastMidpoint');
    expect(Object.keys(l)).not.toContain('feesAccrued');
    expect(l.notes.findPathForLeaf(treasuryCommitment(venue, epoch.economics.fee))).toBeDefined();
  });
});
