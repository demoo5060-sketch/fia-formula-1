import { defineConfig } from 'vite';

// The preview proxy uses its own hostname. Pass it at runtime, never allow every host.
const previewHosts = (process.env.VITE_ALLOWED_HOSTS ?? '')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: previewHosts.length ? previewHosts : undefined,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: previewHosts.length ? previewHosts : undefined,
  },
  build: { outDir: 'dist', target: 'es2019' },
});
