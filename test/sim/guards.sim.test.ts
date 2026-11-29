// Wicked — adversarial tests.
//
// A witness value you do not constrain is a value the prover chooses. So every
// guard in the contract gets a test that deliberately lies to it: a forged
// signature, a tampered price, a stolen credential, a replayed intent, a
// dishonest division.
//
// These are cheap. A failing `assert` rejects locally, before proving and
// before anything is submitted, so a negative test costs milliseconds. There
// is no excuse for an unguarded assert.

import { describe, expect, it } from 'vitest';
import {
  CLEAN,
  EQUITY,
  EQUITY_COLOR,
  QUOTE,
  QUOTE_COLOR,
  SANCTIONED,
  US_RESTRICTED,
  attestCurrentEpoch,
  deposit,
  deployVenue,
  eligibilityPath,
  notePath,
  onboard,
  openEpoch,
} from './fixture.js';
import { LOTS, runEpoch, settle } from './flows.js';
import { expectRejects } from './harness.js';
import {
  createAccount,
  createNote,
  createOrder,
  freshDepositCoin,
  govern,
  signWithdrawal,
  randomBytes32,
  SELL,
} from '../../packages/sdk/src/index.js';
import { createWickedPrivateState, witnesses } from '../../contracts/witnesses.js';
import { Contract } from '../../contracts/index.js';

const settleWith = async (
  venue: Awaited<ReturnType<typeof deployVenue>>,
  epoch: Awaited<ReturnType<typeof runEpoch>>,
  mutate: (staged: {
    sellerSecrets: unknown;
    buyerSecrets: unknown;
    price: unknown;
  }) => void = () => {},
) => {
  const pair = epoch.pairs[0]!;
  const attested = await attestCurrentEpoch(venue, { bid: epoch.price, ask: epoch.price });
  const staged = {
    sellerSecrets: pair.sellerSecrets,
    buyerSecrets: pair.buyerSecrets,
    price: attested,
  };
  mutate(staged);
  venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
    legs: [staged.sellerSecrets as never, staged.buyerSecrets as never],
    price: staged.price as never,
  });
  return venue.sim.call('settleMatch', pair.assetId, pair.sellerLeg, pair.buyerLeg);
};

const OPEN = { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n };

describe('compliance guards', () => {
  it('rejects a credential the issuer did not sign', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);

    // A different issuer's signature over the same credential.
    const { CredentialIssuer } = await import('../../packages/issuer/src/index.js');
    const impostor = new CredentialIssuer();
    const forged = impostor.issue(alice.ownerTag, CLEAN);

    const note = createNote(EQUITY, 100n, alice.ownerTag);
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
      caller: { ...cred, signature: forged.signature },
    });
    await expectRejects(
      () =>
        venue.sim.call(
          'deposit',
          EQUITY,
          freshDepositCoin(EQUITY_COLOR, 100n),
          alice.ownerTag,
          note.r,
        ),
      'credential signature is invalid',
    );
  });

  it('rejects an account the issuer marked ineligible by jurisdiction', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice, US_RESTRICTED);

    expect(cred.credential.venueEligible).toBe(false);

    const note = createNote(EQUITY, 100n, alice.ownerTag);
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, { caller: cred });
    await expectRejects(
      () =>
        venue.sim.call(
          'deposit',
          EQUITY,
          freshDepositCoin(EQUITY_COLOR, 100n),
          alice.ownerTag,
          note.r,
        ),
      'not marked this account eligible',
    );
  });

  it('rejects a sanctioned account before its funds ever enter the pool', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice, SANCTIONED);

    expect(cred.credential.venueEligible).toBe(false);

    const note = createNote(EQUITY, 100n, alice.ownerTag);
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, { caller: cred });
    await expectRejects(
      () =>
        venue.sim.call(
          'deposit',
          EQUITY,
          freshDepositCoin(EQUITY_COLOR, 100n),
          alice.ownerTag,
          note.r,
        ),
      'not marked this account eligible',
    );
  });

  it('rejects an expired credential', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);

    const expired = {
      ...cred,
      credential: { ...cred.credential, expiry: 1n },
    };
    // Re-sign so the only thing wrong is the expiry, not the signature.
    const { sign } = await import('../../packages/sdk/src/index.js');
    const { pureCircuits } = await import('../../contracts/index.js');
    expired.signature = sign(
      pureCircuits.Attest_credentialDigest(expired.credential),
      venue.issuer.key.sk,
    );

    const note = createNote(EQUITY, 100n, alice.ownerTag);
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, { caller: expired });
    await expectRejects(
      () =>
        venue.sim.call(
          'deposit',
          EQUITY,
          freshDepositCoin(EQUITY_COLOR, 100n),
          alice.ownerTag,
          note.r,
        ),
      'credential has expired',
    );
  });

  it('rejects a credential issued to a different account', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const mallory = createAccount();
    await onboard(venue, alice);
    const malloryCred = await onboard(venue, mallory);

    // Mallory's genuine credential, presented alongside Alice's note. This is
    // the attack the accountTag binding exists to stop.
    const note = createNote(EQUITY, 100n, alice.ownerTag);
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
      caller: malloryCred,
    });
    await expectRejects(
      () =>
        venue.sim.call(
          'deposit',
          EQUITY,
          freshDepositCoin(EQUITY_COLOR, 100n),
          alice.ownerTag,
          note.r,
        ),
      'credential is not bound to this account',
    );
  });

  it('stops a revoked account immediately, not when its credential expires', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);

    // Works before revocation.
    await deposit(venue, alice, cred, EQUITY, EQUITY_COLOR, 100n);

    // The admin revokes leaf 0 and burns every historic root with it.
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
    await venue.sim.call('govern', ...govern.revokeAccount(0n));

    // The old path no longer roots to the live tree, and there is no historic
    // root left to fall back on.
    const note = createNote(EQUITY, 100n, alice.ownerTag);
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, { caller: cred });
    await expectRejects(
      () =>
        venue.sim.call(
          'deposit',
          EQUITY,
          freshDepositCoin(EQUITY_COLOR, 100n),
          alice.ownerTag,
          note.r,
        ),
      'not in the current eligibility set',
    );
  });
});

