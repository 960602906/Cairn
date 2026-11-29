/**
 * 真实模型验收（手动运行，不进 CI）：目标模式用真实的 DeepSeek 判定补全跑一次
 * 「自动续轮前判定 → token 预算耗尽」的完整链路。
 *
 * 运行前先 `pnpm build`，再：
 * `pnpm --filter @cairn/desktop e2e:real-model`
 *
 * Key 从 `DEEPSEEK_API_KEY` 或本机 `~/.cairn-test.env`（0600，仓库外）读取；没有 Key 时跳过。
 * 不生成 trace：evaluate 的参数里可能带 Key。
 */
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: 'goal-real-model.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { trace: 'off' },
})
