/** 模型列表卡片与模型参数编辑弹窗。 */
import { Check, SquarePen, Star, Trash2, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MIN_CONTEXT_WINDOW, type ModelProfile } from '@cairn/protocol'
import {
  Badge,
  Button,
  cn,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  IconButton,
  SegmentedControl,
  Switch,
} from '../../ui/index.js'
import { inputClass } from '../Field.js'
import { formatTokens, type ModelRow } from '../providers-model.js'
import { Labeled } from './shared.js'

function NumberField({
  label,
  value,
  min = 1,
  onCommit,
}: {
  readonly label: string
  readonly value: number
  readonly min?: number
  readonly onCommit: (value: number) => void
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const next = Number(text)
    if (Number.isInteger(next) && next >= min) onCommit(next)
    else setText(String(value))
  }
  return (
    <Labeled label={label}>
      <input
        aria-label={label}
        inputMode="numeric"
        value={text}
        onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ''))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
        }}
        className={cn(inputClass, 'font-mono text-[12.5px]')}
      />
    </Labeled>
  )
}

function CapabilityRow({
  label,
  checked,
  onChange,
}: {
  readonly label: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-[12.5px] text-fg2">{label}</span>
      <Switch checked={checked} aria-label={label} onCheckedChange={onChange} />
    </div>
  )
}

/** 模型卡片：约 38px 的单行单元——开关、截断名称、右侧元信息与一键设为默认/编辑。 */
export function ModelCard({
  row,
  enabled,
  isDefault,
  onToggle,
  onSetDefault,
  onEdit,
}: {
  readonly row: ModelRow
  readonly enabled: boolean
  readonly isDefault: boolean
  readonly onToggle: (enabled: boolean) => void
  readonly onSetDefault?: () => void
  readonly onEdit: () => void
}) {
  const { t } = useTranslation('settings')
  const configured = row.profile !== undefined
  const title = row.displayName && row.displayName !== row.id ? row.displayName : row.id
  const muted = !configured || !enabled
  return (
    <li
      className={cn(
        'flex h-[38px] min-w-0 items-center gap-2 rounded-[10px] bg-paper py-0 pr-1.5 pl-3 shadow-[inset_0_0_0_0.5px_var(--hair2)]',
        !configured && 'opacity-90',
      )}
    >
      <Switch
        checked={enabled}
        disabled={isDefault}
        title={isDefault ? t('providers.model.defaultHint') : undefined}
        aria-label={
          configured
            ? t('providers.model.enable', { name: title })
            : t('providers.model.add', { name: title })
        }
        onCheckedChange={onToggle}
        className={cn(isDefault && 'disabled:opacity-100')}
      />
      <span
        title={row.id}
        className={cn(
          'min-w-0 shrink truncate text-[13px] font-medium tracking-[-0.005em]',
          muted ? 'text-muted' : 'text-fg',
        )}
      >
        {title}
      </span>
      <span className="min-w-2 flex-1" aria-hidden="true" />
      <span className="flex shrink-0 items-center gap-1.5">
        {isDefault && (
          <Badge tone="ok" className="h-[18px] font-medium">
            {t('providers.default')}
          </Badge>
        )}
        {row.profile?.supportsTools === false && (
          <span className="whitespace-nowrap text-[11px] text-muted">
            {t('providers.model.noTools')}
          </span>
        )}
        {row.contextWindow !== undefined && (
          <span className="whitespace-nowrap text-[11px] tabular text-muted">
            {formatTokens(row.contextWindow)}
          </span>
        )}
      </span>
      {!isDefault && onSetDefault !== undefined && (
        <IconButton
          label={t('providers.model.setDefaultAction', { name: title })}
          title={t('providers.model.setDefault')}
          size="icon-sm"
          className="text-muted hover:text-fg"
          onClick={onSetDefault}
        >
          <Star />
        </IconButton>
      )}
      <IconButton
        label={t('providers.model.editAction', { name: title })}
        title={t('providers.model.edit')}
        size="icon-sm"
        className="text-muted hover:text-fg"
        onClick={onEdit}
      >
        <SquarePen />
      </IconButton>
    </li>
  )
}

export function ModelEditDialog({
  model,
  isDefault,
  provisional = false,
  onSave,
  onCancel,
  onRemove,
}: {
  readonly model: ModelProfile
  readonly isDefault: boolean
  /** 从目录临时加入、尚未确认的模型：即使没改字段也允许保存以正式启用。 */
  readonly provisional?: boolean
  readonly onSave: (next: ModelProfile, makeDefault: boolean) => void
  readonly onCancel: () => void
  readonly onRemove: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation('common')
  const [draft, setDraft] = useState(model)
  const [makeDefault, setMakeDefault] = useState(isDefault)
  const [confirmClose, setConfirmClose] = useState(false)
  const changed = JSON.stringify(draft) !== JSON.stringify(model) || makeDefault !== isDefault
  const canSave = provisional || changed

  const patch = (next: Partial<ModelProfile>) => setDraft((current) => ({ ...current, ...next }))

  const requestClose = () => {
    if (changed) setConfirmClose(true)
    else onCancel()
  }

  const save = () => {
    const next = makeDefault && draft.enabled === false ? { ...draft, enabled: undefined } : draft
    onSave(next, makeDefault && !isDefault)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        layer="nested"
        className="flex w-[min(440px,calc(100vw-32px))] flex-col gap-0 overflow-hidden p-0"
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-hair px-5 pt-5 pb-3.5">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-[16px]">
              {t('providers.model.editTitle')}
            </DialogTitle>
            <DialogDescription className="mt-0.5 truncate font-mono text-note text-muted [font-variant-ligatures:none]">
              {model.id}
            </DialogDescription>
          </div>
          <IconButton label={tc('action.close')} size="icon-sm" onClick={requestClose}>
            <X />
          </IconButton>
        </header>

        <div className="flex flex-col gap-3.5 px-5 py-4">
          <Labeled label={t('providers.model.displayName')}>
            <input
              aria-label={t('providers.model.displayName')}
              value={draft.displayName ?? ''}
              placeholder={model.id}
              onChange={(event) => patch({ displayName: event.target.value })}
              className={inputClass}
            />
          </Labeled>

          <div className="grid grid-cols-2 gap-2.5">
            <NumberField
              label={t('providers.model.contextLength')}
              value={draft.contextWindow}
              min={MIN_CONTEXT_WINDOW}
              onCommit={(contextWindow) => patch({ contextWindow })}
            />
            <NumberField
              label={t('providers.model.maxOutput')}
              value={draft.maxOutputTokens}
              onCommit={(maxOutputTokens) => patch({ maxOutputTokens })}
            />
          </div>

          <div className="rounded-[10px] bg-paper px-3 py-1 shadow-[inset_0_0_0_0.5px_var(--hair2)]">
            <CapabilityRow
              label={t('providers.model.tools')}
              checked={draft.supportsTools}
              onChange={(supportsTools) => patch({ supportsTools })}
            />
            <CapabilityRow
              label={t('providers.model.parallel')}
              checked={draft.supportsParallelToolCalls}
              onChange={(supportsParallelToolCalls) => patch({ supportsParallelToolCalls })}
            />
            <CapabilityRow
              label={t('providers.model.reasoning')}
              checked={draft.supportsReasoning}
              onChange={(supportsReasoning) => patch({ supportsReasoning })}
            />
            {draft.supportsReasoning && (
              <div className="mt-1 border-t border-hair pt-2 pb-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12.5px] text-fg2">
                    {t('providers.model.thinkingLevel')}
                  </span>
                  <SegmentedControl
                    label={t('providers.model.thinkingLevel')}
                    value={draft.thinkingLevel ?? 'high'}
                    options={[
                      { value: 'low', label: t('providers.model.thinkingLevel.low') },
                      { value: 'medium', label: t('providers.model.thinkingLevel.medium') },
                      { value: 'high', label: t('providers.model.thinkingLevel.high') },
                    ]}
                    onChange={(thinkingLevel) => patch({ thinkingLevel })}
                  />
                </div>
                <p className="mt-1 text-note text-faint">
                  {t('providers.model.thinkingLevel.hint')}
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={makeDefault}
              onClick={() => setMakeDefault(true)}
              className="justify-start"
            >
              <Check />
              {makeDefault ? t('providers.model.isDefault') : t('providers.model.setDefault')}
            </Button>
            <span className="flex-1" />
            <IconButton
              label={t('providers.model.remove', { name: draft.displayName ?? draft.id })}
              size="icon-sm"
              disabled={isDefault || makeDefault}
              onClick={onRemove}
            >
              <Trash2 />
            </IconButton>
          </div>
          {(isDefault || makeDefault) && (
            <p className="-mt-2 text-note leading-relaxed text-muted">
              {t('providers.model.defaultHint')}
            </p>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hair px-5 py-3">
          <Button onClick={requestClose}>{tc('action.cancel')}</Button>
          <Button variant="primary" disabled={!canSave} onClick={save}>
            {t('providers.save')}
          </Button>
        </footer>
      </DialogContent>

      <ConfirmDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        layer="stack"
        tone="danger"
        icon={<TriangleAlert />}
        title={t('providers.model.discard.title')}
        description={t('providers.model.discard.description')}
        cancelLabel={t('providers.model.discard.keep')}
        confirmLabel={t('providers.model.discard.confirm')}
        onConfirm={onCancel}
      />
    </Dialog>
  )
}
