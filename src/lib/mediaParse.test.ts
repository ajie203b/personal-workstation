// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  biliMediaFromData,
  buildCoverAsset,
  detectPlatform,
  douyinMediaFromItem,
  downloadAsset,
  downloadImagesAsZip,
  extractBiliRef,
  extractDouyinId,
  extractUrl,
  parseShareText,
  WEB_CORS_HINT,
} from './mediaParse'
import * as fileExport from './saveFile'
import JSZip from 'jszip'
import { BLOG_HTML } from '@/modules/tools/article/fixtures'

describe('公开帖子和媒体服务', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('识别 X、Telegram、YouTube 并排除相似域名和私有消息链接', () => {
    expect(detectPlatform('https://twitter.com/example/status/123')).toBe('x')
    expect(detectPlatform('https://t.me/s/example/123')).toBe('telegram')
    expect(detectPlatform('https://youtu.be/aqz-KE-bpKQ')).toBe('youtube')
    expect(detectPlatform('https://x.com.example.test/example/status/123')).toBeNull()
    expect(detectPlatform('https://t.me/c/123/456')).toBeNull()
  })

  it('按顺序提取 X 原图、MP4 动图和可落盘的 Markdown 正文', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toContain('cdn.syndication.twimg.com/tweet-result?id=123')
      return Response.json({
        id_str: '123',
        text: '第一段\n\n第二段',
        user: { name: '作者' },
        mediaDetails: [
          { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/photo?format=png&name=small' },
          { type: 'animated_gif', video_info: { variants: [
            { url: 'https://video.twimg.com/a.m3u8', content_type: 'application/x-mpegURL' },
            { url: 'https://video.twimg.com/a.mp4', content_type: 'video/mp4' },
          ] } },
        ],
      })
    })
    const result = await parseShareText('转发 twitter.com/example/status/123')
    expect(result).toMatchObject({ platform: 'x', author: '作者' })
    expect(result.assets.map(asset => asset.kind)).toEqual(['image', 'video', 'document'])
    expect(result.assets[0].url).toContain('name=orig')
    expect(result.assets[0].filename).toMatch(/\.png$/)
    expect(result.assets[1].label).toBe('动图（MP4）')
    const save = vi.spyOn(fileExport, 'saveBlob').mockResolvedValue('下载目录')
    await expect(downloadAsset(result.assets[2])).resolves.toBe('下载目录')
    const [blob, filename] = save.mock.calls[0]
    expect(filename).toMatch(/\.md$/)
    expect(new TextDecoder().decode(await blob.arrayBuffer())).toContain('第一段\n\n第二段')
  })

  it('从 Telegram 公开嵌入页读取指定帖子的图集、视频和格式化正文', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toBe('https://t.me/example/42?embed=1')
      return new Response(`<div class="tgme_widget_message" data-post="example/42">
        <div class="tgme_widget_message_owner_name">频道</div>
        <div class="tgme_widget_message_text">第一段<br><b>第二段</b></div>
        <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.telesco.pe/image.webp')"></a>
        <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.telesco.pe/other.jpg')"></a>
        <video class="tgme_widget_message_video" src="https://cdn4.telesco.pe/video.mp4"></video>
        <a class="tgme_widget_message_photo_wrap" style="background-image:url('javascript:alert(1)')"></a>
      </div>
      <div class="tgme_widget_message" data-post="example/43">
        <video src="https://cdn4.telesco.pe/unrelated.mp4"></video>
      </div>`)
    })
    const result = await parseShareText('https://t.me/s/example/42')
    expect(result.author).toBe('频道')
    expect(result.assets.map(a => a.kind)).toEqual(['image', 'image', 'video', 'document'])
    expect(result.assets[3].content).toContain('**第二段**')
  })

  it('通过配置的 Cobalt 接口解析 YouTube 并保留容器格式', async () => {
    const request = vi.fn(async () => Response.json({
      status: 'tunnel', filename: '视频标题.webm', url: 'https://cobalt.example.test/tunnel?id=42',
    }))
    vi.stubGlobal('fetch', request)
    const link = 'https://youtu.be/aqz-KE-bpKQ'
    await expect(parseShareText(link)).rejects.toThrow('Cobalt')
    expect(request).not.toHaveBeenCalled()
    const result = await parseShareText(link, { cobalt: { endpoint: 'https://cobalt.example.test', apiKey: 'test-key' } })
    expect(request).toHaveBeenCalledWith('https://cobalt.example.test/', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ Authorization: 'Api-Key test-key' }),
      redirect: 'error', credentials: 'omit',
      body: JSON.stringify({ url: link, downloadMode: 'auto', localProcessing: 'disabled' }),
    }))
    expect(result).toMatchObject({ platform: 'youtube', title: '视频标题', assets: [{ kind: 'video', filename: 'YouTube-视频标题.webm' }] })
  })

  it('识别作为图集成员分享的 Telegram 链接，保留同组图片', async () => {
    vi.stubGlobal('fetch', async () => new Response(`
      <div class="tgme_widget_message" data-post="example/41">
        <div class="tgme_widget_message_grouped_wrap">
          <a class="tgme_widget_message_photo_wrap" href="/example/41?single" style="background-image:url('https://cdn4.telesco.pe/1.jpg')"></a>
          <a class="tgme_widget_message_photo_wrap" href="/example/42?single" style="background-image:url('https://cdn4.telesco.pe/2.jpg')"></a>
        </div>
      </div>`))
    const result = await parseShareText('https://t.me/example/42?single')
    expect(result.assets.map(asset => asset.url)).toEqual([
      'https://cdn4.telesco.pe/1.jpg', 'https://cdn4.telesco.pe/2.jpg',
    ])
  })

  it('通过 Cobalt 补齐 X 的流式视频，同时保留公开正文和摘要提示', async () => {
    vi.stubGlobal('fetch', async (url: string) => url.includes('syndication.twimg.com')
      ? Response.json({
        id_str: '123', text: '摘要内容', note_tweet: { id: '123' },
        mediaDetails: [{ type: 'video', video_info: { variants: [{ url: 'https://video.twimg.com/a.m3u8' }] } }],
      })
      : Response.json({ status: 'tunnel', url: 'https://cobalt.example.test/tunnel?id=42', filename: '完整视频.mp4' }))
    const result = await parseShareText('https://x.com/example/status/123', { cobalt: { endpoint: 'https://cobalt.example.test' } })
    expect(result.assets.map(asset => asset.kind)).toEqual(['video', 'document'])
    expect(result.note).toContain('仅提供这条长帖的摘要')
  })

  it('保留 Cobalt 图集的顺序、动图格式和背景音乐，并舍弃无效链接', async () => {
    vi.stubGlobal('fetch', async () => Response.json({
      status: 'picker',
      picker: [
        { type: 'photo', url: 'https://cdn.example.test/long-image.webp' },
        { type: 'gif', url: 'https://cdn.example.test/animation.gif' },
        { type: 'video', url: 'https://cdn.example.test/video.mov' },
        { type: 'photo', url: 'https://cdn.example.test/long-image.webp' },
        { type: 'video', url: 'https://cdn.example.test/manifest.m3u8' },
        { type: 'photo', url: 'javascript:alert(1)' },
      ],
      audio: 'https://cobalt.example.test/tunnel?id=audio',
      audioFilename: 'music.opus',
    }))
    const { assets } = await parseShareText('https://www.tiktok.com/@example/photo/42', { cobalt: { endpoint: 'https://cobalt.example.test' } })
    expect(assets.map(asset => [asset.kind, asset.filename.split('.').at(-1)])).toEqual([
      ['image', 'webp'], ['image', 'gif'], ['video', 'mov'], ['audio', 'opus'],
    ])
  })

  it('手动解析网页的长文和配图，也支持保留直链动图格式', async () => {
    const request = vi.fn(async () => new Response(BLOG_HTML, { headers: { 'Content-Type': 'text/html' } }))
    vi.stubGlobal('fetch', request)
    await expect(parseShareText('https://example.test/post', { knownPlatformsOnly: true })).rejects.toThrow('点击「解析」')
    const gif = await parseShareText('https://cdn.example.test/image.gif?token=abc')
    expect(gif.assets[0]).toMatchObject({ kind: 'image', filename: '网页-image.gif' })
    expect(request).not.toHaveBeenCalled()
    const article = await parseShareText('https://example.test/post')
    expect(article.assets.map(asset => asset.kind)).toEqual(['image', 'document'])
    expect(article.assets[1].content).toContain('原站存活')
  })

  it('素材链接返回 HTML 时提示重新解析', async () => {
    vi.stubGlobal('fetch', async () => new Response('<h1>链接已失效</h1>', { headers: { 'Content-Type': 'text/html' } }))
    const media = await parseShareText('https://cdn.example.test/sample.mp4')
    await expect(downloadAsset(media.assets[0])).rejects.toThrow('请重新解析')
  })
})

describe('图集下载', () => {
  const media = {
    platform: 'douyin' as const,
    title: '相册',
    author: '',
    assets: Array.from({ length: 5 }, (_, i) => ({
      kind: 'image' as const,
      url: `https://cdn.example.test/${i}.jpg`,
      label: `图 ${i + 1}`,
      filename: '',
    })),
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('限制并发数，按原图片顺序打包并保留对应内容', async () => {
    let active = 0
    let peak = 0
    vi.stubGlobal('fetch', async (url: string) => {
      const index = Number(url.match(/(\d)\.jpg$/)?.[1])
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, index === 0 ? 40 : 5))
      active--
      return new Response(`img-${index}`)
    })
    const save = vi.spyOn(fileExport, 'saveBlob').mockResolvedValue('下载目录')
    const progress = vi.fn()

    await expect(downloadImagesAsZip(media, progress)).resolves.toBe('下载目录')
    expect(peak).toBe(3)
    expect(progress.mock.calls).toEqual([[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]])
    const [blob, name] = save.mock.calls[0]
    expect(name).toBe('抖音-相册-图集.zip')
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    expect(Object.keys(zip.files)).toEqual(media.assets.map((_, i) => `image-${i + 1}.jpg`))
    expect(await zip.file('image-1.jpg')?.async('text')).toBe('img-0')
  })

  it('取消时中止已发出的请求，停止进度更新且不保存', async () => {
    const controller = new AbortController()
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', (_url: string, { signal }: { signal: AbortSignal }) => {
      signals.push(signal)
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    const save = vi.spyOn(fileExport, 'saveBlob')
    const progress = vi.fn()
    const result = downloadImagesAsZip(media, progress, controller.signal)
    try {
      await vi.waitFor(() => expect(signals).toHaveLength(3))
    } finally {
      controller.abort()
      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    }
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect(progress).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
})

describe('extractUrl', () => {
  it('从分享文案里取链接，尾巴上的中文标点不算链接', () => {
    expect(extractUrl('7.12 复制打开抖音 https://v.douyin.com/iRxyzAb/ 看看【TA的作品】。')).toBe(
      'https://v.douyin.com/iRxyzAb/',
    )
    expect(extractUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=2，速看')).toBe(
      'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
    )
  })
  it('没有链接返回 null', () => {
    expect(extractUrl('就是一段普通文字')).toBeNull()
    expect(extractUrl('')).toBeNull()
  })
})

describe('detectPlatform', () => {
  it('认抖音系域名', () => {
    expect(detectPlatform('https://v.douyin.com/iRxyzAb/')).toBe('douyin')
    expect(detectPlatform('https://www.iesdouyin.com/share/video/7054761673470594318/')).toBe('douyin')
    expect(detectPlatform('https://www.douyin.com/video/7054761673470594318')).toBe('douyin')
  })
  it('认 B站系域名', () => {
    expect(detectPlatform('https://www.bilibili.com/video/BV1xx411c7mD')).toBe('bilibili')
    expect(detectPlatform('https://b23.tv/abcdef')).toBe('bilibili')
    expect(detectPlatform('https://bili2233.cn/abcdef')).toBe('bilibili')
  })
  it('别的平台不认', () => {
    expect(detectPlatform('https://v.kuaishou.com/xxxx')).toBeNull()
    expect(detectPlatform('https://example.com/a')).toBeNull()
  })
})

describe('extractDouyinId', () => {
  it('各种形态都能取到作品 ID', () => {
    expect(extractDouyinId('https://www.iesdouyin.com/share/video/7054761673470594318/?region=CN')).toBe('7054761673470594318')
    expect(extractDouyinId('https://www.douyin.com/video/7688751380592381222')).toBe('7688751380592381222')
    expect(extractDouyinId('https://www.douyin.com/jingxuan?modal_id=7690939726009847103')).toBe('7690939726009847103')
    expect(extractDouyinId('https://www.douyin.com/note/7300000000000000001')).toBe('7300000000000000001')
    expect(extractDouyinId('7054761673470594318')).toBe('7054761673470594318')
  })
  it('短链本身取不到（需要先重定向）', () => {
    expect(extractDouyinId('https://v.douyin.com/iRxyzAb/')).toBeNull()
  })
})

describe('extractBiliRef', () => {
  it('取 BV 号与分 P', () => {
    expect(extractBiliRef('https://www.bilibili.com/video/BV1xx411c7mD')).toEqual({ bvid: 'BV1xx411c7mD', page: 1 })
    expect(extractBiliRef('https://www.bilibili.com/video/BV1xx411c7mD?p=3&spm=x')).toEqual({ bvid: 'BV1xx411c7mD', page: 3 })
    expect(extractBiliRef('BV1xx411c7mD')).toEqual({ bvid: 'BV1xx411c7mD', page: 1 })
  })
  it('支持 av 号提取与分 P', () => {
    expect(extractBiliRef('av170001')).toEqual({ aid: 170001, page: 1 })
    expect(extractBiliRef('https://www.bilibili.com/video/av170001?p=2')).toEqual({ aid: 170001, page: 2 })
  })
  it('非 BV/av 返回 null', () => {
    expect(extractBiliRef('https://www.bilibili.com/')).toBeNull()
  })
})

describe('douyinMediaFromItem（feed 命中的 item → 素材）', () => {
  it('视频：bit_rate 里挑档位最高的 play 地址', () => {
    const media = douyinMediaFromItem(
      {
        aweme_id: '7054761673470594318',
        desc: '测试视频',
        author: { nickname: '作者甲' },
        video: {
          play_addr: { url_list: ['https://api-play.amemv.com/aweme/v1/play/?video_id=v0200xxx'] },
          bit_rate: [
            { gear_name: 'adapt_lowest_540_1', play_addr: { width: 960, url_list: ['https://cdn/540.mp4'] } },
            { gear_name: 'adapt_lowest_720_1', play_addr: { width: 1280, url_list: ['https://cdn/720.mp4'] } },
          ],
        },
      },
      '7054761673470594318',
    )
    expect(media.title).toBe('测试视频')
    expect(media.author).toBe('作者甲')
    expect(media.assets).toHaveLength(1)
    expect(media.assets[0]).toMatchObject({ kind: 'video', url: 'https://cdn/720.mp4', label: '720P' })
  })

  it('图集：逐张出图，不碰带水印的两张', () => {
    const media = douyinMediaFromItem(
      {
        aweme_id: '1',
        desc: '测试图集',
        image_post_info: {
          images: [
            {
              origin: { url_list: ['https://img/origin1.jpg'] },
              owner_watermark_image: { url_list: ['https://img/wm1.jpg'] },
              display_images: [{ url_list: ['https://img/d1.jpg'] }],
            },
            {
              display_images: [{ url_list: ['https://img/d2.jpg'] }],
            },
          ],
        },
      },
      '1',
    )
    expect(media.assets.map((a) => a.url)).toEqual(['https://img/origin1.jpg', 'https://img/d2.jpg'])
    expect(media.assets.every((a) => a.kind === 'image')).toBe(true)
  })

  it('没有媒体时给出空素材列表（由上层报错）', () => {
    const media = douyinMediaFromItem({ aweme_id: '2', desc: '空' }, '2')
    expect(media.assets).toHaveLength(0)
  })
})

describe('biliMediaFromData（view + playurl → 素材）', () => {
  const view = {
    title: '测试视频标题',
    pic: 'https://i0.hdslb.com/cover.jpg',
    owner: { name: 'UP主' },
    videos: 2,
    pages: [{ cid: 111 }, { cid: 222 }],
  }

  it('durl 单文件出一个视频素材', () => {
    const media = biliMediaFromData(view, { durl: [{ url: 'https://cdn/bili.mp4' }] }, { bvid: 'BV1xx411c7mD', page: 1 })
    expect(media).toMatchObject({ platform: 'bilibili', title: '测试视频标题', author: 'UP主' })
    expect(media.assets).toEqual([
      expect.objectContaining({ kind: 'video', url: 'https://cdn/bili.mp4' }),
    ])
    expect(media.note).toContain('2 P')
  })

  it('多分段 durl 逐段出素材', () => {
    const media = biliMediaFromData(
      view,
      { durl: [{ url: 'https://cdn/p1.mp4' }, { url: 'https://cdn/p2.mp4' }] },
      { bvid: 'BV1xx411c7mD', page: 2 },
    )
    expect(media.assets).toHaveLength(2)
    expect(media.assets[1].label).toContain('2/2')
    expect(media.note).toContain('第 2 P')
  })

  it('返回 DASH 分离流时明确报错，不静默给半成品', () => {
    expect(() =>
      biliMediaFromData(view, { dash: { video: [{ id: 32 }] } }, { bvid: 'BV1xx411c7mD', page: 1 }),
    ).toThrow('音视频分离流')
  })

  it('开启音频提取或回退时提取 DASH 音频 M4A，并自动升级 http 封面为 https', () => {
    const media = biliMediaFromData(
      { ...view, pic: 'http://i0.hdslb.com/cover.jpg' },
      { dash: { video: [{ id: 32 }], audio: [{ bandwidth: 64000, baseUrl: 'https://cdn/low.m4a' }, { bandwidth: 192000, baseUrl: 'https://cdn/high.m4a' }] } },
      { bvid: 'BV1xx411c7mD', page: 1 },
      { audioOnly: true },
    )
    expect(media.cover).toBe('https://i0.hdslb.com/cover.jpg')
    expect(media.assets).toEqual([
      expect.objectContaining({ kind: 'audio', url: 'https://cdn/high.m4a' }),
    ])
  })

  it('抖音图集附带背景音乐时一并输出音频素材', () => {
    const media = douyinMediaFromItem(
      {
        aweme_id: '9',
        desc: '带BGM图集',
        image_post_info: { images: [{ origin: { url_list: ['http://img/1.jpg'] } }] },
        music: { title: '纯音乐', play_url: { url_list: ['http://audio/bgm.mp3'] } },
      },
      '9',
    )
    expect(media.assets.map((a) => a.kind)).toEqual(['image', 'audio'])
    expect(media.assets[1].url).toBe('https://audio/bgm.mp3')
  })
})

describe('parseShareText 裸号解析、取消与 Web 跨域提示', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('支持裸 BV 号与裸 av 号，不再被无协议链接逻辑拦截', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.includes('/x/web-interface/view')) {
        return Response.json({
          code: 0,
          data: {
            bvid: 'BV1xx411c7mD',
            aid: 170001,
            title: '裸号测试',
            pic: 'http://i0.hdslb.com/pic.jpg',
            owner: { name: 'UP' },
            cid: 111,
            pages: [{ page: 1, cid: 111, part: 'P1' }],
          },
        })
      }
      return Response.json({ code: 0, data: { durl: [{ url: 'https://cdn/v.mp4' }] } })
    }))

    const byBv = await parseShareText('BV1xx411c7mD')
    expect(byBv.platform).toBe('bilibili')
    expect(byBv.cover).toBe('https://i0.hdslb.com/pic.jpg')
    expect(byBv.assets[0].filename).toBe('B站-裸号测试.mp4')

    const byAv = await parseShareText('av170001')
    expect(byAv.platform).toBe('bilibili')
    expect(byAv.assets[0].url).toBe('https://cdn/v.mp4')
  })

  it('支持裸抖音作品 ID 直接解析', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      aweme_list: [{
        aweme_id: '7054761673470594318',
        desc: '裸ID抖音作品',
        author: { nickname: '作者' },
        video: { play_addr: { url_list: ['https://cdn/dy.mp4'] } },
      }],
    })))
    const media = await parseShareText('7054761673470594318')
    expect(media.platform).toBe('douyin')
    expect(media.title).toBe('裸ID抖音作品')
    expect(media.assets[0].filename).toBe('抖音-裸ID抖音作品.mp4')
  })

  it('网页端网络/跨域失败时给出可操作中文提示，并支持 AbortSignal 取消', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }))
    await expect(parseShareText('BV1xx411c7mD')).rejects.toThrow(WEB_CORS_HINT)

    const ctrl = new AbortController()
    ctrl.abort()
    await expect(parseShareText('BV1xx411c7mD', { signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('支持 bili2233.cn 短链、多P全选与封面素材生成', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'bili2233.cn') {
        const res = new Response('ok', { status: 200 })
        Object.defineProperty(res, 'url', { value: 'https://www.bilibili.com/video/BV1xx411c7mD' })
        return res
      }
      if (url.pathname.includes('/x/web-interface/view')) {
        return Response.json({
          code: 0,
          data: {
            bvid: 'BV1xx411c7mD',
            aid: 170001,
            title: '多P合集',
            pic: 'http://i0.hdslb.com/cover.jpg',
            owner: { name: 'UP' },
            cid: 111,
            pages: [{ page: 1, cid: 111, part: '上集' }, { page: 2, cid: 222, part: '下集' }],
          },
        })
      }
      const cid = url.searchParams.get('cid')
      return Response.json({ code: 0, data: { durl: [{ url: `https://cdn/p${cid}.mp4` }] } })
    }))

    const all = await parseShareText('https://bili2233.cn/xyz', { allPages: true })
    expect(all.assets).toHaveLength(2)
    expect(all.assets[0].filename).toBe('B站-多P合集-P1-1.mp4')
    expect(all.assets[1].filename).toBe('B站-多P合集-P2-2.mp4')
    const coverAsset = buildCoverAsset(all)
    expect(coverAsset).toMatchObject({
      kind: 'image',
      url: 'https://i0.hdslb.com/cover.jpg',
      filename: 'B站-多P合集-封面.jpg',
    })
  })

  it('B 站 playurl 返回非零错误码时给出接口错误消息', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.includes('/x/web-interface/view')) {
        return Response.json({
          code: 0,
          data: { bvid: 'BV1xx411c7mD', aid: 1, title: '大会员视频', cid: 111, pages: [{ page: 1, cid: 111, part: 'P1' }] },
        })
      }
      return Response.json({ code: -10403, message: '大会员专享内容' })
    }))
    await expect(parseShareText('BV1xx411c7mD')).rejects.toThrow('大会员专享内容')
  })
})
