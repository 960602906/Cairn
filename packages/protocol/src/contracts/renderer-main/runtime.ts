import { z } from 'zod'
import { BackgroundCommand, BackgroundCommandOutput } from '../../commands.js'
import { Id } from '../../common.js'
import {
  TerminalCloseInput,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalInfo,
  TerminalOpenInput,
  TerminalOpenResult,
  TerminalResizeInput,
  TerminalWriteInput,
} from '../../embedded-terminal.js'
import {
  SchedulePreview,
  SchedulePreviewInput,
  ScheduledTask,
  ScheduledTaskCreate,
  ScheduledTaskUpdate,
} from '../../schedule.js'

export const runtimeRequests = {
  'command.list': {
    params: z.object({}),
    result: z.object({ commands: z.array(BackgroundCommand) }),
  },
  'command.output': {
    params: z.object({ commandId: Id }),
    result: BackgroundCommandOutput,
  },
  'command.stop': {
    params: z.object({ commandId: Id }),
    result: BackgroundCommand,
  },
  /**
   * 内嵌终端（ADR-0063）：用户自有 PTY。`terminal.info` 返回 PTY 是否可用与将要启动的
   * Shell；`open` 按窗口与会话复用已有终端并回放最近输出；`write` / `resize` / `close`
   * 只允许创建它的窗口操作。终端不写会话事件，也不进入模型上下文。
   */
  'terminal.info': {
    params: z.object({}),
    result: TerminalInfo,
  },
  'terminal.open': {
    params: TerminalOpenInput,
    result: TerminalOpenResult,
  },
  'terminal.write': {
    params: TerminalWriteInput,
    result: z.object({}),
  },
  'terminal.resize': {
    params: TerminalResizeInput,
    result: z.object({}),
  },
  'terminal.close': {
    params: TerminalCloseInput,
    result: z.object({}),
  },
  /**
   * 定时任务（ADR-0053）：任务列表、创建、编辑、删除、启停、立即运行与计划预览。
   * 任务或运行状态变化时主进程推送 `schedule.changed`，界面重新读取 `schedule.list`。
   */
  'schedule.list': {
    params: z.object({}),
    result: z.object({ tasks: z.array(ScheduledTask) }),
  },
  'schedule.create': {
    params: ScheduledTaskCreate,
    result: ScheduledTask,
  },
  'schedule.update': {
    params: ScheduledTaskUpdate,
    result: ScheduledTask,
  },
  'schedule.remove': {
    params: z.object({ taskId: Id }),
    result: z.object({}),
  },
  'schedule.setEnabled': {
    params: z.object({ taskId: Id, enabled: z.boolean() }),
    result: ScheduledTask,
  },
  'schedule.runNow': {
    params: z.object({ taskId: Id }),
    result: z.object({ sessionId: Id.optional() }),
  },
  'schedule.preview': {
    params: SchedulePreviewInput,
    result: SchedulePreview,
  },
}

export const runtimeEvents = {
  'command.changed': z.object({ commandId: Id }),
  /** 内嵌终端输出（ADR-0063）；只推送给创建该终端的窗口，不落库。 */
  'terminal.data': TerminalDataEvent,
  /** 内嵌终端退出（ADR-0063）；只推送给创建该终端的窗口。 */
  'terminal.exit': TerminalExitEvent,
  /** 定时任务或运行状态有变化（ADR-0053）；界面重新读取 `schedule.list`。 */
  'schedule.changed': z.object({}),
}
