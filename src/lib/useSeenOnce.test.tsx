// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db/db'
import { useSeenOnce } from './useSeenOnce'
import { FirstUseHint } from '@/shared/ui/FirstUseHint'

function Hint({ hintKey }: { hintKey: string }) {
  const { showHint, dismissHint } = useSeenOnce(hintKey)
  return createElement('button', { type: 'button', onClick: dismissHint }, showHint ? '拖拽任务到日期格可改期' : '提示未显示')
}

describe('useSeenOnce', () => {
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
  })

  it('shows and records a hint once, then keeps it hidden after remount', async () => {
    const hintKey = 'calendar-drag-test'
    await act(async () => { root.render(createElement(Hint, { hintKey })) })
    await act(async () => {
      for (let attempt = 0; attempt < 50 && container.textContent !== '拖拽任务到日期格可改期'; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    })
    expect(container.textContent).toBe('拖拽任务到日期格可改期')
    await vi.waitFor(async () => expect((await db.settings.get(`uiHintSeen:${hintKey}`))?.value).toBe(true))

    await act(async () => { container.querySelector('button')!.click() })
    expect(container.textContent).toBe('提示未显示')

    await act(async () => { root.unmount() })
    root = createRoot(container)
    await act(async () => { root.render(createElement(Hint, { hintKey })) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(container.textContent).toBe('提示未显示')
  })

  it('renders the shared first-use hint and dismisses it', async () => {
    await act(async () => {
      root.render(createElement(FirstUseHint, { hintKey: 'shared-first-use-test', children: '双指平移缩放' }))
    })
    await act(async () => {
      for (let attempt = 0; attempt < 50 && !container.textContent?.includes('双指平移缩放'); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    })
    expect(container.textContent).toContain('双指平移缩放')

    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="关闭操作提示"]')!.click() })
    expect(container.textContent).not.toContain('双指平移缩放')
  })
})
