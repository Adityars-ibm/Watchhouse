import { defineConfig } from 'vite'

const apiPort = process.env.WATCHHOUSE_API_PORT || '8787'
const apiOrigin =
  process.env.WATCHHOUSE_API_ORIGIN ||
  process.env.DAMTOWN_API_ORIGIN ||
  `http://127.0.0.1:${apiPort}`

export default defineConfig({
  clearScreen: false,
  envDir: false,
  server: {
    proxy: {
      '/api/v1': {
        target: apiOrigin,
        changeOrigin: false,
      },
    },
  },
})
