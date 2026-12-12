/** MCP 服务与工具偏好类型（M11-09 从 `types.ts` 拆出，保持公开导出不变）。 */
import type { McpAuthKind, McpServerKind, PermissionEffect, ToolCategory } from '@cairn/protocol'

/** 环境变量的凭据引用（M3-09）。值只在凭据服务中。 */
export interface McpEnvRef {
  readonly name: string
  readonly credentialRef: string
}

/** 一条 MCP 服务配置。环境变量值与令牌只保存引用。 */
export interface McpServerRecord {
  readonly serverId: string
  readonly name: string
  readonly kind: McpServerKind
  readonly command?: string | undefined
  readonly args: readonly string[]
  readonly cwd?: string | undefined
  readonly url?: string | undefined
  readonly auth: McpAuthKind
  readonly headerName?: string | undefined
  /** 认证令牌的凭据引用（`bearer` / `header`）。 */
  readonly credentialRef?: string | undefined
  readonly env: readonly McpEnvRef[]
  readonly enabled: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateMcpServerInput {
  readonly serverId: string
  readonly name: string
  readonly kind: McpServerKind
  readonly command?: string
  readonly args?: readonly string[]
  readonly cwd?: string
  readonly url?: string
  readonly auth?: McpAuthKind
  readonly headerName?: string
  readonly credentialRef?: string
  readonly env?: readonly McpEnvRef[]
  readonly enabled?: boolean
}

export interface UpdateMcpServerInput {
  readonly name?: string
  readonly kind?: McpServerKind
  readonly command?: string | null
  readonly args?: readonly string[]
  readonly cwd?: string | null
  readonly url?: string | null
  readonly auth?: McpAuthKind
  readonly headerName?: string | null
  readonly credentialRef?: string | null
  readonly env?: readonly McpEnvRef[]
  readonly enabled?: boolean
}

export interface McpServerStore {
  list(): McpServerRecord[]
  get(serverId: string): McpServerRecord | undefined
  /** id 重复时报 `storage.conflict`。 */
  create(input: CreateMcpServerInput): McpServerRecord
  /** 不存在时报 `storage.not_found`。 */
  update(serverId: string, patch: UpdateMcpServerInput): McpServerRecord
  remove(serverId: string): void
}

/** 一个 MCP 工具的类别与默认效果（M3-09）。没有记录时按 `network` / `ask`。 */
export interface McpToolPref {
  readonly serverId: string
  readonly name: string
  readonly category: ToolCategory
  readonly effect: PermissionEffect
}

export interface McpToolPrefStore {
  get(serverId: string, name: string): McpToolPref | undefined
  list(serverId: string): McpToolPref[]
  set(pref: McpToolPref): McpToolPref
  deleteForServer(serverId: string): void
}
