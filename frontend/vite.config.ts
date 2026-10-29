import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { configDefaults, defineConfig } from 'vitest/config'
import { orderTrackingHeaders } from './tools/order-tracking-headers.ts'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [react(), orderTrackingHeaders()],
    server: {
      port: 5173,
      strictPort: true,
      // Keep local proxy connections active before their idle timeout expires.
      ws: { timeout: 5_000 },
      watch: { usePolling: env.WATCH_USE_POLLING === 'true' },
      proxy: {
        '/api': { target: env.API_PROXY_TARGET || 'http://127.0.0.1:8000' },
        '/uploads': { target: env.API_PROXY_TARGET || 'http://127.0.0.1:8000' },
      },
    },
    preview: { port: 4173, strictPort: true },
    test: {
      exclude: [...configDefaults.exclude, 'integration/**'],
      environment: 'jsdom',
      // Leave capacity for Vite's lazy route transforms during UI tests.
      maxWorkers: 4,
      setupFiles: ['./src/test/setup.ts'],
      clearMocks: true,
      restoreMocks: true,
    },
  }
})
