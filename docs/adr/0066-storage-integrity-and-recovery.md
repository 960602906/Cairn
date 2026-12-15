# ADR-0066 存储完整性检查、损坏库隔离与备份恢复

- 状态：已接受（实施完成）
- 日期：2026-12-15
- 相关决策：[ADR-0005](0005-event-log-as-source-of-truth.md)（事件日志是唯一事实来源）、
  [ADR-0006](0006-sqlite-schema-migrations.md)（SQLite 迁移与备份）、
  [ADR-0036](0036-auto-update-and-signing.md)（更新前备份）
- 实现：`packages/storage/src/sqlite/integrity.ts`、`packages/storage/src/sqlite/migrate.ts`、
  `apps/desktop/src/main/storage-recovery.ts`、`apps/desktop/src/main/app-diagnostics.ts`

## 背景

此前 SQLite 仅在迁移失败时回滚迁移前备份，未在启动打开前校验文件完整性，也没有损坏库隔离、
用户可选备份恢复与迁移备份保留上限；遇到损坏、非数据库文件（`SQLITE_NOTADB`）或 schema 过新时
应用会静默退出，且迁移备份会无限累积。

## 决定

1. **启动完整性检查与现场隔离**：
   - 打开 `cairn.db` 前执行限时 `PRAGMA quick_check` 与 schema 版本校验。
   - 检测到损坏、`SQLITE_NOTADB`、schema 过新或迁移失败时，绝不静默删除任何文件，而是将 `cairn.db`、`-wal`、`-shm` 重命名为 `.corrupt-<时间戳>` 或 `.failed-<时间戳>` 保留现场。
2. **原生恢复对话框**：
   - 创建主窗口前弹出原生恢复对话框，提供「从最新有效备份恢复」「选择备份文件」「新建空库（二次确认）」「退出」选项；恢复前再次校验目标备份的 `quick_check` 与 schema 版本。
   - CI / 无头环境只写日志并以非零码退出，不阻塞在原生对话框上。
3. **备份保留策略与诊断**：
   - 迁移备份保留最近 3 份或 30 天内（先到者为准），更新备份保留最近 2 份；只清理已知命名格式，不触碰用户手动复制的文件。
   - 诊断包 `storage.json` 记录 `quickCheck` 结果、schema 版本、数据库大小与可用备份校验状态。
