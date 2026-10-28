import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      // web.js 跑在沙盒裡，不能 require node_modules：把 Readability 打包進去
      externalizeDeps: { exclude: ['@mozilla/readability'] },
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts'), web: resolve('src/preload/web.ts') }
      }
    }
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [react()]
  }
})
