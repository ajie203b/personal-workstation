import { useEffect, useRef, type MutableRefObject } from 'react'
import { uid } from '@/lib/id'
import type { Action, Tool } from './canvasDraw'
import { transformStrokes } from './lasso'
import type { Stroke } from './types'

/** 手写计算桌面快捷键：撤销/重做、P/E/L/H 切工具、Delete/Backspace 删选区、Ctrl+D 复制选区、Space 临时抓手 */
export function useMathShortcuts(params: {
  toolRef: MutableRefObject<Tool>
  strokesRef: MutableRefObject<Stroke[]>
  selected: string[]
  setTool: (t: Tool) => void
  setSelected: (ids: string[]) => void
  pushAction: (a: Action) => void
  afterChange: (lastStroke?: Stroke) => void
  undo: () => void
  redo: () => void
  deleteSelection: () => void
}) {
  const {
    toolRef,
    strokesRef,
    selected,
    setTool,
    setSelected,
    pushAction,
    afterChange,
    undo,
    redo,
    deleteSelection,
  } = params

  const spacePrevToolRef = useRef<Tool | null>(null)
  const latestRef = useRef({ setTool, setSelected, pushAction })
  latestRef.current = { setTool, setSelected, pushAction }

  useEffect(() => {
    const isInputFocused = (t: HTMLElement | null) =>
      Boolean(t && t.closest('input, textarea, select, [contenteditable="true"], math-field'))
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (isInputFocused(t) || e.isComposing) return
      const k = e.key.toLowerCase()
      const { setTool: applyTool, setSelected: applySelected, pushAction: recordAction } = latestRef.current
      if (e.ctrlKey || e.metaKey) {
        if (k === 'z' && !e.shiftKey) undo()
        else if ((k === 'z' && e.shiftKey) || k === 'y') redo()
        else if (k === 'd' && selected.length) {
          const sel = strokesRef.current.filter((s) => selected.includes(s.id))
          if (!sel.length) return
          const copies = transformStrokes(sel, new Set(selected), 15, 15).map((s) => ({ ...s, id: uid() }))
          strokesRef.current = [...strokesRef.current, ...copies]
          applySelected(copies.map((s) => s.id))
          recordAction({ type: 'add', strokes: copies })
          afterChange()
        } else return
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (e.altKey) return
      if (e.code === 'Space' && !e.repeat) {
        if (toolRef.current !== 'hand') {
          spacePrevToolRef.current = toolRef.current
          applyTool('hand')
        }
        e.preventDefault()
        return
      }
      if (k === 'p' || k === 'b') { applyTool('pen'); applySelected([]) }
      else if (k === 'e') { applyTool('eraser'); applySelected([]) }
      else if (k === 'l' || k === 's') { applyTool('lasso'); applySelected([]) }
      else if (k === 'h') { applyTool('hand'); applySelected([]) }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) {
        e.preventDefault()
        deleteSelection()
      } else if (e.key === 'Escape' && selected.length) {
        applySelected([])
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && spacePrevToolRef.current) {
        latestRef.current.setTool(spacePrevToolRef.current)
        spacePrevToolRef.current = null
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
    }
  }, [undo, redo, selected, afterChange, deleteSelection, strokesRef, toolRef])
}
