import { Extension } from '@tiptap/core'
import MarkdownIt from 'markdown-it'
import markdownItCjkFriendly from 'markdown-it-cjk-friendly'

let prototypePatched = false

/**
 * 统一修补共享的 markdown-it StateInline.prototype.scanDelims：
 * - 同时覆盖 tiptap-markdown 的解析器（MarkdownParser）与序列化边界修整器（util/markdown.js 的 trimInline），
 *   避免 `**采样（sampling）**决定` 在富文本保存时被 trimEnd 错位成 `**采样（sampling**）决定`。
 */
export function ensureMarkdownItCjkFriendly(): void {
  if (prototypePatched) return
  prototypePatched = true
  const probe = new MarkdownIt()
  const BaseState = probe.inline.State
  markdownItCjkFriendly(probe)
  const CjkState = probe.inline.State
  if (CjkState !== BaseState && typeof CjkState.prototype?.scanDelims === 'function') {
    BaseState.prototype.scanDelims = CjkState.prototype.scanDelims
  }
}

/**
 * TipTap / tiptap-markdown 的 CJK 强调扩展：
 * 让 `**采样（sampling）**决定`、`中文**“引号”**说明` 等贴邻中英文标点的粗体/斜体/删除线
 * 在富文本编辑模式正常解析并无损写回磁盘。
 */
export const CjkEmphasisExtension = Extension.create({
  name: 'cjkEmphasis',
  onCreate() {
    ensureMarkdownItCjkFriendly()
  },
  addStorage() {
    return {
      markdown: {
        parse: {
          setup() {
            ensureMarkdownItCjkFriendly()
          },
        },
      },
    }
  },
})
