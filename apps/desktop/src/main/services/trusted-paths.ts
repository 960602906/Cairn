/**
 * 渲染层传入的路径能力白名单（P1-2）：架构把渲染层视为不可信（架构 §6，安全基线），
 * 只有主进程亲自确认过的路径才允许被登记为工作区、作为 Git 操作的目标或技能安装来源：
 *
 * - 系统目录对话框选中的路径（`project.pickDirectory` / `project.open` / `skill.pickSource`）；
 * - 已注册的项目（由存储判定，不需要经过这里）；
 * - 启动器通过 `CAIRN_E2E_TRUST_ROOTS` 声明的可信根（端到端测试用，见 `trustedRootsFromEnv`）。
 *
 * 渲染层伪造的绝对路径（`/`、`~/.ssh` 等）不在名单内，会在相应服务里被拒绝。
 */
import path from 'node:path'

/**
 * 端到端测试的可信根：用例的工作区都建在各自的临时数据目录下，启动器把这个目录声明为根，
 * 用例内新建的子目录才不必逐个经过对话框。环境变量只有启动进程能设置，渲染层接触不到，
 * 所以它不会扩大渲染层能触达的范围。
 */
export const TRUST_ROOTS_ENV = 'CAIRN_E2E_TRUST_ROOTS'

const picked = new Set<string>()
const roots = new Set<string>()

/** 记录一个主进程对话框确认过的路径。 */
export function recordPickedPath(candidate: string): void {
  picked.add(path.resolve(candidate))
}

/** 记录一个可信根：根及其下任意路径都视为主进程确认过。 */
export function recordTrustedRoot(candidate: string): void {
  roots.add(path.resolve(candidate))
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  )
}

/** 这个路径是否由主进程的对话框确认过（含启动器声明的可信根之下）。 */
export function isPickedPath(candidate: string): boolean {
  const resolved = path.resolve(candidate)
  if (picked.has(resolved)) return true
  for (const root of roots) {
    if (isWithin(root, resolved)) return true
  }
  return false
}

/** 从启动环境里取可信根（`path.delimiter` 分隔；空项与非绝对路径忽略）。 */
export function trustedRootsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  return (env[TRUST_ROOTS_ENV] ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && path.isAbsolute(entry))
}
