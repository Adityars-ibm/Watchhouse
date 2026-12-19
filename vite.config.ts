import { defineConfig } from 'vite'

export default defineConfig({
  envDir: false,
  server: {
    proxy: {
      '/api/v1': {
        target: process.env.DAMTOWN_API_ORIGIN || 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
})
