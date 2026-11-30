import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { lockArtifacts } from './artifact-lock.mjs';

const root = path.resolve(import.meta.dirname, '..');
lockArtifacts(root, 'release evidence');
const circuits = ['govern', 'deposit', 'withdraw', 'submitOrder', 'cancelOrder', 'advanceEpoch', 'settleMatch'];
for (const name of circuits) {
  await stat(path.join(root, 'contracts/managed/wicked/keys', `${name}.prover`));
}
const walk = async (directory) => {
  const entries = await readdir(path.join(root, directory), { withFileTypes: true });
  const results = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) results.push(...await walk(file));
    else if (entry.isFile()) results.push(file);
  }
  return results;
};
const hashFile = async (file) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(root, file))) hash.update(chunk);
  return { path: file, bytes: (await stat(path.join(root, file))).size, sha256: hash.digest('hex') };
};
const sourcePaths = (await walk('contracts')).filter((file) => !file.includes('/managed/') && /\.(compact|ts)$/.test(file));
for (const directory of ['packages', 'src', 'scripts', 'test', 'docs', 'web', 'assets', 'deployments']) {
  sourcePaths.push(...(await walk(directory)).filter((file) => /\.(ts|mjs|md|js|cjs|py|html|css|svg|json)$/.test(file)));
}
sourcePaths.push('vercel.json', '.vercelignore', 'README.md', 'brand.md', '.gitignore', 'package.json', 'package-lock.json', 'toolchain.json', 'compose.yml', 'tsconfig.json', 'vitest.config.ts');
const artifactPaths = await walk('contracts/managed');
const evidence = {
  generatedAt: new Date().toISOString(),
  runtime: { node: process.version, platform: process.platform, arch: process.arch },
  // This workspace has no Git metadata. Hashes identify the exact review input.
  meaning: 'Artifact inventory, not a test result, audit sign-off, or mainnet approval.',
  sources: await Promise.all(sourcePaths.sort().map(hashFile)),
  artifacts: [],
  provableCoreCircuits: circuits,
  compilerExecutable: await hashFile('.tools/compact'),
};
// Hash proving keys sequentially to keep memory and disk load bounded.
for (const file of artifactPaths.sort()) evidence.artifacts.push(await hashFile(file));
await mkdir(path.join(root, 'artifacts'), { recursive: true });
const target = path.join(root, 'artifacts', 'release-evidence.json');
await writeFile(target, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`Wrote ${target} (${evidence.sources.length} sources, ${evidence.artifacts.length} artifacts).`);
