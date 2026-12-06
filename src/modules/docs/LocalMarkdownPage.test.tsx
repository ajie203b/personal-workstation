// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import type { LocalFolder } from '@/lib/localMarkdown'

const { read, list, pick, write, adjacent, setLinked, openLinked, openWith, isMainWindowMock, win, closeHandler } = vi.hoisted(() => ({
  read: vi.fn(), list: vi.fn(), pick: vi.fn(), write: vi.fn(), adjacent: vi.fn(),
  setLinked: vi.fn(), openLinked: vi.fn(), openWith: vi.fn(),
  isMainWindowMock: vi.fn(() => true),
  win: { setTitle: vi.fn(async () => {}), destroy: vi.fn(async () => {}), onCloseRequested: vi.fn() },
  closeHandler: { current: null as null | ((event: { preventDefault: () => void }) => void) },
}))
vi.mock('@/lib/native', () => ({ isTauri: () => true, isMainWindow: () => isMainWindowMock() }))
vi.mock('@/shared/theme', () => ({ useThemeEffect: () => {} }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => win }))
vi.mock('@/lib/localMarkdown', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/localMarkdown')>(), localMarkdown: { read, list, pick, write, openWith, navigate: adjacent, linkedFolders: async () => [], setLinked, openLinked } }))
import { LinkedLocalFolder } from './LinkedLocalFolder'
import { LocalMarkdownPage } from './LocalMarkdownPage'

win.onCloseRequested.mockImplementation(async (handler: NonNullable<typeof closeHandler.current>) => { closeHandler.current = handler; return () => { closeHandler.current = null } })

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
  matches: false, media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {},
  addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})))
let cleanup = () => {}
afterEach(() => { cleanup(); closeHandler.current = null; isMainWindowMock.mockReturnValue(true); vi.clearAllMocks() })

it('本地阅读页展示同目录文件、切换文章并生成标题目录', async () => {
  HTMLElement.prototype.scrollTo = () => {}
  const folder: LocalFolder = { directory: 'D:/notes', parent: null, entries: [
    { name: 'a.md', path: 'D:/notes/a.md', directory: false },
    { name: '中文 b.md', path: 'D:/notes/中文 b.md', directory: false },
  ] }
  list.mockResolvedValue(folder)
  read.mockImplementation(async (path: string) => ({ path, version: '1', markdown: path.endsWith('a.md') ? '# 第一篇\n\n## 二级标题\n\n<script>bad()</script>\n\n[中文链接](中文%20b.md)' : '# 第二篇' }))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  cleanup = () => { act(() => root.unmount()); host.remove() }
  await act(async () => root.render(<MemoryRouter initialEntries={['/local-markdown?file=D%3A%2Fnotes%2Fa.md']}><LocalMarkdownPage /></MemoryRouter>))
  expect(host.querySelector('.md-body h1')?.textContent).toBe('第一篇')
  expect(host.querySelector('.md-body script')).toBeNull()
  const outline = [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(b => b.textContent === '目录')!
  await act(async () => outline.click())
  expect(host.querySelector('[role=tabpanel]')?.textContent).toContain('二级标题')
  await act(async () => host.querySelector<HTMLAnchorElement>('.md-body a')!.click())
  expect(read).toHaveBeenLastCalledWith('D:/notes/中文 b.md')
  expect(host.querySelector('.md-body h1')?.textContent).toBe('第二篇')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="返回上一份文件"]')!.click())
  expect(host.querySelector('.md-body h1')?.textContent).toBe('第一篇')
  await act(async () => host.querySelector<HTMLAnchorElement>('.md-body a')!.click())
  // Explicit refresh checks the document as well as the directory and reports success.
  read.mockResolvedValue({ path: 'D:/notes/中文 b.md', version: '2', markdown: '# 刷新后的正文' })
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="刷新文档"]')!.click())
  expect(host.querySelector('.md-body h1')?.textContent).toBe('刷新后的正文')
  expect(host.querySelector('[aria-label="刷新文档"]')?.getAttribute('data-state')).toBe('success')
  // 打开文档后顶栏只留刷新与设置：打开文件/文件夹、在文档工作站打开都不再出现
  expect(host.querySelector('[aria-label="打开本地文件夹"]')).toBeNull()
  expect(host.querySelector('[aria-label="打开本地 Markdown 文件"]')).toBeNull()
  expect(host.querySelector('[aria-label="在文档工作站打开"]')).toBeNull()
  expect(host.querySelector('[aria-label="阅读设置"]')).not.toBeNull()
})

const notesFolder: LocalFolder = { directory: 'D:/notes', parent: null, entries: [
  { name: 'a.md', path: 'D:/notes/a.md', directory: false },
] }

function LocalReaderRoute() {
  const [params] = useSearchParams()
  return params.has('linked') ? <p>{params.get('file')}</p> : <LocalMarkdownPage />
}

function LinkedFolderRoute() {
  const [params, setParams] = useSearchParams()
  const directory = params.get('local')
  return directory ? <LinkedLocalFolder directory={directory} query="" onSelect={path => setParams(path ? { local: path } : {})} /> : null
}

async function renderPage() {
  HTMLElement.prototype.scrollTo = () => {}
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  cleanup = () => { act(() => root.unmount()); host.remove() }
  await act(async () => root.render(<MemoryRouter initialEntries={['/local-markdown?file=D%3A%2Fnotes%2Fa.md']}><Routes>
    <Route path="/local-markdown" element={<LocalReaderRoute />} />
    <Route path="/docs" element={<LinkedFolderRoute />} />
  </Routes></MemoryRouter>))
  return host
}

function typeDraft(host: HTMLElement, text: string) {
  const textarea = host.querySelector('textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(textarea, text)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

// 编辑态默认富文本（无整篇 textarea）；保存/冲突用例切到源码模式驱动草稿
async function enterSource(host: HTMLElement) {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="切换源码模式"]')!.click())
}

it('编辑原文件：Ctrl+S 写回磁盘，完成后回到阅读视图', async () => {
  list.mockResolvedValue(notesFolder)
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '# 原始正文' })
  write.mockImplementation(async (path: string, markdown: string) => ({ path, version: '2', markdown }))
  const host = await renderPage()
  expect(host.querySelector('[aria-label="Markdown 总字数"]')?.textContent).toBe('总字数：5')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑文档"]')!.click())
  await enterSource(host)
  expect(host.querySelector('textarea')?.value).toBe('# 原始正文')
  await act(async () => typeDraft(host, '# 修改后的正文'))
  expect(host.querySelector('[aria-label="Markdown 总字数"]')?.textContent).toBe('总字数：7')
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })) })
  expect(write).toHaveBeenCalledWith('D:/notes/a.md', '# 修改后的正文', '1')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="完成编辑"]')!.click())
  expect(host.querySelector('textarea')).toBeNull()
  expect(host.querySelector('.md-body h1')?.textContent).toBe('修改后的正文')
})

it('点击上一级直接进入父目录，保留正在编辑的草稿和切换文件夹按钮', async () => {
  list.mockResolvedValue({ ...notesFolder, parent: 'D:/' })
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '正文' })
  adjacent.mockResolvedValueOnce({ directory: 'D:/', parent: null, entries: [] })
  const host = await renderPage()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑文档"]')!.click())
  await enterSource(host)
  await act(async () => typeDraft(host, '编辑中的章节'))
  const up = [...host.querySelectorAll('button')].find(button => button.textContent === '上一级')!
  const switchFolder = host.querySelector('[aria-label="切换文件夹"]')!
  const folderTitle = host.querySelector('[title="D:/notes"]')!
  for (const control of [up, switchFolder]) {
    expect(control.compareDocumentPosition(folderTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
  await act(async () => up.click())
  expect(adjacent).toHaveBeenCalledWith('D:/notes', 'D:/')
  expect(host.querySelector('[role=tabpanel]')?.textContent).toContain('此目录没有支持的文档')
  expect(host.querySelector('textarea')?.value).toBe('编辑中的章节')
  expect(host.querySelector('[aria-label="切换文件夹"]')).not.toBeNull()
  expect(pick).not.toHaveBeenCalled()
})

it('一键转入侧栏当前文件夹，在文档工作站按自然顺序列出章节和论文', async () => {
  const directory = 'D:/notes/论文 #1'
  const target: LocalFolder = { directory, parent: 'D:/notes', canLink: true, entries: [
    { name: '第10章.md', path: `${directory}/第10章.md`, directory: false },
    { name: '第2章.txt', path: `${directory}/第2章.txt`, directory: false },
    { name: '论文.pdf', path: `${directory}/论文.pdf`, directory: false },
  ] }
  list.mockResolvedValue({ ...notesFolder, entries: [...notesFolder.entries, { name: '论文 #1', path: directory, directory: true }] })
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '正文' })
  adjacent.mockResolvedValueOnce(target)
  setLinked.mockResolvedValueOnce(undefined)
  openLinked.mockResolvedValueOnce({ ...target, linked: true })
  const host = await renderPage()
  const findButton = (label: string) => [...host.querySelectorAll('button')].find(button => button.textContent === label)!
  await act(async () => findButton('论文 #1').click())
  const transfer = findButton('转入文档工作站')
  expect(transfer.compareDocumentPosition(findButton('第10章.md')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  expect(findButton('默认应用设置')).toBeUndefined()
  await act(async () => transfer.click())
  expect(setLinked).toHaveBeenCalledWith(directory, true)
  expect([...host.querySelectorAll('li button')].map(button => button.textContent)).toEqual(['第2章.txt', '第10章.md', '论文.pdf'])
  const icons = ['第2章.txt', '第10章.md', '论文.pdf'].map(name => findButton(name).querySelector('img')?.getAttribute('src'))
  expect(icons.every(Boolean)).toBe(true)
  expect(new Set(icons).size).toBe(3)
  await act(async () => findButton('论文.pdf').click())
  expect(host.textContent).toBe(`${directory}/论文.pdf`)
})

it('外部修改冲突时暂停保存，可覆盖保存我的修改', async () => {
  list.mockResolvedValue(notesFolder)
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '# 原始正文' })
  write.mockRejectedValueOnce('文件已被外部修改，请刷新后重试')
  write.mockImplementation(async (path: string, markdown: string) => ({ path, version: '3', markdown }))
  const host = await renderPage()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑文档"]')!.click())
  await enterSource(host)
  await act(async () => typeDraft(host, '# 我的修改'))
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })) })
  expect(host.textContent).toContain('文件已被其他程序修改')
  const force = [...host.querySelectorAll('button')].find(b => b.textContent === '覆盖保存我的修改')!
  await act(async () => force.click())
  expect(write).toHaveBeenLastCalledWith('D:/notes/a.md', '# 我的修改', undefined)
  expect(host.textContent).not.toContain('文件已被其他程序修改')
})

it('进入编辑时，正在进行的文件刷新不会悄悄更换草稿的保存版本', async () => {
  list.mockResolvedValue(notesFolder)
  const original = { path: 'D:/notes/a.md', version: '1', markdown: '# 原始正文' }
  let resolveExternal!: (value: typeof original) => void
  const external = new Promise<typeof original>(resolve => { resolveExternal = resolve })
  read.mockImplementation((_path: string, knownVersion?: string) => knownVersion ? external : Promise.resolve(original))
  write.mockRejectedValue('文件已被外部修改，请刷新后重试')
  const host = await renderPage()
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(read).toHaveBeenCalledWith(original.path, '1')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑文档"]')!.click())
  await act(async () => resolveExternal({ ...original, version: '2', markdown: '# 外部修改' }))
  await enterSource(host)
  await act(async () => typeDraft(host, '# 我的修改'))
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })) })
  expect(write).toHaveBeenCalledWith(original.path, '# 我的修改', '1')
  expect(host.textContent).toContain('文件已被其他程序修改')
})

it('编辑中直接关窗：先写回原文件再销毁窗口', async () => {
  list.mockResolvedValue(notesFolder)
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '# 原始正文' })
  write.mockImplementation(async (path: string, markdown: string) => ({ path, version: '2', markdown }))
  const host = await renderPage()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑文档"]')!.click())
  await enterSource(host)
  await act(async () => typeDraft(host, '# 关窗前的修改'))
  const event = { preventDefault: vi.fn() }
  await act(async () => closeHandler.current!(event))
  expect(event.preventDefault).toHaveBeenCalled()
  expect(write).toHaveBeenCalledWith('D:/notes/a.md', '# 关窗前的修改', '1')
  expect(win.destroy).toHaveBeenCalled()
})

it('关窗时保存冲突：窗口留在原地显示冲突处理', async () => {
  list.mockResolvedValue(notesFolder)
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '# 原始正文' })
  write.mockRejectedValue('文件已被外部修改，请刷新后重试')
  const host = await renderPage()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑文档"]')!.click())
  await enterSource(host)
  await act(async () => typeDraft(host, '# 未落盘的修改'))
  const event = { preventDefault: vi.fn() }
  await act(async () => closeHandler.current!(event))
  expect(event.preventDefault).toHaveBeenCalled()
  expect(win.destroy).not.toHaveBeenCalled()
  expect(host.textContent).toContain('文件已被其他程序修改')
})

it('阅读态关窗不拦截也不触发保存', async () => {
  list.mockResolvedValue(notesFolder)
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '# 原始正文' })
  await renderPage()
  const event = { preventDefault: vi.fn() }
  await act(async () => closeHandler.current!(event))
  expect(event.preventDefault).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  expect(win.destroy).not.toHaveBeenCalled()
})

it('本地非 Markdown 文档（如 TXT/HTML）同样开放阅读排版设置面板', async () => {
  HTMLElement.prototype.scrollTo = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  list.mockResolvedValue({ directory: 'D:/notes', parent: null, entries: [{ name: 'readme.txt', path: 'D:/notes/readme.txt', directory: false }] })
  read.mockResolvedValue({ path: 'D:/notes/readme.txt', version: '1', markdown: '纯文本第一行\n纯文本第二行' })
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  cleanup = () => { act(() => root.unmount()); host.remove() }
  await act(async () => root.render(<MemoryRouter initialEntries={['/local-markdown?file=D%3A%2Fnotes%2Freadme.txt']}><LocalMarkdownPage /></MemoryRouter>))
  const settingsBtn = host.querySelector<HTMLButtonElement>('[aria-label="阅读设置"]')
  const viewport = host.querySelector('.flow-body')!.closest('.overflow-y-auto')!
  Object.defineProperties(viewport, { scrollTop: { value: 150 }, scrollHeight: { value: 500 }, clientHeight: { value: 200 } })
  await act(async () => {
    viewport.dispatchEvent(new Event('scroll'))
    await new Promise(requestAnimationFrame)
  })
  expect(host.querySelector('[aria-label="阅读进度"]')?.getAttribute('aria-valuenow')).toBe('50')
  expect(settingsBtn).not.toBeNull()
  await act(async () => settingsBtn!.click())
  expect(document.querySelector('[role="dialog"][aria-label="排版设置"]')).not.toBeNull()
})

it('独立文档窗口支持直接在本页实时编辑 Markdown，并可用其他应用打开', async () => {
  isMainWindowMock.mockReturnValue(false)
  list.mockResolvedValue(notesFolder)
  read.mockResolvedValue({ path: 'D:/notes/a.md', version: '1', markdown: '# 原始正文' })
  write.mockImplementation(async (path: string, markdown: string) => ({ path, version: '2', markdown }))
  openWith.mockResolvedValue(undefined)
  const host = await renderPage()

  const editBtn = host.querySelector<HTMLButtonElement>('[aria-label="编辑文档"]')
  const openWithBtn = host.querySelector<HTMLButtonElement>('[aria-label="用其他应用编辑"]')
  expect(editBtn).not.toBeNull()
  expect(openWithBtn).not.toBeNull()

  await act(async () => editBtn!.click())
  await enterSource(host)
  await act(async () => typeDraft(host, '# 独立窗口实时修改'))
  await act(async () => openWithBtn!.click())
  expect(write).toHaveBeenCalledWith('D:/notes/a.md', '# 独立窗口实时修改', '1')
  expect(openWith).toHaveBeenCalledWith('D:/notes/a.md')
})
