import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url))
const PRIVATE_TOOLS_ENTRY = path.join(ROOT_DIR, 'extensions/private-tools/src/index.ts')
const PRIVATE_TOOLS_ENABLED = process.env.KAIROS_PUBLIC_ONLY !== '1' && fs.existsSync(PRIVATE_TOOLS_ENTRY)

// 单测只覆盖纯逻辑（日期 / 自然语言解析 / 重复任务推算），不加载 vite.config.ts 里的
// React、PWA、static-copy 插件——它们对 node 环境没有意义，还会拖慢启动。
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@private': fileURLToPath(new URL('./extensions/private-tools/src', import.meta.url)),
      '@private-tools': PRIVATE_TOOLS_ENABLED
        ? PRIVATE_TOOLS_ENTRY
        : fileURLToPath(new URL('./src/extensions/emptyPrivateTools.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
    include: [
      'src/**/*.test.{ts,tsx}',
      ...(PRIVATE_TOOLS_ENABLED ? ['extensions/private-tools/src/**/*.test.{ts,tsx}'] : []),
    ],
  },
})
