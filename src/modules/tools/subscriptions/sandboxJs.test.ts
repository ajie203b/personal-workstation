// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { runAstSandboxedJs } from './sandboxJs'
import {
  createRuleRuntimeContext,
  parseRuleArticlesAsync,
  parseRuleContentAsync,
  resolveBookTocUrl,
  resolveSortCategoriesAsync,
} from './ruleEngine'

describe('sandboxJs (CSP-safe AST interpreter)', () => {
  const builtins = {
    Object, Array, String, Number, Boolean, Math, Date, RegExp, JSON,
    Map, Set, Promise, Error, TypeError, parseInt, parseFloat, isNaN, isFinite,
    encodeURIComponent, decodeURIComponent, undefined, NaN, Infinity,
  }

  it('在禁止 eval/Function 的环境中安全执行异步规则脚本，并拦截原型链逃逸与死循环', async () => {
    const scope: Record<string, unknown> = {
      result: 'hello',
      fetchAsync: async (x: string) => `fetched:${x}`,
    }

    // 1. 嵌套函数内透明 await 异步宿主方法 + Rhino 末尾表达式求值
    const out = await runAstSandboxedJs(`
      function load(name) {
        var raw = fetchAsync(name);
        return raw.toUpperCase();
      }
      var list = ['a', 'b'].map(function(x) { return load(x); });
      list.join(',');
    `, { scope, builtins })
    expect(out).toBe('FETCHED:A,FETCHED:B')

    // 2. 拦截 Function / constructor / __proto__ 逃逸与宿主全局
    const escapeCheck = await runAstSandboxedJs(`
      var c1 = ({}).constructor && ({}).constructor.constructor;
      var c2 = (function(){}).constructor;
      var win = typeof window;
      var tauri = typeof __TAURI_INTERNALS__;
      JSON.stringify({ c1: typeof c1, c2: typeof c2, win: win, tauri: tauri });
    `, { scope: {}, builtins })
    expect(JSON.parse(String(escapeCheck))).toEqual({
      c1: 'undefined',
      c2: 'undefined',
      win: 'undefined',
      tauri: 'undefined',
    })

    // 3. 拦截死循环
    await expect(runAstSandboxedJs('while (true) {}', { scope: {}, builtins, maxSteps: 500 }))
      .rejects.toThrow(/步数超出安全上限/)
  })

  it('支持数组异步高阶方法、String.replace 回调、排序、解构、可选链与 if/else 完成值', async () => {
    const out = await runAstSandboxedJs(`
      const items = [{ id: 3, name: 'c' }, { id: 1, name: 'a' }, { id: 2, name: 'b' }];
      items.sort((a, b) => a.id - b.id);
      const [{ name: first }, ...rest] = items;
      const joined = [first, ...rest.map(x => x?.name ?? '')].join('-');
      const upper = joined.replace(/[a-z]/g, m => m.toUpperCase());
      if (upper.length > 0) {
        let res = upper;
        res = res + '!';
      } else {
        'empty';
      }
    `, { scope: {}, builtins })
    expect(out).toBe('A-B-C!')
  })

  it('完整跑通带 jsLib、动态 sortUrl、JavaArrayList JSON 列表、tocUrl、目录与纯文本正文的书源流程', async () => {
    const jsLib = `
      function DEMO_ul(sv) { return "https://book.example.org"; }
      function DEMO_item(b, ul) {
        return JSON.stringify({ n: b.title, u: ul + "/books/id/" + b.id, i: ul + b.cover, s: b.intro });
      }
    `
    const source = {
      id: 'book-js-demo',
      name: '示例书源',
      url: 'https://book.example.org/',
      jsLib,
      sortUrl: `@js:
        var ul = DEMO_ul(source);
        var out = [{ title: "分组标题", url: "" }];
        var cats = JSON.parse(String(java.ajax(ul + "/api/cats"))).data;
        for (var i = 0; i < cats.length; i++) {
          out.push({ title: cats[i].name, url: ul + "/api/books?cat=" + cats[i].id + "&page={{page}}" });
        }
        JSON.stringify(out);
      `,
    }
    const ctx = createRuleRuntimeContext(source, source.url, 1)
    ctx.fetcher = async (u) => {
      if (u.includes('/api/cats')) {
        return { status: 200, finalUrl: u, body: JSON.stringify({ data: [{ id: 7, name: '最近更新' }] }) }
      }
      return { status: 200, finalUrl: u, body: '{}' }
    }

    const categories = await resolveSortCategoriesAsync(source, ctx)
    expect(categories).toHaveLength(1)
    expect(categories[0]).toMatchObject({
      name: '最近更新',
      url: 'https://book.example.org/api/books?cat=7&page=1',
    })

    const books = await parseRuleArticlesAsync(
      JSON.stringify({ data: [{ id: 108, title: '测试长篇', cover: '/c.jpg', intro: '简介内容' }] }),
      categories[0].url,
      {
        articles: `@js:
          var out = new Packages.java.util.ArrayList();
          var ul = DEMO_ul(source);
          var list = JSON.parse(String(result)).data || [];
          for (var i = 0; i < list.length; i++) out.add(DEMO_item(list[i], ul));
          out;
        `,
        title: '$.n',
        link: '$.u',
        image: '$.i',
        description: '$.s',
      },
      ctx,
    )
    expect(books).toHaveLength(1)
    expect(books[0]).toMatchObject({
      title: '测试长篇',
      link: 'https://book.example.org/books/id/108',
      image: 'https://book.example.org/c.jpg',
      description: '简介内容',
    })

    const tocUrl = await resolveBookTocUrl(
      '<html></html>',
      `@js:
        var m = String(book.bookUrl).match(/\\/books\\/id\\/(\\d+)/);
        DEMO_ul(source) + "/api/books/" + (m ? m[1] : "") + "/chapters";
      `,
      { ...ctx, baseUrl: books[0].link },
    )
    expect(tocUrl).toBe('https://book.example.org/api/books/108/chapters')

    const chapters = await parseRuleArticlesAsync(
      JSON.stringify({ data: [{ no: 'ch-1', title: '第一章 启程' }] }),
      tocUrl,
      {
        articles: `@js:
          var out = new Packages.java.util.ArrayList();
          var arr = JSON.parse(String(result)).data || [];
          for (var i = 0; i < arr.length; i++) {
            out.add(JSON.stringify({ t: arr[i].title, u: arr[i].no }));
          }
          out;
        `,
        title: '$.t',
        link: '$.u\n@js: DEMO_ul(source) + "/api/chapters/" + result;',
      },
      { ...ctx, baseUrl: tocUrl },
    )
    expect(chapters).toHaveLength(1)
    expect(chapters[0]).toMatchObject({
      title: '第一章 启程',
      link: 'https://book.example.org/api/chapters/ch-1',
    })

    const content = await parseRuleContentAsync(
      JSON.stringify({ data: { content: '第一段正文。\n\n第二段正文。' } }),
      chapters[0].link,
      `@js:
        var j = JSON.parse(String(result));
        if (!j || !j.data) {
          "读取失败";
        } else {
          var t = String(j.data.content);
          t = t.trim();
        }
      `,
      { ...ctx, baseUrl: chapters[0].link },
    )
    expect(content.mode).toBe('clean')
    expect(content.html).toContain('<p>第一段正文。</p>')
    expect(content.html).toContain('<p>第二段正文。</p>')
  })
})
