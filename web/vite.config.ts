import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: '常识校本',
        short_name: '常识校本',
        lang: 'zh-CN',
        start_url: '/',
        display: 'standalone',
        theme_color: '#1F5A4C',
        background_color: '#F4F1EA',
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
