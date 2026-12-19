/**
 * 改动集冲突态（跨会话协作跟进）：记录冲突发生时主目录内容指纹，以及会话通过
 * `read_main_file` 看到的冲突路径主目录指纹。只存主进程内存，进程重启后安全退回拒绝路径。
 */
import path from 'node:path'

export interface ChangeSetConflictState {
  /** 冲突发生时记录主目录内容指纹。 */
  recordConflict(changeSetId: string, sessionId: string, filePath: string, hash: string): void
  /** 读取改动集冲突时记录的主目录指纹（未记录时为 undefined）。 */
  conflictHash(changeSetId: string, filePath: string): string | undefined
  /** `read_main_file` 成功后记录该会话对冲突路径看到的主目录指纹。 */
  recordRead(sessionId: string, filePath: string, hash: string): void
  /** 会话最后一次读到的主目录指纹（未记录时为 undefined）。 */
  readHash(sessionId: string, filePath: string): string | undefined
}

const normalize = (value: string) =>
  path.posix.normalize(value.replace(/\\/g, '/')).replace(/^\.\//, '').toLowerCase()

export function createChangeSetConflictState(): ChangeSetConflictState {
  const conflicts = new Map<string, string>()
  const reads = new Map<string, string>()
  const key = (changeSetId: string, filePath: string) => `${changeSetId}\0${normalize(filePath)}`
  const readKey = (sessionId: string, filePath: string) => `${sessionId}\0${normalize(filePath)}`
  return {
    recordConflict(changeSetId, sessionId, filePath, hash) {
      conflicts.set(key(changeSetId, filePath), hash)
      // 会话 ID 只在审计时备用；这里保留参数一致性，避免调用方漏传。
      void sessionId
    },
    conflictHash(changeSetId, filePath) {
      return conflicts.get(key(changeSetId, filePath))
    },
    recordRead(sessionId, filePath, hash) {
      reads.set(readKey(sessionId, filePath), hash)
    },
    readHash(sessionId, filePath) {
      return reads.get(readKey(sessionId, filePath))
    },
  }
}

/** 生产环境共用一份；测试注入独立实例避免串扰。 */
export const defaultChangeSetConflictState = createChangeSetConflictState()
