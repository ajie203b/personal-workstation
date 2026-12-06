import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { useUi, type Theme, type ThemeMode } from '@/stores/ui'
import { prefersReducedMotion } from '@/lib/motion'

/** 主题三档：跟随系统 / 固定浅色 / 固定深色（system 档实时监听系统切换） */
const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches
const appAppearance = registerPlugin<{ setBackground(options: { dark: boolean }): Promise<void> }>('AppAppearance')
let lastAndroidDark: boolean | undefined

function syncAndroidTheme(dark: boolean) {
  if (Capacitor.getPlatform() !== 'android' || lastAndroidDark === dark) return
  lastAndroidDark = dark
  const style = dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light
  void Promise.allSettled([appAppearance.setBackground({ dark }), SystemBars.setStyle({ style })])
}

function resolveTheme(): 'light' | 'dark' {
  const mode = useUi.getState().themeMode
  return mode === 'system' ? (systemDark() ? 'dark' : 'light') : mode
}

function apply() {
  const { accent, motion } = useUi.getState()
  const resolved = resolveTheme()
  const dark = resolved === 'dark'
  // 同步派生 theme：让侧栏主题按钮等只读场景在「跟随系统」档也显示正确状态
  if (useUi.getState().theme !== resolved) useUi.setState({ theme: resolved })
  const root = document.documentElement
  root.classList.add('theme-transition')
  root.classList.toggle('dark', dark)
  syncAndroidTheme(dark)
  root.dataset.accent = accent
  delete root.dataset.density
  root.classList.toggle('no-motion', !motion)
  setTimeout(() => root.classList.remove('theme-transition'), 300)
  // 同步 meta theme-color
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    const canvas = getComputedStyle(root).getPropertyValue('--canvas').trim() || (dark ? '#12151C' : '#F6F7F9')
    meta.setAttribute('content', canvas)
  }
}

function runThemeTransition(mutate: () => void) {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> }
  }
  const reduced = prefersReducedMotion() || !useUi.getState().motion
  if (!doc.startViewTransition || reduced) {
    mutate()
    apply()
    return
  }
  try {
    doc.startViewTransition(() => {
      flushSync(() => mutate())
      apply()
    }).finished.catch(() => { /* 转场被打断不影响状态已生效 */ })
  } catch {
    // 页面已有进行中的转场时 startViewTransition 会抛错：直接同步落状态，别吞掉切换
    mutate()
    apply()
  }
}

/**
 * 主题切换：可用时走 View Transitions 的交叉淡入（macOS 气质，不再圆形扩散），
 * 不支持 / 减弱动效时保持原来的全站过渡，功能完全一致。
 */
export function setThemeWithTransition(next: Theme) {
  runThemeTransition(() => useUi.getState().setTheme(next))
}

export function setThemeModeWithTransition(next: ThemeMode) {
  runThemeTransition(() => useUi.getState().setThemeMode(next))
}

/** 应用主题 + 强调色 + 动效开关；system 档监听系统外观变化 */
export function useThemeEffect() {
  const themeMode = useUi((s) => s.themeMode)
  const accent = useUi((s) => s.accent)
  const motion = useUi((s) => s.motion)
  useEffect(() => {
    apply()
    if (themeMode !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => apply()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [themeMode, accent, motion])
}
