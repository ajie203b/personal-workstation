import { useEffect, useState } from 'react'
import { Button } from '@/shared/ui/Button'
import { Segmented } from '@/shared/ui/Segmented'
import { Dialog } from '@/shared/ui/Sheet'
import { FunctionPlotDialog } from './FunctionPlotDialog'
import { MathEditorDialog } from './MathEditorDialog'
import { MODEL_SOURCES, type ModelSourceConfig, type ModelSourceId } from './recognizer'
import type { FormulaBackendMode, RemoteFormulaConfig, RemoteFormulaProvider } from './remoteFormula'
import type { ModelState } from './canvasDraw'
import type { PlotCurve } from './plot'
import type { AngleMode, BlockResult, ComputeResult, NoteGraph } from './types'

export function MathNotesDialogs({
  editingBlock,
  editBusy,
  pageVariables,
  previewCompute,
  onCloseEdit,
  onSubmitEdit,
  onResetEdit,
  onPlotFromEdit,
  plotOpen,
  plotInput,
  editingGraph,
  onPlotOpenChange,
  plotFunction,
  onInsertGraph,
  renameOpen,
  pageTitle,
  onRenameOpenChange,
  onRenamePage,
  deleteOpen,
  onDeleteOpenChange,
  onConfirmDelete,
  settingsOpen,
  onSettingsOpenChange,
  source,
  onSourceChange,
  onApplySource,
  remoteConfig,
  onRemoteConfigChange,
  resultMode,
  onResultModeChange,
  angleMode,
  onAngleModeChange,
  model,
  percent,
  onReloadModel,
}: {
  editingBlock: BlockResult | null
  editBusy: boolean
  pageVariables?: Record<string, number>
  previewCompute?: (latex: string) => Promise<ComputeResult>
  onCloseEdit: () => void
  onSubmitEdit: (latex: string) => void
  onResetEdit: () => void
  onPlotFromEdit: (latex: string) => void
  plotOpen: boolean
  plotInput: string
  editingGraph?: NoteGraph
  onPlotOpenChange: (open: boolean) => void
  plotFunction: (latex: string, min: number, max: number, tMin: number, tMax: number, centerX?: number, centerY?: number) => Promise<PlotCurve[]>
  onInsertGraph: (
    expression: string,
    range: number,
    tMin: number,
    tMax: number,
    centerX: number,
    centerY: number,
    hiddenCurves?: number[],
  ) => void
  renameOpen: boolean
  pageTitle: string
  onRenameOpenChange: (open: boolean) => void
  onRenamePage: (title: string) => void
  deleteOpen: boolean
  onDeleteOpenChange: (open: boolean) => void
  onConfirmDelete: () => void
  settingsOpen: boolean
  onSettingsOpenChange: (open: boolean) => void
  source: ModelSourceConfig
  onSourceChange: (cfg: ModelSourceConfig) => void
  onApplySource: (cfg: ModelSourceConfig) => void
  remoteConfig?: RemoteFormulaConfig
  onRemoteConfigChange?: (cfg: RemoteFormulaConfig) => void
  resultMode: 'auto' | 'suggest' | 'off'
  onResultModeChange: (mode: 'auto' | 'suggest' | 'off') => void
  angleMode: AngleMode
  onAngleModeChange: (mode: AngleMode) => void
  model: ModelState
  percent: number | null
  onReloadModel: () => void
}) {
  const [titleDraft, setTitleDraft] = useState(pageTitle)
  useEffect(() => {
    if (renameOpen) setTitleDraft(pageTitle)
  }, [renameOpen, pageTitle])

  return (
    <>
      <MathEditorDialog
        open={Boolean(editingBlock)}
        block={editingBlock}
        busy={editBusy}
        angleMode={angleMode}
        variables={pageVariables}
        previewCompute={previewCompute}
        onOpenChange={(v) => {
          if (!v) onCloseEdit()
        }}
        onSubmit={onSubmitEdit}
        onReset={onResetEdit}
        onPlot={onPlotFromEdit}
      />
      <FunctionPlotDialog
        open={plotOpen}
        initial={plotInput}
        initialRange={editingGraph?.range ?? 10}
        initialCenterX={editingGraph?.centerX ?? 0}
        initialCenterY={editingGraph?.centerY ?? 0}
        initialTMin={editingGraph?.tMin ?? 0}
        initialTMax={editingGraph?.tMax ?? Math.PI * 2}
        initialHidden={editingGraph?.hiddenCurves?.join(',') ?? ''}
        onOpenChange={onPlotOpenChange}
        plot={plotFunction}
        onInsert={onInsertGraph}
      />

      <Dialog open={renameOpen} onOpenChange={onRenameOpenChange} title="重命名页面" description="为当前数学笔记页起一个方便查找的名称。">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            const next = titleDraft.trim()
            if (next) {
              onRenamePage(next)
              onRenameOpenChange(false)
            }
          }}
        >
          <input
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            maxLength={60}
            aria-label="页面名称"
            className="h-10 rounded-sm border border-outline bg-surface-2 px-3 text-sm outline-none focus:border-primary/60"
          />
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="outline" className="h-9 px-4" onClick={() => onRenameOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" className="h-9 px-4" disabled={!titleDraft.trim()}>
              保存
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={onDeleteOpenChange} title="删除这一页？" description="本页的笔迹和识别结果都会删除，无法恢复。">
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" className="h-9 px-4" onClick={() => onDeleteOpenChange(false)}>
            取消
          </Button>
          <Button variant="destructive" className="h-9 px-4" onClick={onConfirmDelete}>
            删除
          </Button>
        </div>
      </Dialog>

      <Dialog open={settingsOpen} onOpenChange={onSettingsOpenChange} title="识别设置" description="默认在本机离线运行，可选配云端公式识别提升潦草手写与复杂矩阵准确率。">
        <div className="flex flex-col gap-3">
          {remoteConfig && onRemoteConfigChange && (
            <div className="flex flex-col gap-2 rounded-md border border-outline bg-surface-2/60 p-3">
              <div className="flex flex-col gap-1.5">
                <p className="text-caption font-medium">识别后端模式</p>
                <Segmented<FormulaBackendMode>
                  options={[
                    { value: 'local', label: '纯离线' },
                    { value: 'hybrid', label: '混合增强' },
                    { value: 'cloud', label: '云端优先' },
                  ]}
                  value={remoteConfig.mode}
                  onChange={(mode) => onRemoteConfigChange({ ...remoteConfig, mode })}
                  size="sm"
                  ariaLabel="识别后端模式"
                />
                <p className="text-xs text-on-surface-2">
                  {remoteConfig.mode === 'local'
                    ? '完全在本机识别，笔迹绝不上传。'
                    : remoteConfig.mode === 'hybrid'
                      ? '本地优先；低置信度或算式出错时自动走云端高精度兜底（密钥仅存本机，不进同步/备份）。'
                      : '优先云端高精度识别，离线或超时时自动回退本地模型（密钥仅存本机，不进同步/备份）。'}
                </p>
              </div>
              {remoteConfig.mode !== 'local' && (
                <div className="flex flex-col gap-2 pt-1 border-t border-outline/60">
                  <Segmented<RemoteFormulaProvider>
                    options={[
                      { value: 'simpletex', label: 'SimpleTex' },
                      { value: 'openai-vision', label: 'OpenAI 兼容视觉' },
                    ]}
                    value={remoteConfig.provider}
                    onChange={(provider) => onRemoteConfigChange({ ...remoteConfig, provider })}
                    size="sm"
                    ariaLabel="云端公式服务"
                  />
                  <input
                    type="password"
                    value={remoteConfig.apiKey}
                    onChange={(e) => onRemoteConfigChange({ ...remoteConfig, apiKey: e.target.value })}
                    placeholder={remoteConfig.provider === 'simpletex' ? '粘贴 SimpleTex Token（UAT）' : '粘贴 API Key（sk-...）'}
                    aria-label="云端公式识别密钥"
                    className="h-9 rounded-sm border border-outline bg-surface px-3 text-caption outline-none focus:border-primary/60"
                  />
                  {remoteConfig.provider === 'openai-vision' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        value={remoteConfig.endpoint}
                        onChange={(e) => onRemoteConfigChange({ ...remoteConfig, endpoint: e.target.value })}
                        placeholder="https://api.openai.com/v1"
                        aria-label="接口地址"
                        className="h-9 rounded-sm border border-outline bg-surface px-3 text-caption outline-none focus:border-primary/60"
                      />
                      <input
                        value={remoteConfig.model}
                        onChange={(e) => onRemoteConfigChange({ ...remoteConfig, model: e.target.value })}
                        placeholder="gpt-4o-mini / gemini-2.5-flash"
                        aria-label="模型名称"
                        className="h-9 rounded-sm border border-outline bg-surface px-3 text-caption outline-none focus:border-primary/60"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <p className="text-caption font-medium">模型下载源</p>
            <Segmented<ModelSourceId>
              options={MODEL_SOURCES.map((s) => ({ value: s.id, label: s.label }))}
              value={source.preferred}
              onChange={(v) => onApplySource({ ...source, preferred: v })}
              size="sm"
              ariaLabel="模型下载源"
            />
            <p className="text-xs text-on-surface-2">
              {MODEL_SOURCES.find((s) => s.id === source.preferred)?.hint}；首选源失败会按 GitHub → Hugging Face → hf-mirror 自动换下一个。
            </p>
            {source.preferred === 'custom' && (
              <input
                value={source.customBase ?? ''}
                onChange={(e) => onSourceChange({ ...source, customBase: e.target.value })}
                onBlur={() => onApplySource(source)}
                placeholder="https://…/pix2text-mfr-1.5（目录下放 encoder_model.onnx、decoder_model.onnx、tokenizer.json）"
                className="h-9 rounded-sm border border-outline bg-surface-2 px-3 text-caption outline-none focus:border-primary/60"
              />
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <p className="text-caption font-medium">计算结果</p>
            <Segmented<'auto' | 'suggest' | 'off'>
              options={[
                { value: 'auto', label: '自动显示' },
                { value: 'suggest', label: '点击显示' },
                { value: 'off', label: '关闭' },
              ]}
              value={resultMode}
              onChange={onResultModeChange}
              size="sm"
              ariaLabel="计算结果显示方式"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <p className="text-caption font-medium">三角函数角度单位</p>
            <Segmented<AngleMode>
              options={[
                { value: 'rad', label: '弧度 (RAD)' },
                { value: 'deg', label: '角度 (DEG)' },
              ]}
              value={angleMode}
              onChange={onAngleModeChange}
              size="sm"
              ariaLabel="三角函数角度单位"
            />
          </div>
          <div className="rounded-md bg-surface-2 px-3 py-2 text-xs text-on-surface-2 leading-relaxed">
            {model.phase === 'ready' && <>模型已就绪 · 推理后端 {model.backend === 'webgpu' ? 'WebGPU' : 'WASM（CPU）'}</>}
            {model.phase === 'loading' && (
              <>
                正在下载 {model.file || '模型'}
                {percent != null ? ` · ${percent}%` : ''}
              </>
            )}
            {model.phase === 'error' && <span className="text-danger">{model.message}</span>}
            {model.phase === 'idle' && <>模型未加载</>}
          </div>
          <div className="flex justify-end gap-2">
            {model.phase !== 'ready' && model.phase !== 'loading' && (
              <Button variant="primary" className="h-9 px-4" onClick={onReloadModel}>
                重新加载模型
              </Button>
            )}
            <Button variant="outline" className="h-9 px-4" onClick={() => onSettingsOpenChange(false)}>
              完成
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  )
}
