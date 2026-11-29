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

describe('oracle guards', () => {
  it('rejects a price nobody registered signed', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);

    const { PriceAttestor, StaticPriceFeed } = await import('../../packages/attestor/src/index.js');
    const rogueFeed = new StaticPriceFeed();
    rogueFeed.set({ assetId: EQUITY, bid: 99n, ask: 101n, marketOpen: true });
    const rogue = new PriceAttestor(rogueFeed);
    const forged = await rogue.attest(EQUITY, epoch.epochNo);

    await expectRejects(
      () => settleWith(venue, epoch, (s) => void (s.price = forged)),
      'price attestation signature is invalid',
    );
  });

  it('rejects a tampered midpoint', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);

    await expectRejects(
      () =>
        settleWith(venue, epoch, (s) => {
          const p = s.price as { attestation: { midpoint: bigint } };
          s.price = { ...p, attestation: { ...p.attestation, midpoint: 1n } };
        }),
      'price attestation signature is invalid',
    );
  });

  it('rejects an attestation for another epoch', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const stale = await venue.attestor.attest(EQUITY, epoch.epochNo + 5n);

    await expectRejects(
      () => settleWith(venue, epoch, (s) => void (s.price = stale)),
      'price attestation is for a different epoch',
    );
  });

  it('rejects an expired attestation', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    // Sign with a timestamp far in the past so the expiry has already gone.
    const expired = await venue.attestor.attest(EQUITY, epoch.epochNo, 0n);

    await expectRejects(
      () => settleWith(venue, epoch, (s) => void (s.price = expired)),
      'price attestation has expired',
    );
  });
});

describe('matching guards', () => {
  it('rejects a buyer whose limit is below the midpoint', async () => {
    const venue = await deployVenue();
    // The matcher would refuse this pair, so build it by hand to test the
    // contract rather than the matcher.
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    const pair = epoch.pairs[0]!;
    const attested = await attestCurrentEpoch(venue, { bid: epoch.price, ask: epoch.price });

    venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair.sellerSecrets, pair.buyerSecrets],
      price: attested,
    });
    await expectRejects(
      () =>
        venue.sim.call(
          'settleMatch',
          pair.assetId,
          pair.sellerLeg,
          { ...pair.buyerLeg, limitPrice: 10n },
        ),
      'buyer limit price is below the midpoint',
    );
  });

  it('rejects a seller whose limit is above the midpoint', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const pair = epoch.pairs[0]!;
    const attested = await attestCurrentEpoch(venue, { bid: epoch.price, ask: epoch.price });

    venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair.sellerSecrets, pair.buyerSecrets],
      price: attested,
    });
    await expectRejects(
      () =>
        venue.sim.call(
          'settleMatch',
          pair.assetId,
          { ...pair.sellerLeg, limitPrice: 10_000n },
          pair.buyerLeg,
        ),
      'seller limit price is above the midpoint',
    );
  });

  it('rejects mismatched lot sizes', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const pair = epoch.pairs[0]!;
    const attested = await attestCurrentEpoch(venue, { bid: epoch.price, ask: epoch.price });

    venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair.sellerSecrets, pair.buyerSecrets],
      price: attested,
    });
    await expectRejects(
      () =>
        venue.sim.call('settleMatch', pair.assetId, pair.sellerLeg, {
          ...pair.buyerLeg,
          lots: LOTS + 1n,
        }),
      'lot sizes do not match',
    );
  });

  it('rejects a trader matching against themselves', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const pair = epoch.pairs[0]!;
    const attested = await attestCurrentEpoch(venue, { bid: epoch.price, ask: epoch.price });

    venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair.sellerSecrets, pair.buyerSecrets],
      price: attested,
    });
    await expectRejects(
      () =>
        venue.sim.call('settleMatch', pair.assetId, pair.sellerLeg, {
          ...pair.buyerLeg,
          owner: pair.sellerLeg.owner,
        }),
      'may not match against themselves',
    );
  });

  it('refuses a stale midpoint once the underlying market is closed', async () => {
    const venue = await deployVenue();
    // Limits that do NOT overlap: fine while the market is open and the
    // midpoint is live, refused the moment the exchange shuts.
    const epoch = await runEpoch(venue, {
      bid: 99n,
      ask: 101n,
      sellLimit: 100n,
      buyLimit: 100n,
    });
    const pair = epoch.pairs[0]!;
    const closed = await attestCurrentEpoch(venue, {
      bid: epoch.price,
      ask: epoch.price,
      marketOpen: false,
    });

    venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair.sellerSecrets, pair.buyerSecrets],
      price: closed,
    });
    // Equal limits still overlap, so this one is allowed through: the closed
    // rule demands agreement between counterparties, not a wider spread.
    await venue.sim.call('settleMatch', pair.assetId, pair.sellerLeg, pair.buyerLeg);

    // Now a genuinely non-overlapping pair under the same closed-market rule.
    const venue2 = await deployVenue();
    const epoch2 = await runEpoch(venue2, {
      bid: 99n,
      ask: 101n,
      sellLimit: 95n,
      buyLimit: 105n,
    });
    const pair2 = epoch2.pairs[0]!;
    const closed2 = await attestCurrentEpoch(venue2, {
      bid: epoch2.price,
      ask: epoch2.price,
      marketOpen: false,
    });
    venue2.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair2.sellerSecrets, pair2.buyerSecrets],
      price: closed2,
    });
    await expectRejects(
      () =>
        venue2.sim.call('settleMatch', pair2.assetId, pair2.sellerLeg, {
          ...pair2.buyerLeg,
          limitPrice: 90n,
        }),
      'limit prices do not overlap',
    );
  });
});

describe('settlement integrity guards', () => {
  it('rejects a forged settlement authorisation', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);

    // Mallory signs the seller's intent with her own key.
    const mallory = createAccount();
    const { signIntent, nullifierOf } = await import('../../packages/sdk/src/index.js');
    const forged = signIntent(mallory, {
      orderCommitment: epoch.sellOrder.commitment,
      nullifier: nullifierOf(epoch.aliceNote),
      proceeds: epoch.aliceLeg.proceedsNote.commitment,
      change: epoch.aliceLeg.changeNote.commitment,
      price: epoch.price,
      epochNo: epoch.epochNo,
    });

    await expectRejects(
      () =>
        settleWith(venue, epoch, (s) => {
          s.sellerSecrets = {
            ...(s.sellerSecrets as object),
            intentSig: forged,
          };
        }),
      'not authorised by this trader',
    );
  });

  it('rejects the same settlement replayed, at the order gate', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    await settle(venue, epoch);

    // Defence in depth: settlement retires both orders, so a straight replay
    // is stopped by the order gate before it ever reaches the nullifier set.
    await expectRejects(() => settle(venue, epoch), 'order is not live');
  });

  it('rejects a double-spend even when the order is live again', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    await settle(venue, epoch);

    // Put both orders back on the book so the order gate passes, which
    // isolates the guard that actually matters in a shielded protocol: the
    // note was consumed, and no amount of re-authorisation brings it back.
    const resubmit = async (
      account: { localSecret: Uint8Array; ownerTag: Uint8Array },
      cred: Awaited<ReturnType<typeof onboard>>,
      order: typeof epoch.sellOrder,
    ) => {
      venue.sim.privateState = createWickedPrivateState(account.localSecret, {
        caller: { ...cred, eligibilityPath: eligibilityPath(venue, account.ownerTag) },
        order,
      });
      await venue.sim.call('submitOrder', order.commitment);
    };
    await resubmit(epoch.alice, epoch.aliceCred, epoch.sellOrder);
    await resubmit(epoch.bob, epoch.bobCred, epoch.buyOrder);

    expect(venue.sim.ledger().spent.member(epoch.aliceLeg.nullifier)).toBe(true);
    await expectRejects(() => settle(venue, epoch), 'already been spent');
  });

  it('rejects a witness that lies about the protocol fee', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const pair = epoch.pairs[0]!;
    const attested = await attestCurrentEpoch(venue, { bid: epoch.price, ask: epoch.price });

    // A dishonest client that returns a zero fee. The circuit constrains the
    // (quotient, remainder) pair so tightly that only the honest answer
    // satisfies it, so this cannot shade the fee — it can only fail.
    const lying = new Contract({
      ...witnesses,
      feeQuotient: ({ privateState }) => [privateState, [0n, 0n]],
    });
    const { Sim } = await import('./harness.js');
    void Sim;

    venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair.sellerSecrets, pair.buyerSecrets],
      price: attested,
    });
    const original = (venue.sim as unknown as { contract: unknown }).contract;
    (venue.sim as unknown as { contract: unknown }).contract = lying;
    await expectRejects(
      () => venue.sim.call('settleMatch', pair.assetId, pair.sellerLeg, pair.buyerLeg),
      'fee quotient is incorrect',
    );
    (venue.sim as unknown as { contract: unknown }).contract = original;
  });

  it('rejects a settlement whose order was never submitted', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, OPEN);
    const pair = epoch.pairs[0]!;
    const attested = await attestCurrentEpoch(venue, { bid: epoch.price, ask: epoch.price });

    venue.sim.privateState = createWickedPrivateState(new Uint8Array(32), {
      legs: [pair.sellerSecrets, pair.buyerSecrets],
      price: attested,
    });
    // A different salt means a different commitment, which is not in `orders`.
    await expectRejects(
      () =>
        venue.sim.call('settleMatch', pair.assetId, { ...pair.sellerLeg, orderSalt: randomBytes32() }, pair.buyerLeg),
      'order is not live',
    );
  });
});

describe('vault guards', () => {
  it('rejects a deposit in the wrong token colour', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);
    const note = createNote(EQUITY, 100n, alice.ownerTag);

    venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
      caller: { ...cred, eligibilityPath: eligibilityPath(venue, alice.ownerTag) },
    });
    await expectRejects(
      () =>
        venue.sim.call(
          'deposit',
          EQUITY,
          freshDepositCoin(QUOTE_COLOR, 100n),
          alice.ownerTag,
          note.r,
        ),
      'coin colour does not match',
    );
  });

  it('rejects a deposit that would overwrite a vault entry', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);
    const coin = freshDepositCoin(EQUITY_COLOR, 100n);
    const note = createNote(EQUITY, 100n, alice.ownerTag);

    const stage = () =>
      void (venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
        caller: { ...cred, eligibilityPath: eligibilityPath(venue, alice.ownerTag) },
      }));

    stage();
    await venue.sim.call('deposit', EQUITY, coin, alice.ownerTag, note.r);

    // Same nonce, different value: a different coin to Zswap, but the same
    // vault key — which would strand the coin already there.
    stage();
    await expectRejects(
      () =>
        venue.sim.call('deposit', EQUITY, { ...coin, value: 1n }, alice.ownerTag, randomBytes32()),
      'vault nonce collision',
    );
  });

  it('rejects a withdrawal the note owner did not sign', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const mallory = createAccount();
    const cred = await onboard(venue, alice);
    const note = await deposit(venue, alice, cred, EQUITY, EQUITY_COLOR, 100n);

    const vaultKey = [...venue.sim.ledger().vault][0]?.[0];
    if (!vaultKey) throw new Error('wicked(test): the vault is empty');
    const recipient = { bytes: new Uint8Array(32).fill(9) };

    // Mallory knows `r` — as a matcher legitimately would — and signs with her
    // own key. Knowing `r` lets you read a note; only the spending key moves it.
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
      caller: { ...cred, eligibilityPath: eligibilityPath(venue, alice.ownerTag) },
      withdrawAuth: {
        signature: signWithdrawal(mallory, note, recipient.bytes, venue.sim.ledger().epochNo),
        notePath: notePath(venue, note.commitment),
      },
    });
    await expectRejects(
      () =>
        venue.sim.call(
          'withdraw',
          EQUITY,
          note.amount,
          alice.ownerTag,
          alice.spend.x,
          alice.spend.y,
          note.r,
          vaultKey,
          recipient,
        ),
      'not authorised by the note owner',
    );
  });

  it('refuses to withdraw to the zero key, which would burn the coin', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);
    const note = await deposit(venue, alice, cred, EQUITY, EQUITY_COLOR, 100n);
    const vaultKey = [...venue.sim.ledger().vault][0]?.[0];
    if (!vaultKey) throw new Error('wicked(test): the vault is empty');
    const zero = { bytes: new Uint8Array(32) };

    venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
      caller: { ...cred, eligibilityPath: eligibilityPath(venue, alice.ownerTag) },
      withdrawAuth: {
        signature: signWithdrawal(alice, note, zero.bytes, venue.sim.ledger().epochNo),
        notePath: notePath(venue, note.commitment),
      },
    });
    await expectRejects(
      () =>
        venue.sim.call(
          'withdraw',
          EQUITY,
          note.amount,
          alice.ownerTag,
          alice.spend.x,
          alice.spend.y,
          note.r,
          vaultKey,
          zero,
        ),
      'zero key',
    );
  });
});

describe('governance guards', () => {
  it('rejects governance from anyone but the admin', async () => {
    const venue = await deployVenue();
    const mallory = createAccount();

    venue.sim.privateState = createWickedPrivateState(mallory.localSecret);
    await expectRejects(
      () => venue.sim.call('govern', ...govern.setFeeBps(1n)),
      'caller is not the admin',
    );
    await expectRejects(
      () => venue.sim.call('govern', ...govern.admitAccount(mallory.ownerTag)),
      'caller is not the admin',
    );
    await expectRejects(
      () => venue.sim.call('govern', ...govern.setPaused(true)),
      'caller is not the admin',
    );
  });

  it('refuses a fee rate above the hard cap, even from the admin', async () => {
    const venue = await deployVenue();
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
    await expectRejects(
      () => venue.sim.call('govern', ...govern.setFeeBps(501n)),
      'may not exceed 500 bps',
    );
    await venue.sim.call('govern', ...govern.setFeeBps(500n));
    expect(venue.sim.ledger().feeBps).toBe(500n);
  });

  it('stops every value-moving circuit when paused', async () => {
    const venue = await deployVenue();
    const alice = createAccount();
    const cred = await onboard(venue, alice);

    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
    await venue.sim.call('govern', ...govern.setPaused(true));

    const note = createNote(EQUITY, 100n, alice.ownerTag);
    venue.sim.privateState = createWickedPrivateState(alice.localSecret, {
      caller: { ...cred, eligibilityPath: eligibilityPath(venue, alice.ownerTag) },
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
      'contract is paused',
    );

    const order = createOrder({
      side: SELL,
      assetId: EQUITY,
      lots: 1n,
      limitPrice: 1n,
      expiry: venue.farFuture,
      owner: alice.ownerTag,
    });
    await expectRejects(
      () => venue.sim.call('submitOrder', order.commitment),
      'contract is paused',
    );
  });

  it('rotates the admin and locks out the previous one', async () => {
    const venue = await deployVenue();
    const next = createAccount();
    const { adminTagOf } = await import('../../packages/sdk/src/index.js');

    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
    await venue.sim.call('govern', ...govern.rotateAdmin(adminTagOf(next.localSecret)));

    await expectRejects(
      () => venue.sim.call('govern', ...govern.setFeeBps(7n)),
      'caller is not the admin',
    );

    venue.sim.privateState = createWickedPrivateState(next.localSecret);
    await venue.sim.call('govern', ...govern.setFeeBps(7n));
    expect(venue.sim.ledger().feeBps).toBe(7n);
  });

  it('refuses to rotate the admin to the zero tag, which would brick the venue', async () => {
    const venue = await deployVenue();
    venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
    await expectRejects(
      () => venue.sim.call('govern', ...govern.rotateAdmin(new Uint8Array(32))),
      'zero tag',
    );
  });
});
