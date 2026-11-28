// Wicked — network endpoints.
//
// Every network's endpoints come from `toolchain.json`, which is the single
// source of truth for them as well as for versions. `MIDNIGHT_NETWORK` picks
// one; it defaults to `local`, the devnet in `compose.yml`.

import { readFileSync } from 'node:fs';
import path from 'node:path';

export type NetworkConfig = {
  networkId: string;
  indexer: string;
  indexerWS: string;
  node: string;
  nodeWS: string;
  proofServer: string;
  faucet: string;
};

type Pins = {
  networks: Record<string, Omit<NetworkConfig, 'proofServer' | 'faucet'> & { faucet?: string }>;
};

const root = path.resolve(import.meta.dirname, '..');
const pins = JSON.parse(readFileSync(path.join(root, 'toolchain.json'), 'utf8')) as Pins;

// The proof server is local by default and should stay that way. It sees every
// private witness value in the clear while it builds a proof, so pointing this
// at someone else's machine is a trust decision about that operator, not a
// transport setting.
const proofServer = (): string => process.env['MIDNIGHT_PROOF_SERVER'] ?? 'http://127.0.0.1:6300';

/**
 * Preprod is served by Blockfrost, which rejects every request without a
 * project token. The SDK's clients only take URLs, so the token rides along as
 * a query parameter — read from the environment and never written to a file.
 */
const withBlockfrostKey = (url: string, projectId: string): string =>
  `${url}${url.includes('?') ? '&' : '?'}project_id=${encodeURIComponent(projectId)}`;

export const getConfig = (): NetworkConfig => {
  const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';
  const pinned = pins.networks[network];
  if (!pinned) {
    throw new Error(
      `Unknown network '${network}'. Known: ${Object.keys(pins.networks).join(', ')}.`,
    );
  }

  const base: NetworkConfig = {
    ...pinned,
    faucet: pinned.faucet ?? '',
    proofServer: proofServer(),
  };

  if (network !== 'preprod') return base;

  const projectId = process.env['BLOCKFROST_PROJECT_ID']?.trim();
  if (!projectId) {
    throw new Error(
      'BLOCKFROST_PROJECT_ID is not set. Preprod is served by Blockfrost and needs a ' +
        'Midnight Preprod project token. Put it in a gitignored .env.preprod or export it.',
    );
  }
  return {
    ...base,
    indexer: withBlockfrostKey(base.indexer, projectId),
    indexerWS: withBlockfrostKey(base.indexerWS, projectId),
    node: withBlockfrostKey(base.node, projectId),
    nodeWS: withBlockfrostKey(base.nodeWS, projectId),
  };
};

/** True when the network is a public one rather than the local devnet. */
export const isRemote = (): boolean => (process.env['MIDNIGHT_NETWORK'] ?? 'local') !== 'local';
