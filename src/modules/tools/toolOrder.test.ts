import { expect, it } from 'vitest'
import { orderTools } from './toolOrder'

it('按使用频次排序，同频次保持目录顺序，忽略旧手动数据', () => {
  const tools = [{ to: 'a' }, { to: 'b' }, { to: 'new' }]
  expect(orderTools(tools, { b: 3, removed: 99, new: 'invalid' })).toEqual([{ to: 'b' }, { to: 'a' }, { to: 'new' }])
  expect(orderTools(tools, ['b', 'a'])).toEqual(tools)
  expect(orderTools(tools, null)).toEqual(tools)
})
