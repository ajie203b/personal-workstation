import { describe, expect, it } from 'vitest'
import {
  applyRuleRegex,
  inspectCatalogQuality,
  inspectChapterContent,
  isBlockedPaidReadingSource,
  isSafeRuleRegex,
  splitRuleRegex,
} from './readingContentGuard'

describe('readingContentGuard', () => {
  it('拦截常见商业付费站、原站跳转站与受限域名', () => {
    expect(isBlockedPaidReadingSource('https://book.zongheng.com/', '纵横中文网')).toBe(true)
    expect(isBlockedPaidReadingSource('https://www.17k.com/', '17K小说网')).toBe(true)
    expect(isBlockedPaidReadingSource('https://m.zhulang.com/', '逐浪小说')).toBe(true)
    expect(isBlockedPaidReadingSource('https://www.zhuishushenqi.com/', '追书神器')).toBe(true)
    expect(isBlockedPaidReadingSource('https://m.po18.xyz/', '测试')).toBe(true)
    expect(isBlockedPaidReadingSource('https://weread.qq.com/', '微信读书')).toBe(true)
    expect(isBlockedPaidReadingSource('https://www.freebooks.example/', '普通免费小说站', '免费')).toBe(false)
  })

  it('识别付费墙、原站转码、防盗占位、未完待续截断与过短正文', () => {
    expect(inspectChapterContent('本章为VIP章节，请订阅本章后阅读完整内容。', '第100章')).toMatchObject({ ok: false, issue: 'paywall' })
    expect(inspectChapterContent('当前页面正在转码，请点击前往原站查看原文链接。', '第100章')).toMatchObject({ ok: false, issue: 'redirect' })
    expect(inspectChapterContent('内容正在手打中，请稍后刷新重试。', '第100章')).toMatchObject({ ok: false, issue: 'anticrawl' })
    expect(inspectChapterContent('这是一段短正文。'.repeat(20) + '\n本章未完，请点击下一页继续阅读', '第100章')).toMatchObject({ ok: false, issue: 'truncated' })
    expect(inspectChapterContent('只有十几个字的正文', '第100章')).toMatchObject({ ok: false, issue: 'too_short' })
    expect(inspectChapterContent('新书《廓晋》已经在起点发布了，欢迎大家去收藏支持一下！', '新书已发《廓晋》', { minChars: 50, allowShortHeading: true })).toMatchObject({ ok: true })
    expect(inspectChapterContent('这是一段完整的免费小说章节正文内容，情节流畅自然。'.repeat(12), '第100章')).toMatchObject({ ok: true })
  })

  it('拦截含付费章节或严重断层的目录', () => {
    const paidCatalog = inspectCatalogQuality({
      chapterCount: 20,
      catalogComplete: true,
      chapters: [
        ...Array.from({ length: 15 }, (_, i) => ({ itemId: `f-${i}`, title: `第${i + 1}章 免费`, index: i + 1, locked: false, paid: false })),
        ...Array.from({ length: 5 }, (_, i) => ({ itemId: `v-${i}`, title: `第${i + 16}章 VIP`, index: i + 16, locked: true, paid: true })),
      ],
    })
    expect(paidCatalog.ok).toBe(false)

    const gappedCatalog = inspectCatalogQuality({
      chapterCount: 20,
      catalogComplete: true,
      chapters: [
        ...Array.from({ length: 19 }, (_, i) => ({ itemId: `c-${i}`, title: `第${i + 1}章`, index: i + 1, locked: false, paid: false })),
        { itemId: 'c-last', title: '第800章 大结局', index: 20, locked: false, paid: false },
      ],
    })
    expect(gappedCatalog.ok).toBe(false)

    const cleanCatalog = inspectCatalogQuality({
      chapterCount: 20,
      catalogComplete: true,
      chapters: Array.from({ length: 20 }, (_, i) => ({ itemId: `c-${i}`, title: `第${i + 1}章 正文`, index: i + 1, locked: false, paid: false })),
    })
    expect(cleanCatalog.ok).toBe(true)
  })

  it('安全解析并执行 ##regex##replacement 且拒绝潜在回溯炸弹正则', () => {
    const parsed = splitRuleRegex('#content@text##广告文案|请收藏本站##')
    expect(parsed.baseRule).toBe('#content@text')
    expect(applyRuleRegex('正文第一段\n广告文案\n正文第二段请收藏本站', parsed)).toBe('正文第一段\n\n正文第二段')
    expect(isSafeRuleRegex('(a+)+b')).toBe(false)
    expect(isSafeRuleRegex('请记住本站域名.*')).toBe(true)
  })
})
