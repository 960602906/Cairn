import { describe, expect, it } from 'vitest'
import {
  SCHEDULE_CRON_MAX,
  SCHEDULE_PROMPT_MAX,
  SCHEDULE_TITLE_MAX,
  ScheduleErrorCode,
  SchedulePreviewInput,
  ScheduleSpec,
  ScheduledTaskCreate,
  ScheduledTaskUpdate,
} from './schedule.js'
import { MainForRenderer } from './contracts/renderer-main.js'

const base = {
  title: '每日整理',
  projectPath: '/Users/me/project',
  prompt: '整理昨天的提交并生成报告',
  spec: { kind: 'cron' as const, expression: '0 9 * * 1-5' },
}

describe('schedule protocol', () => {
  it('创建输入带安全默认值', () => {
    const parsed = ScheduledTaskCreate.parse(base)
    expect(parsed.permissionMode).toBe('read-only')
    expect(parsed.enabled).toBe(true)
    expect(parsed.agent).toBeUndefined()
    expect(parsed.model).toBeUndefined()
  })

  it('接受 POSIX、盘符与 UNC 绝对路径', () => {
    for (const projectPath of ['/tmp/x', 'C:\\proj', 'C:/proj', '\\\\server\\share']) {
      expect(ScheduledTaskCreate.safeParse({ ...base, projectPath }).success).toBe(true)
    }
  })

  it('拒绝相对路径、空标题与超长文本', () => {
    expect(ScheduledTaskCreate.safeParse({ ...base, projectPath: 'relative/dir' }).success).toBe(
      false,
    )
    expect(ScheduledTaskCreate.safeParse({ ...base, projectPath: 'C:relative' }).success).toBe(
      false,
    )
    expect(ScheduledTaskCreate.safeParse({ ...base, title: '   ' }).success).toBe(false)
    expect(
      ScheduledTaskCreate.safeParse({ ...base, title: 'x'.repeat(SCHEDULE_TITLE_MAX + 1) }).success,
    ).toBe(false)
    expect(
      ScheduledTaskCreate.safeParse({ ...base, prompt: 'x'.repeat(SCHEDULE_PROMPT_MAX + 1) })
        .success,
    ).toBe(false)
  })

  it('计划区分 Cron 与一次性时间', () => {
    expect(ScheduleSpec.safeParse({ kind: 'cron', expression: '0 9 * * *' }).success).toBe(true)
    expect(
      ScheduleSpec.safeParse({ kind: 'cron', expression: 'x'.repeat(SCHEDULE_CRON_MAX + 1) })
        .success,
    ).toBe(false)
    expect(ScheduleSpec.safeParse({ kind: 'once', at: 1_800_000_000_000 }).success).toBe(true)
    expect(ScheduleSpec.safeParse({ kind: 'once' }).success).toBe(false)
    expect(ScheduleSpec.safeParse({ kind: 'other' }).success).toBe(false)
  })

  it('编辑输入必须带 taskId', () => {
    expect(ScheduledTaskUpdate.safeParse(base).success).toBe(false)
    expect(ScheduledTaskUpdate.safeParse({ ...base, taskId: 'task-1' }).success).toBe(true)
  })

  it('预览输入复用计划结构', () => {
    expect(
      SchedulePreviewInput.safeParse({ spec: { kind: 'cron', expression: '*/5 * * * *' } }).success,
    ).toBe(true)
  })

  it('错误码稳定', () => {
    expect(ScheduleErrorCode.NotFound).toBe('schedule.not_found')
    expect(ScheduleErrorCode.InvalidSpec).toBe('schedule.invalid_spec')
    expect(ScheduleErrorCode.ChatForbidden).toBe('schedule.chat_forbidden')
    expect(ScheduleErrorCode.FullAccessConfirmRequired).toBe(
      'schedule.full_access_confirm_required',
    )
  })

  it('渲染 ↔ 主进程契约包含 schedule 请求与推送', () => {
    const requests = MainForRenderer.requests as Record<string, unknown>
    expect(requests['schedule.list']).toBeDefined()
    expect(requests['schedule.create']).toBeDefined()
    expect(requests['schedule.preview']).toBeDefined()
    const events = MainForRenderer.events as Record<string, unknown>
    expect(events['schedule.changed']).toBeDefined()
  })
})
