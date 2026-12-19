# ADR-0068：分层与按路径按需加载规则体系（含 `CLAUDE.md` 兼容）

- **状态**：已接受（2026-12-20）
- **关联计划**：[M14 计划二](../plan/m14-scoped-rules.md)
- **关联决策**：ADR-0005（事件日志）、ADR-0019（记忆范围）、ADR-0031（独立 Worktree）、ADR-0033（运行检查器与快照）

## 背景

Cairn 原先只读取项目根目录的 `AGENTS.md`（上限 32 KB）。在大型 Monorepo 中，把所有子包规范都塞入根目录 `AGENTS.md` 既容易触发截断，又会在无关任务里引入噪音；同时大量已有仓库维护着 `CLAUDE.md` 与 `.claude/rules/*.md`，迁移到 Cairn 时需要重复维护。

## 决策

1. **缓存友好型分层注入**：
   - 稳定层（`system-prompt.ts` 第 3 层）：保留项目根指令（`AGENTS.md` 与按兼容策略读取的 `CLAUDE.md`），共享 32 KB 预算。
   - 易变层（位于 `Memory` 之后、`Environment` 之前）：新增 `# Scoped project rules` 槽位，独立 16 KB / 12 文件 / 单文件 8 KB 预算，不破坏稳定前缀缓存。
2. **确定性路径与目录就近匹配**：
   - 支持 `.cairn/rules/**/*.md` 与（兼容开启时）`.claude/rules/**/*.md`（同名相对路径 `.cairn` 优先），轻量零依赖解析 frontmatter `paths` / `globs` / `description` / `alwaysApply`，复用 `packages/core/src/glob.ts` 并支持 `!` 否定排除。
   - 沿触达路径的祖先目录按浅→深发现子目录 `AGENTS.md` 与 `AGENTS.override.md`。
   - 首次通过 `read_file` / `edit_file` / `write_file` / `lsp` 触达新路径并命中未注入规则时，以 `<cairn-applicable-rules>` 隔离块附在工具结果末尾同轮生效，同时按 `(relPath, sha256)` 去重避免重复占用上下文。
   - 严格尊重 `AgentDefinition.context.includeProjectInstructions === false` 与独立 Worktree 会话的 `workspacePath`。
3. **`CLAUDE.md` 三档兼容模式（迁移 `0044-project-rules-settings`）**：
   - `off`：仅读取 `AGENTS.md` 与 `.cairn/rules/`；
   - `fallback`（默认）：无 `AGENTS.md` 时自动回退读取 `CLAUDE.md`，同时兼容 `.claude/rules/`；
   - `merge`：两者并存时依次拼接并共享 32 KB 上限。
4. **安全与可观测性边界**：
   - 所有规则文件经 `realpathSync` 校验必须落在工作区内，拒绝工作区外符号链接；目录扫描设深度 5、文件数 100 上限与 inode 防环。
   - 项目设置对话框提供 `project.rules.inspect` 只读预览；上下文用量面板展示 `RunSnapshot.rules` 溯源清单。

## 后果

- 零额外模型调用、零外部 YAML 依赖即可为大型 Monorepo 提供按需规则与 `CLAUDE.md` 无痛迁移。
- 既保护了提示词缓存命中率，又保持了与记忆（ADR-0019/0062）和技能（`packages/skills`）的清晰职责分工。
