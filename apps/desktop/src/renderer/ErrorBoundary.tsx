/**
 * 渲染错误边界（P1-11）：卡片渲染抛错或 lazy chunk 加载失败时只降级这一块，
 * 而不是整个窗口白屏。`variant="screen"` 是根级全屏兜底；`variant="area"` 包住主要
 * 内容区（含 Suspense 的懒加载内容），错误只影响它自己的区域，侧栏等其他部分照常可用。
 *
 * 用法：类组件才能用 `getDerivedStateFromError`；外层函数组件只负责取翻译文案。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

export interface ErrorBoundaryProps {
  readonly children: ReactNode
  /** 键变化时自动清除错误并重试一次（如切换会话后旧卡片的错误不应残留）。 */
  readonly resetKey?: string | undefined
  /** `screen`：根级全屏兜底；`area`：只占主要内容区。 */
  readonly variant: 'area' | 'screen'
}

interface ClassProps extends ErrorBoundaryProps {
  readonly title: string
  readonly hint: string
  readonly retryLabel: string
  readonly reloadLabel: string
}

const BUTTON =
  'flex h-7 items-center rounded-item px-2 text-note font-medium outline-none ' +
  'focus-visible:ring-1 focus-visible:ring-accent'
const PRIMARY = `${BUTTON} bg-ink text-ink-fg hover:opacity-85`
const SECONDARY = `${BUTTON} bg-sunk text-fg2 hover:bg-hover`

class ErrorBoundaryClass extends Component<ClassProps, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // 主进程的 onError 管不到渲染层；至少留在渲染进程控制台里。
    console.error('renderer ErrorBoundary caught:', error, info.componentStack)
  }

  override componentDidUpdate(previous: ClassProps): void {
    if (this.state.error !== null && previous.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children
    const { variant, title, hint, retryLabel, reloadLabel } = this.props
    return (
      <div
        role="alert"
        className={
          variant === 'screen'
            ? 'flex h-full w-full flex-col items-center justify-center gap-3 bg-paper p-8'
            : 'flex flex-1 flex-col items-center justify-center gap-3 p-8'
        }
      >
        <p className="text-sm font-medium text-fg">{title}</p>
        <p className="max-w-md text-center text-note text-fg2">{hint}</p>
        <div className="flex gap-2">
          <button type="button" className={PRIMARY} onClick={() => this.setState({ error: null })}>
            {retryLabel}
          </button>
          <button type="button" className={SECONDARY} onClick={() => window.location.reload()}>
            {reloadLabel}
          </button>
        </div>
      </div>
    )
  }
}

/** 错误边界的函数包装：类组件不能直接用 hook，翻译文案在这里取。 */
export function ErrorBoundary(props: ErrorBoundaryProps): ReactNode {
  const { t } = useTranslation('errors')
  return (
    <ErrorBoundaryClass
      {...props}
      title={t(props.variant === 'screen' ? 'render.crashed' : 'render.area_crashed')}
      hint={t('render.hint')}
      retryLabel={t('render.retry')}
      reloadLabel={t('render.reload')}
    />
  )
}
