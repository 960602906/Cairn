/**
 * 后台命令与定时任务仓储（M11-06）：`background_commands`、`scheduled_tasks` 与 `scheduled_task_runs`。
 *
 * 从 `storage.ts` 原样搬出。这里沿用原实现的「每次调用现场 prepare」写法（历史如此），
 * 不在拆分中顺手加语句缓存，避免改变 prepare 时机与性能特征。
 */
import type { BackgroundCommand, BackgroundCommandOutput } from '@cairn/protocol'
import {
  StorageError,
  StorageErrorCode,
  type CreateScheduledTaskInput,
  type CreateScheduledTaskRunInput,
  type ScheduledTaskRecord,
  type ScheduledTaskRunRecord,
  type Storage,
  type UpdateScheduledTaskInput,
  type UpdateScheduledTaskRunInput,
} from '../../types.js'
import type { SqliteContext } from './context.js'
import {
  toScheduledTask,
  toScheduledTaskRun,
  type ScheduledTaskRow,
  type ScheduledTaskRunRow,
} from './row-mappers.js'

/** 后台命令与定时任务（公开签名见 `Storage`）。 */
export function createOperationsStores({
  db,
  now,
}: SqliteContext): Pick<Storage, 'commands' | 'scheduledTasks'> {
  const scheduledTaskById = (taskId: string): ScheduledTaskRecord | undefined => {
    const row = db
      .prepare<[string], ScheduledTaskRow>('SELECT * FROM scheduled_tasks WHERE task_id = ?')
      .get(taskId)
    return row && toScheduledTask(row)
  }

  const scheduledTaskRunById = (runId: string): ScheduledTaskRunRecord | undefined => {
    const row = db
      .prepare<[string], ScheduledTaskRunRow>('SELECT * FROM scheduled_task_runs WHERE run_id = ?')
      .get(runId)
    return row && toScheduledTaskRun(row)
  }

  const backgroundCommand = (commandId: string): BackgroundCommand | undefined => {
    const row = db
      .prepare<
        [string],
        {
          command_id: string
          session_id: string
          run_id: string
          command: string
          cwd: string
          started_at: number
          ended_at: number | null
          exit_code: number | null
          status: BackgroundCommand['status']
        }
      >(
        `SELECT command_id, session_id, run_id, command, cwd, started_at, ended_at, exit_code, status
      FROM background_commands WHERE command_id = ?`,
      )
      .get(commandId)
    if (!row) return undefined
    return {
      commandId: row.command_id,
      sessionId: row.session_id,
      runId: row.run_id,
      command: row.command,
      cwd: row.cwd,
      startedAt: row.started_at,
      status: row.status,
      ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
      ...(row.exit_code === null && row.ended_at === null ? {} : { exitCode: row.exit_code }),
    }
  }

  return {
    commands: {
      create(record) {
        if (!db.prepare('SELECT 1 FROM sessions WHERE session_id = ?').get(record.sessionId)) {
          throw new StorageError(StorageErrorCode.NotFound, { sessionId: record.sessionId })
        }
        if (
          db.prepare('SELECT 1 FROM background_commands WHERE command_id = ?').get(record.commandId)
        ) {
          throw new StorageError(StorageErrorCode.Conflict, { commandId: record.commandId })
        }
        db.prepare(
          `INSERT INTO background_commands
          (command_id, session_id, run_id, command, cwd, started_at, ended_at, exit_code, status)
          VALUES (@commandId, @sessionId, @runId, @command, @cwd, @startedAt, @endedAt, @exitCode, @status)`,
        ).run({ ...record, endedAt: record.endedAt ?? null, exitCode: record.exitCode ?? null })
        return record
      },
      get: backgroundCommand,
      list() {
        const ids = db
          .prepare<[], { command_id: string }>(
            'SELECT command_id FROM background_commands ORDER BY started_at DESC, rowid DESC',
          )
          .all()
        return ids.map(({ command_id }) => backgroundCommand(command_id)!)
      },
      finish(commandId, status, exitCode, endedAt) {
        const result = db
          .prepare(
            `UPDATE background_commands SET status = ?, exit_code = ?, ended_at = ?
          WHERE command_id = ?`,
          )
          .run(status, exitCode, endedAt, commandId)
        if (result.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { commandId })
        return backgroundCommand(commandId)!
      },
      saveOutput(commandId, output) {
        const result = db
          .prepare('UPDATE background_commands SET output = ? WHERE command_id = ?')
          .run(JSON.stringify(output), commandId)
        if (result.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { commandId })
      },
      output(commandId) {
        const row = db
          .prepare<[string], { output: string | null }>(
            'SELECT output FROM background_commands WHERE command_id = ?',
          )
          .get(commandId)
        return row?.output ? (JSON.parse(row.output) as BackgroundCommandOutput) : undefined
      },
    },

    scheduledTasks: {
      list: () =>
        db
          .prepare<[], ScheduledTaskRow>(
            'SELECT * FROM scheduled_tasks ORDER BY created_at DESC, task_id DESC',
          )
          .all()
          .map(toScheduledTask),
      get: scheduledTaskById,
      nextDue() {
        const row = db
          .prepare<[], ScheduledTaskRow>(
            `SELECT * FROM scheduled_tasks
             WHERE enabled = 1 AND next_run_at IS NOT NULL
             ORDER BY next_run_at ASC, task_id ASC
             LIMIT 1`,
          )
          .get()
        return row && toScheduledTask(row)
      },
      create(input: CreateScheduledTaskInput) {
        if (scheduledTaskById(input.taskId)) {
          throw new StorageError(StorageErrorCode.Conflict, { taskId: input.taskId })
        }
        const at = now()
        db.prepare(
          `INSERT INTO scheduled_tasks
             (task_id, title, project_path, prompt, agent_id, agent_version,
              model_provider_id, model_id, permission_mode, schedule_kind, schedule_expr,
              enabled, worktree, next_run_at, run_count, created_at, updated_at)
           VALUES (@taskId, @title, @projectPath, @prompt, @agentId, @agentVersion,
              @modelProviderId, @modelId, @permissionMode, @scheduleKind, @scheduleExpr,
              @enabled, @worktree, @nextRunAt, 0, @at, @at)`,
        ).run({
          taskId: input.taskId,
          title: input.title,
          projectPath: input.projectPath,
          prompt: input.prompt,
          agentId: input.agent?.id ?? null,
          agentVersion: input.agent?.version ?? null,
          modelProviderId: input.model?.providerId ?? null,
          modelId: input.model?.modelId ?? null,
          permissionMode: input.permissionMode,
          scheduleKind: input.spec.kind,
          scheduleExpr: input.spec.kind === 'cron' ? input.spec.expression : String(input.spec.at),
          enabled: input.enabled ? 1 : 0,
          worktree: input.worktree ? 1 : 0,
          nextRunAt: input.nextRunAt ?? null,
          at,
        })
        return scheduledTaskById(input.taskId)!
      },
      update(taskId: string, patch: UpdateScheduledTaskInput) {
        if (!scheduledTaskById(taskId)) {
          throw new StorageError(StorageErrorCode.NotFound, { taskId })
        }
        const agentChanged = patch.agent !== undefined
        const modelChanged = patch.model !== undefined
        const specChanged = patch.spec !== undefined
        const nextRunAtChanged = patch.nextRunAt !== undefined
        db.prepare(
          `UPDATE scheduled_tasks SET
             title = coalesce(@title, title),
             project_path = coalesce(@projectPath, project_path),
             prompt = coalesce(@prompt, prompt),
             agent_id = CASE WHEN @agentChanged = 1 THEN @agentId ELSE agent_id END,
             agent_version = CASE WHEN @agentChanged = 1 THEN @agentVersion
               ELSE agent_version END,
             model_provider_id = CASE WHEN @modelChanged = 1 THEN @modelProviderId
               ELSE model_provider_id END,
             model_id = CASE WHEN @modelChanged = 1 THEN @modelId ELSE model_id END,
             permission_mode = coalesce(@permissionMode, permission_mode),
             schedule_kind = CASE WHEN @specChanged = 1 THEN @scheduleKind
               ELSE schedule_kind END,
             schedule_expr = CASE WHEN @specChanged = 1 THEN @scheduleExpr
               ELSE schedule_expr END,
             enabled = coalesce(@enabled, enabled),
             worktree = coalesce(@worktree, worktree),
             next_run_at = CASE WHEN @nextRunAtChanged = 1 THEN @nextRunAt
               ELSE next_run_at END,
             last_run_at = coalesce(@lastRunAt, last_run_at),
             last_status = coalesce(@lastStatus, last_status),
             last_session_id = coalesce(@lastSessionId, last_session_id),
             run_count = coalesce(@runCount, run_count),
             updated_at = @at
           WHERE task_id = @taskId`,
        ).run({
          taskId,
          title: patch.title ?? null,
          projectPath: patch.projectPath ?? null,
          prompt: patch.prompt ?? null,
          agentChanged: agentChanged ? 1 : 0,
          agentId: patch.agent?.id ?? null,
          agentVersion: patch.agent?.version ?? null,
          modelChanged: modelChanged ? 1 : 0,
          modelProviderId: patch.model?.providerId ?? null,
          modelId: patch.model?.modelId ?? null,
          permissionMode: patch.permissionMode ?? null,
          specChanged: specChanged ? 1 : 0,
          scheduleKind: patch.spec?.kind ?? null,
          scheduleExpr:
            patch.spec === undefined
              ? null
              : patch.spec.kind === 'cron'
                ? patch.spec.expression
                : String(patch.spec.at),
          enabled: patch.enabled === undefined ? null : patch.enabled ? 1 : 0,
          worktree: patch.worktree === undefined ? null : patch.worktree ? 1 : 0,
          nextRunAtChanged: nextRunAtChanged ? 1 : 0,
          nextRunAt: patch.nextRunAt ?? null,
          lastRunAt: patch.lastRunAt ?? null,
          lastStatus: patch.lastStatus ?? null,
          lastSessionId: patch.lastSessionId ?? null,
          runCount: patch.runCount ?? null,
          at: now(),
        })
        return scheduledTaskById(taskId)!
      },
      remove(taskId: string) {
        if (!scheduledTaskById(taskId)) {
          throw new StorageError(StorageErrorCode.NotFound, { taskId })
        }
        db.transaction(() => {
          db.prepare('DELETE FROM scheduled_task_runs WHERE task_id = ?').run(taskId)
          db.prepare('DELETE FROM scheduled_tasks WHERE task_id = ?').run(taskId)
        })()
      },
      runs: {
        create(input: CreateScheduledTaskRunInput) {
          if (!scheduledTaskById(input.taskId)) {
            throw new StorageError(StorageErrorCode.NotFound, { taskId: input.taskId })
          }
          if (scheduledTaskRunById(input.runId)) {
            throw new StorageError(StorageErrorCode.Conflict, { runId: input.runId })
          }
          db.prepare(
            `INSERT INTO scheduled_task_runs
               (run_id, task_id, scheduled_for, session_id, status, detail, started_at, finished_at)
             VALUES (@runId, @taskId, @scheduledFor, @sessionId, @status, @detail, @startedAt,
               @finishedAt)`,
          ).run({
            runId: input.runId,
            taskId: input.taskId,
            scheduledFor: input.scheduledFor,
            sessionId: input.sessionId ?? null,
            status: input.status,
            detail: input.detail ?? null,
            startedAt: now(),
            finishedAt: input.finishedAt ?? null,
          })
          return scheduledTaskRunById(input.runId)!
        },
        update(runId: string, patch: UpdateScheduledTaskRunInput) {
          if (!scheduledTaskRunById(runId)) {
            throw new StorageError(StorageErrorCode.NotFound, { runId })
          }
          const detailChanged = patch.detail !== undefined
          db.prepare(
            `UPDATE scheduled_task_runs SET
               status = coalesce(@status, status),
               session_id = coalesce(@sessionId, session_id),
               detail = CASE WHEN @detailChanged = 1 THEN @detail ELSE detail END,
               finished_at = coalesce(@finishedAt, finished_at)
             WHERE run_id = @runId`,
          ).run({
            runId,
            status: patch.status ?? null,
            sessionId: patch.sessionId ?? null,
            detailChanged: detailChanged ? 1 : 0,
            detail: patch.detail ?? null,
            finishedAt: patch.finishedAt ?? null,
          })
          return scheduledTaskRunById(runId)!
        },
        get: scheduledTaskRunById,
        list(taskId: string, limit = 20) {
          return db
            .prepare<{ taskId: string; limit: number }, ScheduledTaskRunRow>(
              `SELECT * FROM scheduled_task_runs
               WHERE task_id = @taskId
               ORDER BY started_at DESC, run_id DESC
               LIMIT @limit`,
            )
            .all({ taskId, limit: Math.max(0, limit) })
            .map(toScheduledTaskRun)
        },
        activeForTask(taskId: string) {
          const row = db
            .prepare<[string], ScheduledTaskRunRow>(
              `SELECT * FROM scheduled_task_runs
               WHERE task_id = ? AND status = 'running'
               ORDER BY started_at DESC LIMIT 1`,
            )
            .get(taskId)
          return row && toScheduledTaskRun(row)
        },
        countRunning() {
          const row = db
            .prepare<[], { count: number }>(
              "SELECT COUNT(*) AS count FROM scheduled_task_runs WHERE status = 'running'",
            )
            .get()
          return row?.count ?? 0
        },
        interruptRunning() {
          const result = db
            .prepare(
              `UPDATE scheduled_task_runs
               SET status = 'error', detail = coalesce(detail, 'interrupted'), finished_at = @at
               WHERE status = 'running'`,
            )
            .run({ at: now() })
          return result.changes
        },
      },
    },
  }
}
