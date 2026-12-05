import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url))
const PRIVATE_TOOLS_ENTRY = path.join(ROOT_DIR, 'extensions/private-tools/src/index.ts')
const PRIVATE_TOOLS_ENABLED = process.env.KAIROS_PUBLIC_ONLY !== '1' && fs.existsSync(PRIVATE_TOOLS_ENTRY)
const PRIVATE_ARCHIVE_ICON = path.join(ROOT_DIR, 'extensions/private-tools/public/brands/annas-archive.png')

export default defineConfig(() => {
  const pkg = require('./package.json')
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
    ],
    server: {
      watch: {
        ignored: ['**/src-tauri/**', '**/android/**'],
      },
    },
    preview: { host: true },
  }
})
