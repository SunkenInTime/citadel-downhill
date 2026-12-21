import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rollupOptions: { input: ['index.html', 'rider.html'] },
    target: 'es2022',
    // Hashed JS/CSS go to /_app/ (cached immutable, see public/_headers). /assets/ holds the
    // unhashed models and audio copied from public/, which must revalidate after a deploy.
    assetsDir: '_app',
    chunkSizeWarningLimit: 2500,
  },
  server: { port: 5173, allowedHosts: ['.ts.net', 'localhost'] },
  preview: { port: 4173, allowedHosts: ['.ts.net', 'localhost'] },
});
