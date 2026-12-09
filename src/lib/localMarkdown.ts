import { invoke } from '@tauri-apps/api/core'

export type LocalEntryKind = 'directory' | 'document' | 'image' | 'other'

export interface LocalEntry {
  name: string
  path: string
  directory: boolean
  kind?: LocalEntryKind
  ext?: string
  size?: number
  modifiedMs?: number
  previewable?: boolean
  executable?: boolean
}

export interface LocalSearchEntry extends LocalEntry {
  relativePath: string
}

export interface LocalFolder {
  directory: string
  parent: string | null
  entries: LocalEntry[]
  canLink?: boolean
  linked?: boolean
  linkedRoot?: string | null
}

export interface LocalDocument {
  path: string
  markdown: string
  version: string
  base64?: string
  binary?: boolean
  encoding?: string
  mime?: string
  bytes?: Uint8Array
}

export interface LocalLinkResolution {
  status: 'allowed' | 'needs_grant'
  entry: LocalEntry
  linkedRoot?: string | null
  commonAncestor?: string | null
  canGrantAncestor: boolean
}

const EXTRA_TEXT_EXTS = new Set([
  'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'log',
  'tex', 'bib', 'py', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs',
  'rs', 'c', 'h', 'cpp', 'hpp', 'cc', 'java', 'go', 'css', 'scss',
  'sql', 'sh', 'm', 'r', 'vue', 'svelte',
])

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg'])

export type LocalFileKind = 'md' | 'text' | 'html' | 'pdf' | 'docx' | 'pptx' | 'epub' | 'image'

export function localFileKind(path: string): LocalFileKind | undefined {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase()
  if (!ext) return undefined
  switch (ext) {
    case 'md': case 'markdown': return 'md'
    case 'txt': case 'csv': case 'tsv': case 'json': return 'text'
    case 'html': case 'htm': return 'html'
    case 'pdf': return 'pdf'
    case 'docx': return 'docx'
    case 'pptx': return 'pptx'
    case 'epub': return 'epub'
    default:
      if (IMAGE_EXTS.has(ext)) return 'image'
      if (EXTRA_TEXT_EXTS.has(ext)) return 'text'
      return undefined
  }
}

export function isLocalPreviewable(entry: Pick<LocalEntry, 'path' | 'directory' | 'previewable'>): boolean {
  if (entry.directory) return false
  if (typeof entry.previewable === 'boolean') return entry.previewable
  return localFileKind(entry.path) !== undefined
}

export const naturalCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

export function sortLocalEntries<T extends Pick<LocalEntry, 'name' | 'directory' | 'modifiedMs' | 'ext'>>(
  entries: readonly T[],
  mode: 'name' | 'modified' | 'type' = 'name',
): T[] {
  return [...entries].sort((a, b) => {
    if (a.directory !== b.directory) return a.directory ? -1 : 1
    if (mode === 'modified') {
      const diff = (b.modifiedMs ?? 0) - (a.modifiedMs ?? 0)
      if (diff !== 0) return diff
    } else if (mode === 'type') {
      const extDiff = naturalCollator.compare(a.ext ?? '', b.ext ?? '')
      if (extDiff !== 0) return extDiff
    }
    return naturalCollator.compare(a.name, b.name)
  })
}

export function displayPath(path: string): string {
  if (path.startsWith('\\\\?\\UNC\\')) return '\\\\' + path.slice(8)
  if (path.startsWith('\\\\?\\')) return path.slice(4)
  return path
}

export function normalizePathForCompare(path: string): string {
  const cleaned = displayPath(path).replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-z]:/i.test(cleaned) ? cleaned.toLowerCase() : cleaned
}

export function isPathInside(path: string, root: string): boolean {
  const p = normalizePathForCompare(path)
  const r = normalizePathForCompare(root)
  return p === r || p.startsWith(r + '/')
}

export function relativePathFrom(root: string, target: string): string {
  const r = displayPath(root).replace(/\\/g, '/').replace(/\/+$/, '')
  const t = displayPath(target).replace(/\\/g, '/').replace(/\/+$/, '')
  if (!isPathInside(t, r)) return ''
  return t.slice(r.length).replace(/^\/+/, '')
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export const localMarkdown = {
  pick: (folder: boolean) => invoke<string | null>('local_markdown_pick', { folder }),
  list: (directory: string, showHidden?: boolean) =>
    invoke<LocalFolder>('local_markdown_list', showHidden === undefined ? { directory } : { directory, showHidden }),
  navigate: (directory: string, target: string, showHidden?: boolean) =>
    invoke<LocalFolder>('local_markdown_navigate', showHidden === undefined ? { directory, target } : { directory, target, showHidden }),
  linkedFolders: () => invoke<string[]>('local_markdown_linked_folders'),
  isLinked: (path: string) => invoke<boolean>('local_markdown_is_linked', { path }),
  setLinked: (directory: string, linked: boolean) => invoke<void>('local_markdown_set_linked', { directory, linked }),
  openLinked: (directory: string, subdir?: string, showHidden?: boolean) =>
    invoke<LocalFolder>('local_markdown_open_linked', {
      directory,
      ...(subdir ? { subdir } : {}),
      ...(showHidden !== undefined ? { showHidden } : {}),
    }),
  search: (directory: string, query: string, showHidden?: boolean) =>
    invoke<LocalSearchEntry[]>('local_markdown_search', {
      directory,
      query,
      ...(showHidden !== undefined ? { showHidden } : {}),
    }),
  resolveLink: (baseFile: string, target: string) =>
    invoke<LocalLinkResolution>('local_markdown_resolve_link', { baseFile, target }),
  grantLink: (baseFile: string, target: string, grantScope: 'ancestor' | 'target_dir', persistLink = false) =>
    invoke<string>('local_markdown_grant_link', { baseFile, target, grantScope, persistLink }),
  read: (path: string, knownVersion?: string) => invoke<LocalDocument | null>('local_markdown_read', { path, knownVersion }),
  readBinary: async (path: string) => new Uint8Array(await invoke<ArrayBuffer>('local_markdown_read_binary', { path })),
  write: (path: string, markdown: string, expectedVersion?: string) => invoke<LocalDocument>('local_markdown_write', { path, markdown, expectedVersion }),
  image: (path: string) => invoke<string>('local_markdown_image', { path }),
  openWith: (path: string) => invoke<void>('local_document_open_with', { path }),
  openDefault: (path: string) => invoke<'opened' | 'revealed'>('local_markdown_open_default', { path }),
  reveal: (path: string, openFolder = false) => invoke<void>('local_markdown_reveal', { path, openFolder }),
  focusMain: (route?: string) => invoke<void>('local_markdown_focus_main', { route }),
}

export function fileName(path: string): string { return displayPath(path).replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? path }
export function parentPath(path: string): string { return path.replace(/[^\\/]+$/, '') }

/** Decode relative URLs and resolve Windows verbatim paths; Rust still validates canonical scope. */
export function localLink(baseFile: string, href: string): { path: string; hash: string } | null {
  if (!href || href.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(href) || /^[\\/]/.test(href)) return null
  const hashIdx = href.indexOf('#')
  const file = hashIdx === -1 ? href : href.slice(0, hashIdx)
  const hash = hashIdx === -1 ? '' : href.slice(hashIdx + 1)
  try {
    const path = decodeURIComponent(file.split('?')[0])
    if (!path || path.includes('\0')) return null
    let resolved = parentPath(baseFile) + path
    // canonicalize on Windows returns a verbatim path: Win32 will not resolve
    // forward slashes or dot segments after \\?\, so resolve them before IO.
    if (baseFile.startsWith('\\\\?\\')) {
      const parts = resolved.slice(4).replace(/\//g, '\\').split('\\')
      const rootSize = parts[0] === 'UNC' ? 3 : 1
      const clean = parts.slice(0, rootSize)
      for (const part of parts.slice(rootSize)) {
        if (!part || part === '.') continue
        if (part === '..') { if (clean.length > rootSize) clean.pop() }
        else clean.push(part)
      }
      resolved = '\\\\?\\' + clean.join('\\')
    }
    return { path: resolved, hash: decodeURIComponent(hash) }
  } catch { return null }
}

/** Parse explicit user-clicked file:/// URIs; never used for automatic image loading, and always validated by Rust scope. */
export function parseLocalFileUri(href: string): { path: string; hash: string } | null {
  if (!/^file:\/\//i.test(href)) return null
  const hashIdx = href.indexOf('#')
  const raw = hashIdx === -1 ? href : href.slice(0, hashIdx)
  const hash = hashIdx === -1 ? '' : href.slice(hashIdx + 1)
  try {
    const stripped = raw.replace(/^file:\/\//i, '').split('?')[0]
    const decoded = decodeURIComponent(stripped)
    if (!decoded || decoded.includes('\0')) return null
    // Windows: file:///D:/foo/bar -> D:\foo\bar
    const winMatch = /^\/([a-zA-Z]:[\\/].*)$/.exec(decoded)
    const path = winMatch ? winMatch[1].replace(/\//g, '\\') : decoded
    return { path, hash: decodeURIComponent(hash) }
  } catch { return null }
}
