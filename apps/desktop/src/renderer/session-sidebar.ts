import type { SessionSummary } from '@cairn/protocol'

/** 侧栏会话列表是否展示该会话；历史自动修复会话只保留数据，不再显示。 */
export function isSidebarSession(session: SessionSummary): boolean {
  return session.kind !== 'auto-fix'
}
