import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(import.meta.dirname),
  publicDir: path.resolve(import.meta.dirname, '../assets'),
  server: { host: '127.0.0.1', port: 5173, strictPort: true,
    fs: { strict: true, allow: [path.resolve(import.meta.dirname), path.resolve(import.meta.dirname, '../assets')] } },
  build: { outDir: path.resolve(import.meta.dirname, '../dist/web'), emptyOutDir: true },
});
