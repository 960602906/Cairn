import { describe, expect, it } from 'vitest'
import { main } from './main.js'

/**
 * `pnpm eval:agent` 的 vitest 入口：真实评测只在显式设置 `CAIRN_EVAL=1` 时运行，
 * 全量单测不会调用模型。参数由 `scripts/eval-agent.mjs` 通过环境变量传入。
 */
const enabled = process.env['CAIRN_EVAL'] === '1'
const args = (() => {
  try {
    return JSON.parse(process.env['CAIRN_EVAL_ARGS'] ?? '[]') as string[]
  } catch {
    return []
  }
})()

describe('eval runner', () => {
  it.skipIf(!enabled)(
    'runs the requested tasks',
    async () => {
      await expect(main(args)).resolves.toBe(0)
    },
    24 * 60 * 60 * 1_000,
  )
})
