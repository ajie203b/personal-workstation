// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InfoTip } from './InfoTip'

describe('InfoTip', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    document.body.querySelectorAll('[data-radix-popper-content-wrapper]').forEach(node => node.remove())
  })

  it('opens from an accessible button on click and closes with Escape', async () => {
    await act(async () => {
      root.render(createElement(InfoTip, { label: '同步格式说明', children: 'ZIP 包含附件，JSON 仅包含结构化数据。' }))
    })
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="同步格式说明"]')
    expect(trigger).not.toBeNull()
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => { trigger!.click() })
    await vi.waitFor(() => expect(document.body.textContent).toContain('ZIP 包含附件'))
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await vi.waitFor(() => expect(document.body.textContent).not.toContain('ZIP 包含附件'))
  })

  it('pins on click after mouse hover instead of immediately closing, and ignores touch hover', async () => {
    vi.useFakeTimers()
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
    try {
      await act(async () => {
        root.render(createElement(InfoTip, { label: '同步说明', children: '仅本机加密后上传。' }))
      })
      const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="同步说明"]')!

      // 触控屏笔记本上 touch pointerenter 不应触发悬停定时打开
      await act(async () => {
        trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
        const touchEv = new Event('pointerenter', { bubbles: false })
        Object.defineProperty(touchEv, 'pointerType', { value: 'touch' })
        trigger.dispatchEvent(touchEv)
        vi.advanceTimersByTime(200)
      })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')

      // 鼠标悬停 120ms 打开
      await act(async () => {
        const enterEv = new Event('pointerover', { bubbles: true })
        Object.defineProperty(enterEv, 'pointerType', { value: 'mouse' })
        trigger.dispatchEvent(enterEv)
        vi.advanceTimersByTime(130)
      })
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(document.body.textContent).toContain('仅本机加密后上传。')

      // 悬停状态下点击：钉住气泡而非立刻关闭
      await act(async () => { trigger.click() })
      expect(trigger.getAttribute('aria-expanded')).toBe('true')

      // 鼠标移出后仍保持钉住
      await act(async () => {
        const leaveEv = new Event('pointerout', { bubbles: true })
        Object.defineProperty(leaveEv, 'pointerType', { value: 'mouse' })
        trigger.dispatchEvent(leaveEv)
        vi.advanceTimersByTime(200)
      })
      expect(trigger.getAttribute('aria-expanded')).toBe('true')

      // 再次点击关闭
      await act(async () => { trigger.click() })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    } finally {
      window.matchMedia = origMatchMedia
      vi.useRealTimers()
    }
  })
})
