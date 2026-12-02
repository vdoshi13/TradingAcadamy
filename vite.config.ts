import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages serves the site from /<repo-name>/. The deploy workflow sets
// BASE_PATH automatically; locally it defaults to '/'.
export default defineConfig({
  plugins: [react()],
  base: process.env.BASE_PATH || '/',
  build: { chunkSizeWarningLimit: 800 },
});
