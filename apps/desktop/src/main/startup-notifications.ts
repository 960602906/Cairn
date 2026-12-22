/**
 * 活动中心系统通知（从 `startup.ts` 拆出）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 启动接线的依赖种类多，类型在 startup.ts 处已确定 */
import { BrowserWindow, Notification } from 'electron'
import { createActivityNotifier } from './services/activity-notifier.js'
import { createMessageNotifier } from './services/message-notifier.js'
import { mainT } from './main-i18n.js'
import type { ScheduledTaskRunRecord, ScheduledTaskRecord } from '@cairn/storage'

export interface NotificationDeps {
  readonly [key: string]: any
}

export function createStartupNotifications(deps: NotificationDeps) {
  const {
    activity,
    agents,
    events,
    gateway,
    openActivitySessionWhenReady,
    reportError,
    scheduleRef,
    settings,
    storage,
  } = deps

  const isForeground = () =>
    BrowserWindow.getAllWindows().some((window) => window.isVisible() && window.isFocused())
  const notificationsEnabled = () => settings.get().activityNotifications !== false
  const showNotification = ({
    title,
    body,
    sessionId,
  }: {
    title: string
    body: string
    sessionId: string
  }) => {
    if (!Notification.isSupported()) return
    try {
      const notification = new Notification({ title, body })
      notification.on('click', () => {
        openActivitySessionWhenReady(() => gateway.openActivitySession(sessionId))
      })
      notification.show()
    } catch (error) {
      reportError(error)
    }
  }

  /** 活动中心系统通知（M4-06）：只在所有窗口都不在前台时发送，按会话合并。 */
  const activityNotifier = createActivityNotifier({
    activity,
    isForeground,
    enabled: notificationsEnabled,
    shouldNotify: (sessionId, kind) => {
      if (storage.sessions.get(sessionId)?.kind === 'scheduled') return false
      // 定时任务的完成通知由 schedule 专用通道发送；用户接管后的审批仍按普通会话提醒。
      return kind !== 'completed' || scheduleRef.service?.isTaskSession(sessionId) !== true
    },
    format: ({ kind, title, agentId }) => {
      const locale = settings.get().locale
      const english = locale === 'en-US'
      let agentName = agentId
      try {
        const definition = agents.get({ agentId }).published
        agentName =
          definition?.name[english ? 'en-US' : 'zh-CN'] ?? definition?.name['en-US'] ?? agentId
      } catch {
        // 定义已删除时仍用 id，通知本身不应失败。
      }
      return {
        title: title || agentName,
        body:
          kind === 'approval'
            ? mainT(locale, 'notification.activity.approval', { agent: agentName })
            : mainT(locale, 'notification.activity.completed', { agent: agentName }),
      }
    },
    notify: showNotification,
    onError: reportError,
  })

  /** 跨会话消息通知（ADR-0067）：不显示消息正文，点击打开接收会话。 */
  const messageNotifier = createMessageNotifier({
    events,
    isForeground,
    enabled: notificationsEnabled,
    sessionTitle: (sessionId) => storage.sessions.get(sessionId)?.title ?? sessionId,
    format: ({ sessionId, sessionTitle, kind }) => {
      const locale = settings.get().locale
      return {
        title: sessionTitle || sessionId,
        body: mainT(locale, `notification.message.${kind}`, { session: sessionTitle || sessionId }),
      }
    },
    notify: showNotification,
    onError: reportError,
  })

  return {
    close() {
      activityNotifier.close()
      messageNotifier.close()
    },
  }
}

/** 定时任务跑完后的系统通知（ADR-0053，从 startup.ts 拆出）。 */
export function createScheduleRunFinishedNotifier(options: {
  readonly settings: NotificationDeps['settings']
  readonly reportError: (error: unknown) => void
  readonly openActivitySessionWhenReady: () => NotificationDeps['openActivitySessionWhenReady']
  readonly scheduleNotifierRef: { openSession?: (sessionId: string) => void }
}) {
  const { settings, reportError, openActivitySessionWhenReady, scheduleNotifierRef } = options
  return (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord) => {
    if (settings.get().activityNotifications === false) return
    if (BrowserWindow.getAllWindows().some((window) => window.isVisible() && window.isFocused())) {
      return
    }
    if (!Notification.isSupported()) return
    const locale = settings.get().locale
    try {
      const notification = new Notification({
        title: mainT(locale, 'notification.schedule.title'),
        body: `${task.title} · ${mainT(locale, `notification.schedule.${run.status}`)}`,
      })
      const sessionId = run.sessionId
      if (sessionId !== undefined) {
        notification.on('click', () => {
          openActivitySessionWhenReady()(() => scheduleNotifierRef.openSession?.(sessionId))
        })
      }
      notification.show()
    } catch (error) {
      reportError(error)
    }
  }
}
