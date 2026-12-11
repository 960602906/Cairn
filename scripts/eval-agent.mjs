#!/usr/bin/env node
/**
 * `pnpm eval:agent` 入口（M11-04）。
 *
 * 仓库的包导出指向 TypeScript 源码，没有 tsx/ts-node；现有 CLI 测试统一用 vitest 运行。
 * 这里只解析参数并通过 `CAIRN_EVAL_ARGS` 传给 vitest 里的评测入口，保持 `--tasks` 等
 * 命令行用法不变。
 */
import { spawn } from 'node:child_process'

const args = process.argv.slice(2)
const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const child = spawn(command, ['exec', 'vitest', 'run', 'apps/desktop/scripts/eval/run.test.ts'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    CAIRN_EVAL: '1',
    CAIRN_EVAL_ARGS: JSON.stringify(args),
  },
})
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 1)
})
child.on('error', (error) => {
  console.error(`eval:agent failed to start: ${error.message}`)
  process.exit(1)
})
