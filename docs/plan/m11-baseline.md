# M11 性能基线（M11-01 / M11-02）

本文记录 §3 门槛相关的实测数字。未达标项**不得**在清单里写成已达标。

机器与环境：

- **Linux cloud agent VM**（Playwright headless Electron、`CAIRN_PERF=1`）
- Node 24.22.3，分支 `cursor/m11-finish-3d6b`（PR #481）

## 1. §3 长会话目标对照（2000 轮夹具）

| 指标 | 测法 | §3 目标 | 实测（Linux） | 结论 |
|---|---|---:|---:|---|
| 打开到首条 `data-turn` 可见 | `long-session-perf.spec.ts` `firstScreenMs`（冷打开：预热会话后再点长会话） | ≤ 800 ms | **30 198 ms** | 未达标 |
| 同路径二次打开（本地已有投影） | 同上 `warmFirstScreenMs` | ≤ 800 ms | **30 126 ms** | 未达标；本 VM 上瓶颈主要在大快照经 RPC 往返后的渲染进程工作，而非主进程归约 |
| 主进程快照打开（解码 + 空尾增量） | `session-view.open-long-session-with-snapshot`（`CAIRN_PERF=1` `pnpm test:perf`） | ≤ 200 ms | **23.8 ms**（中位数） | 达标 |
| `session.subscribe` 主进程处理 | e2e 主进程日志 `[cairn-perf] … mainMs=`（快照命中、0 条补发） | ≤ 200 ms | **~439 ms**（gzip 后 IPC 约 1.22 MiB） | 未达标（略超）；Vitest 快照路径 24 ms 级 |
| 整文档 DOM 节点 | e2e `domNodes` | ≤ 5000 | **6811** | 未达标（应用 chrome ≈6336 + 消息列 ≈475） |
| 消息列 DOM 节点 | e2e `messageDomNodes` | ≤ 5000 | **475** | 达标（虚拟滚动） |
| 长任务（滚动采样） | e2e `maxLongTaskMs` / `totalLongTaskMs` | 单个 ≤ 100 ms，合计 ≤ 1 s | **57 ms** / **163 ms** | 本次采样达标 |

### 1.1 根因摘要（M11-02 收尾）

1. **夹具现已写入 `session_view_snapshots`**（`seedSessionViewSnapshots`），`session.subscribe` 补发 **0** 条事件；10 MiB 级投影以 **gzip-base64（约 1.22 MiB）** 走 RPC，不再结构克隆整棵 `view` 树。
2. **Vitest** 上渲染层「解码 + `reduceInto`」约 **27 ms**；**主进程**「读快照 + 空尾」约 **24 ms** —— 与 §3「有快照时 ≤ 200 ms」一致。
3. **Playwright e2e** 仍测得 **~30 s** 到首条 `data-turn`：主进程 `session.subscribe`  handler 自身约 **0.4 s**，其余时间在等待 Electron RPC 返回与渲染进程挂载 **6000** 条消息规模的投影；`groupMessages`/`splitItems` 在 Vitest 中仅 **~10 ms**，不是主因。
4. **`domNodes` 6811**：全页节点含侧栏、顶栏、工作台等 chrome；消息列表子树 **475** 节点已达虚拟滚动预期。

## 2. M11-01 初始基线（节选，改造前）

详见 git 历史；改造前 `firstScreenMs` 约 **40 s**、无虚拟滚动时 DOM **50 万+**。

## 3. 其它 `test:perf`（`CAIRN_PERF=1`，Linux）

| 指标 | 中位数 | M11-01 linux | §3 / 门禁 |
|---|---:|---:|---|
| `session-view.reduce-long-session`（全量归约，无快照） | 7800 ms | 7129 ms | 对照项；有快照路径见上表 |
| `session.list`（500 会话） | 106 ms | 121 ms | ≤ 100 ms 目标：略超；门禁为基线 ×1.5 |
| 读长会话全部事件 | 210 ms | 203 ms | — |
| 读长会话尾部 | 2.7 ms | 2.5 ms | — |

命令：

```bash
CAIRN_PERF=1 pnpm test:perf
cd apps/desktop && pnpm build && CAIRN_PERF=1 pnpm exec playwright test -c e2e/playwright.config.ts long-session-perf.spec.ts
```

## 4. 仍未在本环境完成

- **M11-04 / M11-05 真实模型 eval**：无 `DEEPSEEK_API_KEY` / `CAIRN_EVAL_API_KEY`，未跑、未造假。
- **macOS 签名 / M11-07 产品决定 / 0.2.0 发布**：按所有者计划，本 PR 不执行。