// @vitest-environment jsdom
import { expect, it } from 'vitest'
import linksScript from '../../../../src-tauri/src/web_container_links.js?raw'

it('在当前页激活嵌套的下载按钮、漫画封面、命名新窗口和新窗口表单，保留浏览器默认操作', () => {
  document.body.innerHTML = '<a href="/download" target="_blank"><button>TXT 下载</button></a><a href="/comic" target="comicWin"><img></a><iframe name="player"></iframe><a href="/embed" target="player"><span>帧内</span></a><form method="post" action="/next" target="_blank"><button formtarget="_blank"></button></form>'
  window.eval(linksScript)
  const links = document.querySelectorAll('a')
  for (const link of [links[0], links[1]]) {
    link.addEventListener('click', event => {
      expect(event.defaultPrevented).toBe(false)
      event.preventDefault()
    })
    link.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(link.target).toBe('_self')
  }
  links[2].addEventListener('click', event => event.preventDefault())
  links[2].firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  expect(links[2].target).toBe('player')
  const form = document.querySelector('form')!
  const button = form.querySelector('button')!
  form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, submitter: button }))
  expect(button.getAttribute('formtarget')).toBe('_self')
  expect(form.method).toBe('post')
})
