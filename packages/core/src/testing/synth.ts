/**
 * 合成事件夹具（M11-01）：生成接近真实会话的持久化事件，供性能测试与 e2e 大库夹具使用。
 *
 * 这里只生成**事件**，不接触数据库与文件系统，所以 `@cairn/core/testing` 可以被存储层与桌面端
 * 共同引用；写库由 `apps/desktop/e2e/fixtures/synth-db.ts` 与存储层 perf 测试通过正式存储接口完成。
 *
 * 事件内容包含长 Markdown 回复、代码块、`read_file` 大输出、`edit_file` diff、命令输出，以及
 * 可选的委派 / 计划 / 目标 / 记忆事件，规模与形状用于逼近真实长会话。
 */
import type { EventPayload, PersistedEvent } from '@cairn/protocol'
import { EventTypes } from '@cairn/protocol'

export type SynthPreset = 'small' | 'large' | 'long-session' | 'virtual-scroll'

export interface SynthOptions {
  /** 会话数；省略时取预设值。 */
  readonly sessions?: number
  /** 每个会话的轮数；省略时取预设值。 */
  readonly turnsPerSession?: number
  /** 每轮的工具调用数；省略时取预设值。 */
  readonly toolCallsPerTurn?: number
  readonly includeDelegation?: boolean
  readonly includePlan?: boolean
  readonly includeGoal?: boolean
  readonly includeMemory?: boolean
  /** 伪随机种子，默认 42。 */
  readonly seed?: number
  /** 项目目录前缀；默认 `synth-projects`（相对路径，只有写库时才会落盘）。 */
  readonly projectRoot?: string
  /** 只用于展示与断言的标题前缀；默认 `Synthetic session`。 */
  readonly titlePrefix?: string
  /**
   * 是否生成超长 Markdown / 工具输出（放大投影快照体积）。
   * 默认 false；`long-session` 夹具仍以 2000 轮计，但不默认灌大段正文，便于 M11 打开路径度量。
   */
  readonly longContent?: boolean
}

export interface SynthSession {
  readonly sessionId: string
  readonly projectId: string
  readonly projectPath: string
  readonly title: string
  readonly turns: number
  /** 按 seq 升序，seq 从 1 开始。 */
  readonly events: PersistedEvent[]
}

export interface SynthDataset {
  readonly sessions: SynthSession[]
  readonly eventCount: number
}

const PRESETS: Record<
  SynthPreset,
  Pick<Required<SynthOptions>, 'sessions' | 'turnsPerSession' | 'toolCallsPerTurn'>
> = {
  small: { sessions: 10, turnsPerSession: 20, toolCallsPerTurn: 1 },
  // 500 × 26 轮 × 约 15 个事件 ≈ 20 万个事件。
  large: { sessions: 500, turnsPerSession: 26, toolCallsPerTurn: 2 },
  'long-session': { sessions: 1, turnsPerSession: 2000, toolCallsPerTurn: 2 },
  // 虚拟滚动 e2e：足够长以触发虚拟化（> 200 条消息），又能快速写库与打开。
  'virtual-scroll': { sessions: 1, turnsPerSession: 160, toolCallsPerTurn: 1 },
}

const MODEL = { providerId: 'deepseek', modelId: 'deepseek-v4.1-flash' } as const
const AGENT = { id: 'default', version: 1 } as const
const BASE_TS = 1_767_225_600_000 // 2026-01-01T00:00:00Z，固定值保证夹具可重复

type PersistedType = PersistedEvent['type']

interface EventHeader {
  readonly sessionId: string
  readonly runId: string
  readonly seq: number
  readonly ts: number
  readonly turnId?: string
  readonly stepId?: string
}

function makeEvent<T extends PersistedType>(
  type: T,
  payload: EventPayload<T>,
  header: EventHeader,
): PersistedEvent {
  // 各事件的 payload 已由调用方按字面量构造；这里只把类型收窄回 PersistedEvent 联合。
  return { v: 1, ...header, type, payload } as PersistedEvent
}

/** mulberry32：小而稳定的伪随机数，保证同一 seed 生成完全相同的事件。 */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

function createEmitter(sessionId: string, runId: string, startTs: number, next: () => number) {
  let seq = 0
  let ts = startTs
  const events: PersistedEvent[] = []
  const push = <T extends PersistedType>(
    type: T,
    payload: EventPayload<T>,
    ids: { readonly turnId?: string; readonly stepId?: string } = {},
  ): void => {
    seq += 1
    ts += 1 + Math.floor(next() * 12)
    events.push(
      makeEvent(type, payload, {
        sessionId,
        runId,
        seq,
        ts,
        ...(ids.turnId === undefined ? {} : { turnId: ids.turnId }),
        ...(ids.stepId === undefined ? {} : { stepId: ids.stepId }),
      }),
    )
  }
  return { push, events }
}

const textPart = (text: string) => ({ type: 'text' as const, text })

const WORDS = [
  '会话',
  '事件',
  '归约',
  '投影',
  '性能',
  '缓存',
  '快照',
  '渲染',
  '工具',
  '测试',
  '边界',
  '索引',
  '命令',
  '检查点',
  '工作区',
  '模型',
  '提示词',
  '失败',
  '重试',
  '并发',
]

function sentence(next: () => number, targetChars: number): string {
  const parts: string[] = []
  let length = 0
  while (length < targetChars) {
    const word = WORDS[Math.floor(next() * WORDS.length)] ?? '事件'
    const chunk = next() < 0.5 ? `${word}处理完成后` : `${word}的边界与失败路径`
    parts.push(chunk)
    length += chunk.length
  }
  return `${parts.join('，')}。`
}

function codeBlock(next: () => number, lines: number): string {
  const out = ['```ts']
  for (let i = 0; i < lines; i++) {
    const n = Math.floor(next() * 1000)
    out.push(`export function step${i}(input: Input${n}): Result${n} {`)
    out.push(`  return compute(input, { retries: ${n % 5}, timeoutMs: ${1000 + n} })`)
    out.push('}')
  }
  out.push('```')
  return out.join('\n')
}

function markdownReply(next: () => number, turn: number, long: boolean): string {
  const blocks = [
    `## 第 ${turn} 轮处理结果`,
    '',
    sentence(next, long ? 360 : 140),
    '',
    '```ts',
    `export async function runTurn${turn}(context: Context): Promise<void> {`,
    '  const events = await context.readEvents()',
    '  const view = reduceSessionEvents(createSessionView(context.sessionId), events)',
    '  context.publish(view)',
    '}',
    '```',
    '',
    `- 已检查相关文件与测试（${Math.floor(next() * 8) + 2} 个）`,
    `- 运行命令 ${Math.floor(next() * 4) + 1} 次，全部通过`,
  ]
  if (long) {
    blocks.push('', sentence(next, 1800), '', codeBlock(next, 12), '', sentence(next, 1200))
  }
  return blocks.join('\n')
}

function userPrompt(next: () => number, turn: number): string {
  const prompts = [
    '请检查这个模块的边界条件，补上缺失的测试。',
    '把这段逻辑抽成函数，并更新所有引用。',
    '运行测试，修复失败的用例，直到全部通过。',
    '阅读 `packages/core/src/session-view.ts`，说明归约的分发顺序。',
    '这个文件有 2000 多行，帮我找到处理工具输出的部分并做小改动。',
    '把重复的解析逻辑合并，保持公开 API 不变。',
    '分析启动日志里最慢的几个阶段，给出优化建议。',
    '为这个功能补一个端到端测试，覆盖空库和大库两种情况。',
  ]
  const base = prompts[turn % prompts.length] ?? prompts[0]!
  return `${base}\n\n补充说明：${sentence(next, 80)}`
}

interface ToolSpec {
  readonly name: string
  readonly input: Record<string, unknown>
  readonly output: string
  readonly display?: {
    readonly kind: 'terminal'
    readonly exitCode: number
    readonly timedOut: boolean
    readonly aborted: boolean
    readonly durationMs: number
    readonly shell: string
    readonly cwd: string
    readonly chunks: { readonly stream: 'stdout' | 'stderr'; readonly text: string }[]
    readonly omittedChars: number
  }
}

function makeTool(next: () => number, index: number, long: boolean, cwd: string): ToolSpec {
  const kind = index % 4
  const file = `src/modules/feature-${Math.floor(next() * 40)}.ts`
  if (kind === 0) {
    const lines = long ? 90 : 24
    const code: string[] = []
    for (let i = 0; i < lines; i++) {
      code.push(
        `${String(i + 1).padStart(4, ' ')}  const value${i} = compute(${Math.floor(next() * 100)}, options)`,
      )
    }
    return {
      name: 'read_file',
      input: { path: file, offset: 1, limit: lines },
      output: `// ${file}\n${code.join('\n')}`,
    }
  }
  if (kind === 1) {
    const diffLines = long ? 40 : 12
    const diff: string[] = ['--- a/' + file, '+++ b/' + file, '@@ -10,7 +10,9 @@']
    for (let i = 0; i < diffLines; i++) {
      diff.push(`${i % 2 === 0 ? '+' : '-'}  return ${i % 2 === 0 ? 'next' : 'previous'}(${i})`)
    }
    return {
      name: 'edit_file',
      input: {
        path: file,
        old_string: '  return previous(1)',
        new_string: '  return next(1)',
      },
      output: `已修改 ${file}\n${diff.join('\n')}`,
    }
  }
  if (kind === 2) {
    const rows = long ? 80 : 20
    const stdout: string[] = []
    for (let i = 0; i < rows; i++) {
      stdout.push(`✓ src/modules/feature-${i}.test.ts (${Math.floor(next() * 20) + 1} tests)`)
    }
    return {
      name: 'run_command',
      input: { command: 'pnpm vitest run', cwd },
      output: stdout.join('\n'),
      display: {
        kind: 'terminal',
        exitCode: 0,
        timedOut: false,
        aborted: false,
        durationMs: 1200 + Math.floor(next() * 3000),
        shell: 'zsh',
        cwd,
        chunks: [{ stream: 'stdout', text: stdout.join('\n') }],
        omittedChars: 0,
      },
    }
  }
  const matches = Array.from({ length: long ? 40 : 8 }, (_, i) => ({
    path: `src/modules/feature-${i}.ts`,
    line: i + 1,
    text: 'TODO: extract helper',
  }))
  return {
    name: 'grep',
    input: { pattern: 'TODO', path: 'src' },
    output: matches.map((match) => `${match.path}:${match.line}: ${match.text}`).join('\n'),
  }
}

interface SessionConfig {
  readonly index: number
  readonly turns: number
  readonly toolCalls: number
  readonly projectRoot: string
  readonly titlePrefix: string
  readonly includeDelegation: boolean
  readonly includePlan: boolean
  readonly includeGoal: boolean
  readonly includeMemory: boolean
  readonly longSession: boolean
}

function buildSession(config: SessionConfig, next: () => number): SynthSession {
  const {
    index,
    turns,
    toolCalls,
    projectRoot,
    titlePrefix,
    includeDelegation,
    includePlan,
    includeGoal,
    includeMemory,
    longSession,
  } = config
  const sessionId = `synth-session-${index + 1}`
  const projectId = `synth-project-${index + 1}`
  const projectPath = `${projectRoot.replace(/\/+$/, '')}/project-${index + 1}`
  const title = turns >= 1000 ? `Long session · ${turns} turns` : `${titlePrefix} ${index + 1}`
  const runId = `synth-run-${index + 1}-root`
  const { push, events } = createEmitter(sessionId, runId, BASE_TS + index * 60_000, next)

  push(EventTypes.SESSION_CREATED, {
    projectId,
    projectPath,
    workspacePath: projectPath,
    title,
    model: MODEL,
  })
  push(EventTypes.RUN_CREATED, {
    agent: AGENT,
    model: MODEL,
    mode: 'interactive',
    limits: {},
  })

  const planId = `synth-plan-${index + 1}`
  if (includePlan) {
    push(EventTypes.PLAN_PROPOSED, {
      planId,
      content: {
        goal: '让长会话打开与滚动达到性能门槛',
        files: ['packages/core/src/session-view.ts', 'apps/desktop/src/renderer/MessageStream.tsx'],
        steps: [
          { id: 's1', title: '建立性能夹具与度量' },
          { id: 's2', title: '优化长会话渲染与归约' },
        ],
        risks: '虚拟滚动可能影响滚动高亮与页内搜索。',
        verification: 'pnpm test:perf 与长会话 e2e 指标达标。',
        markdown: '1. 建立基线\n2. 优化长会话\n3. 复测并收紧门禁',
      },
    })
    push(EventTypes.PLAN_APPROVED, { planId })
    push(EventTypes.TASKLIST_CREATED, {
      listId: planId,
      title: '性能优化步骤',
      source: 'plan',
      planId,
      items: [
        { itemId: 's1', title: '建立性能夹具与度量' },
        { itemId: 's2', title: '优化长会话渲染与归约' },
      ],
    })
  }

  const goalId = `synth-goal-${index + 1}`
  if (includeGoal) {
    push(EventTypes.GOAL_CREATED, {
      goalId,
      condition: '长会话打开时间达到门槛，且相关测试全部通过。',
    })
  }

  let totalInput = 0
  let totalOutput = 0
  for (let turn = 1; turn <= turns; turn++) {
    const turnId = `synth-turn-${index + 1}-${turn}`
    const firstStep = `${turnId}-s1`
    const finalStep = `${turnId}-s2`
    push(EventTypes.TURN_STARTED, {}, { turnId })
    push(
      EventTypes.MESSAGE_USER,
      { messageId: `${turnId}-user`, content: [textPart(userPrompt(next, turn))] },
      { turnId },
    )
    push(EventTypes.STEP_STARTED, { model: MODEL }, { turnId, stepId: firstStep })

    const specs = Array.from({ length: toolCalls }, (_, i) =>
      makeTool(next, turn + i, longSession && (turn + i) % 9 === 0, projectPath),
    )
    const toolCallsPayload = specs.map((spec, i) => ({
      id: `${turnId}-tool-${i + 1}`,
      name: spec.name,
      input: spec.input,
    }))
    push(
      EventTypes.MESSAGE_ASSISTANT_COMPLETED,
      {
        messageId: `${turnId}-assistant-1`,
        content: [textPart(`我先读取相关文件，然后运行测试验证。\n\n${sentence(next, 90)}`)],
        model: MODEL,
        toolCalls: toolCallsPayload,
        ...(turn % 5 === 0
          ? {
              reasoning: {
                text: `先确认边界条件：${sentence(next, 120)}`,
                providerId: MODEL.providerId,
              },
            }
          : {}),
      },
      { turnId, stepId: firstStep },
    )

    specs.forEach((spec, i) => {
      const toolCallId = `${turnId}-tool-${i + 1}`
      push(
        EventTypes.TOOL_REQUESTED,
        { toolCallId, name: spec.name, input: spec.input },
        { turnId, stepId: firstStep },
      )
      push(EventTypes.TOOL_STARTED, { toolCallId }, { turnId, stepId: firstStep })
      push(
        EventTypes.TOOL_COMPLETED,
        {
          toolCallId,
          output: [textPart(spec.output)],
          durationMs: 20 + Math.floor(next() * 900),
          ...(spec.display === undefined ? {} : { display: spec.display }),
        },
        { turnId, stepId: firstStep },
      )
    })

    if (includeDelegation && turn % 8 === 0) {
      const childRunId = `${turnId}-child`
      push(EventTypes.RUN_DELEGATED, {
        childRunId,
        agent: { id: 'coder', version: 1 },
        task: '在隔离工作区里补测试并运行。',
        workspace: 'isolated',
      })
      push(EventTypes.RUN_CHILD_COMPLETED, {
        childRunId,
        status: 'completed',
        summary: '补了 3 个用例，全部通过。',
        usage: { inputTokens: 1200, outputTokens: 340 },
      })
    }

    const inputTokens = 800 + Math.floor(next() * 2400)
    const outputTokens = 120 + Math.floor(next() * 500)
    totalInput += inputTokens
    totalOutput += outputTokens
    push(
      EventTypes.STEP_COMPLETED,
      {
        model: MODEL,
        finishReason: 'tool_calls',
        durationMs: 300 + Math.floor(next() * 1200),
        usage: { inputTokens, outputTokens },
      },
      { turnId, stepId: firstStep },
    )
    push(EventTypes.STEP_STARTED, { model: MODEL }, { turnId, stepId: finalStep })
    push(
      EventTypes.MESSAGE_ASSISTANT_COMPLETED,
      {
        messageId: `${turnId}-assistant-2`,
        content: [
          textPart(markdownReply(next, turn, longSession ? turn % 10 === 0 : turn % 7 === 0)),
        ],
        model: MODEL,
      },
      { turnId, stepId: finalStep },
    )
    push(
      EventTypes.USAGE_REPORTED,
      { model: MODEL, usage: { inputTokens, outputTokens } },
      { turnId, stepId: finalStep },
    )
    push(
      EventTypes.STEP_COMPLETED,
      {
        model: MODEL,
        finishReason: 'stop',
        durationMs: 400 + Math.floor(next() * 1600),
        usage: { inputTokens, outputTokens },
      },
      { turnId, stepId: finalStep },
    )
    push(EventTypes.TURN_COMPLETED, { durationMs: 1200 + Math.floor(next() * 6000) }, { turnId })

    if (includePlan && turn === 1) {
      push(
        EventTypes.PLAN_STEP_UPDATED,
        { planId, stepId: 's1', stepIndex: 0, status: 'done' },
        { turnId },
      )
      push(
        EventTypes.PLAN_STEP_UPDATED,
        { planId, stepId: 's2', stepIndex: 1, status: 'in_progress' },
        { turnId },
      )
    }
    if (includeGoal && turn === 1) {
      push(
        EventTypes.GOAL_EVALUATED,
        {
          goalId,
          verdict: 'not_met',
          reason: '基线还没建立，继续执行。',
          model: MODEL,
        },
        { turnId },
      )
    }
    if (includeMemory && turn === 2) {
      push(
        EventTypes.MEMORY_PROPOSED,
        {
          memoryId: `${sessionId}-memory-1`,
          scope: 'project',
          content: '该项目使用 pnpm 与 vitest。',
        },
        { turnId },
      )
    }
    if (includeMemory && turn === 3) {
      push(
        EventTypes.MEMORY_ACCEPTED,
        {
          memoryId: `${sessionId}-memory-1`,
          scope: 'project',
          content: '该项目使用 pnpm 与 vitest。',
          origin: 'auto',
        },
        { turnId },
      )
    }
  }

  if (includeGoal) {
    push(EventTypes.GOAL_ENDED, {
      goalId,
      reason: 'met',
      turns,
      durationMs: 60_000,
      tokens: totalInput + totalOutput,
    })
  }

  return { sessionId, projectId, projectPath, title, turns, events }
}

export function synthPresetOptions(preset: SynthPreset): {
  readonly sessions: number
  readonly turnsPerSession: number
  readonly toolCallsPerTurn: number
} {
  return PRESETS[preset]
}

/** 生成一整份合成数据集；不写库，调用方决定是否落盘。 */
export function buildSynthDataset(
  preset: SynthPreset = 'large',
  options: SynthOptions = {},
): SynthDataset {
  const base = PRESETS[preset]
  const next = makeRandom(options.seed ?? 42)
  const longSession = options.longContent === true
  const sessions: SynthSession[] = []
  for (let index = 0; index < (options.sessions ?? base.sessions); index++) {
    sessions.push(
      buildSession(
        {
          index,
          turns: options.turnsPerSession ?? base.turnsPerSession,
          toolCalls: options.toolCallsPerTurn ?? base.toolCallsPerTurn,
          projectRoot: options.projectRoot ?? 'synth-projects',
          titlePrefix: options.titlePrefix ?? 'Synthetic session',
          includeDelegation: options.includeDelegation ?? true,
          includePlan: options.includePlan ?? true,
          includeGoal: options.includeGoal ?? true,
          includeMemory: options.includeMemory ?? true,
          longSession,
        },
        next,
      ),
    )
  }
  return {
    sessions,
    eventCount: sessions.reduce((sum, session) => sum + session.events.length, 0),
  }
}

/** 存储层的最小写入接口；`SqliteStorage` 与内存存储都满足它。 */
export interface SynthEventStore {
  readonly projects: {
    create(input: {
      readonly projectId: string
      readonly name: string
      readonly path: string
    }): unknown
  }
  readonly sessions: {
    create(input: {
      readonly sessionId: string
      readonly projectId: string
      readonly workspacePath: string
      readonly title: string
    }): unknown
  }
  readonly events: { append(events: readonly PersistedEvent[]): void }
}

/** 通过正式存储接口写入数据集（项目 → 会话 → 事件）。 */
export function writeSynthDataset(store: SynthEventStore, dataset: SynthDataset): void {
  for (const session of dataset.sessions) {
    store.projects.create({
      projectId: session.projectId,
      // 工作空间名取目录名：与会话标题区分开，侧栏里不会出现两个同名按钮。
      name: session.projectPath.split(/[\\/]/).at(-1) ?? session.projectId,
      path: session.projectPath,
    })
    store.sessions.create({
      sessionId: session.sessionId,
      projectId: session.projectId,
      workspacePath: session.projectPath,
      title: session.title,
    })
    store.events.append(session.events)
  }
}

export interface PerfSample {
  readonly name: string
  readonly medianMs: number
  readonly p95Ms: number
  readonly runs: readonly number[]
}

/** 计算中位数与 p95（最近秩），供 perf 测试写 JSON。 */
export function perfSample(name: string, runs: readonly number[]): PerfSample {
  if (runs.length === 0) throw new Error('perfSample: runs is empty')
  const sorted = [...runs].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const medianMs =
    sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!
  const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  return { name, medianMs, p95Ms: sorted[p95Index]!, runs: [...runs] }
}

export {
  assertStoredSnapshotValid,
  seedSessionViewSnapshots,
  type SessionViewSnapshotRecord,
} from './snapshot-seed.js'
