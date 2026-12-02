// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { parseFlowDoc, splitTxtParagraphs } from './flowDoc'

describe('long TXT chapter index', () => {
  it('accepts punctuation and numbered chapter runs while skipping dates, lists and empty volume entries', async () => {
    const lines = ['内嵌目录', '第一卷 空表', '第二卷 空表', '第8章 内嵌索引', '',
      '第一卷 山海', '第1章 怎么可能！', '这一章的正文。', '2025 年初', '10. 一条普通列表项',
      '第2章 他是谁？', '下一章的正文。', 'Chapter 3 Really?', '英文标题后的正文。']
    const flow = await parseFlowDoc('txt', new Blob([lines.join('\n')]))
    expect(flow.toc?.map((item) => item.title)).toEqual(['正文', '第一卷 山海', '第1章 怎么可能！', '第2章 他是谁？', 'Chapter 3 Really?'])

    const numeric = Array.from({ length: 10 }, (_, i) => (i + 1) + '. 章节标题\n\n接下来是这一章的正文。').join('\n\n')
    const numbered = await parseFlowDoc('txt', new Blob([numeric]))
    expect(numbered.toc?.map((item) => item.title)).toEqual(Array.from({ length: 10 }, (_, i) => (i + 1) + '. 章节标题'))
  })

  it('indexes 1,800 mixed Chinese chapters and retains the volume and preamble', async () => {
    const chapters = Array.from({ length: 1800 }, (_, i) => `第${i + 1}章 雨夜\r\n\u3000\u3000这是第 ${i + 1} 章的正文。\r\n`)
    const raw = `书名\r\n第一卷 山海\r\n${chapters.join('')}`
    const flow = await parseFlowDoc('txt', new Blob([raw]))
    expect(flow.toc).toHaveLength(1802)
    expect(flow.toc?.slice(0, 3).map(({ level, title, anchor }) => [level, title, anchor])).toEqual([
      [0, '正文', 'f0'], [0, '第一卷 山海', 'f1'], [1, '第1章 雨夜', 'f2'],
    ])
    expect(flow.segments.at(-1)?.html).toContain('这是第 1800 章的正文。')
    expect(flow.text === raw.replace(/\r\n/g, '\n')).toBe(true)
  })

  it('subdivides oversized sections and preserves long unbroken lines and markup as text', async () => {
    const raw = '<em>' + '长'.repeat(20_000) + '</em>'
    const flow = await parseFlowDoc('txt', new Blob([raw]))
    expect(flow.segments.length).toBeGreaterThan(2)
    expect(flow.segments.map((segment) => segment.text).join('')).toBe(raw)
    expect(flow.segments.every((segment) => segment.text.length <= 8000)).toBe(true)
    expect(flow.segments.slice(1).every((segment) => segment.continuation)).toBe(true)
    expect(flow.segments[0].html).toContain('&lt;em&gt;')
    expect(flow.segments[0].html).not.toContain('<em>')
  })
})

// jsdom has no MathMLElement/CSSStyleDeclaration; real Chromium provides both.
beforeAll(() => {
  Object.defineProperty(Element.prototype, 'style', {
    configurable: true,
    get() { return document.createElement('span').style },
  })
})
afterAll(() => { delete (Element.prototype as unknown as { style?: unknown }).style })

/**
 * 「恶意文档输入」回归：EPUB 的章节 HTML 来自外部文件，
 * 之前 `onerror` 会被原样保留，插进 DOM 就执行。
 * 现在解析阶段统一过 sanitizeHtml，等于在数据入口就断掉。
 */
async function makeEpub(chapterHtml: string): Promise<Blob> {
  const zip = new JSZip()
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container><rootfiles>'
    + '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
    + '</rootfiles></container>',
  )
  zip.file(
    'OEBPS/content.opf',
    '<?xml version="1.0"?><package><manifest>'
    + '<item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>'
    + '</manifest><spine><itemref idref="c1"/></spine></package>',
  )
  zip.file('OEBPS/chapter1.xhtml', chapterHtml)
  const buf = await zip.generateAsync({ type: 'arraybuffer' })
  return new Blob([buf], { type: 'application/epub+zip' })
}

describe('parseFlowDoc(epub) 清洗', () => {
  it('resolves a fragment-only EPUB navigation link when the navigation file is also in the spine', async () => {
    const zip = new JSZip()
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')
    zip.file('book.opf', '<package><manifest><item properties="nav" id="nav" href="nav.xhtml"/></manifest>'
      + '<spine><itemref idref="nav"/></spine></package>')
    zip.file('nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body id="intro">'
      + '<nav epub:type="toc"><ol><li><a href="#intro">卷首</a></li></ol></nav>'
      + '<a id="empty"/><h2 xml:id="heading">卷首</h2><p>正文</p></body></html>')
    const flow = await parseFlowDoc('epub', new Blob([await zip.generateAsync({ type: 'arraybuffer' })]))
    expect(flow.toc).toMatchObject([{ title: '卷首', segIdx: 0, fragment: 'intro' }])
    expect(flow.segments[0].startFragment).toBe('intro')
    const chapter = new DOMParser().parseFromString(flow.segments[0].html, 'text/html')
    expect(chapter.getElementById('heading')?.textContent).toBe('卷首')
    flow.dispose?.()
  })

  it('keeps EPUB 3 navigation hierarchy and loads distant spine entries only when requested', async () => {
    const zip = new JSZip()
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="book/content.opf"/></rootfiles></container>')
    const names = Array.from({ length: 12 }, (_, i) => 'chapter' + i)
    zip.file('book/content.opf', "<package><manifest><item properties='nav' href='toc.xhtml' id='nav'/>" +
      names.map((name) => "<item href='text/" + name + ".xhtml' id='" + name + "'/>").join('') +
      '</manifest><spine>' + names.map((name) => "<itemref idref='" + name + "'/>").join('') + '</spine></package>')
    zip.file('book/toc.xhtml', '<nav epub:type="toc"><ol><li><a href="text/chapter0.xhtml">第一卷</a>'
      + '<ol><li><a href="text/chapter11.xhtml#%E7%AB%A0">远处的章节</a></li></ol></li></ol></nav>')
    for (const name of names) zip.file('book/text/' + name + '.xhtml', '<h2 id="章">' + name + '</h2><p>正文内容</p>')
    const flow = await parseFlowDoc('epub', new Blob([await zip.generateAsync({ type: 'arraybuffer' })]))
    expect(flow.segments).toHaveLength(12)
    expect(flow.toc).toMatchObject([
      { title: '第一卷', level: 0, anchor: 'f0', segIdx: 0 },
      { title: '远处的章节', level: 1, segIdx: 11, fragment: '章' },
    ])
    expect(flow.segments[11].html).toBe('')
    expect((await flow.segments[11].load?.())?.html).toContain('chapter11')
    flow.dispose?.()
  })

  it('reads nested EPUB 2 NCX points when an EPUB 3 navigation document is absent', async () => {
    const zip = new JSZip()
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')
    zip.file('book.opf', '<package><manifest><item id="n" href="toc.ncx"/><item id="c" href="text.xhtml"/>'
      + '</manifest><spine toc="n"><itemref idref="c"/></spine></package>')
    zip.file('toc.ncx', '<ncx><navMap><navPoint><navLabel><text>卷首</text></navLabel><content src="text.xhtml"/>'
      + '<navPoint><navLabel><text>小节</text></navLabel><content src="text.xhtml#part"/></navPoint></navPoint></navMap></ncx>')
    zip.file('text.xhtml', '<h2 id="part">小节</h2><p>正文内容</p>')
    const flow = await parseFlowDoc('epub', new Blob([await zip.generateAsync({ type: 'arraybuffer' })]))
    expect(flow.toc).toMatchObject([
      { title: '卷首', level: 0, segIdx: 0 }, { title: '小节', level: 1, segIdx: 0, fragment: 'part' },
    ])
    flow.dispose?.()
  })

  it('keeps a self-closing XHTML anchor empty without absorbing the following text', async () => {
    const blob = await makeEpub(
      '<html xmlns="http://www.w3.org/1999/xhtml"><body>'
      + '<a id="chapter-start"/><p>章节正文。</p>'
      + '<p>参见<a href="https://example.test/note">注释</a>。</p>'
      + '</body></html>',
    )
    const flow = await parseFlowDoc('epub', blob)
    const rendered = new DOMParser().parseFromString(flow.segments[0].html, 'text/html')

    expect(rendered.querySelector('#chapter-start')?.textContent).toBe('')
    expect(Array.from(rendered.body.children, (element) => element.localName)).toEqual(['a', 'p', 'p'])
    expect(rendered.querySelector('a[href="https://example.test/note"]')?.textContent).toBe('注释')
    expect(flow.text).toContain('章节正文。')
  })

  it('章节里的 script 与 onerror 不会进入渲染 HTML', async () => {
    const blob = await makeEpub(
      '<html><body><h1>第一章</h1>'
      + '<p>正常正文内容。</p>'
      + '<img src="https://evil.test/x.png" onerror="globalThis.__pwned = 1">'
      + '<script>globalThis.__pwned = 2</script>'
      + '<a href="javascript:alert(1)">点我</a>'
      + '</body></html>',
    )
    const doc = await parseFlowDoc('epub', blob)
    expect(doc.segments).toHaveLength(1)
    const html = doc.segments[0].html
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('<script')
    expect(html).not.toMatch(/javascript:/i)
    expect(html).toContain('正常正文内容')
    // 纯文本索引不受影响
    expect(doc.text).toContain('正常正文内容')
  })

  it('normalizes fixed-width EPUB tables and single-newline Chinese TXT paragraphs', async () => {
    const blob = await makeEpub(
      '<html><body>'
      + '<div style="width: 640px"><table width="600" style="width: 600px">'
      + '<colgroup><col style="width: 150px"><col style="width: 450px"></colgroup>'
      + '<tr><td style="width: 150px">A</td><td style="width: 450px">B</td></tr></table></div>'
      + '</body></html>',
    )
    const epub = await parseFlowDoc('epub', blob)
    const parsed = new DOMParser().parseFromString(epub.segments[0].html, 'text/html')
    expect(parsed.querySelector('div')?.style.width).toBe('')
    expect(parsed.querySelector('table')?.style.width).toBe('')
    expect(Array.from(parsed.querySelectorAll('col')).map((c) => c.style.width)).toEqual(['25%', '75%'])

    const chineseNovel = '　　第一章 楔子\n　　这是第一段很长的中文小说正文内容。\n　　这是第二段紧接着单换行的正文内容。\n　　这是第三段正文。'
    expect(splitTxtParagraphs(chineseNovel)).toHaveLength(4)

    const poemWithBlankLines = '床前明月光\n疑是地上霜\n\n举头望明月\n低头思故乡'
    expect(splitTxtParagraphs(poemWithBlankLines)).toEqual([
      '床前明月光\n疑是地上霜',
      '举头望明月\n低头思故乡',
    ])
  })
})

async function makeDocx(body: string): Promise<Blob> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>')
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')
  zip.file('word/styles.xml', '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="ColorBold"><w:name w:val="ColorBold"/><w:rPr><w:b/><w:color w:val="0070C0"/><w:shd w:fill="E2F0D9"/></w:rPr></w:style></w:styles>')
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`)
  return new Blob([await zip.generateAsync({ type: 'arraybuffer' })])
}

describe('Word formatting and equations', () => {
  it('preserves all Word blocks while splitting a long section into bounded segments', async () => {
    const paragraphs = Array.from({ length: 321 }, (_, i) => '<w:p><w:r><w:t>段落 ' + i + '。</w:t></w:r></w:p>')
    const flow = await parseFlowDoc('docx', await makeDocx(paragraphs.join('')))
    expect(flow.segments).toHaveLength(9)
    const rendered = new DOMParser().parseFromString(flow.segments.map((item) => item.html).join(''), 'text/html')
    expect(Array.from(rendered.querySelectorAll('.word-content article > p'), (part) => part.textContent))
      .toEqual(Array.from({ length: 321 }, (_, i) => '段落 ' + i + '。'))
  })

  it('preserves direct formatting, named character styles, paragraph and table shading', async () => {
    const doc = await parseFlowDoc('docx', await makeDocx(
      '<w:p><w:pPr><w:shd w:fill="FCE4D6"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="C00000"/><w:highlight w:val="yellow"/></w:rPr><w:t>直接格式</w:t></w:r>'
      + '<w:r><w:rPr><w:rStyle w:val="ColorBold"/></w:rPr><w:t>继承样式</w:t></w:r></w:p>'
      + '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:fill="D9E2F3"/></w:tcPr><w:p><w:r><w:t>单元格底纹</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    ))
    const rendered = new DOMParser().parseFromString(doc.segments[0].html, 'text/html')
    const direct = Array.from(rendered.querySelectorAll('span')).find((el) => el.textContent === '直接格式')!
    const inherited = Array.from(rendered.querySelectorAll('span')).find((el) => el.textContent === '继承样式')!
    expect(direct?.style.fontWeight).toBe('bold')
    expect(direct?.style.color).toBe('rgb(192, 0, 0)')
    expect(direct?.style.backgroundColor).toBe('yellow')
    const host = document.createElement('div')
    const style = document.createElement('style')
    style.textContent = doc.styles ?? ''
    host.appendChild(style)
    host.insertAdjacentHTML('beforeend', doc.segments[0].html)
    document.body.appendChild(host)
    try {
      const named = host.querySelector(`.${inherited.className}`)!
      expect(getComputedStyle(named).fontWeight).toBe('700')
      expect(getComputedStyle(named).color).toBe('rgb(0, 112, 192)')
      expect(getComputedStyle(named).backgroundColor).toBe('rgb(226, 240, 217)')
    } finally { host.remove() }
    expect(rendered.querySelector('p')?.style.backgroundColor).toBe('rgb(252, 228, 214)')
    expect(rendered.querySelector('td')?.style.backgroundColor).toBe('rgb(217, 226, 243)')
    expect(doc.text).toContain('直接格式')
    expect(doc.segments[0].html).not.toContain('<style')
  })

  it('keeps native Word fractions and superscripts, including a formula-only document', async () => {
    const doc = await parseFlowDoc('docx', await makeDocx('<w:p><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath></w:p>'))
    const rendered = new DOMParser().parseFromString(doc.segments[0].html, 'text/html')
    expect(rendered.querySelector('math mfrac')).not.toBeNull()
    expect(rendered.querySelector('math msup')).not.toBeNull()
    expect(doc.text).toContain('a')
    expect(doc.text).toContain('x')
  })

  it('renders combined scripts, default parentheses and square roots without dropping the document', async () => {
    const doc = await parseFlowDoc('docx', await makeDocx('<w:p><m:oMath>'
      + '<m:d><m:e><m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSubSup></m:e></m:d>'
      + '<m:rad><m:deg/><m:e><m:r><m:t>y</m:t></m:r></m:e></m:rad>'
      + '</m:oMath></w:p>'))
    const rendered = new DOMParser().parseFromString(doc.segments[0].html, 'text/html')
    expect(Array.from(rendered.querySelector('math msubsup')!.children).map((element) => element.textContent)).toEqual(['x', 'i', '2'])
    expect(rendered.querySelector('math msqrt')).not.toBeNull()
    expect(doc.text).toContain('i')
    expect(doc.text).toContain('y')
  })

  it('renders an integral with one limit and prefix scripts with an omitted slot', async () => {
    const doc = await parseFlowDoc('docx', await makeDocx('<w:p><m:oMath>'
      + '<m:nary><m:naryPr><m:chr m:val="∫"/></m:naryPr><m:sub><m:r><m:t>0</m:t></m:r></m:sub><m:e><m:r><m:t>x</m:t></m:r></m:e></m:nary>'
      + '<m:sPre><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:e><m:r><m:t>A</m:t></m:r></m:e></m:sPre>'
      + '</m:oMath></w:p>'))
    expect(doc.text).toContain('∫')
    expect(doc.text).toContain('i')
    expect(doc.text).toContain('A')
    expect(doc.segments[0].html).toContain('<munderover>')
  })
})
