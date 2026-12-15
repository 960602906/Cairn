# ADR-0065 主进程崩溃兜底、渲染进程恢复与安全模式

- 状态：已接受（实施完成）
- 日期：2026-12-15
- 相关决策：[ADR-0002](0002-process-isolation-and-boundaries.md)（进程隔离与边界）、
  [ADR-0035](0035-single-instance-and-user-data-lock.md)（单实例锁与数据目录）
- 实现：`apps/desktop/src/main/fatal-handler.ts`、`apps/desktop/src/main/fallback-page.ts`、
  `apps/desktop/src/main/safe-mode.ts`、`apps/desktop/src/main/index.ts`、
  `apps/desktop/src/main/startup-window.ts`、`apps/desktop/src/main/startup-lifecycle.ts`、
  `apps/desktop/src/renderer/SafeModeBanner.tsx`

## 背景

0.2.x 版本的主进程入口在动态加载 `startup.ts` 失败时仅打印 `console.error` 后退出，
缺少全局 `uncaughtException` / `unhandledRejection`、`render-process-gone`、`did-fail-load` 兜底；
连续崩溃时应用会不断重复退出或白屏，用户无法查看会话或导出诊断信息。

## 决定

1. **启动与全局致命兜底（M12-01）**：
   - 在 `startup.ts` 导入前即初始化脱敏文件日志（`<userData>/logs/main.log`），主目录与已知密钥统一脱敏。
   - 注册 `uncaughtException` / `unhandledRejection` 并按错误签名去重；交互桌面环境弹出含日志/数据目录与错误码的原生错误框，CI / 无头环境仅写日志后受控退出。
   - 渲染进程首次 `render-process-gone` 自动重载一次；短时间二次崩溃、`did-fail-load` 或 15 秒加载超时展示本地 `fallback.html`（重试、打开日志、打开数据目录、复制诊断信息）。
   - `crashReporter.start({ uploadToServer: false })` 仅在本地落盘转储；诊断包只列文件名、时间与大小，绝不上传或默认附带原始转储。
2. **崩溃循环判定与安全模式（M12-02）**：
   - 使用 `<userData>/crash-state.json`（临时文件 + `renameSync` 原子替换）记录启动与致命异常时间戳；损坏时按空状态处理。
   - 10 分钟内累计 3 次异常启动，下次启动自动进入安全模式；稳定运行 10 分钟或用户点击「退出安全模式并重启」后清除计数；支持 `--safe-mode` 与 `CAIRN_SAFE_MODE=1` 手动进入。
   - 安全模式下禁用 GPU 加速、MCP 自动连接、更新自动检查、记忆空闲维护与自动提取、定时任务执行；保留会话浏览、检查点、诊断导出与手动检查更新，顶部展示常驻横幅提示原因与退出入口。
