import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ]
}

function luminance([r, g, b]: [number, number, number]): number {
  const toLin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b)
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = luminance(parseHex(fgHex))
  const l2 = luminance(parseHex(bgHex))
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

function extractVars(css: string, selectorRe: RegExp): Record<string, string> {
  const m = selectorRe.exec(css)
  if (!m) throw new Error(`未找到样式块: ${selectorRe}`)
  const out: Record<string, string> = {}
  for (const line of m[1].split('\n')) {
    const kv = /(--[a-z0-9-]+)\s*:\s*([^;]+);/i.exec(line)
    if (kv) out[kv[1]] = kv[2].trim()
  }
  return out
}

function resolveColor(vars: Record<string, string>, key: string): string {
  let val = vars[key]
  let guard = 0
  while (val?.startsWith('var(') && guard++ < 5) {
    const ref = /var\((--[a-z0-9-]+)\)/i.exec(val)?.[1]
    if (!ref) break
    val = vars[ref]
  }
  return val
}

describe('WCAG 2.1 AA（≥ 4.5:1）双主题颜色对比度门禁', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
  const light = extractVars(css, /:root\s*\{([\s\S]*?)\n\}/)
  const dark = { ...light, ...extractVars(css, /\.dark\s*\{([\s\S]*?)\n\}/) }

  it('浅色模式所有核心文字与状态色在各层级表面均达到 4.5:1', () => {
    const bgs = ['--canvas', '--surface', '--surface-2', '--surface-3']
    const fgs = ['--on-surface', '--on-surface-2', '--primary', '--answer', '--danger']
    for (const bg of bgs) {
      for (const fg of fgs) {
        const ratio = contrastRatio(resolveColor(light, fg), resolveColor(light, bg))
        expect(ratio, `light ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(contrastRatio(resolveColor(light, '--on-primary-action'), resolveColor(light, '--primary-action'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(resolveColor(light, '--on-danger'), resolveColor(light, '--danger'))).toBeGreaterThanOrEqual(4.5)
  })

  it('深色模式所有核心文字、次要灰字与状态色在各层级表面均达到 4.5:1', () => {
    const bgs = ['--canvas', '--surface', '--surface-2', '--surface-3']
    const fgs = ['--on-surface', '--on-surface-2', '--primary', '--answer', '--danger']
    for (const bg of bgs) {
      for (const fg of fgs) {
        const ratio = contrastRatio(resolveColor(dark, fg), resolveColor(dark, bg))
        expect(ratio, `dark ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(contrastRatio(resolveColor(dark, '--on-primary-action'), resolveColor(dark, '--primary-action'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(resolveColor(dark, '--on-danger'), resolveColor(dark, '--danger'))).toBeGreaterThanOrEqual(4.5)
  })

  it('全部 6 套强调色主操作按钮白字对比度达到 4.5:1', () => {
    const accents = ['blue', 'purple', 'pink', 'red', 'orange', 'green']
    for (const name of accents) {
      const mLight = new RegExp(`:root\\[data-accent='${name}'\\]\\s*\\{([^}]+)\\}`).exec(css)
      const mDark = new RegExp(`\\.dark\\[data-accent='${name}'\\]\\s*\\{([^}]+)\\}`).exec(css)
      const lightAction = /--primary-action:\s*(#[0-9a-fA-F]{6})/.exec(mLight?.[1] ?? '')?.[1]
      const darkAction = /--primary-action:\s*(#[0-9a-fA-F]{6})/.exec(mDark?.[1] ?? '')?.[1]
      expect(lightAction).toBeTruthy()
      expect(darkAction).toBeTruthy()
      expect(contrastRatio('#FFFFFF', lightAction!), `light accent ${name}`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio('#FFFFFF', darkAction!), `dark accent ${name}`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
