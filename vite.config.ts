/// <reference types="vite-plugin-pwa/client" />
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { viteStaticCopy } from 'vite-plugin-static-copy'
import { VitePWA } from 'vite-plugin-pwa'

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url))
const PRIVATE_TOOLS_ENTRY = path.join(ROOT_DIR, 'extensions/private-tools/src/index.ts')
const PRIVATE_TOOLS_ENABLED = process.env.KAIROS_PUBLIC_ONLY !== '1' && fs.existsSync(PRIVATE_TOOLS_ENTRY)
const PRIVATE_ARCHIVE_ICON = path.join(ROOT_DIR, 'extensions/private-tools/public/brands/annas-archive.png')

// npm run dev:lan / preview:lan 时以 HTTPS + 局域网可访问方式启动，
// 供安卓手机/平板通过 https://<电脑IP>:端口 安装 PWA（Service Worker 需要安全上下文）。
export default defineConfig(({ mode }) => {
  const pkg = require('./package.json')
  const lan = mode === 'lan'
  const sharedToolEntries = new Set(['PdfToolPage', 'IdPhotoPage', 'MediaParsePage'])
  return {
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    base: './',
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        '@private': fileURLToPath(new URL('./extensions/private-tools/src', import.meta.url)),
        '@private-tools': PRIVATE_TOOLS_ENABLED
          ? PRIVATE_TOOLS_ENTRY
          : fileURLToPath(new URL('./src/extensions/emptyPrivateTools.ts', import.meta.url)),
      },
    },
    // onnxruntime-web 用 import.meta.url 定位同目录的 .wasm。预构建到 .vite/deps 后，
    // dev server 不提供那个目录下的 wasm，请求会落到 index.html（MIME 不是 application/wasm）。
    // 排除预构建，让 dev 直接从 node_modules 提供运行时文件；生产构建不受影响。
    optimizeDeps: {
      exclude: ['onnxruntime-web'],
    },
    // OCR Worker 内联加载 onnxruntime-web 时会动态 import，Worker 必须是 ES 模块格式；
    // 这几个 Worker 本来就用 type: 'module' 创建。
    worker: {
      format: 'es',
    },
      build: {
      rollupOptions: {
        output: {
          chunkFileNames: chunk => sharedToolEntries.has(chunk.name) || (chunk.isDynamicEntry && (chunk.facadeModuleId?.includes('/modules/tools/') || chunk.facadeModuleId?.includes('/extensions/private-tools/')))
            ? 'assets/tools/[name]-[hash].js' : 'assets/[name]-[hash].js',
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      // PDF.js 中日韩字符映射与标准字体（CJK 文档文本提取/渲染必需）
      // + MediaPipe vision wasm（onnxruntime 的 wasm 由 Vite 从 bundle 自动打进 assets/，无需拷贝）
      viteStaticCopy({
        targets: [
          { src: 'node_modules/pdfjs-dist/cmaps', dest: 'pdfjs' },
          { src: 'node_modules/pdfjs-dist/standard_fonts', dest: 'pdfjs' },
          // MediaPipe vision wasm（证件照人脸/分割）：自带 SIMD 版，国内不依赖 jsDelivr；无 SIMD 的老机走 CDN 回退
          { src: 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js', dest: 'mediapipe' },
          { src: 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm', dest: 'mediapipe' },
          ...(PRIVATE_TOOLS_ENABLED && fs.existsSync(PRIVATE_ARCHIVE_ICON)
            ? [{ src: 'extensions/private-tools/public/brands/annas-archive.png', dest: 'brands' }]
            : []),
        ],
      }),
      ...(lan ? [basicSsl()] : []),
      VitePWA({
        registerType: 'prompt',
        includeAssets: ['favicon.png', 'icons/apple-touch-icon.png', 'intelligence.json'],
        manifest: {
          name: 'Kairos',
          short_name: 'Kairos',
          description: '任务清单 × 文档工作站的一体化个人工作台',
          lang: 'zh-CN',
          dir: 'ltr',
          start_url: './',
          scope: './',
          display: 'standalone',
          orientation: 'any',
          theme_color: '#2C55B8',
          background_color: '#F5F5F7',
          icons: [
            { src: './icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: './icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: './icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
          // 系统分享接收（v1.3）：文本/链接分享进工作站 → /#/share 落地成 MD 文档
          share_target: {
            action: './#/share',
            method: 'GET',
            enctype: 'application/x-www-form-urlencoded',
            params: {
              title: 'title',
              text: 'text',
              url: 'url',
            },
          },
        },
        workbox: {
          navigateFallback: 'index.html',
          // 核心 PWA Shell 仅预缓存主应用及轻量路由 chunk + woff2 字体；
          // 移除 KaTeX 冗余 .ttf、pdfjs cmap/标准字体、qpdf.wasm 与 Mermaid/Worker 重分包，避免首屏后台预下载十几 MB
          globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}'],
          globIgnores: [
            '**/*.onnx',
            '**/ort*.wasm',
            '**/ort.bundle.min-*.js',
            '**/onnx.worker-*.js',
            '**/mediapipe/**',
            '**/pdfjs/**',
            '**/qpdf*',
            '**/downsamplePdf-*.js',
            '**/mathnotes.worker-*.js',
            '**/plot.worker-*.js',
            '**/compute-*.js',
            '**/mermaid*',
            '**/*Diagram-*.js',
            '**/cynefin*',
            '**/cytoscape*',
            '**/cose-bilkent*',
            '**/dagre*',
            '**/swimlanes*',
            '**/chunk-*.js',
            '**/assets/tools/**',
          ],
          runtimeCaching: [
            {
              urlPattern: /(\/mediapipe\/.+|\/assets\/(?:ort-wasm[^/]*\.wasm|ort\.bundle\.min-[^/]*\.js|onnx\.worker-[^/]*\.js))$/,
              handler: 'CacheFirst',
              options: { cacheName: 'ort-runtime', expiration: { maxEntries: 32 } },
            },
            {
              urlPattern: /\/assets\/(?:mathnotes|plot)\.worker-[^/]*\.js$/,
              handler: 'CacheFirst',
              options: { cacheName: 'mathnotes-runtime', expiration: { maxEntries: 4 } },
            },
            {
              urlPattern: /\/(?:pdfjs\/.+|assets\/(?:qpdf(?:\.worker-[^/]+\.js|-[^/]+\.wasm)|(?:downsamplePdf-|mermaid|cynefin|cytoscape|cose-bilkent|dagre|swimlanes|chunk-)[^/]*\.js|.*Diagram-[^/]*\.js))$/,
              handler: 'CacheFirst',
              options: { cacheName: 'heavy-assets-runtime', expiration: { maxEntries: 120 } },
            },
            {
              urlPattern: /\/assets\/tools\/[^/]+\.js$/,
              handler: 'CacheFirst',
              options: { cacheName: 'tools-runtime', expiration: { maxEntries: 40 } },
            },
          ],
        },
        devOptions: { enabled: false },
      }),
    ],
    server: {
      ...(lan ? { host: true } : {}),
      watch: {
        ignored: ['**/src-tauri/**', '**/android/**'],
      },
    },
    preview: lan ? { host: true } : { host: true },
  }
})
