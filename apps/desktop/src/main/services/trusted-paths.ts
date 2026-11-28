/**
 * 渲染层传入的路径能力白名单（P1-2）：架构把渲染层视为不可信（架构 §6，安全基线），
 * 只有主进程亲自确认过的路径才允许被登记为工作区、作为 Git 操作的目标或技能安装来源：
 *
 * - 系统目录对话框选中的路径（`project.pickDirectory` / `project.open` / `skill.pickSource`）；
 * - 已注册的项目（由存储判定，不需要经过这里）。
 *
 * 渲染层伪造的绝对路径（`/`、`~/.ssh` 等）不在名单内，会在相应服务里被拒绝。
 */
import path from 'node:path'

const picked = new Set<string>()

/** 记录一个主进程对话框确认过的路径（任意来源）。 */
export function recordPickedPath(candidate: string): void {
  picked.add(path.resolve(candidate))
}

/** 这个路径是否由主进程的对话框确认过。 */
export function isPickedPath(candidate: string): boolean {
  return picked.has(path.resolve(candidate))
}
