import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In development the API is proxied, so the browser talks to one origin (no CORS needed).
// A deployed dashboard sets VITE_API_URL to the API's address instead.
const api = 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(['/v1', '/auth', '/me', '/dashboard', '/admin'].map((p) => [p, api])),
  },
});
