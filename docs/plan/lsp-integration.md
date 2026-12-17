# LSP 代码智能接入实施计划

> 状态：**只读工具已落地（持续增强）**
> 适用：`packages/lsp`（新增）、`packages/protocol`、`packages/tools`、`apps/desktop/src/main`、`apps/desktop/src/agent-host`、`packages/i18n`。
> 相关参考：[ADR-0026（MCP 驻留主进程）](../adr/0026-mcp-in-main-process.md)、[ADR-0017（统一能力层）](../adr/0017-unified-capability-layer.md)、[ADR-0031（独立 Worktree）](../adr/0031-isolated-workspaces.md)。

## 1. 目标与范围

### 1.1 核心目标

让编码 Agent 在读、改代码时能够使用真实语言服务端（LSP）提供的语义信息，减少仅靠文本搜索带来的误判与反复跑全量编译/类型检查的轮次：

- 新增统一的只读 **`lsp` 工具**，支持：
  - `definition`：跳转到符号定义（可按 `symbol` 名称解析位置，并尝试穿透 import/re-export；返回路径、行列号与上下文片段）。
  - `references`：查找符号引用（自动过滤工作区外噪音，按文件分组并限制条数）。
  - `hover`：获取符号类型签名与文档注释。
  - `diagnostics`：获取指定文件当前缓存的错误与警告诊断。
  - `symbols`：列出文件大纲符号（`documentSymbol`）或工作区符号（`workspace/symbol`）。
- **写后增量诊断**：`edit_file` / `write_file` 修改工作区文件后，同步向对应语言的活跃 LSP 发送变更通知，并在工具结果中可选附带该文件新增的 `error` 级诊断（无可用 LSP 时静默跳过）。
- **多语言与平滑退回**：支持通用 stdio LSP 协议（JSON-RPC 2.0 `Content-Length` 帧），首版内置探测 TypeScript/JavaScript（`typescript-language-server`）、Python（`pyright-langserver` / `pylsp`）、Go（`gopls`）、Rust（`rust-analyzer`）、C/C++（`clangd`）；未安装对应服务端时明确提示退回 `search` / `read_file`，不阻断任务。

### 1.2 不在范围内

- **不自动下载或安装任何语言服务端二进制**（不执行静默 `npm install` / `pip install` / 下载外部压缩包）。
- **首版不做渲染层编辑器 UI**（不在右侧 `FileViewer` 中渲染波浪线、悬停弹窗或跳转链接；仅在对话工具时间线展示 `lsp` 调用与结果）。
- **不做设置页自定义 LSP 映射编辑器**（首版使用内置探测表 + PATH / 项目 `node_modules/.bin` 查找）。
- **不做重命名重构（`textDocument/rename`）或代码补全（`completion`）**，写操作继续统一走 `edit_file` / `write_file`。

## 2. 现状与接入点

- **工具层**：`packages/tools/src/index.ts` 与 `packages/tools/src/read-file.ts`、`packages/tools/src/write-tools.ts`；工具在 `agent-host` 侧执行，涉及主进程能力（如 MCP、记忆）时通过 `host.*` RPC 调用主进程。
- **宿主与主进程监督**：`apps/desktop/src/main/services/host-supervisor.ts` 负责注册 `host.*` 处理器；`apps/desktop/src/main/startup-supervisor.ts` 负责将主进程服务注入 `host-supervisor`。
- **主进程启动与安全模式**：`apps/desktop/src/main/startup.ts` 统一初始化各服务并注册应用退出清理钩子；安全模式（`safeModeStatus.enabled`）下已禁用自动外部进程连接（如 MCP），LSP 同样遵循该约束。
- **Worktree 隔离**：普通会话与定时任务均可运行在独立的 Git Worktree 目录下，每个会话拥有各自解析后的 `workspacePath`。

## 3. 架构与关键设计

### 3.1 通用 stdio LSP 客户端（`packages/lsp`）

- 独立的轻量纯 TypeScript 包（零重型外部依赖，遵守 ADR-0014 许可证要求）：
  - **协议帧编解码**：实现标准 `Content-Length: <n>\r\n\r\n` JSON-RPC 2.0 请求、通知、超时取消与错误映射。
  - **LSP 会话状态机**：`initialize` → `initialized` → 跟踪已打开文档版本号（`didOpen` / `didChange` / `didSave` / `didClose`）→ 缓存服务端推送的 `textDocument/publishDiagnostics` → `shutdown` / `exit`。
  - **语言探测表（`detectServerForFile`）**：
    - `.ts` / `.tsx` / `.js` / `.jsx` / `.mts` / `.cts`：优先查找 `<workspacePath>/node_modules/.bin/typescript-language-server`，其次查找 `PATH` 中的 `typescript-language-server`（参数 `--stdio`）。
    - `.py`：查找 `pyright-langserver --stdio` 或 `pylsp`。
    - `.go`：查找 `gopls`。
    - `.rs`：查找 `rust-analyzer`。
    - `.c` / `.cpp` / `.h` / `.hpp`：查找 `clangd`。

### 3.2 主进程 `LspService` 与生命周期

- **进程池键**：按 `(workspacePath, languageGroup)` 懒启动并复用同一个 LSP 子进程（例如同工作区下的 `.ts` 与 `.tsx` 共用同一个 `typescript-language-server` 实例）。
- **Worktree 天然隔离**：不同 Worktree 拥有不同的 `workspacePath`，各自维护独立的 LSP 实例与文档版本状态，互不串台。
- **空闲回收与退出清理**：
  - 每个实例维护 `lastUsedAt`，超过空闲阈值（默认 10 分钟）未收到请求时发送 `shutdown` + `exit` 并回收。
  - 进程意外崩溃时清理缓存句柄与未完成请求，下次调用按需重启（带短时间连续崩溃熔断，避免死循环拉起）。
  - 应用退出（`will-quit`）时统一关闭所有活跃 LSP 进程。
- **安全模式守卫**：`safeModeStatus.enabled` 为 `true` 时直接返回 `lsp.disabled_in_safe_mode`，不拉起任何外部语言服务端。

### 3.3 协议与工具接入

- **Host-Main 契约（`packages/protocol/src/contracts/host-main/`）**：
  - `host.lsp.query`：入参 `{ workspacePath, operation, path, line?, character?, symbol?, query?, limit? }`；返回 `{ available, serverName?, text, isError? }`（未就绪时不伪装成“无结果”）。
  - `host.lsp.notifyFileChanged`：入参 `{ workspacePath, path, content }`；写后同步并 bounded 等待诊断；可返回 `diagnosticsText` 或 `diagnosticsPending`（避免暗示文件无错误）。
- **`lsp` 只读工具（`packages/tools`）**：
  - 归类为只读工具（与 `read_file`、`search` 同级，在 `plan` 只读模式与所有权限模式下均可直接执行，无需人工审批）。
  - 严格校验 `path` 必须位于工作区内（复用 `packages/tools/src/paths.ts` 的路径边界校验），防止越界探测工作区外文件。
  - 当 `available === false` 时返回清晰的结构化说明（如未找到对应语言服务端），提示 Agent 退回 `search` / `read_file`。

## 4. 分阶段实施计划

### 阶段 1：`packages/lsp` 协议客户端与语言探测（可独立单测）

1. 新建 `packages/lsp`（配置 `tsconfig.json`、`package.json` 接入 pnpm workspace 与 ESLint 边界规则）。
2. 实现 `LspJsonRpcTransport`（`Content-Length` 分帧、半包/粘包处理、请求超时与进程退出清理）。
3. 实现 `LspClient`（`initialize`、文档同步、`definition`/`references`/`hover`/`documentSymbol`/`workspaceSymbol`、诊断推送缓存）。
4. 实现 `detectLanguageServer(workspacePath, filePath)` 与可读结果格式化器（行号 1-based 对齐，控制返回体积上限）。
5. 编写基于 mock stdio server 脚本的真实子进程单测（覆盖粘包、并发请求、超时、崩溃恢复）。

### 阶段 2：协议契约与主进程 `LspService`

1. 在 `packages/protocol` 新增 `host.lsp.query` 与 `host.lsp.notifyFileChanged` 契约及校验 schema。
2. 在 `apps/desktop/src/main/services/lsp-service.ts` 实现工作区进程池、空闲回收定时器、安全模式守卫与 `will-quit` 清理。
3. 在 `host-supervisor.ts`、`startup-supervisor.ts` 与 `startup.ts` 完成主进程接线。

### 阶段 3：`lsp` 工具、写后诊断与提示词对齐

1. 在 `packages/tools` 注册只读 `lsp` 工具并接入 `agent-host` 工具集（确保 `plan` 模式只读白名单可用）。
2. 在 `write-tools.ts`（`edit_file` / `write_file`）写文件成功后触发非阻塞 `notifyFileChanged`（仅当该工作区已有活跃 LSP 时同步，不为了纯写操作冷启动 LSP），将新增 `error` 诊断附带在返回摘要中。
3. 更新内置系统提示词与 `packages/i18n` 文案（工具名称/状态展示），并补全工具时间线渲染测试。

### 阶段 4：端到端验证与质量门禁

1. 补充针对本仓库 TypeScript 项目的 `typescript-language-server` 集成测试（环境无该二进制时优雅跳过或走 mock）。
2. 运行全量质量门禁：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm check:i18n`、`pnpm check:file-size`、`pnpm check:licenses` 及相关单元测试。
3. 视情况在 `apps/desktop/scripts/eval/` 跑一次对比评测，记录接入 LSP 前后在多文件修改任务上的轮次与成功率变化。

## 5. 风险与应对

| 风险 | 影响 | 应对措施 |
| --- | --- | --- |
| 大型项目初次 `initialize` 耗时较长 | 首次 `lsp` 调用超时或阻塞 | 设合理首启超时（如 15s）与单次查询超时（如 5s）；超时后返回降级提示，不阻塞整轮运行 |
| 某些 LSP 进程内存占用过高（如 `rust-analyzer`） | 长时间驻留吃光本机内存 | 按 `(workspacePath, languageGroup)` 复用 + 10 分钟空闲自动回收 + 诊断缓存条数上限 |
| Windows 路径与 `file://` URI 编码差异 | 跳转结果路径匹配失败 | 使用 Node `url.pathToFileURL` / `fileURLToPath` 统一转换并归一化盘符大小写 |
| 写后等待诊断拖慢连续编辑速度 | `edit_file` 响应变慢 | 仅对已活跃的 LSP 实例触发同步，诊断等待设 300～400ms 上限，超时即直接返回写成功结果 |
