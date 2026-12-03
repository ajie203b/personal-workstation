import type { RefObject, ReactNode } from 'react'
import type { Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import {
  Bold, CheckSquare, Code, Code2, Focus, Highlighter, ImagePlus,
  Italic, List, ListOrdered, ListPlus, ListTree, MoreHorizontal, Quote,
  Redo2, Save, Search, Sigma, Strikethrough, Table2, Undo2,
} from 'lucide-react'
import { addTask } from '@/db/tasks'
import { cn } from '@/lib/cn'
import { Button } from '@/shared/ui/Button'
import { SelectMenu } from '@/shared/ui/SelectMenu'
import { Dialog } from '@/shared/ui/Sheet'
import { HL_COLORS, type HlColor } from '../mdHighlight'

const TOOLBAR_BTN = 'grid place-items-center shrink-0 w-11 h-11 md:w-7 md:h-7 rounded-sm md:rounded-xs text-on-surface-2 hover:bg-surface-3 transition-colors cursor-pointer'
const TOOLBAR_ON = 'bg-primary-soft text-primary'
const HL_LABEL: Record<HlColor, string> = { yellow: '黄色', green: '绿色', blue: '蓝色', red: '红色' }

export interface MdEditorMarksState {
  heading: string
  bold: boolean
  italic: boolean
  strike: boolean
  highlight: boolean
  bulletList: boolean
  orderedList: boolean
  taskList: boolean
  blockquote: boolean
  codeBlock: boolean
  inTable: boolean
}

function ToolBtn({ label, active, onClick, className, children }: {
  label: string
  active?: boolean
  onClick: () => void
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      data-tip={label}
      className={cn(TOOLBAR_BTN, 'tip', active && TOOLBAR_ON, className)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

export function MdEditorToolbar({
  editor,
  marks,
  sourceMode,
  moreTools,
  onToggleMoreTools,
  saveFailed,
  onSave,
  findOpen,
  onOpenFind,
  outlineOpen,
  onToggleOutline,
  focusMode,
  onToggleFocus,
  typewriterMode,
  onToggleTypewriter,
  onToggleSourceMode,
  editorWidthPct,
  onChangeWidthPct,
  imageInputRef,
  onInsertImages,
}: {
  editor: Editor
  marks: MdEditorMarksState | null
  sourceMode: boolean
  moreTools: boolean
  onToggleMoreTools: () => void
  saveFailed: boolean
  onSave: () => void
  findOpen: boolean
  onOpenFind: () => void
  outlineOpen: boolean
  onToggleOutline: () => void
  focusMode: boolean
  onToggleFocus: () => void
  typewriterMode: boolean
  onToggleTypewriter: () => void
  onToggleSourceMode: () => void
  editorWidthPct: number
  onChangeWidthPct: (pct: number) => void
  imageInputRef: RefObject<HTMLInputElement>
  onInsertImages: (files: File[]) => void
}) {
  return (
    <div className="max-md:order-last shrink-0 flex flex-col bg-surface border-outline/60 max-md:border-t md:border-b" role="toolbar" aria-label="文档编辑工具">
      <div className={cn('flex flex-wrap items-center gap-0.5 px-3 py-1 md:px-4 lg:justify-center md:w-full', !moreTools && 'max-md:flex-nowrap max-md:overflow-x-auto')}>
        {!sourceMode && (
          <>
            <div role="group" aria-label="撤销与重做" className="flex items-center gap-0.5 shrink-0">
              <ToolBtn label="撤销" onClick={() => editor.chain().focus().undo().run()}><Undo2 size={16} /></ToolBtn>
              <ToolBtn label="重做" className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().redo().run()}><Redo2 size={16} /></ToolBtn>
            </div>
            <div role="group" aria-label="段落与文字格式" className="flex flex-wrap items-center gap-0.5 md:border-l md:border-outline/60 md:pl-1">
              <SelectMenu
                ariaLabel="段落格式"
                title="段落格式"
                value={marks?.heading ?? 'paragraph'}
                options={[{ value: 'paragraph', label: '正文' }, ...[1, 2, 3, 4, 5, 6].map((level) => ({ value: String(level), label: `${level} 级标题` }))]}
                triggerClassName="h-11 md:h-7 shrink-0 border-transparent bg-transparent px-2 md:px-1.5 md:text-xs md:rounded-xs"
                onChange={(value) => {
                  const chain = editor.chain().focus()
                  if (value === 'paragraph') chain.setParagraph().run()
                  else chain.setHeading({ level: Number(value) as 1 | 2 | 3 | 4 | 5 | 6 }).run()
                }}
              />
              <ToolBtn label="加粗" active={marks?.bold} onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={16} /></ToolBtn>
              <ToolBtn label="斜体" active={marks?.italic} className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={16} /></ToolBtn>
              <ToolBtn label="删除线" active={marks?.strike} className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().toggleStrike().run()}><Strikethrough size={16} /></ToolBtn>
              <ToolBtn label="高亮（黄色）" active={marks?.highlight} className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().toggleMark('hl', { color: 'yellow' }).run()}><Highlighter size={16} /></ToolBtn>
            </div>
            <div role="group" aria-label="列表与段落块" className="flex items-center gap-0.5 md:border-l md:border-outline/60 md:pl-1">
              <ToolBtn label="无序列表" active={marks?.bulletList} onClick={() => editor.chain().focus().toggleBulletList().run()}><List size={16} /></ToolBtn>
              <ToolBtn label="有序列表" active={marks?.orderedList} className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered size={16} /></ToolBtn>
              <ToolBtn label="待办清单" active={marks?.taskList} onClick={() => editor.chain().focus().toggleTaskList().run()}><CheckSquare size={16} /></ToolBtn>
              <ToolBtn label="引用" active={marks?.blockquote} className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote size={16} /></ToolBtn>
              <ToolBtn label="代码块" active={marks?.codeBlock} className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().toggleCodeBlock().run()}><Code size={16} /></ToolBtn>
            </div>
            <div role="group" aria-label="插入内容" className={cn('items-center gap-0.5 md:border-l md:border-outline/60 md:pl-1', moreTools ? 'flex' : 'hidden md:flex')}>
              <ToolBtn label="插入表格 (3×3)" active={marks?.inTable} className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().insertGfmTable({ rows: 3, cols: 3 }).run()}><Table2 size={16} /></ToolBtn>
              <ToolBtn label="行内公式 ($...$)" className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().insertInlineMath('').run()}><span className="text-xs font-mono font-semibold">$</span></ToolBtn>
              <ToolBtn label="公式块 ($$...$$)" className={cn(!moreTools && 'max-md:hidden')} onClick={() => editor.chain().focus().insertMathBlock('').run()}><Sigma size={16} /></ToolBtn>
              <ToolBtn label="插入图片（也可直接粘贴或拖入）" className={cn(!moreTools && 'max-md:hidden')} onClick={() => imageInputRef.current?.click()}><ImagePlus size={16} /></ToolBtn>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) onInsertImages(Array.from(e.target.files))
                  e.target.value = ''
                }}
              />
            </div>
          </>
        )}
        {!sourceMode && (
          <button
            type="button"
            aria-label="更多编辑工具"
            aria-expanded={moreTools}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleMoreTools}
            className={cn(TOOLBAR_BTN, 'md:hidden', moreTools && TOOLBAR_ON)}
          >
            <MoreHorizontal size={20} />
          </button>
        )}
        <div role="group" aria-label="编辑器视图" className={cn('items-center gap-0.5 shrink-0 md:border-l md:border-outline/60 md:pl-1', (moreTools || sourceMode) ? 'flex' : 'hidden md:flex')}>
          {saveFailed && <ToolBtn label="重试保存" onClick={onSave}><Save size={16} /></ToolBtn>}
          <ToolBtn label="查找与替换 (Ctrl+F / Ctrl+H)" active={findOpen} onClick={onOpenFind}><Search size={16} /></ToolBtn>
          <ToolBtn label={outlineOpen ? '收起实时大纲' : '展开实时大纲'} active={outlineOpen} onClick={onToggleOutline}><ListTree size={16} /></ToolBtn>
          {!sourceMode && (
            <>
              <ToolBtn label={focusMode ? '关闭专注模式' : '专注模式（突出当前段）'} active={focusMode} onClick={onToggleFocus}><Focus size={16} /></ToolBtn>
              <button
                type="button"
                aria-label={typewriterMode ? '关闭打字机居中' : '打字机模式（光标行居中）'}
                title="打字机模式（光标保持在屏幕中部）"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onToggleTypewriter}
                className={cn(
                  'h-11 md:h-7 px-2 md:px-1.5 rounded-sm md:rounded-xs text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                  typewriterMode ? 'bg-primary-soft text-primary' : 'text-on-surface-2 hover:bg-surface-3 hover:text-on-surface',
                )}
              >
                打字机
              </button>
            </>
          )}
          <ToolBtn label="切换源码模式" active={sourceMode} onClick={onToggleSourceMode}><Code2 size={16} /></ToolBtn>
          <div className="hidden md:block">
            <SelectMenu
              ariaLabel="编辑区宽度"
              title="编辑区版心宽度"
              value={editorWidthPct <= 68 ? '62' : editorWidthPct <= 86 ? '80' : editorWidthPct < 98 ? '92' : '100'}
              options={[
                { value: '62', label: '窄栏 62%' },
                { value: '80', label: '标准 80%' },
                { value: '92', label: '宽敞 92%' },
                { value: '100', label: '铺满 100%' },
              ]}
              triggerClassName="h-7 shrink-0 border-transparent bg-transparent px-1.5 text-xs rounded-xs"
              onChange={(v) => onChangeWidthPct(Number(v))}
            />
          </div>
        </div>
      </div>

      {!sourceMode && marks?.inTable && (
        <div
          role="group"
          aria-label="表格操作"
          className="flex items-center gap-1 px-3 py-1 border-t border-outline/40 bg-surface-2/50 text-xs overflow-x-auto md:w-full md:justify-center"
          onMouseDown={(e) => { if ((e.target as HTMLElement).closest('button')) e.preventDefault() }}
        >
          {([
            ['退出表格', 'exitGfmTable'],
            ['上方插行', 'addTableRowBefore'], ['下方插行', 'addTableRowAfter'], ['删除行', 'deleteTableRow'],
            ['左侧插列', 'addTableColumnBefore'], ['右侧插列', 'addTableColumnAfter'], ['删除列', 'deleteTableColumn'],
            ['删除表格', 'deleteGfmTable'],
          ] as const).map(([label, command]) => (
            <button
              key={command}
              type="button"
              onClick={() => editor.chain().focus()[command]().run()}
              className={cn(
                'h-11 min-w-11 md:h-7 md:min-w-0 shrink-0 whitespace-nowrap px-2 rounded-lg cursor-pointer hover:bg-surface-3',
                command === 'deleteGfmTable' && 'text-danger hover:bg-danger/10',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function MdEditorBubbleMenu({ editor, title, toast }: {
  editor: Editor
  title: string
  toast: (msg: string) => void
}) {
  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: 'top', offset: 8 }}
      shouldShow={({ state }) => {
        const { from, to } = state.selection
        return from !== to && state.doc.textBetween(from, to, '\n').trim().length > 0
      }}
    >
      <div className="pop flex items-center gap-1 p-1.5" style={{ animation: 'scale-in var(--dur-1) var(--ease-emph)' }}>
        {HL_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`高亮：${HL_LABEL[c]}`}
            title={`高亮：${HL_LABEL[c]}`}
            data-tip={`${HL_LABEL[c]}高亮`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleMark('hl', { color: c }).run()}
            className={`tip w-7 h-7 rounded-full hl-${c} border border-outline/60 hover:scale-110 transition-transform cursor-pointer`}
          />
        ))}
        <span className="w-px h-5 bg-outline mx-1" />
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const { from, to } = editor.state.selection
            const text = editor.state.doc.textBetween(from, to, '\n').trim()
            if (!text) return
            const taskTitle = text.split('\n')[0].slice(0, 60)
            void addTask({
              title: taskTitle,
              tier: 'anytime',
              tags: ['文档'],
              notes: `来自文档《${title.trim() || '无标题文档'}》：\n${text}`,
            }).then(() => toast('已转为任务'))
          }}
          className="inline-flex items-center gap-1.5 h-7 px-2 rounded-lg text-xs text-primary hover:bg-primary-soft cursor-pointer"
        >
          <ListPlus size={16} /> 转任务
        </button>
      </div>
    </BubbleMenu>
  )
}

export function MdLeaveConfirmDialog({ open, saving, onClose, onDiscard, onSaveAndLeave }: {
  open: boolean
  saving: boolean
  onClose: () => void
  onDiscard: () => void
  onSaveAndLeave: () => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose() }}
      title="有未保存的修改"
      description="离开当前文档前，是否先保存你的更改？"
    >
      <div className="flex flex-wrap justify-end gap-2 mt-4">
        <Button variant="outline" size="sm" onClick={onClose}>继续编辑</Button>
        <Button variant="destructive" size="sm" onClick={onDiscard}>放弃修改</Button>
        <Button variant="primary" size="sm" disabled={saving} onClick={onSaveAndLeave}>
          {saving ? '保存中…' : '保存并离开'}
        </Button>
      </div>
    </Dialog>
  )
}
