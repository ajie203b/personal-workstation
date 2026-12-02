// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { expect, it, vi } from 'vitest'
import { usePdfFind } from './usePdfFind'

it.each([false, true])('切换到命中数量相同的关键词时直接跳到新页（使用缓存 %s）', async (indexed) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const cleanup = vi.fn()
  const getPage = vi.fn(async (page: number) => ({
    getTextContent: async () => ({ items: [{ str: page === 1 ? 'alpha' : 'beta' }] }),
    cleanup,
  }))
  const pdf = {
    numPages: 2,
    getPage,
  } as unknown as PDFDocumentProxy
  const scroll = document.createElement('div')
  const scrollTo = vi.fn()
  scroll.scrollTo = scrollTo
  const props = {
    data: new Blob(),
    pdfProxyRef: { current: pdf },
    pageTextCacheRef: { current: new Map<number, Promise<string>>() },
    numPages: 2,
    hasPageRatios: true,
    lo: 1,
    hi: 2,
    dispW: 700,
    findActive: 0,
    scrollRef: { current: scroll },
    pageOffsets: [0, 1000],
    pageH: () => 984,
    setCenter: vi.fn(),
    readIndexedPages: indexed ? async () => ['alpha', 'beta'] : undefined,
  }
  const Reader = ({ query }: { query: string }) => {
    usePdfFind({ ...props, findQuery: query })
    return null
  }

  try {
    await act(async () => root.render(createElement(Reader, { query: 'alpha' })))
    expect(props.setCenter).toHaveBeenCalledExactlyOnceWith(1)
    props.setCenter.mockClear()
    scrollTo.mockClear()

    await act(async () => root.render(createElement(Reader, { query: 'beta' })))
    expect(props.setCenter).toHaveBeenCalledExactlyOnceWith(2)
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 988, behavior: 'smooth' })
    expect(getPage).toHaveBeenCalledTimes(indexed ? 0 : 2)
    expect(cleanup).toHaveBeenCalledTimes(indexed ? 0 : 2)
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
