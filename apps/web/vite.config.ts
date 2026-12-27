import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const pathFromHere = (value: string) => fileURLToPath(new URL(value, import.meta.url))
const proxy = {
  '/api': { target: 'http://127.0.0.1:3100', changeOrigin: false },
  '/health': { target: 'http://127.0.0.1:3100', changeOrigin: false },
}

export default defineConfig({
  root: pathFromHere('./'),
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 3000,
    strictPort: true,
    proxy,
    fs: {
      strict: true,
      allow: [pathFromHere('./'), pathFromHere('../../packages/contracts/src/'), pathFromHere('../../node_modules/')],
    },
  },
  preview: { host: '127.0.0.1', port: 3000, strictPort: true, proxy },
  build: {
    outDir: pathFromHere('../../dist/web/'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
})
