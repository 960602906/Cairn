/**
 * 长文本折叠：超过 8 行或约 300 字时默认收起，底部提供「展开 / 收起」。
 *
 * 阈值按字符数与换行数估算，不依赖 DOM 测量，测试与 jsdom 里都能稳定判断。
 * 折叠只裁切显示，不改 DOM：复制、编辑与 @ 引用仍然拿到完整内容。
 * 展开状态是组件内部的，重新挂载后回到折叠。
 */
import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from './ui/index.js'

/** 折叠后显示的行数。 */
export const COLLAPSED_LINES = 8
/** 超过这个字符数视为长文本。 */
export const COLLAPSED_CHARS = 300

/** 文本是否超过折叠阈值；按换行数或字符数估算。 */
export function isLongText(
  text: string,
  maxLines = COLLAPSED_LINES,
  maxChars = COLLAPSED_CHARS,
): boolean {
  return text.length > maxChars || text.split('\n').length > maxLines
}

export function CollapsibleText({
  text,
  className,
  contentClassName,
  children,
}: {
  /** 用于判断是否过长的纯文本。 */
  readonly text: string
  /** 外层容器类名。 */
  readonly className?: string | undefined
  /** 折叠裁切容器的类名，例如正文的排版样式。 */
  readonly contentClassName?: string | undefined
  /** 自定义内容；省略时直接显示 `text`。 */
  readonly children?: ReactNode
}) {
  const { t } = useTranslation('session')
  const [expanded, setExpanded] = useState(false)
  const collapsible = isLongText(text)
  const collapsed = collapsible && !expanded
  return (
    <div className={className}>
      <div
        data-collapsible-content=""
        data-collapsed={collapsed ? 'true' : 'false'}
        className={cn(collapsed && 'line-clamp-[8]', contentClassName)}
      >
        {children ?? text}
      </div>
      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="mt-1.5 inline-flex items-center gap-0.5 rounded-[4px] text-note text-accent outline-none hover:underline focus-visible:ring-1 focus-visible:ring-accent"
        >
          {expanded ? t('message.collapse') : t('message.expand')}
          <ChevronDown
            aria-hidden
            className={cn('size-3 transition-transform', expanded && 'rotate-180')}
          />
        </button>
      )}
    </div>
  )
}
