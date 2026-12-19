/**
 * 把 zod 校验错误格式化为给模型看的文本。
 *
 * 计划、待办列表、`ask_user` 的输入校验与工具注册表共用同一格式：
 * 单条为 `字段路径: 说明`，没有路径时只要说明；条数有上限，避免长输出。
 */

/** 与 `z.ZodIssue` 对齐的最小结构，core 内的调用方不必重复声明。 */
export interface ZodIssueLike {
  readonly path: readonly PropertyKey[]
  readonly message: string
}

export interface ZodErrorLike {
  readonly issues: readonly ZodIssueLike[]
}

/** 单条问题：`path: message`；根级问题只保留说明。 */
export function formatZodIssue(issue: ZodIssueLike): string {
  const path = issue.path.map(String).join('.')
  return path ? `${path}: ${issue.message}` : issue.message
}

/** 换行连接的校验说明，最多 `limit` 条。 */
export function formatZodIssues(error: ZodErrorLike, limit = 8): string {
  return error.issues.slice(0, limit).map(formatZodIssue).join('\n')
}

/** 逐条返回校验说明；超出 `limit` 时追加一行省略说明（工具注册表用）。 */
export function formatZodIssueLines(error: ZodErrorLike, limit = 8): string[] {
  const lines = error.issues.slice(0, limit).map(formatZodIssue)
  if (error.issues.length > limit) {
    lines.push(`(${error.issues.length - limit} more issues omitted)`)
  }
  return lines
}
