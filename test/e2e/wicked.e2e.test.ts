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


});
