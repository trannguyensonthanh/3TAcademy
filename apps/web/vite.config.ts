import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    // hls.js (~600 kB) là thư viện bên thứ 3 không thể chia nhỏ hơn;
    // nó nằm ở chunk riêng, chỉ tải lười (lazy) khi mở trình phát video.
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      output: {
        // Tách thư viện nặng thành chunk vendor riêng: được cache lâu dài giữa các lần deploy
        // và chỉ tải khi mở trình phát video (hls.js).
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-hls': ['hls.js'],
          'vendor-markdown': ['react-markdown', 'rehype-sanitize'],
        },
      },
    },
  },
  server: {
    port: 3000,
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
