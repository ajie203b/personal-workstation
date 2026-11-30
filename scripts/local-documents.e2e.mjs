import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { Document, Packer, Paragraph } from 'docx'
import { mkdirSync } from 'node:fs'

// Start npm run dev -- --host 127.0.0.1 --port 5174 before running this check.
mkdirSync('testdata-sample.docs', { recursive: true })
const pdf = await PDFDocument.create()
for (let page = 1; page <= 66; page++) pdf.addPage([720, 540]).drawText(`Slide ${page}`)
const word = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('本地 Word 文件预览')] }] }))
const fixture = {
  'D:/notes/a.md': { markdown: Array.from({ length: 65 }, (_, i) => `## 章节 ${i + 1}\n\n${i === 29 ? '[打开说明](说明.txt) · [打开 PDF](<课件/第2章 示例.pdf>) · [p62–65](<课件/第2章 示例.pdf#page=62>) · [p61–66](<课件/第2章 示例.pdf#page=61>) · [打开网页](说明.html#target)' : '这是用于验证滚动定位的长文档内容。'.repeat(5)}`).join('\n\n'), version: '1' },
  'D:/notes/说明.txt': { markdown: '本地文本预览', version: '1' },
  'D:/notes/课件/第2章 示例.pdf': { markdown: '', base64: await pdf.saveAsBase64(), version: '1' },
  'D:/notes/示例.docx': { markdown: '', base64: word.toString('base64'), version: '1' },
  'D:/notes/说明.html': { markdown: '<h1>本地网页预览</h1><script>window.unsafePreview = true</script>' + '<p>安全显示</p>'.repeat(30) + '<h2 id="target">链接目标</h2>', version: '1' },
  'D:/小说/第2章.txt': { markdown: '本地章节', version: '1' },
  'D:/小说/第10章.md': { markdown: '# 第十章', version: '1' },
}
const browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
try {
  const context = await browser.newContext({ viewport: { width: 1200, height: 760 } })
  await context.addInitScript(files => {
    window.testNativeCalls = []
    const diskFile = path => JSON.parse(localStorage.getItem('test-disk:' + path)) ?? files[path]
    const callbacks = []
    const folder = path => {
      const directory = path.replace(/\/$/, '') || '/'
      const entries = Object.keys(files).filter(file => file.slice(0, file.lastIndexOf('/')) === directory)
        .map(path => ({ name: path.split('/').at(-1), path, directory: false }))
      if (directory === 'D:') entries.push({ name: '小说', path: 'D:/小说', directory: true })
      return { directory, entries, parent: directory === 'D:' ? null : 'D:/', canLink: directory === 'D:/小说', linked: localStorage.testLinked === directory }
    }
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'md-test' }, currentWebview: { label: 'md-test' } },
      transformCallback: cb => callbacks.push(cb) - 1,
      invoke: async (command, args) => {
        window.testNativeCalls.push({ command, args })
        if (command === 'plugin:event|listen' && args.event === 'kairos-open-original') {
          window.testReopen = payload => callbacks[args.handler]({ event: args.event, payload })
          return 1
        }
        if (command === 'local_markdown_read') {
          const doc = diskFile(args.path)
          if (!doc) throw new Error('路径不可访问')
          return args.knownVersion === doc.version ? null : { path: args.path, ...doc }
        }
        if (command === 'local_markdown_list') return folder(args.directory)
        if (command === 'local_markdown_navigate') return folder(args.target)
        if (command === 'local_markdown_linked_folders') return localStorage.testLinked ? [localStorage.testLinked] : []
        if (command === 'local_markdown_set_linked') {
          if (args.linked) localStorage.testLinked = args.directory
          else localStorage.removeItem('testLinked')
          return true
        }
        if (command === 'local_markdown_open_linked') {
          if (localStorage.testLinked !== args.directory) throw new Error('关联已解除')
          return folder(args.directory)
        }
        if (command === 'local_markdown_write') {
          const original = diskFile(args.path)
          if (args.expectedVersion && args.expectedVersion !== original.version) throw new Error('文件已被外部修改，请刷新后重试')
          const version = String(Number(original.version) + 1)
          localStorage.setItem('test-disk:' + args.path, JSON.stringify({ markdown: args.markdown, version }))
          return { path: args.path, markdown: args.markdown, version }
        }
        return 1
      },
    }
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
  }, fixture)
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('http://127.0.0.1:5174/#/local-markdown?file=D%3A%2Fnotes%2Fa.md')
  const heading = page.getByRole('heading', { name: '章节 30', exact: true })
  const edit = page.getByRole('button', { name: '编辑文档', exact: true })
  await heading.waitFor()
  await heading.evaluate(el => {
    const view = el.closest('.overflow-y-auto')
    view.scrollTop += el.getBoundingClientRect().top - view.getBoundingClientRect().top
  })
  const topGap = async () => heading.evaluate(el => el.getBoundingClientRect().top - el.closest('.overflow-y-auto').getBoundingClientRect().top)
  const originalGap = await topGap()
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="阅读进度"]')?.getAttribute('aria-valuenow')) > 0)
  await edit.click()
  await page.locator('.tiptap').waitFor()
  await page.waitForFunction(() => {
    const el = Array.from(document.querySelectorAll('.tiptap h2')).find(h => h.textContent === '章节 30')
    return el && Math.abs(el.getBoundingClientRect().top - el.closest('.overflow-y-auto').getBoundingClientRect().top) < 12
  })
  assert.equal(await page.locator('.tiptap[contenteditable="true"]').count(), 1)
  await page.getByRole('toolbar', { name: '文档编辑工具' }).getByRole('button', { name: '加粗' }).waitFor()
  await page.screenshot({ path: 'testdata-sample.docs/local-editor.png' })
  await page.getByRole('button', { name: '完成编辑', exact: true }).click()
  await page.waitForFunction(() => {
    const el = Array.from(document.querySelectorAll('.md-body h2')).find(h => h.textContent === '章节 30')
    return el && Math.abs(el.getBoundingClientRect().top - el.closest('.overflow-y-auto').getBoundingClientRect().top) < 12
  })
  assert(Math.abs(await topGap() - originalGap) < 12)
  await page.getByRole('link', { name: '打开说明', exact: true }).click()
  await page.getByText('本地文本预览', { exact: true }).waitFor()
  await edit.click()
  await page.getByRole('textbox', { name: '编辑文件原文' }).fill('写回文本')
  await page.getByRole('button', { name: '完成编辑', exact: true }).click()
  await page.getByText('写回文本', { exact: true }).waitFor()
  assert(await page.evaluate(() => window.testNativeCalls.some(x => x.command === 'local_markdown_write' && x.args.path === 'D:/notes/说明.txt' && x.args.markdown === '写回文本')))
  const back = page.getByRole('button', { name: '返回上一份文件', exact: true })
  await back.click()
  await heading.waitFor()
  await page.waitForFunction(() => {
    const el = Array.from(document.querySelectorAll('.md-body h2')).find(h => h.textContent === '章节 30')
    return el && Math.abs(el.getBoundingClientRect().top - el.closest('.overflow-y-auto').getBoundingClientRect().top) < 12
  })
  await page.getByRole('link', { name: '打开 PDF', exact: true }).click()
  await page.locator('[data-page="1"] canvas').first().waitFor().catch(async error => {
    console.error((await page.locator('body').innerText()).slice(0, 500), errors)
    throw error
  })
  await page.getByRole('button', { name: '用其他应用编辑' }).click()
  assert(await page.evaluate(() => window.testNativeCalls.some(x => x.command === 'local_document_open_with' && x.args.path === 'D:/notes/课件/第2章 示例.pdf')))
  await back.click()
  for (const [name, target] of [['p62–65', 62], ['p61–66', 61]]) {
    await page.getByRole('link', { name, exact: true }).click()
    await page.waitForFunction(n => {
      const slot = document.querySelector(`[data-page-slot="${n}"]`)
      const view = slot?.closest('.overflow-auto')
      if (!view || !slot.querySelector('canvas')) return false
      const gap = slot.getBoundingClientRect().top - view.getBoundingClientRect().top
      return Math.abs(gap - 12) < 2 && document.querySelector('[aria-label="跳转页码"]')?.value === String(n)
    }, target)
    await back.click()
  }
  await page.getByRole('link', { name: '打开网页', exact: true }).click()
  await page.getByRole('heading', { name: '本地网页预览' }).waitFor()
  await page.waitForFunction(() => {
    const target = document.getElementById('target')
    return target && target.getBoundingClientRect().bottom <= window.innerHeight
  })
  assert.equal(await page.evaluate(() => window.unsafePreview), undefined)
  await page.getByRole('button', { name: '示例.docx', exact: true }).click()
  await page.getByText('本地 Word 文件预览', { exact: true }).waitFor()
  await page.getByRole('button', { name: '上一级', exact: true }).click()
  await page.getByRole('button', { name: '小说', exact: true }).click()
  await page.getByText('本地 Word 文件预览', { exact: true }).waitFor()
  await page.getByRole('button', { name: '关联到文档工作站' }).click()
  const linked = page.getByRole('region', { name: '关联的本地文件夹' })
  await linked.getByRole('button', { name: '第2章.txt' }).waitFor()
  assert.deepEqual(await linked.getByRole('listitem').allTextContents(), ['第2章.txt', '第10章.md'])
  await page.reload()
  await linked.getByRole('button', { name: '第2章.txt' }).click()
  await page.getByText('本地章节', { exact: true }).waitFor()
  await edit.click()
  await page.getByRole('textbox', { name: '编辑文件原文' }).fill('从工作站写入同一章节')
  await page.getByRole('button', { name: '完成编辑' }).click()
  const explorer = await context.newPage()
  await explorer.goto('http://127.0.0.1:5174/#/local-markdown?file=D%3A%2F小说%2F第2章.txt')
  await explorer.getByText('从工作站写入同一章节', { exact: true }).waitFor()
  assert(await page.evaluate(() => window.testNativeCalls.some(call => call.command === 'local_markdown_write' && call.args.path === 'D:/小说/第2章.txt')))
  await edit.click()
  await explorer.getByRole('button', { name: '编辑文档' }).click()
  await explorer.getByRole('textbox', { name: '编辑文件原文' }).fill('从资源管理器窗口修改')
  await explorer.getByRole('button', { name: '完成编辑' }).click()
  await explorer.getByText('从资源管理器窗口修改', { exact: true }).waitFor()
  await page.getByRole('textbox', { name: '编辑文件原文' }).fill('旧版本上的草稿')
  await page.getByRole('button', { name: '完成编辑' }).click()
  await page.getByRole('button', { name: '重新加载外部版本' }).click()
  assert.equal(await page.getByRole('textbox', { name: '编辑文件原文' }).inputValue(), '从资源管理器窗口修改')
  await page.getByRole('button', { name: '完成编辑' }).click()
  await page.getByRole('button', { name: '返回文档工作站' }).click()
  await linked.getByRole('button', { name: '解除关联' }).click()
  await linked.waitFor({ state: 'detached' })
  await page.evaluate(() => window.testReopen('D:/notes/a.md'))
  await heading.waitFor()
  await explorer.reload()
  await explorer.getByText('从资源管理器窗口修改', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Local reading progress, linked folders, shared originals, navigation, editing and previews passed.')
} finally {
  await browser.close()
}
