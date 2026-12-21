type Init = { readonly sessionId: string; readonly workspacePath: string; readonly mode: string }

/** 钩子事件的公共字段（与 `host.init` 的会话、工作区和非交互状态一致）。 */
export function hostHookBase(init: Init): {
  readonly sessionId: string
  readonly workspacePath: string
  readonly unattended: boolean
} {
  return {
    sessionId: init.sessionId,
    workspacePath: init.workspacePath,
    unattended: init.mode !== 'interactive',
  }
}
