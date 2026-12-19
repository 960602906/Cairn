import type { Migration } from '../migrate.js'

/**
 * 定时任务会话改为普通会话（0.1.18）：历史 `kind='scheduled'` 会话统一转为 `normal`，
 * 升级后可以直接继续追问，不再需要手动转换。
 *
 * 无人值守只作用于定时任务的首轮 Prompt，不再由会话种类表达；定时任务创建的新会话本来
 * 就是 `normal`。`kind` 保留 `scheduled` 取值只为兼容降级后又被旧版本写回的记录。
 */
export const scheduledSessionsNormal: Migration = {
  version: 35,
  name: 'scheduled-sessions-normal',
  up(db) {
    db.exec(`UPDATE sessions SET kind = 'normal' WHERE kind = 'scheduled'`)
  },
}
