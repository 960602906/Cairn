import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROJECT_ID,
  MAX_IMAGE_BYTES,
  MainForRenderer,
  RESERVED_RENDERER_MAIN_METHODS,
  RendererForMain,
} from './index.js'

/**
 * M11-06 拆分后的契约完整性：命名空间拆到子模块，但合并出来的请求 / 事件集合必须与拆分前一致。
 * 数量变化时同步更新这里，提醒评审确认是新增接口而不是拆分漏项。
 */
describe('MainForRenderer 契约（renderer-main 拆分后）', () => {
  it('保留全部请求与事件', () => {
    expect(Object.keys(MainForRenderer.requests)).toHaveLength(222)
    expect(Object.keys(MainForRenderer.events)).toHaveLength(17)

    for (const name of [
      'app.info',
      'app.exportDiagnostics',
      'app.revealDiagnostics',
      'app.fallbackAction',
      'app.safeMode',
      'app.exitSafeMode',
      'sandbox.status',
      'update.status',
      'session.create',
      'session.prompt',
      'session.subscribe',
      'project.gitLog',
      'project.gitWorkingStatus',
      'fs.list',
      'artifact.list',
      'plan.approve',
      'goal.set',
      'team.list',
      'run.inspect',
      'settings.get',
      'credentials.set',
      'provider.test',
      'permissions.list',
      'approval.pending',
      'question.pending',
      'memory.list',
      'session.message.send',
      'session.message.list',
      'session.message.read',
      'session.setAutoHandleInbox',
      'session.suggestPrompt',
      'session.suggestPrompt.cancel',
      'session.sideQuestion',
      'session.sideQuestion.cancel',
      'activity.list',
      'changes.list',
      'changeset.apply',
      'checkpoint.list',
      'skill.list',
      'hub.skills',
      'mcp.list',
      'hooks.list',
      'hooks.setEnabled',
      'hooks.revealFile',
      'agent.list',
      'command.list',
      'command.subscribeOutput',
      'command.unsubscribeOutput',
      'terminal.info',
      'schedule.list',
      'hooks.status',
      'hooks.trust',
      'hooks.revoke',
      'hooks.test',
    ] as const) {
      expect(MainForRenderer.requests[name], name).toBeDefined()
    }
  })

  it('保留全部推送事件', () => {
    for (const name of [
      'session.events',
      'approval.changed',
      'question.changed',
      'mcp.status',
      'update.status',
      'activity.changed',
      'agents.changed',
      'projects.changed',
      'activity.open',
      'command.changed',
      'command.output',
      'terminal.data',
      'terminal.exit',
      'schedule.changed',
      'artifact.changed',
      'app.exportDiagnosticsRequested',
    ] as const) {
      expect(MainForRenderer.events[name], name).toBeDefined()
    }
  })

  it('保留原有的边界导出', () => {
    expect(RendererForMain.requests).toEqual({})
    expect(RESERVED_RENDERER_MAIN_METHODS).toEqual([])
    expect(DEFAULT_PROJECT_ID).toBeTruthy()
    expect(MAX_IMAGE_BYTES).toBeGreaterThan(0)
  })
})
