/**
 * 会话产物（Artifacts，ADR-0059）：每个会话独立的应用数据目录草稿区与面板协议。
 *
 * - Agent 通过虚拟前缀 `@artifacts/…` 使用 `read_file` / `write_file` / `edit_file` / `list_dir`
 *   读写产物目录，不污染用户的 Git 工作区，也不触发检查点或工作区改动集。
 * - 写入产物时发出 `artifact.written` 事件；面板打开时再结合磁盘扫描与 `fs.watch` 补齐命令生成的产物。
 */
import { z } from 'zod'
import { Id, Timestamp } from './common.js'

/** 虚拟根前缀：指向当前会话的独立产物目录。 */
export const ARTIFACT_VIRTUAL_PREFIX = '@artifacts'

/** 单个产物文件大小上限（20 MiB）。 */
export const ARTIFACT_MAX_FILE_BYTES = 20 * 1024 * 1024

/** 单个会话产物目录总大小上限（200 MiB）。 */
export const ARTIFACT_MAX_SESSION_BYTES = 200 * 1024 * 1024

/** 环境变量名：告知命令子进程当前会话的产物目录绝对路径。 */
export const ARTIFACT_DIR_ENV = 'CAIRN_ARTIFACTS_DIR'

const NonNegativeInt = z.number().int().nonnegative()

/** 判断路径是否指向 `@artifacts` 虚拟根（支持 `/` 与 `\` 分隔符）。 */
export function isArtifactVirtualPath(input: string): boolean {
  const normalized = input.trim().replace(/\\/g, '/')
  return (
    normalized === ARTIFACT_VIRTUAL_PREFIX || normalized.startsWith(`${ARTIFACT_VIRTUAL_PREFIX}/`)
  )
}

/**
 * 若 `input` 以 `@artifacts` 开头，去掉虚拟前缀返回相对产物目录的子路径（根为 `''`）；
 * 否则返回 `undefined`。
 */
export function stripArtifactVirtualPrefix(input: string): string | undefined {
  const normalized = input.trim().replace(/\\/g, '/')
  if (normalized === ARTIFACT_VIRTUAL_PREFIX) return ''
  if (normalized.startsWith(`${ARTIFACT_VIRTUAL_PREFIX}/`)) {
    return normalized.slice(ARTIFACT_VIRTUAL_PREFIX.length + 1).replace(/^\/+/, '')
  }
  return undefined
}

/** 将相对会话产物目录的子路径拼成 `@artifacts/…` 虚拟路径。 */
export function toArtifactVirtualPath(relativePath: string): string {
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  return cleaned === '' ? ARTIFACT_VIRTUAL_PREFIX : `${ARTIFACT_VIRTUAL_PREFIX}/${cleaned}`
}

const ARTIFACT_MIME_BY_EXT: Readonly<Record<string, string>> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  log: 'text/plain',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  toml: 'text/plain',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  jsx: 'text/javascript',
  py: 'text/x-python',
  sh: 'text/x-shellscript',
  sql: 'text/x-sql',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
}

/** 根据文件扩展名推断产物的 MIME 类型。 */
export function inferArtifactMimeType(filePath: string): string {
  const dot = filePath.lastIndexOf('.')
  if (dot < 0) return 'text/plain'
  const ext = filePath.slice(dot + 1).toLowerCase()
  return ARTIFACT_MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

/** 产物来源：文件工具写入、计划批准自动导出的快照、或命令在目录中生成。 */
export const ArtifactSource = z.enum(['tool', 'plan', 'command'])
export type ArtifactSource = z.infer<typeof ArtifactSource>

export const ArtifactEntry = z.object({
  /** 相对会话产物目录的路径（`/` 分隔，不含 `@artifacts/` 前缀）。 */
  path: z.string().min(1).max(4096),
  name: z.string().min(1).max(255),
  size: NonNegativeInt,
  mimeType: z.string().min(1).max(255),
  updatedAt: Timestamp,
  source: ArtifactSource,
  /** 若由子 Agent 生成（或位于 `runs/<runId>/` 下），记录对应子运行 id。 */
  runId: Id.optional(),
})
export type ArtifactEntry = z.infer<typeof ArtifactEntry>

/** 用户在会话消息中发送的截图或文件附件（从 `message.user` 事件聚合，只读）。 */
export const SessionAttachmentEntry = z.object({
  blobRef: Id,
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  size: NonNegativeInt,
  kind: z.enum(['image', 'file']),
  messageId: Id,
  createdAt: Timestamp,
})
export type SessionAttachmentEntry = z.infer<typeof SessionAttachmentEntry>

export const ArtifactListResult = z.object({
  artifacts: z.array(ArtifactEntry),
  attachments: z.array(SessionAttachmentEntry),
})
export type ArtifactListResult = z.infer<typeof ArtifactListResult>

export const ArtifactContent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    text: z.string(),
    mimeType: z.string().min(1).max(255),
    size: NonNegativeInt,
    truncated: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('image'),
    dataUrl: z.string().min(1),
    mimeType: z.string().min(1).max(255),
    size: NonNegativeInt,
  }),
  z.object({
    kind: z.literal('other'),
    mimeType: z.string().min(1).max(255),
    size: NonNegativeInt,
  }),
])
export type ArtifactContent = z.infer<typeof ArtifactContent>
