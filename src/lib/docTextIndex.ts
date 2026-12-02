import { db, type Doc, type DocKind } from '@/db/db'
import { extractBackgroundDocText, prepareDocTextIndex, type BackgroundDocKind, type ExtractedDocText, type IndexedDocText } from './documentTextExtraction'
import { pdfPageText } from './pdfPageText'

/** 按扩展名/类型判 kind（与 importDoc 一致） */
export function detectKind(name: string): DocKind {
  const n = name.toLowerCase()
  if (/\.html?$/.test(n)) return 'html'
  if (n.endsWith('.pdf')) return 'pdf'
  if (n.endsWith('.epub')) return 'epub'
  if (n.endsWith('.docx')) return 'docx'
  if (n.endsWith('.pptx')) return 'pptx'
  if (n.endsWith('.txt') || n.endsWith('.markdown')) return n.endsWith('.markdown') ? 'md' : 'txt'
  return 'md'
}

export function extractDocText(kind: DocKind, blob: Blob): Promise<ExtractedDocText> {
  return kind === 'pdf' ? extractPdf(blob) : extractBackgroundDocText(kind, blob)
}

/* ---- PDF：pdf.js 按页 getTextContent ---- */
async function extractPdf(blob: Blob): Promise<{ text: string; segments: string[]; segmentUnit: 'page' }> {
  const pdfjs = await import('pdfjs-dist')
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  const pdf = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise
  const segments: string[] = []
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      try {
        const content = await page.getTextContent()
        segments.push(pdfPageText(content))
      } finally {
        page.cleanup()
      }
    }
  } finally {
    await pdf.destroy()
  }
  return { text: segments.join('\n'), segments, segmentUnit: 'page' }
}

/** 本会话内抽取失败的文档 hash，防止损坏/加密 PDF 在 backfill 轮询中死循环重试并阻塞后续文档 */
const failedIndexHashes = new Set<string>()

export function resetFailedDocTextHashes(): void {
  failedIndexHashes.clear()
}

let worker: Worker | undefined
let queue = Promise.resolve()
const pending = new Map<string, Promise<boolean>>()

async function inBackground(kind: BackgroundDocKind, blob: Blob): Promise<IndexedDocText> {
  if (typeof Worker !== 'undefined') {
    try {
      const active = worker ??= new Worker(new URL('./docTextIndex.worker.ts', import.meta.url), { type: 'module' })
      return await new Promise<IndexedDocText>((resolve, reject) => {
        const finish = () => { active.onmessage = null; active.onerror = null; active.onmessageerror = null }
        active.onmessage = (event: MessageEvent<{ data?: IndexedDocText }>) => {
          finish()
          if (event.data.data) resolve(event.data.data)
          else reject(new Error('无法提取文档正文'))
        }
        active.onerror = active.onmessageerror = () => { finish(); reject(new Error('文档索引 Worker 不可用')) }
        active.postMessage({ kind, blob })
      })
    } catch {
      worker?.terminate()
      worker = undefined
    }
  }
  return prepareDocTextIndex(await extractBackgroundDocText(kind, blob))
}

export function indexDoc(doc: Doc, blob: Blob): Promise<boolean> {
  return queueDocIndex(doc.hash, blob, doc)
}

export function indexSyncedDoc(hash: string, blob: Blob): Promise<boolean> {
  return queueDocIndex(hash, blob)
}

function queueDocIndex(hash: string, blob: Blob, knownDoc?: Doc): Promise<boolean> {
  const queued = pending.get(hash)
  if (queued) return queued
  const work = queue.then(async () => {
    try {
      const key = db.docText.where(':id').equals(hash)
      if (!knownDoc && (failedIndexHashes.has(hash) || await key.count())) return false
      const liveDoc = db.docs.where('hash').equals(hash).filter((doc) => !doc.deletedAt)
      const doc = knownDoc ?? await liveDoc.first()
      if (!doc) return false

      let indexed: IndexedDocText
      try {
        indexed = doc.kind === 'pdf' ? prepareDocTextIndex(await extractPdf(blob)) : await inBackground(doc.kind, blob)
      } catch {
        failedIndexHashes.add(hash)
        return false
      }

      const stored = await db.transaction('rw', db.blobs, db.docs, db.docText, async () => {
        // The document can be purged or replaced while a queued job is running.
        if (await db.blobs.where(':id').equals(hash).count() === 0) return false
        if ((await liveDoc.filter((current) => current.kind === doc.kind).count()) === 0) return false
        if (!knownDoc && await key.count()) return false
        await db.docText.put({
          hash, kind: doc.kind, ...indexed,
          pdfTextLayerOrder: doc.kind === 'pdf' ? true : undefined, indexedAt: Date.now(),
        })
        return true
      })
      if (stored) failedIndexHashes.delete(hash)
      return stored
    } catch {
      // Database resets or temporary storage errors must not blacklist a valid file.
      return false
    } finally { pending.delete(hash) }
  })
  pending.set(hash, work)
  queue = work.then(() => {})
  return work
}

/** 为没有索引的文档建索引（搜索前批量回填，单次最多 limit 篇防卡顿） */
export async function backfillDocTextIndex(limit = 5): Promise<number> {
  const [docs, keys] = await Promise.all([db.docs.toArray(), db.docText.toCollection().primaryKeys()])
  const indexed = new Set(keys)
  let done = 0
  for (const doc of docs) {
    if (doc.deletedAt) continue
    if (failedIndexHashes.has(doc.hash)) continue
    if (indexed.has(doc.hash)) continue
    const row = await db.blobs.get(doc.hash)
    if (!row?.blob) continue
    const ok = await indexDoc(doc, row.blob)
    if (ok) {
      indexed.add(doc.hash)
      done++
      if (done >= limit) break
    }
  }
  return done
}
