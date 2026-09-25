import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The app is served by the gateway at /playground (static output of
// `npm run playground:build`), so asset URLs must be prefixed with the mount
// path — the same arrangement as the VitePress docs site at /docs.
export default defineConfig({
  base: '/playground/',
  plugins: [react(), tailwindcss()],
  resolve: {
    // The root node_modules hoists react@18 for VitePress's docsearch while
    // this package nests react@19; dedupe forces every importer (react-markdown
    // included) onto this package's copy so only one React ships in the bundle.
    dedupe: ['react', 'react-dom']
  },
  server: {
    port: 5173,
    // Dev server proxy: the gateway API stays same-origin during development,
    // so gateway auth, OAuth callbacks, and credentials all behave exactly
    // like production.
    proxy: {
      '/v1': 'http://127.0.0.1:3000',
      '/docs': 'http://127.0.0.1:3000',
      '/openapi.json': 'http://127.0.0.1:3000'
    }
  },
  build: {
    outDir: 'dist',
    sourcemap: true
  }
});
