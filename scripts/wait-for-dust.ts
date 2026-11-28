// Waits until the fee-paying wallet can actually pay a fee.
//
// A synced wallet is not a funded one. A wallet can sit at chain tip with no
// capacity to pay for anything, and the failure that produces later is opaque.
// DUST is what pays fees on Midnight and it accrues from registered NIGHT over
// blocks, so a devnet that has just come up has NIGHT at genesis but no DUST
// until the chain has moved.
//
// Run this between `npm run env:up` and `npm run test:e2e`.

import pino from 'pino';
import { WebSocket } from 'ws';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import { getConfig } from '../src/config.js';
import {
  MidnightWalletProvider,
  resolveWalletSecret,
  syncWallet,
  waitForDust,
} from '../src/wallet.js';

globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;

const logger = pino({ level: process.env['LOG_LEVEL'] ?? 'info' });
const config = getConfig();
const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';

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

const wallet = await MidnightWalletProvider.build(
  logger,
  env,
  resolveWalletSecret(network, 'ALICE'),
);

try {
  await wallet.start();
  await syncWallet(logger, wallet.wallet);
  const balance = await waitForDust(logger, wallet.wallet);
  logger.info(`wicked: wallet is ready to pay fees on '${network}' (DUST ${balance})`);
} finally {
  await wallet.stop();
}
