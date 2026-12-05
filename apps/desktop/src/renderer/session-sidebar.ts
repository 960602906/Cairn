import type { SessionSummary } from '@cairn/protocol'

/** 侧栏会话列表是否展示该会话；自动修复仅从后台与活动中心进入。 */
export function isSidebarSession(session: SessionSummary): boolean {
  return session.kind !== 'auto-fix'
}

/** 在指定工作空间里选一条可作为主聊天的普通会话。 */
export function pickProjectSession(
  sessions: readonly SessionSummary[],
  projectPath: string,
  options?: { readonly excludeSessionId?: string | undefined },
): string | undefined {
  const exclude = options?.excludeSessionId
  return sessions.find(
    (session) =>
      session.projectPath === projectPath &&
      session.kind !== 'auto-fix' &&
      session.status !== 'archived' &&
      session.sessionId !== exclude,
  )?.sessionId
}
