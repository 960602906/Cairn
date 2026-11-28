/** 侧栏面板里的小节标题：标题、计数与右侧操作共用同一套字号和颜色。 */
import type { ReactNode } from 'react'
import { cn } from './cn.js'

export function PanelSectionTitle({
  title,
  count,
  action,
  className,
}: {
  readonly title: ReactNode
  /** 条目数；省略时不显示。 */
  readonly count?: number | undefined
  /** 标题行最右侧的操作（例如刷新、展开）。 */
  readonly action?: ReactNode
  readonly className?: string | undefined
}) {
  return (
    <div className={cn('flex min-w-0 items-baseline gap-2', className)}>
      <h3 className="min-w-0 flex-1 truncate text-note font-medium text-muted">{title}</h3>
      {count !== undefined && (
        <span className="tabular shrink-0 text-[11.5px] text-faint">{count}</span>
      )}
      {action}
    </div>
  )
}
