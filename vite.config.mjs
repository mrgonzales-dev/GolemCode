import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  root: 'src/renderer',
  build: { outDir: '../../dist', emptyOutDir: true },
  server: { port: 5199, strictPort: true },
});
