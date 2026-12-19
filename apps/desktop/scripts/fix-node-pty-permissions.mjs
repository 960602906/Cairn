/**
 * node-pty@1.1.0 的 macOS 预编译 tarball 把 `spawn-helper` 打成 0644，npm/pnpm 解包后不可执行，
 * `pty.spawn` 会报 `posix_spawnp failed.`。安装后补执行位；打包流程也必须调用这个脚本，
 * 并由 verify-package 检查。
 */
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'win32') process.exit(0)

const root = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'node_modules',
  'node-pty',
  'prebuilds',
)
if (!existsSync(root)) process.exit(0)

for (const platformDir of readdirSync(root)) {
  const helper = join(root, platformDir, 'spawn-helper')
  if (!existsSync(helper)) continue
  chmodSync(helper, 0o755)
}
