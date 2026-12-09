/** 快捷键提示（例如 Ctrl+N、Esc）。 */
import type { HTMLAttributes } from 'react'
import { cn } from './cn.js'

export function Kbd({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs bg-kbd-bg px-1 font-mono text-micro text-muted shadow-kbd',
        className,
      )}
      {...props}
    />
  )
}
