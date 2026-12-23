/**
 * 用户 Hooks 的设置页与 Agent 管理（读写 hooks.json，不经过文件工具）。
 *
 * 全局文件始终在应用数据根目录；项目文件对应当前会话工作区的 `.cairn/hooks.json`。
 * 项目 Hooks 的执行仍受信任模型约束，但未信任时设置页与 list_hooks 仍可查看文件内容。
 */
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  addHookToDocument,
  deleteHookFromDocument,
  formatHookId,
  parseHookFileDocument,
  parseHookId,
  serializeHookFileDocument,
  setHookEnabledInDocument,
  stableHookEntryPayload,
  updateHookInDocument,
  type HookFileDocument,
  type HookScope,
} from '@cairn/core'
import {
  HookConfigSchema,
  HookWriteInput,
  RpcError,
  type HookAgentList,
  type HookConfig,
  type HookPatchInput,
  type HookSettingsEntry,
  type HookSettingsGroup,
  type HookSettingsView,
} from '@cairn/protocol'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { lstatSync } from 'node:fs'
import type { Storage } from '@cairn/storage'
import { MAX_HOOKS_FILE_BYTES, readHooksFile } from './hook-service.js'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'

export interface HookAdminServiceOptions {
  readonly globalFile: string
  readonly storage: Pick<Storage, 'sessions' | 'projects'>
  readonly workspaceTrust: WorkspaceTrustCommands
  readonly revealPath: (absolutePath: string) => void
  readonly safeMode: () => boolean
  /** 写操作成功后刷新运行中宿主的 Hook 配置。 */
  readonly onHooksChanged?: (sessionId: string | undefined) => void
  /** 激活态插件包的 Hooks（M16-01）；排在全局与项目配置之后。 */
  readonly pluginHooksForSession?: (sessionId: string) => readonly HookConfig[]
}

export interface HookAdminService {
  listSettings(input: { sessionId?: string | undefined }): HookSettingsView
  setEnabled(input: {
    sessionId?: string | undefined
    hookId: string
    fingerprint: string
    enabled: boolean
  }): HookSettingsView
  revealFile(input: { sessionId?: string | undefined; source: HookScope }): void
  listForAgent(sessionId: string): HookAgentList
  createForAgent(sessionId: string, input: HookWriteInput): HookAgentList
  updateForAgent(sessionId: string, input: HookPatchInput): HookAgentList
  deleteForAgent(sessionId: string, input: { hookId: string; fingerprint: string }): HookAgentList
  configsForSession(sessionId: string): HookConfig[]
}

function fingerprintOf(raw: unknown): string {
  return createHash('sha256').update(stableHookEntryPayload(raw)).digest('hex').slice(0, 16)
}

function displayPath(absolute: string): string {
  const home = homedir()
  const normalized = absolute.replaceAll('\\', '/')
  const homeNorm = home.replaceAll('\\', '/')
  if (normalized.startsWith(homeNorm)) {
    return `~${normalized.slice(homeNorm.length)}`
  }
  return absolute
}

function readDocument(file: string): HookFileDocument | undefined {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(file)
  } catch {
    return { shape: 'array', entries: [] }
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_HOOKS_FILE_BYTES) return undefined
  try {
    return parseHookFileDocument(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function writeDocument(file: string, document: HookFileDocument): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, serializeHookFileDocument(document), 'utf8')
}

function resolveContext(
  options: HookAdminServiceOptions,
  sessionId: string | undefined,
): {
  sessionId?: string | undefined
  projectId?: string
  projectName?: string
  workspacePath?: string
  projectLoaded: boolean
  projectBlockedReason?: 'untrusted' | 'safe_mode' | 'no_session' | 'no_project'
  projectFile?: string
} {
  if (sessionId === undefined) {
    return { projectLoaded: false, projectBlockedReason: 'no_session' }
  }
  const session = options.storage.sessions.get(sessionId)
  if (!session) {
    return { sessionId, projectLoaded: false, projectBlockedReason: 'no_session' }
  }
  const project = options.storage.projects.get(session.projectId)
  if (!project || project.removedAt !== undefined) {
    return { sessionId, projectLoaded: false, projectBlockedReason: 'no_project' }
  }
  const safeMode = options.safeMode()
  const trusted = options.workspaceTrust.isTrusted({
    projectId: session.projectId,
    sessionId,
  })
  const projectFile = join(session.workspacePath, '.cairn', 'hooks.json')
  if (safeMode) {
    return {
      sessionId,
      projectId: session.projectId,
      projectName: project.name,
      workspacePath: session.workspacePath,
      projectLoaded: false,
      projectBlockedReason: 'safe_mode',
      projectFile,
    }
  }
  if (!trusted) {
    return {
      sessionId,
      projectId: session.projectId,
      projectName: project.name,
      workspacePath: session.workspacePath,
      projectLoaded: false,
      projectBlockedReason: 'untrusted',
      projectFile,
    }
  }
  return {
    sessionId,
    projectId: session.projectId,
    projectName: project.name,
    workspacePath: session.workspacePath,
    projectLoaded: true,
    projectFile,
  }
}

function matcherText(matcher: HookConfig['matcher']): string | undefined {
  if (matcher === undefined) return undefined
  return typeof matcher === 'string' ? matcher : JSON.stringify(matcher)
}

function entryState(
  scope: HookScope,
  loaded: boolean,
  entry: HookFileDocument['entries'][number],
): HookSettingsEntry['state'] {
  if (entry.kind === 'skipped') return 'skipped'
  if (scope === 'project' && !loaded) return 'not_loaded'
  if (entry.config.enabled === false) return 'disabled'
  return 'active'
}

function toSettingsEntry(
  scope: HookScope,
  loaded: boolean,
  entry: HookFileDocument['entries'][number],
): HookSettingsEntry {
  const hookId = formatHookId(scope, entry.index)
  const fingerprint = fingerprintOf(entry.raw)
  if (entry.kind === 'skipped') {
    return {
      hookId,
      source: scope,
      index: entry.index,
      state: 'skipped',
      skipReason: entry.reason,
      fingerprint,
    }
  }
  return {
    hookId,
    source: scope,
    index: entry.index,
    state: entryState(scope, loaded, entry),
    event: entry.config.event,
    command: entry.config.command,
    ...(entry.config.matcher === undefined ? {} : { matcher: matcherText(entry.config.matcher) }),
    ...(entry.config.timeoutMs === undefined ? {} : { timeoutMs: entry.config.timeoutMs }),
    ...(entry.config.allowUnattended === undefined
      ? {}
      : { allowUnattended: entry.config.allowUnattended }),
    ...(entry.config.enabled === undefined ? {} : { enabled: entry.config.enabled }),
    fingerprint,
  }
}

function groupForFile(
  scope: HookScope,
  absolutePath: string,
  loaded: boolean,
  blockedReason: HookSettingsGroup['blockedReason'],
  document: HookFileDocument,
): HookSettingsGroup {
  return {
    source: scope,
    path: absolutePath,
    displayPath: displayPath(absolutePath),
    loaded,
    ...(blockedReason === undefined ? {} : { blockedReason }),
    entries: document.entries.map((entry) => toSettingsEntry(scope, loaded, entry)),
  }
}

function assertWritableProject(context: ReturnType<typeof resolveContext>): void {
  if (context.projectBlockedReason === 'untrusted') {
    throw new RpcError('hooks.project_untrusted', {
      detail:
        'Project is not trusted; project hooks cannot be changed until the project is trusted.',
    })
  }
  if (context.projectBlockedReason === 'safe_mode') {
    throw new RpcError('hooks.safe_mode', {
      detail: 'Safe mode is enabled; project hooks cannot be changed.',
    })
  }
  if (context.projectFile === undefined) {
    throw new RpcError('hooks.no_project', {
      detail: 'No active project workspace for project hooks.',
    })
  }
}

function locateEntry(
  document: HookFileDocument,
  hookId: string,
  fingerprint: string,
): { index: number; entry: HookFileDocument['entries'][number] } {
  const parsed = parseHookId(hookId)
  if (parsed === undefined) {
    throw new RpcError('hooks.invalid_id', { hookId })
  }
  const entry = document.entries.find((item) => item.index === parsed.index)
  if (entry === undefined) {
    throw new RpcError('hooks.not_found', {
      hookId,
      detail: 'No hook at that id in the current file.',
    })
  }
  if (fingerprintOf(entry.raw) !== fingerprint) {
    throw new RpcError('hooks.stale', {
      hookId,
      detail: 'hooks.json changed since this hook was listed. Call list_hooks again.',
    })
  }
  return { index: parsed.index, entry }
}

function mutateFile(
  options: HookAdminServiceOptions,
  scope: HookScope,
  context: ReturnType<typeof resolveContext>,
  mutate: (document: HookFileDocument) => HookFileDocument | undefined,
): void {
  const file =
    scope === 'global' ? options.globalFile : (assertWritableProject(context), context.projectFile!)
  const before = readDocument(file)
  if (before === undefined) {
    throw new RpcError('hooks.invalid_file', { path: file })
  }
  const after = mutate(before)
  if (after === undefined) {
    throw new RpcError('hooks.invalid', { detail: 'Hook change was rejected by validation.' })
  }
  writeDocument(file, after)
  options.onHooksChanged?.(context.sessionId)
}

function agentListFromView(
  view: HookSettingsView,
  context: ReturnType<typeof resolveContext>,
): HookAgentList {
  const hooks = view.groups.flatMap((group) =>
    group.entries.flatMap((entry) => {
      if (entry.state === 'skipped' || entry.event === undefined || entry.command === undefined) {
        return []
      }
      return [
        {
          hookId: entry.hookId,
          source: entry.source,
          event: entry.event,
          command: entry.command,
          ...(entry.matcher === undefined ? {} : { matcher: entry.matcher }),
          ...(entry.timeoutMs === undefined ? {} : { timeoutMs: entry.timeoutMs }),
          ...(entry.allowUnattended === undefined
            ? {}
            : { allowUnattended: entry.allowUnattended }),
          ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
          loaded: entry.state !== 'not_loaded',
        },
      ]
    }),
  )
  const skipped = view.groups.flatMap((group) =>
    group.entries.flatMap((entry) =>
      entry.state === 'skipped' && entry.skipReason
        ? [
            {
              hookId: entry.hookId,
              source: entry.source,
              index: entry.index,
              reason: entry.skipReason,
            },
          ]
        : [],
    ),
  )
  return {
    hooks,
    skipped,
    projectHooksLoaded: context.projectLoaded,
    ...(context.projectBlockedReason === 'no_session' ||
    context.projectBlockedReason === 'no_project'
      ? { projectHooksBlockedReason: context.projectBlockedReason }
      : context.projectBlockedReason === 'untrusted'
        ? { projectHooksBlockedReason: 'untrusted' }
        : context.projectBlockedReason === 'safe_mode'
          ? { projectHooksBlockedReason: 'safe_mode' }
          : {}),
  }
}

export function createHookAdminService(options: HookAdminServiceOptions): HookAdminService {
  const buildView = (sessionId: string | undefined): HookSettingsView => {
    const context = resolveContext(options, sessionId)
    const globalDoc = readDocument(options.globalFile) ?? { shape: 'array' as const, entries: [] }
    const groups: HookSettingsGroup[] = [
      groupForFile('global', options.globalFile, true, undefined, globalDoc),
    ]
    if (context.projectFile !== undefined) {
      const projectDoc = readDocument(context.projectFile) ?? {
        shape: 'array' as const,
        entries: [],
      }
      groups.push(
        groupForFile(
          'project',
          context.projectFile,
          context.projectLoaded,
          context.projectBlockedReason === 'untrusted'
            ? 'untrusted'
            : context.projectBlockedReason === 'safe_mode'
              ? 'safe_mode'
              : undefined,
          projectDoc,
        ),
      )
    }
    return {
      groups,
      ...(context.projectName ? { projectName: context.projectName } : {}),
    }
  }

  return {
    listSettings(input) {
      return buildView(input.sessionId)
    },

    setEnabled(input) {
      const parsed = parseHookId(input.hookId)
      if (parsed === undefined) throw new RpcError('hooks.invalid_id', { hookId: input.hookId })
      const context = resolveContext(options, input.sessionId)
      if (parsed.scope === 'project') assertWritableProject(context)
      mutateFile(options, parsed.scope, context, (document) => {
        locateEntry(document, input.hookId, input.fingerprint)
        if (document.entries.find((item) => item.index === parsed.index)?.kind !== 'valid') {
          throw new RpcError('hooks.not_found', { hookId: input.hookId })
        }
        return setHookEnabledInDocument(document, parsed.index, input.enabled)
      })
      return buildView(input.sessionId)
    },

    revealFile(input) {
      const context = resolveContext(options, input.sessionId)
      const target =
        input.source === 'global' ? options.globalFile : (context.projectFile ?? undefined)
      if (target === undefined) {
        throw new RpcError('hooks.no_project', {
          detail: 'No project hooks file for this session.',
        })
      }
      options.revealPath(target)
    },

    listForAgent(sessionId) {
      const view = buildView(sessionId)
      const context = resolveContext(options, sessionId)
      return agentListFromView(view, context)
    },

    createForAgent(sessionId, input) {
      const parsedInput = HookWriteInput.safeParse(input)
      if (!parsedInput.success) {
        throw new RpcError('hooks.invalid', {
          detail: parsedInput.error.issues[0]?.message ?? 'Invalid hook input.',
        })
      }
      const config = HookConfigSchema.parse(parsedInput.data)
      const context = resolveContext(options, sessionId)
      if (input.source === 'project') assertWritableProject(context)
      mutateFile(options, input.source, context, (document) => addHookToDocument(document, config))
      return agentListFromView(buildView(sessionId), resolveContext(options, sessionId))
    },

    updateForAgent(sessionId, input) {
      const parsed = parseHookId(input.hookId)
      if (parsed === undefined) throw new RpcError('hooks.invalid_id', { hookId: input.hookId })
      const context = resolveContext(options, sessionId)
      if (parsed.scope === 'project') assertWritableProject(context)
      mutateFile(options, parsed.scope, context, (document) => {
        locateEntry(document, input.hookId, input.fingerprint)
        const patch: Partial<HookConfig> = {}
        if (input.event !== undefined) patch.event = input.event
        if (input.command !== undefined) patch.command = input.command
        if (input.matcher !== undefined) patch.matcher = input.matcher
        if (input.timeoutMs !== undefined) patch.timeoutMs = input.timeoutMs
        if (input.allowUnattended !== undefined) patch.allowUnattended = input.allowUnattended
        if (input.enabled !== undefined) patch.enabled = input.enabled
        return updateHookInDocument(document, parsed.index, patch)
      })
      return agentListFromView(buildView(sessionId), resolveContext(options, sessionId))
    },

    deleteForAgent(sessionId, input) {
      const parsed = parseHookId(input.hookId)
      if (parsed === undefined) throw new RpcError('hooks.invalid_id', { hookId: input.hookId })
      const context = resolveContext(options, sessionId)
      if (parsed.scope === 'project') assertWritableProject(context)
      const file =
        parsed.scope === 'global'
          ? options.globalFile
          : (assertWritableProject(context), context.projectFile!)
      const document = readDocument(file)
      if (document === undefined) throw new RpcError('hooks.invalid_file', { path: file })
      locateEntry(document, input.hookId, input.fingerprint)
      mutateFile(options, parsed.scope, context, (doc) => deleteHookFromDocument(doc, parsed.index))
      return agentListFromView(buildView(sessionId), resolveContext(options, sessionId))
    },

    configsForSession(sessionId) {
      const global = readHooksFile(options.globalFile)
      const context = resolveContext(options, sessionId)
      const project =
        context.projectLoaded && context.projectFile !== undefined
          ? readHooksFile(context.projectFile)
          : []
      const plugin = options.pluginHooksForSession?.(sessionId) ?? []
      return [...global, ...project, ...plugin]
    },
  }
}
