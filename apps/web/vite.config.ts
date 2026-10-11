import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API runs on :3000; in production Caddy serves both from one origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false },
      '/socket.io': { target: 'http://127.0.0.1:3000', ws: true, changeOrigin: false },
      // LiveKit signaling (a local livekit-server on :7880)
      '/rtc': { target: 'http://127.0.0.1:7880', ws: true, changeOrigin: false },
    },
  },
  build: { sourcemap: false, target: 'es2022' },
});
