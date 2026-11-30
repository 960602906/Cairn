/** 状态标签与小徽章（视觉规范 §5）：统一胶囊与圆角标签的语义配色。 */
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentPropsWithRef } from 'react'
import { cn } from './cn.js'

export type BadgeTone = 'neutral' | 'sunk2' | 'accent' | 'ok' | 'warn' | 'danger' | 'paper'

export const badgeVariants = cva(
  'inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-normal',
  {
    variants: {
      tone: {
        neutral: 'bg-sunk text-muted',
        sunk2: 'bg-sunk2 text-muted',
        accent: 'bg-accent-soft text-accent',
        ok: 'bg-ok-soft text-ok',
        warn: 'bg-warn-soft text-warn',
        danger: 'bg-danger-soft text-danger',
        paper: 'bg-paper text-muted shadow-[inset_0_0_0_0.5px_var(--hair2)]',
      },
      shape: {
        tag: 'rounded-[5px]',
        pill: 'rounded-full',
      },
      size: {
        xs: 'h-[17px] px-1.5 text-[10.5px] font-medium',
        sm: 'px-1.5 py-0.5 text-[11px]',
        md: 'px-2 py-0.5 text-[11.5px]',
      },
    },
    defaultVariants: {
      tone: 'neutral',
      shape: 'tag',
      size: 'sm',
    },
  },
)

export interface BadgeProps
  extends ComponentPropsWithRef<'span'>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, shape, size, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone, shape, size }), className)} {...props} />
}
