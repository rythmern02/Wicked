import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { lockArtifacts } from './artifact-lock.mjs';

const root = path.resolve(import.meta.dirname, '..');
const release = lockArtifacts(root, 'devnet tests');
for (const [contract, circuits] of [['wicked', ['govern', 'deposit', 'withdraw', 'submitOrder', 'cancelOrder', 'advanceEpoch', 'settleMatch']], ['rwaissuer', ['mint']]]) {
  for (const circuit of circuits) {
    if (!existsSync(path.join(root, 'contracts', 'managed', contract, 'keys', `${circuit}.prover`))) {
      throw new Error(`Missing proving key ${contract}/${circuit}. Run npm run compile before devnet tests.`);
    }
  }
}
const child = spawn(process.execPath, [path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'test/e2e', '--reporter=verbose'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, MIDNIGHT_NETWORK: process.env.MIDNIGHT_NETWORK ?? 'local' },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.once('error', (error) => { console.error(error.message); release(); process.exitCode = 1; });
child.once('exit', (code, signal) => { release(); process.exitCode = code ?? (signal ? 1 : 0); });
