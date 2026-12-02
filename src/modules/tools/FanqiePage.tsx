import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  List,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react'
import { IconToolNovel } from '@/shared/icons'
import { ToolIconTile } from '@/shared/ui/ToolIconTile'
import { Button } from '@/shared/ui/Button'
import { BackButton } from '@/shared/ui/BackButton'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Dialog } from '@/shared/ui/Sheet'
import { Segmented } from '@/shared/ui/Segmented'
import { useUi } from '@/stores/ui'
import { useFanqie } from '@/stores/fanqie'
import { deleteFanqieBook, getDownloadedItemIds, getFanqieBook, getFanqieChapterRows, listFanqieBooks, saveFanqieBook } from '@/db/fanqie'
import type { FanqieBook } from '@/db/db'
import { isNative } from '@/lib/native'
import { formatWordCount, parseFanqieRef, type FanqieBookInfo, type FanqieChapterMeta } from '@/lib/fanqie'
import {
  fanqieWebSearchUrl,
  fetchFanqieBookById,
  fetchFanqieBookByRef,
} from '@/lib/fanqieFqweb'
import { compactNovelSearchText, declaredNovelAliases, normalizeNovelSearchQuery, novelPlatformSearchLinks, rankNovelSearchItems } from '@/lib/novelSearch'
import { fetchNovelSearchResult, searchNovelSources, type NovelSearchResult, type NovelSearchSnapshot } from '@/lib/novelSearchService'
import { fetchReadingBook, parse17kBookLink } from '@/lib/readingRules'
import { readingSourceFailureLabel, type ReadingSourceFailureKind } from '@/lib/readingSourceQuality'
import { importFanqieToDocs, saveFanqieBookFile, type FanqieFileFormat } from '@/lib/fanqieExport'
import { isSaveCancelled, openSavedAction } from '@/lib/saveFile'
import { openExternal } from '@/lib/links'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { cn } from '@/lib/cn'
import { BookCard, LibraryRow, ProgressCard, SearchResultCard } from './fanqie/FanqieCards'
import { bookErrorMessage, clamp, libraryToInfo, searchErrorMessage } from './fanqie/fanqieHelpers'
import { ReadingSourcesPanel } from './fanqie/ReadingSourcesPanel'

const INITIAL_PREVIEW_LIMIT = 120
const SEARCH_RESULTS_PAGE_SIZE = 48
const SEARCH_RESULT_TTL_MS = 90_000
const SEARCH_RESULT_CACHE_LIMIT = 24
const NO_DOWNLOADED_IDS = new Set<string>()

const ChapterDirectorySection = memo(function ChapterDirectorySection({
  chapters,
  downloadedIds,
}: {
  chapters: FanqieChapterMeta[]
  downloadedIds: Set<string>
}) {
  const [open, setOpen] = useState(false)
  const [filterText, setFilterText] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'missing' | 'cached'>('all')
  const [limit, setLimit] = useState(INITIAL_PREVIEW_LIMIT)

  const filtered = useMemo(() => {
    const kw = filterText.trim().toLowerCase()
    return chapters.filter((ch) => {
      const cached = downloadedIds.has(ch.itemId)
      if (statusFilter === 'missing' && cached) return false
      if (statusFilter === 'cached' && !cached) return false
      if (!kw) return true
      return (
        ch.title.toLowerCase().includes(kw) ||
        (ch.volume ?? '').toLowerCase().includes(kw) ||
        String(ch.index).includes(kw)
      )
    })
  }, [chapters, downloadedIds, filterText, statusFilter])

  const visible = useMemo(() => filtered.slice(0, limit), [filtered, limit])

  const grouped = useMemo(() => {
    const groups: { volume: string; items: FanqieChapterMeta[] }[] = []
    for (const ch of visible) {
      const vol = ch.volume?.trim() || '正文'
      const last = groups[groups.length - 1]
      if (!last || last.volume !== vol) groups.push({ volume: vol, items: [ch] })
      else last.items.push(ch)
    }
    return groups
  }, [visible])

  return (
    <section className="card p-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
      >
        <span className="inline-flex items-center gap-2 text-[13.5px] font-semibold">
          <List size={15} className="text-primary shrink-0" />
          章节目录预览
        </span>
        <span className="inline-flex items-center gap-2 text-[11.5px] text-on-surface-2 tabular-nums">
          <span>
            共 {chapters.length} 章 · 已缓存 {downloadedIds.size} 章
          </span>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </span>
      </button>

      {open && (
        <div className="mt-3 pt-3 border-t border-outline flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[160px]">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-2 pointer-events-none" />
              <input
                value={filterText}
                onChange={(e) => {
                  setFilterText(e.target.value)
                  setLimit(INITIAL_PREVIEW_LIMIT)
                }}
                placeholder="筛选章节名、卷名或序号…"
                aria-label="筛选章节目录"
                className="w-full h-8 pl-8 pr-3 rounded-[9px] bg-surface-2 border border-outline text-[12.5px] outline-none focus:border-primary/60"
              />
            </div>
            <Segmented
              size="sm"
              ariaLabel="目录状态筛选"
              value={statusFilter}
              onChange={(v) => {
                setStatusFilter(v)
                setLimit(INITIAL_PREVIEW_LIMIT)
              }}
              options={[
                { value: 'all', label: '全部' },
                { value: 'missing', label: '未下载' },
                { value: 'cached', label: '已缓存' },
              ]}
            />
          </div>

          {filtered.length === 0 ? (
            <p className="py-4 text-center text-[12px] text-on-surface-2">没有符合条件的章节</p>
          ) : (
            <div className="max-h-[340px] overflow-y-auto overscroll-contain rounded-[10px] border border-outline bg-surface-2/40 divide-y divide-outline">
              {grouped.map((g, gi) => (
                <div key={`${g.volume}-${gi}`}>
                  <div className="sticky top-0 z-10 bg-surface-2 px-3 py-1.5 text-[11.5px] font-semibold text-on-surface-2 border-b border-outline/60">
                    {g.volume}
                  </div>
                  <ul className="divide-y divide-outline/60">
                    {g.items.map((ch) => {
                      const cached = downloadedIds.has(ch.itemId)
                      return (
                        <li key={ch.itemId} className="flex items-center gap-2 px-3 py-2 text-[12.5px]">
                          <span className="text-[11px] text-on-surface-2 tabular-nums w-10 shrink-0">#{ch.index}</span>
                          <span className="min-w-0 flex-1 truncate">{ch.title}</span>
                          {ch.locked && (
                            <span title="书源标记为锁定" className="text-on-surface-2 shrink-0">
                              <Lock size={12} />
                            </span>
                          )}
                          {ch.wordCount ? (
                            <span className="hidden sm:inline text-[11px] text-on-surface-2 tabular-nums shrink-0">
                              {formatWordCount(ch.wordCount)}
                            </span>
                          ) : null}
                          <span
                            className={cn(
                              'px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium shrink-0',
                              cached ? 'bg-ok/10 text-ok' : 'bg-surface-3 text-on-surface-2',
                            )}
                          >
                            {cached ? '已缓存' : '未下载'}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}

          {filtered.length > visible.length && (
            <div className="flex items-center justify-between text-[11.5px] text-on-surface-2">
              <span>当前显示前 {visible.length} / {filtered.length} 章</span>
              <Button size="sm" variant="outline" onClick={() => setLimit((n) => n + 200)}>
                再展开 200 章
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
})

export function FanqiePage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const toast = useUi((s) => s.toast)
  const job = useFanqie((s) => s.job)
  const start = useFanqie((s) => s.start)
  const pause = useFanqie((s) => s.pause)
  const resume = useFanqie((s) => s.resume)
  const clearJob = useFanqie((s) => s.clear)

  const [query, setQuery] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [searchedKeyword, setSearchedKeyword] = useState('')
  const [searching, setSearching] = useState(false)
  const [onlineSearch, setOnlineSearch] = useState<NovelSearchSnapshot | null>(null)
  const [resultLimit, setResultLimit] = useState(SEARCH_RESULTS_PAGE_SIZE)
  const results = onlineSearch?.items ?? null
  const [book, setBook] = useState<FanqieBookInfo | null>(null)
  const [activeResult, setActiveResult] = useState<NovelSearchResult | null>(null)
  const [loadingBook, setLoadingBook] = useState(false)
  const [error, setError] = useState('')
  const [rangeMode, setRangeMode] = useState<'auto' | 'first' | 'custom'>('auto')
  const [from, setFrom] = useState('1')
  const [to, setTo] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<FanqieBook | null>(null)

  const [showSources, setShowSources] = useState(false)
  const sourceRequest = useRef<AbortController | null>(null)
  const searchController = useRef<AbortController | null>(null)
  const recentSearches = useRef(new Map<string, { at: number; snapshot: NovelSearchSnapshot }>())
  const lastAutoQueryRef = useRef('')
  const searchRequest = useRef(0)
  const bookRequest = useRef(0)

  useEffect(() => () => {
    searchRequest.current++
    bookRequest.current++
    lastAutoQueryRef.current = ''
    sourceRequest.current?.abort()
    searchController.current?.abort()
  }, [])

  const saveLocationText = isNative() ? '「下载/个人工作站」' : '所选保存位置或下载目录'

  const libraryRows = useLiveQuery(() => listFanqieBooks(), [])
  const library = useMemo(() => libraryRows ?? [], [libraryRows])

  const shelfMatches = useMemo(() => {
    const keyword = query.trim()
    if (!keyword) return []
    const ref = parseFanqieRef(keyword)
    const onlineIds = new Set(results?.flatMap(item => [item.bookId, ...(item.otherSources ?? []).map(source => source.bookId)]))
    if (ref && (ref.kind === 'book' || ref.kind === 'auto')) {
      return library
        .filter(({ id }) => id === ref.id && !onlineIds.has(id))
        .map(({ id, title, author, cover, status, chapterCount }) => ({
          bookId: id, title, author, cover, status, chapterCount,
        }))
    }
    if (ref) return []
    const items = library
      .filter(({ id }) => !onlineIds.has(id))
      .map(({ id, title, author, cover, status, chapterCount, abstract }) => ({
        bookId: id, title, author, cover, status, chapterCount,
        aliases: declaredNovelAliases(title, abstract),
      }))
    return rankNovelSearchItems(keyword, items)
  }, [library, query, results])

  const downloadedIds = useLiveQuery(
    () => (book ? getDownloadedItemIds(book.bookId) : Promise.resolve(NO_DOWNLOADED_IDS)),
    [book?.bookId],
  ) ?? NO_DOWNLOADED_IDS
  const localBook = book ? library.find(row => row.id === book.bookId) : undefined

  const rangeCalc = useMemo(() => {
    if (!book || !book.chapters.length) {
      return { selected: [] as FanqieChapterMeta[], swapped: false, outOfBounds: false, startIdx: 1, endIdx: 0 }
    }
    const max = book.chapters.length
    if (rangeMode === 'first') {
      return { selected: book.chapters.slice(0, 20), swapped: false, outOfBounds: false, startIdx: 1, endIdx: Math.min(20, max) }
    }
    if (rangeMode === 'custom') {
      const fromNum = Number(from)
      const toNum = Number(to)
      const hasFrom = from.trim() !== '' && Number.isFinite(fromNum)
      const hasTo = to.trim() !== '' && Number.isFinite(toNum)
      const rawA = clamp(hasFrom ? Math.floor(fromNum) : 1, 1, max)
      const rawB = clamp(hasTo ? Math.floor(toNum) : max, 1, max)
      const swapped = hasFrom && hasTo && rawA > rawB
      const outOfBounds = (hasFrom && (fromNum < 1 || fromNum > max)) || (hasTo && (toNum < 1 || toNum > max))
      const startIdx = Math.min(rawA, rawB)
      const endIdx = Math.max(rawA, rawB)
      return { selected: book.chapters.slice(startIdx - 1, endIdx), swapped, outOfBounds, startIdx, endIdx }
    }
    return { selected: book.chapters, swapped: false, outOfBounds: false, startIdx: 1, endIdx: max }
  }, [book, rangeMode, from, to])

  const selected = rangeCalc.selected
  const pending = useMemo(() => selected.filter(c => !downloadedIds.has(c.itemId)), [selected, downloadedIds])
  const allBookMissingCount = useMemo(() => book?.chapters.filter(c => !downloadedIds.has(c.itemId)).length ?? 0, [book, downloadedIds])
  const thisJob = job && book && job.bookId === book.bookId ? job : null
  const runningThis = thisJob?.phase === 'running'
  const runningOther = job?.phase === 'running' && book && job.bookId !== book.bookId
  const wholeBookRunning = job?.phase === 'running' && Boolean(job.wholeBookFormat)
  const processed = job ? job.done + job.failed + job.skipped : 0
  const busy = searching || loadingBook
  const bookSourceUrl = book ? book.readingSource?.bookUrl ?? `https://fanqienovel.com/page/${book.bookId}` : ''
  const webSearchUrl = searchedKeyword ? fanqieWebSearchUrl(searchedKeyword) : ''
  const sourceFailures = onlineSearch ? onlineSearch.failed - onlineSearch.forbidden : 0
  const failureBreakdown = onlineSearch ? Object.entries(onlineSearch.failures)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} 个来源${readingSourceFailureLabel(kind as ReadingSourceFailureKind)}`) : []
  const searchNotice = onlineSearch && [
    onlineSearch.forbidden > 0 && `${onlineSearch.forbidden} 个来源拒绝访问（HTTP 403）`,
    sourceFailures > 0 && `${sourceFailures} 个来源暂不可用`,
    onlineSearch.failedPacks > 0 && `${onlineSearch.failedPacks} 个书源包未能读取`,
    failureBreakdown.length && failureBreakdown.join('、'),
    onlineSearch.timedOut && '已显示限时内找到的结果',
  ].filter(Boolean).join('，')
  const catalogIncomplete = Boolean(book && (book.catalogComplete === false || book.chapters.length < book.chapterCount))
  const emptySearchHint = onlineSearch?.failures.cors
    ? '网页版受跨域限制，请使用桌面版或安卓版；也可以检查网络后重新检测书源。'
    : onlineSearch?.failures.timeout || onlineSearch?.failures.dns || onlineSearch?.failures.connection
      ? '多个来源网络异常，请检查网络后在书源管理中重新检测；仍无结果时可换一段书名。'
      : '可以换一段书名或用作者名查找；也可以在书源管理中检测来源后再试。'

  const scrollTop = () => document.getElementById('main-scroll')?.scrollTo({ top: 0, behavior: 'smooth' })

  /** 三个入口（搜索 / 粘贴链接 / 书架）共用同一套打开状态 */
  const applyBook = (info: FanqieBookInfo) => {
    setBook(info)
    setRangeMode('auto')
    setFrom('1')
    setTo(String(info.chapters.length || info.chapterCount))
    scrollTop()
  }

  const openBook = async (bookId: string, refresh = false, result?: NovelSearchResult) => {
    const request = ++bookRequest.current
    if (result) setActiveResult(result)
    sourceRequest.current?.abort()
    setError('')
    const cached = library.find(row => row.id === bookId) ?? library.find(row =>
      row.chapters.length && result?.otherSources?.some(source => source.bookId === row.id),
    )
    const cachedTitleMatches = !result?.indexedTitle || (cached && compactNovelSearchText(cached.title) === compactNovelSearchText(result.title))
    if (!refresh && cached?.chapters.length && cachedTitleMatches) {
      setLoadingBook(false)
      applyBook(libraryToInfo(cached))
      return
    }
    setLoadingBook(true)
    try {
      const savedResult = refresh && book?.bookId === bookId && book.alternates?.length ? {
        bookId: book.bookId, title: book.title, author: book.author, readingSource: book.readingSource,
        otherSources: book.alternates.map(item => ({ ...item, title: item.title || book.title })),
      } as NovelSearchResult : null
      const selectedResult = result ?? (refresh ? activeResult ?? savedResult : undefined)
      const selected = selectedResult ?? (book?.bookId === bookId ? book : cached ? libraryToInfo(cached) : undefined)
      const controller = new AbortController()
      sourceRequest.current = controller
      const info = selectedResult ? await fetchNovelSearchResult(selectedResult, controller.signal)
        : selected?.readingSource ? await (await import('@/lib/readingRules')).fetchReadingBook(selected, controller.signal)
          : await fetchFanqieBookById(bookId, refresh)
      if (bookRequest.current !== request) return
      applyBook(info)
      if (cached) await saveFanqieBook(info)
    } catch (e) {
      if (bookRequest.current === request) setError(bookErrorMessage(e))
    } finally {
      if (bookRequest.current === request) setLoadingBook(false)
    }
  }

  const doSearch = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? query).trim()
    if (!q) return
    setSubmittedQuery(q)
    const request = ++searchRequest.current
    const detailRequest = ++bookRequest.current
    sourceRequest.current?.abort()
    searchController.current?.abort()
    const controller = new AbortController()
    searchController.current = controller
    setError('')
    setOnlineSearch(null)
    setResultLimit(SEARCH_RESULTS_PAGE_SIZE)
    setBook(null)
    setActiveResult(null)
    const ref = parse17kBookLink(q) ?? parseFanqieRef(q)
    setSearchedKeyword(ref ? '' : q)
    if (ref) {
      setSearching(false)
      setLoadingBook(true)
      try {
        const cachedId = 'readingSource' in ref ? ref.bookId : ref.kind === 'book' || ref.kind === 'auto' ? ref.id : undefined
        const cached = cachedId ? await getFanqieBook(cachedId).catch(() => undefined) : undefined
        if (bookRequest.current !== detailRequest) return
        const info = cached?.chapters.length ? libraryToInfo(cached)
          : 'readingSource' in ref ? await fetchReadingBook(ref, controller.signal) : await fetchFanqieBookByRef(ref)
        if (bookRequest.current === detailRequest) applyBook(info)
      } catch (e) {
        if (bookRequest.current === detailRequest) setError(searchErrorMessage(e))
      } finally {
        if (bookRequest.current === detailRequest) setLoadingBook(false)
      }
      return
    }

    setLoadingBook(false)
    const cacheKey = normalizeNovelSearchQuery(q).toLowerCase()
    const recent = recentSearches.current.get(cacheKey)
    if (recent && Date.now() - recent.at < SEARCH_RESULT_TTL_MS) {
      setOnlineSearch(recent.snapshot)
      setSearching(false)
      return
    }
    recentSearches.current.delete(cacheKey)
    setSearching(true)
    const applyResults = (snapshot: NovelSearchSnapshot) => {
      if (searchRequest.current === request) setOnlineSearch(snapshot)
    }
    try {
      const snapshot = await searchNovelSources(q, controller.signal, applyResults)
      if (searchRequest.current !== request) return
      if (snapshot.items.length && !snapshot.timedOut) {
        const cache = recentSearches.current
        cache.set(cacheKey, { at: Date.now(), snapshot })
        if (cache.size > SEARCH_RESULT_CACHE_LIMIT) cache.delete(cache.keys().next().value!)
      }
      applyResults(snapshot)
    } catch (e) {
      if (searchRequest.current === request && bookRequest.current === detailRequest) setError(searchErrorMessage(e))
    } finally {
      if (searchRequest.current === request) setSearching(false)
    }
  }

  // ?q= 或 ?url= 自动预填并直达查书（分享收件箱 / 深链入口）
  const incomingParam = (searchParams.get('q') ?? searchParams.get('url') ?? '').trim()
  useEffect(() => {
    if (!incomingParam || lastAutoQueryRef.current === incomingParam) return
    lastAutoQueryRef.current = incomingParam
    setQuery(incomingParam)
    void doSearch(incomingParam)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingParam])

  const backToResults = () => {
    bookRequest.current++
    sourceRequest.current?.abort()
    setLoadingBook(false)
    setBook(null)
    setActiveResult(null)
    setError('')
    scrollTop()
  }

  const startDownloadFor = (targetBook: FanqieBookInfo, chapters: FanqieChapterMeta[], format?: FanqieFileFormat) => {
    if (!chapters.length || loadingBook || (format && busyAction)) return
    if (job?.phase === 'running') {
      toast('有下载任务正在进行')
      return
    }
    void start(targetBook, chapters, format).catch((e) => {
      toast(e instanceof Error ? e.message : '启动下载失败')
    })
  }

  const beginDownload = () => {
    if (!book || !pending.length) return
    startDownloadFor(book, selected)
  }

  const resumeMissingBook = (targetBook: FanqieBookInfo) => {
    if (!targetBook.chapters.length) return
    startDownloadFor(targetBook, targetBook.chapters)
  }

  const openLibraryBook = (b: FanqieBook) => {
    searchRequest.current++
    bookRequest.current++
    sourceRequest.current?.abort()
    searchController.current?.abort()
    setSearching(false)
    setLoadingBook(false)
    setOnlineSearch(null)
    setActiveResult(null)
    setSearchedKeyword('')
    setQuery(b.title)
    setError('')
    applyBook(libraryToInfo(b))
  }

  const readBook = async (b: FanqieBook) => {
    const key = `read:${b.id}`
    if (busyAction || wholeBookRunning) return
    setBusyAction(key)
    try {
      const rows = await getFanqieChapterRows(b.id)
      if (!rows.length) {
        toast('这本书还没有下载正文')
        return
      }
      const docId = await importFanqieToDocs(b, rows)
      toast(`已导入文档：${b.title}`)
      navigate(`/docs/${docId}`)
    } catch (e) {
      toast(e instanceof Error ? e.message : '导入文档失败')
    } finally {
      setBusyAction('')
    }
  }

  const exportBook = async (b: FanqieBook, format: FanqieFileFormat) => {
    const key = `${format}:${b.id}`
    if (busyAction || wholeBookRunning) return
    setBusyAction(key)
    try {
      const rows = await getFanqieChapterRows(b.id)
      if (!rows.length) {
        toast('这本书还没有下载正文')
        return
      }
      const where = await saveFanqieBookFile(b, rows, format)
      toast(`已导出 ${format.toUpperCase()}（${rows.length} 章）→ ${where}`, openSavedAction())
    } catch (e) {
      if (!isSaveCancelled(e)) toast(e instanceof Error ? e.message : '导出失败')
    } finally {
      setBusyAction('')
    }
  }

  const doDelete = async () => {
    if (!confirmDelete || wholeBookRunning) return
    const b = confirmDelete
    setConfirmDelete(null)
    setBusyAction(`del:${b.id}`)
    try {
      if (job?.bookId === b.id) {
        pause()
        clearJob()
      }
      await deleteFanqieBook(b.id)
      if (book?.bookId === b.id) setBook(null)
      toast(`已删除《${b.title}》的本地正文`)
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败')
    } finally {
      setBusyAction('')
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 md:px-8 pt-4 pb-24 md:pb-14 flex flex-col gap-4 enter">
      <BackButton text="工具" label="返回工具" onClick={() => navigate('/tools')} className="hidden md:inline-flex -mt-1 w-fit" />

      <header className="flex items-start gap-3.5">
        <ToolIconTile icon={IconToolNovel} />
        <div className="min-w-0 flex-1">
          <h1 className="hidden md:block text-[24px] font-bold tracking-[-0.02em] leading-7">小说下载</h1>
          <p className="text-[12.5px] text-on-surface-2 mt-0.5 leading-relaxed">
            搜索、下载和离线阅读 · TXT / EPUB
          </p>
        </div>
        <Button variant="outline" size="sm" className="shrink-0" aria-expanded={showSources} onClick={() => setShowSources(open => !open)}>
          <List size={14} /> 书源
        </Button>
      </header>

      <div hidden={!showSources}><ReadingSourcesPanel /></div>

      {job && (
        <ProgressCard
          job={job}
          processed={processed}
          onPause={pause}
          onResume={() => void resume().catch((e) => toast(e instanceof Error ? e.message : '继续下载失败'))}
          resumeDisabled={Boolean(busyAction)}
          onClose={clearJob}
        />
      )}

      <form
        className="card relative overflow-hidden p-4"
        onSubmit={(e) => {
          e.preventDefault()
          void doSearch()
        }}
      >
        <TopProgressLine active={busy} label="查找小说" />
        <label htmlFor="fq-search" className="text-[13px] font-medium">
          书名或作者
        </label>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-[1_1_12rem]">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-2 pointer-events-none" />
            <input
              id="fq-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="例如：戏神"
              aria-describedby="fq-search-hint"
              enterKeyHint="search"
              className="w-full h-10 pl-9 pr-3 rounded-[10px] bg-surface border border-outline text-[13.5px] outline-none focus:border-primary/60 placeholder:text-on-surface-2/70"
            />
          </div>
          <Button type="submit" variant="primary" size="md" state={busy && query.trim() === submittedQuery ? 'loading' : 'idle'} className="shrink-0">
            搜索
          </Button>
        </div>
        <p id="fq-search-hint" className="text-[11.5px] text-on-surface-2 mt-2 leading-relaxed">
          只记得部分书名也能搜。支持作者、别名、番茄和 17K 链接。
        </p>
      </form>

      {error && (
        <div className="card p-3.5 flex items-start gap-2.5 border-danger/25">
          <AlertTriangle size={16} className="text-danger shrink-0 mt-0.5" />
          <p role="alert" className="text-[12.5px] leading-relaxed">{error}</p>
        </div>
      )}

      {!book && !loadingBook && shelfMatches.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="px-1 text-[13.5px] font-semibold">书架中的匹配</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {shelfMatches.map((item) => (
              <SearchResultCard
                key={item.bookId}
                item={item}
                onClick={() => {
                  const entry = library.find(({ id }) => id === item.bookId)
                  if (entry) openLibraryBook(entry)
                }}
              />
            ))}
          </div>
        </section>
      )}

      {searching && !loadingBook && !book && (
        <p role="status" className="px-1 text-[12.5px] text-on-surface-2">
          {results?.length ? '正在查找更多书籍…' : '正在并行搜索书源…'}
        </p>
      )}

      {!book && !busy && searchNotice && (
        <p role="status" className="px-1 text-[12px] text-on-surface-2">{searchNotice}</p>
      )}

      {!book && results && results.length > 0 && (
        <section className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between px-1">
            <h2 className="text-[13.5px] font-semibold">搜索结果</h2>
            <span className="text-[11.5px] text-on-surface-2 tabular-nums">{results.length} 本</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {results.slice(0, resultLimit).map((item) => (
              <SearchResultCard key={item.bookId} item={item} showSource onClick={() => {
                if (item.external) openExternal(item.external.href)
                else void openBook(item.bookId, false, item)
              }} />
            ))}
          </div>
          {results.length > resultLimit && (
            <Button size="sm" variant="outline" className="self-center"
              onClick={() => setResultLimit(limit => limit + SEARCH_RESULTS_PAGE_SIZE)}>
              显示更多（已显示 {resultLimit} 本）
            </Button>
          )}
        </section>
      )}

      {!book && !busy && onlineSearch && onlineSearch.items.length === 0 && (
        <div className="card">
          {onlineSearch.failed === onlineSearch.searched && (onlineSearch.failed > 0 || onlineSearch.timedOut) ? (
            <EmptyState compact icon={Search} title="书源暂时无法查询" hint={emptySearchHint} />
          ) : <EmptyState compact icon={Search} title="暂未找到相关书籍" hint={emptySearchHint} />}
        </div>
      )}

      {!book && !busy && webSearchUrl && (results || error) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
          <span className="text-[11.5px] text-on-surface-2">在原平台查找</span>
          {[{ name: '番茄', href: webSearchUrl }, ...novelPlatformSearchLinks(searchedKeyword)].map(({ name, href }) => (
            <a
              key={name}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => { e.preventDefault(); openExternal(href) }}
              className="inline-flex items-center gap-1.5 text-[12.5px] text-primary hover:underline"
            >
              {name} <ExternalLink size={12} aria-hidden />
            </a>
          ))}
        </div>
      )}

      {loadingBook && !book && (
        <div className="card p-8 flex flex-col items-center gap-2 text-[12.5px] text-on-surface-2">
          <RefreshCw size={18} className="animate-spin text-primary" />
          正在打开书籍…
        </div>
      )}

      {book && (
        <>
          {results && results.length > 0 && (
            <button
              type="button"
              onClick={backToResults}
              className="inline-flex w-fit items-center gap-1 text-[12.5px] text-primary hover:underline cursor-pointer -mb-1"
            >
              <ChevronLeft size={14} /> 返回搜索结果
            </button>
          )}

          <BookCard
            book={book}
            downloaded={downloadedIds.size}
            lastError={localBook?.lastError}
            resumeDisabled={Boolean(runningOther) || runningThis || loadingBook}
            onResumeMissing={() => resumeMissingBook(book)}
            onSwitchSource={book.alternates?.length ? () => void openBook(book.bookId, true) : undefined}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" disabled={!book.chapters.length || catalogIncomplete || job?.phase === 'running' || loadingBook || Boolean(busyAction)}
              onClick={() => startDownloadFor(book, book.chapters, 'txt')} title={catalogIncomplete ? '目录不完整，请先刷新或换源' : undefined}>
              <Download size={14} /> 整本 TXT
            </Button>
            <Button variant="outline" size="sm" disabled={!book.chapters.length || catalogIncomplete || job?.phase === 'running' || loadingBook || Boolean(busyAction)}
              onClick={() => startDownloadFor(book, book.chapters, 'epub')} title={catalogIncomplete ? '目录不完整，请先刷新或换源' : undefined}>
              <Download size={14} /> 整本 EPUB
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void openBook(book.bookId, true)}
              disabled={runningThis} state={loadingBook ? 'loading' : 'idle'}>
              <RefreshCw size={14} /> {catalogIncomplete && book.alternates?.length ? '刷新 / 换源' : '刷新目录'}
            </Button>
            {catalogIncomplete && <Button variant="outline" size="sm" disabled={!book.chapters.length || job?.phase === 'running' || loadingBook}
              onClick={() => startDownloadFor(book, book.chapters)}>
              <Download size={14} /> 下载已有章节
            </Button>}
          </div>

          <section className="card p-4 flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <h2 className="text-[13px] font-semibold">本地进度</h2>
              <p className="text-[11.5px] text-on-surface-2 mt-1">
                已存 <span className="text-on-surface tabular-nums">{downloadedIds.size}</span> / 已加载 {book.chapters.length} 章
                {catalogIncomplete && <> / 声明共 <span className="text-on-surface tabular-nums">{book.chapterCount}</span> 章</>}
              </p>
              {allBookMissingCount > 0 && downloadedIds.size > 0 && (
                <div className="mt-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={Boolean(runningOther) || runningThis}
                    onClick={() => resumeMissingBook(book)}
                  >
                    <RotateCcw size={13} /> 续传缺失章节（{allBookMissingCount}）
                  </Button>
                </div>
              )}
            </div>
            <a
              href={bookSourceUrl}
              rel="noreferrer"
              onClick={(e) => { e.preventDefault(); openExternal(bookSourceUrl) }}
              className="inline-flex items-center gap-1 text-[12px] text-primary hover:underline shrink-0"
            >
              {book.readingSource ? '书源页面' : '官网页面'} <ExternalLink size={12} />
            </a>
          </section>

          <section className="card p-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-[13.5px] font-semibold">下载范围</h2>
              <Segmented
                size="sm"
                ariaLabel="下载范围"
                value={rangeMode}
                onChange={(v) => setRangeMode(v)}
                options={[
                  { value: 'auto', label: '全部', badge: String(book.chapters.length) },
                  { value: 'first', label: '前 20 章' },
                  { value: 'custom', label: '自定义' },
                ]}
              />
            </div>

            {rangeMode === 'custom' && (
              <div className="mt-3 flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] text-on-surface-2 shrink-0">从</span>
                  <input
                    type="number"
                    min={1}
                    max={book.chapters.length}
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                    aria-label="起始章节"
                    className="w-20 h-9 px-2 rounded-[9px] bg-surface border border-outline text-[13px] outline-none focus:border-primary/60 tabular-nums"
                  />
                  <span className="text-[12px] text-on-surface-2 shrink-0">到</span>
                  <input
                    type="number"
                    min={1}
                    max={book.chapters.length}
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                    aria-label="结束章节"
                    className="w-20 h-9 px-2 rounded-[9px] bg-surface border border-outline text-[13px] outline-none focus:border-primary/60 tabular-nums"
                  />
                  <span className="text-[11.5px] text-on-surface-2">共 {book.chapters.length} 章</span>
                </div>
                {rangeCalc.swapped && (
                  <p className="text-[11.5px] text-p1">
                    起始章大于结束章，已自动调整为第 {rangeCalc.startIdx} – {rangeCalc.endIdx} 章
                  </p>
                )}
                {rangeCalc.outOfBounds && (
                  <p className="text-[11.5px] text-on-surface-2">
                    有效范围为 1 – {book.chapters.length}，超出部分已自动限制
                  </p>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 mt-3 flex-wrap">
              <p className="text-[11.5px] text-on-surface-2 leading-relaxed">
                已选 <span className="text-on-surface font-medium tabular-nums">{selected.length}</span> 章
                {pending.length !== selected.length && (
                  <> · 已下载 <span className="tabular-nums">{selected.length - pending.length}</span> 章会跳过</>
                )}
              </p>
              <Button
                variant="primary"
                size="md"
                disabled={!pending.length || Boolean(runningOther) || runningThis || loadingBook}
                onClick={beginDownload}
                className="min-w-[150px] shrink-0"
              >
                <Download size={16} />
                {runningThis ? '下载中…'
                  : pending.length ? `开始下载 ${pending.length} 章`
                    : !selected.length ? '没有可下载章节'
                      : allBookMissingCount > 0 ? '所选章节已下载' : '已全部下载'}
              </Button>
            </div>

            {runningOther && (
              <p className="text-[11.5px] text-p1 mt-2">
                《{job?.title}》正在下载，先在上面暂停它再开新任务。
              </p>
            )}

            <p className="text-[11.5px] text-on-surface-2 mt-2 leading-relaxed">
              离开此页仍会继续下载，续传时自动跳过已保存章节。
            </p>
          </section>

          {book.chapters.length > 0 && (
            <ChapterDirectorySection chapters={book.chapters} downloadedIds={downloadedIds} />
          )}
        </>
      )}

      <section id="fq-library" className="card relative overflow-hidden p-4">
        <TopProgressLine active={Boolean(busyAction)} label="处理或导出书籍" />
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13.5px] font-semibold">本地书架</h2>
          <span className="text-[11.5px] text-on-surface-2 tabular-nums">{library.length} 本</span>
        </div>
        <p className="text-[11.5px] text-on-surface-2 mt-1">
          正文和进度都只存本机；导出的 TXT / EPUB 存到{saveLocationText}，也可导入文档工作站阅读。
        </p>

        {library.length === 0 ? (
          <EmptyState compact icon={BookOpen} title="书架还是空的" hint="搜到书后下载正文，就会出现在这里。" />
        ) : (
          <div className="mt-2 divide-y divide-outline">
            {library.map((b) => (
              <LibraryRow
                key={b.id}
                book={b}
                busyAction={busyAction || (wholeBookRunning ? 'whole-book' : '')}
                onOpen={() => openLibraryBook(b)}
                onRead={() => void readBook(b)}
                onExport={(fmt) => void exportBook(b, fmt)}
                onResume={
                  b.chapters.length > 0 && b.downloadedCount < b.chapterCount
                    ? () => resumeMissingBook(libraryToInfo(b))
                    : undefined
                }
                onDelete={() => setConfirmDelete(b)}
              />
            ))}
          </div>
        )}
      </section>

      <p className="text-[11px] text-on-surface-2 leading-relaxed px-1">
        仅用于个人离线阅读，请支持正版、不要传播下载内容。
      </p>

      <Dialog
        open={Boolean(confirmDelete)}
        onOpenChange={(v) => { if (!v) setConfirmDelete(null) }}
        title="删除本地正文？"
        description={confirmDelete ? `《${confirmDelete.title}》的 ${confirmDelete.downloadedCount} 章正文和下载进度会一起删除，书目也会从本地书架移除。` : undefined}
      >
        <div className="flex justify-end gap-2">
          <Button onClick={() => setConfirmDelete(null)}>取消</Button>
          <Button variant="danger" onClick={() => void doDelete()}>
            删除
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
