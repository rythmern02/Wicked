// Wicked — the devnet suite. Real node, real indexer, real proof server, real
// zero-knowledge proofs.
//
// The simulator suites in `test/sim` already cover every rule and every guard,
// and they do it in seconds. What this adds is the part a simulator cannot
// reach: that the circuits actually prove, that the proofs actually verify on
// chain, and that the public state an indexer serves back is the state we
// claim it is.
//
// ---------------------------------------------------------------------------
// ONE WALLET, FOUR IDENTITIES — and that is the point
// ---------------------------------------------------------------------------
// A single funded wallet pays every fee here. The admin, the two institutions
// and the matcher are four separate private states, each with its own witness
// secret and Jubjub key.
//
// That is Wicked's identity model working as designed: who owns a note, who
// may spend it and who is compliance-eligible all come from witness material,
// never from the wallet that submits the transaction. An observer watching the
// submitting wallet learns nothing about which institution acted.
//
// Expect this to take several minutes. Every successful call generates a real
// proof, and `settleMatch` is the largest circuit in the protocol.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import pino from 'pino';
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';

import { getConfig, isRemote } from '../../src/config.js';
import {
  MidnightWalletProvider,
  resolveWalletSecret,
  syncWallet,
  waitForDust,
  waitForShieldedBalance,
} from '../../src/wallet.js';
import { CompiledIssuerContract, issuerZkConfigPath } from '../../contracts/issuer-index.js';
import {
  encodeCoinPublicKey,
  encodeRawTokenType,
  rawTokenType,
} from '@midnight-ntwrk/compact-runtime';
import { buildProviders, ledgerState, type WickedProviders } from '../../src/providers.js';
import {
  CompiledWickedContract,
  ledger,
  zkConfigPath,
  type Leg,
} from '../../contracts/index.js';
import {
  createWickedPrivateState,
  type CredentialBundle,
  type MerklePath,
  type WickedPrivateState,
} from '../../contracts/witnesses.js';
import {
  BUY,
  SELL,
  buildLeg,
  bytes32FromString,
  createAccount,
  createNote,
  noteFrom as createTreasuryNote,
  createOrder,
  freshDepositCoin,
  govern,
  randomBytes32,
  settlementAmounts,
  signCancellation,
  signWithdrawal,
  type Note,
  type WickedAccount,
} from '../../packages/sdk/src/index.js';
import { CredentialIssuer } from '../../packages/issuer/src/index.js';
import { PriceAttestor, StaticPriceFeed } from '../../packages/attestor/src/index.js';

// GraphQL subscriptions need a WebSocket implementation in Node.
globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;

const logger = pino({ level: process.env['LOG_LEVEL'] ?? 'info' });
const config = getConfig();
const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';

// Asset IDs are Wicked's own identifiers and can be anything stable.
const EQUITY = bytes32FromString('tNVDA');
const QUOTE = bytes32FromString('USDG');

// Token COLOURS, by contrast, are not ours to choose: a shielded token's
// colour is derived from the issuing contract's address, which is what stops
// one contract minting another's token. So they are filled in once the
// reference issuers are deployed.
const EQUITY_DOMAIN = bytes32FromString('rwa:tNVDA');
const QUOTE_DOMAIN = bytes32FromString('rwa:USDG');
let EQUITY_COLOR: Uint8Array;
let QUOTE_COLOR: Uint8Array;
const FEE_BPS = 6n;
const POLICY_VERSION = 1;

const EQUITY_HELD = 1_000n;
const QUOTE_HELD = 500_000n;
const LOTS = 500n;

// Four identities, four private-state slots under one contract.
const STATE = {
  ADMIN: 'wicked-admin',
  ALICE: 'wicked-alice',
  BOB: 'wicked-bob',
  MATCHER: 'wicked-matcher',
} as const;

let wallet: MidnightWalletProvider;
let providers: WickedProviders;
let contractAddress: string;

const issuer = new CredentialIssuer({
  restrictedJurisdictions: new Set([840]),
  policyVersion: POLICY_VERSION,
  validitySeconds: 90 * 24 * 60 * 60,
});
const feed = new StaticPriceFeed();
const attestor = new PriceAttestor(feed);

const admin = createAccount();
const alice = createAccount();
const bob = createAccount();

let aliceCred: CredentialBundle;
let bobCred: CredentialBundle;
let aliceNote: Note;
let bobNote: Note;
let aliceProceedsNote: Note;
let epochNo: bigint;
let price: bigint;

const farFuture = BigInt(Math.floor(Date.now() / 1000)) + 3_600_000n;

/** The contract's public ledger, decoded from what the indexer serves. */
async function queryLedger() {
  const state = await providers.publicDataProvider.queryContractState(contractAddress);
  expect(state).not.toBeNull();
  return ledger(ledgerState(state));
}

/** Stages the private state a circuit's witnesses will read, then calls it. */
async function callAs(
  slot: string,
  state: WickedPrivateState,
  circuitId: string,
  args: unknown[] = [],
) {
  await providers.privateStateProvider.forContract(contractAddress).set(slot, state);
  const result = await submitCallTx(providers, {
    compiledContract: CompiledWickedContract,
    contractAddress,
    privateStateId: slot,
    circuitId,
    additionalCoinEncPublicKeyMappings: new Map([
      [String(wallet.getCoinPublicKey()), String(wallet.getEncryptionPublicKey())],
    ]),
    // A circuit that takes no arguments of its own has no `args` member at
    // all, rather than an empty one, so omit it rather than passing [].
    ...(args.length > 0 ? { args } : {}),
  } as never);
  expect(result.public.status).toEqual(SucceedEntirely);
  return result;
}

// Shared between the order and settlement steps.
let orders: {
  sellOrder: ReturnType<typeof createOrder>;
  buyOrder: ReturnType<typeof createOrder>;
};

/** An account's eligibility path, read from the live on-chain tree. */
async function eligibilityPath(tag: Uint8Array): Promise<MerklePath> {
  const path = (await queryLedger()).eligibility.findPathForLeaf(tag);
  if (!path) throw new Error('wicked(e2e): account is not in the eligibility tree');
  return path as MerklePath;
}

/** A note's membership path, read from the live commitment tree. */
async function notePath(commitment: Uint8Array): Promise<MerklePath> {
  const path = (await queryLedger()).notes.findPathForLeaf(commitment);
  if (!path) throw new Error('wicked(e2e): note is not in the commitment tree');
  return path as MerklePath;
}

describe('Wicked on a Midnight devnet', () => {
  beforeAll(async () => {
    const env: EnvironmentConfiguration = {
      walletNetworkId: config.networkId,
      networkId: config.networkId,
      indexer: config.indexer,
      indexerWS: config.indexerWS,
      node: config.node,
      nodeWS: config.nodeWS,
      faucet: config.faucet,
      proofServer: config.proofServer,
    };

    wallet = await MidnightWalletProvider.build(logger, env, resolveWalletSecret(network, 'ALICE'));
    await wallet.start();
    await syncWallet(logger, wallet.wallet);
    // Synced is not funded. DUST pays fees, and it accrues over blocks.
    await waitForDust(logger, wallet.wallet);

    providers = buildProviders(wallet, zkConfigPath, config, 'e2e');

    // ---------------------------------------------------------------------
    // Mint the assets Wicked will custody.
    //
    // Wicked never mints — it holds tokenized equities and a quote stablecoin
    // that somebody else issued. That separation is the real architecture, and
    // it is also a hard testing requirement: a wallet cannot deposit a
    // tokenized equity into the vault unless something minted it first.
    // ---------------------------------------------------------------------
    const issuerProviders = buildProviders(wallet, issuerZkConfigPath, config, 'issuer');

    const deployIssuer = async (domain: Uint8Array, label: string) => {
      const deployed = await deployContract(issuerProviders, {
        compiledContract: CompiledIssuerContract,
        privateStateId: `issuer-${label}`,
        initialPrivateState: {},
        args: [domain],
      } as never);
      const address = deployed.deployTxData.public.contractAddress;
      // Derived off-chain, exactly as the contract derives it in-circuit, so
      // no transaction is needed just to learn the colour.
      // `encode*` goes hex-string to bytes and `decode*` the other way round,
      // which reads backwards: rawTokenType takes and returns the string forms.
      const color = encodeRawTokenType(rawTokenType(domain, address));
      logger.info(`wicked: ${label} issuer at ${address}`);
      return { address, color };
    };

    const equityIssuer = await deployIssuer(EQUITY_DOMAIN, 'tNVDA');
    const quoteIssuer = await deployIssuer(QUOTE_DOMAIN, 'USDG');
    EQUITY_COLOR = equityIssuer.color;
    QUOTE_COLOR = quoteIssuer.color;

    const recipient = { bytes: encodeCoinPublicKey(wallet.getCoinPublicKey()) };
    // Without this mapping the mint creates no coin ciphertext, so the wallet
    // never learns the coin exists and cannot spend it. The symptom is an
    // `InsufficientFunds` failure much later, during balancing.
    const encryptionKeys = new Map<string, string>([
      [String(wallet.getCoinPublicKey()), String(wallet.getEncryptionPublicKey())],
    ]);

    const mint = async (
      issuer: { address: string; color: Uint8Array },
      label: string,
      amount: bigint,
    ) => {
      await submitCallTx(issuerProviders, {
        compiledContract: CompiledIssuerContract,
        contractAddress: issuer.address,
        privateStateId: `issuer-${label}`,
        circuitId: 'mint',
        args: [recipient, amount, randomBytes32()],
        additionalCoinEncPublicKeyMappings: encryptionKeys,
      } as never);
      // Accepted is not spendable: wait until the wallet has actually indexed it.
      await waitForShieldedBalance(
        logger,
        wallet.wallet,
        Buffer.from(issuer.color).toString('hex'),
        amount,
      );
    };

    await mint(equityIssuer, 'tNVDA', EQUITY_HELD);
    await mint(quoteIssuer, 'USDG', QUOTE_HELD);

    logger.info(`wicked: ready on '${network}'`);
  }, 1_800_000);

  afterAll(async () => {
    if (wallet) await wallet.stop();
  });

  // Everything above is harness setup. The tests begin here.

  it('deploys the venue with the issuer and attestor keys pinned', async () => {
    const deployed = await deployContract(providers, {
      compiledContract: CompiledWickedContract,
      privateStateId: STATE.ADMIN,
      // The constructor calls localSecretKey(), so it must run as the admin.
      initialPrivateState: createWickedPrivateState(admin.localSecret),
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
    } as never);

    contractAddress = deployed.deployTxData.public.contractAddress;
    logger.info(`wicked: deployed at ${contractAddress}`);

    const l = await queryLedger();
    expect(l.quoteAsset).toEqual(QUOTE);
    expect(l.feeBps).toBe(FEE_BPS);
    expect(l.paused).toBe(false);
    expect(l.epochNo).toBe(0n);
  }, 900_000);

  it('registers the equity and the quote asset', async () => {
    const adminState = createWickedPrivateState(admin.localSecret);
    await callAs(STATE.ADMIN, adminState, 'govern', govern.registerAsset(EQUITY, EQUITY_COLOR, 1n));
    await callAs(STATE.ADMIN, adminState, 'govern', govern.registerAsset(QUOTE, QUOTE_COLOR, 1n));

    const l = await queryLedger();
    expect(l.assets.member(EQUITY)).toBe(true);
    expect(l.assets.lookup(EQUITY).color).toEqual(EQUITY_COLOR);
    expect(l.assets.member(QUOTE)).toBe(true);
  }, 900_000);

  it('admits both institutions to the eligibility set', async () => {
    const adminState = createWickedPrivateState(admin.localSecret);
    await callAs(STATE.ADMIN, adminState, 'govern', govern.admitAccount(alice.ownerTag));
    await callAs(STATE.ADMIN, adminState, 'govern', govern.admitAccount(bob.ownerTag));

    const l = await queryLedger();
    expect(l.eligibility.findPathForLeaf(alice.ownerTag)).toBeDefined();
    expect(l.eligibility.findPathForLeaf(bob.ownerTag)).toBeDefined();

    // Credentials are issued off-chain and bound to each trading key.
    const a = issuer.issue(alice.ownerTag, { jurisdictionCode: 372, tier: 3, sanctioned: false });
    const b = issuer.issue(bob.ownerTag, { jurisdictionCode: 372, tier: 3, sanctioned: false });
    aliceCred = { ...a, eligibilityPath: await eligibilityPath(alice.ownerTag) };
    bobCred = { ...b, eligibilityPath: await eligibilityPath(bob.ownerTag) };
  }, 900_000);

  it('shields both institutions’ positions with real proofs', async () => {
    const depositFor = async (
      slot: string,
      account: WickedAccount,
      cred: CredentialBundle,
      assetId: Uint8Array,
      color: Uint8Array,
      amount: bigint,
    ): Promise<Note> => {
      const note = createNote(assetId, amount, account.ownerTag);
      await callAs(
        slot,
        createWickedPrivateState(account.localSecret, {
          caller: { ...cred, eligibilityPath: await eligibilityPath(account.ownerTag) },
        }),
        'deposit',
        // A fresh-nonce coin, never one copied from the wallet: that is what
        // makes it safe for the contract to store it publicly in `vault`.
        [assetId, freshDepositCoin(color, amount), account.ownerTag, note.r],
      );
      return note;
    };

    aliceNote = await depositFor(STATE.ALICE, alice, aliceCred, EQUITY, EQUITY_COLOR, EQUITY_HELD);
    bobNote = await depositFor(STATE.BOB, bob, bobCred, QUOTE, QUOTE_COLOR, QUOTE_HELD);

    const l = await queryLedger();
    expect(l.notes.findPathForLeaf(aliceNote.commitment)).toBeDefined();
    expect(l.notes.findPathForLeaf(bobNote.commitment)).toBeDefined();
    expect(l.vault.size()).toBe(2n);
  }, 1_800_000);

  it('opens a batch epoch against a signed midpoint', async () => {
    feed.set({ assetId: EQUITY, bid: 99n, ask: 101n, marketOpen: true });
    epochNo = (await queryLedger()).epochNo + 1n;
    const attested = await attestor.attest(EQUITY, epochNo);
    price = attested.attestation.midpoint;
    expect(price).toBe(100n);

    await callAs(
      STATE.ADMIN,
      createWickedPrivateState(admin.localSecret, { price: attested }),
      'advanceEpoch',
    );
    expect((await queryLedger()).epochNo).toBe(epochNo);
  }, 900_000);

  it('accepts two sealed orders that reveal nothing', async () => {
    const sellOrder = createOrder({
      side: SELL,
      assetId: EQUITY,
      lots: LOTS,
      limitPrice: 95n,
      expiry: farFuture,
      owner: alice.ownerTag,
    });
    const buyOrder = createOrder({
      side: BUY,
      assetId: EQUITY,
      lots: LOTS,
      limitPrice: 105n,
      expiry: farFuture,
      owner: bob.ownerTag,
    });
    orders = { sellOrder, buyOrder };

    await callAs(
      STATE.ALICE,
      createWickedPrivateState(alice.localSecret, {
        caller: { ...aliceCred, eligibilityPath: await eligibilityPath(alice.ownerTag) },
        order: sellOrder,
      }),
      'submitOrder',
      [sellOrder.commitment],
    );
    await callAs(
      STATE.BOB,
      createWickedPrivateState(bob.localSecret, {
        caller: { ...bobCred, eligibilityPath: await eligibilityPath(bob.ownerTag) },
        order: buyOrder,
      }),
      'submitOrder',
      [buyOrder.commitment],
    );

    const l = await queryLedger();
    expect(l.orders.member(sellOrder.commitment)).toBe(true);
    expect(l.orders.member(buyOrder.commitment)).toBe(true);
    // The public record of an order is a commitment and an epoch. Nothing else.
    expect(l.orders.lookup(sellOrder.commitment)).toBe(epochNo);
  }, 1_800_000);

  it('settles the block atomically at the midpoint, moving no coin', async () => {
    const { sellOrder, buyOrder } = orders;
    const economics = settlementAmounts(LOTS, price, FEE_BPS);

    // Each trader signs their own half, on their own machine.
    const aliceLeg = buildLeg(alice, {
      order: sellOrder,
      inputNote: aliceNote,
      takeAsset: QUOTE,
      takeAmount: economics.sellerTake,
      giveAmount: LOTS,
      price,
      epochNo,
    });
    const bobLeg = buildLeg(bob, {
      order: buyOrder,
      inputNote: bobNote,
      takeAsset: EQUITY,
      takeAmount: LOTS,
      giveAmount: economics.buyerGive,
      price,
      epochNo,
    });
    aliceProceedsNote = aliceLeg.proceedsNote;

    const toLeg = (
      order: typeof sellOrder,
      account: WickedAccount,
      note: Note,
      leg: typeof aliceLeg,
    ): Leg => ({
      side: order.side,
      lots: order.lots,
      limitPrice: order.limitPrice,
      orderExpiry: order.expiry,
      orderSalt: order.salt,
      owner: account.ownerTag,
      vkX: account.spend.x,
      vkY: account.spend.y,
      inAmount: note.amount,
      inR: note.r,
      proceedsR: leg.proceedsNote.r,
      changeR: leg.changeNote.r,
    });

    feed.set({ assetId: EQUITY, bid: price, ask: price, marketOpen: true });
    const attested = await attestor.attest(EQUITY, epochNo);

    const vaultBefore = [...(await queryLedger()).vault].map(([k, v]) => [
      Buffer.from(k).toString('hex'),
      v.value,
    ]);

    // The matcher holds two signatures and the traders' precomputed outputs.
    // It holds no spending key and no funds.
    const matcherState = createWickedPrivateState(new Uint8Array(32), {
      legs: [
          {
            intentSig: aliceLeg.signature,
            notePath: await notePath(aliceNote.commitment),
            credential: { ...aliceCred, eligibilityPath: await eligibilityPath(alice.ownerTag) },
          },
          {
            intentSig: bobLeg.signature,
            notePath: await notePath(bobNote.commitment),
            credential: { ...bobCred, eligibilityPath: await eligibilityPath(bob.ownerTag) },
          },
        ],
      price: attested,
    });
    await callAs(
      STATE.MATCHER,
      matcherState,
      'settleMatch',
      [EQUITY, toLeg(sellOrder, alice, aliceNote, aliceLeg), toLeg(buyOrder, bob, bobNote, bobLeg)],
    );

    const l = await queryLedger();

    // Two notes destroyed; four trader notes and a treasury fee note created.
    expect(l.spent.member(aliceLeg.nullifier)).toBe(true);
    expect(l.spent.member(bobLeg.nullifier)).toBe(true);
    for (const n of [
      aliceLeg.proceedsNote,
      aliceLeg.changeNote,
      bobLeg.proceedsNote,
      bobLeg.changeNote,
    ]) {
      expect(l.notes.findPathForLeaf(n.commitment)).toBeDefined();
    }

    // Both orders retired, the fee accrued, and the audit journal advanced.
    expect(l.orders.member(sellOrder.commitment)).toBe(false);
    expect(l.orders.member(buyOrder.commitment)).toBe(false);
    expect(l.notes.findPathForLeaf(
      createTreasuryNote(QUOTE, economics.fee * 2n, admin.ownerTag, matcherState.treasuryR).commitment,
    )).toBeDefined();
    expect(l.journalHeads.member(alice.ownerTag)).toBe(true);

    // NO COIN MOVED. On a real chain, read back from a real indexer.
    const vaultAfter = [...l.vault].map(([k, v]) => [Buffer.from(k).toString('hex'), v.value]);
    expect(vaultAfter).toEqual(vaultBefore);
  }, 2_400_000);

  it('published no secret to the chain', async () => {
    const l = await queryLedger();
    const { assertNotInPublicState } = await import('../sim/harness.js');

    // The same invariants the simulator asserts, now against state an indexer
    // actually served back.
    assertNotInPublicState(l, {
      'seller note r': aliceNote.r,
      'buyer note r': bobNote.r,
      'sell order salt': orders.sellOrder.salt,
      'buy order salt': orders.buyOrder.salt,
      'seller viewing key': alice.viewKey,
      'buyer viewing key': bob.viewKey,
      'admin local secret': admin.localSecret,
    });
  }, 300_000);

  it('cancels unmatched interest using the owner signature and private salt', async () => {
    const order = createOrder({ side: SELL, assetId: EQUITY, lots: 1n, limitPrice: 200n,
      expiry: farFuture, owner: alice.ownerTag });
    await callAs(STATE.ALICE, createWickedPrivateState(alice.localSecret, {
      caller: { ...aliceCred, eligibilityPath: await eligibilityPath(alice.ownerTag) }, order,
    }), 'submitOrder', [order.commitment]);
    expect((await queryLedger()).orders.member(order.commitment)).toBe(true);
    await callAs(STATE.ALICE, createWickedPrivateState(alice.localSecret, {
      cancelAuth: { signature: signCancellation(alice, order.commitment, epochNo), salt: order.salt },
    }), 'cancelOrder', [order.commitment, alice.spend.x, alice.spend.y]);
    const state = await queryLedger();
    expect(state.orders.member(order.commitment)).toBe(false);
    expect(state.orderAuthorities.member(order.commitment)).toBe(false);
  }, 900_000);

  it('withdraws settled proceeds with a real proof and preserves the vault change', async () => {
    const before = await queryLedger();
    const [vaultKey, coin] = [...before.vault].find(([, value]) =>
      Buffer.from(value.color).equals(Buffer.from(QUOTE_COLOR)))!;
    const recipient = { bytes: encodeCoinPublicKey(wallet.getCoinPublicKey()) };
    await callAs(STATE.ALICE, createWickedPrivateState(alice.localSecret, {
      caller: { ...aliceCred, eligibilityPath: await eligibilityPath(alice.ownerTag) },
      withdrawAuth: {
        signature: signWithdrawal(alice, aliceProceedsNote, recipient.bytes, epochNo),
        notePath: await notePath(aliceProceedsNote.commitment),
      },
    }), 'withdraw', [QUOTE, aliceProceedsNote.amount, alice.ownerTag, alice.spend.x, alice.spend.y,
      aliceProceedsNote.r, vaultKey, recipient]);
    const after = await queryLedger();
    expect(after.vault.member(vaultKey)).toBe(false);
    const remaining = [...after.vault].filter(([, value]) =>
      Buffer.from(value.color).equals(Buffer.from(QUOTE_COLOR)))
      .reduce((sum, [, value]) => sum + value.value, 0n);
    expect(remaining).toBe(coin.value - aliceProceedsNote.amount);
    expect(after.spent.size()).toBe(before.spent.size() + 1n);
  }, 900_000);
});

// `isRemote` is referenced so a public-network run stays an explicit choice.
void isRemote;
