import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DndContext, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, FileText, GripVertical, X } from 'lucide-react'
import { PDFDocument } from 'pdf-lib'
import { Button } from '@/shared/ui/Button'
import { formatBytes } from '@/lib/format'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/cn'
import { SORT_TRANSITION } from '@/lib/sortMotion'
import { uid } from '@/lib/id'
import { usePdfHandoff } from './handoff'
import { mergePdfs } from './pdfOps'
import { openPdfDocument, renderPageThumb } from './pdfRender'
import { yieldToUi, type ToolOutput } from './output'
import { FIELD_INPUT, Field, FilePicker, OutputBar, Panel, fileBytes, pdfBlob } from './parts'
import { takeToolFiles } from '../toolFileDrop'

interface Item {
  id: string
  name: string
  size: number
  bytes?: Uint8Array
  pages?: number
  thumb?: string
  thumbFailed?: boolean
  error?: string
}

/** 合并：多 PDF 拖拽或按钮排序 → 按顺序拼成一份 */
export function MergePanel() {
  const [items, setItems] = useState<Item[]>([])
  const [name, setName] = useState('合并')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // 桌面按下拖 6px 起拖、手机长按 200ms 起拖、键盘空格+方向键可排序
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const addFiles = useCallback((files: File[]) => {
    const added = files.map((file) => ({ id: uid(), name: file.name, size: file.size }))
    setItems((list) => [...list, ...added])
    const update = (id: string, patch: Partial<Item>) => {
      if (mounted.current) setItems(list => list.map(it => it.id === id ? { ...it, ...patch } : it))
    }
    files.forEach((file, index) => {
      const { id } = added[index]
      void fileBytes(file).then(
        async (bytes) => {
          if (!mounted.current) return
          try {
            const doc = await PDFDocument.load(bytes)
            update(id, { bytes, pages: doc.getPageCount() })
            // 后台异步生成首页缩略图，不阻塞合并操作
            void (async () => {
              let pdf: Awaited<ReturnType<typeof openPdfDocument>> | null = null
              try {
                pdf = await openPdfDocument(bytes)
                if (!mounted.current) return
                const page = await pdf.getPage(1)
                const thumb = await renderPageThumb(page, 0.25)
                if (mounted.current) update(id, { thumb })
              } catch {
                if (mounted.current) update(id, { thumbFailed: true })
              } finally {
                if (pdf) void pdf.destroy()
              }
            })()
          } catch {
            update(id, { error: '无法打开这个 PDF。请确认文件完整且已解密，再重新添加。' })
          }
        },
        () => update(id, { error: '无法读取文件。请将文件保存到本机后重新添加。' }),
      )
    })
  }, [])

  usePdfHandoff('merge', (incoming) => addFiles([incoming]))
  useEffect(() => {
    const files = takeToolFiles('pdf')
    if (files.length) addFiles(files)
  }, [addFiles])

  const moveItem = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return
    haptic('light')
    setItems((list) => arrayMove(list, from, to))
  }

  const onDragEnd = (e: DragEndEvent) => {
    const overId = e.over?.id
    if (!overId) return
    const from = items.findIndex((i) => i.id === e.active.id)
    const to = items.findIndex((i) => i.id === overId)
    if (from < 0 || to < 0 || from === to) return
    haptic('light')
    setItems((list) => arrayMove(list, from, to))
  }

  const make = async (): Promise<ToolOutput> => {
    if (items.length < 2) throw new Error('至少选两个 PDF 才能合并')
    async function* readSources() {
      for (const { bytes } of items) {
        if (!bytes) throw new Error('请等待文件读取完成，或移除无法读取的文件。')
        await yieldToUi()
        yield bytes
      }
    }
    const bytes = await mergePdfs(readSources())
    return { blob: pdfBlob(bytes), filename: `${name.trim() || '合并'}.pdf`, isPdf: true }
  }

  const totalPages = items.reduce((sum, it) => sum + (it.pages ?? 0), 0)
  const allCounted = items.every((it) => typeof it.pages === 'number')
  const hasError = items.some(item => item.error)
  const totalBytes = items.reduce((sum, it) => sum + it.size, 0)
  const resultKey = JSON.stringify([items.map(item => item.id), name.trim() || '合并'])

  return (
    <Panel title="合并 PDF" desc="多个 PDF 按列表顺序拼成一份，支持拖动手柄、键盘或上下按钮调序。">
      <FilePicker
        accept="application/pdf,.pdf"
        multiple
        label="添加 PDF"
        hint="可一次选多个或拖拽到此处"
        onPick={addFiles}
      />

      {items.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-2 text-xs text-on-surface-2 px-1">
            <span>共 {items.length} 份文件 · {hasError ? '有文件无法读取' : allCounted ? `合计 ${totalPages} 页` : '正在读取 PDF…'}</span>
            <span className="tabular-nums">{formatBytes(totalBytes)}</span>
          </div>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
              <ul className="flex flex-col gap-2">
                {items.map((it, index) => (
                  <MergeRow
                    key={it.id}
                    item={it}
                    index={index}
                    total={items.length}
                    onMoveUp={() => moveItem(index, index - 1)}
                    onMoveDown={() => moveItem(index, index + 1)}
                    onRemove={() => setItems((list) => list.filter((i) => i.id !== it.id))}
                  />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
        </>
      )}

      {items.length < 2 && <p className="text-sm text-on-surface-2">至少添加两份 PDF 才能合并。</p>}
      {items.length >= 2 && (
        <Field label="文件名">
          <input aria-label="文件名" value={name} onChange={(e) => setName(e.target.value)} placeholder="合并" className={FIELD_INPUT} />
        </Field>
      )}
      <div hidden={items.length < 2}>
        <OutputBar make={make} action="合并" downloadLabel="合并并保存" disabled={items.length < 2 || !allCounted} resultKey={resultKey} />
      </div>
    </Panel>
  )
}

function MergeRow({
  item,
  index,
  total,
  onMoveUp,
  onMoveDown,
  onRemove,
}: {
  item: Item
  index: number
  total: number
  onMoveUp: () => void
  onMoveDown: () => void
  onRemove: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, transition: SORT_TRANSITION })
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        'flex items-center gap-1.5 sm:gap-2 rounded-md border border-outline bg-surface-2 px-2 py-2',
        isDragging && 'opacity-70 shadow-md bg-surface z-10',
      )}
    >
      <button
        type="button"
        aria-label={`拖动排序 ${item.name}`}
        className="grid place-items-center w-8 h-8 rounded-sm text-on-surface-2 cursor-grab active:cursor-grabbing touch-none shrink-0"
        {...attributes}
        {...listeners}
      >
        <GripVertical size={16} />
      </button>
      <span className="relative grid place-items-center w-9 h-11 rounded-xs border border-outline bg-surface overflow-hidden shrink-0">
        {item.thumb ? (
          <img
            src={item.thumb}
            alt=""
            className="enter w-full h-full object-cover object-top bg-white pointer-events-none select-none"
            draggable={false}
          />
        ) : item.error || item.thumbFailed ? (
          <FileText size={16} className="text-primary" aria-hidden />
        ) : (
          <span className="skeleton absolute inset-0" aria-hidden />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-caption leading-5 truncate">{item.name}</p>
        <p className="text-xs text-on-surface-2 tabular-nums">
          第 {index + 1} 个{typeof item.pages === 'number' ? ` · ${item.pages} 页` : ''} · {formatBytes(item.size)}
        </p>
        {item.error && <p role="status" className="text-xs text-danger">{item.error}</p>}
      </div>
      <div className="flex items-center gap-0.5 shrink-0">
        <Button variant="ghost" size="icon" className="w-8 h-8" disabled={index === 0} onClick={onMoveUp} aria-label="上移">
          <ArrowUp size={16} />
        </Button>
        <Button variant="ghost" size="icon" className="w-8 h-8" disabled={index === total - 1} onClick={onMoveDown} aria-label="下移">
          <ArrowDown size={16} />
        </Button>
        <Button variant="ghost" size="icon" className="w-8 h-8" onClick={onRemove} aria-label="移除">
          <X size={16} />
        </Button>
      </div>
    </li>
  )
}
