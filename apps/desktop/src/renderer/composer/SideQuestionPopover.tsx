/**
 * 无污染旁路提问浮层（M15-01 `/btw`）：锚定在 Composer 上方，展示只读快照问答结果并允许继续单轮提问。
 */
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Markdown } from '../Markdown.js'
import type { SideQuestionState } from './useSideQuestion.js'

export interface SideQuestionPopoverProps {
  readonly state: SideQuestionState
  readonly onCloseRestoreFocus?: (() => void) | undefined
}

export function SideQuestionPopover({ state, onCloseRestoreFocus }: SideQuestionPopoverProps) {
  const { t } = useTranslation('session')
  const [draft, setDraft] = useState('')
  const [copied, setCopied] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!state.open) {
      setDraft('')
      setCopied(false)
      return
    }
    inputRef.current?.focus()
  }, [state.open])

  if (!state.open) return null

  const handleClose = () => {
    state.close()
    onCloseRestoreFocus?.()
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const next = draft.trim()
    if (next === '') return
    setDraft('')
    setCopied(false)
    void state.ask(next)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (state.status === 'loading') {
        state.cancel()
      } else {
        handleClose()
      }
    }
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(state.answer ?? '')
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
    setCopied(true)
  }

  return (
    <div
      role="region"
      aria-label={t('sideQuestion.title')}
      onKeyDown={handleKeyDown}
      className="mb-2 rounded-xl border border-line bg-surface shadow-sm"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-note font-medium text-ink">{t('sideQuestion.title')}</span>
          <span className="rounded bg-surface-muted px-1.5 py-0.5 text-caption text-muted">
            {t('sideQuestion.ephemeralBadge')}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {state.status === 'loading' && (
            <button
              type="button"
              onClick={state.cancel}
              className="rounded px-2 py-0.5 text-caption text-muted hover:bg-surface-muted hover:text-ink"
            >
              {t('sideQuestion.cancel')}
            </button>
          )}
          {state.answer !== null && state.answer !== '' && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="rounded px-2 py-0.5 text-caption text-muted hover:bg-surface-muted hover:text-ink"
            >
              {copied ? t('sideQuestion.copied') : t('sideQuestion.copy')}
            </button>
          )}
          <button
            type="button"
            aria-label={t('sideQuestion.close')}
            onClick={handleClose}
            className="rounded px-1.5 py-0.5 text-caption text-muted hover:bg-surface-muted hover:text-ink"
          >
            ×
          </button>
        </div>
      </div>

      {(state.question !== '' || state.status !== 'idle') && (
        <div className="max-h-64 overflow-y-auto px-3 py-2.5 text-body">
          {state.question !== '' && (
            <p className="mb-2 text-note font-medium text-muted">{state.question}</p>
          )}
          {state.status === 'loading' && (
            <p className="text-note text-muted">{t('sideQuestion.thinking')}</p>
          )}
          {state.status === 'error' && (
            <p role="alert" className="text-note text-danger">
              {state.errorCode === 'no_model'
                ? t('sideQuestion.error.noModel')
                : t('sideQuestion.error.failed')}
            </p>
          )}
          {state.status === 'done' && state.answer !== null && (
            <div className="text-note text-ink">
              <Markdown text={state.answer} />
            </div>
          )}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-line px-3 py-2"
      >
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t('sideQuestion.placeholder')}
          aria-label={t('sideQuestion.placeholder')}
          className="min-w-0 flex-1 bg-transparent text-note text-ink placeholder:text-faint focus:outline-none"
        />
        <button
          type="submit"
          disabled={draft.trim() === '' || state.status === 'loading'}
          className="rounded-md bg-accent px-2.5 py-1 text-caption font-medium text-on-accent disabled:opacity-40"
        >
          {t('sideQuestion.ask')}
        </button>
      </form>
    </div>
  )
}
