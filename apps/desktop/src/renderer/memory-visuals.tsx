/**
 * 记忆的视觉语言（M10 视觉打磨）：范围书脊与重要度。
 *
 * 书脊用形状而不只是颜色表达范围：会话实线、项目虚线、全局点线；颜色仍引用 `--accent`，
 * 在灰度或色觉差异下也能区分。组件只负责呈现，不改变任何记忆数据。
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { MemoryScope } from '@cairn/protocol'
import { cn } from './ui/index.js'

const SPINE_STYLE: Readonly<Record<MemoryScope, CSSProperties>> = {
  session: { background: 'var(--accent)' },
  project: {
    background: 'repeating-linear-gradient(to bottom, var(--accent) 0 5px, transparent 5px 10px)',
  },
  global: {
    background:
      'radial-gradient(circle at 50% 2px, var(--accent) 1.3px, transparent 1.6px) 50% 0 / 3px 7px repeat-y',
  },
}

/** 卡片左侧的范围书脊；宽度与高度由调用方决定。 */
export function MemorySpine({
  scope,
  className,
}: {
  readonly scope: MemoryScope
  readonly className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn('block w-[3px] shrink-0 rounded-full', className)}
      style={SPINE_STYLE[scope]}
    />
  )
}

/** 5 格重要度：比抽象小数更容易扫读，数值仍通过 aria-label 暴露。 */
export function MemoryImportance({ value }: { readonly value: number }) {
  const { t } = useTranslation('session')
  const clamped = Math.max(0, Math.min(1, value))
  const filled = Math.round(clamped * 5)
  return (
    <span
      role="img"
      aria-label={t('memory.manage.importance', { value: filled })}
      className="inline-flex items-center gap-[2px] align-[-1px]"
    >
      {Array.from({ length: 5 }, (_, index) => (
        <i
          key={index}
          aria-hidden
          className={cn(
            'block h-[7px] w-[3px] rounded-[1px]',
            index < filled ? 'bg-accent opacity-80' : 'bg-hair2',
          )}
        />
      ))}
    </span>
  )
}
