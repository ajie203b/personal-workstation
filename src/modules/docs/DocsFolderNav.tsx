import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Folder as FolderIcon, FolderPlus, HardDrive, Layers, Plus, Star, Trash2, type LucideIcon } from 'lucide-react'
import type { Folder } from '@/db/db'
import { cn } from '@/lib/cn'
import { fileName } from '@/lib/localMarkdown'
import { DropdownMenu, DropdownMenuTrigger, MenuContent, MenuItem } from '@/shared/ui/Menu'
import { TRASH_FOLDER, useDocDropTarget } from './DocDrag'
import {
  ALL_DOCS_VIEW,
  STARRED_VIEW,
  buildFolderTree,
  collectSubtreeIds,
  type FolderTreeNode,
} from './libraryModel'

interface LinkedFolderNavigation {
  paths: string[]
  active: string | null
  onPick: (path: string) => void
  onAdd?: () => void
}

export function FolderChip({
  active,
  onClick,
  children,
  dropId,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
  dropId?: string
}) {
  const { setNodeRef, isOver } = useDocDropTarget(dropId ?? '__noop__')
  return (
    <button
      ref={dropId ? setNodeRef : undefined}
      data-doc-drop={dropId}
      aria-pressed={active}
      type="button"
      onClick={onClick}
      className={cn(
        dropId && isOver && 'ring-2 ring-primary bg-primary-soft',
        'shrink-0 inline-flex items-center gap-1.5 h-[34px] px-3 rounded-full border text-xs transition-[background-color,border-color,color,box-shadow] cursor-pointer',
        active
          ? 'bg-primary-soft border-primary/40 text-primary font-semibold shadow-sm'
          : 'bg-surface/85 border-outline text-on-surface-2 hover:text-on-surface hover:bg-surface',
      )}
    >
      {children}
    </button>
  )
}

function subtreeCount(folderId: string, folders: readonly Folder[], counts: Record<string, number>): number {
  let sum = 0
  for (const id of collectSubtreeIds(folderId, folders)) sum += counts[id] ?? 0
  return sum
}

/** 手机 / 平板：顶部横向视图 + 文件夹标签栏 */
export function FolderStripMobile({
  folders,
  counts,
  allCount,
  starredCount,
  activeFolder,
  linked,
  onPick,
}: {
  folders: Folder[]
  counts: Record<string, number>
  allCount: number
  starredCount: number
  activeFolder: string | null
  linked?: LinkedFolderNavigation
  onPick: (id: string | null) => void
}) {
  const cur = activeFolder ?? ALL_DOCS_VIEW
  const stripRef = useRef<HTMLDivElement>(null)
  const activeIndex = folders.findIndex((folder) => folder.id === activeFolder)
  useLayoutEffect(() => {
    const strip = stripRef.current
    const chip = strip?.querySelector('[aria-pressed="true"], [aria-current="page"]')
    if (!strip || !chip || !strip.clientWidth) return
    const bounds = strip.getBoundingClientRect()
    const selected = chip.getBoundingClientRect()
    if (selected.right > bounds.right) strip.scrollLeft += selected.right - bounds.right + 4
    else if (selected.left < bounds.left) strip.scrollLeft += selected.left - bounds.left - 4
  }, [cur, activeIndex, linked?.active])
  const countLabel = (count: number) => count > 0 && <span className="tabular-nums text-on-surface-2">{count}</span>
  return (
    <div ref={stripRef} className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1" aria-label="文档分类">
      <FolderChip active={cur === ALL_DOCS_VIEW && !linked?.active} onClick={() => onPick(null)}>
        全部 {countLabel(allCount)}
      </FolderChip>
      <FolderChip active={cur === STARRED_VIEW} onClick={() => onPick(STARRED_VIEW)}>
        星标 {countLabel(starredCount)}
      </FolderChip>
      {linked && (linked.paths.length > 0 || linked.active || linked.onAdd) && <DropdownMenu>
        <DropdownMenuTrigger type="button" aria-current={linked.active ? 'page' : undefined} className="inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-outline bg-surface/85 px-3 text-xs text-on-surface-2 aria-[current=page]:border-primary/40 aria-[current=page]:bg-primary-soft aria-[current=page]:text-primary">
          <HardDrive size={16} /><span className="max-w-[min(12rem,50vw)] truncate">{linked.active ? fileName(linked.active) : '本地文件夹'}</span><ChevronDown size={12} />
        </DropdownMenuTrigger>
        <MenuContent className="max-w-[85vw]">
          {linked.paths.map(path => <MenuItem key={path} active={linked.active === path} onSelect={() => linked.onPick(path)}><FolderIcon size={16} className="shrink-0" /><span className="truncate" title={path}>{fileName(path)}</span></MenuItem>)}
          {linked.onAdd && <MenuItem onSelect={linked.onAdd}><Plus size={16} className="shrink-0" />关联本地文件夹</MenuItem>}
        </MenuContent>
      </DropdownMenu>}
      {folders.map((f) => (
        <FolderChip key={f.id} dropId={f.id} active={activeFolder === f.id} onClick={() => onPick(f.id)}>
          <span title={f.name} className="max-w-[min(12rem,50vw)] truncate">{f.name}</span> {countLabel(subtreeCount(f.id, folders, counts))}
        </FolderChip>
      ))}
    </div>
  )
}

/** 桌面侧边聚合视图 + 多级文件夹树 */
export function FolderTree({
  folders,
  counts,
  allCount,
  starredCount,
  trashCount,
  active,
  linked,
  onPick,
  onCreate,
  onDelete,
}: {
  folders: Folder[]
  counts: Record<string, number>
  allCount: number
  starredCount: number
  trashCount: number
  active: string | null
  linked?: LinkedFolderNavigation
  onPick: (id: string | null) => void
  onCreate: (parentId?: string) => void
  onDelete: () => void
}) {
  const cur = active ?? ALL_DOCS_VIEW
  const tree = buildFolderTree(folders)
  const isUserFolder = folders.some((f) => f.id === active)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <aside aria-label="文档库分类" className="card sticky top-3 hidden w-48 shrink-0 flex-col gap-0.5 p-2 lg:flex">
      <TreeItem active={cur === ALL_DOCS_VIEW && !linked?.active} onClick={() => onPick(null)} icon={Layers} label="全部文档" count={allCount} />
      <TreeItem depth={1} active={cur === STARRED_VIEW} onClick={() => onPick(STARRED_VIEW)} icon={Star} label="星标收藏" count={starredCount} />

      {linked && (linked.paths.length > 0 || linked.active || linked.onAdd) && <LocalFolderBranch {...linked} />}
      {tree.map((node) => (
        <FolderBranch
          key={node.folder.id}
          node={node}
          folders={folders}
          counts={counts}
          active={active}
          collapsed={collapsed}
          onToggleCollapse={toggleCollapse}
          onPick={onPick}
          onCreateChild={(pid) => onCreate(pid)}
        />
      ))}

      {isUserFolder && (
        <button
          type="button"
          onClick={onDelete}
          className="flex items-center gap-2 h-8.5 px-2.5 rounded-sm text-xs text-on-surface-2 hover:bg-danger/10 hover:text-danger transition-colors cursor-pointer"
        >
          <Trash2 size={16} /> 删除当前文件夹
        </button>
      )}
      <div className="mt-1 flex flex-col gap-0.5 border-t border-outline/80 pt-1">
        <TreeItem active={false} onClick={() => onCreate()} icon={FolderPlus} label="新建文件夹" />
        <TreeItem dropId={TRASH_FOLDER} active={active === TRASH_FOLDER} onClick={() => onPick(TRASH_FOLDER)} icon={Trash2} label="回收站" count={trashCount} />
      </div>
    </aside>
  )
}

function LocalFolderBranch({ paths, active, onPick, onAdd }: LinkedFolderNavigation) {
  const [expanded, setExpanded] = useState(Boolean(active) || paths.length > 0)
  useEffect(() => { if (active) setExpanded(true) }, [active])
  return <div>
    <div className="group flex h-8 w-full items-center gap-1 rounded-lg pl-5 pr-1 text-caption text-on-surface-2 hover:bg-surface-3 hover:text-on-surface">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)} className="flex flex-1 min-w-0 items-center gap-2 text-left h-full cursor-pointer">
        <HardDrive size={16} className="shrink-0" /><span className="flex-1 truncate">本地文件夹</span>
        {paths.length > 0 && (expanded ? <ChevronDown size={13} /> : <ChevronRight size={16} />)}
      </button>
      {onAdd && (
        <button
          type="button"
          title="关联本地文件夹"
          aria-label="关联本地文件夹"
          onClick={onAdd}
          className="grid size-6 shrink-0 place-items-center rounded text-on-surface-2 hover:bg-surface-2 hover:text-primary cursor-pointer"
        >
          <Plus size={14} />
        </button>
      )}
    </div>
    {expanded && paths.map(path => <TreeItem key={path} depth={2} active={active === path} onClick={() => onPick(path)} icon={FolderIcon} label={fileName(path)} title={path} />)}
  </div>
}

function FolderBranch({
  node,
  folders,
  counts,
  active,
  collapsed,
  onToggleCollapse,
  onPick,
  onCreateChild,
}: {
  node: FolderTreeNode
  folders: readonly Folder[]
  counts: Record<string, number>
  active: string | null
  collapsed: Set<string>
  onToggleCollapse: (id: string) => void
  onPick: (id: string | null) => void
  onCreateChild: (parentId: string) => void
}) {
  const { folder, children, depth } = node
  const hasChildren = children.length > 0
  const isClosed = collapsed.has(folder.id)
  const count = subtreeCount(folder.id, folders, counts)
  return (
    <>
      <TreeItem
        dropId={folder.id}
        active={active === folder.id}
        onClick={() => onPick(folder.id)}
        icon={FolderIcon}
        label={folder.name}
        count={count}
        depth={depth + 1}
        hasChildren={hasChildren}
        expanded={!isClosed}
        onToggleExpand={hasChildren ? () => onToggleCollapse(folder.id) : undefined}
        onCreateChild={() => onCreateChild(folder.id)}
      />
      {!isClosed && children.map((child) => (
        <FolderBranch
          key={child.folder.id}
          node={child}
          folders={folders}
          counts={counts}
          active={active}
          collapsed={collapsed}
          onToggleCollapse={onToggleCollapse}
          onPick={onPick}
          onCreateChild={onCreateChild}
        />
      ))}
    </>
  )
}

function TreeItem({
  active,
  onClick,
  icon: Icon,
  label,
  title = label,
  count = 0,
  dropId,
  depth = 0,
  hasChildren,
  expanded,
  onToggleExpand,
  onCreateChild,
}: {
  active: boolean
  onClick: () => void
  icon: LucideIcon
  label: string
  title?: string
  count?: number
  dropId?: string
  depth?: number
  hasChildren?: boolean
  expanded?: boolean
  onToggleExpand?: () => void
  onCreateChild?: () => void
}) {
  const { setNodeRef, isOver } = useDocDropTarget(dropId ?? '__noop__')
  const trash = dropId === TRASH_FOLDER
  return (
    <div
      ref={dropId ? setNodeRef : undefined}
      data-doc-drop={dropId}
      style={depth > 0 ? { paddingLeft: `${8 + Math.min(depth, 4) * 12}px` } : undefined}
      className={cn(
        'group flex items-center gap-1 h-8 px-2 rounded-sm text-caption transition-colors',
        active ? 'bg-primary-soft text-primary font-medium' : 'text-on-surface-2 hover:bg-surface-3 hover:text-on-surface',
        trash && (active ? 'bg-danger/10 text-danger' : 'hover:bg-danger/10 hover:text-danger'),
        dropId && isOver && (trash ? 'ring-2 ring-danger/60 bg-danger/10' : 'ring-2 ring-primary bg-primary-soft'),
      )}
    >
      {hasChildren && onToggleExpand ? (
        <button
          type="button"
          aria-label={expanded ? '折叠子文件夹' : '展开子文件夹'}
          aria-expanded={expanded}
          onClick={(e) => { e.stopPropagation(); onToggleExpand() }}
          className="grid place-items-center w-4 h-4 rounded hover:bg-surface-2 shrink-0 cursor-pointer"
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={16} />}
        </button>
      ) : null}
      <button type="button" aria-current={active ? 'page' : undefined} onClick={onClick} className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer h-full">
        <Icon size={14} className="shrink-0" />
        <span title={title} className="truncate flex-1">{label}</span>
        {count > 0 && <span className="text-xs tabular-nums text-on-surface-2">{count}</span>}
      </button>
      {onCreateChild && (
        <button
          type="button"
          title="新建子文件夹"
          aria-label={`在「${label}」下新建子文件夹`}
          onClick={(e) => { e.stopPropagation(); onCreateChild() }}
          className="grid place-items-center w-5 h-5 rounded opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-surface-2 text-on-surface-2 hover:text-on-surface transition-opacity cursor-pointer"
        >
          <Plus size={16} />
        </button>
      )}
    </div>
  )
}
