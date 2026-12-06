// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  createRuleRuntimeContext,
  evalSourceLoginViewNameAsync,
  extractSourceExtensions,
  parseFeedText,
  parseRuleArticles,
  parseRuleArticlesAsync,
  parseRuleContent,
  parseRuleContentAsync,
  resolveBookTocUrl,
  resolveLegadoRequestSpecAsync,
  resolveSortCategoriesAsync,
  resolveSourceHeadersAsync,
  runSourceLoginActionAsync,
  sanitizeArticleHtml,
} from './ruleEngine'

describe('ruleEngine', () => {
  const base = 'https://reader.example.org/page'
  const runtime = () => createRuleRuntimeContext({ id: 'test', name: 'test', url: base })

  it('书籍详情可以指向另一个目录地址', async () => {
    expect(await resolveBookTocUrl('<a class="toc" href="/chapters">目录</a>', '.toc@href', runtime()))
      .toBe('https://reader.example.org/chapters')
  })

  it('没有直链的动态播放器给出原网页入口，支持媒体元数据中的 HLS', async () => {
    const html = '<nav>导航</nav><div id="player"><video></video></div>'
    expect(await parseRuleContentAsync(html, base, undefined, runtime())).toMatchObject({ mode: 'clean', needsOriginalPlayer: true })
    const stream = await parseRuleContentAsync('<meta property="og:video" content="/watch.m3u8">' + html, base, undefined, runtime())
    expect(stream.html).toContain('src="https://reader.example.org/watch.m3u8"')
  })

  it('自动阅读识别内容链接，合并同一封面和标题并排除导航', async () => {
    const page = '<nav><a href="/login">登录</a></nav><main><a href="/1"><img alt="书名" src="/cover.jpg"></a><a href="/1">书名</a><a href="#top">返回顶部</a></main>'
    const items = await parseRuleArticlesAsync(page, base, undefined, runtime())
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ title: '书名', link: 'https://reader.example.org/1', image: 'https://reader.example.org/cover.jpg' })
  })

  it('提取原页视频而不渲染整站导航，保留嵌套 source 并消除重复播放器', async () => {
    const html = '<html><head><style>body{}</style></head><body><nav>站点菜单</nav><main><video><source src="/clip.mp4"></video></main><script>var x=1</script></body></html>'
    for (const rule of ['@js:result', 'body@html', 'video', undefined]) {
      const res = await parseRuleContentAsync(html, base, rule, runtime())
      expect(res.mode).toBe('clean')
      const doc = new DOMParser().parseFromString(res.html, 'text/html')
      expect(doc.querySelectorAll('video')).toHaveLength(1)
      expect(doc.querySelector('video source')?.getAttribute('src')).toBe('https://reader.example.org/clip.mp4')
      expect(doc.body.textContent).not.toContain('站点菜单')
    }
  })

  it('保留规则生成的交互播放器', async () => {
    const res = await parseRuleContentAsync('{}', base, `@js:'<html><body><button>选集</button><script>var ep=1</script></body></html>'`, runtime())
    expect(res.mode).toBe('rich')
  })
  it('将规则提取的多个相对图片地址渲染成图集，支持懒加载视频', async () => {
    const base = 'https://gallery.example.org/posts/1'
    const ctx = createRuleRuntimeContext({ id: 'demo', name: 'demo', url: base })
    const result = await parseRuleContentAsync('<img data-src="/one.jpg"><img data-src="../two.webp">', base, 'img@data-src', ctx)
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    expect(Array.from(doc.images, el => el.getAttribute('src'))).toEqual([
      'https://gallery.example.org/one.jpg', 'https://gallery.example.org/two.webp',
    ])
    expect(sanitizeArticleHtml('<video><source data-src="/movie.mp4"></video>', base)).toContain('src="https://gallery.example.org/movie.mp4"')
    expect(sanitizeArticleHtml('<iframe src="/embed"></iframe>', base)).not.toContain('allow-popups')
  })

  it('RSS 视频附件可以在没有文字正文时播放', () => {
    const [item] = parseFeedText('<rss><channel><item><title>片段</title><link>/post/1</link><enclosure type="video/mp4" url="/clip.mp4"/></item></channel></rss>', 'https://demo.example/feed')
    expect(item.content).toContain('<video src="https://demo.example/clip.mp4"')
    expect(item.image).toBeUndefined()
  })

  it('解析标准 RSS 2.0 并净化正文脚本', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>Demo</title>
        <item>
          <title>第一篇</title>
          <link>/post/1</link>
          <pubDate>2026-12-01</pubDate>
          <description><![CDATA[<p onclick="evil()">正文</p><script>alert(1)</script><img data-src="/a.png" />]]></description>
        </item>
      </channel></rss>`
    const items = parseFeedText(xml, 'https://example.org/feed.xml')
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('第一篇')
    expect(items[0].link).toBe('https://example.org/post/1')
    expect(items[0].content).not.toContain('script')
    expect(items[0].content).not.toContain('onclick')
    expect(items[0].content).toContain('https://example.org/a.png')
  })

  it('解析 Legado CSS / 正则 / JSONPath 规则源列表与正文', () => {
    const html = `
      <div class="list">
        <article class="card"><a class="title" href="/a/1">标题一 [广告]</a><span class="date">今天</span></article>
        <article class="card"><a class="title" href="/a/2">标题二</a><span class="date">昨天</span></article>
      </div>`
    const items = parseRuleArticles(html, 'https://site.example.org', {
      articles: 'class.list@class.card',
      title: 'class.title@text##\\s*\\[广告\\]##',
      link: 'class.title@href',
      pubDate: 'class.date@text',
    })
    expect(items).toHaveLength(2)
    expect(items[0].title).toBe('标题一')
    expect(items[0].link).toBe('https://site.example.org/a/1')
    expect(items[1].pubDate).toBe('昨天')

    const jsonItems = parseRuleArticles(
      JSON.stringify({ data: { list: [{ t: 'JSON文章', u: '/j/1' }] } }),
      'https://api.example.org',
      { articles: '$.data.list[*]', title: '$.t', link: '$.u' },
    )
    expect(jsonItems).toHaveLength(1)
    expect(jsonItems[0].title).toBe('JSON文章')
    expect(jsonItems[0].link).toBe('https://api.example.org/j/1')

    const detail = parseRuleContent(
      '<main><div class="body"><p>段落</p><div style="background-image:url(/cover.jpg)"></div><iframe src="https://player.example.org/embed/1"></iframe><iframe src="javascript:alert(1)"></iframe></div></main>',
      'https://site.example.org/a/1',
      'class.body@html',
    )
    expect(detail).toContain('<p>段落</p>')
    expect(detail).toContain('https://site.example.org/cover.jpg')
    expect(detail).toContain('sandbox=')
    expect(detail).toContain('https://player.example.org/embed/1')
    expect(detail).not.toContain('javascript:')
    expect(sanitizeArticleHtml('<a href="javascript:alert(1)">点我</a>', 'https://site.example.org')).not.toContain('javascript:')
  })

  it('在受控沙箱中执行 Legado @js 规则、java.ajax、模板插值与视频无广告播放，同时屏蔽敏感全局对象', async () => {
    const ctx = createRuleRuntimeContext({
      id: 'rss_demo',
      name: '短剧演示',
      url: 'https://drama.example.org/',
    })
    ctx.fetcher = async (u) => ({
      status: 200,
      finalUrl: u,
      body: JSON.stringify({ list: [{ id: 42, title: '第一集', cover: '/c.jpg' }] }),
    })

    const items = await parseRuleArticlesAsync(
      '{"init":true}',
      'https://drama.example.org/',
      {
        articles: `@js:
          var leaked = typeof window + ':' + typeof __TAURI__;
          java.put('sandboxCheck', leaked);
          var raw = java.ajax('/api/list');
          JSON.parse(raw).list
        `,
        title: '$.title',
        link: 'https://drama.example.org/play/{{$.id}}',
        image: '$.cover',
      },
      ctx,
    )
    expect(ctx.vars.get('sandboxCheck')).toBe('undefined:undefined')
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('第一集')
    expect(items[0].link).toBe('https://drama.example.org/play/42')
    expect(items[0].image).toBe('https://drama.example.org/c.jpg')

    const videoRes = await parseRuleContentAsync(
      JSON.stringify({ playUrl: 'https://cdn.example.org/ep1.mp4' }),
      'https://drama.example.org/play/42',
      '$.playUrl',
      ctx,
    )
    expect(videoRes.mode).toBe('clean')
    expect(videoRes.html).toContain('<video')
    expect(videoRes.html).toContain('https://cdn.example.org/ep1.mp4')
    expect(videoRes.html).toContain('controls')
  })

  it('兼容无 $. 前缀的 JSON 裸字段规则、$.. 递归查找与 Jsoup 元素自匹配 / data-* 属性', async () => {
    const ctx = createRuleRuntimeContext({ id: 'rss_bare', name: '裸路径', url: 'https://api.example.org/' })
    const jsonBody = JSON.stringify({
      payload: {
        nested: {
          records: [
            { name: '短剧A', href: '/v/1', pic: '/p1.jpg' },
            { name: '短剧B', href: '/v/2', pic: '/p2.jpg' },
          ],
        },
      },
    })
    const jsonItems = await parseRuleArticlesAsync(
      jsonBody,
      'https://api.example.org/',
      { articles: '$..records[*]', title: 'name', link: 'href', image: 'pic' },
      ctx,
    )
    expect(jsonItems.map((x) => x.title)).toEqual(['短剧A', '短剧B'])
    expect(jsonItems[0].link).toBe('https://api.example.org/v/1')

    // Jsoup 自匹配：当 ruleArticles 选中的本身就是 <a> 时，ruleLink 写 a@href 或 @href 都能匹配自身
    const htmlBody = `<div class="grid"><a class="card" href="/item/9"><img data-lazy-src="/lazy.png" /><h3>标题9</h3></a></div>`
    const domItems = await parseRuleArticlesAsync(
      htmlBody,
      'https://site.example.org/',
      { articles: 'class.card', title: 'h3@text', link: 'a@href', image: 'img@data-lazy-src' },
      ctx,
    )
    expect(domItems).toHaveLength(1)
    expect(domItems[0].link).toBe('https://site.example.org/item/9')
    expect(domItems[0].image).toBe('https://site.example.org/lazy.png')

    // 站点混淆标题类名时，规则命中卡片且有链接的情况下自动启发式回退提取标题
    const obfuscatedHtml = `
      <div class="col-xs-12 col-sm-4">
        <a href="https://site.example.org/view/1">
          <img src="https://cdn.example.org/1.jpg" />
          <span class="duration">04:05</span>
          <div class="te65dbc"><bdi>混淆类名后的真实视频标题</bdi></div>
        </a>
      </div>`
    const rescued = await parseRuleArticlesAsync(
      obfuscatedHtml,
      'https://site.example.org/',
      {
        articles: 'class.col-xs-12 col-sm-4',
        title: 'class.video-title title-truncate@text',
        link: 'a@href',
        image: 'img@src',
        pubDate: 'class.duration@text',
      },
      ctx,
    )
    expect(rescued).toHaveLength(1)
    expect(rescued[0].title).toBe('混淆类名后的真实视频标题')
    expect(rescued[0].pubDate).toBe('04:05')
  })

  it('修复 XPath 卡片相对作用域、### 首次正则分组提取、列表排除切片与苹果 CMS 视频探测', async () => {
    const ctx = createRuleRuntimeContext({ id: 'rss_xpath', name: '樱花示例', url: 'https://anime.example.org/' })
    const animeListHtml = `
      <header><a href="/nav-404">顶部导航</a><img src="/logo.png" /></header>
      <ul class="anime-list">
        <li class="item"><a href="/bangumi/1" title="花样少男少女"><img data-original="/img/1.jpg" /><p>简介一</p></a></li>
        <li class="item"><a href="/bangumi/2" title="LV999的村民"><img data-original="/img/2.jpg" /><p>简介二</p></a></li>
      </ul>`

    // Legado XPath 子规则常用 `//` 开头，必须限定在当前卡片内部而非全页乱搜
    const items = await parseRuleArticlesAsync(
      animeListHtml,
      'https://anime.example.org/',
      {
        articles: '//ul[@class="anime-list"]/li',
        title: '//a/@title',
        link: '//a/@href',
        image: '//img/@data-original',
        description: '//p/text()',
      },
      ctx,
    )
    expect(items).toHaveLength(2)
    expect(items[0].title).toBe('花样少男少女')
    expect(items[0].link).toBe('https://anime.example.org/bangumi/1')
    expect(items[0].image).toBe('https://anime.example.org/img/1.jpg')
    expect(items[0].description).toBe('简介一')
    expect(items[1].title).toBe('LV999的村民')
    expect(items[1].link).toBe('https://anime.example.org/bangumi/2')
    expect(items[1].description).toBe('简介二')

    // 测试 `###` 首次正则分组提取 + MacCMS player_aaaa 视频自动探测
    const playHtml = `
      <html><body>
        <script>var player_aaaa={"url":"https:\\/\\/cdn.example.org\\/ep1.m3u8","encrypt":0};</script>
        <article><p>第1集简介</p></article>
      </body></html>`
    const parsedPlay = await parseRuleContentAsync(playHtml, 'https://anime.example.org/play/1', undefined, ctx)
    expect(parsedPlay.html).toContain('<video')
    expect(parsedPlay.html).toContain('https://cdn.example.org/ep1.m3u8')
    expect(parsedPlay.html).toContain('第1集简介')

    const regexExtracted = await parseRuleArticlesAsync(
      '<div class="x"><a href="/p/7">集数: <b>EP-77</b> 完结</a></div>',
      'https://anime.example.org/',
      {
        articles: 'class.x',
        title: 'a@text##EP-(\\d+)##第$1集###',
        link: 'a@href',
      },
      ctx,
    )
    expect(regexExtracted[0].title).toBe('第77集')
  })

  it('兼容黑料网同款 Packages.java.util.ArrayList + JsoupElem 返回列表与 z-image-loader-url', async () => {
    const ctx = createRuleRuntimeContext({ id: 'rss_hlw', name: '黑料示例', url: 'https://hlw.example.org/' })
    const html = `
      <div class="slf-video-list-1">
        <div class="video-item"><a href="/archives/101/"><h3 class="title">真实热点一</h3><img z-image-loader-url="/pic/101.jpg" /></a></div>
        <div class="video-item"><a href="/ads/999/"><h3 class="title">广告卡片</h3></a></div>
        <div class="video-item"><a href="/archives/102/"><h3 class="title">真实热点二</h3><img z-image-loader-url="/pic/102.jpg" /></a></div>
      </div>`

    const items = await parseRuleArticlesAsync(
      html,
      'https://hlw.example.org/hlcg/',
      {
        articles: `@js:
          (function () {
            var out = new Packages.java.util.ArrayList();
            var doc = Packages.org.jsoup.Jsoup.parse(String(result || ''));
            var els = doc.select('div.slf-video-list-1 div.video-item');
            for (var n = 0; n < els.size(); n++) {
              var el = els.get(n);
              var a = el.select('a[href]').first();
              if (a && a.attr('href').indexOf('/archives/') >= 0) out.add(el);
            }
            return out;
          })()
        `,
        title: 'h3.title@text',
        link: 'a@href',
        image: 'img@z-image-loader-url',
      },
      ctx,
    )
    expect(items.map((x) => x.title)).toEqual(['真实热点一', '真实热点二'])
    expect(items[0].link).toBe('https://hlw.example.org/archives/101/')
    expect(items[0].image).toBe('https://hlw.example.org/pic/101.jpg')
  })

  it('完整兼容聚合书源（8230.json 模式）：java.getElements 返回 JsoupElems、result.select、ownText、loginUi 切线路与搜索', async () => {
    const rawSource = {
      bookSourceName: '聚合测试源',
      bookSourceUrl: 'https://xc.example.org/',
      header: JSON.stringify({ 'accept-language': 'zh-CN,zh;q=0.9' }),
      exploreUrl: `<js>
        var d = {};
        try { d = JSON.parse(source.getVariable() || '{}') || {}; } catch(e) {}
        var B = (d.line || 'https://xc.example.org').replace(/\\/+$/, '');
        var out = [
          { title: '小说分组', url: '' },
          { title: '最新小说', url: B + '/fictions/new/{{page}}' },
          { title: '最新视频', url: B + '/videos/new/{{page}}' },
        ];
        JSON.stringify(out);
      </js>`,
      loginUi: JSON.stringify([
        { name: '切换备用线路', type: 'button', action: "XC_useLine('https://alt.example.org')", viewName: 'XC_label()' },
      ]),
      loginUrl: `
        function XC_useLine(u) {
          source.setVariable(JSON.stringify({ line: u }));
          source.put('xcLine', u);
          source.refreshExplore();
          java.toast('已切换线路');
        }
        function XC_label() { return '当前：' + (source.get('xcLine') || '默认'); }
      `,
      searchUrl: "@js:(function(){ return (source.get('xcLine') || 'https://xc.example.org') + '/search?q=' + encodeURIComponent(String(key)); })()",
      ruleExplore: {
        bookList: `<js>java.getElements('@css:main > div.grid > a');</js>`,
        name: `<js>result = String(result.select('span.line-clamp-1').text() || '').trim();</js>`,
        bookUrl: `<js>result = String(result.attr('href') || '').trim();</js>`,
        coverUrl: `<js>result = String(result.select('img').attr('src') || '').trim();</js>`,
        intro: `<js>result = String(result.select('span.line-clamp-2').text() || '').trim();</js>`,
      },
      ruleToc: {
        chapterList: `<js>
          var els = java.getElements('@css:ol > li > a');
          var out = [];
          for (var i = 0; i < els.size(); i++) {
            var el = els.get(i);
            out.push({ text: String(el.text()), href: String(el.attr('href')) });
          }
          out;
        </js>`,
        chapterName: 'text',
        chapterUrl: 'href',
      },
      ruleContent: {
        content: `<js>
          var u = String(baseUrl || '');
          if (/\\/video\\//.test(u)) {
            String(java.getString('@css:#video-player@data-src') || '');
          } else {
            var ps = java.getElements('@css:article[data-reader] div[data-reader-body] p');
            var arr = [];
            for (var i = 0; i < ps.size(); i++) arr.push(String(ps.get(i).text()));
            arr.join('\\n');
          }
        </js>`,
      },
    }

    const src = {
      id: 'xc_test',
      name: rawSource.bookSourceName,
      url: rawSource.bookSourceUrl,
      headerJson: rawSource.header,
      sortUrl: rawSource.exploreUrl,
      rawJson: JSON.stringify(rawSource),
    }
    const ctx = createRuleRuntimeContext(src, src.url, 1)
    let toasted = ''
    ctx.onToast = (m) => { toasted = m }

    // 1. 分类 + loginUi 切换线路 + 动态 viewName
    const cats1 = await resolveSortCategoriesAsync(src, ctx)
    expect(cats1).toHaveLength(2)
    expect(cats1[0].url).toBe('https://xc.example.org/fictions/new/1')

    const ext = extractSourceExtensions({ rawJson: src.rawJson })
    expect(ext.loginUi).toHaveLength(1)
    await runSourceLoginActionAsync(src, ext.loginUi[0].action!, ctx)
    expect(toasted).toBe('已切换线路')
    expect(ctx.exploreDirty).toBe(true)
    expect(await evalSourceLoginViewNameAsync(src, ext.loginUi[0].viewName!, ctx)).toBe('当前：https://alt.example.org')

    const cats2 = await resolveSortCategoriesAsync(src, ctx)
    expect(cats2[0].url).toBe('https://alt.example.org/fictions/new/1')

    // 2. 搜索地址求值
    const searchSpec = await resolveLegadoRequestSpecAsync(ext.searchUrl!, src.url, 1, ctx, '测试词')
    expect(searchSpec?.url).toBe('https://alt.example.org/search?q=%E6%B5%8B%E8%AF%95%E8%AF%8D')

    // 3. 发现列表解析（java.getElements 返回 JsoupElems + result.select）
    const listHtml = `
      <main><div class="grid">
        <a href="/fiction/abc1"><img src="/cov/1.jpg" /><span class="line-clamp-1">长篇故事</span><span class="line-clamp-2">精彩简介</span></a>
        <a href="/video/vid9"><img src="/cov/2.jpg" /><span class="line-clamp-1">高清短片</span></a>
      </div></main>`
    const items = await parseRuleArticlesAsync(listHtml, 'https://alt.example.org/fictions/new/1', {
      articles: rawSource.ruleExplore.bookList,
      title: rawSource.ruleExplore.name,
      link: rawSource.ruleExplore.bookUrl,
      image: rawSource.ruleExplore.coverUrl,
      description: rawSource.ruleExplore.intro,
    }, ctx)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      title: '长篇故事',
      link: 'https://alt.example.org/fiction/abc1',
      image: 'https://alt.example.org/cov/1.jpg',
      description: '精彩简介',
    })

    // 4. 目录与正文（小说段落 & 视频 HLS）
    const tocItems = await parseRuleArticlesAsync(
      '<ol><li><a href="/fiction/abc1/1">第一章</a></li><li><a href="/fiction/abc1/2">第二章</a></li></ol>',
      'https://alt.example.org/fiction/abc1',
      { articles: rawSource.ruleToc.chapterList, title: 'text', link: 'href' },
      ctx,
    )
    expect(tocItems.map((c) => c.title)).toEqual(['第一章', '第二章'])

    const novelRes = await parseRuleContentAsync(
      '<article data-reader><div data-reader-body><p>第一段内容</p><p>第二段内容</p></div></article>',
      'https://alt.example.org/fiction/abc1/1',
      rawSource.ruleContent.content,
      { ...ctx, baseUrl: 'https://alt.example.org/fiction/abc1/1' },
    )
    expect(novelRes.html).toContain('第一段内容')
    expect(novelRes.html).toContain('第二段内容')

    const videoRes = await parseRuleContentAsync(
      '<div id="video-player" data-src="https://cdn.example.org/hls/master.m3u8"></div>',
      'https://alt.example.org/video/vid9',
      rawSource.ruleContent.content,
      { ...ctx, baseUrl: 'https://alt.example.org/video/vid9' },
    )
    expect(videoRes.html).toContain('<video')
    expect(videoRes.html).toContain('https://cdn.example.org/hls/master.m3u8')
  })

  it('完整兼容视频订阅源（952.json 模式）：Packages.java.lang.Thread.sleep、java.util.Base64、@js header、条件分页与双参 java.getString', async () => {
    const encodedCardHtml = btoa(
      unescape(encodeURIComponent(
        '<article class="p16-card"><a href="/zh/v/1"><img src="/thumb.jpg" /><span class="missav-poster-status">中字</span><span class="duration">12:34</span><h3>示例影片</h3></a></article>',
      )),
    )
    const jsLib = `
      sleep = Packages.java.lang.Thread.sleep;
      function gethd() {
        let ck0 = this.source.getLoginHeader() || '';
        return { 'Accept-Language': 'zh-CN,zh;q=0.9', 'Cookie': ck0 };
      }
      function decodePage(raw) {
        var s = String(raw || '');
        var m = s.match(/atob\\("([^"]+)"\\)/);
        if (m) {
          var bytes = java.util.Base64.getDecoder().decode(m[1]);
          return new java.lang.String(bytes, "UTF-8");
        }
        return s;
      }
    `
    const src = {
      id: 'v952',
      name: '视频源示例',
      url: 'https://video.example.org',
      headerJson: "@js:(()=>{ let h = gethd(); h['User-Agent'] = java.getWebViewUA(); return JSON.stringify(h); })();",
      jsLib,
      sortUrl: "最新::/zh/new{{page == 1 ? '' : '?p=' + page}}",
    }
    const ctx = createRuleRuntimeContext(src, src.url, 1)

    // 1. 动态 @js: header 解析（自动过滤敏感 Cookie）
    const headers = await resolveSourceHeadersAsync(src, ctx)
    expect(headers['Accept-Language']).toBe('zh-CN,zh;q=0.9')
    expect(headers['User-Agent']).toContain('Chrome/')
    expect(headers['Cookie']).toBeUndefined()

    // 2. 条件分页表达式保留并按页动态求值
    const cats = await resolveSortCategoriesAsync(src, ctx)
    expect(cats).toHaveLength(1)
    expect(cats[0].rawUrl).toContain('page')
    expect(cats[0].url).toBe('https://video.example.org/zh/new')
    const p2 = await resolveLegadoRequestSpecAsync(cats[0].rawUrl, src.url, 2, ctx)
    expect(p2?.url).toBe('https://video.example.org/zh/new?p=2')

    // 3. Base64 解码页面 + Jsoup.parse + 双参 java.getString(..., result)
    const items = await parseRuleArticlesAsync(
      `<script>document.write(atob("${encodedCardHtml}"))</script>`,
      'https://video.example.org/zh/new',
      {
        articles: "@js:(function(){ var h = decodePage(result); return Packages.org.jsoup.Jsoup.parse(h).select('article.p16-card'); })()",
        title: 'h3@text',
        link: 'a@href',
        image: 'img@src',
        pubDate: "@js:(function(){ var sub = java.getString('.missav-poster-status@text', result); var dur = java.getString('span.duration@text', result); return sub + ' ' + dur; })()",
      },
      ctx,
    )
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      title: '示例影片',
      link: 'https://video.example.org/zh/v/1',
      image: 'https://video.example.org/thumb.jpg',
      pubDate: '中字 12:34',
    })

    // ruleContent 脚本异常时附带 scriptError 以便界面提示并切原网页
    const broken = await parseRuleContentAsync(
      '<html><body><p>普通页面文本</p></body></html>',
      'https://video.example.org/zh/v/1',
      '@js:notDefinedFn()',
      ctx,
    )
    expect(broken.scriptError).toContain('notDefinedFn')
  })
})
