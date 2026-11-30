import { localFileKind } from '@/lib/localMarkdown'
import { FileTypeIcon } from '@/shared/FileTypeIcon'

export function LocalFileIcon({ path }: { path: string }) {
  const kind = localFileKind(path)
  return <FileTypeIcon kind={kind && kind !== 'text' ? kind : 'txt'} size={16} className="shrink-0" />
}
