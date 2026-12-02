import { BUILTIN_CODER, BUILTIN_EXPLORER, BUILTIN_REVIEWER } from './agents.js'

/** 与官方目录 `teams/team-review-loop.json` 一致（cairn-provider-plugins）。 */
export const TEAM_REVIEW_LOOP_PLUGIN_TEXT = `${JSON.stringify(
  {
    schemaVersion: 1,
    type: 'team',
    id: 'team-review-loop',
    name: 'team-review-loop',
    author: 'Cairn',
    source: 'official',
    version: '1.0.0',
    team: {
      name: { 'zh-CN': '代码审查小组', 'en-US': 'Code review pair' },
      description: {
        'zh-CN':
          '主控自己动手实现；探索员只读定位改动并起草审查意见，审查员核对并按严重程度给出结论；未通过就返工，最多两轮。',
        'en-US':
          'The coordinator implements while an explorer drafts a read-only review and a reviewer verifies it with a verdict; failing verdicts trigger a rework round, up to two rounds.',
      },
      coordinator: BUILTIN_CODER.id,
      members: [BUILTIN_EXPLORER.id, BUILTIN_REVIEWER.id],
      pattern: 'review-loop',
      reviewLoop: {
        maker: BUILTIN_EXPLORER.id,
        checker: BUILTIN_REVIEWER.id,
        maxRounds: 2,
      },
    },
  },
  null,
  2,
)}\n`
