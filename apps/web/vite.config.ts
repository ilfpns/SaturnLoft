/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// API 서버: 서버와 같은 OMA_PORT를 따른다 (여러 인스턴스를 나란히 띄울 때)
const SERVER = `http://127.0.0.1:${process.env.OMA_PORT ?? 4317}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': SERVER,
      '/ws': { target: SERVER, ws: true },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/vitest.setup.ts'],
  },
});
