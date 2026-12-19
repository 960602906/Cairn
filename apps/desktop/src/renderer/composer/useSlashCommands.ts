/**
 * 输入框自定义 `/` 命令候选（M13-02）：会话页与新对话页共用，闲时按当前工作区拉取一次。
 */
import { useEffect, useState } from 'react'
import type { SlashCommandSummary } from '@cairn/protocol'
import { onIdle } from '../idle.js'

export type ListSlashCommands = (input?: {
  projectId?: string
  workspacePath?: string
}) => Promise<SlashCommandSummary[] | undefined>

export function useSlashCommands(
  listSlashCommands: ListSlashCommands | undefined,
  workspacePath: string | undefined,
): readonly SlashCommandSummary[] {
  const [commands, setCommands] = useState<readonly SlashCommandSummary[]>([])
  useEffect(() => {
    if (listSlashCommands === undefined) return
    let alive = true
    const cancel = onIdle(() => {
      const path = workspacePath?.trim()
      void listSlashCommands(path === undefined || path === '' ? {} : { workspacePath: path }).then(
        (list) => {
          if (alive) setCommands(list ?? [])
        },
      )
    }, 1000)
    return () => {
      alive = false
      cancel()
    }
  }, [listSlashCommands, workspacePath])
  return commands
}
