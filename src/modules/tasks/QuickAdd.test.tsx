// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

const { addTask } = vi.hoisted(() => ({ addTask: vi.fn() }))
vi.mock('@/db/tasks', () => ({ addTask }))
import { QuickAdd } from './QuickAdd'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { document.body.innerHTML = ''; vi.resetAllMocks() })

it('预览并保存重复任务的所有打卡时间', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  addTask.mockResolvedValueOnce({})
  await act(async () => root.render(<QuickAdd />))
  const input = host.querySelector('input')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(input, '每天8点、21点 喝水')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(host.textContent).toContain('08:00 / 21:00')
  await act(async () => host.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
  expect(addTask).toHaveBeenCalledWith(expect.objectContaining({
    title: '喝水', dueTime: '08:00', repeatTimes: ['08:00', '21:00'],
  }))
  act(() => root.unmount())
})

it('平板可以点击添加，保存失败后保留输入', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  addTask.mockRejectedValueOnce(new Error('写入失败')).mockResolvedValueOnce({})
  await act(async () => root.render(<QuickAdd />))
  const input = host.querySelector('input')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { setValue.call(input, '平板任务'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  const button = host.querySelector<HTMLButtonElement>('button[type=submit]')!
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  expect(input.value).toBe('平板任务')
  await act(async () => button.click())
  expect(addTask).toHaveBeenCalledTimes(2)
  expect(input.value).toBe('')
  act(() => root.unmount())
})

it('输入含日期/优先级/标签时渲染内联高亮镜像层，纯文本时不启用镜像层', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<QuickAdd />))
  const input = host.querySelector('input')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!

  await act(async () => {
    setValue.call(input, '买牛奶')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(host.querySelector('[data-quickadd-highlight]')).toBeNull()

  await act(async () => {
    setValue.call(input, '明天14:00 交报告 P1 #工作')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const mirror = host.querySelector('[data-quickadd-highlight]')
  expect(mirror).not.toBeNull()
  expect(mirror?.textContent).toBe('明天14:00 交报告 P1 #工作')
  expect(mirror?.querySelector('[data-token="date"]')?.textContent).toBe('明天')
  expect(mirror?.querySelector('[data-token="time"]')?.textContent).toBe('14:00')
  expect(mirror?.querySelector('[data-token="priority"]')?.textContent).toBe('P1')
  expect(mirror?.querySelector('[data-token="tag"]')?.textContent).toBe('#工作')
  act(() => root.unmount())
})
