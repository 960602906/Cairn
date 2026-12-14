// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { Reasoning } from './message-stream/AssistantMessageItem.js'
import {
  agentExposesModelTools,
  classifyStreamingAssistantProse,
  liveAssistantParts,
  userTurnHasCodingWorkCue,
  userTurnHasExplicitInvokeToolCue,
  userTurnIsCasualOpener,
  userTurnFirstStreamProsePrefersThinking,
  userTurnMayLeadToToolSteps,
  userTurnOrdinaryBodyReplyTurn,
  userTurnRequestsReplyOnly,
  userTurnRequestsVerbatimEcho,
  userTurnSignalsOngoingToolChain,
  userTurnStreamsBodyByUserConstraint,
  userTurnSuggestsToolWork,
  userTextReferencesWorkspace,
  liveStreamingShowsAnswerChannel,
  runHadAssistantToolCallsBeforeTurn,
  groupMessages,
  shouldShowProseOutside,
} from './message-stream/model.js'
import * as agentToolExposure from './message-stream/agent-tool-exposure.js'
import { MessageStream } from './MessageStream.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

afterEach(cleanup)

const model = { providerId: 'fake', modelId: 'fake-1' }
const realModel = { providerId: 'openai', modelId: 'gpt-test' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const text = (t: string) => [{ type: 'text' as const, text: t }]

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

/** 与 RunEngine 事件顺序一致：step.started 在正文增量之前，且带 stepId。 */
const evStep = (
  seq: number,
  type: string,
  payload: object,
  turnId = 't1',
  stepId = 'st1',
): EventEnvelope => ({ ...ev(seq, type, payload, turnId), stepId }) as EventEnvelope

const view = (events: EventEnvelope[]) => reduceSessionEvents(createSessionView('s1'), events)

const completeToolRound = (seq: number, toolCallId = 'tc1', turnId = 't1'): EventEnvelope[] => [
  ev(seq, 'tool.requested', { toolCallId, name: 'read_file', input: { path: 'a.ts' } }, turnId),
  ev(
    seq + 1,
    'tool.completed',
    {
      toolCallId,
      output: text('ok'),
      truncated: false,
      durationMs: 1,
    },
    turnId,
  ),
]

const FILE_MENTION = { kind: 'file' as const, path: 'src/checkpoint.ts' }

const START: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'a', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
  ev(4, 'turn.started', {}),
]

/** 用户输入带 @ 引用（与纯招呼/回声式对话区分）；使用真实提供方 id，避免与 FakeRuntime 正文轮混淆。 */
const START_TOOL_CONTEXT: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', {
    messageId: 'u1',
    content: text('请处理这个问题。'),
    mentions: [FILE_MENTION],
  }),
  ev(4, 'turn.started', {}),
]

const TURN_PRELUDE_TOOL_CONTEXT: EventEnvelope[] = [
  ...START_TOOL_CONTEXT,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const PLAIN_CODING_PROMPT =
  'Please read the checkpoint chain and fix locale paths under packages/i18n/locales.'

const PLAIN_CODING_NO_PATH_PROMPT =
  'Please read the checkpoint chain and fix locale fallback handling in the i18n module.'

/** 含工作区路径线索、但不带 @ / 委派 的编码请求。 */
const PLAIN_CODING_WITH_IMPLICIT_WORKSPACE_PROMPT =
  'Please read the checkpoint chain and fix locale fallback handling in the i18n module under packages/i18n.'

const START_PLAIN_CODING_NO_PATH: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(PLAIN_CODING_NO_PATH_PROMPT) }),
  ev(4, 'turn.started', {}),
]

const START_PLAIN_CODING_IMPLICIT_WORKSPACE: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', {
    messageId: 'u1',
    content: text(PLAIN_CODING_WITH_IMPLICIT_WORKSPACE_PROMPT),
  }),
  ev(4, 'turn.started', {}),
]

/** 同 run 前一轮已走过工具链，续问无路径的编码请求（结构信号，非措辞表）。 */
const RUN_PRIOR_TOOLS_THEN_PLAIN_NO_PATH: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u0', content: text(PLAIN_CODING_PROMPT) }),
  ev(4, 'turn.started', {}),
  ev(5, 'message.assistant.completed', {
    messageId: 'a0',
    content: text('Scanning locale paths.'),
    toolCalls: [{ id: 'tc0', name: 'read_file', input: { path: 'a.ts' } }],
    model: realModel,
  }),
  ...completeToolRound(6, 'tc0'),
  ev(8, 'turn.completed', { durationMs: 1 }),
  ev(9, 'message.user', { messageId: 'u1', content: text(PLAIN_CODING_NO_PATH_PROMPT) }, 't2'),
  ev(10, 'turn.started', {}, 't2'),
]

const TURN_PRELUDE_RUN_PRIOR_TOOLS_PLAIN_NO_PATH: EventEnvelope[] = [
  ...RUN_PRIOR_TOOLS_THEN_PLAIN_NO_PATH,
  ev(11, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(12, 'step.started', { model: realModel }, 't2'),
]

/** 单步 prose+工具、工具收拢后进入下一步；可选再收束一条仅有 prose 的助手步，供最终结论用。 */
const preludeAfterOneProseToolStepWithSummaryStep = (
  start: EventEnvelope[],
  assistantSeq: number,
  options?: { readonly includeInterimProseAssistant?: boolean },
): EventEnvelope[] => {
  const withInterim = options?.includeInterimProseAssistant === true
  const events: EventEnvelope[] = [
    ...start,
    evStep(assistantSeq, 'step.started', { model: realModel }),
    ev(assistantSeq + 1, 'message.assistant.completed', {
      messageId: 'a1',
      content: text('Let me inspect the locale paths first.'),
      toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
      model: realModel,
    }),
    ...completeToolRound(assistantSeq + 2),
    evStep(
      assistantSeq + 4,
      'step.completed',
      {
        model: realModel,
        finishReason: 'tool_calls',
        durationMs: 1,
      },
      't1',
      'st1',
    ),
    evStep(assistantSeq + 5, 'step.started', { model: realModel }, 't1', 'st2'),
  ]
  if (!withInterim) return events
  return [
    ...events,
    ev(assistantSeq + 6, 'message.assistant.completed', {
      messageId: 'a1b',
      content: text('Next I will patch the fallback chain.'),
      toolCalls: [],
      model: realModel,
    }),
    evStep(
      assistantSeq + 7,
      'step.completed',
      {
        model: realModel,
        finishReason: 'stop',
        durationMs: 1,
      },
      't1',
      'st2',
    ),
    evStep(assistantSeq + 8, 'step.started', { model: realModel }, 't1', 'st3'),
  ]
}

const CAIRN_INFO_PROMPT = '请只回答，不要调用任何工具：这个项目是做什么的'
const START_CAIRN_INFO: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(CAIRN_INFO_PROMPT) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_CAIRN_INFO: EventEnvelope[] = [
  ...START_CAIRN_INFO,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const EXPLAIN_LOGIC_PROMPT = '请只回答一句话，不要调用工具：解释一下这段逻辑'
const START_EXPLAIN_LOGIC: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(EXPLAIN_LOGIC_PROMPT) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_EXPLAIN_LOGIC: EventEnvelope[] = [
  ...START_EXPLAIN_LOGIC,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const SUMMARIZE_EN_PROMPT = 'summarize this change'
const START_SUMMARIZE_EN: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(SUMMARIZE_EN_PROMPT) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_SUMMARIZE_EN: EventEnvelope[] = [
  ...START_SUMMARIZE_EN,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

/** 普通键入的编码请求：无 @、技能或委派，但 Agent 仍暴露工具（如 builtin.coder）。 */
const START_PLAIN_CODING: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(PLAIN_CODING_PROMPT) }),
  ev(4, 'turn.started', {}),
]

const TURN_PRELUDE_PLAIN_CODING: EventEnvelope[] = [
  ...START_PLAIN_CODING,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const TURN_PRELUDE_BUILTIN_CODER: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
  ev(4, 'turn.started', {}),
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model }),
]

const TURN_PRELUDE_REAL_GREETING: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
  ev(4, 'turn.started', {}),
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const SHORT_CODING_COMMAND = '继续改'

const START_SHORT_COMMAND: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(SHORT_CODING_COMMAND) }),
  ev(4, 'turn.started', {}),
]

const RUN_PRIOR_TOOLS_THEN_SHORT_COMMAND: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u0', content: text(PLAIN_CODING_PROMPT) }),
  ev(4, 'turn.started', {}),
  ev(5, 'message.assistant.completed', {
    messageId: 'a0',
    content: text('Scanning locale paths.'),
    toolCalls: [{ id: 'tc0', name: 'read_file', input: { path: 'a.ts' } }],
    model: realModel,
  }),
  ...completeToolRound(6, 'tc0'),
  ev(8, 'turn.completed', { durationMs: 1 }),
  ev(9, 'message.user', { messageId: 'u1', content: text(SHORT_CODING_COMMAND) }, 't2'),
  ev(10, 'turn.started', {}, 't2'),
]

const TURN_PRELUDE_RUN_PRIOR_TOOLS_SHORT_COMMAND: EventEnvelope[] = [
  ...RUN_PRIOR_TOOLS_THEN_SHORT_COMMAND,
  ev(11, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(12, 'step.started', { model: realModel }, 't2'),
]

const LONG_REPLY_ONLY_PROMPT =
  '请只回答一句话，总结 Cairn 桌面端的消息流如何区分思考区与正文，不要调用任何工具。'
const START_LONG_REPLY_ONLY: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(LONG_REPLY_ONLY_PROMPT) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_LONG_REPLY_ONLY: EventEnvelope[] = [
  ...START_LONG_REPLY_ONLY,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const ORDINARY_SUMMARY_PROMPT = '请只回答，不要调用任何工具：总结一下这次改动'
const START_ORDINARY_SUMMARY: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(ORDINARY_SUMMARY_PROMPT) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_ORDINARY_SUMMARY: EventEnvelope[] = [
  ...START_ORDINARY_SUMMARY,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const PROJECT_BLURB_PROMPT = '请只回答，不要调用工具：写一段项目说明'
const START_PROJECT_BLURB: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(PROJECT_BLURB_PROMPT) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_PROJECT_BLURB: EventEnvelope[] = [
  ...START_PROJECT_BLURB,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const RUN_PRIOR_TOOLS_THEN_PLAIN_REWRITE: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u0', content: text(PLAIN_CODING_PROMPT) }),
  ev(4, 'turn.started', {}),
  ev(5, 'message.assistant.completed', {
    messageId: 'a0',
    content: text('Scanning locale paths.'),
    toolCalls: [{ id: 'tc0', name: 'read_file', input: { path: 'a.ts' } }],
    model: realModel,
  }),
  ...completeToolRound(6, 'tc0'),
  ev(8, 'turn.completed', { durationMs: 1 }),
  ev(9, 'message.user', { messageId: 'u1', content: text('改下吧') }, 't2'),
  ev(10, 'turn.started', {}, 't2'),
]

const START_PLAIN_REWRITE: EventEnvelope[] = [...RUN_PRIOR_TOOLS_THEN_PLAIN_REWRITE]
const START_NAV_PREVIEW: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', {
    messageId: 'u1',
    content: text(
      '把对话导航预览精简一下，入口在 packages/desktop/src/renderer/ConversationNav.tsx',
    ),
  }),
  ev(4, 'turn.started', {}),
]

const TURN_PRELUDE_PLAIN_REWRITE: EventEnvelope[] = [
  ...START_PLAIN_REWRITE,
  ev(11, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(12, 'step.started', { model: realModel }, 't2'),
]

const TURN_PRELUDE_PLAIN_CODING_IMPLICIT_WORKSPACE: EventEnvelope[] = [
  ...START_PLAIN_CODING_IMPLICIT_WORKSPACE,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const TURN_PRELUDE_NAV_PREVIEW: EventEnvelope[] = [
  ...START_NAV_PREVIEW,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const CODING_QUESTION_ZH = 'packages/app 的测试失败了，帮我修一下'
const START_CODING_QUESTION_ZH: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(CODING_QUESTION_ZH) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_CODING_QUESTION_ZH: EventEnvelope[] = [
  ...START_CODING_QUESTION_ZH,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const CODING_QUESTION_EN = 'how do I fix the failing tests under packages/app'

const REVIEW_CODING_IMPLEMENT = 'implement message folding under packages/desktop'
const REVIEW_CODING_REFACTOR = 'refactor the storage layer in config.yaml'
const REVIEW_CONVERSATIONAL_ZH = '帮我看看这个问题'
const REVIEW_CAIRN_ZH_PLAIN = 'Cairn 是做什么的'
const REVIEW_EXPLAIN_LOGIC_ZH = '解释一下这段逻辑'
const REVIEW_SUMMARIZE_EN_PLAIN = 'summarize this change'
const REVIEW_WHAT_PROJECT_EN = 'what does this project do'
const REVIEW_UI_PLACEMENT_ZH = '这个按钮能不能放到右边？只回答不要调用工具'
const REVIEW_WHY_FLICKER_ZH = '为什么界面会闪一下？只回答，不要调用工具'
const REVIEW_TRANSLATE_BA_ZH = '请只回答：把这段话翻译成英文'
const REVIEW_CHINESE_INTRO_PROMPT = '请用中文介绍一下这个项目的整体设计'
const REVIEW_PARSER_FIX_EN = 'fix this bug in the parser under apps/desktop'
const REVIEW_COLLAPSE_BUTTON_EN = 'add a collapse button in ConversationNav.tsx'

const preludeForPlainPrompt = (prompt: string): EventEnvelope[] => [
  ...startWithPrompt(prompt),
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

function startWithPrompt(prompt: string): EventEnvelope[] {
  return [
    ev(1, 'session.created', {
      projectId: 'p1',
      projectPath: '/w',
      workspacePath: '/w',
      title: 'x',
    }),
    ev(2, 'run.created', {
      agent: { id: 'builtin.coder', version: 1 },
      model: realModel,
      mode: 'interactive',
      limits,
    }),
    ev(3, 'message.user', { messageId: 'u1', content: text(prompt) }),
    ev(4, 'turn.started', {}),
  ]
}
const START_CODING_QUESTION_EN: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(CODING_QUESTION_EN) }),
  ev(4, 'turn.started', {}),
]
const TURN_PRELUDE_CODING_QUESTION_EN: EventEnvelope[] = [
  ...START_CODING_QUESTION_EN,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model: realModel }),
]

const START_CONVERSATIONAL_INFO: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model: realModel,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text('给我讲讲 Cairn 是做什么的') }),
  ev(4, 'turn.started', {}),
]

const ECHO_USER_PROMPT =
  '请原样回复这句话：端到端测试检查流式回复逐字出现，完成后整条消息只显示一次。'
const TURN_PRELUDE_ECHO_FAKE: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text(ECHO_USER_PROMPT) }),
  ev(4, 'turn.started', {}),
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model }),
]

const emptyStore = () =>
  createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    awaitingTurn: {},
    approvals: {},
    changes: {},
    settings: { providers: [] },
    agents: [],
    sendPrompt: vi.fn(),
  })) as unknown as SessionStore

const renderStream = (stream: SessionView) =>
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={emptyStore()}>
        <MessageStream view={stream} onOpenPlan={vi.fn()} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )

describe('classifyStreamingAssistantProse', () => {
  it('treats empty streaming prose as thinking', () => {
    const session = view(TURN_PRELUDE_PLAIN_CODING)
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '   ',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('treats mid-turn English narration as thinking while the turn is running', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the diff.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
    ]).messages
    const base = view([...START])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Still exploring the diff.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    const session = {
      ...base,
      runs: {
        ...base.runs,
        r1: { ...base.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 1 } },
      },
      live: { a2: live },
    } as unknown as SessionView
    expect(
      classifyStreamingAssistantProse(messages, live, session, 'Still exploring the diff.'),
    ).toBe('thinking')
  })

  it('streams the English final reply as answer after planning and a completed tool round', () => {
    const prelude = preludeAfterOneProseToolStepWithSummaryStep(START_PLAIN_CODING_NO_PATH, 5, {
      includeInterimProseAssistant: true,
    })
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'All checks pass; here is the summary.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(
      classifyStreamingAssistantProse(
        messages,
        live,
        session,
        'All checks pass; here is the summary.',
      ),
    ).toBe('answer')
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('streams the final reply as answer after planning and a completed tool round', () => {
    const prelude = preludeAfterOneProseToolStepWithSummaryStep(START_SHORT_COMMAND, 5, {
      includeInterimProseAssistant: true,
    })
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '两个问题都已修复。',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, '两个问题都已修复。')).toBe(
      'answer',
    )
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('treats first-stream English planning as thinking when the user turn suggests tool work', () => {
    const messages = view(START_TOOL_CONTEXT).messages
    const session = view([
      ...START_TOOL_CONTEXT,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
  })

  it('treats first-stream Chinese planning in the content channel as thinking when tool work is likely', () => {
    const messages = view(START_TOOL_CONTEXT).messages
    const session = view([
      ...START_TOOL_CONTEXT,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '我先读一下差异，确认改动范围。',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
  })

  it('keeps first-stream planning in thinking after step.started (runtime order)', () => {
    const messages = view(TURN_PRELUDE_TOOL_CONTEXT).messages
    const session = view([...TURN_PRELUDE_TOOL_CONTEXT])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
  })

  it('keeps first-stream planning in thinking for a plain coding prompt without @ mentions', () => {
    const messages = view(TURN_PRELUDE_PLAIN_CODING).messages
    const session = view([...TURN_PRELUDE_PLAIN_CODING])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
    expect(userTurnHasExplicitInvokeToolCue(messages, 't1', session.runs.r1)).toBe(false)
    expect(userTurnSignalsOngoingToolChain(messages, 't1', session.runs.r1)).toBe(true)
  })

  it('keeps first-stream planning in thinking without @, path, or coding-verb cues', () => {
    const messages = view(TURN_PRELUDE_RUN_PRIOR_TOOLS_PLAIN_NO_PATH).messages
    const session = view([...TURN_PRELUDE_RUN_PRIOR_TOOLS_PLAIN_NO_PATH])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't2',
      text: 'Let me inspect how locale fallbacks are wired.',
      reasoning: '',
      lastDeltaSeq: 13,
      startedAt: 13,
    }
    expect(userTurnSignalsOngoingToolChain(messages, 't2', session.runs.r1)).toBe(false)
    expect(runHadAssistantToolCallsBeforeTurn(messages, 't2', 'r1')).toBe(true)
    expect(userTurnMayLeadToToolSteps(messages, 't2', session.runs.r1, messages, 'r1')).toBe(true)
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
    expect(liveAssistantParts(live, messages, session).answerText).toBe('')
  })

  it('keeps coding first-stream prose in the thinking channel when tool-chain cues are present', () => {
    const session = view(TURN_PRELUDE_PLAIN_CODING)
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Let me inspect the locale files first.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('streams plain review conversational prompts in the body on the first stream', () => {
    for (const prompt of [
      REVIEW_CAIRN_ZH_PLAIN,
      REVIEW_EXPLAIN_LOGIC_ZH,
      REVIEW_CONVERSATIONAL_ZH,
    ]) {
      const session = view(preludeForPlainPrompt(prompt))
      const live = {
        messageId: 'm1',
        runId: 'r1',
        turnId: 't1',
        text: '这是一个面向开发者的本地 Agent 工作台。',
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
    }
  })

  it('streams CJK conversational info in the body on the first stream without phrase prefixes', () => {
    for (const prelude of [TURN_PRELUDE_CAIRN_INFO, TURN_PRELUDE_EXPLAIN_LOGIC]) {
      const session = view([...prelude])
      const turnId = prelude.find((e) => e.type === 'turn.started')?.turnId ?? 't1'
      const live = {
        messageId: 'm1',
        runId: 'r1',
        turnId,
        text: '这是一个面向开发者的本地 Agent 工作台。',
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(
        userTurnOrdinaryBodyReplyTurn(
          session.messages,
          turnId,
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(true)
      expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
      expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
    }
  })

  it('streams ordinary English prompts in the body on the first stream', () => {
    const summarize = view(TURN_PRELUDE_SUMMARIZE_EN)
    const summarizeLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Here is a concise summary of the change.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveStreamingShowsAnswerChannel(summarize.messages, summarizeLive, summarize)).toBe(true)
    expect(liveAssistantParts(summarizeLive, summarize.messages, summarize).answerText).toBe(
      summarizeLive.text,
    )
    for (const { prompt, reply } of [
      {
        prompt: REVIEW_WHAT_PROJECT_EN,
        reply: 'Cairn is a local desktop agent workbench.',
      },
      {
        prompt: REVIEW_SUMMARIZE_EN_PLAIN,
        reply: 'This change tightens locale fallback handling.',
      },
    ]) {
      const session = view(preludeForPlainPrompt(prompt))
      const live = {
        messageId: 'm1',
        runId: 'r1',
        turnId: 't1',
        text: reply,
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
      expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
    }
  })

  it('keeps a short plain command planning in thinking after step.started on a fresh turn', () => {
    const messages = view(TURN_PRELUDE_RUN_PRIOR_TOOLS_SHORT_COMMAND).messages
    const session = view([...TURN_PRELUDE_RUN_PRIOR_TOOLS_SHORT_COMMAND])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't2',
      text: '我先确认上一版改动，再接着修。',
      reasoning: '',
      lastDeltaSeq: 12,
      startedAt: 12,
    }
    expect(userTurnMayLeadToToolSteps(messages, 't2', session.runs.r1, messages, 'r1')).toBe(true)
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
    expect(liveStreamingShowsAnswerChannel(messages, live, session)).toBe(false)
    expect(liveAssistantParts(live, messages, session).answerText).toBe('')
  })

  it('streams an explicit reply-only final in the body while running (real provider)', () => {
    const messages = view(TURN_PRELUDE_LONG_REPLY_ONLY).messages
    const session = view([...TURN_PRELUDE_LONG_REPLY_ONLY])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '思考区展示中途 prose，最终结论文流式出现在正文。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('streams an ordinary summary in the body while running (real provider)', () => {
    const messages = view(TURN_PRELUDE_ORDINARY_SUMMARY).messages
    const session = view([...TURN_PRELUDE_ORDINARY_SUMMARY])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '本轮主要调整了消息流里思考区与正文的展示。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(userTurnSignalsOngoingToolChain(messages, 't1', session.runs.r1)).toBe(false)
    expect(liveStreamingShowsAnswerChannel(messages, live, session)).toBe(true)
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('streams a project blurb in the body while running (real provider)', () => {
    const messages = view(TURN_PRELUDE_PROJECT_BLURB).messages
    const session = view([...TURN_PRELUDE_PROJECT_BLURB])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Cairn 是一个面向开发者的桌面 Agent 工作台。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveStreamingShowsAnswerChannel(messages, live, session)).toBe(true)
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('keeps first-stream planning in thinking on tool-capable runs without keyword cues', () => {
    const rewrite = view(TURN_PRELUDE_PLAIN_REWRITE)
    const rewriteLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't2',
      text: '我先看一下当前改动。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(userTurnSignalsOngoingToolChain(rewrite.messages, 't2', rewrite.runs.r1)).toBe(false)
    expect(runHadAssistantToolCallsBeforeTurn(rewrite.messages, 't2', 'r1')).toBe(true)
    expect(
      classifyStreamingAssistantProse(rewrite.messages, rewriteLive, rewrite, rewriteLive.text),
    ).toBe('thinking')
    expect(liveAssistantParts(rewriteLive, rewrite.messages, rewrite).answerText).toBe('')
    const nav = view(TURN_PRELUDE_NAV_PREVIEW)
    const navLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Let me open the conversation nav component.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(nav.messages, navLive, nav, navLive.text)).toBe(
      'thinking',
    )
    expect(liveAssistantParts(navLive, nav.messages, nav).answerText).toBe('')
    const pathBacked = view(TURN_PRELUDE_PLAIN_CODING)
    const pathLive = { ...navLive, text: 'Let me inspect how locale fallbacks are wired.' }
    expect(
      classifyStreamingAssistantProse(pathBacked.messages, pathLive, pathBacked, pathLive.text),
    ).toBe('thinking')
    expect(liveAssistantParts(pathLive, pathBacked.messages, pathBacked).answerText).toBe('')
    const implicitWorkspace = view(TURN_PRELUDE_PLAIN_CODING_IMPLICIT_WORKSPACE)
    const implicitLive = { ...navLive, text: 'Let me inspect packages/i18n next.' }
    expect(
      classifyStreamingAssistantProse(
        implicitWorkspace.messages,
        implicitLive,
        implicitWorkspace,
        implicitLive.text,
      ),
    ).toBe('thinking')
    const zh = view(TURN_PRELUDE_CODING_QUESTION_ZH)
    const zhLive = { ...navLive, text: '我先跑一下测试确认失败点。' }
    expect(classifyStreamingAssistantProse(zh.messages, zhLive, zh, zhLive.text)).toBe('thinking')
    expect(liveAssistantParts(zhLive, zh.messages, zh).answerText).toBe('')
    const en = view(TURN_PRELUDE_CODING_QUESTION_EN)
    const enLive = { ...navLive, text: 'Let me run the tests first.' }
    expect(classifyStreamingAssistantProse(en.messages, enLive, en, enLive.text)).toBe('thinking')
  })

  it('streams translation and explanation requests in the body on the first stream', () => {
    for (const { prompt, reply } of [
      { prompt: '把这段话翻译成英文', reply: 'Here is a faithful English translation.' },
      {
        prompt: 'explain the folding behavior',
        reply: 'Folding merges adjacent assistant steps for display.',
      },
    ]) {
      const session = view(preludeForPlainPrompt(prompt))
      const live = {
        messageId: 'm1',
        runId: 'r1',
        turnId: 't1',
        text: reply,
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(liveAssistantParts(live, session.messages, session).answerText).toBe(reply)
    }
  })

  it('routes review plain coding and conversational turns through liveAssistantParts on the first stream', () => {
    const codingCases = [
      { prompt: REVIEW_CODING_IMPLEMENT, plan: 'I will inspect the folder layout first.' },
      { prompt: REVIEW_CODING_REFACTOR, plan: 'I will trace the storage module first.' },
      { prompt: REVIEW_PARSER_FIX_EN, plan: 'I will trace the parser failure first.' },
      {
        prompt: REVIEW_COLLAPSE_BUTTON_EN,
        plan: 'I will locate the message list component first.',
      },
    ]
    for (const { prompt, plan } of codingCases) {
      const session = view(preludeForPlainPrompt(prompt))
      const live = {
        messageId: 'm1',
        runId: 'r1',
        turnId: 't1',
        text: plan,
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(liveAssistantParts(live, session.messages, session).answerText).toBe('')
      expect(liveAssistantParts(live, session.messages, session).reasoningText).toContain(plan)
    }
    const conversationalCases = [
      { prompt: REVIEW_CONVERSATIONAL_ZH, reply: '我先从日志里定位异常来源。' },
      { prompt: REVIEW_CAIRN_ZH_PLAIN, reply: 'Cairn 是一个本地 Agent 工作台。' },
      { prompt: REVIEW_EXPLAIN_LOGIC_ZH, reply: '这段逻辑会先合并流式增量，再按类型折叠展示。' },
      { prompt: REVIEW_UI_PLACEMENT_ZH, reply: '可以，把按钮移到标题栏右侧更顺手。' },
      {
        prompt: REVIEW_CHINESE_INTRO_PROMPT,
        reply: '这个项目负责在桌面端展示编码 Agent 的会话与工具活动。',
      },
      { prompt: REVIEW_WHY_FLICKER_ZH, reply: '界面闪一下通常与列表重排或焦点切换有关。' },
      { prompt: REVIEW_TRANSLATE_BA_ZH, reply: 'Here is a faithful English translation.' },
    ]
    for (const { prompt, reply } of conversationalCases) {
      const session = view(preludeForPlainPrompt(prompt))
      const live = {
        messageId: 'm1',
        runId: 'r1',
        turnId: 't1',
        text: reply,
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(liveAssistantParts(live, session.messages, session).answerText).toBe(reply)
    }
  })

  describe('PR 497 review scenarios via liveAssistantParts (step.started before deltas)', () => {
    const turnPreludePlainCodingNoPath: EventEnvelope[] = [
      ...START_PLAIN_CODING_NO_PATH,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
      evStep(6, 'step.started', { model: realModel }),
    ]

    const turnPreludeShortCommandFresh: EventEnvelope[] = [
      ...START_SHORT_COMMAND,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
      evStep(6, 'step.started', { model: realModel }),
    ]

    it('keeps first-stream planning in thinking for plain coding requests without @ or path', () => {
      for (const prelude of [turnPreludePlainCodingNoPath, turnPreludeShortCommandFresh]) {
        const session = view([...prelude])
        const turnId = prelude.find((e) => e.type === 'turn.started')?.turnId ?? 't1'
        const live = {
          messageId: 'm1',
          runId: 'r1',
          turnId,
          text: 'Let me inspect how locale fallbacks are wired.',
          reasoning: '',
          lastDeltaSeq: 7,
          startedAt: 7,
        }
        expect(
          userTurnOrdinaryBodyReplyTurn(
            session.messages,
            turnId,
            session.runs.r1,
            session.messages,
            'r1',
          ),
        ).toBe(false)
        expect(
          userTurnFirstStreamProsePrefersThinking(
            session.messages,
            turnId,
            session.runs.r1,
            session.messages,
            'r1',
          ),
        ).toBe(true)
        expect(liveAssistantParts(live, session.messages, session).answerText).toBe('')
      }
      const folding = view(preludeForPlainPrompt('implement message folding'))
      const foldingLive = {
        messageId: 'm1',
        runId: 'r1',
        turnId: 't1',
        text: 'I will inspect the message stream layout first.',
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(liveAssistantParts(foldingLive, folding.messages, folding).answerText).toBe('')
    })

    it('streams ordinary informational first-stream prose in the body on a tool-capable agent', () => {
      for (const { prompt, reply } of [
        {
          prompt: REVIEW_SUMMARIZE_EN_PLAIN,
          reply: 'This change tightens locale fallback handling.',
        },
        { prompt: REVIEW_WHAT_PROJECT_EN, reply: 'Cairn is a local desktop agent workbench.' },
        { prompt: REVIEW_CAIRN_ZH_PLAIN, reply: 'Cairn 是一个本地 Agent 工作台。' },
        { prompt: '把这段话翻译成英文', reply: 'Here is a faithful English translation.' },
        {
          prompt: 'explain the folding behavior',
          reply: 'Folding groups assistant steps into activity groups.',
        },
        { prompt: '你好', reply: '你好！有什么可以帮你的？' },
        { prompt: 'hello', reply: 'Hello! How can I help?' },
      ]) {
        const session = view(preludeForPlainPrompt(prompt))
        const live = {
          messageId: 'm1',
          runId: 'r1',
          turnId: 't1',
          text: reply,
          reasoning: '',
          lastDeltaSeq: 7,
          startedAt: 7,
        }
        expect(liveAssistantParts(live, session.messages, session).answerText).toBe(reply)
      }
    })

    it('after one prose-and-tools step streams follow-on planning in thinking and finals in the body once the next step has started', () => {
      const assertPostToolTurn = (
        start: EventEnvelope[],
        turnId: string,
        planningText: string,
        finalText: string,
        assistantSeq: number,
      ) => {
        const afterTools = preludeAfterOneProseToolStepWithSummaryStep(start, assistantSeq)
        const planningSession = view(afterTools)
        const planningLive = {
          messageId: 'a-plan',
          runId: 'r1',
          turnId,
          text: planningText,
          reasoning: '',
          lastDeltaSeq: assistantSeq + 2,
          startedAt: assistantSeq + 2,
        }
        expect(
          liveAssistantParts(planningLive, planningSession.messages, planningSession).answerText,
        ).toBe('')
        const finalSession = view(
          preludeAfterOneProseToolStepWithSummaryStep(start, assistantSeq, {
            includeInterimProseAssistant: true,
          }),
        )
        const finalLive = {
          messageId: 'a-final',
          runId: 'r1',
          turnId,
          text: finalText,
          reasoning: '',
          lastDeltaSeq: assistantSeq + 9,
          startedAt: assistantSeq + 9,
        }
        expect(liveAssistantParts(finalLive, finalSession.messages, finalSession).answerText).toBe(
          finalText,
        )
      }

      assertPostToolTurn(
        START_PLAIN_CODING,
        't1',
        'Next I will patch the fallback chain.',
        'Locale fallbacks now match the approved chain.',
        5,
      )
      assertPostToolTurn(
        START_PLAIN_CODING_NO_PATH,
        't1',
        'Next I will adjust the fallback chain.',
        'All locale fallbacks are aligned.',
        5,
      )
      const rewriteAfterTools = [
        ...START_PLAIN_REWRITE,
        evStep(11, 'step.started', { model: realModel }, 't2'),
        ev(
          12,
          'message.assistant.completed',
          {
            messageId: 'a1',
            content: text('Let me inspect the locale paths first.'),
            toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
            model: realModel,
          },
          't2',
        ),
        ...completeToolRound(13, 'tc1', 't2'),
        evStep(
          15,
          'step.completed',
          { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
          't2',
          'st1',
        ),
        evStep(16, 'step.started', { model: realModel }, 't2', 'st2'),
      ]
      const rewritePlanning = view(rewriteAfterTools)
      expect(
        liveAssistantParts(
          {
            messageId: 'a-plan',
            runId: 'r1',
            turnId: 't2',
            text: '我先核对上下文，再接着改。',
            reasoning: '',
            lastDeltaSeq: 17,
            startedAt: 17,
          },
          rewritePlanning.messages,
          rewritePlanning,
        ).answerText,
      ).toBe('')
      const rewriteFinalPrelude = [
        ...rewriteAfterTools,
        ev(
          17,
          'message.assistant.completed',
          {
            messageId: 'a1b',
            content: text('Next I will patch the fallback chain.'),
            toolCalls: [],
            model: realModel,
          },
          't2',
        ),
        evStep(
          18,
          'step.completed',
          { model: realModel, finishReason: 'stop', durationMs: 1 },
          't2',
          'st2',
        ),
        evStep(19, 'step.started', { model: realModel }, 't2', 'st3'),
      ]
      const rewriteFinalLive = {
        messageId: 'a-final',
        runId: 'r1',
        turnId: 't2',
        text: '改动已按你的意思调整好了。',
        reasoning: '',
        lastDeltaSeq: 20,
        startedAt: 20,
      }
      const rewriteFinal = view(rewriteFinalPrelude)
      expect(
        classifyStreamingAssistantProse(
          rewriteFinal.messages,
          rewriteFinalLive,
          rewriteFinal,
          rewriteFinalLive.text,
        ),
      ).toBe('answer')
      expect(
        liveAssistantParts(rewriteFinalLive, rewriteFinal.messages, rewriteFinal).answerText,
      ).toBe(rewriteFinalLive.text)
    })

    it('after a tool-only step streams follow-on planning in thinking and finals in the body once the next step has started', () => {
      const toolOnlyPrelude = (start: EventEnvelope[], assistantSeq: number, turnId = 't1') => [
        ...start,
        evStep(assistantSeq, 'step.started', { model: realModel }, turnId),
        ev(assistantSeq + 1, 'message.assistant.completed', {
          messageId: 'a1',
          content: [],
          toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
          model: realModel,
        }),
        ...completeToolRound(assistantSeq + 2),
        evStep(
          assistantSeq + 4,
          'step.completed',
          { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
          turnId,
          'st1',
        ),
        evStep(assistantSeq + 5, 'step.started', { model: realModel }, turnId, 'st2'),
      ]

      for (const { start, turnId, seq } of [{ start: START_PLAIN_CODING, turnId: 't1', seq: 5 }]) {
        const planningSession = view(toolOnlyPrelude(start, seq, turnId))
        const planningLive = {
          messageId: 'a2',
          runId: 'r1',
          turnId,
          text: 'Found locales at packages/i18n/locales; checking fallbacks next.',
          reasoning: '',
          lastDeltaSeq: seq + 6,
          startedAt: seq + 6,
        }
        expect(
          liveAssistantParts(planningLive, planningSession.messages, planningSession).answerText,
        ).toBe('')
        const finalSession = view([
          ...toolOnlyPrelude(start, seq, turnId),
          ev(seq + 6, 'message.assistant.completed', {
            messageId: 'a1b',
            content: text('Interim scan complete.'),
            toolCalls: [],
            model: realModel,
          }),
          evStep(
            seq + 7,
            'step.completed',
            { model: realModel, finishReason: 'stop', durationMs: 1 },
            turnId,
            'st2',
          ),
          evStep(seq + 8, 'step.started', { model: realModel }, turnId, 'st3'),
        ])
        const finalLive = {
          messageId: 'a3',
          runId: 'r1',
          turnId,
          text: '改动已应用到 packages/i18n/locales。',
          reasoning: '',
          lastDeltaSeq: seq + 9,
          startedAt: seq + 9,
        }
        expect(liveAssistantParts(finalLive, finalSession.messages, finalSession).answerText).toBe(
          finalLive.text,
        )
      }

      const rewriteToolOnly = [
        ...START_PLAIN_REWRITE,
        evStep(11, 'step.started', { model: realModel }, 't2'),
        ev(
          12,
          'message.assistant.completed',
          {
            messageId: 'a1',
            content: [],
            toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
            model: realModel,
          },
          't2',
        ),
        ...completeToolRound(13, 'tc1', 't2'),
        evStep(
          15,
          'step.completed',
          { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
          't2',
          'st1',
        ),
        evStep(16, 'step.started', { model: realModel }, 't2', 'st2'),
      ]
      expect(
        liveAssistantParts(
          {
            messageId: 'a2',
            runId: 'r1',
            turnId: 't2',
            text: '我先对一下 diff，再继续改。',
            reasoning: '',
            lastDeltaSeq: 17,
            startedAt: 17,
          },
          view(rewriteToolOnly).messages,
          view(rewriteToolOnly),
        ).answerText,
      ).toBe('')
    })
  })

  it('keeps first-stream planning in thinking for review plain coding prompts without @ or path', () => {
    const rewrite = view(TURN_PRELUDE_PLAIN_REWRITE)
    const rewriteLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't2',
      text: '我先确认上下文后再改。',
      reasoning: '',
      lastDeltaSeq: 12,
      startedAt: 12,
    }
    expect(liveAssistantParts(rewriteLive, rewrite.messages, rewrite).answerText).toBe('')
    expect(liveAssistantParts(rewriteLive, rewrite.messages, rewrite).reasoningText).toContain(
      rewriteLive.text,
    )
    const continued = view(TURN_PRELUDE_RUN_PRIOR_TOOLS_SHORT_COMMAND)
    const continuedLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't2',
      text: '我先对一下上一步的 diff。',
      reasoning: '',
      lastDeltaSeq: 12,
      startedAt: 12,
    }
    expect(liveAssistantParts(continuedLive, continued.messages, continued).answerText).toBe('')
    const nav = view(TURN_PRELUDE_NAV_PREVIEW)
    const navPlanLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '我先打开 ConversationNav 相关文件。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(navPlanLive, nav.messages, nav).answerText).toBe('')
    const navLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Let me read ConversationNav.tsx first.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(navLive, nav.messages, nav).answerText).toBe('')
  })

  it('streams Cairn mixed-script info prompts in the body on the first stream', () => {
    const session = view(preludeForPlainPrompt('请用中文介绍一下：Cairn 是做什么的'))
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Cairn 是一个面向开发者的桌面 Agent 工作台。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
  })

  it('streams the final reply in the body after tools when the user turn has no coding cues', () => {
    const prelude = [
      ...START_CONVERSATIONAL_INFO,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'README.md' } }],
        model: realModel,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model: realModel }, 't1', 'st2'),
    ]
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '这个项目帮助你在本地运行编码 Agent。',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
  })

  it('streams the final reply in the body after one prose-and-tools step once the next step has started', () => {
    const prelude = preludeAfterOneProseToolStepWithSummaryStep(START_CONVERSATIONAL_INFO, 5)
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('streams the final reply in the body after a single prose-and-tools step on a coding turn', () => {
    const prelude = preludeAfterOneProseToolStepWithSummaryStep(START_PLAIN_CODING_NO_PATH, 5, {
      includeInterimProseAssistant: true,
    })
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(userTurnSignalsOngoingToolChain(messages, 't1', session.runs.r1)).toBe(false)
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('streams the final reply in the body after one prose-and-tools step when the user turn cites paths', () => {
    const prelude = preludeAfterOneProseToolStepWithSummaryStep(START_PLAIN_CODING, 5, {
      includeInterimProseAssistant: true,
    })
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '改动已应用到 packages/i18n/locales。',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('streams the final reply in the body after a tool-only chain on a path-backed coding turn', () => {
    const prelude = [
      ...START_PLAIN_CODING,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        {
          model: realModel,
          finishReason: 'tool_calls',
          durationMs: 1,
        },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model: realModel }, 't1', 'st2'),
      ev(11, 'message.assistant.completed', {
        messageId: 'a1b',
        content: text('Found locales at packages/i18n/locales.'),
        toolCalls: [],
        model: realModel,
      }),
      evStep(
        12,
        'step.completed',
        { model: realModel, finishReason: 'stop', durationMs: 1 },
        't1',
        'st2',
      ),
      evStep(13, 'step.started', { model: realModel }, 't1', 'st3'),
    ]
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '改动已应用到 packages/i18n/locales。',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('keeps follow-on planning in thinking after prose and tools on a coding turn', () => {
    const prelude = [
      ...START_PLAIN_CODING,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        {
          model: realModel,
          finishReason: 'tool_calls',
          durationMs: 1,
        },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model: realModel }, 't1', 'st2'),
    ]
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Next I will patch the fallback chain.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
    expect(liveStreamingShowsAnswerChannel(messages, live, session)).toBe(false)
    expect(liveAssistantParts(live, messages, session).answerText).toBe('')
  })

  it('keeps interim planning in the thinking region while a tool round is still open after prose', () => {
    const messages = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ev(6, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
    ]).messages
    const session = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ev(6, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Next I will patch the fallback chain.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
    expect(liveAssistantParts(live, messages, session).answerText).toBe('')
  })

  it('keeps follow-on planning in thinking while a tool round is still open', () => {
    const messages = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ev(6, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
    ]).messages
    const session = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ev(6, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Next I will patch the fallback chain.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
  })

  it('keeps follow-on planning in thinking after a completed tool-only prior step', () => {
    const prelude = [
      ...START_PLAIN_CODING,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(7),
    ]
    const messages = view(prelude).messages
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Found locales at packages/i18n/locales.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
    expect(liveStreamingShowsAnswerChannel(messages, live, session)).toBe(false)
    expect(liveAssistantParts(live, messages, session).answerText).toBe('')
  })

  it('streams verbatim echo replies in the body without a fake-provider shortcut', () => {
    const messages = view(TURN_PRELUDE_ECHO_FAKE).messages
    const session = view([...TURN_PRELUDE_ECHO_FAKE])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '端到端测试检查流式回复逐字出现，完成后整条消息只显示一次。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(agentExposesModelTools(session, 'r1')).toBe(true)
    expect(userTurnRequestsVerbatimEcho(messages, 't1')).toBe(true)
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
  })

  it('streams a greeting in the body on fake and real providers via casual-opener cue', () => {
    const fakeSession = view(TURN_PRELUDE_BUILTIN_CODER)
    const fakeLive = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '你好！有什么可以帮你的？',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(
      classifyStreamingAssistantProse(fakeSession.messages, fakeLive, fakeSession, fakeLive.text),
    ).toBe('answer')
  })

  it('streams a greeting in the body with a real provider on the first assistant stream', () => {
    const messages = view(TURN_PRELUDE_REAL_GREETING).messages
    const session = view([...TURN_PRELUDE_REAL_GREETING])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '你好！有什么可以帮你的？',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
    expect(liveAssistantParts(live, messages, session).answerText).toBe(live.text)
  })

  it('detects builtin agent tool exposure from the session run', () => {
    const withCoder = view(TURN_PRELUDE_BUILTIN_CODER)
    expect(agentExposesModelTools(withCoder, 'r1')).toBe(true)
  })

  it('defaults to tools exposed when the run has no agent ref', () => {
    const session = view(TURN_PRELUDE_BUILTIN_CODER)
    const withoutAgent = {
      ...session,
      runs: { ...session.runs, r1: { ...session.runs.r1!, agent: undefined } },
    } as unknown as SessionView
    expect(agentExposesModelTools(withoutAgent, 'r1')).toBe(true)
  })

  it('defaults to tools exposed for custom agents absent from the builtin catalog', () => {
    expect(agentExposesModelTools(view(START), 'r1')).toBe(true)
  })

  it('treats missing user messages as explicit invoke-tool context', () => {
    expect(userTurnHasExplicitInvokeToolCue([], 't1', view(START).runs.r1)).toBe(true)
  })

  it('treats tool-capable agents as able to use tools on plain typed turns', () => {
    const plain = view(START_PLAIN_CODING)
    expect(userTurnHasExplicitInvokeToolCue(plain.messages, 't1', plain.runs.r1)).toBe(false)
    expect(userTurnSuggestsToolWork(plain.messages, 't1', plain.runs.r1)).toBe(true)
    const mention = view(START_TOOL_CONTEXT)
    expect(userTurnHasExplicitInvokeToolCue(mention.messages, 't1', mention.runs.r1)).toBe(true)
    expect(userTurnSuggestsToolWork(mention.messages, 't1', mention.runs.r1)).toBe(true)
  })

  it('treats unattended runs as likely to use tools', () => {
    const session = view(START)
    const run = { ...session.runs.r1!, mode: 'unattended' as const }
    expect(userTurnSuggestsToolWork(session.messages, 't1', run)).toBe(true)
  })

  it('assumes tool work when the user message for the turn is missing', () => {
    expect(userTurnSuggestsToolWork([], 't1', view(START).runs.r1)).toBe(true)
  })

  it('does not suggest tool work when the run exposes no tools and the user gave no invoke cue', () => {
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    try {
      const session = view(START_PLAIN_CODING)
      expect(userTurnSuggestsToolWork(session.messages, 't1', session.runs.r1)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('aliases coding work cues to ongoing tool-chain signals', () => {
    const withPath = view(START_PLAIN_CODING)
    expect(userTurnHasCodingWorkCue(withPath.messages, 't1', withPath.runs.r1)).toBe(true)
    expect(userTurnSignalsOngoingToolChain(withPath.messages, 't1', withPath.runs.r1)).toBe(true)
  })

  it('keeps parallel reasoning and content channels when both streams differ', () => {
    const session = view(TURN_PRELUDE_CAIRN_INFO)
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Final body text for the user.',
      reasoning: 'Separate reasoning channel',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    const parts = liveAssistantParts(live, session.messages, session)
    expect(parts.reasoningText).toContain('Separate reasoning channel')
    expect(parts.answerText).toBe('Final body text for the user.')
  })

  it('streams post-tool prose in the body when the run exposes no tools', () => {
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelTools').mockReturnValue(false)
    try {
      const session = view([
        ...START_CONVERSATIONAL_INFO,
        ev(5, 'message.assistant.completed', {
          messageId: 'a1',
          content: [],
          toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'README.md' } }],
          model: realModel,
        }),
        ...completeToolRound(6),
      ])
      const live = {
        messageId: 'a2',
        runId: 'r1',
        turnId: 't1',
        text: 'Cairn 帮助你在本地项目里运行编码 Agent。',
        reasoning: '',
        lastDeltaSeq: 8,
        startedAt: 8,
      }
      expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
      expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
        'answer',
      )
    } finally {
      spy.mockRestore()
    }
  })

  it('routes first-stream prose to the body when the run exposes no tools', () => {
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelTools').mockReturnValue(false)
    try {
      const session = view(TURN_PRELUDE_CAIRN_INFO)
      const live = {
        messageId: 'm1',
        runId: 'r1',
        turnId: 't1',
        text: 'Cairn is a local desktop workbench.',
        reasoning: '',
        lastDeltaSeq: 7,
        startedAt: 7,
      }
      expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
      expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
        'answer',
      )
    } finally {
      spy.mockRestore()
    }
  })

  it('streams as answer after prose-only follow-up once an earlier tool round completed', () => {
    const prelude = [
      ...START_PLAIN_CODING,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Inspecting locale paths.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model: realModel }, 't1', 'st2'),
      ev(11, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Applying the locale patch.'),
        toolCalls: [],
        model: realModel,
      }),
      evStep(
        12,
        'step.completed',
        { model: realModel, finishReason: 'stop', durationMs: 1 },
        't1',
        'st2',
      ),
      evStep(13, 'step.started', { model: realModel }, 't1', 'st3'),
    ]
    const session = view(prelude)
    const live = {
      messageId: 'a3',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale paths are aligned with the chain.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('streams as answer after two prose-and-tools assistant steps in the same turn', () => {
    const prelude = [
      ...START_PLAIN_CODING,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('First pass on locale paths.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model: realModel }, 't1', 'st2'),
      ev(11, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Applying the locale patch.'),
        toolCalls: [{ id: 'tc2', name: 'write_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(12, 'tc2'),
      evStep(
        14,
        'step.completed',
        { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st2',
      ),
      ev(15, 'message.assistant.completed', {
        messageId: 'a2b',
        content: text('Summarizing the patch before I answer.'),
        toolCalls: [],
        model: realModel,
      }),
      evStep(
        16,
        'step.completed',
        { model: realModel, finishReason: 'stop', durationMs: 1 },
        't1',
        'st2',
      ),
      evStep(17, 'step.started', { model: realModel }, 't1', 'st3'),
    ]
    const session = view(prelude)
    const live = {
      messageId: 'a3',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale paths are aligned with the chain.',
      reasoning: '',
      lastDeltaSeq: 18,
      startedAt: 18,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('honors reply-only user constraints on the final stream after prose and tools', () => {
    const session = view([
      ...START_LONG_REPLY_ONLY,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('我先读一下相关实现。'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(6),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '思考区展示中途 prose，最终结论文流式出现在正文。',
      reasoning: '',
      lastDeltaSeq: 8,
      startedAt: 8,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('does not treat generic questions as workspace path references', () => {
    const session = view(TURN_PRELUDE_CAIRN_INFO)
    expect(userTextReferencesWorkspace(session.messages, 't1')).toBe(false)
  })

  it('reports no prior assistant tool use on a fresh conversational turn', () => {
    const session = view(TURN_PRELUDE_CAIRN_INFO)
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't1', 'r1')).toBe(false)
  })

  it('detects config extensions in user text as workspace cues', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model: realModel,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('check settings in config.yaml') }),
      ev(4, 'turn.started', {}),
    ])
    expect(userTextReferencesWorkspace(session.messages, 't1')).toBe(true)
  })

  it('groups echo, reply-only, and greeting cues under user body constraints', () => {
    const echo = view(TURN_PRELUDE_ECHO_FAKE)
    const greeting = view(TURN_PRELUDE_REAL_GREETING)
    const replyOnly = view(START_LONG_REPLY_ONLY)
    expect(userTurnStreamsBodyByUserConstraint(echo.messages, 't1')).toBe(true)
    expect(userTurnStreamsBodyByUserConstraint(greeting.messages, 't1')).toBe(true)
    expect(userTurnStreamsBodyByUserConstraint(replyOnly.messages, 't1')).toBe(true)
    expect(userTurnStreamsBodyByUserConstraint(view(TURN_PRELUDE_CAIRN_INFO).messages, 't1')).toBe(
      true,
    )
  })

  it('strips reasoning prefixes from overlapping streaming content', () => {
    const session = view(TURN_PRELUDE_REAL_GREETING)
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Prefix text that continues in content.',
      reasoning: 'Prefix text',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    const parts = liveAssistantParts(live, session.messages, session)
    expect(parts.reasoningText).toContain('Prefix text')
    expect(parts.answerText).toBe('that continues in content.')
  })

  it('classifies prose as answer once the turn has completed', () => {
    const session = view([...START_CAIRN_INFO, ev(5, 'turn.completed', { durationMs: 1 })])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Final after the turn ended.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('detects assistant tool history across turns when the target turn id is missing', () => {
    const session = view(TURN_PRELUDE_RUN_PRIOR_TOOLS_PLAIN_NO_PATH)
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, undefined, 'r1')).toBe(true)
  })

  it('treats prior-run tool history as a signal for the next plain turn', () => {
    const session = view(TURN_PRELUDE_RUN_PRIOR_TOOLS_PLAIN_NO_PATH)
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't2', session.runs.r1, session.messages, 'r1'),
    ).toBe(true)
    expect(userTurnSignalsOngoingToolChain(session.messages, 't2', session.runs.r1)).toBe(false)
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't2', 'r1')).toBe(true)
  })

  it('does not promote live prose when the completed round had no assistant tool calls', () => {
    const session = view([
      ...START_CAIRN_INFO,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Drafting without tools.'),
        toolCalls: [],
        model: realModel,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'More drafting.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('does not promote live prose when no prior assistant on the turn invoked tools', () => {
    const session = view([
      ...START_PLAIN_CODING,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Drafting without tools.'),
        toolCalls: [],
        model: realModel,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'More drafting.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('does not promote streaming prose to the body after a prose-only prior assistant step', () => {
    const session = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Mid-turn narration without tools yet.'),
        toolCalls: [],
        model: realModel,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Still narrating.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('promotes streaming finals through liveAssistantParts after one prose-and-tools step', () => {
    const prelude = preludeAfterOneProseToolStepWithSummaryStep(START_PLAIN_CODING, 5, {
      includeInterimProseAssistant: true,
    })
    const session = view(prelude)
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Final wording after interim planning.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
  })

  it('does not promote follow-on prose to the body after a completed tool-only step on a coding turn', () => {
    const session = view([
      ...START_PLAIN_CODING,
      evStep(5, 'step.started', { model: realModel }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model: realModel, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model: realModel }, 't1', 'st2'),
      ev(11, 'tool.requested', { toolCallId: 'tc2', name: 'read_file', input: { path: 'b.ts' } }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Found locales at packages/i18n/locales.',
      reasoning: '',
      lastDeltaSeq: 12,
      startedAt: 12,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe('')
  })

  it('keeps follow-on prose in thinking after a prose-only prior assistant step', () => {
    const messages = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Here is what I found so far.'),
        toolCalls: [],
        model: realModel,
      }),
    ]).messages
    const session = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Here is what I found so far.'),
        toolCalls: [],
        model: realModel,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Next I will patch the fallback chain.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
  })

  it('streams post-tool prose in the body when the user turn is a casual opener', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the diff first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(6),
    ]).messages
    const session = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the diff first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(6),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Still summarizing the changes for you.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(userTurnIsCasualOpener(messages, 't1')).toBe(true)
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('answer')
  })

  it('separates ordinary body reply turns from tool-shaped coding turns structurally', () => {
    expect(userTurnOrdinaryBodyReplyTurn([], undefined, undefined, [], 'r1')).toBe(false)
    const plainInfo = view(preludeForPlainPrompt('Cairn 是做什么的'))
    expect(
      userTurnOrdinaryBodyReplyTurn(
        plainInfo.messages,
        't1',
        plainInfo.runs.r1,
        plainInfo.messages,
        'r1',
      ),
    ).toBe(true)
    const cairn = view(TURN_PRELUDE_CAIRN_INFO)
    expect(
      userTurnOrdinaryBodyReplyTurn(cairn.messages, 't1', cairn.runs.r1, cairn.messages, 'r1'),
    ).toBe(true)
    expect(
      userTurnFirstStreamProsePrefersThinking(
        cairn.messages,
        't1',
        cairn.runs.r1,
        cairn.messages,
        'r1',
      ),
    ).toBe(false)
    const rewrite = view(TURN_PRELUDE_PLAIN_REWRITE)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        rewrite.messages,
        't2',
        rewrite.runs.r1,
        rewrite.messages,
        'r1',
      ),
    ).toBe(false)
    expect(
      userTurnFirstStreamProsePrefersThinking(
        rewrite.messages,
        't2',
        rewrite.runs.r1,
        rewrite.messages,
        'r1',
      ),
    ).toBe(true)
    const nav = view(TURN_PRELUDE_NAV_PREVIEW)
    expect(userTurnOrdinaryBodyReplyTurn(nav.messages, 't1', nav.runs.r1, nav.messages, 'r1')).toBe(
      false,
    )
    const codingEn = view(TURN_PRELUDE_CODING_QUESTION_EN)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        codingEn.messages,
        't1',
        codingEn.runs.r1,
        codingEn.messages,
        'r1',
      ),
    ).toBe(false)
    const greeting = view(TURN_PRELUDE_REAL_GREETING)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        greeting.messages,
        't1',
        greeting.runs.r1,
        greeting.messages,
        'r1',
      ),
    ).toBe(true)
    expect(
      userTurnMayLeadToToolSteps(
        greeting.messages,
        't1',
        greeting.runs.r1,
        greeting.messages,
        'r1',
      ),
    ).toBe(false)
    expect(
      userTurnFirstStreamProsePrefersThinking(
        greeting.messages,
        't1',
        greeting.runs.r1,
        greeting.messages,
        'r1',
      ),
    ).toBe(false)
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelToolsForRun').mockReturnValue(false)
    try {
      expect(
        userTurnMayLeadToToolSteps(cairn.messages, 't1', cairn.runs.r1, cairn.messages, 'r1'),
      ).toBe(false)
      expect(
        userTurnFirstStreamProsePrefersThinking(
          cairn.messages,
          't1',
          cairn.runs.r1,
          cairn.messages,
          'r1',
        ),
      ).toBe(false)
    } finally {
      spy.mockRestore()
    }
    const priorTools = view(TURN_PRELUDE_RUN_PRIOR_TOOLS_PLAIN_NO_PATH)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        priorTools.messages,
        't2',
        priorTools.runs.r1,
        priorTools.messages,
        'r1',
      ),
    ).toBe(false)
    const toolContext = view(TURN_PRELUDE_TOOL_CONTEXT)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        toolContext.messages,
        't1',
        toolContext.runs.r1,
        toolContext.messages,
        'r1',
      ),
    ).toBe(false)
    const summary = view(TURN_PRELUDE_ORDINARY_SUMMARY)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        summary.messages,
        't1',
        summary.runs.r1,
        summary.messages,
        'r1',
      ),
    ).toBe(true)
    const pathPrompt = view(TURN_PRELUDE_PLAIN_CODING)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        pathPrompt.messages,
        't1',
        pathPrompt.runs.r1,
        pathPrompt.messages,
        'r1',
      ),
    ).toBe(false)
    const unattended = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model: realModel,
        mode: 'unattended',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text(CAIRN_INFO_PROMPT) }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnMayLeadToToolSteps(
        unattended.messages,
        't1',
        unattended.runs.r1,
        unattended.messages,
        'r1',
      ),
    ).toBe(true)
    expect(userTurnSuggestsToolWork(cairn.messages, 't1', cairn.runs.r1)).toBe(true)
    expect(userTurnHasCodingWorkCue(toolContext.messages, 't1', toolContext.runs.r1)).toBe(true)
    const noAgentSpy = vi
      .spyOn(agentToolExposure, 'agentExposesModelToolsForRun')
      .mockReturnValue(false)
    expect(userTurnSuggestsToolWork(cairn.messages, 't1', cairn.runs.r1)).toBe(false)
    noAgentSpy.mockRestore()
    const noUser = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model: realModel,
        mode: 'interactive',
        limits,
      }),
    ])
    expect(userTurnHasExplicitInvokeToolCue(noUser.messages, 't1', noUser.runs.r1)).toBe(true)
    expect(userTurnRequestsReplyOnly(noUser.messages, 't1')).toBe(false)
    expect(userTurnRequestsVerbatimEcho(noUser.messages, 't1')).toBe(false)
  })

  it('detects reply-only and workspace cues on the user turn', () => {
    const long = view(START_LONG_REPLY_ONLY)
    expect(userTurnRequestsReplyOnly(long.messages, 't1')).toBe(true)
    expect(userTurnIsCasualOpener(long.messages, 't1')).toBe(false)
    expect(userTextReferencesWorkspace(long.messages, 't1')).toBe(false)
    const plain = view(START_PLAIN_CODING)
    expect(userTextReferencesWorkspace(plain.messages, 't1')).toBe(true)
    const greeting = view(TURN_PRELUDE_REAL_GREETING)
    expect(userTurnIsCasualOpener(greeting.messages, 't1')).toBe(true)
    expect(userTurnRequestsReplyOnly(greeting.messages, 't1')).toBe(false)
    const englishReplyOnly = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model: realModel,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text('Answer in one sentence; do not use tools.'),
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(userTurnRequestsReplyOnly(englishReplyOnly.messages, 't1')).toBe(true)
    const tsCue = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model: realModel,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('fix auth.ts') }),
      ev(4, 'turn.started', {}),
    ])
    expect(userTextReferencesWorkspace(tsCue.messages, 't1')).toBe(true)
    const rewrite = view(START_PLAIN_REWRITE)
    expect(userTurnSignalsOngoingToolChain(rewrite.messages, 't2', rewrite.runs.r1)).toBe(false)
    expect(
      userTurnMayLeadToToolSteps(rewrite.messages, 't2', rewrite.runs.r1, rewrite.messages, 'r1'),
    ).toBe(true)
    expect(
      userTurnSignalsOngoingToolChain(
        view(TURN_PRELUDE_CODING_QUESTION_EN).messages,
        't1',
        view(START).runs.r1,
      ),
    ).toBe(true)
    expect(userTurnRequestsVerbatimEcho(view(TURN_PRELUDE_ECHO_FAKE).messages, 't1')).toBe(true)
  })

  it('routes first-stream prose to thinking when a tool was already requested on the turn', () => {
    const session = reduceSessionEvents(view(TURN_PRELUDE_PLAIN_CODING), [
      ev(8, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Reading the file.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 20,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('streams a follow-on planning message in the thinking region while tools are open (UI)', () => {
    const stream = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
      ev(6, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      evStep(8, 'step.started', { model: realModel }),
    ])
    const live = reduceSessionEvents(stream, [
      evStep(9, 'message.assistant.delta', {
        messageId: 'a2',
        text: 'Found locales at packages/i18n/locales.',
      }),
    ])
    renderStream(live)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Found locales/)).toBeTruthy()
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeNull()
  })
})

describe('liveAssistantParts', () => {
  it('treats identical reasoning and content as a parallel channel without duplicating body text', () => {
    const session = view(TURN_PRELUDE_CAIRN_INFO)
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Overlap duplicate.',
      reasoning: 'Overlap duplicate.',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe('')
  })

  it('leaves content-channel text untouched when no session view is provided', () => {
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Plain stream without a view.',
      reasoning: '',
      lastDeltaSeq: 1,
      startedAt: 1,
    }
    expect(liveAssistantParts(live, [])).toEqual({
      answerText: live.text,
      reasoningText: '',
    })
  })

  it('folds plain-request planning into reasoning while streaming', () => {
    const messages = view(TURN_PRELUDE_PLAIN_CODING).messages
    const session = view([...TURN_PRELUDE_PLAIN_CODING])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '',
      reasoningText: 'Now P1-6. Let me read the checkpoint chain.',
    })
  })

  it('keeps the final reply in the answer channel after a completed tool round', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the diff.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(6),
    ]).messages
    const session = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the diff.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(6),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '你好，改动已经就绪。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '你好，改动已经就绪。',
      reasoningText: '',
    })
  })

  it('routes Chinese planning in the content channel to the thinking region while streaming', () => {
    const messages = view(START_TOOL_CONTEXT).messages
    const session = view([
      ...START_TOOL_CONTEXT,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '我先读一下差异，确认改动范围。',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '',
      reasoningText: '我先读一下差异，确认改动范围。',
    })
  })

  it('folds first-stream planning into thinking after step.started', () => {
    const messages = view(TURN_PRELUDE_TOOL_CONTEXT).messages
    const session = view([...TURN_PRELUDE_TOOL_CONTEXT])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '',
      reasoningText: 'Now P1-6. Let me read the checkpoint chain.',
    })
  })

  it('streams a final reply in the body when the agent does not expose model tools', () => {
    const messages = view(TURN_PRELUDE_BUILTIN_CODER).messages
    const session = view([...TURN_PRELUDE_BUILTIN_CODER])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Reply without tools.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelTools').mockReturnValue(false)
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: 'Reply without tools.',
      reasoningText: '',
    })
    spy.mockRestore()
  })

  it('streams echo-style replies in the body without passing streaming options', () => {
    const messages = view(TURN_PRELUDE_ECHO_FAKE).messages
    const session = view([...TURN_PRELUDE_ECHO_FAKE])
    const echo = '端到端测试检查流式回复逐字出现，完成后整条消息只显示一次。'
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: echo,
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: echo,
      reasoningText: '',
    })
  })

  it('does not duplicate identical reasoning and content into the body', () => {
    const messages = view(TURN_PRELUDE_TOOL_CONTEXT).messages
    const session = view([...TURN_PRELUDE_TOOL_CONTEXT])
    const planning = '我先读一下差异，确认改动范围。'
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: planning,
      reasoning: planning,
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '',
      reasoningText: planning,
    })
  })

  it('does not treat reasoning that is a prefix of content as the streaming final answer', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Planning pass.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(6),
    ]).messages
    const session = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Planning pass.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(6),
    ])
    const prefix = 'Planning pass. '
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: `${prefix}Here is the fix.`,
      reasoning: prefix,
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: 'Here is the fix.',
      reasoningText: prefix,
    })
  })
})

describe('Reasoning presentation', () => {
  it('mounts thinking body in the DOM when mountCollapsed is set', () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Reasoning text="Plan the next step." mountCollapsed expandedWhileActive={false} />
      </I18nextProvider>,
    )
    const body = container.querySelector('[data-thinking-body]')
    expect(body).toBeTruthy()
    expect(body?.closest('.hidden')).toBeTruthy()
  })

  it('renders expanded thinking without a background fill or border', () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Reasoning text="Plan the next step." expandedWhileActive />
      </I18nextProvider>,
    )
    const body = container.querySelector('[data-thinking-body]')
    expect(body).toBeTruthy()
    expect(body?.className).toMatch(/border-l/)
    expect(body?.className).not.toMatch(/bg-sunk/)
    expect(body?.className).not.toMatch(/border-hairline/)
  })

  it('shows a streaming caret on the thinking body when streaming is active', () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Reasoning text="Plan the next step." expandedWhileActive streaming />
      </I18nextProvider>,
    )
    expect(container.querySelector('.stream-caret')).toBeTruthy()
  })
})

describe('MessageStream thinking display', () => {
  it('shows streaming thinking in the thinking region instead of the body', () => {
    const stream = view([
      ...START_TOOL_CONTEXT,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
    ])
    const live = reduceSessionEvents(stream, [
      ev(6, 'message.assistant.delta', {
        messageId: 'm1',
        text: 'Now P1-6. Let me read the checkpoint chain.',
      }),
    ])
    renderStream(live)
    const thinking = screen.getByRole('button', { name: /思考/ })
    expect(thinking.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Now P1-6/)).toBeTruthy()
    expect(screen.queryAllByText('Now P1-6. Let me read the checkpoint chain.')).toHaveLength(1)
  })

  it('streams an English final reply in the body after a tool round', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the diff.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(6),
    ])
    const live = reduceSessionEvents(stream, [
      ev(8, 'message.assistant.delta', {
        messageId: 'a2',
        text: 'All checks pass; here is the summary.',
      }),
    ])
    const { container } = renderStream(live)
    const streamItem = container.querySelector('[data-stream-item][aria-busy="true"]')
    expect(streamItem?.textContent).toContain('All checks pass')
    expect(container.querySelector('.stream-caret')).toBeTruthy()
    expect(screen.queryByText('All checks pass', { selector: '[data-thinking-body]' })).toBeNull()
  })

  it('shows Chinese planning in the thinking region instead of the body', () => {
    const stream = view([
      ...START_TOOL_CONTEXT,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
    ])
    const live = reduceSessionEvents(stream, [
      ev(6, 'message.assistant.delta', {
        messageId: 'm1',
        text: '我先读一下差异，确认改动范围。',
      }),
    ])
    renderStream(live)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/我先读一下差异/)).toBeTruthy()
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeNull()
  })

  it('shows planning in the thinking region after step.started before the first content delta', () => {
    const stream = view([...TURN_PRELUDE_TOOL_CONTEXT])
    const live = reduceSessionEvents(stream, [
      evStep(7, 'message.assistant.delta', {
        messageId: 'm1',
        text: 'Now P1-6. Let me read the checkpoint chain.',
      }),
    ])
    renderStream(live)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Now P1-6/)).toBeTruthy()
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeNull()
  })

  it('shows plain coding planning in the thinking region after step.started', () => {
    const stream = view([...TURN_PRELUDE_PLAIN_CODING])
    const live = reduceSessionEvents(stream, [
      evStep(7, 'message.assistant.delta', {
        messageId: 'm1',
        text: 'Now P1-6. Let me read the checkpoint chain.',
      }),
    ])
    renderStream(live)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Now P1-6/)).toBeTruthy()
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeNull()
  })

  it('keeps the activity group expanded while tools run after planning has finished streaming', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Now P1-6. Let me read the checkpoint chain.'),
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(8, 'tool.started', { toolCallId: 'tc1' }),
    ])
    const running = {
      ...stream,
      runs: {
        ...stream.runs,
        r1: {
          ...stream.runs.r1!,
          state: 'tooling',
          turn: { turnId: 't1', status: 'running', stepCount: 2 },
        },
      },
    } as unknown as SessionView
    renderStream(running)
    const group = screen.getByRole('button', { name: /读取/ })
    expect(group.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Now P1-6/)).toBeTruthy()
  })

  it('expands the activity group while running so thinking stays visible above tool rows', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Now P1-6. Let me read the checkpoint chain.'),
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'tool.started', { toolCallId: 'tc1' }),
    ])
    const live = reduceSessionEvents(stream, [
      ev(8, 'message.reasoning.delta', { messageId: 'a3', text: 'Checking results.' }),
    ])
    const running = {
      ...live,
      runs: {
        ...live.runs,
        r1: { ...live.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 2 } },
      },
    } as unknown as SessionView
    renderStream(running)
    const group = screen.getByRole('button', { name: /读取/ })
    expect(group.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Now P1-6/)).toBeTruthy()
    expect(screen.getByText(/Checking results/)).toBeTruthy()
    expect(screen.getAllByText(/a\.ts/).length).toBeGreaterThan(0)
  })

  it('collapses thinking after the final answer is persisted', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Now P1-6. Let me read the checkpoint chain.'),
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('两个小修复已经做完。'),
        model,
      }),
      ev(7, 'turn.completed', { durationMs: 10 }),
    ])
    renderStream(stream)
    const collapsed = screen.getByRole('button', { name: /思考/ })
    expect(collapsed.getAttribute('aria-expanded')).toBe('false')
    expect(collapsed.textContent).toMatch(/Now P1-6/)
    expect(screen.getByText('两个小修复已经做完。')).toBeTruthy()
    const thinkingBody = document.querySelector('[data-thinking-body]')
    expect(thinkingBody === null || thinkingBody.closest('.hidden') !== null).toBe(true)
  })

  it('streams a real-provider greeting in the body after step.started', () => {
    const stream = view([...TURN_PRELUDE_REAL_GREETING])
    const live = reduceSessionEvents(stream, [
      evStep(7, 'message.assistant.delta', {
        messageId: 'm1',
        text: '你好！有什么可以帮你的？',
      }),
    ])
    renderStream(live)
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeTruthy()
    expect(screen.getByText('你好！有什么可以帮你的？')).toBeTruthy()
    expect(screen.queryByText(/有什么可以帮你/, { selector: '[data-thinking-body]' })).toBeNull()
  })

  it('shows short plain-command planning in the thinking region after step.started', () => {
    const stream = view([...TURN_PRELUDE_RUN_PRIOR_TOOLS_SHORT_COMMAND])
    const live = reduceSessionEvents(stream, [
      evStep(
        13,
        'message.assistant.delta',
        {
          messageId: 'm1',
          text: '我先确认上一版改动，再接着修。',
        },
        't2',
      ),
    ])
    renderStream(live)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/我先确认上一版改动/)).toBeTruthy()
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeNull()
  })

  it('streams an ordinary summary in the body after step.started (real provider)', () => {
    const stream = view([...TURN_PRELUDE_ORDINARY_SUMMARY])
    const live = reduceSessionEvents(stream, [
      evStep(7, 'message.assistant.delta', {
        messageId: 'm1',
        text: '本轮主要调整了消息流里思考区与正文的展示。',
      }),
    ])
    renderStream(live)
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeTruthy()
    expect(screen.getByText(/本轮主要调整了消息流/)).toBeTruthy()
    expect(screen.queryByText(/本轮主要调整/, { selector: '[data-thinking-body]' })).toBeNull()
  })

  it('streams echo-style conversational reply in the body after step.started', () => {
    const stream = view([...TURN_PRELUDE_ECHO_FAKE])
    const live = reduceSessionEvents(stream, [
      evStep(7, 'message.assistant.delta', {
        messageId: 'm1',
        text: '端到端测试检查流式回复逐字出现，完成后整条消息只显示一次。',
      }),
    ])
    renderStream(live)
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeTruthy()
    expect(
      screen.getByText('端到端测试检查流式回复逐字出现，完成后整条消息只显示一次。'),
    ).toBeTruthy()
    expect(screen.queryByText(/端到端测试/, { selector: '[data-thinking-body]' })).toBeNull()
  })

  it('keeps thinking expanded while the turn is still running', async () => {
    const base = view([
      ...START_TOOL_CONTEXT,
      ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
    ])
    const live = reduceSessionEvents(base, [
      ev(6, 'message.reasoning.delta', { messageId: 'm1', text: '推理中' }),
    ])
    const running = {
      ...live,
      runs: {
        ...live.runs,
        r1: { ...live.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 1 } },
      },
    } as unknown as SessionView
    renderStream(running)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('does not auto-collapse thinking after the user expands it', async () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Now P1-6. Let me read the checkpoint chain.'),
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('两个小修复已经做完。'),
        model,
      }),
      ev(7, 'turn.completed', { durationMs: 10 }),
    ])
    renderStream(stream)
    const trigger = screen.getByRole('button', { name: /思考/ })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await act(async () => {})
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('does not leak delegated child live text into the parent stream body', () => {
    const parent = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc-delegate', name: 'delegate', input: { task: '子任务' } }],
        model,
      }),
    ])
    const withChild = {
      ...parent,
      runs: {
        ...parent.runs,
        'r-child': { runId: 'r-child', parentRunId: 'r1' },
      },
      live: {
        'l-child': {
          messageId: 'l-child',
          runId: 'r-child',
          turnId: 't-child',
          text: '子 Agent 正文',
          reasoning: '',
          lastDeltaSeq: 1,
          startedAt: 1,
        },
      },
    } as unknown as SessionView
    renderStream(withChild)
    expect(screen.queryByText('子 Agent 正文')).toBeNull()
  })
})

describe('message-stream grouping', () => {
  it('keeps only the terminal assistant prose outside the activity group', () => {
    const session = view([
      ...startWithPrompt('check packages/app'),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Interim planning only.'),
        toolCalls: [],
        model: realModel,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Final user-visible conclusion.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
    ])
    expect(shouldShowProseOutside(session.messages, 1)).toBe(false)
    expect(shouldShowProseOutside(session.messages, 2)).toBe(true)
    const items = groupMessages(session.messages)
    expect(items.some((item) => item.kind === 'activity_group')).toBe(true)
  })

  it('renders standalone user messages outside activity groups', () => {
    const session = view(TURN_PRELUDE_PLAIN_CODING)
    const items = groupMessages(session.messages)
    expect(items[0]?.kind).toBe('message')
    expect(items[0]?.kind === 'message' && items[0].message.role).toBe('user')
  })

  it('joins assistant steps with tools into one activity group', () => {
    const session = view([
      ...START_PLAIN_CODING,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Inspecting paths.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model: realModel,
      }),
    ])
    const items = groupMessages(session.messages)
    expect(items.some((item) => item.kind === 'activity_group')).toBe(true)
  })

  it('treats assistant prose after tools as outside prose when it is the terminal step', () => {
    const prelude = preludeAfterOneProseToolStepWithSummaryStep(START_PLAIN_CODING, 5, {
      includeInterimProseAssistant: true,
    })
    const session = view([
      ...prelude,
      ev(14, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Done.'),
        toolCalls: [],
        model: realModel,
      }),
    ])
    expect(shouldShowProseOutside(session.messages, session.messages.length - 1)).toBe(true)
  })
})
