// @vitest-environment jsdom
import { Script } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { RichHtmlSandboxFrame } from './RichHtmlSandboxFrame'

vi.mock('./containerBridge', () => ({ fetchSubscriptionUrl: vi.fn() }))

test('the bridge injected into the iframe srcDoc is valid JavaScript', () => {
  const markup = renderToStaticMarkup(createElement(RichHtmlSandboxFrame, {
    title: 'Subscription test',
    html: '<a href="./next">Next</a>',
    baseUrl: 'https://example.com/articles/current',
  }))
  const output = new DOMParser().parseFromString(markup, 'text/html')
  const srcDoc = output.querySelector('iframe')?.getAttribute('srcdoc')
  expect(srcDoc).toBeTruthy()
  const frame = new DOMParser().parseFromString(srcDoc ?? '', 'text/html')
  const bridge = frame.querySelector('script[data-kairos-bridge]')?.textContent
  expect(bridge).toBeTruthy()
  expect(() => new Script(bridge ?? '')).not.toThrow()
})
