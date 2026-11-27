import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Compile replaces verifier/prover artifacts. Never let a devnet run use a
// mixture of builds, even when both commands originate from different shells.
export function lockArtifacts(root, purpose) {
  const dir = path.join(root, '.tools', 'artifact-lock');
  try {
    mkdirSync(dir);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let owner;
    try { owner = JSON.parse(readFileSync(path.join(dir, 'owner.json'), 'utf8')); } catch {}
    if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
      try { process.kill(owner.pid, 0); } catch (probe) {
        if (probe.code === 'ESRCH') {
          rmSync(dir, { recursive: true });
          return lockArtifacts(root, purpose);
        }
      }
    }
    throw new Error(`Wicked artifacts are locked${owner ? ` by ${owner.purpose} (PID ${owner.pid})` : ''}. Wait for that command to finish.`);
  }
  writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, purpose }));
  let released = false;
  const release = () => {
    if (!released) { released = true; rmSync(dir, { recursive: true, force: true }); }
  };
  process.once('exit', release);
  return release;
}
