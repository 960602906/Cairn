/**
 * 输入框提示建议的展示层：绝对定位叠在 `<textarea>` 上，画出灰色建议和后面更淡的 Tab 提示。
 * 只负责显示，不参与输入框的值；`aria-hidden` 避免读屏把 Tab 当成输入框内容。
 */
import { cn } from '../ui/index.js'

export interface ComposerSuggestionProps {
  readonly suggestion: string | null
  /** 建议末尾的按键提示（如 Tab）。 */
  readonly hint: string
  readonly className?: string
}

export function ComposerSuggestion({ suggestion, hint, className }: ComposerSuggestionProps) {
  if (suggestion === null) return null
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <div
        data-composer-suggestion
        className={cn('whitespace-pre-wrap break-words px-1 text-body text-faint', className)}
      >
        <span data-composer-suggestion-text>{suggestion}</span>
        <span data-composer-suggestion-hint className="ml-1.5 text-faint opacity-60">
          {hint}
        </span>
      </div>
    </div>
  )
}
