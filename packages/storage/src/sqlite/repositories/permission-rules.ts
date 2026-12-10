/**
 * 权限规则仓储（M11-06）：全局 / 项目 / 会话三级规则。
 *
 * 从 `storage.ts` 原样搬出；归属校验、存在性检查与错误语义不变。
 */
import {
  StorageError,
  StorageErrorCode,
  type AddPermissionRuleInput,
  type PermissionRuleRecord,
  type Storage,
} from '../../types.js'
import { checkPermissionRuleOwner } from '../../permission-rules.js'
import type { SqliteContext } from './context.js'
import { toPermissionRule, type PermissionRuleRow } from './row-mappers.js'

/** 权限规则（公开签名见 `Storage`）。 */
export function createPermissionRulesStore({
  db,
  now,
  sessionExists,
  projectExists,
}: SqliteContext): Pick<Storage, 'permissionRules'> {
  const q = {
    ruleById: db.prepare<[string], PermissionRuleRow>(
      'SELECT * FROM permission_rules WHERE rule_id = ?',
    ),
    rules: db.prepare<{ projectId: string | null; sessionId: string | null }, PermissionRuleRow>(
      `SELECT * FROM permission_rules
       WHERE scope = 'global'
          OR (scope = 'project' AND project_id = @projectId)
          OR (scope = 'session' AND session_id = @sessionId)
       ORDER BY CASE scope WHEN 'global' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, rowid`,
    ),
    insertRule: db.prepare(
      `INSERT INTO permission_rules
         (rule_id, scope, project_id, session_id, effect, match, source, created_at)
       VALUES (@ruleId, @scope, @projectId, @sessionId, @effect, @match, @source, @at)`,
    ),
    deleteRule: db.prepare('DELETE FROM permission_rules WHERE rule_id = ?'),
  }

  const addRule = db.transaction((input: AddPermissionRuleInput): PermissionRuleRecord => {
    checkPermissionRuleOwner(input)
    const { rule } = input
    if (input.projectId !== undefined && !projectExists(input.projectId)) {
      throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
    }
    if (input.sessionId !== undefined && !sessionExists(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.ruleById.get(rule.id)) {
      throw new StorageError(StorageErrorCode.Conflict, { ruleId: rule.id })
    }
    q.insertRule.run({
      ruleId: rule.id,
      scope: rule.scope,
      projectId: input.projectId ?? null,
      sessionId: input.sessionId ?? null,
      effect: rule.effect,
      match: JSON.stringify(rule.match),
      source: rule.source,
      at: now(),
    })
    return toPermissionRule(q.ruleById.get(rule.id)!)
  })

  return {
    permissionRules: {
      add: (input) => addRule(input),
      get(ruleId) {
        const row = q.ruleById.get(ruleId)
        return row && toPermissionRule(row)
      },
      list: (listOptions = {}) =>
        q.rules
          .all({
            projectId: listOptions.projectId ?? null,
            sessionId: listOptions.sessionId ?? null,
          })
          .map(toPermissionRule),
      delete(ruleId) {
        const { changes } = q.deleteRule.run(ruleId)
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { ruleId })
      },
    },
  }
}
