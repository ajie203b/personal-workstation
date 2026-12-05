import { useState } from 'react'
import { Activity, LayoutGrid } from 'lucide-react'
import { Button } from '@/shared/ui/Button'
import { InfoTip } from '@/shared/ui/InfoTip'
import { getCurrentVersion } from '@/lib/appUpdate'
import { isNative } from '@/lib/native'
import { supportsInAppUpdate } from '@/lib/appUpdateClient'
import { clearWebVitals, loadWebVitalsSnapshot, type VitalRating } from '@/lib/webVitals'
import { AppUpdateCard } from '@/shared/AppUpdate'
import { BrandMark } from '@/shared/BrandMark'

const RATING_CLS: Record<VitalRating, string> = {
  good: 'text-ok',
  'needs-improvement': 'text-answer',
  poor: 'text-danger',
}

export function AboutTab() {
  const [vitals, setVitals] = useState(() => loadWebVitalsSnapshot())

  return (
    <div className="flex flex-col gap-4 max-w-xl">
      <section className="card flex items-start gap-3 p-4">
        <BrandMark />
        <div>
          <h2 className="text-lg font-semibold">Kairos</h2>
        </div>
      </section>
      {supportsInAppUpdate() ? <AppUpdateCard /> : (
        <section className="card p-4">
          <h2 className="text-sm font-semibold mb-1.5">软件版本</h2>
          <p className="text-caption text-on-surface-2">当前版本 {getCurrentVersion()} · 开发预览</p>
        </section>
      )}

      {isNative() ? (
        <>
          <section className="card p-4">
            <h2 className="text-sm font-semibold mb-1.5 inline-flex items-center gap-1.5">
              <LayoutGrid size={16} className="text-on-surface-2" /> 桌面 / 负一屏小组件
              <InfoTip label="小米小组件说明">
                小米主池的占位提示不是应用故障。请从「安卓小组件」分类添加；找不到入口时，先更新「系统桌面 / 智能助理」。
              </InfoTip>
            </h2>
            <details className="group">
              <summary className="cursor-pointer select-none text-xs text-primary">如何添加</summary>
              <ol className="mt-2.5 flex flex-col gap-1.5 text-caption text-on-surface-2 leading-relaxed list-decimal pl-4">
                <li>桌面：长按空白处 →「添加工具 / 小组件」→ 找到「Kairos · 今日待办」拖出来。</li>
                <li>小米负一屏：右滑到最左 →「+」→「小部件」→ 底部「安卓小组件」→「今日待办」。</li>
                <li>格子可以拉宽：2×2 显示 3 条，4×2 显示 4 条。</li>
              </ol>
            </details>
          </section>

          <section className="card p-4">
            <h2 className="text-sm font-semibold mb-1.5">卸载提醒</h2>
            <p className="text-caption text-p1 leading-relaxed">卸载应用会同时删除数据，请先备份。</p>
          </section>
        </>
      ) : null}

      <section className="card p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
            <Activity size={16} className="text-primary" aria-hidden /> 本机响应观测（Web Vitals）
            <InfoTip label="本机响应观测说明">仅保存在本机，不上报外网。交互响应 INP 目标 ≤ 200ms。</InfoTip>
          </h2>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setVitals(loadWebVitalsSnapshot())}>刷新</Button>
            {vitals.recent.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => { clearWebVitals(); setVitals(loadWebVitalsSnapshot()) }}>清空</Button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-sm border border-outline bg-surface-2/70 px-2.5 py-2">
            <p className="text-xs text-on-surface-2">最差 INP</p>
            <p className={`text-sm font-semibold tabular-nums mt-0.5 ${vitals.worstInp ? RATING_CLS[vitals.worstInp.rating] : 'text-on-surface-2'}`}>
              {vitals.worstInp ? `${vitals.worstInp.value}ms` : '待采样'}
            </p>
            {vitals.worstInp && <p className="text-xs text-on-surface-2 truncate">{vitals.worstInp.route}</p>}
          </div>
          <div className="rounded-sm border border-outline bg-surface-2/70 px-2.5 py-2">
            <p className="text-xs text-on-surface-2">首屏 LCP</p>
            <p className={`text-sm font-semibold tabular-nums mt-0.5 ${vitals.latest.LCP ? RATING_CLS[vitals.latest.LCP.rating] : 'text-on-surface-2'}`}>
              {vitals.latest.LCP ? `${vitals.latest.LCP.value}ms` : '待采样'}
            </p>
          </div>
          <div className="rounded-sm border border-outline bg-surface-2/70 px-2.5 py-2">
            <p className="text-xs text-on-surface-2">布局抖动 CLS</p>
            <p className={`text-sm font-semibold tabular-nums mt-0.5 ${vitals.latest.CLS ? RATING_CLS[vitals.latest.CLS.rating] : 'text-on-surface-2'}`}>
              {vitals.latest.CLS ? String(vitals.latest.CLS.value) : '待采样'}
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}
