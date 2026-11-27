// Compiles every Compact contract in `contracts/` with the pinned toolchain.
//
// `--fast` passes `--skip-zk`, which skips proving-key generation. That output
// is enough for the simulator suites and takes seconds instead of minutes; the
// full build is what you deploy.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { lockArtifacts } from './artifact-lock.mjs';

const root = path.resolve(import.meta.dirname, '..');
lockArtifacts(root, 'Compact compilation');
const pins = JSON.parse(readFileSync(path.join(root, 'toolchain.json'), 'utf8'));
const compact = path.join(root, '.tools', 'compact');

if (!existsSync(compact)) {
  console.error(
    `Missing ${compact}.\n` +
      'Install the pinned Compact devtools binary first — see the README.',
  );
  process.exit(1);
}

const version = execFileSync(compact, ['compile', '--version'], { encoding: 'utf8' }).trim();
if (!version.startsWith(pins.compact.compiler)) {
  console.error(
    `Compiler mismatch: toolchain.json pins ${pins.compact.compiler}, found "${version}".\n` +
      `Run: ./.tools/compact update ${pins.compact.compiler}`,
  );
  process.exit(1);
}

const fast = process.argv.includes('--fast');
const contractsDir = path.join(root, 'contracts');

// Only top-level contracts are compiled. Modules (notes, attest) are pulled in
// by the contracts that import them and are not contracts in their own right.
const MODULES = new Set(['notes.compact', 'attest.compact', 'rfq.compact']);
const sources = readdirSync(contractsDir)
  .filter((f) => f.endsWith('.compact') && !MODULES.has(f))
  .sort();

if (sources.length === 0) {
  console.error('No contracts found in contracts/.');
  process.exit(1);
}

for (const file of sources) {
  const name = path.basename(file, '.compact');
  const out = path.join(contractsDir, 'managed', name);
  const args = ['compile', ...(fast ? ['--skip-zk'] : []), path.join(contractsDir, file), out];
  process.stdout.write(`compiling ${file}${fast ? ' (skip-zk)' : ''} ... `);
  execFileSync(compact, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  console.log('ok');
}

console.log(
  `\nCompact ${version} | language ${pins.compact.language} | runtime ${pins.npm['compact-runtime']}`,
);
