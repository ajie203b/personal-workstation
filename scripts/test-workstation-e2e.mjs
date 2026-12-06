import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'
import { readFile } from 'node:fs/promises'

const baseUrl = process.env.WORKSTATION_TEST_URL ?? 'http://127.0.0.1:5180/'
const browserPath = process.env.WORKSTATION_CHROMIUM_PATH
  ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync)
const server = process.env.WORKSTATION_TEST_URL ? undefined : spawn(
  process.execPath, [
    'node_modules/vite/bin/vite.js', ...(process.env.WORKSTATION_TEST_BUILD ? ['preview'] : []),
    '--host', '127.0.0.1', '--port', '5180', '--strictPort',
  ],
  { stdio: 'inherit', windowsHide: true },
)
let browser
const route = path => new URL(`#${path}`, baseUrl).href

async function openPage(options) {
  const context = await browser.newContext(options)
  await context.addInitScript(() => localStorage.setItem('ws-onboarded-v2', '1'))
  return context.newPage()
}

try {
  for (let attempt = 0; ; attempt++) {
    if (await fetch(baseUrl).then(response => response.ok).catch(() => false)) break
    if (attempt === 50 || (server && server.exitCode !== null)) throw new Error(`无法访问测试服务 ${baseUrl}`)
    await delay(200)
  }
  browser = await chromium.launch({ headless: true, executablePath: browserPath })
  const mobile = await openPage({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true })
  await mobile.goto(route('/tasks?tier=today'))
  await mobile.getByRole('button', { name: '添加任务', exact: true }).tap()
  const add = mobile.getByRole('dialog', { name: '添加任务', exact: true })
  await add.locator('textarea').fill('小屏排期回归')
  await add.getByRole('button', { name: '时间设置', exact: true }).tap()
  await add.getByRole('button', { name: '开始时间日期', exact: true }).tap()
  await add.getByRole('button', { name: '今天', exact: true }).tap()
  await add.getByRole('button', { name: '开始时间', exact: true }).tap()
  await add.getByRole('button', { name: '09:00', exact: true }).tap()
  await add.getByRole('button', { name: '截止时间日期', exact: true }).tap()
  await add.getByRole('button', { name: '今天', exact: true }).tap()
  await add.getByRole('button', { name: '截止时间', exact: true }).tap()
  await add.getByRole('button', { name: '18:00', exact: true }).tap()
  await add.getByRole('button', { name: '添加任务', exact: true }).tap()
  await add.waitFor({ state: 'hidden' })
  await mobile.getByText('小屏排期回归', { exact: true }).tap()
  const detail = mobile.getByRole('dialog', { name: '编辑任务' })
  await detail.getByRole('button', { name: '设置开始时间与截止时间', exact: true }).tap()
  await detail.getByRole('button', { name: '开始时间 09:00', exact: true }).tap()
  await detail.getByRole('button', { name: '12:00', exact: true }).tap()
  await detail.getByRole('button', { name: '截止时间 18:00', exact: true }).tap()
  await detail.getByRole('button', { name: '20:00', exact: true }).tap()
  await detail.getByRole('button', { name: '开始时间 12:00', exact: true }).waitFor()
  await detail.getByRole('button', { name: '截止时间 20:00', exact: true }).waitFor()
  await detail.getByRole('button', { name: '确认修改', exact: true }).tap()
  await mobile.reload()
  await mobile.getByText('今天 20:00', { exact: true }).waitFor()
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 360)
  console.log('通过：360px 触屏任务创建、排期编辑及重载')

  const tierRail = mobile.getByRole('group', { name: '切换清单' })
  const viewMenu = mobile.getByRole('button', { name: '视图切换' })
  await tierRail.waitFor()
  const [railRect, viewRect] = await Promise.all([tierRail.boundingBox(), viewMenu.boundingBox()])
  assert.equal(railRect.y, viewRect.y)
  await viewMenu.tap()
  await mobile.getByRole('menuitemradio', { name: '看板' }).tap()
  await mobile.waitForURL(/view=board/)
  await tierRail.waitFor({ state: 'hidden' })
  await viewMenu.tap()
  await mobile.getByRole('menuitemradio', { name: '列表' }).tap()
  await tierRail.getByRole('button', { name: /日志/ }).tap()
  await mobile.waitForURL(/tier=logbook/)
  console.log('通过：360px 任务工具栏单行、切换非列表视图收起清单胶囊')

  await mobile.goto(route('/today'))
  const focusPanel = mobile.locator('#focus-controls')
  const focusExpand = mobile.getByRole('button', { name: '展开专注设置' })
  await focusExpand.waitFor()
  await focusPanel.waitFor({ state: 'hidden' })
  await focusExpand.tap()
  await focusPanel.waitFor()
  await mobile.getByRole('button', { name: '收起专注设置' }).tap()
  await mobile.getByRole('button', { name: '专注时长快选' }).tap()
  await mobile.getByRole('menuitemradio', { name: '15分' }).tap()
  assert.match(await mobile.getByRole('button', { name: '专注时长快选' }).textContent(), /15:00/)
  await mobile.getByRole('button', { name: '开始专注', exact: true }).tap()
  await focusPanel.getByRole('button', { name: '暂停' }).waitFor()
  console.log('通过：手机番茄钟待机折叠、选时、一键开始与展开')

  await mobile.setViewportSize({ width: 412, height: 850 })
  await mobile.goto(route('/stats'))
  const stat = mobile.locator('main').getByText('完成', { exact: true }).first()
  await stat.waitFor()
  assert.equal(await stat.evaluate(el => getComputedStyle(el.parentElement.parentElement.parentElement).gridTemplateColumns.split(' ').length), 2)
  await mobile.goto(route('/tools'))
  const rankingToggle = mobile.getByRole('button', { name: 'AI 模型智能排行榜' })
  await rankingToggle.waitFor()
  assert.equal(await mobile.locator('[data-pinned-leaderboard]').isVisible(), false)
  await rankingToggle.tap()
  await mobile.locator('[data-pinned-leaderboard]').waitFor()
  await mobile.goto(route('/tools/qrcode'))
  const qrHeader = mobile.locator('main header').filter({ has: mobile.locator('h1').filter({ hasText: /^二维码$/ }) })
  await qrHeader.waitFor({ state: 'attached' })
  assert.equal(await qrHeader.isVisible(), false)
  console.log('通过：412px 统计概览双列、工具榜单按需展开及二维码页内容上提')

  await mobile.route('https://source.example.test/**', request => request.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    contentType: 'text/html',
    body: Array.from({ length: 25 }, (_, i) => `<div class="entry"><a class="title" href="/read/${i + 1}">测试书目 ${i + 1}</a></div>`).join(''),
  }))
  await mobile.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('workstation')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('rssSources', 'readwrite')
      tx.oncomplete = () => { open.result.close(); resolve() }
      tx.onerror = () => { open.result.close(); reject(tx.error) }
      tx.objectStore('rssSources').put({
        id: 'mobile-test-source', name: '测试一个用于检查手机窄屏布局的长书源名称', url: 'https://source.example.test/', kind: 'rule', enabled: true,
        singleUrl: false, enableJs: false, allowInjectJs: false, compatStatus: 'full', createdAt: 1, updatedAt: 1,
        sortUrl: Array.from({ length: 41 }, (_, i) => `分类 ${i + 1}::/list/${i + 1}`).join('\n'),
        rules: { articles: '.entry', title: '.title@text', link: '.title@href', searchUrl: '/search?q={{key}}' },
        rawJson: JSON.stringify({ loginUi: [{ type: 'text', name: '线路' }] }),
      })
    }
  }))
  await mobile.setViewportSize({ width: 360, height: 780 })
  await mobile.goto(route('/tools/subscriptions/view/mobile-test-source'))
  const categoryRail = mobile.getByRole('group', { name: '书源分类' })
  await categoryRail.waitFor()
  await mobile.evaluate(() => {
    const style = document.documentElement.style
    style.setProperty('--safe-area-inset-top', '28px')
    style.setProperty('--safe-area-inset-bottom', '24px')
    style.setProperty('--safe-area-inset-left', '8px')
  })
  const sourceExit = await mobile.getByRole('button', { name: '退出小工具' }).boundingBox()
  assert.ok(sourceExit.y >= 28 && sourceExit.x >= 8)
  const railGeometry = await categoryRail.evaluate(el => ({
    height: el.getBoundingClientRect().height,
    scrollBottom: el.closest('.overflow-y-auto').getBoundingClientRect().bottom,
    viewportHeight: window.innerHeight,
    overflows: el.scrollWidth > el.clientWidth,
  }))
  assert.ok(railGeometry.height <= 44 && railGeometry.overflows)
  assert.ok(railGeometry.scrollBottom <= railGeometry.viewportHeight - 24)
  assert.ok((await mobile.getByRole('textbox', { name: '搜索此源' }).boundingBox()).width >= 180)
  await mobile.getByRole('button', { name: '源设置 / 切线路' }).tap()
  await mobile.getByRole('dialog').getByText('线路', { exact: true }).waitFor()
  await mobile.getByRole('dialog').getByRole('button', { name: '关闭' }).tap()
  await mobile.getByRole('button', { name: '全部 41 个分类' }).tap()
  await mobile.getByRole('textbox', { name: '筛选分类' }).fill('分类 41')
  await categoryRail.getByRole('button', { name: '分类 41', exact: true }).tap()
  await mobile.getByRole('button', { name: '收起分类' }).tap()
  assert.equal(await categoryRail.getByRole('button', { name: '分类 41', exact: true }).getAttribute('aria-pressed'), 'true')
  const lastSourceRow = mobile.getByText('测试书目 25', { exact: true })
  await lastSourceRow.scrollIntoViewIfNeeded()
  const lastSourceRowBox = await lastSourceRow.boundingBox()
  assert.ok(lastSourceRowBox.y + lastSourceRowBox.height <= railGeometry.viewportHeight - 24)
  await mobile.getByRole('button', { name: '退出小工具' }).tap()
  await mobile.waitForURL(/#\/tools(?:\?.*)?$/)
  console.log('通过：360px 书源长名称、关闭、底部安全区、切线路和分类筛选')

  const desktop = await openPage({ viewport: { width: 1440, height: 900 } })
  await desktop.goto(route('/today'))
  await desktop.locator('#focus-controls').waitFor()
  assert.equal(await desktop.getByRole('button', { name: '展开专注设置' }).isVisible(), false)
  await desktop.goto(route('/tasks'))
  await desktop.locator('#quick-add-input').waitFor()
  await desktop.keyboard.press('Shift+Slash')
  await desktop.getByRole('dialog', { name: '键盘快捷键' }).waitFor()
  await desktop.keyboard.press('Escape')
  await desktop.keyboard.press('Control+k')
  const search = desktop.getByPlaceholder(/搜索/)
  await search.fill('pdf 压缩')
  await desktop.getByText('压缩 PDF', { exact: true }).waitFor()
  await search.press('Enter')
  await desktop.waitForURL(/\/tools\/pdf\?tool=compress/)
  console.log('通过：问号快捷键与 PDF 压缩深链')

  await desktop.goto(route('/tasks?view=board'))
  const quick = desktop.getByRole('textbox', { name: '快速添加任务' })
  await quick.fill('今天13:00 看板移动回归')
  await quick.press('Enter')
  const item = desktop.getByText('看板移动回归', { exact: true })
  await item.waitFor()
  const target = desktop.getByRole('region', { name: '随时任务' })
  const from = await item.boundingBox()
  const to = await target.boundingBox()
  assert.ok(from && to)
  await desktop.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await desktop.mouse.down()
  await desktop.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 })
  await desktop.mouse.up()
  await target.getByText('看板移动回归', { exact: true }).waitFor()
  assert.equal(await target.getByText('今天 13:00', { exact: true }).count(), 0)
  console.log('通过：跨看板拖动普通任务并清除排期')

  await desktop.goto(route('/docs/new'))
  const editor = desktop.locator('.tiptap[contenteditable="true"]')
  await editor.click()
  await desktop.keyboard.type('1. First')
  await desktop.keyboard.press('Enter')
  await desktop.keyboard.type('Second')
  await desktop.keyboard.press('Enter')
  await desktop.keyboard.type('Third')
  const listItems = editor.locator('ol > li')
  assert.equal(await listItems.count(), 3)
  await listItems.nth(1).locator('p').click()
  await desktop.keyboard.press('End')
  for (let index = 0; index < 'Second'.length; index++) await desktop.keyboard.press('Shift+ArrowLeft')
  await desktop.waitForTimeout(50)
  await desktop.keyboard.press('Delete')
  assert.equal(await listItems.nth(1).textContent(), '')
  await desktop.keyboard.press('Backspace')
  assert.deepEqual(await listItems.allTextContents(), ['First', 'Third'])
  assert.equal(await editor.locator('ol').count(), 1)
  await desktop.keyboard.press('Control+s')
  await desktop.waitForURL(/\/docs\/edit\//)
  console.log('通过：Markdown 有序列表删除中间项后序号连续')

  await desktop.setViewportSize({ width: 360, height: 780 })
  await desktop.goto(route('/docs'))
  const card = desktop.locator('[data-draggable-doc] article').first()
  await card.waitFor()
  assert.equal(Math.round((await card.boundingBox()).height), 104)
  await desktop.getByRole('button', { name: '更多文档操作' }).click()
  await desktop.getByRole('menuitem', { name: /回收站/ }).waitFor()
  assert.equal(await desktop.getByRole('menuitem', { name: '设置', exact: true }).count(), 0)
  await desktop.keyboard.press('Escape')
  await card.getByRole('button', { name: /^阅读 / }).click()
  await desktop.locator('.md-body').getByText('First', { exact: true }).waitFor()
  await desktop.goto(route('/today'))
  await desktop.getByRole('region', { name: '最近阅读' }).locator('ul a').first().waitFor()
  await desktop.setViewportSize({ width: 1440, height: 900 })
  await desktop.goto(route('/docs'))
  await desktop.waitForFunction(() => document.querySelector('[data-draggable-doc] article')?.getBoundingClientRect().height === 144)
  console.log('通过：文档卡片切换 104px / 144px 行高、手机菜单去重及最近阅读入口')

  await mobile.goto(route('/tools/pdf'))
  await mobile.getByRole('button', { name: '全部工具', exact: true }).tap()
  await mobile.getByRole('menuitemradio', { name: '加密解密', exact: true }).tap()
  await mobile.getByRole('tab', { name: '加密解密', selected: true }).waitFor()
  await mobile.getByRole('button', { name: '全部工具', exact: true }).tap()
  await mobile.getByRole('menuitemradio', { name: '合并', exact: true }).tap()
  await mobile.getByText('至少添加两份 PDF 才能合并。').waitFor()
  assert.equal(await mobile.getByText('文件名', { exact: true }).count(), 0)
  assert.equal(await mobile.getByRole('button', { name: '合并并保存' }).count(), 0)
  assert.equal(await mobile.getByRole('button', { name: '进文档库' }).count(), 0)
  assert.equal(await mobile.getByRole('button', { name: '继续处理' }).count(), 0)

  await desktop.goto(route('/tools'))
  const directory = desktop.getByRole('region', { name: '小工具' })
  const pdf = await PDFDocument.create()
  pdf.addPage()
  const bytes = Array.from(await pdf.save())
  const transfer = await desktop.evaluateHandle(data => {
    const transfer = new DataTransfer()
    for (const name of ['第一份.pdf', '第二份.pdf']) {
      transfer.items.add(new File([new Uint8Array(data)], name, { type: 'application/pdf' }))
    }
    return transfer
  }, bytes)
  await directory.dispatchEvent('drop', { dataTransfer: transfer })
  await desktop.getByText('共 2 份文件 · 合计 2 页').waitFor()
  assert.equal(await desktop.getByRole('button', { name: '进文档库' }).count(), 0)
  const downloadPromise = desktop.waitForEvent('download')
  await desktop.getByRole('button', { name: '合并并保存', exact: true }).click()
  const result = await downloadPromise
  assert.match(result.suggestedFilename(), /\.pdf$/)
  const mergedFile = await PDFDocument.load(await readFile(await result.path()))
  assert.equal(mergedFile.getPageCount(), 2)
  const merged = desktop.getByRole('region', { name: '处理结果' })
  await merged.getByRole('button', { name: '进文档库' }).waitFor()
  await merged.getByRole('button', { name: '继续处理' }).click()
  await desktop.getByRole('menuitem', { name: '压缩 PDF' }).click()
  await desktop.getByRole('tab', { name: '压缩', selected: true }).waitFor()
  await desktop.getByText(result.suggestedFilename(), { exact: true }).waitFor()
  console.log('通过：手机 PDF 全部工具、合并空状态、拖入并合并、复用结果继续处理')

  const selectionDoc = await PDFDocument.create()
  const selectionPage = selectionDoc.addPage()
  selectionPage.drawText('Previous line to exclude.', { x: 40, y: 750, size: 15 })
  selectionPage.drawText('The encoder stores the selected phrase.', { x: 40, y: 720, size: 15 })
  await desktop.goto(route('/docs'))
  await desktop.locator('input[type="file"][multiple]').setInputFiles({
    name: '划词回归.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await selectionDoc.save()),
  })
  await desktop.getByText('划词回归', { exact: true }).click()
  const textLayerLine = desktop.locator('.textLayer span').filter({ hasText: /^The encoder stores the selected phrase\.$/ }).last()
  await textLayerLine.waitFor()
  await textLayerLine.evaluate(element => {
    const node = element.firstChild
    const selection = window.getSelection()
    const range = document.createRange()
    range.setStart(node, 'The enc'.length)
    range.setEnd(node, 'The encoder stores'.length)
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await desktop.getByRole('button', { name: '高亮-yellow', exact: true }).click()
  const readQuotes = () => desktop.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('workstation')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('annotations')
      const get = tx.objectStore('annotations').getAll()
      tx.oncomplete = () => {
        db.close()
        resolve(get.result.map(row => row.text))
      }
      tx.onerror = () => { db.close(); reject(tx.error) }
    }
  }))
  for (let attempt = 0; !(await readQuotes()).includes('oder stores') && attempt < 10; attempt++) await delay(100)
  await desktop.reload()
  assert.deepEqual(await readQuotes(), ['oder stores'])
  console.log('通过：PDF 从词中间开始划词后，只保存实际选区，刷新后仍一致')

  const jpgData = await desktop.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2048
    canvas.height = 1728
    const ctx = canvas.getContext('2d')
    const data = ctx.createImageData(canvas.width, canvas.height)
    let seed = 123456789
    for (let i = 0; i < data.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      data.data[i] = seed >>> 24
      data.data[i + 1] = seed >>> 16
      data.data[i + 2] = seed >>> 8
      data.data[i + 3] = 255
    }
    ctx.putImageData(data, 0, 0)
    return canvas.toDataURL('image/jpeg', 0.95).split(',')[1]
  })
  const scan = await PDFDocument.create()
  const image = await scan.embedJpg(Buffer.from(jpgData, 'base64'))
  const scanPage = scan.addPage()
  scanPage.drawImage(image, { x: 20, y: 100, width: 540, height: 460 })
  scanPage.drawText('Selectable text', { x: 20, y: 650 })
  const scanBytes = await scan.save()
  await desktop.goto(route('/tools/pdf?tool=compress'))
  await desktop.locator('input[type="file"]').setInputFiles({ name: '扫描件.pdf', mimeType: 'application/pdf', buffer: Buffer.from(scanBytes) })
  await desktop.getByRole('region', { name: '压缩前预览' }).waitFor()
  await desktop.getByText(/预估体积/).waitFor()
  await desktop.getByRole('radio', { name: '更小体积' }).click()
  await desktop.getByRole('button', { name: '开始压缩' }).click()
  const resultCard = desktop.getByRole('region', { name: '处理结果' })
  await resultCard.getByText(/压缩完成，节省/).waitFor()
  await resultCard.getByRole('button', { name: '预览首页' }).click()
  await resultCard.getByRole('img', { name: '处理前的 PDF 首页' }).waitFor()
  await resultCard.getByRole('img', { name: '处理后的 PDF 首页' }).waitFor()
  const compressedDownload = desktop.waitForEvent('download')
  await resultCard.getByRole('button', { name: '存到下载' }).click()
  const compressedBytes = await readFile(await (await compressedDownload).path())
  const compressed = await PDFDocument.load(compressedBytes)
  assert.equal(compressed.getPageCount(), 1)
  assert.ok(compressedBytes.length < scanBytes.length)
  const images = compressed.context.enumerateIndirectObjects().map(([, obj]) => obj)
    .filter(obj => obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'))
  assert.deepEqual(images.map(obj => obj.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber()), [1600])
  console.log('通过：PDF 高分辨率 JPEG 降采样、处理前后首页预览及文件下载')

  await desktop.goto(route('/tools/njust-report'))
  await desktop.getByRole('button', { name: '载入示例' }).click()
  await desktop.getByRole('button', { name: '预览排版' }).click()
  const reportPreview = desktop.getByRole('dialog', { name: 'Word 排版预览' })
  await reportPreview.getByText(/第 1 页 \/ 共 \d+ 页/).first().waitFor()
  console.log('通过：NJUST 示例报告的正文预览显示页码')

  await desktop.goto(route('/tasks'))
  const qa = desktop.getByRole('textbox', { name: '快速添加任务' })
  await qa.fill('明天14:00 交报告 P1 #工作')
  const hl = desktop.locator('[data-quickadd-highlight]')
  await hl.waitFor()
  assert.equal(await hl.locator('[data-token="date"]').textContent(), '明天')
  assert.equal(await hl.locator('[data-token="time"]').textContent(), '14:00')
  assert.equal(await hl.locator('[data-token="priority"]').textContent(), 'P1')
  assert.equal(await hl.locator('[data-token="tag"]').textContent(), '#工作')
  await qa.fill('')
  await desktop.locator('button[aria-label^="主题："]').click()
  await desktop.getByRole('menuitemradio', { name: '深色' }).click()
  await desktop.waitForFunction(() => document.documentElement.classList.contains('dark'))
  await desktop.locator('button[aria-label^="主题："]').click()
  await desktop.getByRole('menuitemradio', { name: '浅色' }).click()
  await desktop.waitForFunction(() => !document.documentElement.classList.contains('dark'))
  console.log('通过：QuickAdd 内联语法高亮与侧栏主题菜单深浅色切换')

  await desktop.goto(route('/tools/qrcode'))
  await desktop.getByPlaceholder(/要编码的文本/).fill('https://example.com/kairos')
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  await desktop.locator('input[type="file"][accept="image/*"]').first().setInputFiles({
    name: 'logo.png', mimeType: 'image/png', buffer: tinyPng,
  })
  const logoSizeSlider = desktop.getByRole('slider', { name: 'Logo 尺寸' })
  const logoMarginSlider = desktop.getByRole('slider', { name: 'Logo 描边留白' })
  await logoSizeSlider.waitFor()
  await logoMarginSlider.waitFor()
  await logoSizeSlider.fill('0.24')
  await logoMarginSlider.fill('10')
  await desktop.getByText('24%').waitFor()
  await desktop.getByText('10 px').waitFor()
  console.log('通过：二维码 Logo 上传及尺寸/描边留白滑杆调节')

  await desktop.goto(route('/settings?section=about'))
  await desktop.getByText('本机响应观测（Web Vitals）').waitFor()
  await desktop.getByText('最差 INP').waitFor()
  await desktop.getByText('首屏 LCP').waitFor()
  await desktop.getByText('布局抖动 CLS').waitFor()
  console.log('通过：关于页展示 Web Vitals（INP/LCP/CLS）本机观测卡')
} finally {
  await browser?.close()
  server?.kill()
}
