/**
 * 新对话页创建会话并应用模型 / Agent / 团队配置（M13-02 从 `NewSession.tsx` 拆出，控制文件大小）。
 */
import type { ModelRef } from '@cairn/protocol'
import { BUILTIN_CODER_ID } from '@cairn/core'

export interface CreateConfiguredSessionInput {
  readonly path: string
  readonly title: string | undefined
  readonly worktree: boolean
  readonly model: ModelRef
  readonly defaultModel: ModelRef | undefined
  readonly selectedTeamId: string | undefined
  readonly selectedAgent: { readonly agentId: string; readonly version: number } | undefined
  readonly createSession: (
    path: string,
    title: string | undefined,
    options?: { worktree: true },
  ) => Promise<string | undefined>
  readonly setSessionModel: (sessionId: string, model: ModelRef) => Promise<boolean>
  readonly setSessionTeam: (sessionId: string, teamId: string) => Promise<boolean>
  readonly setSessionAgent: (
    sessionId: string,
    agent: { id: string; version: number },
  ) => Promise<boolean>
  readonly sameModel: (a: ModelRef, b: ModelRef | undefined) => boolean
}

export async function createConfiguredSession(
  input: CreateConfiguredSessionInput,
): Promise<string | undefined> {
  const sessionId = await input.createSession(
    input.path,
    input.title,
    input.worktree ? { worktree: true } : undefined,
  )
  if (sessionId === undefined) return undefined
  // 新会话先按模型创建，再切换用户选的模型、Agent 或团队，最后才发出第一轮。
  if (!input.sameModel(input.model, input.defaultModel)) {
    await input.setSessionModel(sessionId, input.model)
  }
  if (input.selectedTeamId !== undefined) {
    await input.setSessionTeam(sessionId, input.selectedTeamId)
  } else if (
    input.selectedAgent !== undefined &&
    input.selectedAgent.agentId !== BUILTIN_CODER_ID
  ) {
    await input.setSessionAgent(sessionId, {
      id: input.selectedAgent.agentId,
      version: input.selectedAgent.version,
    })
  }
  return sessionId
}
