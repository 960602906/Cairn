# Cairn M14 实施计划（三）：Diff 行内批注与批量回传（Inline Diff Review Comments）

> 状态：**已实施（M14 D-01～D-06 全部合入，PR #559–#565）**  
> 适用：`apps/desktop/src/renderer`、`packages/i18n`（v1 为纯渲染层会话级草稿与结构化消息拼装，无需数据库迁移与主进程新表）。  
> 上级文档：[架构设计](../architecture.md) §26、[视觉规范](../design/visual-style.md) §7.2/§7.4；调研来源：[Claude Code & Codex 借鉴建议](../reviews/2026-12-19-claude-codex-reference.md) §3.3。  
> 相关决策：ADR-0008（检查点与块级改动）、ADR-0024（对话优先视觉风格）、ADR-0037（输入框提及）。

---

## 1. 目标与范围

### 1.1 核心目标

放大 Cairn 桌面端内置 Diff 审阅的交互优势，补齐「**看改动 → 跨文件逐行写意见 → 一键打包发给 Agent 统一修正**」的闭环，消除用户边看 Diff 边在输入框里手动抄文件路径和行号的摩擦：

1. **行级与多行范围批注**：
   - 在 `DiffCard`（合并视图与分栏视图均支持）中，悬停任意代码行号槽显示轻量的 `+` 批注按钮；支持单击单行批注，以及 `Shift + 点击` 选中连续行范围（同一侧：`new` 新代码侧或 `old` 删除侧）。
   - 点击后在对应行下方内联展开紧凑的批注编辑器（支持 `⌘/Ctrl + Enter` 保存草稿、`Esc` 取消），保存后以内联批注卡展示，支持编辑与删除。
2. **跨文件草稿池与会话隔离**：
   - 批注草稿按 `sessionId` 隔离存储（与现有 `composer-drafts.ts` 保持一致的草稿生命周期，切换会话不丢失、关闭应用前可按需保留或会话归档时清理）。
   - 用户可在多个文件的 `DiffCard` 中连续添加多条批注，顶部/底部固定汇总条实时显示「待发送批注 N 条（涉及 M 个文件）」，支持一键展开总览列表、跳转到对应文件或清空。
3. **一键打包发送 / 填入输入框**：
   - 汇总条提供两个动作：
     - **「发送 N 条批注」**（主动作）：将所有待发批注组装为结构清晰、附带精确文件路径、行号范围与精简代码片段（每条最多 ±2 行上下文、总长度受控）的消息，直接调用当前会话的 `sendPrompt` 发起一轮修改；发送成功后自动清空已发送批注。
     - **「放入输入框」**（次动作）：将格式化后的批注摘要注入当前 Composer（或作为紧凑芯片附着在 Composer 上方），便于用户补充整体要求或附加图片后再发送。
4. **覆盖高频 Diff 审阅入口**：
   - `FileChanges.tsx`（对话内「本轮变更 `TurnChanges`」与右侧「改动栏 `SessionChangesPanel`」）；
   - `FileViewer.tsx`（独立文件 Diff 视图）；
   - `ChangeSetReview.tsx`（Worktree 改动集审阅，方便用户先提修改意见让该 Worktree 会话改完再合并）。

### 1.2 不在 v1 范围内

- **不做跨设备/落库永久历史批注线程（resolved / reply 树）**：v1 定位为「审阅草稿 → 打包回传」，发送后即转为对话消息记录在事件日志中（天然可回放审计），不新增 SQLite 表或同步复杂度。
- **不在只读历史提交（`GitGraphPanel` 历史 commit）开启批注**：仅针对当前工作区/改动集的可修改 Diff 开启，避免语义混淆。
- **不自动触发 Agent 逐条并发修改**：始终由用户显式点击「发送 N 条批注」一次性发出，保证改动可控、成本可预期。

---

## 2. 现状与接入点

| 模块 | 现有文件 | 现状与约束 |
|---|---|---|
| Diff 渲染组件 | `apps/desktop/src/renderer/DiffCard.tsx`（当前 **548 行**）、`diff-model.ts` | 已被 `FileChanges.tsx`、`FileViewer.tsx`、`ChangeSetReview.tsx`、`GitGraphPanel.tsx` 共同复用；**注意 `check:file-size` 门禁限制非测试文件 ≤ 800 行**，绝不能把批注状态、编辑器和格式化逻辑堆进 `DiffCard.tsx`，必须拆出独立子模块 |
| 改动列表与撤销 | `apps/desktop/src/renderer/FileChanges.tsx`、`ChangeSetReview.tsx`、`FileViewer.tsx` | 已持有 `sessionId`、文件 `path`、`entry.changeIds`、`canRevert`；当用户撤销某文件或某块时，需同步清理或标灰该文件下已失效的批注草稿 |
| 会话状态与发送 | `apps/desktop/src/renderer/session-store/`、`composer-drafts.ts`、`Composer.tsx` | 已有 `sendPrompt` 与按 `sessionId` 存储的草稿机制；发送按钮需遵守会话运行态（运行中/等待审批时禁用直接发送，允许先存草稿或放入输入框） |
| 性能与无障碍 | `DiffCard.tsx`（v0.2.6 已做 memo 优化）、`visual-style.md` | 批注状态订阅必须按 `(sessionId, path)` 精细切片，避免在文件 A 输入批注时引起文件 B 的 `DiffCard` 重渲染；浅色/深色/Prism 主题须满足 WCAG AA 4.5:1；遵守不劫持聚焦按钮的键盘交互规范 |

---

## 3. 架构与关键设计

### 3.1 数据模型（`diff-comments-model.ts`，纯函数零 React 依赖）

```ts
export type DiffCommentSide = 'old' | 'new'

export interface DiffInlineComment {
  readonly id: string
  readonly sessionId: string
  readonly path: string
  /** 批注来源，用于在 ChangeSetReview 与普通改动间区分提示语 */
  readonly source: 'session-change' | 'change-set'
  readonly side: DiffCommentSide
  /** 1-based 起止行号（单行时 startLine === endLine） */
  readonly startLine: number
  readonly endLine: number
  /** 锚定时的目标代码片段（已截断，最多 12 行 / 1 KB），供模型精确定位 */
  readonly codeSnippet: string
  /** 批注正文 */
  readonly body: string
  readonly createdAt: number
  readonly updatedAt: number
}
```

### 3.2 结构化回传格式（`formatDiffCommentsPrompt`）

将多条批注按文件相对路径分组、按行号升序排列，生成简洁且对 LLM 极易解析的结构化文本（带总字节上限保护，例如单次最多 30 条、总代码片段 ≤ 8 KB）：

```markdown
Please address the following inline review comments on the current changes:

### `apps/desktop/src/renderer/DiffCard.tsx`
1. **Lines 104-108 (new)**:
   ```ts
   const addedClass = zeroFaint && added === 0 ? 'text-faint' : 'text-add-fg'
   ```
   这里建议复用统一的语义颜色 token，避免硬编码条件分支。

### `packages/core/src/agents-md.ts`
2. **Line 92 (new)**:
   `maxBytes` 需要校验非负整数，避免传入 0 时截断文案误报。
```

- 若用户在「放入输入框」前已输入了一段草稿文本，则以空行追加在草稿之后，不覆盖用户原有内容。
- 若存在来自 `change-set`（Worktree / 委派子运行改动集）的批注，提示语首句自动附带 `changeSetId` 与来源 Agent 标识，明确指向对应改动集，便于主控决定重新委派子 Agent 修改或直接在当前工作区修正。

### 3.3 组件拆分与文件体积控制（严格遵守 ≤ 800 行门禁）

| 文件（均为新建或微调） | 职责 | 预估行数 |
|---|---|---|
| `apps/desktop/src/renderer/diff-comments-model.ts` | 类型定义、行范围合法化、从 `DiffRow[]` 提取安全代码片段、结构化 Prompt 格式化 | ~160 行 |
| `apps/desktop/src/renderer/diff-comments-store.ts` | 轻量 Zustand store（按 `sessionId` 与 `path` 索引、`localStorage` 键前缀 `cairn.diffComments:` 并复用 `composer-drafts.ts` 的 **30 天 TTL `DRAFT_MAX_AGE_DAYS`** 过期自动清理策略，防止代码片段无限期残留；增删改查、按文件清理与清空） | ~140 行 |
| `apps/desktop/src/renderer/DiffCommentThread.tsx` | 行内批注展示卡、内联编辑器（`⌘/Ctrl+Enter` 提交、`Esc` 取消、空正文禁用保存、字符上限提示） | ~180 行 |
| `apps/desktop/src/renderer/DiffCommentBar.tsx` | 底部/顶部悬浮汇总条（「N 条批注 · M 个文件」、展开总览抽屉、一键发送、放入输入框、清空确认） | ~190 行 |
| `apps/desktop/src/renderer/DiffCard.tsx`（微调） | 仅增加可选 `inlineComments` 配置对象（含当前文件批注列表与增删改回调），在合并/分栏行号槽渲染 `+` 触发器并在对应行下方挂载 `<DiffCommentThread />` | 增量 ≤ 80 行（总计 ~630 行，远低于 800 行上限） |

### 3.4 交互与边界处理细节

1. **合并视图与分栏视图一致体验**：
   - 合并视图：每行仅一个 `+` 按钮，根据行类型自动判定 `side`（删除行归 `old`，新增行与上下文行归 `new`）。
   - 分栏视图（宽于 `SPLIT_MIN_WIDTH = 640`）：左栏（`old`）与右栏（`new`）各自在行号槽支持 `+` 批注；斜线占位空行不显示 `+`。
   - 同一行有多条批注时按创建时间顺排展示，并允许继续追加。
2. **多行范围选择**：
   - 悬停行号槽点击 `+` 默认选中该单行；若已有草稿编辑器打开或用户按住 `Shift` 点击同一侧另一行，自动扩展为 `startLine..endLine`（自动规范化 `start <= end`，跨侧点击则重置为新单行）。
3. **撤销文件 / 撤销块后的失效处理**：
   - 当 `FileChanges.tsx` 成功执行 `revertChanges`（整文件撤销）时，自动清理该文件下对应的待发批注草稿，避免把已撤销代码的批注误发给 Agent。
   - 当执行 `revertHunk`（单块撤销）或文件在外部产生新改动导致原行号失配时，检查锚定行是否在当前 diff 范围内：超出范围的批注仍保留在汇总栏并标注「行号已变化（已脱离原位置）」，用户可查看并决定删除或仍旧发送。
4. **会话运行中与并发安全**：
   - 当会话正在运行（`!canSend` 或 `awaitingTurn`）时，用户依然可以**自由阅读 Diff 并提前写好批注草稿**；汇总条「发送」按钮置灰并提示「当前助手运行中，完成后可发送」，同时保留「放入输入框」可用。
5. **键盘与焦点无障碍**：
   - 在内联批注 `<textarea>` 内按 `Enter` 正常换行，`⌘/Ctrl + Enter` 保存，`Esc` 取消并把焦点还回触发行的 `+` 按钮；绝不劫持外部快捷键（与 v0.2.6 浮层守卫保持一致）。

---

## 4. 任务拆解（建议按序推进，一任务一 PR）

| 编号 | 任务 | 依赖 | 主要改动位置 |
|---|---|---|---|
| D-01 | 批注纯模型、片段提取与 Prompt 格式化 | 无 | `apps/desktop/src/renderer/diff-comments-model.ts` + `.test.ts` |
| D-02 | 会话级批注草稿 Store 与持久化 | D-01 | `apps/desktop/src/renderer/diff-comments-store.ts` + `.test.ts` |
| D-03 | `DiffCommentThread` 组件与 `DiffCard` 行内挂载 | D-01、D-02 | `DiffCommentThread.tsx`、`DiffCard.tsx`、`DiffCard.test.tsx` |
| D-04 | `DiffCommentBar` 汇总条与发送 / 放入输入框闭环 | D-02 | `DiffCommentBar.tsx`、`Composer.tsx`（最小接线）、`packages/i18n` |
| D-05 | 接入 `FileChanges`、`FileViewer`、`ChangeSetReview` 与撤销联动 | D-03、D-04 | `FileChanges.tsx`、`FileViewer.tsx`、`ChangeSetReview.tsx` |
| D-06 | 端到端测试、视觉/对比度验证与文档收尾 | 全部 | Playwright e2e、组件性能回归检查、`CHANGELOG.md` |

---

## 5. 任务详细验收标准

### D-01 批注纯模型、片段提取与 Prompt 格式化
- **交付**：`diff-comments-model.ts`（含 `extractSnippet`、`normalizeLineRange`、`formatDiffCommentsPrompt`、`isCommentAnchored`）。
- **验收**：单测覆盖单行/多行、old/new 侧、跨文件排序、超长代码片段截断、反引号转义（若代码本身含 `` ``` `` 则自动升级外层围栏为 ```` ```` ```` 防止 Markdown 破坏）、空列表返回空串。

### D-02 会话级批注草稿 Store 与持久化
- **交付**：`diff-comments-store.ts`，支持按 `sessionId` 增删改查、按 `(sessionId, path)` 选择器切片、清空单文件、清空整会话、`localStorage` 持久化遵守 `cairn.diffComments:` 前缀与 30 天过期自动清理（对齐 `composer-drafts.ts` P2-10 安全策略）、存储损坏或超配额时优雅降级为内存态。
- **验收**：单测覆盖多会话隔离、持久化恢复、超过 30 天自动清理、文件撤销清理、选择器引用稳定性（修改文件 A 不触发文件 B 选择器重新计算）。

### D-03 `DiffCommentThread` 组件与 `DiffCard` 行内挂载
- **交付**：
  - `DiffCommentThread.tsx`：编辑态、展示态、删除确认/撤销、字符数上限提示。
  - `DiffCard.tsx`：通过可选 prop 接入行号槽 `+` 触发器、`Shift` 多行选择、合并视图与分栏视图行内插槽；未传该 prop 时零 DOM 与渲染开销（`GitGraphPanel` 历史提交与 `ComponentPreview` 零退化）。
- **验收**：`DiffCard.test.tsx` 与 `DiffCommentThread.test.tsx` 覆盖合并视图、分栏视图、多行选区、键盘 `⌘/Ctrl+Enter` & `Esc`、窄屏折叠；`DiffCard.tsx` 行数 < 700。

### D-04 `DiffCommentBar` 汇总条与发送 / 放入输入框闭环
- **交付**：
  - `DiffCommentBar.tsx`：当当前会话有 ≥ 1 条待发批注时展示，支持展开按文件分组的批注列表（点击单条可滚动定位或删除）、点击「发送 N 条批注」直接调用 `sendPrompt` 并在成功后清空草稿、点击「放入输入框」追加到当前 Composer 草稿。
  - 补齐 `packages/i18n` 中英文文案。
- **验收**：组件测试覆盖空闲发送、运行中禁用发送但允许放入输入框、发送失败时保留批注草稿不丢失；`pnpm check:i18n` 全绿。

### D-05 接入 `FileChanges`、`FileViewer`、`ChangeSetReview` 与撤销联动
- **交付**：
  - 在 `FileChanges.tsx`（`TurnChanges` + `SessionChangesPanel`）、`FileViewer.tsx`、`ChangeSetReview.tsx` 为 `DiffCard` 透传当前会话的批注能力，并在右侧改动栏与改动集审阅底部挂载 `DiffCommentBar`。
  - 整文件撤销成功后自动清理该文件批注；单块撤销后未匹配行号的批注展示「位置已变化」标签。
- **验收**：组件测试覆盖三处入口协同（在 `TurnChanges` 写批注，在 `SessionChangesPanel` 立即同步可见并能统一发送）、委派改动集批注附带来源上下文以及撤销清理联动；`FileChanges.tsx`（当前 341 行）与 `ChangeSetReview.tsx`（当前 441 行）增量可控、均远低于 800 行门禁。

### D-06 端到端测试、视觉/对比度验证与文档收尾
- **交付**：
  - e2e 测试：Agent 改动 2 个文件 → 用户在文件 A 第 3 行和文件 B 第 10-12 行分别添加批注 → 点击「发送 2 条批注」→ 聊天流出现结构化批注消息且草稿池清空。
  - 浅色 / 深色 / Prism 三套主题核验 WCAG AA 4.5:1 对比度；核验侧栏拖动时不引发 `DiffCard` 逐像素重渲染。
  - 更新 `CHANGELOG.md`。
- **验收**：覆盖率四项 ≥ 95%，`typecheck` / `lint` / `format:check` / `check:i18n` / `check:licenses` / `check:v8-ignore` / `check:file-size` 全绿。

---

## 6. 风险与应对

| 风险 | 影响 | 应对措施 |
|---|---|---|
| `DiffCard.tsx` 膨胀超过 800 行门禁 | CI `check:file-size` 失败、组件难以维护 | 批注模型、状态、编辑器、汇总条全部独立成文件，`DiffCard.tsx` 只保留极薄的插槽与回调透传 |
| 批注输入时触发整组 `DiffCard` 或语法高亮重算 | 敲字卡顿 | 按 `(sessionId, path)` 精细订阅状态；编辑器草稿文本保留在 `DiffCommentThread` 局部 state，仅保存时写入 store |
| 用户发送失败（网络断连或会话刚切换）导致辛苦写的批注丢失 | 极差的用户体验 | 仅在 `sendPrompt` 返回成功 (`true`) 后才清空对应批注；发送失败完整保留草稿并弹出错误提示 |
| 代码片段含三反引号导致生成的 Markdown 格式错乱 | 模型误读批注边界 | `formatDiffCommentsPrompt` 动态计算片段内最长连续反引号数 `N`，外层围栏使用 `max(3, N + 1)` 个反引号 |
