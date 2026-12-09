import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import { db } from '@/db/db'
import { linkedReadingTarget, linkLocalMarkdown } from './localMarkdownLibrary'
import { exportSnapshotParts } from '@/db/tasks'
vi.mock('@/lib/docTextIndex', () => ({ indexDoc: async () => {} }))
const { linkedFolders, isLinked } = vi.hoisted(() => ({
  linkedFolders: vi.fn(async (): Promise<string[]> => []),
  isLinked: vi.fn(async (_path: string) => false),
}))
vi.mock('@/lib/localMarkdown', async original => ({ ...await original<typeof import('@/lib/localMarkdown')>(), localMarkdown: { linkedFolders, isLinked, image: async () => 'data:image/png;base64,AQ==' } }))
beforeEach(async () => { linkedFolders.mockReset(); isLinked.mockReset(); await db.delete(); await db.open() })

it('普通阅读不导入，主动关联后重复操作复用同一篇文档', async () => {
  const path = 'D:/私有笔记/文章.md'
  expect(await linkLocalMarkdown(path, '# 内容')).toBeNull()
  expect(await db.docs.count()).toBe(0)
  const [first, second] = await Promise.all([linkLocalMarkdown(path, '# 内容', true), linkLocalMarkdown(path, '# 内容', true)])
  expect(first?.id).toBe(second?.id)
  expect(await db.docs.count()).toBe(1)
  expect((await exportSnapshotParts()).json).not.toContain(path)
})

it('外部正文改变后更新文档快照并保留高亮关联', async () => {
  const first = (await linkLocalMarkdown('D:/a.md', '# 第一版', true))!
  await db.annotations.put({ id: 'a', docHash: first.hash, text: '第一版', color: 'yellow', blockIdx: 0, createdAt: 1 })
  const next = (await linkLocalMarkdown('D:/a.md', '# 第二版'))!
  expect(next.id).toBe(first.id)
  expect(next.hash).not.toBe(first.hash)
  expect((await db.annotations.get('a'))?.docHash).toBe(next.hash)
})

it('独立窗口只查询当前文件的关联状态，仍可更新已有的文档快照', async () => {
  const path = 'D:/Downloads/plan.md'
  linkedFolders.mockRejectedValue('local_markdown_linked_folders not allowed on window md-test')
  expect(await linkLocalMarkdown(path, '# 第一版')).toBeNull()
  const first = await linkLocalMarkdown(path, '# 第一版', true)
  const next = await linkLocalMarkdown(path, '# 第二版')
  expect(first?.id).toBeTruthy()
  expect(next?.id).toBe(first?.id)
  expect(next?.hash).not.toBe(first?.hash)
  expect(isLinked).toHaveBeenCalledWith(path)
  expect(linkedFolders).not.toHaveBeenCalled()
})

it('关联文档快照包含本地图片，再次浏览不重复改动版本', async () => {
  const doc = (await linkLocalMarkdown('D:/a.md', '# 图文\n\n![说明](images/a.png)', true))!
  const stored = await db.blobs.get(doc.hash)
  expect(await stored!.blob.text()).toContain('data:image/png;base64,AQ==')
  expect((await linkLocalMarkdown('D:/a.md', '# 图文\n\n![说明](images/a.png)'))?.updatedAt).toBe(doc.updatedAt)
})

it('整夹关联后，根目录与子目录文档的阅读、批注与任务回链共用原文件及稳定标识，不写入正文副本', async () => {
  const path = 'D:/小说/第1章.md'
  const nestedPath = 'D:/小说/子目录/另一篇.md'
  linkedFolders.mockResolvedValue(['D:/小说'])
  isLinked.mockImplementation(async file => file.startsWith('D:/小说/'))
  try {
    const first = (await linkLocalMarkdown(path, '# 第一版', true))!
    expect(await linkedReadingTarget(first.id)).toEqual({ file: path, linked: 'D:/小说' })
    const updated = (await linkLocalMarkdown(path, '# 外部新版本'))!
    expect(updated.hash).toBe(first.hash)
    const nested = (await linkLocalMarkdown(nestedPath, '正文', true))!
    expect(await linkedReadingTarget(nested.id)).toEqual({ file: nestedPath, linked: 'D:/小说' })
    expect(await db.docs.count()).toBe(0)
    expect(await db.blobs.count()).toBe(0)
    expect((await exportSnapshotParts()).json).not.toContain(path)
    linkedFolders.mockResolvedValue([])
    expect(await linkedReadingTarget(first.id)).toBeNull()
    expect(await linkedReadingTarget(nested.id)).toBeNull()
  } finally { linkedFolders.mockResolvedValue([]) }
})
