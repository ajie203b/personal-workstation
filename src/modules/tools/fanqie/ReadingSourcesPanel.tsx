import { ExternalLink } from 'lucide-react'
import { openExternal } from '@/lib/links'
import { cachedReadingRuleCount, READING_SOURCE_PACKS } from '@/lib/readingSources'

export function ReadingSourcesPanel() {
  return (
    <section className="card flex flex-col gap-3 p-4" aria-labelledby="reading-sources-heading">
      <h2 id="reading-sources-heading" className="text-sm font-semibold">书源</h2>
      <p className="text-xs leading-relaxed text-on-surface-2">可在应用内阅读番茄、纵横和 17K 的公开章节。微信读书、掌阅的结果可前往原站阅读。搜索也会查询下列书源包中的可用站点。</p>
      <ul className="grid gap-x-5 divide-y divide-outline sm:grid-cols-2 sm:divide-y-0">
        {READING_SOURCE_PACKS.filter(pack => pack.kind === '小说').map(pack => {
          const count = cachedReadingRuleCount(pack)
          return (
            <li key={pack.id} className="flex items-center gap-1 py-1 text-[12.5px] text-on-surface-2">
              <span>{pack.title}</span>
              {count !== undefined && <span>· {count === 0 ? '无兼容规则' : count + ' 条兼容规则'}</span>}
              <a href={pack.url} target="_blank" rel="noreferrer" aria-label={`打开原始地址：${pack.title}`}
                onClick={event => { event.preventDefault(); openExternal(pack.url) }}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded hover:text-primary">
                <ExternalLink size={15} aria-hidden />
              </a>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
