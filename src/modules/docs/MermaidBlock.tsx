import { useEffect, useRef, useState } from 'react'

type Mermaid = typeof import('mermaid').default
let engine: Promise<Mermaid> | null = null
let seq = 0
const printJobs = new WeakMap<Element, () => Promise<void>>()

function loadMermaid(): Promise<Mermaid> {
  if (!engine) {
    engine = import('mermaid').then((m) => {
      m.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', fontFamily: 'inherit' })
      return m.default
    })
  }
  return engine
}

export function prepareMermaidPrint(root: Element): Promise<void> | undefined {
  const tasks = [...root.querySelectorAll('[data-pending-diagram]')]
    .flatMap((block) => printJobs.get(block) ?? [])
  if (tasks.length) return Promise.all(tasks.map((render) => render())).then(() => undefined)
}

export function MermaidBlock({ chart }: { chart: string }) {
  const block = useRef<HTMLDivElement>(null)
  const svgTarget = useRef<HTMLDivElement>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    const el = block.current
    if (!el) return
    let alive = true
    let job: Promise<void> | undefined
    const render = () => job ??= (async () => {
      const id = 'mermaid-' + seq++
      try {
        const mermaid = await loadMermaid()
        if (!alive) return
        const { svg } = await mermaid.render(id, chart)
        if (alive && svgTarget.current) {
          svgTarget.current.innerHTML = svg
          el.removeAttribute('data-pending-diagram')
        }
      } catch {
        if (alive) { el.removeAttribute('data-pending-diagram'); setError(true) }
        document.getElementById(id)?.remove()
        document.getElementById('d' + id)?.remove()
      }
    })()
    setError(false)
    el.setAttribute('data-pending-diagram', 'true')
    printJobs.set(el, render)
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { observer?.disconnect(); void render() }
    }, { rootMargin: '500px 0px' })
    if (observer) observer.observe(el)
    else void render()
    return () => {
      alive = false
      printJobs.delete(el)
      observer?.disconnect()
    }
  }, [chart])

  return <div ref={block} className="mermaid-block" role="img" aria-label="图表" data-mermaid-source={chart}>
    <div ref={svgTarget} hidden={error} />
    {error && <pre className="mermaid-fallback">{chart}</pre>}
  </div>
}
