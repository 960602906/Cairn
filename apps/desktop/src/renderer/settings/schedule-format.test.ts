import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { ScheduledTask } from '@cairn/protocol'
import {
  buildSpecFromUi,
  describeCronForForm,
  formatCompactRunTime,
  humanScheduleSummary,
  presetOptions,
  translateScheduleError,
} from './schedule-format.js'

const taskBase: ScheduledTask = {
  taskId: 't1',
  title: 'T',
  projectPath: '/w',
  prompt: 'p',
  permissionMode: 'read-only',
  spec: { kind: 'cron', expression: '0 9 * * 1-5' },
  enabled: true,
  runCount: 0,
  createdAt: 1,
  updatedAt: 1,
}

describe('schedule-format', () => {
  const i18n = createI18n('zh-CN')
  const i18nEn = createI18n('en-US')
  const t = i18n.getFixedT('zh-CN', 'settings')
  const tEn = i18nEn.getFixedT('en-US', 'settings')

  afterEach(() => vi.useRealTimers())

  it('translates known schedule error codes', () => {
    for (const code of [
      'schedule.not_found',
      'schedule.invalid_spec',
      'schedule.past_once',
      'schedule.untrusted_project',
      'schedule.too_many',
      'schedule.closed',
      'schedule.chat_forbidden',
      'schedule.full_access_confirm_required',
    ]) {
      expect(translateScheduleError(t, code)).not.toBe(code)
    }
    expect(translateScheduleError(t, 'other')).toBe('other')
  })

  it('builds spec from UI presets and rejects invalid input', () => {
    expect(
      buildSpecFromUi('cron', { preset: 'weekdays', time: { hour: 9, minute: 0 } }, '', '', ''),
    ).toEqual({ kind: 'cron', expression: '0 9 * * 1-5' })
    expect(
      buildSpecFromUi('cron', { preset: 'daily', time: { hour: 8, minute: 0 } }, '', '', ''),
    ).toEqual({ kind: 'cron', expression: '0 8 * * *' })
    expect(
      buildSpecFromUi(
        'cron',
        { preset: 'weekly-monday', time: { hour: 10, minute: 0 } },
        '',
        '',
        '',
      ),
    ).toEqual({ kind: 'cron', expression: '0 10 * * 1' })
    expect(buildSpecFromUi('cron', { preset: 'hourly', intervalHours: 3 }, '', '', '')).toEqual({
      kind: 'cron',
      expression: '0 */3 * * *',
    })
    expect(buildSpecFromUi('cron', { preset: 'custom' }, '15 10 * * *', '', '')).toEqual({
      kind: 'cron',
      expression: '15 10 * * *',
    })
    expect(buildSpecFromUi('cron', { preset: 'custom' }, '   ', '', '')).toBeUndefined()
    expect(buildSpecFromUi('once', { preset: 'daily' }, '', '', '')).toBeUndefined()
    expect(buildSpecFromUi('once', { preset: 'daily' }, '', 'bad', '09:00')).toBeUndefined()
    expect(buildSpecFromUi('once', { preset: 'daily' }, '', '2026-12-01', 'bad')).toBeUndefined()
    expect(buildSpecFromUi('once', { preset: 'daily' }, '', '2026-12-01', '09:30')?.kind).toBe(
      'once',
    )
    expect(buildSpecFromUi('once', { preset: 'daily' }, '', '2026-00-01', '09:00')).toBeUndefined()
    expect(
      buildSpecFromUi('cron', { preset: 'hourly', intervalHours: 99 }, '', '', ''),
    ).toBeUndefined()
  })

  it('summarizes human schedules for all preset shapes', () => {
    expect(humanScheduleSummary(taskBase, t, 'zh-CN')).toMatch(/工作日|09:00/)
    expect(
      humanScheduleSummary(
        { ...taskBase, spec: { kind: 'cron', expression: '0 8 * * *' } },
        t,
        'zh-CN',
      ),
    ).toMatch(/每天/)
    expect(
      humanScheduleSummary(
        { ...taskBase, spec: { kind: 'cron', expression: '0 9 * * 1' } },
        t,
        'zh-CN',
      ),
    ).toMatch(/周一/)
    expect(
      humanScheduleSummary(
        { ...taskBase, spec: { kind: 'cron', expression: '0 */2 * * *' } },
        t,
        'zh-CN',
      ),
    ).toMatch(/2/)
    expect(
      humanScheduleSummary(
        { ...taskBase, spec: { kind: 'cron', expression: '15 10 1 * *' } },
        t,
        'zh-CN',
      ),
    ).toContain('15 10 1 * *')
    expect(
      humanScheduleSummary(
        { ...taskBase, spec: { kind: 'once', at: Date.parse('2026-06-01T09:00:00') } },
        t,
        'zh-CN',
      ),
    ).toBe(t('scheduled.onceSummary', { time: '' }))
    expect(
      humanScheduleSummary(
        { ...taskBase, spec: { kind: 'once', at: Date.parse('2026-06-01T09:00:00') } },
        t,
        'zh-CN',
        '2026/6/1 09:00',
      ),
    ).toContain('2026/6/1 09:00')
  })

  it('formats compact run times in zh-CN and en-US', () => {
    const now = Date.parse('2026-12-01T08:00:00')
    vi.setSystemTime(now)
    const sameDay = Date.parse('2026-12-01T09:00:00')
    const tomorrow = Date.parse('2026-12-02T09:00:00')
    const dayAfter = Date.parse('2026-12-03T09:00:00')
    const nextWeek = Date.parse('2026-12-05T09:00:00')
    const far = Date.parse('2027-01-15T09:00:00')
    expect(formatCompactRunTime(sameDay, 'zh-CN', now)).toContain('今天')
    expect(formatCompactRunTime(tomorrow, 'zh-CN', now)).toContain('明天')
    expect(formatCompactRunTime(dayAfter, 'zh-CN', now)).toContain('后天')
    expect(formatCompactRunTime(nextWeek, 'zh-CN', now)).toMatch(/周/)
    expect(formatCompactRunTime(far, 'zh-CN', now)).toMatch(/1/)
    expect(formatCompactRunTime(sameDay, 'en-US', now)).toContain('Today')
    expect(formatCompactRunTime(tomorrow, 'en-US', now)).toContain('Tomorrow')
    expect(formatCompactRunTime(nextWeek, 'en-US', now)).toMatch(/Sat/)
    const midWeek = Date.parse('2026-12-04T09:00:00')
    expect(formatCompactRunTime(midWeek, 'en-US', now)).toMatch(/Fri/)
    const farEn = Date.parse('2027-02-10T09:00:00')
    expect(formatCompactRunTime(farEn, 'en-US', now)).toMatch(/Feb|2/)
  })

  it('exposes preset options and cron description', () => {
    expect(presetOptions(t).length).toBeGreaterThan(2)
    expect(presetOptions(tEn).length).toBeGreaterThan(2)
    expect(describeCronForForm('0 9 * * 1-5', 'zh-CN')).toContain('工作日')
    expect(describeCronForForm('0 9 * * 1-5', 'en-US')).toBeTruthy()
  })
})
