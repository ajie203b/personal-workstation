// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { buildReport } from './buildDocx'
import { parseDocxSource } from './parseSource'

vi.mock('mammoth', async importOriginal => {
  const mammoth = await importOriginal<typeof import('mammoth')>()
  return {
    ...mammoth,
    convertToHtml: ({ arrayBuffer }: { arrayBuffer: ArrayBuffer }, options: Parameters<typeof mammoth.convertToHtml>[1]) =>
      mammoth.convertToHtml({ buffer: Buffer.from(arrayBuffer) }, options),
  }
})

it('将 DOCX 的 Word 原生分式读入并保持原生公式结构', async () => {
  const meta = {
    course: '', reportType: '', title: '公式回归', name: '', studentId: '',
    college: '', major: '', teacher: '', date: '', score: '',
  }
  const options = { cover: false, reviewBox: false, headerFooter: false, autoNumberHeadings: false }
  const { blob } = await buildReport({
    meta, options, blocks: [{ type: 'paragraph', inlines: [
      { type: 'text', text: '结果是 ' }, { type: 'math', latex: '\\frac{1}{2}' }, { type: 'text', text: '。' },
    ] }],
  })
  const input = await parseDocxSource(await blob.arrayBuffer())
  expect(input.stats.formulas).toBe(1)
  expect(input.blocks).toEqual(expect.arrayContaining([expect.objectContaining({
    inlines: expect.arrayContaining([expect.objectContaining({ type: 'math', omml: expect.stringContaining('<m:f>') })]),
  })]))
  const output = await buildReport({ meta, options, blocks: input.blocks })
  const zip = await JSZip.loadAsync(await output.blob.arrayBuffer())
  const xml = await zip.file('word/document.xml')!.async('string')
  expect(xml).toContain('<m:f>')
  expect(xml).not.toContain('KAIROSEQUATION')
})
