import { expect, it } from 'vitest'
import {
  displayPath,
  fileName,
  isPathInside,
  localFileKind,
  localLink,
  parentPath,
  parseLocalFileUri,
  relativePathFrom,
  sortLocalEntries,
} from './localMarkdown'

it('保留中文、空格和 Windows 路径，相对链接交给原生路径校验', () => {
  expect(fileName('D:\\笔记\\章节.md')).toBe('章节.md')
  expect(parentPath('D:\\笔记\\章节.md')).toBe('D:\\笔记\\')
  expect(localLink('D:\\笔记\\章节.md', './子目录/说明%20书.md#标题')).toEqual({ path: 'D:\\笔记\\./子目录/说明 书.md', hash: '标题' })
})
it('外部协议、绝对路径和损坏的编码不会当本地相对链接', () => {
  for (const href of ['https://example.com/a.md', 'javascript:alert(1)', 'file:///c:/secret', '/secret.md', '#标题', '%xx']) expect(localLink('D:\\a.md', href)).toBeNull()
})

it('资源管理器返回的 Windows 扩展路径先消解点段与正斜杠', () => {
  expect(localLink('\\\\?\\D:\\笔记\\章节\\a.md', '../资料/说明%20书.md#标题')).toEqual({ path: '\\\\?\\D:\\笔记\\资料\\说明 书.md', hash: '标题' })
  expect(localLink('\\\\?\\UNC\\server\\share\\笔记\\a.md', './b.md')).toEqual({ path: '\\\\?\\UNC\\server\\share\\笔记\\b.md', hash: '' })
})

it('支持路径展示清洗、子树关系判定、显式 file URI 解析与自然排序', () => {
  expect(displayPath('\\\\?\\D:\\AAA-resource\\毕业设计')).toBe('D:\\AAA-resource\\毕业设计')
  expect(displayPath('\\\\?\\UNC\\srv\\share\\doc.md')).toBe('\\\\srv\\share\\doc.md')
  expect(isPathInside('\\\\?\\d:\\毕业设计\\开题准备\\手册.md', '\\\\?\\D:\\毕业设计')).toBe(true)
  expect(isPathInside('D:\\毕业设计2\\a.md', 'D:\\毕业设计')).toBe(false)
  expect(relativePathFrom('\\\\?\\D:\\毕业设计', '\\\\?\\D:\\毕业设计\\开题准备\\手册配图')).toBe('开题准备/手册配图')
  expect(parseLocalFileUri('file:///D:/%E6%AF%95%E4%B8%9A%E8%AE%BE%E8%AE%A1/paper.pdf#page=2')).toEqual({
    path: 'D:\\毕业设计\\paper.pdf',
    hash: 'page=2',
  })
  expect(localFileKind('fig1.png')).toBe('image')
  expect(localFileKind('train.py')).toBe('text')
  expect(localFileKind('sheet.xlsx')).toBeUndefined()
  const sorted = sortLocalEntries([
    { name: '第10章.md', directory: false },
    { name: '开题准备', directory: true },
    { name: '第2章.md', directory: false },
    { name: '参考文献', directory: true },
  ])
  expect(sorted.map(item => item.name)).toEqual(['参考文献', '开题准备', '第2章.md', '第10章.md'])
})
