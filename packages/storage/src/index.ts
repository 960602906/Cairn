/**
 * @cairn/storage —— 存储接口、SQLite 实现与迁移（ADR-0006，架构 §14）。
 * SQLite 引擎为 better-sqlite3（S4，M0-08）。
 * 契约测试在 `src/testing/store-contract.ts`，不从包入口导出。
 */
export * from './types.js'
export * from './memory.js'
export * from './sqlite/integrity.js'
export * from './sqlite/migrate.js'
export * from './sqlite/storage.js'
export { MIGRATIONS } from './sqlite/migrations/index.js'
