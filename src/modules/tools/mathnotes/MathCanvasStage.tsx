import type { MutableRefObject, PointerEvent, RefObject } from 'react'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { FirstUseHint } from '@/shared/ui/FirstUseHint'
import { GRID, HAND_FONT, type Action, type ModelState, type OverlayItem, type Tool } from './canvasDraw'
import { EmbeddedGraphLayer, LassoSelectionOverlay, ModelStatusBanner, OverlayAnswer } from './MathNotesOverlay'
import type { EditKind } from './noteSession'
import type { PlotCurve } from './plot'
import type { BlockResult, Box, NoteGraph, Stroke } from './types'

interface MathCanvasStageProps {
  containerRef: RefObject<HTMLDivElement>
  canvasRef: RefObject<HTMLCanvasElement>
  overlayRef: RefObject<HTMLDivElement>
  strokesRef: MutableRefObject<Stroke[]>
  graphsRef: MutableRefObject<NoteGraph[]>
  resultsRef: MutableRefObject<Map<string, BlockResult>>
  graphDrag: MutableRefObject<{ id: string; pointerId: number; x: number; y: number; original: NoteGraph } | null>
  selectionDrag: MutableRefObject<{ pointerId: number; x: number; y: number; before: Stroke[] } | null>
  pageId: string
  zoom: number
  tool: Tool
  showLatex: boolean
  resultMode: 'auto' | 'off' | 'suggest'
  revealed: Set<string>
  overlay: OverlayItem[]
  selected: string[]
  selectionBox: Box | null
  penLocked: boolean
  varList: [string, number][]
  model: ModelState
  percent: number | null
  recognizing: number
  onPointerDown: (e: PointerEvent<HTMLCanvasElement>) => void
  onPointerMove: (e: PointerEvent<HTMLCanvasElement>) => void
  onPointerEnd: (e: PointerEvent<HTMLCanvasElement>) => void
  onReveal: (key: string) => void
  onEditBlock: (key: string) => void
  onRetryBlock: (key: string) => void
  onManualBlock: (key: string) => void
  onMeasure: (key: string, width: number, height: number) => void
  pushAction: (a: Action) => void
  afterChange: (lastStroke?: Stroke) => void
  bump: () => void
  markEdited: (kind: EditKind) => void
  plotFunction: (latex: string, min: number, max: number, tMin: number, tMax: number, centerX?: number, centerY?: number) => Promise<PlotCurve[]>
  onOpenPlot: (graph: NoteGraph, expression: string) => void
  onScaleSelection: (scale: number) => void
  onCopySelection: () => void
  onDeleteSelection: () => void
  onUnlockFinger: () => void
  onOpenSettings: () => void
  onDownloadModel: () => void
  onRetryModel: () => void
  onNewFormula: () => void
}

/** 手写计算主画布与浮层（网格背景、笔迹画布、答案浮层、函数图、套索操作、变量徽标与模型状态条） */
export function MathCanvasStage({
  containerRef,
  canvasRef,
  overlayRef,
  strokesRef,
  graphsRef,
  resultsRef,
  graphDrag,
  selectionDrag,
  pageId,
  zoom,
  tool,
  showLatex,
  resultMode,
  revealed,
  overlay,
  selected,
  selectionBox,
  penLocked,
  varList,
  model,
  percent,
  recognizing,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  onReveal,
  onEditBlock,
  onRetryBlock,
  onManualBlock,
  onMeasure,
  pushAction,
  afterChange,
  bump,
  markEdited,
  plotFunction,
  onOpenPlot,
  onScaleSelection,
  onCopySelection,
  onDeleteSelection,
  onUnlockFinger,
  onOpenSettings,
  onDownloadModel,
  onRetryModel,
  onNewFormula,
}: MathCanvasStageProps) {
  return (
    <div
      ref={containerRef}
      className="relative flex-1 overflow-hidden select-none"
      style={{
        backgroundImage:
          'linear-gradient(color-mix(in srgb, var(--outline) 55%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--outline) 55%, transparent) 1px, transparent 1px)',
        backgroundSize: `${GRID * zoom}px ${GRID * zoom}px`,
      }}
    >
      <TopProgressLine
        active={model.phase === 'loading'}
        progress={model.phase === 'loading' && model.ratio >= 0 ? model.ratio : null}
        label="下载手写识别模型"
      />
      <canvas
        ref={canvasRef}
        className={`absolute inset-0 touch-none ${tool === 'eraser' ? 'cursor-cell' : tool === 'hand' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
        onContextMenu={(e) => e.preventDefault()}
      />
      {/* 答案层：世界坐标，随滚动与缩放整体变换；只有答案本身可点 */}
      <div ref={overlayRef} className="absolute inset-0 pointer-events-none" style={{ transformOrigin: '0 0' }} aria-live="polite">
        {overlay.map((it) => (
          <OverlayAnswer
            key={it.key}
            item={it}
            showLatex={showLatex}
            mode={resultMode}
            revealed={revealed.has(it.key)}
            onReveal={() => onReveal(it.key)}
            onOpen={() => onEditBlock(it.key)}
            onRetry={() => onRetryBlock(it.key)}
            onManual={() => onManualBlock(it.key)}
            onMeasure={onMeasure}
          />
        ))}
        <EmbeddedGraphLayer
          graphs={graphsRef.current}
          graphsRef={graphsRef}
          resultsRef={resultsRef}
          graphDrag={graphDrag}
          zoom={zoom}
          pushAction={pushAction}
          bump={bump}
          markEdited={markEdited}
          plot={plotFunction}
          onOpenPlot={onOpenPlot}
        />
        {selectionBox && tool === 'lasso' && (
          <LassoSelectionOverlay
            selectionBox={selectionBox}
            strokesRef={strokesRef}
            selectionDrag={selectionDrag}
            selected={selected}
            zoom={zoom}
            pushAction={pushAction}
            afterChange={afterChange}
            bump={bump}
            onScale={onScaleSelection}
            onCopy={onCopySelection}
            onDelete={onDeleteSelection}
          />
        )}
      </div>

      {penLocked && (
        <button
          type="button"
          onClick={onUnlockFinger}
          aria-label="允许手指书写"
          className="md:hidden absolute top-2.5 left-1/2 -translate-x-1/2 z-20 inline-flex items-center h-8 px-3 rounded-full border border-primary/40 bg-surface text-primary text-xs font-medium shadow-sm whitespace-nowrap cursor-pointer"
        >
          允许手指书写
        </button>
      )}

      {varList.length > 0 && (
        <div
          aria-label="当前页已定义变量"
          className="absolute top-2.5 left-2.5 z-10 flex flex-wrap items-center gap-1 max-w-[calc(100%-1.25rem)] pointer-events-none"
        >
          {varList.map(([name, val]) => (
            <span
              key={name}
              className="inline-flex items-center rounded-full border border-ok/35 bg-surface px-2 py-0.5 text-xs font-medium text-ok shadow-xs tabular-nums"
            >
              {name} = {Number(val.toPrecision(6))}
            </span>
          ))}
        </div>
      )}

      {!strokesRef.current.length && pageId && (
        <div className="absolute inset-x-0 top-[28%] text-center pointer-events-none px-6 flex flex-col items-center">
          <p className="text-base font-medium text-on-surface-2" style={{ fontFamily: HAND_FONT }}>
            在任意位置写下算式，写完「=」就有答案
          </p>
          <FirstUseHint hintKey="math-canvas-gestures" className="pointer-events-auto mt-2 max-w-lg text-left">
            方程、方程组和不等式不写等号也可计算；用笔来回涂抹可擦除；双指平移缩放；点答案可纠错或绘图。
          </FirstUseHint>
        </div>
      )}

      <ModelStatusBanner
        model={model}
        percent={percent}
        recognizing={recognizing}
        onOpenSettings={onOpenSettings}
        onDownloadModel={onDownloadModel}
        onRetryModel={onRetryModel}
        onNewFormula={onNewFormula}
      />
    </div>
  )
}
