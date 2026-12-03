import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

const ARBITRARY_DESIGN_TOKEN_RE = /\b(?:text|rounded(?:-[trblse]{1,2})?)-\[\d+(?:\.\d+)?px\]/

/** 设计系统门禁：禁止新增任意 px 字号或圆角，强制走 tokens.css 规定的 6 档字阶与 4 档圆角 */
const designSystemPlugin = {
  rules: {
    'no-arbitrary-px': {
      meta: {
        type: 'problem',
        docs: { description: 'Disallow arbitrary pixel font-size or border-radius classes' },
        schema: [],
      },
      create(context) {
        const check = (node, value) => {
          if (typeof value !== 'string') return
          const match = ARBITRARY_DESIGN_TOKEN_RE.exec(value)
          if (match) {
            context.report({
              node,
              message: `禁止使用任意像素样式「${match[0]}」，请改用设计系统令牌（字号 6 档 text-xs/text-caption/text-sm/text-base/text-lg/text-2xl；圆角 4 档 rounded-xs/sm/md/lg）。`,
            })
          }
        }
        return {
          Literal(node) {
            if (typeof node.value === 'string') check(node, node.value)
          },
          TemplateElement(node) {
            check(node, node.value?.raw)
          },
        }
      },
    },
  },
}

export default tseslint.config(
  { ignores: ['dist', 'android', 'src-tauri', 'src/lib/__legacy__', 'extensions', 'node_modules', 'coverage'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.worker,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'design-system': designSystemPlugin,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'preserve-caught-error': 'off',
      'no-control-regex': 'off',
      'no-useless-assignment': 'warn',
    },
  },
  {
    files: ['src/**/*.tsx'],
    ignores: ['src/**/*.test.tsx'],
    rules: {
      'design-system/no-arbitrary-px': 'error',
    },
  },
)
