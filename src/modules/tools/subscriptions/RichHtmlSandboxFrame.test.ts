// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { buildSandboxedDocument } from './RichHtmlSandboxFrame'

it('生成可执行的导航与请求桥，并以正文地址解析相对视频和附件', () => {
  const html = buildSandboxedDocument('<video src="../movie.mp4"></video><a download href="file.zip">下载</a>', 'https://demo.example/posts/1')
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const script = doc.querySelector('script[data-kairos-bridge]')?.textContent
  expect(script).toBeTruthy()
  expect(() => new Function(script!)).not.toThrow()
  expect(doc.querySelector('video')?.getAttribute('src')).toBe('https://demo.example/movie.mp4')
  expect(doc.querySelector('a[download]')?.getAttribute('href')).toBe('https://demo.example/posts/file.zip')
})
