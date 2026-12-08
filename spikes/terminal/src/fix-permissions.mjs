/**
 * node-pty@1.1.0 的 macOS 预编译 tarball 把 spawn-helper 打成 0644，npm 解包后不可执行，
 * `pty.spawn` 会直接报 `posix_spawnp failed.`。正式接入时必须在安装后补执行位，
 * 或在打包脚本里做同样的修正并让 verify-package 检查。这个脚本只用于预研复现。
 */
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'node_modules',
  'node-pty',
  'prebuilds',
)

if (!existsSync(root)) {
  console.log(`node-pty prebuilds not found at ${root}; nothing to fix`)
  process.exit(0)
}

for (const platformDir of readdirSync(root)) {
  const helper = join(root, platformDir, 'spawn-helper')
  if (!existsSync(helper)) continue
  chmodSync(helper, 0o755)
  console.log(`chmod 755 ${helper}`)
}
