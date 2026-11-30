import { defineConfig } from 'vite';
import path from 'node:path';
import { readFileSync } from 'node:fs';

export default defineConfig({
  root: path.resolve(import.meta.dirname),
  publicDir: path.resolve(import.meta.dirname, '../assets'),
  plugins: [{
    name: 'wicked-public-documentation',
    apply: 'build',
    generateBundle() {
      for (const [fileName, source] of [['README.md', '../README.md'], ['deployment.json', '../deployments/local.json']]) {
        this.emitFile({ type: 'asset', fileName: fileName!, source: readFileSync(path.resolve(import.meta.dirname, source!)) });
      }
    },
  }],
  server: { host: '127.0.0.1', port: 5173, strictPort: true,
    fs: { strict: true, allow: [path.resolve(import.meta.dirname), path.resolve(import.meta.dirname, '../assets')] } },
  build: { outDir: path.resolve(import.meta.dirname, '../dist/web'), emptyOutDir: true },
});
