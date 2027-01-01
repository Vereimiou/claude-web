import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createRequire } from 'node:module'
import path from 'path'
import { defineConfig, normalizePath } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const require = createRequire(import.meta.url)
const pdfRoot = normalizePath(path.dirname(require.resolve('pdfjs-dist/package.json')))
const pdfAssets = 'assets/pdfjs-' + require('pdfjs-dist/package.json').version

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(), tailwindcss(),
    // 同源按需加载。使用 .js 让现有静态服务在 nosniff 下也能正确提供模块 Worker。
    viteStaticCopy({ targets: [
      { src: pdfRoot + '/legacy/build/pdf.worker.min.mjs', dest: pdfAssets, rename: { stripBase: true, name: 'pdf.worker.js' } },
      { src: pdfRoot + '/LICENSE', dest: pdfAssets, rename: { stripBase: true } },
      { src: pdfRoot + '/cmaps/*', dest: pdfAssets + '/cmaps', rename: { stripBase: true } },
      { src: pdfRoot + '/standard_fonts/*', dest: pdfAssets + '/standard_fonts', rename: { stripBase: true } },
      { src: [pdfRoot + '/wasm/*_nowasm_fallback.js', pdfRoot + '/wasm/LICENSE*'], dest: pdfAssets + '/wasm', rename: { stripBase: true } },
    ] }),
  ],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:7788', ws: true }, // ws: true 才能代理 WebSocket 事件通道
    },
  },
})
