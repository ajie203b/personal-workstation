import verifiedSources from './readingPacks/verified.json'
import { parseReadingPack, type ReadingSource } from './readingSources'

/** 只收录真实通过“搜索→目录→正文”检测的规则；运行后仍会按最新网络结果重新评分。 */
export const CURATED_READING_SOURCES: ReadingSource[] = parseReadingPack(verifiedSources).sources
  .map(source => ({ ...source, curated: true, enabled: true }))
