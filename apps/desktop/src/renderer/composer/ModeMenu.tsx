/** 权限与计划 / 目标模式的合并菜单。 */
import {
  Check,
  ChevronDown,
  Eye,
  ListChecks,
  ShieldCheck,
  ShieldOff,
  Target,
  X,
  Zap,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PermissionMode } from '@cairn/protocol'
import { planShortcut } from '../layout/shortcuts.js'
import { useSessionStore } from '../store-context.js'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/index.js'

export const DEFAULT_PERMISSION_MODE: PermissionMode = 'ask'
export const PERMISSION_MODES: readonly PermissionMode[] = [
  'read-only',
  'ask',
  'auto',
  'full-access',
]
const PERMISSION_ICONS = {
  'read-only': Eye,
  ask: ShieldCheck,
  auto: Zap,
  'full-access': ShieldOff,
} as const

export function ModeMenu({
  planMode,
  goalMode,
  onTogglePlan,
  onToggleGoal,
  open,
  onOpenChange,
  returnFocus,
}: {
  readonly planMode: boolean
  readonly goalMode: boolean
  readonly onTogglePlan: () => void
  readonly onToggleGoal: () => void
  readonly open?: boolean | undefined
  readonly onOpenChange?: ((open: boolean) => void) | undefined
  readonly returnFocus?: (() => void) | undefined
}) {
  const { t } = useTranslation('session')
  const mode = useSessionStore((s) => s.settings?.permissionMode) ?? DEFAULT_PERMISSION_MODE
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const Icon = PERMISSION_ICONS[mode]
  const modeLabel = t(`composer.permission.${mode}`)
  const fullAccess = mode === 'full-access'
  const interactedOutside = useRef(false)
  const currentItem = useRef<HTMLDivElement>(null)
  const [internalOpen, setInternalOpen] = useState(false)
  const isOpen = open ?? internalOpen
  useEffect(() => {
    if (!isOpen) return
    const timer = window.setTimeout(() => {
      const node = currentItem.current
      if (node === null) return
      node.focus({ preventScroll: true })
      if (typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ block: 'nearest' })
      }
    }, 0)
    return () => window.clearTimeout(timer)
  }, [isOpen])
  const ariaLabel = planMode
    ? t('composer.mode.labelWithPlan', { mode: modeLabel })
    : goalMode
      ? t('composer.mode.labelWithGoal', { mode: modeLabel })
      : t('composer.permission.label', { mode: modeLabel })
  return (
    <div className="flex min-w-0 items-center gap-1">
      <DropdownMenu
        open={isOpen}
        onOpenChange={(next) => {
          if (next) interactedOutside.current = false
          setInternalOpen(next)
          onOpenChange?.(next)
        }}
      >
        <DropdownMenuTrigger
          aria-label={ariaLabel}
          title={t('composer.mode.title')}
          className="flex h-7 items-center gap-1.5 rounded-item px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent [&_svg]:size-3.5"
        >
          <Icon className={fullAccess ? 'text-danger' : 'text-muted'} />
          <span className={fullAccess ? 'text-danger' : undefined}>{modeLabel}</span>
          {planMode && (
            <>
              <span aria-hidden className="text-faint">
                ·
              </span>
              <span className="text-accent">{t('composer.mode.plan')}</span>
            </>
          )}
          {goalMode && (
            <>
              <span aria-hidden className="text-faint">
                ·
              </span>
              <span className="text-accent">{t('composer.mode.goal')}</span>
            </>
          )}
          <ChevronDown className="text-faint" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="top"
          className="w-72"
          onInteractOutside={() => {
            interactedOutside.current = true
          }}
          onCloseAutoFocus={(event) => {
            if (returnFocus === undefined || interactedOutside.current) return
            event.preventDefault()
            returnFocus()
          }}
        >
          <DropdownMenuLabel>{t('composer.permission.title')}</DropdownMenuLabel>
          {PERMISSION_MODES.map((option) => {
            const OptionIcon = PERMISSION_ICONS[option]
            const danger = option === 'full-access'
            return (
              <DropdownMenuItem
                key={option}
                ref={option === mode ? currentItem : undefined}
                tone={danger ? 'danger' : 'default'}
                className="h-auto items-start py-1.5"
                onSelect={() => {
                  if (option !== mode) void updateSettings({ permissionMode: option })
                }}
              >
                <OptionIcon className="mt-0.5" />
                <span className="flex flex-1 flex-col">
                  <span>{t(`composer.permission.${option}`)}</span>
                  <span className={danger ? 'text-note text-danger/80' : 'text-note text-muted'}>
                    {t(`composer.permission.${option}.hint`)}
                  </span>
                </span>
                {option === mode && <Check className="mt-0.5 text-fg!" />}
              </DropdownMenuItem>
            )
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem className="h-auto items-start py-1.5" onSelect={onTogglePlan}>
            <ListChecks className="mt-0.5" />
            <span className="flex flex-1 flex-col">
              <span>{t('composer.plan.toggle')}</span>
              <span className="text-note text-muted">
                {t('composer.plan.hint', { shortcut: planShortcut() })}
              </span>
            </span>
            {planMode && <Check className="mt-0.5 text-fg!" />}
          </DropdownMenuItem>
          <DropdownMenuItem className="h-auto items-start py-1.5" onSelect={onToggleGoal}>
            <Target className="mt-0.5" />
            <span className="flex flex-1 flex-col">
              <span>{t('composer.goal.toggle')}</span>
              <span className="text-note text-muted">{t('composer.goal.hint')}</span>
            </span>
            {goalMode && <Check className="mt-0.5 text-fg!" />}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {planMode && (
        <button
          type="button"
          data-testid="composer-clear-plan-mode"
          aria-label={t('composer.mode.clearPlan')}
          title={t('composer.mode.clearPlan')}
          onClick={onTogglePlan}
          className="inline-flex h-7 items-center gap-1 rounded-item bg-accent-soft px-1.5 text-[11px] text-accent outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          <span>{t('composer.mode.plan')}</span>
          <X aria-hidden className="size-3" />
        </button>
      )}
      {goalMode && (
        <button
          type="button"
          data-testid="composer-clear-goal-mode"
          aria-label={t('composer.mode.clearGoal')}
          title={t('composer.mode.clearGoal')}
          onClick={onToggleGoal}
          className="inline-flex h-7 items-center gap-1 rounded-item bg-accent-soft px-1.5 text-[11px] text-accent outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          <span>{t('composer.mode.goal')}</span>
          <X aria-hidden className="size-3" />
        </button>
      )}
    </div>
  )
}
