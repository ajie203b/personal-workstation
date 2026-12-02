import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db/db'
import { backfillDocTextIndex, indexSyncedDoc } from './docTextIndex'

beforeEach(async () => {
  await db.delete()
  await db.open()
})

describe('backfillDocTextIndex deleted filtering', () => {
  it('can retry a synced attachment after the database closes and keeps the existing index', async () => {
    const hash = 'retry'
    const blob = new Blob(['new content'])
    await db.blobs.put({ hash, blob })
    await db.docs.put({ id: hash, hash, size: blob.size, title: 'Sync retry', kind: 'txt', addedAt: 1 })

    db.close()
    await expect(indexSyncedDoc(hash, blob)).resolves.toBe(false)
    await db.open()
    await expect(indexSyncedDoc(hash, blob)).resolves.toBe(true)
    await expect(indexSyncedDoc(hash, new Blob(['different content']))).resolves.toBe(false)
    expect((await db.docText.get(hash))?.text).toBe('new content')
  })

  it('skips soft-deleted docs in trash while indexing active docs', async () => {
    await db.blobs.bulkPut([
      { hash: 'h-trash', blob: new Blob(['trashed content']) },
      { hash: 'h-active', blob: new Blob(['active document body']) },
    ])
    await db.docs.bulkPut([
      { id: 'd-trash', hash: 'h-trash', title: 'Trashed', kind: 'txt', size: 15, addedAt: 1, deletedAt: 123 },
      { id: 'd-active', hash: 'h-active', title: 'Active', kind: 'txt', size: 20, addedAt: 2 },
    ])

    const indexed = await backfillDocTextIndex(5)
    expect(indexed).toBe(1)
    expect(await db.docText.get('h-trash')).toBeUndefined()
    expect((await db.docText.get('h-active'))?.text).toBe('active document body')
  })

  it('stores normalized backlink keys and skips code examples', async () => {
    await db.blobs.put({ hash: 'links', blob: new Blob(['[[ Research.md |别名]] 与 [[research]]，例子：\x60[[ignored]]\x60']) })
    await db.docs.put({ id: 'links', hash: 'links', title: 'Links', kind: 'md', size: 40, addedAt: 1 })
    expect(await backfillDocTextIndex(1)).toBe(1)
    expect(await db.docText.where('outlinks').equals('research').primaryKeys()).toEqual(['links'])
    expect(await db.docText.where('outlinks').equals('ignored').primaryKeys()).toEqual([])
  })
})
