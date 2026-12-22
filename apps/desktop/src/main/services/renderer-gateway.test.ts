import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerAppHandlers, type HookCommands } from './renderer-gateway-commands.js'
import {
  createSessionView,
  encodeSessionView,
  reduceSessionEvents,
  SESSION_VIEW_VERSION,
} from '@cairn/core'
import {
  createEndpoint,
  MainForRenderer,
  RendererForMain,
  RpcError,
  type CommandOutputPush,
  type EventEnvelope,
  type RunInspectResult,
  type RpcChannel,
  type SandboxStatus,
  type SkillCatalogEntry,
  type UpdateStatus,
  type UnsequencedEvent,
} from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import type { CredentialCommands } from './credential-store.js'
import { coalesceDeltas } from './renderer-gateway-deltas.js'
import type { ArtifactCommands } from './artifact-service.js'
import type { GitLogCommands } from './git-log-service.js'
import type { AttachmentService } from './attachment-service.js'
import { createSessionEventService, type SessionEventService } from './event-service.js'
import type { ProjectCommands } from './project-service.js'
import type { SkillCommands } from './skill-service.js'
import type { McpCommands } from './mcp-service.js'
import type { MentionCommands } from './mention-service.js'
import type { AgentCommands } from './agent-service.js'
import {
  createRendererGateway,
  type ActivityCommands,
  type ApprovalCommands,
  type ChangeCommands,
  type ChangeSetCommands,
  type CheckpointCommands,
  type CommandCommands,
  type InspectCommands,
  type RendererGateway,
  type RendererGatewayOptions,
  type SandboxCommands,
  type SessionCommands,
  type UpdateCommands,
  type PermissionCommands,
  type ProviderCommands,
  type MemoryCommands,
  type QuestionCommands,
  type SettingsCommands,
} from './renderer-gateway.js'
import type { TeamCommands } from './team-service.js'
import type { TerminalService, TerminalServiceEvent } from './terminal-service.js'

/** 一对内存通道（异步投递，结构化克隆）；记录界面一侧收到的原始消息。 */
function channelPair() {
  const listeners: [Set<(m: unknown) => void>, Set<(m: unknown) => void>] = [new Set(), new Set()]
  const toRenderer: unknown[] = []
  const make = (self: 0 | 1): RpcChannel => ({
    post(message) {
      const copy = structuredClone(message)
      queueMicrotask(() => {
        if (self === 0) toRenderer.push(copy)
        listeners[self === 0 ? 1 : 0].forEach((l) => l(copy))
      })
    },
    onMessage(listener) {
      listeners[self].add(listener)
      return () => listeners[self].delete(listener)
    },
  })
  return { main: make(0), renderer: make(1), toRenderer }
}

const base = { v: 1 as const, runId: 'run-1', ts: 5 }
const user = (sessionId: string, id: string): UnsequencedEvent => ({
  ...base,
  sessionId,
  type: 'message.user',
  payload: { messageId: id, content: [{ type: 'text', text: id }] },
})
const delta = (sessionId: string, id: string, text: string): UnsequencedEvent => ({
  ...base,
  sessionId,
  type: 'message.assistant.delta',
  payload: { messageId: id, text },
})
const completed = (sessionId: string, id: string, text: string): UnsequencedEvent => ({
  ...base,
  sessionId,
  type: 'message.assistant.completed',
  payload: {
    messageId: id,
    content: [{ type: 'text', text }],
    model: { providerId: 'fake', modelId: 'fake-1' },
  },
})

const CP = 'a'.repeat(40)
const PROJECT = { projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }
const CP_BEFORE = 'b'.repeat(40)
const CHANGE_SET = {
  changeSetId: 'cs1',
  sessionId: 's1',
  runId: 'run-child',
  baseCommit: CP,
  status: 'pending' as const,
  createdAt: 1,
  files: [],
  conflicts: 0,
}

let service: SessionEventService
let gateway: RendererGateway
let commands: SessionCommands
let projects: ProjectCommands
let settings: SettingsCommands
let credentials: CredentialCommands
let providers: ProviderCommands
let permissions: PermissionCommands
let hookSettings: HookCommands
let changes: ChangeCommands
let checkpoints: CheckpointCommands
let changeSets: ChangeSetCommands
let approvals: ApprovalCommands
let questions: QuestionCommands
let memories: MemoryCommands
let messages: RendererGatewayOptions['messages']
let skills: SkillCommands & { catalog: (sessionId: string) => SkillCatalogEntry[] }
let agents: AgentCommands
let teams: TeamCommands
let sandbox: SandboxCommands
let update: UpdateCommands
let inspect: InspectCommands
let activity: ActivityCommands
let backgroundCommands: CommandCommands
let terminals: TerminalService | undefined
let mentions: MentionCommands | undefined
let attachments: AttachmentService | undefined
let artifacts:
  | (ArtifactCommands & { subscribe?: (listener: (sessionId: string) => void) => () => void })
  | undefined
let gitLog: GitLogCommands | undefined
let resolveGitAvatar: ((hash: string) => Promise<{ dataUrl?: string }>) | undefined
const artifactListeners = new Set<(sessionId: string) => void>()
const terminalListeners = new Set<(event: TerminalServiceEvent) => void>()
const approvalListeners = new Set<(sessionId: string) => void>()
const questionListeners = new Set<(sessionId: string) => void>()
const activityListeners = new Set<() => void>()
const commandListeners = new Set<(commandId: string) => void>()
const commandOutputListeners = new Set<(event: CommandOutputPush) => void>()
const updateListeners = new Set<(status: UpdateStatus) => void>()
const scheduleListeners = new Set<() => void>()
let promptSuggestions: {
  readonly suggest: ReturnType<typeof vi.fn>
  readonly cancel: ReturnType<typeof vi.fn>
  readonly stop: ReturnType<typeof vi.fn>
}

const scheduleCommands = {
  list: vi.fn(() => [] as unknown[]),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(() => ({})),
  setEnabled: vi.fn(),
  runNow: vi.fn(() => ({})),
  preview: vi.fn(() => ({ runs: [] })),
}

const INSPECT_RESULT: RunInspectResult = {
  tree: {
    sessionId: 's1',
    rootRunId: 'r1',
    generatedAt: 1,
    runs: [],
  },
  snapshots: [],
  settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
}

const ACTIVITY_RESULT = {
  approvals: [],
  running: [],
  completed: [],
  counts: { approvals: 0, running: 0 },
}

const APP_INFO = {
  schemaVersion: 1 as const,
  version: '0.1.0',
  channel: 'beta' as const,
  commit: 'unknown',
  buildTime: '',
  electronVersion: '45.2.1',
  nodeVersion: '24.11.0',
  name: 'Cairn',
  appId: 'com.cairn.desktop',
  copyright: 'Copyright © 2026 Cairn contributors',
  packaged: false,
  databaseSchemaVersion: 17,
}

function setup(
  eventsOverride?: Partial<SessionEventService>,
  {
    withMentions = true,
    withAttachments = true,
    withArtifacts = true,
    withGitLog = true,
    withGitAvatar = true,
    withTerminals = true,
    github,
    slashCommands,
    workspaceTrust,
    hooks,
  }: {
    withMentions?: boolean
    withAttachments?: boolean
    withArtifacts?: boolean
    withGitLog?: boolean
    withGitAvatar?: boolean
    withTerminals?: boolean
    github?: Parameters<typeof createRendererGateway>[0]['github']
    slashCommands?: Parameters<typeof createRendererGateway>[0]['slashCommands']
    workspaceTrust?: Parameters<typeof createRendererGateway>[0]['workspaceTrust']
    hooks?: Parameters<typeof createRendererGateway>[0]['hooks']
  } = {},
) {
  promptSuggestions = {
    suggest: vi.fn(async () => ({ suggestion: '继续修复登录' as string | null })),
    cancel: vi.fn(),
    stop: vi.fn(),
  }
  mentions = withMentions
    ? {
        search: vi.fn(async () => ({
          entries: [{ path: 'a.ts', kind: 'file' as const }],
          truncated: false,
        })),
        expand: vi.fn(async () => ({
          mentions: [{ path: 'a.ts', kind: 'file' as const }],
          context: 'ctx',
        })),
      }
    : undefined
  attachments = withAttachments
    ? {
        save: vi.fn(async ({ name, data }) => ({
          blobRef: 'blob-1',
          kind: 'file' as const,
          name,
          mimeType: 'text/plain',
          size: data.length,
        })),
        read: vi.fn(async () => ({ data: 'AAAA' })),
        expand: vi.fn(async () => '<attachment name="a.md"/>'),
      }
    : undefined
  artifacts = withArtifacts
    ? {
        list: vi.fn(async () => ({ artifacts: [], attachments: [] })),
        read: vi.fn(async () => ({
          content: { kind: 'text' as const, text: 'hi', mimeType: 'text/plain', size: 2 },
        })),
        rename: vi.fn(async ({ to }) => ({ path: to })),
        delete: vi.fn(async () => ({})),
        reveal: vi.fn(async () => ({})),
        openExternal: vi.fn(async () => ({})),
        saveToProject: vi.fn(async ({ targetPath }) => ({ path: targetPath })),
        subscribe: vi.fn((listener: (sessionId: string) => void) => {
          artifactListeners.add(listener)
          return () => artifactListeners.delete(listener)
        }),
      }
    : undefined
  gitLog = withGitLog
    ? {
        log: vi.fn(async () => ({
          isRepo: true,
          currentBranch: 'main',
          branches: ['main'],
          working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
          commits: [],
          hasMore: false,
        })),
        workingStatus: vi.fn(async () => ({
          isRepo: true,
          currentBranch: 'main',
          working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
          files: [],
        })),
        commitDetail: vi.fn(async ({ sha }) => ({
          sha,
          message: 'demo',
          authorName: 'Alice',
          authorEmail: 'alice@example.com',
          authoredAt: 1,
          files: [],
        })),
        fileDiff: vi.fn(async () => ({ state: 'ready' as const, before: '', after: '' })),
      }
    : undefined
  resolveGitAvatar = withGitAvatar
    ? vi.fn(async () => ({ dataUrl: 'data:image/png;base64,AAAA' }))
    : undefined
  const storage = createMemoryStorage({ now: () => 1 })
  storage.projects.create({ projectId: 'p1', name: 'demo', path: '/work' })
  for (const id of ['s1', 's2']) {
    storage.sessions.create({ sessionId: id, projectId: 'p1', workspacePath: '/work', title: '' })
  }
  service = createSessionEventService({ storage })
  commands = {
    create: vi.fn(() => ({ sessionId: 'new' })),
    list: vi.fn(() => ({ sessions: [] })),
    prompt: vi.fn(() => ({ messageId: 'm1' })),
    editMessage: vi.fn(() => ({ messageId: 'm1' })),
    regenerate: vi.fn(() => ({ messageId: 'm1' })),
    deleteTurn: vi.fn(() => ({})),
    abort: vi.fn(() => ({})),
    rename: vi.fn(() => ({})),
    setPinned: vi.fn(() => ({})),
    setAutoHandleInbox: vi.fn(() => ({})),
    transcript: vi.fn(() => ({ markdown: '# demo\n' })),
    exportTranscript: vi.fn(async () => ({ cancelled: false, path: '/tmp/demo.md' })),
    searchText: vi.fn(() => ({ hits: [{ sessionId: 's1', snippet: '…你好…' }] })),
    archive: vi.fn(() => ({})),
    unarchive: vi.fn(() => ({})),
    convertScheduled: vi.fn(() => ({})),
    delete: vi.fn(() => ({})),
    setModel: vi.fn(() => ({})),
    setThinkingLevel: vi.fn(() => ({})),
    compact: vi.fn(() => ({ compacted: false })),
    updateBrief: vi.fn(() => ({})),
    approvePlan: vi.fn(() => ({ messageId: 'm1' })),
    replan: vi.fn(() => ({ messageId: 'm1' })),
    abandonPlan: vi.fn(() => ({})),
    setGoal: vi.fn(() => ({ goalId: 'g1', messageId: 'm1' })),
    pauseGoal: vi.fn(() => ({})),
    resumeGoal: vi.fn(() => ({})),
    clearGoal: vi.fn(() => ({})),
    updateGoalCondition: vi.fn(() => ({})),
    setAgent: vi.fn(() => ({})),
    setTeam: vi.fn(() => ({})),
    delegationTargets: vi.fn(() => ({ enabled: true, agentIds: ['user.review'] })),
  }
  projects = {
    list: vi.fn(() => ({ projects: [PROJECT] })),
    open: vi.fn(async () => ({ project: PROJECT })),
    gitInfo: vi.fn(async () => ({ branch: 'main' })),
    gitCheckout: vi.fn(async () => ({ branch: 'dev' })),
    gitCreateBranch: vi.fn(async () => ({ branch: 'feature/x' })),
    gitPull: vi.fn(async () => ({ branch: 'main' })),
    gitPush: vi.fn(async () => ({ branch: 'main' })),
    pickDirectory: vi.fn(async () => ({ path: '/work' })),
    clone: vi.fn(async () => ({ project: PROJECT })),
    update: vi.fn(() => PROJECT),
    remove: vi.fn(() => ({})),
    addFolder: vi.fn(() => PROJECT),
    removeFolder: vi.fn(() => PROJECT),
    ensureDefault: vi.fn(() => undefined),
  }
  settings = {
    get: vi.fn(() => ({ locale: 'zh-CN' as const, providers: [] })),
    update: vi.fn((patch) => ({ locale: patch.locale ?? ('zh-CN' as const), providers: [] })),
    shell: vi.fn(async () => ({ detected: 'bash', options: ['auto' as const] })),
  }
  credentials = {
    set: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({ deleted: true })),
    status: vi.fn(async () => ({ configured: true, available: true })),
  }
  providers = {
    test: vi.fn(async () => ({ ok: true as const, latencyMs: 12 })),
    models: vi.fn(async () => ({ ok: true as const, models: [{ id: 'm1' }] })),
    resolveIcon: vi.fn(async () => ({})),
  }
  permissions = {
    list: vi.fn(() => ({ rules: [] })),
    add: vi.fn(({ rule, projectId }) => ({
      rule,
      ...(projectId ? { projectId } : {}),
      createdAt: 1,
    })),
    delete: vi.fn(() => ({})),
  }
  hookSettings = {
    list: vi.fn(() => ({ groups: [] })),
    setEnabled: vi.fn(() => ({ groups: [] })),
    revealFile: vi.fn(() => ({})),
  }
  changes = {
    list: vi.fn(() => ({ changes: [] })),
    revert: vi.fn(async () => ({ changes: [] })),
    revertHunk: vi.fn(async () => ({ changes: [] })),
    content: vi.fn(async () => ({ after: { kind: 'text' as const, text: 'x' } })),
  }
  checkpoints = {
    list: vi.fn(() => ({ checkpoints: [] })),
    preview: vi.fn(async () => ({ before: CP_BEFORE, files: [] })),
    restore: vi.fn(async () => ({
      before: CP_BEFORE,
      files: [{ path: 'a.txt', status: 'modified' as const }],
    })),
  }
  changeSets = {
    list: vi.fn(() => ({ changeSets: [] })),
    get: vi.fn(() => ({ changeSet: CHANGE_SET })),
    apply: vi.fn(async () => ({ changeSet: CHANGE_SET, applied: [], conflicts: [] })),
    reject: vi.fn(async () => ({ changeSet: CHANGE_SET })),
    resolveConflict: vi.fn(async () => ({ changeSet: CHANGE_SET })),
  }
  skills = {
    list: vi.fn(() => ({ skills: [] })),
    get: vi.fn(),
    pickSource: vi.fn(async () => ({
      source: { kind: 'directory' as const, path: '/tmp/demo' },
    })),
    install: vi.fn(() => ({
      installed: false,
      skill: {
        name: 'demo',
        description: 'A sample skill.',
        sha256: 'a'.repeat(64),
        source: 'user' as const,
        enabled: true,
        pinned: false,
        tokens: { index: 5, pinned: 12 },
        shadowed: false,
        hasScripts: false,
        files: [],
        markdown: '---\n',
        body: '',
      },
    })),
    installFromUrl: vi.fn(async () => ({
      installed: true,
      skill: {
        name: 'demo',
        description: 'A sample skill.',
        sha256: 'a'.repeat(64),
        source: 'user' as const,
        enabled: true,
        pinned: false,
        tokens: { index: 5, pinned: 12 },
        shadowed: false,
        hasScripts: false,
        files: [],
        markdown: '# demo',
        body: 'demo',
      },
    })),
    uninstall: vi.fn(() => ({})),
    setEnabled: vi.fn(),
    catalog: vi.fn(() => []),
  }
  approvalListeners.clear()
  questionListeners.clear()
  commandListeners.clear()
  commandOutputListeners.clear()
  const agentDetail = {
    agentId: 'user.x',
    source: 'user' as const,
    archived: false,
    validation: { ok: true, errors: [], warnings: [] },
  }
  agents = {
    list: vi.fn<AgentCommands['list']>(() => ({ agents: [] })),
    get: vi.fn(() => agentDetail),
    saveDraft: vi.fn(() => agentDetail),
    publish: vi.fn(() => agentDetail),
    duplicate: vi.fn(() => agentDetail),
    archive: vi.fn(() => agentDetail),
    unarchive: vi.fn(() => agentDetail),
    delete: vi.fn(() => ({})),
    versions: vi.fn(() => ({ versions: [] })),
    diff: vi.fn(() => ({ fields: [], instructions: { from: '', to: '' } })),
    export: vi.fn(() => ({ markdown: '---\n---\n' })),
    import: vi.fn(() => agentDetail),
    effectiveConfig: vi.fn(() => ({
      agentId: 'user.x',
      source: 'published' as const,
      version: 1,
      systemPrompt: 'prompt',
      tools: [],
      skills: [],
      permissionRules: [],
      budget: {
        contextWindow: 128_000,
        reserveOutputTokens: 4_096,
        systemPromptTokens: 1,
        toolsTokens: 0,
        skillsTokens: 0,
        historyTokens: 0,
      },
    })),
  }
  teams = {
    list: vi.fn(() => ({ teams: [] })),
    get: vi.fn(),
    versions: vi.fn(() => ({ versions: [] })),
    saveDraft: vi.fn(),
    publish: vi.fn(),
    archive: vi.fn(),
    unarchive: vi.fn(),
    export: vi.fn(() => ({ json: '' })),
  }
  approvals = {
    pending: vi.fn(() => ({ approvals: [] })),
    resolve: vi.fn(() => ({})),
    subscribe: vi.fn((listener: (sessionId: string) => void) => {
      approvalListeners.add(listener)
      return () => approvalListeners.delete(listener)
    }),
  }
  memories = {
    respond: vi.fn(() => ({})),
    list: vi.fn(() => ({ entries: [] })),
    update: vi.fn(() => ({
      entry: {
        memoryId: 'm1',
        scope: 'session' as const,
        sessionId: 's1',
        content: 'new',
        status: 'active' as const,
        importance: 0.5,
        pinned: false,
        useCount: 0,
        source: 'remember' as const,
        createdAt: 1,
        updatedAt: 2,
      },
    })),
    create: vi.fn(() => ({
      entry: {
        memoryId: 'm2',
        scope: 'global' as const,
        content: 'new',
        status: 'active' as const,
        importance: 0.5,
        pinned: false,
        useCount: 0,
        source: 'user' as const,
        createdAt: 3,
        updatedAt: 3,
      },
    })),
    pin: vi.fn(() => ({
      entry: {
        memoryId: 'm1',
        scope: 'session' as const,
        sessionId: 's1',
        content: 'new',
        status: 'active' as const,
        importance: 0.5,
        pinned: true,
        useCount: 0,
        source: 'remember' as const,
        createdAt: 1,
        updatedAt: 2,
      },
    })),
    remove: vi.fn(() => ({})),
  }
  messages = {
    send: vi.fn(() => ({
      message: {
        messageId: 'msg-1',
        fromSessionId: 's1',
        toSessionId: 's2',
        kind: 'request' as const,
        content: '请修复测试',
        status: 'unread' as const,
        createdAt: 1,
      },
    })),
    list: vi.fn(() => ({ inbox: [], sent: [] })),
    markRead: vi.fn(() => ({
      message: {
        messageId: 'msg-1',
        fromSessionId: 's1',
        toSessionId: 's2',
        kind: 'request' as const,
        content: '请修复测试',
        status: 'read' as const,
        createdAt: 1,
        readAt: 2,
      },
    })),
  }
  questions = {
    pending: vi.fn(() => ({ questions: [] })),
    resolve: vi.fn(() => ({})),
    subscribe: vi.fn((listener: (sessionId: string) => void) => {
      questionListeners.add(listener)
      return () => questionListeners.delete(listener)
    }),
  }
  const sandboxStatus: SandboxStatus = {
    platform: 'win32',
    mechanism: 'restricted-token',
    policy: { profile: 'workspace-write', network: 'none' },
    unavailable: 'deny',
    capability: {
      available: true,
      supported: true,
      mechanism: 'restricted-token',
      networkIsolated: false,
      checks: { restrictedToken: true, lowIntegrity: true, jobObject: true, appContainer: false },
    },
  }
  sandbox = {
    status: vi.fn(() => sandboxStatus),
  }
  const updateStatus: UpdateStatus = {
    phase: 'idle',
    currentVersion: '0.1.0',
    channel: 'beta',
    enabled: true,
    autoCheck: true,
    installable: true,
    source: 'https://updates.example/cairn/',
    signatureVerified: false,
    requiresRestart: false,
  }
  update = {
    status: vi.fn(() => updateStatus),
    check: vi.fn(async () => updateStatus),
    download: vi.fn(async () => updateStatus),
    install: vi.fn(async () => updateStatus),
    cancel: vi.fn(async () => updateStatus),
    subscribe: vi.fn((listener: (status: UpdateStatus) => void) => {
      updateListeners.add(listener)
      return () => updateListeners.delete(listener)
    }),
  }
  inspect = {
    inspect: vi.fn(() => INSPECT_RESULT),
  }
  activity = {
    list: vi.fn(() => ACTIVITY_RESULT),
    resolve: vi.fn(() => ({})),
    subscribe: vi.fn((listener: () => void) => {
      activityListeners.add(listener)
      return () => activityListeners.delete(listener)
    }),
  }
  backgroundCommands = {
    list: vi.fn(() => ({ commands: [] })),
    output: vi.fn(() => {
      throw new Error('not used')
    }),
    stop: vi.fn(() => {
      throw new Error('not used')
    }),
    subscribe: vi.fn((listener: (commandId: string) => void) => {
      commandListeners.add(listener)
      return () => commandListeners.delete(listener)
    }),
    subscribeOutput: vi.fn((listener: (event: CommandOutputPush) => void) => {
      commandOutputListeners.add(listener)
      return () => commandOutputListeners.delete(listener)
    }),
  }
  terminalListeners.clear()
  terminals = withTerminals
    ? {
        info: vi.fn(async () => ({ available: true, shell: '/bin/zsh' })),
        open: vi.fn(async (_ownerId, params) => ({
          terminalId: 'term-1',
          shell: '/bin/zsh',
          cwd: `/work/${params.sessionId}`,
          reattached: false,
          snapshot: '',
        })),
        write: vi.fn(),
        resize: vi.fn(),
        close: vi.fn(),
        disposeSession: vi.fn(),
        disposeProject: vi.fn(),
        disposeOwner: vi.fn(),
        subscribe: vi.fn((listener: (event: TerminalServiceEvent) => void) => {
          terminalListeners.add(listener)
          return () => terminalListeners.delete(listener)
        }),
        shutdown: vi.fn(async () => undefined),
      }
    : undefined
  gateway = createRendererGateway({
    appInfo: {
      info: () => APP_INFO,
      licenses: () => ({ available: false, text: '', truncated: false }),
    },
    diagnostics: {
      exportDiagnostics: vi.fn(async () => ({ cancelled: true })),
      revealDiagnostics: vi.fn(async () => ({})),
    },
    events: { ...service, ...eventsOverride },
    promptSuggestions: promptSuggestions as unknown as RendererGatewayOptions['promptSuggestions'],
    viewSnapshots: storage.sessionViewSnapshots,
    commands,
    projects,
    ...(github ? { github } : {}),
    files: {
      list: vi.fn(async () => ({ entries: [], truncated: false })),
      read: vi.fn(async () => ({ content: { kind: 'text' as const, text: 'hello' } })),
      exists: vi.fn(async () => ({ resolved: {} })),
      create: vi.fn(async () => ({ path: '' })),
      rename: vi.fn(async () => ({ path: '' })),
      delete: vi.fn(async () => ({})),
      reveal: vi.fn(async () => ({})),
    },
    settings,
    credentials,
    providers,
    permissions,
    hookSettings,
    changes,
    checkpoints,
    hub: {
      skills: vi.fn(async () => ({ items: [] })),
      mcp: vi.fn(async () => ({ items: [] })),
    },
    changeSets,
    approvals,
    questions,
    memories,
    messages,
    skills,
    ...(slashCommands === undefined ? {} : { slashCommands }),
    ...(workspaceTrust === undefined ? {} : { workspaceTrust }),
    ...(hooks === undefined ? {} : { hooks }),
    mcp: {} as unknown as McpCommands,
    agents,
    teams,
    sandbox,
    update,
    schedule: {
      ...scheduleCommands,
      subscribe: vi.fn((listener: () => void) => {
        scheduleListeners.add(listener)
        return () => scheduleListeners.delete(listener)
      }),
    } as unknown as RendererGatewayOptions['schedule'],
    inspect,
    activity,
    backgroundCommands,
    terminals,
    mentions,
    attachments,
    artifacts,
    gitLog,
    resolveGitAvatar,
    mcpStatus: () => () => undefined,
  })
  return { ...connectRenderer(), storage }
}

function connectRenderer() {
  const pair = channelPair()
  const connection = gateway.connect(pair.main)
  const client = createEndpoint(pair.renderer, { local: RendererForMain, remote: MainForRenderer })
  const pushed: EventEnvelope[][] = []
  client.on('session.events', ({ events }) => pushed.push(events))
  return { connection, client, pushed, toRenderer: pair.toRenderer }
}

const seqs = (events: readonly EventEnvelope[]) => events.map((e) => e.seq)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  gateway?.close()
  vi.useRealTimers()
})

describe('coalesceDeltas', () => {
  const at = (event: UnsequencedEvent, seq: number) => ({ ...event, seq }) as EventEnvelope

  it('merges adjacent deltas of the same message and keeps the last seq', () => {
    const merged = coalesceDeltas([
      at(delta('s1', 'a', 'Hel'), 2),
      at(delta('s1', 'a', 'lo'), 3),
      at(delta('s1', 'b', '!'), 4),
      at(user('s1', 'u'), 5),
      at(delta('s1', 'b', '?'), 6),
    ])
    expect(merged.map((e) => [e.type, e.seq, (e.payload as { text?: string }).text])).toEqual([
      ['message.assistant.delta', 3, 'Hello'],
      ['message.assistant.delta', 4, '!'],
      ['message.user', 5, undefined],
      ['message.assistant.delta', 6, '?'],
    ])
  })

  it('keeps reasoning, other runs and other tool streams apart', () => {
    const reasoning = {
      ...base,
      sessionId: 's1',
      type: 'message.reasoning.delta',
      payload: { messageId: 'a', text: 'r' },
    } as UnsequencedEvent
    const out = (stream: 'stdout' | 'stderr', text: string, toolCallId = 't1') =>
      ({
        ...base,
        sessionId: 's1',
        type: 'tool.output.delta',
        payload: { toolCallId, stream, text },
      }) as UnsequencedEvent
    const merged = coalesceDeltas([
      at(delta('s1', 'a', 'x'), 1),
      at(reasoning, 2),
      at({ ...delta('s1', 'a', 'y'), runId: 'run-2' } as UnsequencedEvent, 3),
      at(out('stdout', 'a'), 4),
      at(out('stdout', 'b'), 5),
      at(out('stderr', 'c'), 6),
      at(out('stderr', 'd', 't2'), 7),
      at(
        {
          ...base,
          sessionId: 's1',
          type: 'command.output.delta',
          payload: { commandId: 'c1', stream: 'stdout', text: 'a' },
        } as UnsequencedEvent,
        8,
      ),
      at(
        {
          ...base,
          sessionId: 's1',
          type: 'command.output.delta',
          payload: { commandId: 'c1', stream: 'stdout', text: 'b' },
        } as UnsequencedEvent,
        9,
      ),
      at(
        {
          ...base,
          sessionId: 's1',
          type: 'command.output.delta',
          payload: { commandId: 'c1', stream: 'stderr', text: 'c' },
        } as UnsequencedEvent,
        10,
      ),
    ])
    expect(seqs(merged)).toEqual([1, 2, 3, 5, 6, 7, 9, 10])
    // 非增量事件从不合并
    expect(seqs(coalesceDeltas([at(user('s1', 'a'), 1), at(user('s1', 'b'), 2)]))).toEqual([1, 2])
    expect((merged[3]!.payload as { text: string }).text).toBe('ab')
    expect((merged[6]!.payload as { text: string }).text).toBe('ab')
  })
})

describe('createRendererGateway: attachments (ADR-0052)', () => {
  it('attachment.save / attachment.read 转发给附件服务；未启用时报 unavailable', async () => {
    const { client } = setup()
    const saved = await client.request('attachment.save', {
      name: 'a.txt',
      mimeType: 'text/plain',
      data: 'AAAA',
    })
    expect(attachments!.save).toHaveBeenCalledWith({
      name: 'a.txt',
      mimeType: 'text/plain',
      data: 'AAAA',
    })
    expect(saved).toMatchObject({ blobRef: 'blob-1', kind: 'file', name: 'a.txt' })
    await client.request('attachment.read', { blobRef: 'blob-1' })
    expect(attachments!.read).toHaveBeenCalledWith({ blobRef: 'blob-1' })

    const bare = setup({}, { withAttachments: false })
    await expect(
      bare.client.request('attachment.save', {
        name: 'a',
        mimeType: 'application/octet-stream',
        data: 'AAAA',
      }),
    ).rejects.toMatchObject({ code: 'attachment.unavailable' })
    await expect(
      bare.client.request('attachment.read', { blobRef: 'blob-1' }),
    ).rejects.toMatchObject({ code: 'attachment.unavailable' })
  })

  it('session.prompt 带文件附件时把抽取文字拼进 context；图片不展开', async () => {
    const { client } = setup()
    const file = {
      type: 'file' as const,
      blobRef: 'blob-1',
      name: 'a.md',
      mimeType: 'text/markdown',
      size: 3,
    }
    const image = { type: 'image' as const, blobRef: 'blob-2', mimeType: 'image/png' }
    const content = [{ type: 'text' as const, text: '看看这个' }, file, image]
    await client.request('session.prompt', {
      sessionId: 's1',
      content,
      mentions: [{ path: 'a.ts' }],
    })
    expect(attachments!.expand).toHaveBeenCalledWith([file])
    const call = vi.mocked(commands.prompt).mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(call.content).toEqual(content)
    expect(call.context).toBe('ctx\n\n<attachment name="a.md"/>')

    vi.mocked(attachments!.expand).mockClear()
    await client.request('session.prompt', { sessionId: 's1', content: [image] })
    expect(attachments!.expand).not.toHaveBeenCalled()
  })

  it('session.editMessage 同样展开附件文字', async () => {
    const { client } = setup()
    const content = [
      {
        type: 'file' as const,
        blobRef: 'blob-1',
        name: 'a.md',
        mimeType: 'text/markdown',
        size: 3,
      },
    ]
    await client.request('session.editMessage', {
      sessionId: 's1',
      messageId: 'm1',
      content,
    })
    expect(attachments!.expand).toHaveBeenCalledWith(content)
    expect(commands.editMessage).toHaveBeenCalledWith({
      sessionId: 's1',
      messageId: 'm1',
      content,
      context: '<attachment name="a.md"/>',
    })
  })
})

describe('createRendererGateway: subscribe', () => {
  it('backfills persisted events, then streams live events without duplicates', async () => {
    const { client, pushed } = setup()
    service.publish([user('s1', 'u1'), delta('s1', 'a1', 'skipped'), user('s1', 'u2')])

    const result = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    expect(seqs(result.events)).toEqual([1, 3])
    expect(result.lastSeq).toBe(3)

    await vi.advanceTimersByTimeAsync(0)
    service.publish([completed('s1', 'a1', 'Hi'), user('s1', 'u3')])
    await vi.advanceTimersByTimeAsync(0)
    expect(pushed.map(seqs)).toEqual([[4, 5]])

    const view = reduceSessionEvents(createSessionView('s1'), [...result.events, ...pushed.flat()])
    expect(view.messages.map((m) => m.messageId)).toEqual(['u1', 'u2', 'a1', 'u3'])
  })

  it('resumes after afterSeq and reports it when nothing is newer', async () => {
    const { client } = setup()
    service.publish([user('s1', 'u1'), user('s1', 'u2')])
    const resumed = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 1 })
    expect(seqs(resumed.events)).toEqual([2])
    const empty = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 7 })
    expect(empty).toEqual({ events: [], lastSeq: 7 })
  })

  it('returns a snapshot and only the events after it', async () => {
    const { client, storage } = setup()
    service.publish([user('s1', 'u1'), user('s1', 'u2')])
    const view = reduceSessionEvents(createSessionView('s1'), service.readAfter('s1', 0))
    storage.sessionViewSnapshots.save({
      sessionId: 's1',
      seq: view.lastSeq,
      version: SESSION_VIEW_VERSION,
      payload: encodeSessionView(view),
    })
    service.publish([user('s1', 'u3')])

    const result = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    expect(result.snapshot?.seq).toBe(2)
    expect(result.snapshot?.version).toBe(SESSION_VIEW_VERSION)
    expect(typeof result.snapshot?.payload).toBe('string')
    expect(seqs(result.events)).toEqual([3])
    expect(result.lastSeq).toBe(3)

    const resumed = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 2 })
    expect(resumed.snapshot).toEqual({ seq: 2, version: SESSION_VIEW_VERSION })
    expect(seqs(resumed.events)).toEqual([3])
  })

  it('does not decode a snapshot when the client is already at its seq', async () => {
    const { client, storage } = setup()
    service.publish([user('s1', 'u1'), user('s1', 'u2')])
    storage.sessionViewSnapshots.save({
      sessionId: 's1',
      seq: 2,
      version: SESSION_VIEW_VERSION,
      payload: '{broken',
    })
    const result = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 2 })
    expect(result.snapshot).toEqual({ seq: 2, version: SESSION_VIEW_VERSION })
    expect(storage.sessionViewSnapshots.get('s1')).toBeDefined()
  })

  it('ignores snapshots older than afterSeq and deletes corrupted ones', async () => {
    const { client, storage } = setup()
    service.publish([user('s1', 'u1'), user('s1', 'u2')])
    const view = reduceSessionEvents(createSessionView('s1'), service.readAfter('s1', 0))
    storage.sessionViewSnapshots.save({
      sessionId: 's1',
      seq: view.lastSeq,
      version: SESSION_VIEW_VERSION,
      payload: encodeSessionView(view),
    })

    const newer = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 2 })
    expect(newer.snapshot).toEqual({ seq: 2, version: SESSION_VIEW_VERSION })
    expect(newer.events).toEqual([])

    const beyond = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 3 })
    expect(beyond.snapshot).toBeUndefined()
    expect(beyond.events).toEqual([])
    expect(beyond.lastSeq).toBe(3)

    storage.sessionViewSnapshots.save({
      sessionId: 's1',
      seq: 2,
      version: SESSION_VIEW_VERSION,
      payload: '{broken',
    })
    const fallback = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    expect(fallback.snapshot).toBeUndefined()
    expect(seqs(fallback.events)).toEqual([1, 2])
    expect(storage.sessionViewSnapshots.get('s1')).toBeUndefined()
  })

  it('holds events published before the response until the response is sent', async () => {
    let publishNext = false
    const { client, toRenderer } = setup({
      readAfter: (sessionId, afterSeq, limit) => {
        const result = service.readAfter(sessionId, afterSeq, limit)
        // 在处理函数返回之后、响应发出之前发布新事件
        if (publishNext) queueMicrotask(() => service.publish([user('s1', 'late')]))
        return result
      },
    })
    service.publish([user('s1', 'u1')])
    publishNext = true
    const result = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    expect(seqs(result.events)).toEqual([1])
    await vi.advanceTimersByTimeAsync(0)

    const kinds = toRenderer
      .map((m) => m as { kind: string; name?: string })
      .filter((m) => m.kind === 'response' || m.kind === 'event')
      .map((m) => m.name ?? m.kind)
    expect(kinds).toEqual(['response', 'session.events'])
  })

  it('stops after unsubscribe and only delivers subscribed sessions', async () => {
    const { client, pushed, connection } = setup()
    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)
    service.publish([user('s2', 'other')])
    await vi.advanceTimersByTimeAsync(100)
    expect(pushed).toEqual([])
    expect(connection.subscriptions()).toEqual(['s1'])

    await client.request('session.unsubscribe', { sessionId: 's1' })
    service.publish([user('s1', 'after')])
    await vi.advanceTimersByTimeAsync(100)
    expect(pushed).toEqual([])
    expect(connection.subscriptions()).toEqual([])
  })

  it('replaces a previous subscription of the same session (window reload)', async () => {
    const { client, pushed } = setup()
    service.publish([user('s1', 'u1'), user('s1', 'u2')])
    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 2 })
    const again = await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    expect(seqs(again.events)).toEqual([1, 2])
    await vi.advanceTimersByTimeAsync(0)
    service.publish([user('s1', 'u3')])
    await vi.advanceTimersByTimeAsync(0)
    expect(pushed.map(seqs)).toEqual([[3]])
  })
})

describe('createRendererGateway: artifacts (ADR-0059)', () => {
  it('artifact.* 转发给产物服务；未启用时报 unavailable', async () => {
    const { client } = setup()
    await client.request('artifact.list', { sessionId: 's1' })
    expect(artifacts!.list).toHaveBeenCalledWith({ sessionId: 's1' })
    await client.request('artifact.list', { sessionId: 's1', watch: true })
    expect(artifacts!.list).toHaveBeenCalledWith({ sessionId: 's1', watch: true })
    await client.request('artifact.read', { sessionId: 's1', path: 'a.md' })
    expect(artifacts!.read).toHaveBeenCalledWith({ sessionId: 's1', path: 'a.md' })
    await client.request('artifact.rename', { sessionId: 's1', from: 'a.md', to: 'b.md' })
    expect(artifacts!.rename).toHaveBeenCalledWith({ sessionId: 's1', from: 'a.md', to: 'b.md' })
    await client.request('artifact.delete', { sessionId: 's1', path: 'b.md' })
    expect(artifacts!.delete).toHaveBeenCalledWith({ sessionId: 's1', path: 'b.md' })
    await client.request('artifact.reveal', { sessionId: 's1' })
    expect(artifacts!.reveal).toHaveBeenCalledWith({ sessionId: 's1' })
    await client.request('artifact.openExternal', { sessionId: 's1', path: 'b.md' })
    expect(artifacts!.openExternal).toHaveBeenCalledWith({ sessionId: 's1', path: 'b.md' })
    await client.request('artifact.saveToProject', {
      sessionId: 's1',
      path: 'b.md',
      targetPath: 'docs/b.md',
    })
    expect(artifacts!.saveToProject).toHaveBeenCalledWith({
      sessionId: 's1',
      path: 'b.md',
      targetPath: 'docs/b.md',
    })

    // 未启用产物服务：每个入口都报 unavailable
    const bare = setup({}, { withArtifacts: false })
    await expect(bare.client.request('artifact.list', { sessionId: 's1' })).rejects.toMatchObject({
      code: 'artifact.unavailable',
    })
    await expect(
      bare.client.request('artifact.read', { sessionId: 's1', path: 'a.md' }),
    ).rejects.toMatchObject({ code: 'artifact.unavailable' })
    await expect(
      bare.client.request('artifact.rename', { sessionId: 's1', from: 'a.md', to: 'b.md' }),
    ).rejects.toMatchObject({ code: 'artifact.unavailable' })
    await expect(
      bare.client.request('artifact.delete', { sessionId: 's1', path: 'a.md' }),
    ).rejects.toMatchObject({ code: 'artifact.unavailable' })
    await expect(bare.client.request('artifact.reveal', { sessionId: 's1' })).rejects.toMatchObject(
      {
        code: 'artifact.unavailable',
      },
    )
    await expect(
      bare.client.request('artifact.openExternal', { sessionId: 's1', path: 'a.md' }),
    ).rejects.toMatchObject({ code: 'artifact.unavailable' })
    await expect(
      bare.client.request('artifact.saveToProject', {
        sessionId: 's1',
        path: 'a.md',
        targetPath: 'a.md',
      }),
    ).rejects.toMatchObject({ code: 'artifact.unavailable' })
  })

  it('pushes artifact.changed only for subscribed sessions', async () => {
    const { client } = setup()
    const changes: unknown[] = []
    client.on('artifact.changed', (payload) => changes.push(payload))

    // 没有订阅：不推送
    artifactListeners.forEach((listener) => listener('s1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([])

    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)
    artifactListeners.forEach((listener) => listener('s1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([{ sessionId: 's1' }])

    // 其他会话的变化不推给这个连接
    artifactListeners.forEach((listener) => listener('s2'))
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toHaveLength(1)
  })

  it('pushes question.changed only for subscribed sessions', async () => {
    const { client } = setup()
    const changes: unknown[] = []
    client.on('question.changed', (payload) => changes.push(payload))

    questionListeners.forEach((listener) => listener('s1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([])

    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    questionListeners.forEach((listener) => listener('s1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([{ sessionId: 's1' }])
  })
})

describe('createRendererGateway: git log (ADR-0060)', () => {
  it('project.git* 转发给 Git 服务；未启用时报 git_log.unavailable', async () => {
    const { client } = setup()
    const sha = 'a'.repeat(40)
    await expect(client.request('project.gitLog', { projectId: 'p1' })).resolves.toMatchObject({
      isRepo: true,
    })
    expect(gitLog!.log).toHaveBeenCalledWith({ projectId: 'p1' })
    await expect(
      client.request('project.gitWorkingStatus', { projectId: 'p1' }),
    ).resolves.toMatchObject({ isRepo: true, files: [] })
    expect(gitLog!.workingStatus).toHaveBeenCalledWith({ projectId: 'p1' })
    await expect(
      client.request('project.gitCommitDetail', { projectId: 'p1', sha }),
    ).resolves.toMatchObject({ sha, files: [] })
    expect(gitLog!.commitDetail).toHaveBeenCalledWith({ projectId: 'p1', sha })
    await expect(
      client.request('project.gitFileDiff', { projectId: 'p1', sha, path: 'a.ts' }),
    ).resolves.toEqual({ state: 'ready', before: '', after: '' })
    expect(gitLog!.fileDiff).toHaveBeenCalledWith({ projectId: 'p1', sha, path: 'a.ts' })

    const bare = setup({}, { withGitLog: false })
    await expect(bare.client.request('project.gitLog', { projectId: 'p1' })).rejects.toMatchObject({
      code: 'git_log.unavailable',
    })
    await expect(
      bare.client.request('project.gitWorkingStatus', { projectId: 'p1' }),
    ).rejects.toMatchObject({ code: 'git_log.unavailable' })
    await expect(
      bare.client.request('project.gitCommitDetail', { projectId: 'p1', sha }),
    ).rejects.toMatchObject({ code: 'git_log.unavailable' })
    await expect(
      bare.client.request('project.gitFileDiff', { projectId: 'p1', sha, path: 'a.ts' }),
    ).rejects.toMatchObject({ code: 'git_log.unavailable' })
  })

  it('gitAvatar.resolve 在配置了头像代理时返回 data 地址，否则返回空对象', async () => {
    const { client } = setup()
    const hash = 'a'.repeat(32)
    await expect(client.request('gitAvatar.resolve', { hash })).resolves.toEqual({
      dataUrl: 'data:image/png;base64,AAAA',
    })
    expect(resolveGitAvatar).toHaveBeenCalledWith(hash)

    const bare = setup({}, { withGitAvatar: false })
    await expect(bare.client.request('gitAvatar.resolve', { hash })).resolves.toEqual({})
  })
})

describe('createRendererGateway: schedule (ADR-0053)', () => {
  const task = {
    taskId: 't1',
    title: '定时整理',
    projectPath: '/work',
    prompt: '整理提交',
    permissionMode: 'read-only' as const,
    spec: { kind: 'cron' as const, expression: '0 9 * * *' },
    enabled: true,
    runCount: 0,
    createdAt: 1,
    updatedAt: 1,
  }

  it('pushes agents.changed to every renderer', async () => {
    const { client } = setup()
    const changes: unknown[] = []
    client.on('agents.changed', (payload) => changes.push(payload))
    gateway.agentsChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([{}])
  })

  it('forwards schedule requests and pushes schedule.changed', async () => {
    const { client } = setup()
    const changes: unknown[] = []
    client.on('schedule.changed', (payload) => changes.push(payload))

    scheduleCommands.list.mockReturnValueOnce([task])
    const listed = await client.request('schedule.list', {})
    expect(listed.tasks).toEqual([task])

    scheduleCommands.setEnabled.mockReturnValueOnce(task)
    await client.request('schedule.setEnabled', { taskId: 't1', enabled: true })
    expect(scheduleCommands.setEnabled).toHaveBeenCalledWith('t1', true)

    scheduleListeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([{}])
  })

  it('applies defaults and rejects malformed params before the service', async () => {
    const { client } = setup()
    scheduleCommands.create.mockReturnValueOnce(task)
    await client.request('schedule.create', {
      title: '任务',
      projectPath: '/work',
      prompt: '整理',
      spec: { kind: 'cron', expression: '0 9 * * *' },
    })
    expect(scheduleCommands.create).toHaveBeenCalledWith({
      title: '任务',
      projectPath: '/work',
      prompt: '整理',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      permissionMode: 'read-only',
      enabled: true,
    })

    await expect(
      client.request('schedule.create', {
        title: '',
        projectPath: 'relative',
        prompt: '',
        spec: { kind: 'cron', expression: '' },
      }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
    await expect(
      client.request('schedule.preview', { spec: { kind: 'once', at: -1 } }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
    await expect(client.request('schedule.runNow', { taskId: '' })).rejects.toMatchObject({
      code: 'rpc.invalid_params',
    })
    expect(scheduleCommands.create).toHaveBeenCalledTimes(1)
  })

  it('forwards schedule service errors', async () => {
    const { client } = setup()
    scheduleCommands.create.mockImplementationOnce(() => {
      throw new RpcError('schedule.untrusted_project', { projectPath: '/nowhere' })
    })
    await expect(
      client.request('schedule.create', {
        title: '任务',
        projectPath: '/nowhere',
        prompt: '整理',
        spec: { kind: 'cron', expression: '0 9 * * *' },
      }),
    ).rejects.toMatchObject({ code: 'schedule.untrusted_project' })
  })
})

describe('createRendererGateway: frames', () => {
  it('merges deltas into one push per frame', async () => {
    const { client, pushed } = setup()
    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)

    service.publish([delta('s1', 'a', 'Hel')])
    service.publish([delta('s1', 'a', 'lo')])
    await vi.advanceTimersByTimeAsync(20)
    expect(pushed).toEqual([])
    service.publish([delta('s1', 'a', '!')])
    await vi.advanceTimersByTimeAsync(20)
    expect(pushed).toHaveLength(1)
    expect(pushed[0]!.map((e) => [e.seq, (e.payload as { text: string }).text])).toEqual([
      [3, 'Hello!'],
    ])
  })

  it('pushes persisted events immediately together with pending deltas', async () => {
    const { client, pushed } = setup()
    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)

    service.publish([delta('s1', 'a', 'Hi')])
    service.publish([completed('s1', 'a', 'Hi')])
    await vi.advanceTimersByTimeAsync(0)
    expect(pushed.map(seqs)).toEqual([[1, 2]])
    await vi.advanceTimersByTimeAsync(100)
    expect(pushed).toHaveLength(1)
  })
})

describe('createRendererGateway: commands and lifecycle', () => {
  it('delegates validated commands to the session manager', async () => {
    const { client } = setup()
    await expect(client.request('session.create', { projectPath: '/work' })).resolves.toEqual({
      sessionId: 'new',
    })
    await expect(client.request('session.list', {})).resolves.toEqual({ sessions: [] })
    await expect(
      client.request('session.prompt', {
        sessionId: 's1',
        content: [{ type: 'text', text: 'hi' }],
      }),
    ).resolves.toEqual({ messageId: 'm1' })
    await expect(client.request('session.abort', { sessionId: 's1' })).resolves.toEqual({})
    expect(commands.create).toHaveBeenCalledWith({ projectPath: '/work' })
    expect(commands.abort).toHaveBeenCalledWith({ sessionId: 's1' })
    await expect(
      client.request('session.rename', { sessionId: 's1', title: 'New name' }),
    ).resolves.toEqual({})
    await expect(
      client.request('session.setPinned', { sessionId: 's1', pinned: true }),
    ).resolves.toEqual({})
    await expect(client.request('session.transcript', { sessionId: 's1' })).resolves.toEqual({
      markdown: '# demo\n',
    })
    await expect(client.request('session.exportTranscript', { sessionId: 's1' })).resolves.toEqual({
      cancelled: false,
      path: '/tmp/demo.md',
    })
    await expect(
      client.request('session.searchText', { query: '你好', includeArchived: true }),
    ).resolves.toEqual({ hits: [{ sessionId: 's1', snippet: '…你好…' }] })
    await expect(client.request('session.archive', { sessionId: 's2' })).resolves.toEqual({})
    await expect(client.request('session.convertScheduled', { sessionId: 's2' })).resolves.toEqual(
      {},
    )
    expect(commands.rename).toHaveBeenCalledWith({ sessionId: 's1', title: 'New name' })
    expect(commands.setPinned).toHaveBeenCalledWith({ sessionId: 's1', pinned: true })
    expect(commands.transcript).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(commands.exportTranscript).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(commands.searchText).toHaveBeenCalledWith({ query: '你好', includeArchived: true })
    expect(commands.archive).toHaveBeenCalledWith({ sessionId: 's2' })
    expect(commands.convertScheduled).toHaveBeenCalledWith({ sessionId: 's2' })
    const model = { providerId: 'p', modelId: 'm' }
    await expect(client.request('session.setModel', { sessionId: 's1', model })).resolves.toEqual(
      {},
    )
    expect(commands.setModel).toHaveBeenCalledWith({ sessionId: 's1', model })
  })

  it('delegates goal commands to the session manager (ADR-0047)', async () => {
    const { client } = setup()
    await expect(
      client.request('goal.set', { sessionId: 's1', condition: '测试全部通过' }),
    ).resolves.toEqual({ goalId: 'g1', messageId: 'm1' })
    await expect(client.request('goal.pause', { sessionId: 's1' })).resolves.toEqual({})
    await expect(client.request('goal.resume', { sessionId: 's1' })).resolves.toEqual({})
    await expect(client.request('goal.clear', { sessionId: 's1' })).resolves.toEqual({})
    await expect(
      client.request('goal.updateCondition', { sessionId: 's1', condition: '新条件' }),
    ).resolves.toEqual({})
    expect(commands.setGoal).toHaveBeenCalledWith({ sessionId: 's1', condition: '测试全部通过' })
    expect(commands.pauseGoal).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(commands.resumeGoal).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(commands.clearGoal).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(commands.updateGoalCondition).toHaveBeenCalledWith({
      sessionId: 's1',
      condition: '新条件',
    })
    // 空白条件受协议约束，在 IPC 层就被拒绝。
    await expect(
      client.request('goal.set', { sessionId: 's1', condition: '   ' }),
    ).rejects.toThrow()
  })

  it('expands @ mentions before handing the prompt to the session manager', async () => {
    const { client } = setup()
    const content = [{ type: 'text' as const, text: '看 @a.ts @b.ts' }]
    await client.request('session.prompt', {
      sessionId: 's1',
      content,
      mentions: [{ path: 'a.ts' }, { path: 'b.ts', lines: { start: 1, end: 2 } }],
    })
    expect(mentions!.expand).toHaveBeenCalledWith({
      sessionId: 's1',
      mentions: [{ path: 'a.ts' }, { path: 'b.ts', lines: { start: 1, end: 2 } }],
    })
    expect(commands.prompt).toHaveBeenCalledWith({
      sessionId: 's1',
      content,
      mentions: [{ path: 'a.ts', kind: 'file' }],
      context: 'ctx',
    })

    // 一个都展开不了时不带 mentions 和 context
    vi.mocked(mentions!.expand).mockResolvedValueOnce({ mentions: [], context: undefined })
    await client.request('session.prompt', { sessionId: 's1', content, mentions: [{ path: 'x' }] })
    expect(commands.prompt).toHaveBeenLastCalledWith({ sessionId: 's1', content })

    await client.request('session.prompt', { sessionId: 's1', content, mentions: [] })
    expect(mentions!.expand).toHaveBeenCalledTimes(2)
  })

  it('expands / skills and @ agents into one context', async () => {
    const { client } = setup()
    const catalogSkill: SkillCatalogEntry = {
      name: 'review',
      description: 'Review code.',
      sha256: 'b'.repeat(64),
      source: 'user',
      pinned: false,
      root: '/skills/review',
      body: 'Review carefully.',
      hasScripts: false,
      files: [],
    }
    vi.mocked(skills.catalog).mockReturnValueOnce([catalogSkill])
    vi.mocked(agents.list).mockReturnValueOnce({
      agents: [
        {
          agentId: 'user.review',
          name: { 'zh-CN': '审查员', 'en-US': 'Reviewer' },
          description: { 'zh-CN': '代码审查', 'en-US': 'Reviews code' },
          source: 'user',
          archived: false,
          status: 'published',
          version: 1,
          hasDraft: false,
          modelMode: 'inherit',
          updatedAt: 1,
        },
      ],
    })
    const content = [{ type: 'text' as const, text: '/review @审查员 看 @a.ts' }]
    await client.request('session.prompt', {
      sessionId: 's1',
      content,
      mentions: [{ path: 'a.ts' }],
      skills: [{ name: 'review' }, { name: 'missing' }],
      agents: [{ agentId: 'user.review', name: '审查员' }],
    })
    expect(skills.catalog).toHaveBeenCalledWith('s1')
    const call = vi.mocked(commands.prompt).mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(call.skills).toEqual([{ name: 'review' }])
    expect(call.agents).toEqual([{ agentId: 'user.review', name: '审查员' }])
    expect(call.mentions).toEqual([{ path: 'a.ts', kind: 'file' }])
    expect(call.context).toContain('ctx')
    expect(call.context).toContain('<skill name="review">')
    expect(call.context).toContain('<agent id="user.review" name="审查员"/>')

    // 未点名的技能不动技能目录；点名但都找不到时只传文字
    vi.mocked(skills.catalog).mockClear()
    await client.request('session.prompt', { sessionId: 's1', content })
    expect(skills.catalog).not.toHaveBeenCalled()
    expect(commands.prompt).toHaveBeenLastCalledWith({ sessionId: 's1', content })

    await client.request('session.prompt', {
      sessionId: 's1',
      content,
      skills: [{ name: 'missing' }],
      agents: [{ agentId: 'unknown', name: 'x' }],
    })
    expect(skills.catalog).toHaveBeenCalledWith('s1')
    expect(commands.prompt).toHaveBeenLastCalledWith({ sessionId: 's1', content })
  })

  it('lists custom slash commands and expands them in both prompt paths（M13-02）', async () => {
    const slashCommands = {
      list: vi.fn(() => ({
        commands: [
          {
            name: 'review',
            description: 'Review the diff',
            source: 'project' as const,
            shadowed: false,
          },
        ],
      })),
      expand: vi.fn(() => ({
        context: '<slash-command name="review" source="project">Review a.ts</slash-command>',
        source: 'project' as const,
        mode: 'plan' as const,
      })),
    }
    const { client } = setup(undefined, { slashCommands })
    await expect(client.request('slashCommand.list', {})).resolves.toEqual({
      commands: [
        {
          name: 'review',
          description: 'Review the diff',
          source: 'project',
          shadowed: false,
        },
      ],
    })

    const content = [{ type: 'text' as const, text: '/review a.ts' }]
    await client.request('session.prompt', {
      sessionId: 's1',
      content,
      commands: [{ name: 'review', args: 'a.ts' }],
    })
    expect(slashCommands.expand).toHaveBeenCalledWith('s1', { name: 'review', args: 'a.ts' })
    let call = vi.mocked(commands.prompt).mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(call.content).toEqual(content)
    expect(call.context).toContain('<slash-command name="review" source="project">')

    await client.request('session.editMessage', {
      sessionId: 's1',
      messageId: 'm1',
      content,
      commands: [{ name: 'review', args: 'a.ts' }],
    })
    call = vi.mocked(commands.editMessage).mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(call.context).toContain('Review a.ts')

    const without = setup()
    await expect(without.client.request('slashCommand.list', {})).resolves.toEqual({ commands: [] })
  })

  it('drops @ agents outside the current delegation whitelist', async () => {
    const { client } = setup()
    const agentSummary = (agentId: string, name: string) => ({
      agentId,
      name: { 'zh-CN': name },
      description: { 'zh-CN': '' },
      source: 'user' as const,
      archived: false,
      status: 'published' as const,
      version: 1,
      hasDraft: false,
      modelMode: 'inherit' as const,
      updatedAt: 1,
    })
    vi.mocked(agents.list).mockReturnValueOnce({
      agents: [
        agentSummary('builtin.explorer', '探索员'),
        agentSummary('builtin.coder', '编程助手'),
      ],
    })
    const content = [{ type: 'text' as const, text: '@探索员 @编程助手 看看' }]
    const requested = [
      { agentId: 'builtin.explorer', name: '探索员' },
      { agentId: 'builtin.coder', name: '编程助手' },
    ]
    vi.mocked(commands.delegationTargets).mockReturnValueOnce({
      enabled: true,
      agentIds: ['builtin.explorer'],
    })
    await client.request('session.prompt', { sessionId: 's1', content, agents: requested })
    const call = vi.mocked(commands.prompt).mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(commands.delegationTargets).toHaveBeenCalledWith({ sessionId: 's1' })
    expect(call.agents).toEqual([{ agentId: 'builtin.explorer', name: '探索员' }])
    expect(call.context).toContain('<agent id="builtin.explorer"')
    expect(call.context).not.toContain('builtin.coder')

    // 委派关闭时一个都不展开，也不给模型 “调用 delegate” 的说明。
    vi.mocked(agents.list).mockReturnValueOnce({
      agents: [agentSummary('builtin.explorer', '探索员')],
    })
    vi.mocked(commands.delegationTargets).mockReturnValueOnce({ enabled: false, agentIds: [] })
    await client.request('session.prompt', {
      sessionId: 's1',
      content,
      agents: [{ agentId: 'builtin.explorer', name: '探索员' }],
    })
    expect(commands.prompt).toHaveBeenLastCalledWith({ sessionId: 's1', content })
  })

  it('expands @ session targets into a complete handoff hint and validates them', async () => {
    const { client } = setup()
    const summary = (sessionId: string, title: string, extra: Record<string, unknown> = {}) => ({
      sessionId,
      title,
      projectPath: '/work',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    })
    const sessions = [
      summary('s1', '当前'),
      summary('s2', '会话二'),
      summary('s3', '别的项目', { projectPath: '/other' }),
      summary('s4', '归档', { status: 'archived' }),
    ]
    vi.mocked(commands.list).mockReturnValueOnce({ sessions } as never)
    const content = [{ type: 'text' as const, text: '@会话二 把改动同步过去' }]
    const requested = [
      { sessionId: 's2', title: '伪造' },
      { sessionId: 's3', title: 'x' },
      { sessionId: 's4', title: 'x' },
    ]
    await client.request('session.prompt', { sessionId: 's1', content, sessions: requested })
    const call = vi.mocked(commands.prompt).mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(call.sessions).toEqual([{ sessionId: 's2', title: '会话二' }])
    expect(call.context).toContain('<session id="s2" title="会话二"/>')
    expect(call.context).toContain('send_message')
    expect(call.context).not.toContain('别的项目')

    vi.mocked(commands.list).mockReturnValueOnce({ sessions } as never)
    await client.request('session.editMessage', {
      sessionId: 's1',
      messageId: 'm1',
      content,
      sessions: [{ sessionId: 's2', title: '会话二' }],
    })
    expect(commands.editMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        messageId: 'm1',
        sessions: [{ sessionId: 's2', title: '会话二' }],
        context: expect.stringContaining('<session id="s2"'),
      }),
    )
  })

  it('reports the delegation targets of the session', async () => {
    const { client } = setup()
    await expect(client.request('agent.delegationTargets', { sessionId: 's1' })).resolves.toEqual({
      enabled: true,
      agentIds: ['user.review'],
    })
    vi.mocked(commands.delegationTargets).mockReturnValueOnce({ enabled: false, agentIds: [] })
    await expect(client.request('agent.delegationTargets', {})).resolves.toEqual({
      enabled: false,
      agentIds: [],
    })
    vi.mocked(commands.delegationTargets).mockReturnValueOnce({ enabled: false, agentIds: [] })
    await client.request('agent.delegationTargets', {
      agent: { id: 'user.checker', version: 2 },
    })
    expect(commands.delegationTargets).toHaveBeenCalledWith({
      agent: { id: 'user.checker', version: 2 },
    })
  })

  it('reports the resolved paths for clickable replies', async () => {
    const { client } = setup()
    await expect(
      client.request('fs.exists', { projectId: 'p1', paths: ['a.ts', 'missing.ts'] }),
    ).resolves.toEqual({ resolved: {} })
    await expect(
      client.request('fs.exists', { projectId: 'p1', paths: ['a'.repeat(4097)] }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
    await expect(
      client.request('fs.exists', {
        projectId: 'p1',
        paths: Array.from({ length: 201 }, (_, i) => `f${i}.ts`),
      }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
  })

  it('searches files for @ mentions; returns nothing without a mention service', async () => {
    const { client } = setup()
    await expect(client.request('fs.search', { sessionId: 's1', query: 'a' })).resolves.toEqual({
      entries: [{ path: 'a.ts', kind: 'file' }],
      truncated: false,
    })
    expect(mentions!.search).toHaveBeenCalledWith({ sessionId: 's1', query: 'a' })
    await expect(
      client.request('fs.search', { sessionId: 's1', projectId: 'p1', query: '' }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })

    const bare = setup(undefined, { withMentions: false })
    await expect(bare.client.request('fs.search', { projectId: 'p1', query: '' })).resolves.toEqual(
      { entries: [], truncated: false },
    )
    const content = [{ type: 'text' as const, text: '@a.ts' }]
    await bare.client.request('session.prompt', {
      sessionId: 's1',
      content,
      mentions: [{ path: 'a.ts' }],
    })
    expect(commands.prompt).toHaveBeenLastCalledWith({ sessionId: 's1', content })
  })

  it('delegates credential requests; no request returns the key', async () => {
    const { client } = setup()
    await expect(
      client.request('credentials.set', { ref: 'deepseek', secret: 'secret-key-value' }),
    ).resolves.toEqual({})
    await expect(client.request('credentials.status', { ref: 'deepseek' })).resolves.toEqual({
      configured: true,
      available: true,
    })
    await expect(client.request('credentials.delete', { ref: 'deepseek' })).resolves.toEqual({
      deleted: true,
    })
    expect(credentials.set).toHaveBeenCalledWith({ ref: 'deepseek', secret: 'secret-key-value' })
    await expect(
      client.request('credentials.set', { ref: 'bad ref', secret: 'x' }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
  })

  it('delegates change requests to the change service', async () => {
    const { client } = setup()
    await expect(client.request('changes.list', { sessionId: 's1' })).resolves.toEqual({
      changes: [],
    })
    await expect(
      client.request('changes.revert', { sessionId: 's1', changeIds: ['c1'] }),
    ).resolves.toEqual({ changes: [] })
    expect(changes.revert).toHaveBeenCalledWith({ sessionId: 's1', changeIds: ['c1'] })
    await expect(
      client.request('changes.revertHunk', { sessionId: 's1', changeId: 'c1', hunkIndex: 0 }),
    ).resolves.toEqual({ changes: [] })
    expect(changes.revertHunk).toHaveBeenCalledWith({
      sessionId: 's1',
      changeId: 'c1',
      hunkIndex: 0,
    })
    await expect(
      client.request('changes.revertHunk', { sessionId: 's1', changeId: 'c1', hunkIndex: -1 }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
    await expect(
      client.request('changes.revert', { sessionId: 's1', changeIds: [] }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
    await expect(
      client.request('changes.content', { sessionId: 's1', changeId: 'c1' }),
    ).resolves.toEqual({ after: { kind: 'text', text: 'x' } })
    expect(changes.content).toHaveBeenCalledWith({ sessionId: 's1', changeId: 'c1' })
  })

  it('delegates skill requests to the skill service', async () => {
    const { client } = setup()
    const summary = {
      name: 'demo',
      description: 'A sample skill.',
      sha256: 'a'.repeat(64),
      source: 'user' as const,
      enabled: false,
      pinned: true,
      tokens: { index: 5, pinned: 12 },
      shadowed: false,
      hasScripts: false,
      files: [],
    }
    vi.mocked(skills.get).mockReturnValue({ ...summary, markdown: '---\n', body: 'body' })
    vi.mocked(skills.setEnabled).mockReturnValue(summary)
    await expect(client.request('skill.list', {})).resolves.toEqual({ skills: [] })
    await expect(client.request('skill.pickSource', { kind: 'zip' })).resolves.toEqual({
      source: { kind: 'directory', path: '/tmp/demo' },
    })
    expect(skills.pickSource).toHaveBeenCalledWith({ kind: 'zip' })
    await expect(
      client.request('skill.get', { name: 'demo', source: 'user' }),
    ).resolves.toMatchObject({ name: 'demo', body: 'body' })
    await expect(
      client.request('skill.install', {
        source: { kind: 'directory', path: '/tmp/demo' },
      }),
    ).resolves.toMatchObject({ installed: false })
    await expect(client.request('skill.uninstall', { name: 'demo' })).resolves.toEqual({})
    await expect(
      client.request('skill.setEnabled', {
        name: 'demo',
        source: 'user',
        enabled: false,
        pinned: true,
      }),
    ).resolves.toEqual(summary)
    expect(skills.list).toHaveBeenCalledWith({})
    await expect(
      client.request('skill.setEnabled', { name: 'demo', source: 'project' }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
  })

  it('delegates checkpoint requests to the checkpoint service', async () => {
    const { client } = setup()
    await expect(client.request('checkpoint.list', { sessionId: 's1' })).resolves.toEqual({
      checkpoints: [],
    })
    await expect(
      client.request('checkpoint.preview', { sessionId: 's1', checkpointId: CP }),
    ).resolves.toEqual({ before: CP_BEFORE, files: [] })
    await expect(
      client.request('checkpoint.restore', { sessionId: 's1', checkpointId: CP }),
    ).resolves.toEqual({ before: CP_BEFORE, files: [{ path: 'a.txt', status: 'modified' }] })
    expect(checkpoints.restore).toHaveBeenCalledWith({ sessionId: 's1', checkpointId: CP })
    // 检查点 id 只接受完整的提交 id
    await expect(
      client.request('checkpoint.restore', { sessionId: 's1', checkpointId: 'HEAD' }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
  })

  it('delegates change set requests to the change set service', async () => {
    const { client } = setup()
    await expect(client.request('changeset.create', { sessionId: 's1' })).rejects.toMatchObject({
      code: 'run.unsupported',
    })
    ;(changeSets as { create?: typeof changeSets.create }).create = vi.fn(async () => ({
      changeSetId: 'cs1',
      files: [],
    }))
    await expect(client.request('changeset.create', { sessionId: 's1' })).resolves.toEqual({
      changeSetId: 'cs1',
      files: [],
    })
    await expect(client.request('changeset.list', { sessionId: 's1' })).resolves.toEqual({
      changeSets: [],
    })
    await expect(
      client.request('changeset.get', { sessionId: 's1', changeSetId: 'cs1' }),
    ).resolves.toEqual({ changeSet: CHANGE_SET })
    const apply = { sessionId: 's1', changeSetId: 'cs1', paths: ['a.txt'] }
    await expect(client.request('changeset.apply', apply)).resolves.toEqual({
      changeSet: CHANGE_SET,
      applied: [],
      conflicts: [],
    })
    expect(changeSets.apply).toHaveBeenCalledWith(apply)
    await expect(
      client.request('changeset.reject', { sessionId: 's1', changeSetId: 'cs1' }),
    ).resolves.toEqual({ changeSet: CHANGE_SET })
    const conflict = {
      sessionId: 's1',
      changeSetId: 'cs1',
      path: 'a.txt',
      resolution: 'manual' as const,
    }
    await expect(client.request('changeset.resolveConflict', conflict)).resolves.toEqual({
      changeSet: CHANGE_SET,
    })
    expect(changeSets.resolveConflict).toHaveBeenCalledWith(conflict)
  })

  it('delegates approval requests to the approval service', async () => {
    const { client } = setup()
    await expect(client.request('approval.pending', { sessionId: 's1' })).resolves.toEqual({
      approvals: [],
    })
    const params = { sessionId: 's1', approvalId: 'a1', decision: 'deny' as const, feedback: 'no' }
    await expect(client.request('approval.resolve', params)).resolves.toEqual({})
    expect(approvals.resolve).toHaveBeenCalledWith(params)
    await expect(
      client.request('approval.resolve', { ...params, feedback: 'x'.repeat(2001) }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
  })

  it('delegates memory responses to the memory service (M7-03)', async () => {
    const { client } = setup()
    await expect(
      client.request('memory.respond', { sessionId: 's1', memoryId: 'm1', action: 'accept' }),
    ).resolves.toEqual({})
    expect(memories.respond).toHaveBeenCalledWith({
      sessionId: 's1',
      memoryId: 'm1',
      action: 'accept',
    })
    await expect(
      client.request('memory.respond', {
        sessionId: 's1',
        memoryId: 'm1',
        action: 'keep' as never,
      }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
  })

  it('delegates memory management requests (M7-04)', async () => {
    const { client } = setup()
    const list = { scope: 'project' as const, status: 'active' as const }
    await expect(client.request('memory.list', list)).resolves.toEqual({ entries: [] })
    expect(memories.list).toHaveBeenCalledWith(list)
    const update = { memoryId: 'm1', content: 'new' }
    await expect(client.request('memory.update', update)).resolves.toEqual({
      entry: expect.anything(),
    })
    expect(memories.update).toHaveBeenCalledWith(update)
    const remove = { memoryId: 'm1', sessionId: 's1' }
    await expect(client.request('memory.delete', remove)).resolves.toEqual({})
    expect(memories.remove).toHaveBeenCalledWith(remove)
    const create = { scope: 'global' as const, content: '新约定' }
    await expect(client.request('memory.create', create)).resolves.toEqual({
      entry: expect.anything(),
    })
    expect(memories.create).toHaveBeenCalledWith(create)
    const pin = { memoryId: 'm1', pinned: true }
    await expect(client.request('memory.pin', pin)).resolves.toEqual({ entry: expect.anything() })
    expect(memories.pin).toHaveBeenCalledWith(pin)
    await expect(
      client.request('memory.update', { memoryId: 'm1', content: '   ' }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })
  })

  it('delegates cross-session message requests (ADR-0067)', async () => {
    const { client } = setup()
    const send = {
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request' as const,
      content: '请修复测试',
    }
    await expect(client.request('session.message.send', send)).resolves.toEqual({
      message: expect.anything(),
    })
    expect(messages.send).toHaveBeenCalledWith(send)
    await expect(client.request('session.message.list', { sessionId: 's2' })).resolves.toEqual({
      inbox: [],
      sent: [],
    })
    expect(messages.list).toHaveBeenCalledWith({ sessionId: 's2' })
    const read = { sessionId: 's2', messageId: 'msg-1' }
    await expect(client.request('session.message.read', read)).resolves.toEqual({
      message: expect.anything(),
    })
    expect(messages.markRead).toHaveBeenCalledWith(read)
    await expect(
      client.request('session.setAutoHandleInbox', { sessionId: 's1', enabled: true }),
    ).resolves.toEqual({})
    expect(commands.setAutoHandleInbox).toHaveBeenCalledWith({ sessionId: 's1', enabled: true })
  })

  it('delegates activity requests and pushes change/open events', async () => {
    const { client } = setup()
    await expect(client.request('activity.list', {})).resolves.toEqual(ACTIVITY_RESULT)
    const params = {
      approvalId: 'a1',
      decision: 'allow_session' as const,
      feedback: 'ok',
    }
    await expect(client.request('activity.resolve', params)).resolves.toEqual({})
    expect(activity.resolve).toHaveBeenCalledWith(params)
    await expect(
      client.request('activity.resolve', { ...params, feedback: 'x'.repeat(2001) }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_params' })

    const changed: number[] = []
    const opened: string[] = []
    client.on('activity.changed', () => changed.push(1))
    client.on('activity.open', ({ sessionId }) => opened.push(sessionId))
    activityListeners.forEach((listener) => listener())
    gateway.openActivitySession('s2')
    await vi.advanceTimersByTimeAsync(0)
    expect(changed).toHaveLength(1)
    expect(opened).toEqual(['s2'])
  })

  it('notifies subscribed windows when pending approvals change, after queued events', async () => {
    const { client, pushed } = setup()
    const order: string[] = []
    client.on('session.events', () => order.push('events'))
    client.on('approval.changed', ({ sessionId }) => order.push(`changed:${sessionId}`))
    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)
    service.publish([delta('s1', 'a1', 'x')])
    approvalListeners.forEach((l) => l('s2'))
    approvalListeners.forEach((l) => l('s1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['events', 'changed:s1'])
    expect(pushed).toHaveLength(1)
    gateway.close()
    expect(approvalListeners.size).toBe(0)
  })

  it('serves background command requests and change pushes (M4-14)', async () => {
    const { client } = setup()
    const command = {
      commandId: 'cmd1',
      sessionId: 's1',
      runId: 'r1',
      command: 'npm run dev',
      cwd: '/work',
      startedAt: 1,
      status: 'running' as const,
    }
    vi.mocked(backgroundCommands.list).mockReturnValue({ commands: [command] })
    vi.mocked(backgroundCommands.output).mockReturnValue({
      command,
      chunks: [{ stream: 'stdout', text: 'ready' }],
      omittedChars: 0,
    })
    vi.mocked(backgroundCommands.stop).mockReturnValue({ ...command, status: 'stopping' })
    await expect(client.request('command.list', {})).resolves.toEqual({ commands: [command] })
    await expect(client.request('command.output', { commandId: 'cmd1' })).resolves.toMatchObject({
      chunks: [{ stream: 'stdout', text: 'ready' }],
    })
    await expect(client.request('command.stop', { commandId: 'cmd1' })).resolves.toMatchObject({
      status: 'stopping',
    })
    const changed: string[] = []
    client.on('command.changed', ({ commandId }) => changed.push(commandId))
    commandListeners.forEach((listener) => listener('cmd1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(changed).toEqual(['cmd1'])

    const chunks: CommandOutputPush[] = []
    client.on('command.output', (event) => chunks.push(event))
    await expect(
      client.request('command.subscribeOutput', { commandId: 'cmd1' }),
    ).resolves.toMatchObject({ offset: 5, output: { chunks: [{ text: 'ready' }] } })
    const push = {
      commandId: 'cmd1',
      offset: 5,
      chunks: [{ stream: 'stdout' as const, text: ' more' }],
      done: true,
    }
    commandOutputListeners.forEach((listener) => listener(push))
    await vi.advanceTimersByTimeAsync(0)
    expect(chunks).toEqual([push])

    await client.request('command.unsubscribeOutput', { commandId: 'cmd1' })
    commandOutputListeners.forEach((listener) => listener({ ...push, offset: 11 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(chunks).toEqual([push])
  })

  it('serves terminal requests with one owner per connection and forwards only its events', async () => {
    const { client, connection } = setup()
    await expect(client.request('terminal.info', {})).resolves.toEqual({
      available: true,
      shell: '/bin/zsh',
    })
    const opened = await client.request('terminal.open', {
      sessionId: 's1',
      cols: 80,
      rows: 24,
    })
    expect(opened).toMatchObject({
      terminalId: 'term-1',
      shell: '/bin/zsh',
      cwd: '/work/s1',
      reattached: false,
    })
    const ownerId = vi.mocked(terminals!.open).mock.calls[0]![0]
    expect(ownerId).toHaveLength(36)

    await client.request('terminal.write', { terminalId: 'term-1', data: 'ls\r' })
    await client.request('terminal.resize', { terminalId: 'term-1', cols: 120, rows: 40 })
    await client.request('terminal.close', { terminalId: 'term-1' })
    expect(terminals!.write).toHaveBeenCalledWith(ownerId, { terminalId: 'term-1', data: 'ls\r' })
    expect(terminals!.resize).toHaveBeenCalledWith(ownerId, {
      terminalId: 'term-1',
      cols: 120,
      rows: 40,
    })
    expect(terminals!.close).toHaveBeenCalledWith(ownerId, { terminalId: 'term-1' })

    const data: unknown[] = []
    const exits: unknown[] = []
    client.on('terminal.data', (event) => data.push(event))
    client.on('terminal.exit', (event) => exits.push(event))
    terminalListeners.forEach((listener) =>
      listener({ type: 'data', ownerId: 'other', terminalId: 'term-1', data: 'nope' }),
    )
    terminalListeners.forEach((listener) =>
      listener({ type: 'data', ownerId, terminalId: 'term-1', data: 'hi' }),
    )
    terminalListeners.forEach((listener) =>
      listener({ type: 'exit', ownerId, terminalId: 'term-1', exitCode: 0 }),
    )
    terminalListeners.forEach((listener) =>
      listener({ type: 'exit', ownerId, terminalId: 'term-1', exitCode: 1, signal: 9 }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(data).toEqual([{ terminalId: 'term-1', data: 'hi' }])
    expect(exits).toEqual([
      { terminalId: 'term-1', exitCode: 0 },
      { terminalId: 'term-1', exitCode: 1, signal: 9 },
    ])

    connection.close()
    expect(terminals!.disposeOwner).toHaveBeenCalledWith(ownerId)
  })

  it('reports terminal as unavailable when no terminal service is wired', async () => {
    const { client } = setup({}, { withTerminals: false })
    await expect(client.request('terminal.info', {})).resolves.toEqual({
      available: false,
      reason: 'service_disabled',
    })
    await expect(
      client.request('terminal.open', { sessionId: 's1', cols: 80, rows: 24 }),
    ).rejects.toMatchObject({ code: 'terminal.unavailable' })
    await expect(
      client.request('terminal.write', { terminalId: 'term-1', data: 'x' }),
    ).rejects.toMatchObject({ code: 'terminal.unavailable' })
    await expect(
      client.request('terminal.resize', { terminalId: 'term-1', cols: 80, rows: 24 }),
    ).rejects.toMatchObject({ code: 'terminal.unavailable' })
    await expect(client.request('terminal.close', { terminalId: 'term-1' })).rejects.toMatchObject({
      code: 'terminal.unavailable',
    })
  })

  it('delegates project requests to the project service', async () => {
    const { client } = setup()
    await expect(client.request('project.list', {})).resolves.toEqual({ projects: [PROJECT] })
    await expect(client.request('project.open', {})).resolves.toEqual({ project: PROJECT })
    await expect(client.request('project.gitInfo', { path: '/work' })).resolves.toEqual({
      branch: 'main',
    })
    await expect(
      client.request('project.gitCheckout', { path: '/work', branch: 'dev' }),
    ).resolves.toEqual({ branch: 'dev' })
    await expect(
      client.request('project.gitCreateBranch', { path: '/work', branch: 'feature/x' }),
    ).resolves.toEqual({ branch: 'feature/x' })
    await expect(client.request('project.gitPull', { path: '/work' })).resolves.toEqual({
      branch: 'main',
    })
    await expect(client.request('project.gitPush', { path: '/work' })).resolves.toEqual({
      branch: 'main',
    })
    await expect(
      client.request('project.update', { projectId: 'p1', readAgentsMd: false }),
    ).resolves.toEqual(PROJECT)
    await expect(client.request('project.remove', { projectId: 'p1' })).resolves.toEqual({})
    await expect(
      client.request('project.addFolder', { projectId: 'p1', path: '/extra' }),
    ).resolves.toEqual(PROJECT)
    await expect(
      client.request('project.removeFolder', { projectId: 'p1', path: '/extra' }),
    ).resolves.toEqual(PROJECT)
    expect(projects.open).toHaveBeenCalledOnce()
    expect(projects.gitInfo).toHaveBeenCalledOnce()
    expect(projects.gitCheckout).toHaveBeenCalledWith({ path: '/work', branch: 'dev' })
    expect(projects.gitCreateBranch).toHaveBeenCalledWith({ path: '/work', branch: 'feature/x' })
    expect(projects.gitPull).toHaveBeenCalledWith({ path: '/work' })
    expect(projects.gitPush).toHaveBeenCalledWith({ path: '/work' })
    expect(projects.update).toHaveBeenCalledOnce()
    expect(projects.remove).toHaveBeenCalledOnce()
    expect(projects.addFolder).toHaveBeenCalledWith({ projectId: 'p1', path: '/extra' })
    expect(projects.removeFolder).toHaveBeenCalledWith({ projectId: 'p1', path: '/extra' })
  })

  it('pushes projects.changed after project.update', async () => {
    const { client } = setup()
    const updates: unknown[] = []
    client.on('projects.changed', (payload) => updates.push(payload))
    await client.request('project.update', { projectId: 'p1', trustState: 'trusted' })
    await vi.advanceTimersByTimeAsync(0)
    expect(updates).toEqual([{ project: PROJECT }])
    expect(projects.update).toHaveBeenCalledWith({ projectId: 'p1', trustState: 'trusted' })
  })

  it('reports project trust config status and falls back to untrusted when omitted（M13-03）', async () => {
    const fallback = setup()
    await expect(
      fallback.client.request('project.configStatus', { projectId: 'p1' }),
    ).resolves.toEqual({
      projectId: 'p1',
      trustState: 'unknown',
      effectiveTrusted: false,
      safeMode: true,
      blockedByTrust: true,
      hooks: [],
      agents: [],
    })

    const status = {
      projectId: 'p1',
      trustState: 'unknown' as const,
      effectiveTrusted: false,
      safeMode: false,
      blockedByTrust: true,
      hooks: [{ path: '.cairn/hooks.json', blockedByTrust: true }],
      agents: [{ path: '.cairn/agents/reviewer.md', blockedByTrust: true }],
    }
    const configStatus = vi.fn(() => status)
    const withTrust = setup(undefined, { workspaceTrust: { configStatus, isTrusted: () => false } })
    await expect(
      withTrust.client.request('project.configStatus', { projectId: 'p1', sessionId: 's1' }),
    ).resolves.toEqual(status)
    expect(configStatus).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 's1' })
  })

  it('delegates github requests or reports gh_unavailable when github service is omitted', async () => {
    const { client: unconfigured } = setup()
    await expect(unconfigured.request('github.status', { sessionId: 's1' })).rejects.toMatchObject({
      code: 'github.gh_unavailable',
    })
    await expect(
      unconfigured.request('github.pr.current', { sessionId: 's1' }),
    ).rejects.toMatchObject({ code: 'github.gh_unavailable' })
    await expect(
      unconfigured.request('github.pr.draft', { sessionId: 's1' }),
    ).rejects.toMatchObject({ code: 'github.gh_unavailable' })
    await expect(
      unconfigured.request('github.pr.create', {
        sessionId: 's1',
        title: 'T',
        body: 'B',
        pushBranch: false,
      }),
    ).rejects.toMatchObject({ code: 'github.gh_unavailable' })
    await expect(
      unconfigured.request('github.item.get', { sessionId: 's1', ref: '#1' }),
    ).rejects.toMatchObject({ code: 'github.gh_unavailable' })

    const { client } = setup(undefined, {
      github: {
        status: async () => ({ available: true, authenticated: true }),
        prCurrent: async () => ({ commitsAhead: 1 }),
        prDraft: async () => ({ title: 'T', body: 'B', baseRef: 'main', generatedBy: 'ai' }),
        prCreate: async () => ({ number: 1, url: 'https://github.com/a/b/pull/1' }),
        getItem: async () => ({
          kind: 'issue',
          number: 1,
          title: 'I',
          state: 'OPEN',
          author: 'u',
          url: 'https://github.com/a/b/issues/1',
          body: '',
          labels: [],
          comments: [],
        }),
      },
    })
    await expect(client.request('github.status', { sessionId: 's1' })).resolves.toMatchObject({
      available: true,
    })
    await expect(client.request('github.pr.current', { sessionId: 's1' })).resolves.toEqual({
      commitsAhead: 1,
    })
    await expect(client.request('github.pr.draft', { sessionId: 's1' })).resolves.toMatchObject({
      title: 'T',
    })
    await expect(
      client.request('github.pr.create', {
        sessionId: 's1',
        title: 'T',
        body: 'B',
        pushBranch: false,
      }),
    ).resolves.toEqual({ number: 1, url: 'https://github.com/a/b/pull/1' })
    await expect(
      client.request('github.item.get', { sessionId: 's1', ref: '#1' }),
    ).resolves.toMatchObject({ number: 1 })
  })

  it('delegates file reads for the workspace tree', async () => {
    const { client } = setup()
    await expect(
      client.request('fs.read', { projectId: 'p1', path: 'README.md' }),
    ).resolves.toEqual({ content: { kind: 'text', text: 'hello' } })
  })

  it('delegates agent requests and session.setAgent (M3-11)', async () => {
    const { client } = setup()
    await expect(client.request('agent.list', {})).resolves.toEqual({ agents: [] })
    await expect(client.request('agent.get', { agentId: 'user.x' })).resolves.toMatchObject({
      agentId: 'user.x',
    })
    await expect(client.request('agent.publish', { agentId: 'user.x' })).resolves.toMatchObject({
      agentId: 'user.x',
    })
    await expect(client.request('agent.delete', { agentId: 'user.x' })).resolves.toEqual({})
    const config = await client.request('agent.effectiveConfig', {
      agentId: 'user.x',
      sessionId: 's1',
    })
    expect(config.agentId).toBe('user.x')
    await expect(
      client.request('session.setAgent', {
        sessionId: 's1',
        agent: { id: 'user.x', version: 1 },
      }),
    ).resolves.toEqual({})
    expect(commands.setAgent).toHaveBeenCalledWith({
      sessionId: 's1',
      agent: { id: 'user.x', version: 1 },
    })
  })

  it('delegates run.inspect requests to the inspect service (M4-04)', async () => {
    const { client } = setup()
    await expect(client.request('run.inspect', { sessionId: 's1' })).resolves.toEqual(
      INSPECT_RESULT,
    )
    await expect(client.request('run.inspect', { sessionId: 's1', runId: 'r1' })).resolves.toEqual(
      INSPECT_RESULT,
    )
    expect(inspect.inspect).toHaveBeenNthCalledWith(1, { sessionId: 's1' })
    expect(inspect.inspect).toHaveBeenNthCalledWith(2, { sessionId: 's1', runId: 'r1' })
  })

  it('delegates settings requests to the settings service', async () => {
    const { client } = setup()
    await expect(client.request('settings.get', {})).resolves.toEqual({
      locale: 'zh-CN',
      providers: [],
    })
    await expect(client.request('settings.update', { locale: 'en-US' })).resolves.toEqual({
      locale: 'en-US',
      providers: [],
    })
    expect(settings.update).toHaveBeenCalledWith({ locale: 'en-US' })
    await expect(client.request('settings.shell', {})).resolves.toEqual({
      detected: 'bash',
      options: ['auto'],
    })
  })

  it('delegates sandbox.status to the sandbox service (M5-05)', async () => {
    const { client } = setup()
    const status = await client.request('sandbox.status', {})
    expect(status).toEqual({
      platform: 'win32',
      mechanism: 'restricted-token',
      policy: { profile: 'workspace-write', network: 'none' },
      unavailable: 'deny',
      capability: {
        available: true,
        supported: true,
        mechanism: 'restricted-token',
        networkIsolated: false,
        checks: { restrictedToken: true, lowIntegrity: true, jobObject: true, appContainer: false },
      },
    })
    expect(sandbox.status).toHaveBeenCalledWith({})
  })

  it('delegates update commands and pushes status changes (M5-06)', async () => {
    const { client } = setup()
    const pushed: UpdateStatus[] = []
    client.on('update.status', (status) => pushed.push(status))

    const status = await client.request('update.status', {})
    expect(status.phase).toBe('idle')
    await expect(client.request('update.check', { force: true })).resolves.toMatchObject({
      phase: 'idle',
    })
    await expect(client.request('update.download', {})).resolves.toMatchObject({ phase: 'idle' })
    await expect(client.request('update.install', {})).resolves.toMatchObject({ phase: 'idle' })
    await expect(client.request('update.cancel', {})).resolves.toMatchObject({ phase: 'idle' })
    expect(update.check).toHaveBeenCalledWith({ force: true })

    const changed = { ...status, phase: 'available' as const, availableVersion: '0.1.1' }
    for (const listener of updateListeners) listener(changed)
    await vi.advanceTimersByTimeAsync(0)
    expect(pushed).toEqual([changed])
  })

  it('serves app info and the bundled license notices (M5-07)', async () => {
    const { client } = setup()
    await expect(client.request('app.info', {})).resolves.toMatchObject({ version: '0.1.0' })
    await expect(client.request('app.licenses', {})).resolves.toEqual({
      available: false,
      text: '',
      truncated: false,
    })
  })

  it('delegates diagnostics export and menu requests (M11-08)', async () => {
    const { client, connection } = setup()
    await expect(client.request('app.exportDiagnostics', { includeLogs: false })).resolves.toEqual({
      cancelled: true,
    })
    await expect(client.request('app.revealDiagnostics', {})).resolves.toEqual({})
    const requested: number[] = []
    client.on('app.exportDiagnosticsRequested', () => requested.push(1))
    gateway.requestDiagnosticsExport()
    await vi.advanceTimersByTimeAsync(0)
    expect(requested).toHaveLength(1)
    connection.close()
    expect(() => gateway.requestDiagnosticsExport()).not.toThrow()
  })

  it('delegates provider requests to the provider service (M2-10)', async () => {
    const { client } = setup()
    const provider = {
      id: 'p',
      kind: 'openai' as const,
      displayName: 'P',
      baseUrl: 'https://example.com/v1',
      models: [],
    }
    await expect(client.request('provider.test', { provider, modelId: 'm' })).resolves.toEqual({
      ok: true,
      latencyMs: 12,
    })
    await expect(client.request('provider.models', { provider })).resolves.toEqual({
      ok: true,
      models: [{ id: 'm1' }],
    })
    expect(providers.test).toHaveBeenCalledWith({ provider, modelId: 'm' })
  })

  it('delegates provider icon requests (ADR-0050)', async () => {
    const { client } = setup()
    await expect(
      client.request('providerIcon.resolve', { homepage: 'https://acme.example' }),
    ).resolves.toEqual({})
    expect(providers.resolveIcon).toHaveBeenCalledWith({ homepage: 'https://acme.example' })
  })

  it('delegates permission rule requests to the permission service (M2-11)', async () => {
    const { client } = setup()
    const rule = {
      id: 'r1',
      scope: 'project' as const,
      effect: 'allow' as const,
      match: { tool: 'run_command', command: ['npm test'] },
      source: 'user' as const,
    }
    await expect(client.request('permissions.list', {})).resolves.toEqual({ rules: [] })
    await expect(client.request('permissions.add', { rule, projectId: 'p1' })).resolves.toEqual({
      rule,
      projectId: 'p1',
      createdAt: 1,
    })
    await expect(client.request('permissions.delete', { ruleId: 'r1' })).resolves.toEqual({})
    expect(permissions.delete).toHaveBeenCalledWith({ ruleId: 'r1' })
  })

  it('reports hooks.unavailable for M14 status when lifecycle service is omitted', async () => {
    const { client } = setup()
    await expect(client.request('hooks.status', { projectId: 'p1' })).rejects.toMatchObject({
      code: 'hooks.unavailable',
    })
  })

  it('delegates hooks.status to the lifecycle HookService', async () => {
    const lifecycleStatus = {
      safeMode: false,
      global: { source: 'global' as const, path: '/g/hooks.json', hooks: [] },
    }
    const status = vi.fn(() => lifecycleStatus)
    const { client } = setup(undefined, {
      hooks: { status, trust: vi.fn(), revoke: vi.fn(), test: vi.fn() } as never,
    })
    await expect(client.request('hooks.status', { projectId: 'p1' })).resolves.toEqual(
      lifecycleStatus,
    )
    expect(status).toHaveBeenCalledWith({ projectId: 'p1' })
  })

  it('delegates hooks.trust to the lifecycle HookService', async () => {
    const trust = vi.fn(() => ({ ok: true as const, trustStatus: 'trusted' as const }))
    const { client } = setup(undefined, {
      hooks: { status: vi.fn(), trust, revoke: vi.fn(), test: vi.fn() } as never,
    })
    const sha256 = 'a'.repeat(64)
    await expect(client.request('hooks.trust', { projectId: 'p1', sha256 })).resolves.toEqual({
      ok: true,
      trustStatus: 'trusted',
    })
    expect(trust).toHaveBeenCalledWith({ projectId: 'p1', sha256 })
  })

  it('delegates hooks.revoke and hooks.test to the lifecycle HookService', async () => {
    const revoke = vi.fn(() => ({ ok: true as const, trustStatus: 'untrusted' as const }))
    const test = vi.fn(() => ({
      ok: true,
      decision: 'allow' as const,
      stdout: '',
      stderr: '',
      durationMs: 10,
    }))
    const { client } = setup(undefined, {
      hooks: { status: vi.fn(), trust: vi.fn(), revoke, test } as never,
    })
    await expect(client.request('hooks.revoke', { projectId: 'p1' })).resolves.toEqual({
      ok: true,
      trustStatus: 'untrusted',
    })
    await expect(
      client.request('hooks.test', {
        projectId: 'p1',
        event: 'stop',
        command: 'echo ok',
      }),
    ).resolves.toMatchObject({ ok: true, decision: 'allow' })
    expect(revoke).toHaveBeenCalledWith({ projectId: 'p1' })
    expect(test).toHaveBeenCalledWith({
      projectId: 'p1',
      event: 'stop',
      command: 'echo ok',
    })
  })

  it('delegates hook settings requests to the hook service', async () => {
    const { client } = setup()
    await expect(client.request('hooks.list', { sessionId: 's1' })).resolves.toEqual({ groups: [] })
    expect(hookSettings.list).toHaveBeenCalledWith({ sessionId: 's1' })
    await expect(
      client.request('hooks.setEnabled', {
        sessionId: 's1',
        hookId: 'global:1',
        fingerprint: 'abc',
        enabled: false,
      }),
    ).resolves.toEqual({ groups: [] })
    expect(hookSettings.setEnabled).toHaveBeenCalledWith({
      sessionId: 's1',
      hookId: 'global:1',
      fingerprint: 'abc',
      enabled: false,
    })
    await expect(
      client.request('hooks.revealFile', { sessionId: 's1', source: 'global' }),
    ).resolves.toEqual({})
    expect(hookSettings.revealFile).toHaveBeenCalledWith({ sessionId: 's1', source: 'global' })
  })

  it('rejects invalid requests before they reach the session manager', async () => {
    setup()
    const pair = channelPair()
    gateway.connect(pair.main)
    const raw: unknown[] = []
    pair.renderer.onMessage((m) => raw.push(m))
    pair.renderer.post({ kind: 'hello', protocolVersion: 1, ack: false })
    pair.renderer.post({ kind: 'request', id: 'x', method: 'session.create', params: {} })
    pair.renderer.post({ kind: 'request', id: 'y', method: 'fs.unknown', params: {} })
    await vi.advanceTimersByTimeAsync(0)
    expect(raw).toContainEqual(
      expect.objectContaining({
        id: 'x',
        ok: false,
        error: expect.objectContaining({ code: 'rpc.invalid_params' }),
      }),
    )
    expect(raw).toContainEqual(
      expect.objectContaining({
        id: 'y',
        ok: false,
        error: expect.objectContaining({ code: 'rpc.method_not_found' }),
      }),
    )
    expect(commands.create).not.toHaveBeenCalled()
  })

  it('closing a connection drops its subscriptions and pending frames', async () => {
    const { client, pushed, connection } = setup()
    const other = connectRenderer()
    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await other.client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)

    service.publish([delta('s1', 'a', 'x')])
    connection.close()
    connection.close()
    await vi.advanceTimersByTimeAsync(100)
    expect(pushed).toEqual([])
    expect(other.pushed.map(seqs)).toEqual([[1]])
    expect(connection.subscriptions()).toEqual([])
    await expect(connection.ready).resolves.toBeUndefined()
  })

  it('ignores notifications that arrive after the connection closes', async () => {
    const { connection, pushed } = setup()
    await vi.advanceTimersByTimeAsync(0)
    connection.close()
    gateway.openActivitySession('s1')
    service.publish([delta('s1', 'a', 'late')])
    const status = await update.check({})
    for (const listener of approvalListeners) listener('s1')
    for (const listener of questionListeners) listener('s1')
    for (const listener of activityListeners) listener()
    for (const listener of commandListeners) listener('c1')
    for (const listener of updateListeners) listener(status)
    for (const listener of scheduleListeners) listener()
    await vi.advanceTimersByTimeAsync(100)
    expect(pushed).toEqual([])
  })

  it('closing the gateway stops all connections', async () => {
    const { client, pushed } = setup()
    await client.request('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)
    gateway.close()
    service.publish([user('s1', 'u1')])
    await vi.advanceTimersByTimeAsync(100)
    expect(pushed).toEqual([])
  })

  it('passes protocol errors to the handler', async () => {
    setup()
    const onProtocolError = vi.fn()
    const g = createRendererGateway({
      appInfo: {
        info: () => APP_INFO,
        licenses: () => ({ available: false, text: '', truncated: false }),
      },
      diagnostics: {
        exportDiagnostics: async () => ({ cancelled: true }),
        revealDiagnostics: async () => ({}),
      },
      events: service,
      commands,
      projects,
      files: {
        list: async () => ({ entries: [], truncated: false }),
        read: async () => ({ content: { kind: 'text' as const, text: '' } }),
        exists: async () => ({ resolved: {} }),
        create: async () => ({ path: '' }),
        rename: async () => ({ path: '' }),
        delete: async () => ({}),
        reveal: async () => ({}),
      },
      settings,
      credentials,
      providers,
      permissions,
      hookSettings,
      changes,
      checkpoints,
      hub: {
        skills: vi.fn(async () => ({ items: [] })),
        mcp: vi.fn(async () => ({ items: [] })),
      },
      changeSets,
      approvals,
      questions,
      memories,
      messages,
      skills,
      mcp: {} as unknown as McpCommands,
      agents,
      teams,
      sandbox,
      update,
      schedule: {
        subscribe: () => () => undefined,
      } as unknown as RendererGatewayOptions['schedule'],
      inspect: {} as unknown as InspectCommands,
      activity: { subscribe: () => () => undefined } as unknown as ActivityCommands,
      backgroundCommands,
      mcpStatus: () => () => undefined,
      onProtocolError,
    })
    const pair = channelPair()
    g.connect(pair.main)
    pair.renderer.post({ nonsense: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(onProtocolError).toHaveBeenCalled()
    g.close()
  })

  it('registerAppHandlers forwards fallbackAction, safeMode, and exitSafeMode', async () => {
    const handlers = new Map<string, (p: never) => unknown>()
    const endpoint = {
      handle: (method: string, fn: (p: never) => unknown) => {
        handlers.set(method, fn)
      },
    }
    const onFallbackAction = vi.fn()
    const onExitSafeMode = vi.fn()
    const deps = {
      appInfo: {
        info: vi.fn(),
        licenses: vi.fn(),
      },
      diagnostics: {
        exportDiagnostics: vi.fn(),
        revealDiagnostics: vi.fn(),
      },
    }
    registerAppHandlers(endpoint as never, deps as never)
    expect(handlers.get('app.safeMode')!({} as never)).toEqual({
      enabled: false,
      recentCrashCount: 0,
      disabledServices: [],
    })
    expect(handlers.get('app.fallbackAction')!({ action: 'retry' } as never)).toEqual({})
    expect(handlers.get('app.exitSafeMode')!({} as never)).toEqual({})

    const getSafeMode = vi.fn(() => ({
      enabled: true,
      reason: 'manual' as const,
      recentCrashCount: 0,
      disabledServices: ['gpu'],
    }))
    registerAppHandlers(
      endpoint as never,
      {
        ...deps,
        onFallbackAction,
        getSafeMode,
        onExitSafeMode,
      } as never,
    )
    expect(handlers.get('app.safeMode')!({} as never)).toMatchObject({ enabled: true })
    handlers.get('app.fallbackAction')!({ action: 'openLogs' } as never)
    expect(onFallbackAction).toHaveBeenCalledWith('openLogs')
    handlers.get('app.exitSafeMode')!({} as never)
    expect(onExitSafeMode).toHaveBeenCalledTimes(1)
  })

  it('routes prompt suggestions and cancellation to the suggestion service', async () => {
    const { client } = setup()
    await expect(
      client.request('session.suggestPrompt', {
        sessionId: 's1',
        requestId: 'req-1',
        turnId: 't2',
      }),
    ).resolves.toEqual({ suggestion: '继续修复登录' })
    expect(promptSuggestions.suggest).toHaveBeenCalledWith({
      sessionId: 's1',
      requestId: 'req-1',
      turnId: 't2',
    })
    await expect(
      client.request('session.suggestPrompt.cancel', { requestId: 'req-1' }),
    ).resolves.toEqual({})
    expect(promptSuggestions.cancel).toHaveBeenCalledWith({ requestId: 'req-1' })
    gateway.close()
    expect(promptSuggestions.stop).toHaveBeenCalled()
  })

  it('routes side questions and cancellation, and registers all session command handlers', async () => {
    const { registerSessionCommandHandlers } =
      await import('./renderer-gateway-session-commands.js')
    const handlers = new Map<string, (params: unknown) => unknown>()
    const endpoint = {
      handle: (name: string, fn: (params: unknown) => unknown) => {
        handlers.set(name, fn)
      },
    }
    const { client: fallbackClient } = setup()
    // Without sideQuestions wired, gateway falls back to no_model and safe cancel
    await expect(
      fallbackClient.request('session.sideQuestion', {
        sessionId: 's1',
        requestId: 'sq-1',
        question: 'What is this?',
      }),
    ).resolves.toEqual({ status: 'error', code: 'no_model' })
    await expect(
      fallbackClient.request('session.sideQuestion.cancel', { requestId: 'sq-1' }),
    ).resolves.toEqual({})

    const sideQuestions = {
      ask: vi.fn(async () => ({ status: 'ok' as const, answer: '42' })),
      cancel: vi.fn(),
    }
    const sessionFork = {
      fork: vi.fn(async () => ({
        sessionId: 's-forked',
        title: 'Forked',
        worktree: false,
        forkedFrom: { sessionId: 's1', seq: 1 },
      })),
    }
    registerSessionCommandHandlers(
      endpoint as never,
      commands as never,
      promptSuggestions as never,
      sideQuestions,
      sessionFork,
    )
    for (const [name, fn] of handlers) {
      await fn({ sessionId: 's1', requestId: 'sq-2', question: 'Hi', turnId: 't1' })
      expect(name).toBeTruthy()
    }
    registerSessionCommandHandlers(endpoint as never, commands as never, undefined, undefined)
    await expect(
      handlers.get('session.suggestPrompt')!({ sessionId: 's1', requestId: 'r0', turnId: 't0' }),
    ).resolves.toEqual({ suggestion: null })
    expect(handlers.get('session.suggestPrompt.cancel')!({ requestId: 'r0' })).toEqual({})
    expect(sideQuestions.ask).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', requestId: 'sq-2', question: 'Hi' }),
    )
    expect(sideQuestions.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'sq-2' }),
    )
  })
})
