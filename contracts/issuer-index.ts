// The reference RWA issuer, as Midnight.js consumes it.
//
// A test fixture: it mints the tokenized equity and quote stablecoin that a
// devnet wallet needs before it can deposit anything into Wicked's vault.
// Wicked itself never mints.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';
import { Contract as IssuerContract } from './managed/rwaissuer/contract/index.js';

export { Contract as IssuerContract, ledger as issuerLedger } from './managed/rwaissuer/contract/index.js';

// `fileURLToPath`, not `new URL(...).pathname`: the latter leaves the path
// percent-encoded, so a directory with a space in it resolves to nothing.
const here = path.dirname(fileURLToPath(import.meta.url));

export const issuerZkConfigPath = path.resolve(here, 'managed', 'rwaissuer');

export const CompiledIssuerContract = CompiledContract.make(
  'RwaIssuerContract',
  IssuerContract,
).pipe(
  CompiledContract.withWitnesses({}),
  CompiledContract.withCompiledFileAssets(issuerZkConfigPath),
);
