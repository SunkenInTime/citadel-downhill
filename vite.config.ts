import { defineConfig } from 'vite';

// The race rooms run in their own Worker (npm run race:server).
const proxy = { '/api/race': { target: process.env.RACE_SERVER ?? 'http://127.0.0.1:8787', ws: true } };

export default defineConfig({
  build: {
    rollupOptions: { input: ['index.html', 'rider.html'] },
    target: 'es2022',
    // Hashed JS/CSS go to /_app/ (cached immutable, see public/_headers). /assets/ holds the
    // unhashed models and audio copied from public/, which must revalidate after a deploy.
    assetsDir: '_app',
    chunkSizeWarningLimit: 2500,
  },
  server: { proxy, port: 5173, allowedHosts: ['.ts.net', 'localhost'] },
  preview: { proxy, port: 4173, allowedHosts: ['.ts.net', 'localhost'] },
});
