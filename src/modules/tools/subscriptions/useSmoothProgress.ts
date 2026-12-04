import { useEffect, useRef, useState } from 'react'

/**
 * 确定型从左到右进度条控制 Hook：
 * - active=true 时从左端起步，仅单向向右平滑推进（绝不反复来回滚动）；
 * - 若调用方传入真实阶段进度 target（0..1），进度只升不降；
 * - active 变为 false 时立即走满到 1.0（最右端），停留片刻后自然收起。
 */
export function useSmoothProgress(active: boolean, target?: number): {
  visible: boolean
  progress: number
} {
  const [visible, setVisible] = useState(active)
  const [progress, setProgress] = useState(active ? 0.12 : 0)
  const prevActiveRef = useRef(active)

  useEffect(() => {
    const wasActive = prevActiveRef.current
    prevActiveRef.current = active

    if (active) {
      setVisible(true)
      setProgress((cur) => {
        const floor = Math.max(0.12, target ?? 0)
        return wasActive ? Math.max(cur, floor) : floor
      })
      const timer = window.setInterval(() => {
        setProgress((cur) => {
          const cap = Math.max(0.9, Math.min(0.95, target ?? 0.9))
          if (cur >= cap) return cur
          const step = Math.max(0.008, (cap - cur) * 0.14)
          return Math.min(cap, cur + step)
        })
      }, 90)
      return () => window.clearInterval(timer)
    }

    if (wasActive) {
      setProgress(1)
      const hideTimer = window.setTimeout(() => {
        setVisible(false)
        setProgress(0)
      }, 240)
      return () => window.clearTimeout(hideTimer)
    }

    setVisible(false)
    setProgress(0)
  }, [active, target])

  return { visible, progress }
}
