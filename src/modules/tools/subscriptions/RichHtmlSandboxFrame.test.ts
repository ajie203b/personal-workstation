// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { buildSandboxedDocument } from './RichHtmlSandboxFrame'

it('生成可执行的导航、fetch/XHR 与存储垫片桥，并内联本地 HLS 与样式表以绕过无同源沙箱 blob 分区隔离', () => {
  const html = buildSandboxedDocument(
    '<base href="https://evil.example/"><link rel="stylesheet" href="/app.css"><script src="https://cdn.example/hls.min.js"></script><video src="../movie.mp4"></video><a download href="file.zip">下载</a>',
    'https://demo.example/posts/1',
    {
      hlsSource: 'window.Hls = function(c) { this.cfg = c; }; window.Hls.isSupported = () => true;',
      inlinedStyles: new Map([['https://demo.example/app.css', 'body { color: red; }']]),
    },
  )
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.querySelector('base')).toBeNull()
  const script = doc.querySelector('script[data-kairos-bridge]')?.textContent
  expect(script).toBeTruthy()
  expect(() => new Function(script!)).not.toThrow()
  const hlsInline = doc.querySelector('script[data-kairos-hls]')?.textContent
  expect(hlsInline).toContain('window.Hls')
  expect(() => new Function(hlsInline!)).not.toThrow()
  const hlsPatch = doc.querySelector('script[data-kairos-hls-patch]')?.textContent
  expect(hlsPatch).toContain('enableWorker: false')
  expect(hlsPatch).toContain('enableSoftwareAES: true')
  expect(() => new Function(hlsPatch!)).not.toThrow()
  expect(doc.querySelector('style[data-kairos-inlined]')?.textContent).toContain('color: red')
  expect(doc.querySelector('video')?.getAttribute('src')).toBe('https://demo.example/movie.mp4')
  expect(doc.querySelector('a[download]')?.getAttribute('href')).toBe('https://demo.example/posts/file.zip')
  expect(script).toContain('extractDirectStreamFromPlayerUrl')
  expect(script).toContain('mountNativeVideoForIframe')
})
