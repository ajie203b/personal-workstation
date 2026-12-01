import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { getDownloadedItemIds, getFanqieBook, saveFanqieBook, saveFanqieChapters } from './fanqie'

it('commits chapters and the shelf count together, rolling back writes to a missing book', async () => {
  const bookId = '101'
  const meta = { itemId: '1', title: '第 1 章', index: 1, locked: false, paid: false }
  const chapters = [{ meta, content: '正文', unknownGlyphs: false }]
  await expect(saveFanqieChapters(bookId, chapters)).rejects.toThrow('该书已从书架移除')
  expect(await getDownloadedItemIds(bookId)).toEqual(new Set())

  await saveFanqieBook({ bookId, title: '小说', author: '', abstract: '', status: '', statusKind: 'serial',
    chapterCount: 1, chapters: [meta], tags: [], fetchedAt: 0, fontChanged: false })
  await saveFanqieChapters(bookId, chapters)
  await saveFanqieChapters(bookId, chapters)
  expect(await getDownloadedItemIds(bookId)).toEqual(new Set(['1']))
  expect((await getFanqieBook(bookId))?.downloadedCount).toBe(1)
})
