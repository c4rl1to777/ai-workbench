import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    allowedHosts: ['aiwb.omega-mesh.org','aiwb.omega-mesh.com'], 
  },
  preview: {
    port: 5173,
    strictPort: true,
  },
  worker: {
    format: 'es',
  },
  publicDir: 'public',
});