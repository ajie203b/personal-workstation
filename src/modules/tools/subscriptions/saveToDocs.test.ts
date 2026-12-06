// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db/db'
import { parseVideoBlock } from '@/modules/docs/VideoMediaBlock'
import {
  buildImageGalleryMarkdown,
  buildMultiChapterEpub,
  buildNovelMarkdown,
  buildVideoDocMarkdown,
  ensureSourceArchiveFolder,
  extractMediaFromHtml,
  findExistingDocBySourceUrl,
  findMatchingSubscriptionSource,
  persistSavedDoc,
} from './saveToDocs'
import type { RssSource } from './types'

beforeEach(async () => {
  await db.delete()
  await db.open()
})

afterEach(async () => {
  await db.delete()
})

describe('saveToDocs 订阅源与文档工作站联动', () => {
  it('能从 HTML 中提取并去重图片与各类视频（MP4 / HLS / 嵌入式播放器）', () => {
    const html = `
      <article>
        <img data-original="/pic/1.jpg" alt="图一" />
        <img src="https://example.com/pic/1.jpg" alt="重复图" />
        <img src="data:image/png;base64,AAAA" alt="内嵌图" />
        <video poster="/poster.jpg" src="/v/clip.mp4">
          <source src="https://cdn.example.com/live/index.m3u8" type="application/vnd.apple.mpegurl" />
        </video>
        <iframe src="https://player.example.com/embed/123"></iframe>
        <a href="/files/bonus.webm">下载视频</a>
      </article>
    `
    const media = extractMediaFromHtml(html, 'https://example.com/post/42')
    expect(media.images.map((i) => i.src)).toEqual([
      'https://example.com/pic/1.jpg',
      'data:image/png;base64,AAAA',
    ])
    expect(media.videos).toEqual([
      { src: 'https://example.com/v/clip.mp4', poster: 'https://example.com/poster.jpg', kind: 'direct' },
      { src: 'https://cdn.example.com/live/index.m3u8', poster: 'https://example.com/poster.jpg', kind: 'hls' },
      { src: 'https://player.example.com/embed/123', poster: undefined, kind: 'embed' },
      { src: 'https://example.com/files/bonus.webm', poster: undefined, kind: 'direct' },
    ])
  })

  it('将多章节小说打包为合法 EPUB 3 与 Markdown 合集', async () => {
    const chapters = [
      { title: '第一章 初入江湖', contentHtml: '<p>风云起。</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="插图" />' },
      { title: '第二章 剑影重重', contentHtml: '<p>夜雨孤灯。</p>' },
    ]
    const epub = await buildMultiChapterEpub({
      title: '山河录',
      sourceUrl: 'https://book.example.com/1',
      sourceName: '知妖',
      capturedAt: 1_730_000_000_000,
      chapters,
    })
    const zip = await JSZip.loadAsync(epub)
    expect(await zip.file('mimetype')?.async('text')).toBe('application/epub+zip')
    const nav = await zip.file('OEBPS/nav.xhtml')?.async('text')
    expect(nav).toContain('第一章 初入江湖')
    expect(nav).toContain('第二章 剑影重重')
    expect(zip.file('OEBPS/ch-1.xhtml')).not.toBeNull()
    expect(zip.file('OEBPS/ch-2.xhtml')).not.toBeNull()
    expect(zip.file('OEBPS/images/img-1.png')).not.toBeNull()

    const md = buildNovelMarkdown({
      title: '山河录',
      sourceUrl: 'https://book.example.com/1',
      sourceName: '知妖',
      capturedAt: 1_730_000_000_000,
      chapters,
    })
    expect(md).toContain('# 山河录')
    expect(md).toContain('## 第一章 初入江湖')
    expect(md).toContain('## 第二章 剑影重重')
  })

  it('生成图集与视频文档，且 VideoMediaBlock 能安全解析视频配置并拒绝非法协议', async () => {
    const gallery = await buildImageGalleryMarkdown({
      title: '漫展返图',
      sourceUrl: 'https://cos.example.com/a/1',
      sourceName: '漫展资讯',
      referer: 'https://cos.example.com/a/1',
      capturedAt: 1_730_000_000_000,
      images: [{ src: 'data:image/png;base64,iVBORw0KGgo=', alt: '封面' }],
      embedOffline: true,
    })
    expect(gallery.ok).toBe(1)
    expect(gallery.markdown).toContain('![封面](data:image/png;base64,iVBORw0KGgo=)')

    const videoMd = await buildVideoDocMarkdown({
      title: '精彩剪辑',
      description: '一段精选视频',
      sourceUrl: 'https://v.example.com/watch/9',
      sourceId: 'src-v1',
      sourceName: '视频源',
      referer: 'https://v.example.com/watch/9',
      capturedAt: 1_730_000_000_000,
      videos: [{ src: 'https://cdn.example.com/video/play.m3u8', poster: 'data:image/png;base64,iVBORw0KGgo=', kind: 'hls' }],
    })
    expect(videoMd).toContain('```kairos-video')
    const jsonLine = videoMd.split('\n').find((line) => line.startsWith('{'))!
    const parsed = parseVideoBlock(jsonLine)
    expect(parsed).toMatchObject({
      src: 'https://cdn.example.com/video/play.m3u8',
      kind: 'hls',
      sourceId: 'src-v1',
      sourceName: '视频源',
    })
    expect(parseVideoBlock(JSON.stringify({ src: 'javascript:alert(1)', kind: 'direct' }))).toBeNull()
  })

  it('自动创建「源收藏 / 源名」目录、按 sourceUrl 去重更新并反向匹配原订阅源', async () => {
    const folderId = await ensureSourceArchiveFolder('中华典藏')
    const sameFolderId = await ensureSourceArchiveFolder('中华典藏')
    expect(sameFolderId).toBe(folderId)

    const folders = await db.folders.toArray()
    const root = folders.find((f) => f.name === '源收藏' && !f.parentId)
    const child = folders.find((f) => f.id === folderId)
    expect(root).toBeTruthy()
    expect(child?.parentId).toBe(root?.id)

    const first = await persistSavedDoc({
      title: '山海经选读',
      kind: 'md',
      markdown: '# 第一版',
      sourceUrl: 'https://www.diancang.xyz/shanhai/1',
      sourceName: '中华典藏',
      folderId,
      tags: ['源收藏', '中华典藏', '文章'],
    })
    expect(first.updated).toBe(false)
    expect(first.doc.folderId).toBe(folderId)
    expect(first.doc.tags).toEqual(['源收藏', '中华典藏', '文章'])

    const existing = await findExistingDocBySourceUrl('https://www.diancang.xyz/shanhai/1')
    expect(existing?.id).toBe(first.doc.id)

    const second = await persistSavedDoc({
      title: '山海经选读（修订）',
      kind: 'md',
      markdown: '# 第二版',
      sourceUrl: 'https://www.diancang.xyz/shanhai/1',
      sourceName: '中华典藏',
      folderId,
      tags: ['源收藏', '中华典藏', '文章'],
      updateExisting: existing,
    })
    expect(second.updated).toBe(true)
    expect(second.doc.id).toBe(first.doc.id)
    expect(second.doc.title).toBe('山海经选读（修订）')

    const sources: RssSource[] = [
      {
        id: 's1',
        name: '中华典藏',
        url: 'https://www.diancang.xyz/',
        enabled: true,
        kind: 'webview',
        singleUrl: true,
        enableJs: true,
        allowInjectJs: false,
        compatStatus: 'full',
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    expect(findMatchingSubscriptionSource('https://diancang.xyz/shanhai/1', sources)?.id).toBe('s1')
    expect(findMatchingSubscriptionSource('https://other.example.com/a', sources)).toBeUndefined()
  })

  it('深度识别懒加载高清图、背景图与脚本内嵌 HLS/MP4 视频（含 952 EPS 播放器、videoConfig、#video-player 与 data-inline-videos）', () => {
    const html = `
      <html>
        <head>
          <meta property="og:image" content="https://cdn.example.com/og-cover.jpg" />
          <script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://cdn.example.com/ld.mp4"}</script>
        </head>
        <body>
          <img src="/images/loading.gif" data-hi-res-src="/img/hd1.webp" alt="高清一" />
          <a href="/img/full2.jpg"><img src="/img/thumb2.jpg" alt="原图链接" /></a>
          <div class="cover" style="background-image:url('/img/bg3.png')"></div>
          <div id="video-player" data-src="https://cdn.example.com/hls/main.m3u8"></div>
          <div data-inline-videos='[{"src":"https://cdn.example.com/inline.mp4"}]'></div>
          <script id="ai-playback-data">{"episodes":["https://cdn.example.com/ai/ep1.m3u8"]}</script>
          <script>
            window.videoConfig = {"url":"https:\\/\\/cdn.example.com\\/vc\\/play.m3u8","img":"https://cdn.example.com/vc-poster.jpg"};
            var EPS = ["https://cdn.example.com/rich/ep1.m3u8", "https://cdn.example.com/rich/ep2.m3u8"];
          </script>
        </body>
      </html>
    `
    const media = extractMediaFromHtml(html, 'https://site.example.com/watch/1')
    expect(media.images.map((i) => i.src)).toEqual([
      'https://site.example.com/img/hd1.webp',
      'https://site.example.com/img/full2.jpg',
      'https://site.example.com/img/thumb2.jpg',
      'https://site.example.com/img/bg3.png',
    ])
    expect(media.images.some((i) => i.src.includes('loading.gif'))).toBe(false)

    const vidUrls = media.videos.map((v) => v.src)
    expect(vidUrls).toContain('https://cdn.example.com/hls/main.m3u8')
    expect(vidUrls).toContain('https://cdn.example.com/inline.mp4')
    expect(vidUrls).toContain('https://cdn.example.com/ai/ep1.m3u8')
    expect(vidUrls).toContain('https://cdn.example.com/ld.mp4')
    expect(vidUrls).toContain('https://cdn.example.com/vc/play.m3u8')
    expect(vidUrls).toContain('https://cdn.example.com/rich/ep1.m3u8')
    expect(vidUrls).toContain('https://cdn.example.com/rich/ep2.m3u8')
    const vcVid = media.videos.find((v) => v.src === 'https://cdn.example.com/vc/play.m3u8')
    expect(vcVid?.kind).toBe('hls')
    expect(vcVid?.poster).toBe('https://cdn.example.com/vc-poster.jpg')
  })
})
