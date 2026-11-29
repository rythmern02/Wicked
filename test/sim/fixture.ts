// Wicked — the shared test fixture.
//
// Builds a complete, running venue in memory: an admin, a credential issuer, a
// price attestor, two institutions, a registered equity and quote asset, and
// funded shielded positions for both sides.
//
// Everything here uses the real components — the real issuer, the real
// attestor, the real matcher, the contract's own pure circuits. Nothing about
// the protocol is stubbed; only the network is.

import { Contract, ledger, pureCircuits } from '../../contracts/index.js';
import {
  createWickedPrivateState,
  witnesses,
  type CredentialBundle,
  type MerklePath,
  type WickedPrivateState,
} from '../../contracts/witnesses.js';
import {
  bytes32FromString,
  createAccount,
  createNote,
  freshDepositCoin,
  govern,
  randomBytes32,
  settlementAmounts,
  type Note,
  type WickedAccount,
} from '../../packages/sdk/src/index.js';
import { CredentialIssuer, type ScreeningResult } from '../../packages/issuer/src/index.js';
import { PriceAttestor, StaticPriceFeed } from '../../packages/attestor/src/index.js';
import { Sim } from './harness.js';

export const EQUITY = bytes32FromString('tNVDA');
export const EQUITY_COLOR = bytes32FromString('color:tNVDA');
export const QUOTE = bytes32FromString('USDG');
export const QUOTE_COLOR = bytes32FromString('color:USDG');

export const FEE_BPS = 6n; // 6 bps a side, within the 5-8 bps Tier 1 band
export const POLICY_VERSION = 1;

export const CLEAN: ScreeningResult = { jurisdictionCode: 372, tier: 3, sanctioned: false };
export const US_RESTRICTED: ScreeningResult = { jurisdictionCode: 840, tier: 3, sanctioned: false };
export const SANCTIONED: ScreeningResult = { jurisdictionCode: 372, tier: 3, sanctioned: true };

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

export type WickedSim = Sim<
  InstanceType<typeof Contract<WickedPrivateState>>,
  WickedPrivateState,
  ReturnType<typeof ledger>
>;

export type Venue = {
  sim: WickedSim;
  issuer: CredentialIssuer;
  attestor: PriceAttestor;
  feed: StaticPriceFeed;
  admin: WickedAccount;
  /** Far-future expiry, so time is never the reason a test fails. */
  farFuture: bigint;
};

/** Deploys the contract with the issuer and attestor keys registered. */
export const deployVenue = async (): Promise<Venue> => {
  const issuer = new CredentialIssuer({
    restrictedJurisdictions: new Set([840]),
    policyVersion: POLICY_VERSION,
    validitySeconds: 90 * 24 * 60 * 60,
  });
  const feed = new StaticPriceFeed();
  const attestor = new PriceAttestor(feed);
  const admin = createAccount();

  const sim = (await Sim.deploy({
    contract: new Contract(witnesses),
    ledger,
    privateState: createWickedPrivateState(admin.localSecret),
    args: [
      attestor.verifyingKey.x,
      attestor.verifyingKey.y,
      issuer.verifyingKey.x,
      issuer.verifyingKey.y,
      QUOTE,
      FEE_BPS,
      BigInt(POLICY_VERSION),
      admin.ownerTag,
    ],
    coinPublicKey: hex(randomBytes32()),
  })) as WickedSim;

  await sim.call('govern', ...govern.registerAsset(EQUITY, EQUITY_COLOR, 1n));
  await sim.call('govern', ...govern.registerAsset(QUOTE, QUOTE_COLOR, 1n));

  return {
    sim,
    issuer,
    attestor,
    feed,
    admin,
    farFuture: BigInt(Math.floor(Date.now() / 1000)) + 3_600_000n,
  };
};

/** Looks up an account's eligibility path from the live on-chain tree. */
export const eligibilityPath = (venue: Venue, tag: Uint8Array): MerklePath => {
  const path = venue.sim.ledger().eligibility.findPathForLeaf(tag);
  if (!path) throw new Error('wicked(test): account is not in the eligibility tree');
  return path as MerklePath;
};

/** Looks up a note's membership path from the live commitment tree. */
export const notePath = (venue: Venue, commitment: Uint8Array): MerklePath => {
  const path = venue.sim.ledger().notes.findPathForLeaf(commitment);
  if (!path) throw new Error('wicked(test): note is not in the commitment tree');
  return path as MerklePath;
};

/** Admits an account and issues it a credential bound to its trading key. */
export const onboard = async (
  venue: Venue,
  account: WickedAccount,
  screening: ScreeningResult = CLEAN,
): Promise<CredentialBundle> => {
  // The admin runs with its own private state, since `requireAdmin` hashes the
  // local secret in-circuit.
  venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret);
  await venue.sim.call('govern', ...govern.admitAccount(account.ownerTag));

  const issued = venue.issuer.issue(account.ownerTag, screening);
  return {
    credential: issued.credential,
    signature: issued.signature,
    eligibilityPath: eligibilityPath(venue, account.ownerTag),
  };
};

/**
 * Deposits a shielded position and returns the resulting note.
 *
 * The coin is built with `freshDepositCoin`, never copied from a wallet coin:
 * that fresh nonce is what makes it safe for the contract to store the coin
 * publicly in `vault`.
 */
export const deposit = async (
  venue: Venue,
  account: WickedAccount,
  credential: CredentialBundle,
  assetId: Uint8Array,
  color: Uint8Array,
  amount: bigint,
): Promise<Note> => {
  const note = createNote(assetId, amount, account.ownerTag);
  venue.sim.privateState = createWickedPrivateState(account.localSecret, {
    caller: { ...credential, eligibilityPath: eligibilityPath(venue, account.ownerTag) },
  });
  await venue.sim.call(
    'deposit',
    assetId,
    freshDepositCoin(color, amount),
    account.ownerTag,
    note.r,
  );
  return note;
};

/** Sets a quote and advances the epoch against a freshly signed attestation. */
export const openEpoch = async (
  venue: Venue,
  params: { bid: bigint; ask: bigint; marketOpen?: boolean },
): Promise<{ price: bigint; epochNo: bigint }> => {
  venue.feed.set({
    assetId: EQUITY,
    bid: params.bid,
    ask: params.ask,
    marketOpen: params.marketOpen ?? true,
  });

  const nextEpoch = venue.sim.ledger().epochNo + 1n;
  const attested = await venue.attestor.attest(EQUITY, nextEpoch);

  venue.sim.privateState = createWickedPrivateState(venue.admin.localSecret, {
    price: attested,
  });
  await venue.sim.call('advanceEpoch');

  return { price: attested.attestation.midpoint, epochNo: nextEpoch };
};

/** A freshly signed attestation for the CURRENT epoch, as settlement needs. */
export const attestCurrentEpoch = async (
  venue: Venue,
  params: { bid: bigint; ask: bigint; marketOpen?: boolean },
) => {
  venue.feed.set({
    assetId: EQUITY,
    bid: params.bid,
    ask: params.ask,
    marketOpen: params.marketOpen ?? true,
  });
  return venue.attestor.attest(EQUITY, venue.sim.ledger().epochNo);
};

export { pureCircuits, settlementAmounts };

/** The private fee receipt retained by the successful settlement prover. */
export const treasuryCommitment = (venue: Venue, fee: bigint): Uint8Array =>
  pureCircuits.Notes_noteCommitment(QUOTE, fee * 2n, venue.sim.ledger().treasuryOwner,
    venue.sim.privateState.lastTreasuryR!);
