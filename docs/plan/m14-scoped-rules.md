# Cairn M14 实施计划（二）：分层与按路径按需加载规则体系（含 `CLAUDE.md` 兼容）

> 状态：**已实施（M14 R-01～R-06 全部合入，PR #566–#572）**  
> 适用：`packages/core`、`packages/protocol`、`packages/storage`、`packages/tools`、`packages/i18n`、`apps/desktop/src/main`、`apps/desktop/src/agent-host`、`apps/desktop/src/renderer`。  
> 上级文档：[架构设计](../architecture.md) §13/§17/§26；调研来源：[Claude Code & Codex 借鉴建议](../reviews/2026-12-19-claude-codex-reference.md) §3.2。  
> 相关决策：ADR-0005（事件日志）、ADR-0019（记忆范围分离）、ADR-0031（独立 Worktree）、ADR-0033（运行检查器与快照）。

---

## 1. 目标与范围

### 1.1 核心目标

在不破坏主系统提示词「稳定 → 易变」前缀缓存命中率（`packages/core/src/system-prompt.ts`）的前提下，升级 Cairn 现有的单根 `AGENTS.md` 机制，解决大型 Monorepo 的规则膨胀与跨工具迁移成本问题：

1. **按路径按需加载的规则目录（Path-scoped Rules）**：
   - 支持 `<workspace>/.cairn/rules/**/*.md`（并可选兼容 `<workspace>/.claude/rules/**/*.md`）。
   - 规则文件支持轻量 YAML frontmatter：
     - `paths`（字符串数组，glob 模式，如 `["apps/desktop/src/renderer/**", "**/*.tsx"]`）：仅当本轮或当前会话触达匹配路径（通过 `@文件` 引用、`read_file`、`edit_file`、`write_file`、`lsp`）时才按需注入；未触达时不占用任何 Token。
     - 未声明 `paths`（或 `alwaysApply: true`）的规则文件视为项目级常驻规则，在每轮开始时加载。
     - `description`（可选）：便于在检查器与设置页展示规则用途。
2. **目录层级就近规则（Hierarchical `AGENTS.md` / `AGENTS.override.md`）**：
   - 当 Agent 读取或编辑子目录文件（如 `packages/storage/src/sqlite/events.ts`）时，自动沿目录链（`packages/` → `packages/storage/` → `packages/storage/src/` → `packages/storage/src/sqlite/`）发现子目录中的 `AGENTS.md`（及同目录下更高优先级的 `AGENTS.override.md`）并按需注入。
   - 每个规则文件在同会话内按 `(relPath, sha256)` 去重，已注入且未变更的不重复灌入上下文。
3. **无痛兼容 `CLAUDE.md`**：
   - 根指令发现支持兼容 `CLAUDE.md`（默认策略：优先读取 `AGENTS.md`；当项目根目录不存在 `AGENTS.md` 但存在 `CLAUDE.md` 时自动回退读取；项目设置允许切换为「仅 `AGENTS.md`」「回退兼容 `CLAUDE.md`（默认）」「合并读取两者」或「关闭」）。
   - 同时支持兼容 `.claude/rules/**/*.md`（默认随项目规则开关开启，可在项目设置中单独关闭；当 `.cairn/rules/` 与 `.claude/rules/` 存在同名相对路径时，`.cairn/rules/` 优先）。
4. **完全透明与可溯源**：
   - 在运行检查器（ADR-0033）与 `RunSnapshot` 中展示本轮实际加载的规则清单：来源路径、触发方式（常驻 / 路径命中 / 子目录就近）、命中的文件、字节数、是否截断以及 `sha256`。

### 1.2 不在 v1 范围内

- **不做跨项目全局 `.claude/rules/` 自动扫描**：避免误把用户其他工具的全局私密指令静默灌入 Cairn（全局偏好继续由 Cairn 全局自定义说明与全局记忆管理）。
- **不做自然语言语义匹配规则（按 description 由 LLM 挑规则）**：语义按需检索属于 Skills（`packages/skills`）和记忆（ADR-0062）的职责；Rules 坚持**确定性路径/目录匹配**，零额外模型调用、零延迟。
- **不支持规则内嵌可执行命令或外部 URL `@import`**：为防提示注入与越界读盘，v1 规则文件仅作为纯文本指令解析，不递归展开 `@../outside-file` 外部路径引用。

---

## 2. 现状与接入点

| 层级 | 现有模块 | 现状与改造点 |
|---|---|---|
| 纯逻辑解析 | `packages/core/src/agents-md.ts`、`packages/core/src/system-prompt.ts` | 现状仅提供 `decodeAgentsMd`（32 KB）与系统提示词第 3 层 `projectInstructions`；新增 `scoped-rules.ts` 处理 frontmatter 解析、glob 匹配与有界预算拼装，在 `system-prompt.ts` 的「易变层」预留 `scopedRules` 槽位以保护稳定前缀缓存 |
| 协议与快照 | `packages/protocol/src/events.ts`、`packages/protocol/src/inspect.ts`、`packages/protocol/src/contracts/renderer-main/project.ts`、`packages/protocol/src/contracts/host-main/` | 扩展项目设置字段 `claudeCompatMode` / `readScopedRules`；扩展 `inspect.ts` 中的 `RunSnapshot` 与 `host.rules.resolve` RPC |
| 存储迁移 | `packages/storage/src/sqlite/migrations/` | 新增迁移 `0045-project-rules-settings.ts`（注：若与 Hooks 计划并行实施，合并前按实际最新编号顺延对齐），为 `projects` 表补齐 `read_scoped_rules` 与 `claude_compat_mode` 列（带向后兼容默认值） |
| 主进程文件读取 | `apps/desktop/src/main/services/agents-md.ts`、`host-supervisor.ts` | 现状 `readAgentsMd(root)` 只读根 `AGENTS.md`；扩展兼容 `CLAUDE.md` 读取，并新增 `scoped-rules-service.ts` 负责安全扫描 `.cairn/rules/`、`.claude/rules/` 与子目录 `AGENTS.md`（带短 TTL 缓存与工作区边界校验） |
| Agent 宿主 | `apps/desktop/src/agent-host/host-turn-preparer.ts`、`apps/desktop/src/agent-host/delegation-host.ts`、`packages/tools/src/read-file.ts`、`write-tools.ts`、`lsp-tool.ts` | 1) `prepareTurn` 在 `AgentDefinition.context.includeProjectInstructions !== false` 时根据 `@文件` 引用与已激活路径解析规则；2) 委派子运行按自身 `includeProjectInstructions` 与 `workspacePath` 独立解析、不污染父会话激活集；3) 工具触达新路径后即时附带未加载规则 |
| 渲染层与检查器 | `apps/desktop/src/renderer/settings/`、`apps/desktop/src/renderer/context-breakdown.ts`、`apps/desktop/src/renderer/composer/ContextUsage.tsx`、`packages/i18n` | 项目设置增加规则兼容选项与已发现规则只读预览；上下文用量分解（`context-breakdown.ts` / `ContextUsage.tsx`）增加「已加载规则」溯源区块 |

---

## 3. 架构与关键设计

### 3.1 缓存友好型分层注入策略

`packages/core/src/system-prompt.ts` 明确按「稳定 → 易变」排序以最大化 Prompt Caching 命中率。本方案严格遵守这一约束：

1. **稳定层（第 3 层，会话内不变）**：
   - 项目根目录 `AGENTS.md`（及按兼容策略加载的根 `CLAUDE.md`）+ 未声明 `paths` 的常驻规则文件（`.cairn/rules/` / `.claude/rules/` 中无 `paths` 条件的文件）。
   - 共享 `AGENTS_MD_MAX_BYTES`（32 KB）预算，超限时按优先级（根 `AGENTS.md` → 根 `CLAUDE.md` → 常驻规则按路径字典序）截断并明确标注。
2. **易变层（位于记忆与计划之后、环境信息之前）**：
   - 本会话已触达路径命中的 **Path-scoped Rules** 与 **子目录 `AGENTS.md` / `AGENTS.override.md`**。
   - **独立有界预算**：总上限 `16 KB`（单文件上限 `8 KB`，单次最多激活 `12` 份规则文件），避免在大型 Monorepo 中跨多个包阅读文件时撑爆上下文。
   - **同轮即时生效**：当 Agent 在某轮第 2 步刚调用 `read_file("packages/storage/src/foo.ts")` 触发了 `packages/storage/AGENTS.md`，为了不等到下一轮才生效，宿主将该新命中的规则以紧凑包裹块附在工具结果末尾（仅当该 `(relPath, sha256)` 本会话尚未注入过），同时记入本会话已激活集合，下一轮起并入易变系统提示词层，避免重复占上下文。

### 3.2 Frontmatter 与 Glob 匹配规范

```markdown
---
description: Renderer React component & Tailwind guidelines
paths:
  - "apps/desktop/src/renderer/**"
  - "**/*.tsx"
---
- Follow WCAG AA 4.5:1 contrast tokens from `visual-style.md`.
- Keep non-test source files under 800 lines.
```

- **解析器**：纯 TypeScript 轻量 frontmatter 解析（零重型 YAML 依赖，遵守 ADR-0014），仅解析 `paths`（支持 YAML 列表或逗号分隔单行字符串）、`description`、`alwaysApply`；非法 frontmatter 降级为整文件按正文处理并在检查器中标注 `frontmatter_warning`，不崩溃。
- **路径归一化与安全**：
  - 匹配前全部转为 POSIX 相对路径（相对于当前会话 `workspacePath`，Worktree 会话使用其隔离工作区路径，不读取主仓库）。
  - 严禁符号链接逃逸工作区：`realpath` 校验必须落在 `workspacePath` 之内，越界符号链接直接跳过并记告警。
  - Windows 下默认不区分大小写匹配，macOS/Linux 保持标准 glob 语义。
- **优先级与去重**：
  1. 根 `AGENTS.md` → 根 `CLAUDE.md`（若合并）
  2. `.cairn/rules/` 常驻规则 → `.claude/rules/` 常驻规则（同相对名去重，`.cairn` 胜出）
  3. 目录链从浅到深：`sub/AGENTS.md` → `sub/AGENTS.override.md`（同目录 `override` 排在后面以覆盖前者）
  4. 路径命中规则：`.cairn/rules/` → `.claude/rules/`（按路径字典序稳定排序，确保缓存前缀稳定）

---

## 4. 任务拆解（建议按序推进，一任务一 PR）

| 编号 | 任务 | 依赖 | 主要改动位置 |
|---|---|---|---|
| R-01 | 核心规则解析、Glob 匹配与预算拼装 | 无 | `packages/core/src/scoped-rules.ts`（新建）、`packages/core/src/system-prompt.ts`、`packages/core/src/agents-md.ts` |
| R-02 | 协议扩展与项目设置存储迁移 | R-01 | `packages/protocol`（project 契约、host-main `host.rules.resolve`、`RunSnapshot`）、`packages/storage`（项目设置迁移与 repo） |
| R-03 | 主进程规则发现服务与 `CLAUDE.md` 兼容 | R-01、R-02 | `apps/desktop/src/main/services/agents-md.ts`、`scoped-rules-service.ts`（新建）、`host-supervisor.ts` |
| R-04 | 宿主按轮与按工具触达按需注入 | R-02、R-03 | `apps/desktop/src/agent-host/host-turn-preparer.ts`、`host-scoped-rules.ts`（新建）、工具触达钩子接线 |
| R-05 | 渲染层项目设置、规则预览与上下文溯源 | R-02、R-03、R-04 | 设置页项目规则分组、`context-breakdown.ts`、`composer/ContextUsage.tsx`、`packages/i18n` |
| R-06 | 集成测试、性能验证、文档与收尾 | 全部 | FakeRuntime 测试、Worktree 隔离测试、`test:perf`、ADR、`architecture.md` & `CHANGELOG.md` |

---

## 5. 任务详细验收标准

### R-01 核心规则解析、Glob 匹配与预算拼装
- **交付**：
  - `parseRuleFrontmatter(raw: string)`：支持 UTF-8、BOM 剥离、CRLF/LF、多行列表与单行 `paths`、畸形 frontmatter 优雅降级。
  - `matchScopedRule(relPath: string, patterns: readonly string[], caseInsensitive: boolean)`：覆盖 `*`、`**`、`?`、否定模式 `!`（如 `["src/**", "!src/generated/**"]`）。
  - `assembleScopedRules(entries, budget)`：稳定排序、去重、单文件 8 KB / 总计 16 KB 截断与明确截断标记。
  - `buildSystemPrompt` 新增可选 `scopedRules` 字段，放置于易变区（记忆与计划之后），确保未命中路径规则时前缀字节与改造前完全一致。
- **验收**：单测覆盖上述所有边界（含中文多字节 UTF-8 截断、Windows 大小写、否定 glob、缓存前缀不变性断言）。

### R-02 协议扩展与项目设置存储迁移
- **交付**：
  - 项目配置新增：`readScopedRules: boolean`（默认 `true`）、`claudeCompatMode: 'off' | 'fallback' | 'merge'`（默认 `'fallback'`）。
  - 新增 `host.rules.resolve` RPC：入参 `{ paths: string[] }`（本轮/本次新触达的相对路径），返回匹配到的规则正文、元数据与截断状态。
  - 新增 `project.rules.inspect` 渲染命令：供项目设置页只读列出当前项目已发现的全部规则文件、匹配范围与告警。
  - 扩展 `RunSnapshot` 增加 `rules?: { rootFiles: ...; scopedFiles: ...; totalBytes: number; truncated: boolean }`。
- **验收**：旧库迁移后既有项目默认获得 `readScopedRules = true`、`claudeCompatMode = 'fallback'`；协议契约与存储测试通过。

### R-03 主进程规则发现服务与 `CLAUDE.md` 兼容
- **交付**：
  - 升级 `agents-md.ts` 支持 `claudeCompatMode`（`'fallback'` 时无 `AGENTS.md` 则读 `CLAUDE.md`；`'merge'` 时依次拼接并共享 32 KB 预算）。
  - 新建 `scoped-rules-service.ts`：
    - 扫描 `<workspacePath>/.cairn/rules/**/*.md` 与 `.claude/rules/**/*.md`（扫描深度上限 5 层、文件数上限 100 个，防恶意超大目录卡死）。
    - 解析目录链子目录 `AGENTS.md` / `AGENTS.override.md`。
    - 严格校验 `realpath` 位于 `workspacePath` 内；Worktree 会话强制使用会话自身 `workspacePath`。
- **验收**：单测覆盖符号链接逃逸拒绝、Worktree 读隔离分支规则不串读主目录、`.cairn/rules/` 覆盖同名 `.claude/rules/`、大目录扫描上限保护。

### R-04 宿主按轮与按工具触达按需注入
- **交付**：
  - 新建 `apps/desktop/src/agent-host/host-scoped-rules.ts` 维护当前会话已激活的 `(relPath, sha256)` 集合与预算状态。
  - 严格遵守 `AgentDefinition.context.includeProjectInstructions === false`：关闭项目说明的 Agent（如特定只读/专用 Agent）同时跳过根规则与按需规则注入。
  - 委派子运行（`delegation-host.ts`）按自身 `workspacePath`（兼容隔离 Worktree 子运行）独立维护激活集合，不污染父运行。
  - `prepareTurn` 提取本轮用户 `@文件` 引用与已激活路径，请求 `host.rules.resolve` 注入易变层。
  - 在 `read_file` / `edit_file` / `write_file` / `lsp` 成功返回路径后（写操作排在 `PostToolUse` Hook 与 LSP 诊断之后），检查是否命中新的未加载规则；若命中则附加轻量 `[Applicable rules for <path>]` 区块并登记为已激活（下次同会话不再重复附带）。
  - 会话回退（Rewind，ADR-0008）或切换分支时重置已激活集合，与 `packages/core/src/session-view/rewind.ts` 行为一致。
- **验收**：`FakeRuntime` 集成测试覆盖「未读子目录时不注入 → 读 `packages/a/x.ts` 立即注入 `packages/a/AGENTS.md` 与匹配的 `.cairn/rules/a.md` → 再读 `packages/a/y.ts` 不重复注入 → `includeProjectInstructions: false` 不注入 → Rewind 后正确重置」。

### R-05 渲染层项目设置、规则预览与上下文溯源
- **交付**：
  - 项目设置面板新增「项目规则与兼容」分组：
    - 保留「读取 `AGENTS.md`」总开关；
    - 新增「按路径加载 `.cairn/rules` 与子目录规则」开关；
    - 新增「`CLAUDE.md` 兼容模式」下拉（关闭 / 无 AGENTS.md 时回退 / 合并读取）；
    - 只读展示当前项目已扫描到的规则文件列表（文件名、触发条件 `paths` / 常驻、大小、是否有 frontmatter 告警）。
  - 扩展 `context-breakdown.ts` 与 `composer/ContextUsage.tsx`，展示本轮注入的根规则与按需规则清单及字节占比。
  - 补齐 `packages/i18n` 中英文词条。
- **验收**：组件测试 + e2e（含 `CLAUDE.md` 项目自动生效与上下文分解可见）；`pnpm check:i18n` 通过。

### R-06 集成测试、性能验证、文档与收尾
- **交付**：补充大仓库扫描性能基准（确保单次规则解析 < 15 ms）、新建 `ADR-0069` 文档、更新 `architecture.md` 与 `CHANGELOG.md`。
- **验收**：覆盖率四项 ≥ 95%，全量质量门禁与 `pnpm test:perf` 通过。

---

## 6. 风险与应对

| 风险 | 影响 | 应对措施 |
|---|---|---|
| 动态注入规则破坏 Prompt Cache 命中率 | 费用上升、首字延迟变高 | 严格区隔「稳定层（根指令 + 常驻规则）」与「易变层（路径按需规则）」，且易变层采用稳定字典序排序 |
| 仓库中 `.cairn/rules/` 存在大量文件或深层符号链接循环 | 阻塞主进程或造成 OOM | 扫描设硬上限（最大深度 5、最多 100 文件、单文件上限 8 KB）+ 拒绝工作区外符号链接 + 追踪已访问 inode 防环 |
| 用户同时维护 `AGENTS.md` 和 `CLAUDE.md` 导致内容重复翻倍 | 浪费上下文或规则冲突 | 默认 `claudeCompatMode = 'fallback'`（有 `AGENTS.md` 就不读 `CLAUDE.md`），仅用户主动选 `merge` 才合并 |
| 工具结果末尾附带规则被模型误当成文件源码 | 模型把规则文本写进代码 | 使用明确 XML/分隔块标注（如 `<cairn-applicable-rules path="...">`）并在系统提示词说明其为项目规则而非文件内容 |
