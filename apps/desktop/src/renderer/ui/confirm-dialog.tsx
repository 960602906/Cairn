/** 通用确认弹窗：统一删除、归档、放弃更改等二元或三元确认结构。 */
import type { ComponentProps, ReactNode } from 'react'
import { Button, type ButtonProps } from './button.js'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from './dialog.js'

export interface ConfirmDialogProps {
  /** 受控打开状态；提供 `trigger` 时可省略。 */
  readonly open?: boolean | undefined
  readonly onOpenChange?: ((open: boolean) => void) | undefined
  /** 作为触发器的元素，会自动包裹 `DialogTrigger asChild`。 */
  readonly trigger?: ReactNode
  readonly icon?: ReactNode
  readonly tone?: ComponentProps<typeof DialogContent>['tone']
  readonly layer?: ComponentProps<typeof DialogContent>['layer']
  readonly title: ReactNode
  readonly description?: ReactNode
  /** 标题与按钮之间的补充内容（如警告列表、提示文本）。 */
  readonly children?: ReactNode
  readonly cancelLabel: ReactNode
  readonly cancelVariant?: ButtonProps['variant']
  readonly confirmLabel: ReactNode
  readonly confirmVariant?: ButtonProps['variant']
  readonly buttonSize?: ButtonProps['size']
  readonly confirmDisabled?: boolean
  readonly onConfirm: () => void | Promise<void>
  /** 点击确认后是否用 `DialogClose` 自动关闭（非受控 trigger 模式很有用）。 */
  readonly closeOnConfirm?: boolean
  /** 可选第三按钮（例如离开编辑器时的“放弃更改”）。 */
  readonly secondaryAction?:
    | {
        readonly label: ReactNode
        readonly variant?: ButtonProps['variant']
        readonly onClick: () => void | Promise<void>
      }
    | undefined
  readonly footerClassName?: string
}

export function ConfirmDialog({
  open,
  onOpenChange,
  trigger,
  icon,
  tone = 'default',
  layer = 'base',
  title,
  description,
  children,
  cancelLabel,
  cancelVariant = 'secondary',
  confirmLabel,
  confirmVariant = tone === 'danger' ? 'danger' : 'primary',
  buttonSize,
  confirmDisabled = false,
  onConfirm,
  closeOnConfirm = false,
  secondaryAction,
  footerClassName,
}: ConfirmDialogProps) {
  const confirmButton = (
    <Button
      size={buttonSize}
      variant={confirmVariant}
      disabled={confirmDisabled}
      onClick={() => void onConfirm()}
    >
      {confirmLabel}
    </Button>
  )

  return (
    <Dialog
      {...(open !== undefined ? { open } : {})}
      {...(onOpenChange !== undefined ? { onOpenChange } : {})}
    >
      {trigger !== undefined && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent tone={tone} layer={layer} icon={icon}>
        <DialogTitle>{title}</DialogTitle>
        {description !== undefined && <DialogDescription>{description}</DialogDescription>}
        {children}
        <DialogFooter className={footerClassName}>
          <DialogClose asChild>
            <Button size={buttonSize} variant={cancelVariant}>
              {cancelLabel}
            </Button>
          </DialogClose>
          {secondaryAction !== undefined && (
            <Button
              size={buttonSize}
              variant={secondaryAction.variant ?? 'ghost'}
              onClick={() => void secondaryAction.onClick()}
            >
              {secondaryAction.label}
            </Button>
          )}
          {closeOnConfirm ? <DialogClose asChild>{confirmButton}</DialogClose> : confirmButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
