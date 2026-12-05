import { Check } from 'lucide-react'
import { useUi, type Accent, type ThemeMode } from '@/stores/ui'
import { setThemeModeWithTransition } from '@/shared/theme'
import { JellySwitch } from '@/shared/ui/JellySwitch'
import { InfoTip } from '@/shared/ui/InfoTip'
import { Segmented } from '@/shared/ui/Segmented'

/** Apple 系统设置 × Material 3 表现力强调色（与 index.css 中 data-accent 调板一致） */
const ACCENTS: { value: Accent; color: string; label: string }[] = [
  { value: 'blue', color: '#2563EB', label: '蓝色' },
  { value: 'purple', color: '#7C3AED', label: '紫色' },
  { value: 'pink', color: '#DB2777', label: '粉色' },
  { value: 'red', color: '#E11D48', label: '红色' },
  { value: 'orange', color: '#D97706', label: '橙色' },
  { value: 'green', color: '#059669', label: '绿色' },
]

export function AppearanceTab() {
  const themeMode = useUi((s) => s.themeMode)
  const accent = useUi((s) => s.accent)
  const setAccent = useUi((s) => s.setAccent)
  const motion = useUi((s) => s.motion)
  const setMotion = useUi((s) => s.setMotion)
  const haptics = useUi((s) => s.haptics)
  const setHaptics = useUi((s) => s.setHaptics)
  const sidebarCollapsed = useUi((s) => s.sidebarCollapsed)
  const setSidebarCollapsed = useUi((s) => s.setSidebarCollapsed)
  const hiddenNavPaths = useUi((s) => s.hiddenNavPaths)
  const toggleHiddenNavPath = useUi((s) => s.toggleHiddenNavPath)
  const resetHiddenNavPaths = useUi((s) => s.resetHiddenNavPaths)

  return (
    <div className="flex flex-col gap-4 max-w-xl">
      <section className="card p-4">
        <h2 className="text-sm font-semibold mb-3">主题</h2>
        <Segmented
          ariaLabel="主题模式"
          asRadio
          touchSized
          value={themeMode}
          onChange={(v) => setThemeModeWithTransition(v as ThemeMode)}
          options={[
            { value: 'system', label: '跟随系统' },
            { value: 'light', label: '浅色' },
            { value: 'dark', label: '深色' },
          ]}
        />
      </section>

      <section className="card p-4">
        <h2 className="text-sm font-semibold mb-3">强调色</h2>
        <div className="flex flex-wrap gap-1.5">
          {ACCENTS.map((a) => {
            const active = accent === a.value
            return (
              <button
                key={a.value}
                type="button"
                title={a.label}
                aria-label={`强调色：${a.label}`}
                aria-pressed={active}
                onClick={() => setAccent(a.value)}
                className="grid size-11 place-items-center rounded-full press transition-transform duration-[var(--dur-1)] hover:scale-110 cursor-pointer"
              >
                <span
                  aria-hidden
                  className="grid place-items-center size-7.5 rounded-full text-white transition-shadow duration-[var(--dur-2)]"
                  style={{
                    background: `radial-gradient(circle at 32% 28%, color-mix(in srgb, ${a.color} 78%, white), ${a.color} 72%)`,
                    boxShadow: active
                      ? `0 0 0 2.5px var(--surface), 0 0 0 4.5px ${a.color}, 0 6px 14px -4px ${a.color}`
                      : 'inset 0 1px 1px rgba(255,255,255,0.45), 0 2px 6px -2px rgba(15,23,42,0.22)',
                  }}
                >
                  {active && <Check size={16} strokeWidth={2.8} />}
                </span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="card p-4 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">动效</h2>
        </div>
        <JellySwitch checked={motion} onChange={() => setMotion(!motion)} label="动效" />
      </section>

      <section className="card p-4 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold inline-flex items-center gap-1">触觉反馈
            <InfoTip label="触觉反馈说明">勾选、拖拽、长按确认时轻振；没有振动马达的设备不受影响。</InfoTip>
          </h2>
        </div>
        <JellySwitch checked={haptics} onChange={() => setHaptics(!haptics)} label="触觉反馈" />
      </section>

      <section className="card p-4 hidden md:flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">桌面侧栏默认收起</h2>
        </div>
        <JellySwitch checked={sidebarCollapsed} onChange={() => setSidebarCollapsed(!sidebarCollapsed)} label="侧栏默认收起" />
      </section>

      <section className="card p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold inline-flex items-center gap-1">极简工作台导航
              <InfoTip label="隐藏导航后的入口">隐藏后仍可通过全局搜索进入。</InfoTip>
            </h2>
          </div>
          {hiddenNavPaths.length > 0 && (
            <button
              type="button"
              onClick={resetHiddenNavPaths}
              className="shrink-0 text-xs text-primary hover:underline cursor-pointer"
            >
              恢复全部
            </button>
          )}
        </div>
        {([
          { path: '/tools', label: '显示「工具中心」', hint: 'PDF、OCR、手写计算、证件照、二维码等小工具' },
          { path: '/stats', label: '显示「统计与模型额度」', hint: '热力图、专注周报、AI 会员与 API 额度管理' },
        ] as const).map((item) => {
          const shown = !hiddenNavPaths.includes(item.path)
          return (
            <div key={item.path} className="flex items-center justify-between gap-4 pt-2 border-t border-outline/60">
              <div>
                <p className="text-caption font-medium">{item.label}</p>
                <p className="text-xs text-on-surface-2 mt-0.5">{item.hint}</p>
              </div>
              <JellySwitch
                checked={shown}
                onChange={() => toggleHiddenNavPath(item.path)}
                label={item.label}
              />
            </div>
          )
        })}
      </section>
    </div>
  )
}
