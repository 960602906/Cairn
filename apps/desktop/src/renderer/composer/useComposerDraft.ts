/** 输入框草稿同步与历史输入上下翻管理。 */
import { useRef, useState, type SetStateAction } from 'react'
import type { PendingAttachment } from '../composer-attachments.js'
import { readComposerDraft, sessionDraftKey, writeComposerDraft } from '../composer-drafts.js'

export function useComposerDraft(sessionId: string) {
  const draftKey = sessionDraftKey(sessionId)
  const [savedDraft] = useState(() => readComposerDraft(draftKey))
  const [text, setTextState] = useState(savedDraft.text)
  const [planMode, setPlanModeState] = useState(savedDraft.planMode)
  const [goalMode, setGoalModeState] = useState(savedDraft.goalMode)
  const [attachments, setAttachmentsState] = useState<readonly PendingAttachment[]>(
    savedDraft.attachments,
  )

  const draftState = useRef({ text, planMode, goalMode, attachments })
  const writeDraft = (next: {
    text: string
    planMode: boolean
    goalMode: boolean
    attachments: readonly PendingAttachment[]
  }) => {
    const plan = next.planMode
    const goal = !plan && next.goalMode
    const normalized = { ...next, planMode: plan, goalMode: goal }
    draftState.current = normalized
    writeComposerDraft(draftKey, {
      text: normalized.text,
      planMode: normalized.planMode,
      goalMode: normalized.goalMode,
      attachments: normalized.attachments.map(({ preview: _preview, ...attachment }) => attachment),
    })
  }

  const setText = (next: SetStateAction<string>) => {
    const value = typeof next === 'function' ? next(draftState.current.text) : next
    writeDraft({ ...draftState.current, text: value })
    setTextState(value)
  }

  const setPlanMode = (next: SetStateAction<boolean>) => {
    const value = typeof next === 'function' ? next(draftState.current.planMode) : next
    writeDraft({
      ...draftState.current,
      planMode: value,
      goalMode: value ? false : draftState.current.goalMode,
    })
    setPlanModeState(value)
    if (value) setGoalModeState(false)
  }

  const setGoalMode = (next: SetStateAction<boolean>) => {
    const value = typeof next === 'function' ? next(draftState.current.goalMode) : next
    writeDraft({
      ...draftState.current,
      goalMode: value,
      planMode: value ? false : draftState.current.planMode,
    })
    setGoalModeState(value)
    if (value) setPlanModeState(false)
  }

  const setAttachments = (next: SetStateAction<readonly PendingAttachment[]>) => {
    const value = typeof next === 'function' ? next(draftState.current.attachments) : next
    writeDraft({ ...draftState.current, attachments: value })
    setAttachmentsState(value)
  }

  const promptHistory = useRef<string[]>([])
  const historyIndex = useRef<number>(-1)
  const draftBeforeHistory = useRef<string>('')

  const recordHistory = (prompt: string) => {
    const trimmed = prompt.trim()
    if (trimmed === '') return
    const idx = promptHistory.current.indexOf(trimmed)
    if (idx !== -1) promptHistory.current.splice(idx, 1)
    promptHistory.current.unshift(trimmed)
    if (promptHistory.current.length > 50) promptHistory.current.pop()
    historyIndex.current = -1
  }

  return {
    text,
    planMode,
    goalMode,
    attachments,
    draftState,
    setText,
    setPlanMode,
    setGoalMode,
    setAttachments,
    promptHistory,
    historyIndex,
    draftBeforeHistory,
    recordHistory,
  }
}
