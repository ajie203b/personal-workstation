import { CheckSquare, FolderInput, Highlighter, LayoutGrid, Quote, Table2, Tag, Trash2 } from 'lucide-react'
import type { Annotation, Doc, DocKind, DocReadStatus, Folder } from '@/db/db'
import { DOC_KIND_LABEL } from '@/db/db'
import { cn } from '@/lib/cn'
import { annotationAnchor } from '@/lib/docLocator'
import { docPath } from '@/shared/DeepLink'
import { Button } from '@/shared/ui/Button'
import { SelectMenu } from '@/shared/ui/SelectMenu'
import { Dialog } from '@/shared/ui/Sheet'
import type { DocSortKey } from './libraryModel'

export function DocsFilterControls({
  compact,
  desktop,
  kindFilter,
  onKindChange,
  statusFilter,
  onStatusChange,
  tagFilter,
  onTagChange,
  allTags,
  sortBy,
  onSortChange,
  hasOptions,
  hasFilters,
  onReset,
  visibleCount,
  selectMode,
  onToggleSelectMode,
  viewMode,
  onSwitchViewMode,
}: {
  compact: boolean
  desktop: boolean
  kindFilter: DocKind | 'all'
  onKindChange: (v: DocKind | 'all') => void
  statusFilter: DocReadStatus | 'all'
  onStatusChange: (v: DocReadStatus | 'all') => void
  tagFilter: string
  onTagChange: (v: string) => void
  allTags: string[]
  sortBy: DocSortKey
  onSortChange: (v: DocSortKey) => void
  hasOptions: boolean
  hasFilters: boolean
  onReset: (clearKeyword: boolean) => void
  visibleCount: number
  selectMode: boolean
  onToggleSelectMode: () => void
  viewMode: 'grid' | 'table'
  onSwitchViewMode: (m: 'grid' | 'table') => void
}) {
  const filterGroups = [
    {
      label: '格式',
      value: kindFilter,
      change: (value: string) => onKindChange(value as DocKind | 'all'),
      options: [
        { value: 'all', label: '全部格式' },
        ...Object.entries(DOC_KIND_LABEL).map(([value, label]) => ({ value, label })),
      ],
    },
    {
      label: '阅读状态',
      value: statusFilter,
      change: (value: string) => onStatusChange(value as DocReadStatus | 'all'),
      options: [
        { value: 'all', label: '全部状态' },
        { value: 'unread', label: '未读' },
        { value: 'reading', label: '在读' },
        { value: 'done', label: '已读' },
      ],
    },
    ...(allTags.length ? [{
      label: '标签',
      value: tagFilter,
      change: onTagChange,
      options: [{ value: '', label: '全部标签' }, ...allTags.map((value) => ({ value, label: `#${value}` }))],
    }] : []),
    {
      label: '排序',
      value: sortBy,
      change: (value: string) => onSortChange(value as DocSortKey),
      options: [
        { value: 'recent', label: '最近打开' },
        { value: 'added', label: '添加时间' },
        { value: 'title', label: '标题 A-Z' },
        { value: 'progress', label: '阅读进度' },
        { value: 'annotations', label: '批注最多' },
      ],
    },
  ]

  return (
    <div className={compact ? 'grid gap-4' : 'flex flex-wrap items-center gap-2'}>
      {filterGroups.map(({ label, value, change, options }) => compact ? (
        <fieldset key={label} className="min-w-0">
          <legend className="mb-2 text-caption font-medium text-on-surface-2">{label}</legend>
          <div className="flex flex-wrap gap-2">
            {options.map((option) => (
              <label key={option.value} className="min-w-0 max-w-full cursor-pointer">
                <input
                  type="radio"
                  className="peer sr-only"
                  name={`doc-filter-${label}`}
                  value={option.value}
                  checked={value === option.value}
                  onChange={() => change(option.value)}
                />
                <span className="flex items-center min-h-11 min-w-11 px-3 rounded-full bg-surface-2 text-on-surface-2 text-caption break-all peer-checked:bg-primary-soft peer-checked:text-primary peer-checked:font-semibold peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                  {option.label}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <SelectMenu key={label} ariaLabel={label} title={label} value={value} onChange={change} options={options} />
      ))}
      {(hasOptions || (!compact && hasFilters)) && (
        <button
          type="button"
          onClick={() => onReset(!compact)}
          className="h-11 md:h-9 justify-self-start px-3 rounded-lg text-caption text-primary hover:bg-primary-soft cursor-pointer"
        >
          重置筛选
        </button>
      )}
      <div className={compact ? 'hidden' : 'ml-auto flex items-center gap-2'}>
        {!compact && visibleCount > 0 && (
          <button
            type="button"
            onClick={onToggleSelectMode}
            className={cn(
              'h-9 px-2.5 rounded-sm border text-caption font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors',
              selectMode
                ? 'border-primary/50 bg-primary-soft text-primary'
                : 'border-outline bg-surface-2 text-on-surface-2 hover:text-on-surface',
            )}
          >
            <CheckSquare size={16} />
            {selectMode ? '退出批量' : '批量管理'}
          </button>
        )}
        {!compact && desktop && (
          <div className="inline-flex rounded-sm border border-outline bg-surface-2 p-0.5" role="group" aria-label="视图切换">
            <button
              type="button"
              aria-label="卡片视图"
              title="卡片视图"
              onClick={() => onSwitchViewMode('grid')}
              className={`grid place-items-center w-7 h-7 rounded-xs cursor-pointer ${viewMode === 'grid' ? 'bg-primary-soft text-primary' : 'text-on-surface-2 hover:text-on-surface'}`}
            >
              <LayoutGrid size={16} />
            </button>
            <button
              type="button"
              aria-label="文献表格视图"
              title="文献表格视图"
              onClick={() => onSwitchViewMode('table')}
              className={`grid place-items-center w-7 h-7 rounded-xs cursor-pointer ${viewMode === 'table' ? 'bg-primary-soft text-primary' : 'text-on-surface-2 hover:text-on-surface'}`}
            >
              <Table2 size={16} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function DocsBatchBar({
  selectedCount,
  visibleCount,
  allSelected,
  onToggleSelectAll,
  onOpenMove,
  onOpenTag,
  onCopyCitation,
  onTrash,
  onExit,
}: {
  selectedCount: number
  visibleCount: number
  allSelected: boolean
  onToggleSelectAll: () => void
  onOpenMove: () => void
  onOpenTag: () => void
  onCopyCitation: (style: 'gbt7714' | 'bibtex') => void
  onTrash: () => void
  onExit: () => void
}) {
  return (
    <div className="card px-3.5 py-2.5 flex flex-wrap items-center gap-2 border-primary/35 bg-primary-soft/20">
      <span className="text-caption font-medium tabular-nums">
        已选 {selectedCount} / {visibleCount} 篇
      </span>
      <button
        type="button"
        onClick={onToggleSelectAll}
        className="h-7 px-2 rounded-lg text-xs text-primary hover:bg-primary-soft cursor-pointer"
      >
        {allSelected ? '取消全选' : '全选当前'}
      </button>
      <div className="flex flex-wrap items-center gap-1.5 ml-auto">
        <Button size="sm" variant="outline" disabled={!selectedCount} onClick={onOpenMove}>
          <FolderInput size={16} /> 移动
        </Button>
        <Button size="sm" variant="outline" disabled={!selectedCount} onClick={onOpenTag}>
          <Tag size={16} /> 加标签
        </Button>
        <Button size="sm" variant="outline" disabled={!selectedCount} onClick={() => onCopyCitation('gbt7714')}>
          <Quote size={16} /> 复制国标引文
        </Button>
        <Button size="sm" variant="outline" disabled={!selectedCount} onClick={() => onCopyCitation('bibtex')}>
          BibTeX
        </Button>
        <Button size="sm" variant="destructive" disabled={!selectedCount} onClick={onTrash}>
          <Trash2 size={16} /> 回收站
        </Button>
        <Button size="sm" variant="ghost" onClick={onExit}>完成</Button>
      </div>
    </div>
  )
}

export function DocsAnnotationHits({ hits, onNavigate }: {
  hits: { doc: Doc; ann: Annotation }[]
  onNavigate: (path: string) => void
}) {
  return (
    <div className="card p-3.5 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-on-surface">
          <Highlighter size={16} className="text-primary" /> 命中的批注与评论（{hits.length}）
        </span>
        <span className="text-xs text-on-surface-2">点击直达原文高亮处</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {hits.slice(0, 6).map(({ doc, ann }) => (
          <button
            key={ann.id}
            type="button"
            onClick={() => onNavigate(docPath({ docId: doc.id, anchor: annotationAnchor(doc, ann) }, ann.id))}
            className="text-left rounded-sm border border-outline/80 bg-surface-2/80 hover:border-primary/45 px-3 py-2 transition-colors cursor-pointer"
          >
            <p className="text-xs font-medium text-primary truncate">{doc.title}</p>
            <p className="text-caption text-on-surface line-clamp-2 mt-0.5 leading-snug">{ann.text}</p>
            {ann.comment && (
              <p className="text-xs text-on-surface-2 line-clamp-1 mt-0.5">评论：{ann.comment}</p>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}

export function DocsBatchDialogs({
  selectedCount,
  folders,
  batchMoveOpen,
  onBatchMoveOpenChange,
  onRunBatchMove,
  batchTagOpen,
  onBatchTagOpenChange,
  batchTagInput,
  onBatchTagInputChange,
  onRunBatchAddTag,
}: {
  selectedCount: number
  folders: Folder[]
  batchMoveOpen: boolean
  onBatchMoveOpenChange: (open: boolean) => void
  onRunBatchMove: (folderId: string | undefined, label: string) => void
  batchTagOpen: boolean
  onBatchTagOpenChange: (open: boolean) => void
  batchTagInput: string
  onBatchTagInputChange: (v: string) => void
  onRunBatchAddTag: () => void
}) {
  return (
    <>
      <Dialog open={batchMoveOpen} onOpenChange={onBatchMoveOpenChange} title={`移动 ${selectedCount} 篇文档到文件夹`}>
        <div className="flex flex-col gap-1.5 max-h-[50dvh] overflow-y-auto">
          <button
            type="button"
            onClick={() => onRunBatchMove(undefined, '未分类')}
            className="text-left px-3 py-2.5 rounded-sm bg-surface-2 hover:bg-surface-3 text-caption cursor-pointer"
          >
            未分类
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => onRunBatchMove(f.id, f.name)}
              className="text-left px-3 py-2.5 rounded-sm bg-surface-2 hover:bg-surface-3 text-caption cursor-pointer"
            >
              {f.name}
            </button>
          ))}
        </div>
      </Dialog>

      <Dialog open={batchTagOpen} onOpenChange={onBatchTagOpenChange} title={`为 ${selectedCount} 篇文档添加标签`}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onRunBatchAddTag()
          }}
          className="flex flex-col gap-3"
        >
          <input
            value={batchTagInput}
            onChange={(e) => onBatchTagInputChange(e.target.value)}
            placeholder="输入标签名（多个可用空格或逗号分隔）"
            className="w-full h-10 px-3 rounded-sm bg-surface-2 border border-outline text-caption outline-none focus:border-primary/60"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onBatchTagOpenChange(false)}>取消</Button>
            <Button type="submit" variant="primary" disabled={!batchTagInput.trim()}>添加标签</Button>
          </div>
        </form>
      </Dialog>
    </>
  )
}
