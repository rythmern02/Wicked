// Wicked — the fee-paying wallet for devnet runs.
//
// Adapted from the Midnight Foundation's example harness (Apache-2.0), which
// is identical across every official example. The saved-state machinery those
// examples carry is for long-lived public networks and is left out here: a
// local devnet starts from a new genesis each run, so a wallet syncs in
// seconds and there is nothing worth caching.
//
// What is kept verbatim is the part that is genuinely hard to get right:
// balancing and submitting a ledger 9 transaction through wallet SDK 2.
//
// ---------------------------------------------------------------------------
// WHAT THIS WALLET IS FOR, AND WHAT IT IS NOT
// ---------------------------------------------------------------------------
// It pays transaction fees. That is all. It is NOT a Wicked identity.
//
// Every identity in the protocol — who owns a note, who may spend it, who is
// compliance-eligible — comes from a witness secret and a Jubjub key held in
// private state, never from the wallet that submits the transaction. So one
// funded wallet can carry several institutions' traffic, which is exactly what
// the devnet suite does, and an observer watching the submitting wallet learns
// nothing about which institution acted.

import {
  type CoinPublicKey,
  type EncPublicKey,
  type FinalizedTransaction,
  type PreBinding,
  type Proof,
  type SignatureEnabled,
  LedgerParameters,
  Transaction,
  ZswapSecretKeys,
} from '@midnight-ntwrk/midnight-js-protocol/v9';
import {
  LedgerTransaction,
  type Ledger9WalletProvider,
  type TransactionAnswer,
} from '@midnight-ntwrk/midnight-js-types';
import { ttlOneHour } from '@midnight-ntwrk/midnight-js-utils';
import {
  DefaultForkSchedule,
  ProtocolVersion,
  WalletTransaction,
  WalletFacade,
  type FacadeState,
  type UnshieldedKeystore,
  type WalletSeeds,
} from '@midnightntwrk/wallet-sdk';
import {
  type DustWalletOptions,
  type EnvironmentConfiguration,
  FluentWalletBuilder,
  logger as testkitLogger,
} from '@midnight-ntwrk/testkit-js';
import * as Rx from 'rxjs';
import type { Logger } from 'pino';

/** A proven but not yet bound ledger 9 transaction: what a call hands the wallet. */
type UnboundTransaction = Transaction<SignatureEnabled, Proof, PreBinding>;

/**
 * Midnight.js 5 passes transactions around as era-tagged byte handles, so a
 * proven one has to be decoded before the wallet SDK can balance it. Checking
 * the era here turns a confusing downstream failure into a clear one.
 */
export function unboundFromHandle(handle: LedgerTransaction<'Unbound'>): UnboundTransaction {
  if (handle.era !== 'v9') {
    throw new Error(`wicked: expected a ledger 9 transaction, got ${handle.era}`);
  }
  return Transaction.deserialize('signature', 'proof', 'pre-binding', handle.serialize());
}

// testkit logs through its own module-level logger, and at info it prints the
// wallet's indexer and relay URLs — which on a public network carry a project
// token. Keep only its warnings and errors.
testkitLogger.level = 'warn';

/** The devnet's pre-funded genesis seeds. Local only; worthless anywhere else. */
export const LOCAL_SEEDS = {
  ALICE: '0000000000000000000000000000000000000000000000000000000000000001',
  BOB: '0000000000000000000000000000000000000000000000000000000000000002',
  CHARLIE: '0000000000000000000000000000000000000000000000000000000000000003',
} as const;

export type Role = keyof typeof LOCAL_SEEDS;

/**
 * The wallet secret for a role.
 *
 * On the local devnet this is a genesis seed, so there is nothing to set up.
 * On a public network it comes from the environment and never from a file in
 * the repository.
 */
export function resolveWalletSecret(network: string, role: Role): string {
  if (network === 'local') return LOCAL_SEEDS[role];
  const name = `MIDNIGHT_${network.toUpperCase()}_${role}_SEED`;
  const seed = process.env[name]?.trim();
  if (!seed) {
    throw new Error(
      `No wallet for role '${role}' on network '${network}'. Set ${name} in a gitignored ` +
        `.env.${network} or export it. It must be a funded wallet.`,
    );
  }
  return seed;
}

export class MidnightWalletProvider implements Ledger9WalletProvider {
  readonly wallet: WalletFacade;
  readonly unshieldedKeystore: UnshieldedKeystore;

  private readonly zswapSecretKeys: ZswapSecretKeys;

  private constructor(
    private readonly logger: Logger,
    wallet: WalletFacade,
    private readonly seeds: WalletSeeds,
    unshieldedKeystore: UnshieldedKeystore,
  ) {
    this.wallet = wallet;
    this.unshieldedKeystore = unshieldedKeystore;
    this.zswapSecretKeys = ZswapSecretKeys.fromSeed(seeds.shielded);
  }

  getCoinPublicKey(): CoinPublicKey {
    return this.zswapSecretKeys.coinPublicKey;
  }

  getEncryptionPublicKey(): EncPublicKey {
    return this.zswapSecretKeys.encryptionPublicKey;
  }

  /**
   * Balances a built transaction: adds the inputs that pay for it, signs them,
   * and finalizes.
   *
   * The signing step is not optional. Balancing can add unshielded inputs, and
   * the node rejects a transaction whose inputs are unsigned with
   * `InputsSignaturesLengthMismatch` (Custom error 192) — an error that gives
   * no hint about its cause.
   *
   * Wallet SDK 2 takes the keys from the seeds the wallet was started with, so
   * balancing no longer accepts a `secretKeys` argument the way 1.x did.
   */
  async balanceTx(
    handle: LedgerTransaction<'Unbound'>,
    ttl: Date = ttlOneHour(),
  ): Promise<TransactionAnswer> {
    const tx = unboundFromHandle(handle);
    const active = await this.activeProtocolVersion();
    const recipe = await this.wallet.balanceUnboundTransaction(
      WalletTransaction.adopt('Unbound', tx, active),
      { ttl },
    );
    const signed = await this.wallet.signRecipe(recipe, (payload) =>
      this.unshieldedKeystore.signDataAsync(payload),
    );
    const finalized = await this.wallet.finalizeRecipe(signed);
    const accepted = ProtocolVersion.epochOf(active, DefaultForkSchedule.v9);
    const unwrapped = WalletTransaction.unwrapWithin<FinalizedTransaction>(finalized, accepted);
    if (unwrapped._tag === 'Left') throw unwrapped.left;
    return unwrapped.right;
  }

  /**
   * Submits a finalized transaction.
   *
   * This resolves when the node ACCEPTS the transaction, not when it is
   * included in a block. Wait for the state you expect before the next step
   * rather than assuming the effect has landed.
   */
  async submitTx(
    tx: LedgerTransaction<'Finalized', 'v9'> | FinalizedTransaction,
  ): Promise<string> {
    const finalized: FinalizedTransaction = LedgerTransaction.isLedgerTransaction(tx)
      ? Transaction.deserialize('signature', 'proof', 'binding', tx.serialize())
      : tx;
    const active = await this.activeProtocolVersion();
    return this.wallet.submitTransaction(WalletTransaction.adopt('Finalized', finalized, active));
  }

  private async activeProtocolVersion(): Promise<ProtocolVersion.ProtocolVersion> {
    return (await Rx.firstValueFrom(this.wallet.state())).activeProtocolVersion;
  }

  async start(): Promise<void> {
    this.logger.info('wicked: starting wallet');
    await this.wallet.start(this.seeds);
  }

  async stop(): Promise<void> {
    return this.wallet.stop();
  }

  static async build(
    logger: Logger,
    env: EnvironmentConfiguration,
    seed: string,
  ): Promise<MidnightWalletProvider> {
    const dustOptions: DustWalletOptions = {
      ledgerParams: LedgerParameters.initialParameters(),
      additionalFeeOverhead: 1_000n,
      feeBlocksMargin: 5,
    };

    const built = await FluentWalletBuilder.forEnvironment(env)
      .withDustOptions(dustOptions)
      .withSeed(seed)
      .buildWithoutStarting();

    logger.info(`wicked: wallet address ${String(built.keystore.getBech32Address())}`);
    return new MidnightWalletProvider(logger, built.wallet, built.seeds, built.keystore);
  }
}

const isComplete = (progress: unknown): boolean => {
  if (!progress || typeof progress !== 'object') return false;
  const fn = (progress as { isStrictlyComplete?: unknown }).isStrictlyComplete;
  return typeof fn === 'function' && (fn as () => boolean).call(progress);
};

/** Waits until all three sub-wallets have caught up to the chain tip. */
export async function syncWallet(
  logger: Logger,
  wallet: WalletFacade,
  timeout = 300_000,
): Promise<FacadeState> {
  logger.info('wicked: syncing wallet');
  let emissions = 0;
  return Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.tap(() => emissions++),
      Rx.filter(
        (s: FacadeState) =>
          isComplete(s.shielded.progress) &&
          isComplete(s.unshielded.progress) &&
          isComplete(s.dust.progress),
      ),
      Rx.tap(() => logger.info(`wicked: wallet synced after ${emissions} updates`)),
      Rx.timeout({
        each: timeout,
        with: () =>
          Rx.throwError(
            () => new Error(`wicked: wallet sync timed out after ${timeout}ms (${emissions} updates)`),
          ),
      }),
    ),
  );
}

/**
 * Waits for spendable DUST.
 *
 * A synced wallet is not a funded one: a wallet can sit at chain tip with no
 * capacity to pay a fee. DUST is what pays fees on Midnight, and it accrues
 * from registered NIGHT over time, so a devnet that has just started has NIGHT
 * at genesis but no DUST until blocks have passed.
 */
export async function waitForDust(
  logger: Logger,
  wallet: WalletFacade,
  timeout = 300_000,
): Promise<bigint> {
  logger.info('wicked: waiting for spendable DUST');
  const state = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.filter((s: FacadeState) => s.dust.balance(new Date()) > 0n),
      Rx.timeout({
        each: timeout,
        with: () =>
          Rx.throwError(
            () =>
              new Error(
                `wicked: no spendable DUST after ${timeout}ms. On a devnet, let the chain ` +
                  'produce a few blocks. On a public network, fund the wallet and register ' +
                  'its NIGHT for DUST generation.',
              ),
          ),
      }),
    ),
  );
  const balance = state.dust.balance(new Date());
  logger.info(`wicked: DUST balance ${balance}`);
  return balance;
}

/** The wallet's spendable shielded balance of one token colour. */
export async function shieldedBalance(
  wallet: WalletFacade,
  colorHex: string,
): Promise<bigint> {
  const state = await Rx.firstValueFrom(wallet.state());
  return state.shielded.balances[colorHex] ?? 0n;
}

/**
 * Polls until the wallet can actually spend `amount` of a colour.
 *
 * A transaction is accepted before it is on chain and indexed, so a coin
 * minted to a wallet shows up some seconds later. Spending it before then
 * fails with `InsufficientFunds`, which says nothing about the real cause.
 */
export async function waitForShieldedBalance(
  logger: Logger,
  wallet: WalletFacade,
  colorHex: string,
  atLeast: bigint,
  timeoutMs = 300_000,
): Promise<bigint> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const balance = await shieldedBalance(wallet, colorHex);
    if (balance >= atLeast) {
      logger.info(`wicked: shielded balance ${balance} of ${colorHex.slice(0, 12)}…`);
      return balance;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `wicked: shielded balance of ${colorHex.slice(0, 12)}… is ${balance}, not ${atLeast}, ` +
          `after ${Math.round(timeoutMs / 1000)}s`,
      );
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }
}
