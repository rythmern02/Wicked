// Wicked — the Midnight.js 5 provider bundle.
//
// Providers are the pluggable pieces a DApp needs to build, prove, balance and
// submit a transaction, and to read contract state back. Each party in the
// devnet suite gets its own bundle so their private states stay separate.

import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  type ContractStateRead,
  type MidnightProviders,
} from '@midnight-ntwrk/midnight-js-types';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import type { ImpureCircuits } from '../contracts/index.js';
import type { NetworkConfig } from './config.js';
import type { MidnightWalletProvider } from './wallet.js';

/**
 * The callable circuits, derived from the compiled contract's own types.
 *
 * Deriving it rather than listing it means adding or renaming a circuit in
 * `wicked.compact` never leaves a stale list here to drift out of date.
 */
export type WickedCircuits = keyof ImpureCircuits<unknown>;

export type WickedProviders = MidnightProviders<WickedCircuits>;

/** How long a built transaction stays valid, in seconds. */
const TX_TTL_SECONDS = Number(process.env['MIDNIGHT_TX_TTL_SECONDS'] ?? 3600);

export function buildProviders(
  wallet: MidnightWalletProvider,
  zkConfigPath: string,
  config: NetworkConfig,
  label: string,
): WickedProviders {
  // Midnight.js 5 checks every ZK artifact against `compiler/contract-manifest.json`
  // before use, so this path must be the compiler's output directory as
  // produced, `compiler/` subdirectory included.
  const zkConfigProvider = new NodeZkConfigProvider<WickedCircuits>(zkConfigPath);

  return {
    // Each party gets its own encrypted store. Sharing one would let a party's
    // witnesses see another's private state, which would quietly defeat the
    // whole point of the identity model.
    privateStateProvider: levelPrivateStateProvider({
      privateStateStoreName: `wicked-${label}-${Date.now()}`,
      privateStoragePasswordProvider: () => 'Wicked-Devnet-Password-1!',
      accountId: wallet.getCoinPublicKey(),
    }),
    publicDataProvider: indexerPublicDataProvider(config.indexer, config.indexerWS),
    zkConfigProvider,
    // Local by default. The proof server sees every private witness value in
    // the clear while it builds a proof.
    proofProvider: httpClientProofProvider(config.proofServer, zkConfigProvider),
    // Midnight.js 5 providers are tagged with the ledger eras they serve.
    // These lift the ledger-9-only wallet into the tagged interfaces.
    walletProvider: createLedger9WalletProvider(wallet),
    midnightProvider: createLedger9MidnightProvider((tx) => wallet.submitTx(tx)),
    config: { networkId: config.networkId, ttlSeconds: TX_TTL_SECONDS },
  };
}

/**
 * Decodes a contract's public ledger state as read from the indexer.
 *
 * Midnight.js 5 hands back serialized state tagged with the ledger era that
 * wrote it. Everything Wicked deploys is ledger 9, so only a ledger 9 decoder
 * is supplied and anything else is an error worth seeing rather than
 * swallowing.
 */
export function ledgerState(read: ContractStateRead | null) {
  if (read === null) throw new Error('wicked: contract state not found');
  if (read.contractState.era !== 'v9') {
    throw new Error(`wicked: expected ledger 9 contract state, got ${read.contractState.era}`);
  }
  return read.contractState.deserialize({ v9: ContractState }).data;
}
