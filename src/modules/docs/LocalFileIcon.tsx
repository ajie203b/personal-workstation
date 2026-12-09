import { File, FileArchive, FileCode2, FileImage, FileSpreadsheet, FileVideo, Music, Terminal } from 'lucide-react'
import { localFileKind } from '@/lib/localMarkdown'
import { FileTypeIcon } from '@/shared/FileTypeIcon'

const CODE_EXTS = new Set(['py', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'rs', 'c', 'h', 'cpp', 'hpp', 'cc', 'java', 'go', 'css', 'scss', 'sql', 'sh', 'm', 'r', 'vue', 'svelte', 'tex', 'bib', 'yaml', 'yml', 'toml', 'xml', 'json'])
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'])
const SHEET_EXTS = new Set(['xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv'])
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'])

export function LocalFileIcon({ path, executable }: { path: string; executable?: boolean }) {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase() ?? ''
  const kind = localFileKind(path)
  if (kind === 'image') return <FileImage size={16} className="shrink-0 text-primary" aria-hidden />
  if (kind === 'md' || kind === 'pdf' || kind === 'docx' || kind === 'pptx' || kind === 'epub' || kind === 'html') {
    return <FileTypeIcon kind={kind} size={16} className="shrink-0" />
  }
  if (ext === 'txt' || ext === 'log') return <FileTypeIcon kind="txt" size={16} className="shrink-0" />
  if (SHEET_EXTS.has(ext)) return <FileSpreadsheet size={16} className="shrink-0 text-ok" aria-hidden />
  if (CODE_EXTS.has(ext)) return <FileCode2 size={16} className="shrink-0 text-on-surface-2" aria-hidden />
  if (ARCHIVE_EXTS.has(ext)) return <FileArchive size={16} className="shrink-0 text-on-surface-2" aria-hidden />
  if (VIDEO_EXTS.has(ext)) return <FileVideo size={16} className="shrink-0 text-on-surface-2" aria-hidden />
  if (AUDIO_EXTS.has(ext)) return <Music size={16} className="shrink-0 text-on-surface-2" aria-hidden />
  if (executable) return <Terminal size={16} className="shrink-0 text-on-surface-2" aria-hidden />
  return <File size={16} className="shrink-0 text-on-surface-2" aria-hidden />
}
