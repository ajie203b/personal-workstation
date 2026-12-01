import { ExternalLink } from 'lucide-react'
import { openExternal } from '@/lib/links'
import { READING_SOURCE_PACKS } from '@/lib/readingSources'

export function ReadingSourcesPanel() {
  return (
    <section className="card flex flex-col gap-3 p-4" aria-labelledby="reading-sources-heading">
      <h2 id="reading-sources-heading" className="text-sm font-semibold">书源</h2>
      <p className="text-xs leading-relaxed text-on-surface-2">搜索时会自动查询内置书源、公开书单和以下书源包中可用的小说站点。</p>
      <ul className="grid gap-x-5 divide-y divide-outline sm:grid-cols-2 sm:divide-y-0">
        {READING_SOURCE_PACKS.filter(pack => pack.kind === '小说').map(pack => (
          <li key={pack.id} className="flex items-center gap-1 py-1 text-[12.5px] text-on-surface-2">
            <span>{pack.title}</span>
            <a href={pack.url} target="_blank" rel="noreferrer" aria-label={`打开原始地址：${pack.title}`}
              onClick={event => { event.preventDefault(); openExternal(pack.url) }}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded hover:text-primary">
              <ExternalLink size={15} aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}
