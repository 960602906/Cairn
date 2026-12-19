import { z } from 'zod'
import { ArtifactContent, ArtifactListResult } from '../../artifacts.js'
import { FileContent } from '../../changes.js'
import { Id } from '../../common.js'
import { MAX_EXISTS_PATHS, MAX_FILE_BYTES } from '../../limits.js'

/** 文件树节点类型（目录功能同步）。 */
export const FileTreeEntryKind = z.enum(['file', 'dir'])
export type FileTreeEntryKind = z.infer<typeof FileTreeEntryKind>

/** 文件树的一行；`path` 是相对项目根目录的路径，使用 `/` 分隔。 */
export const FileTreeEntry = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  kind: FileTreeEntryKind,
  hidden: z.boolean(),
})
export type FileTreeEntry = z.infer<typeof FileTreeEntry>

/** `fs.search` 的一项：相对工作区、`/` 分隔的路径。 */
export const FileSearchEntry = z.object({ path: z.string().min(1), kind: FileTreeEntryKind })
export type FileSearchEntry = z.infer<typeof FileSearchEntry>

/** base64 编码后一个附件的最大长度（`MAX_FILE_BYTES` 按 3 字节一组向上取整）。 */
export const MAX_ATTACHMENT_DATA_CHARS = Math.ceil(MAX_FILE_BYTES / 3) * 4

export const filesRequests = {
  /**
   * 列出项目内一个目录的直接子项（文件树）。`path` 省略表示项目根目录；
   * `showHidden` 省略时隐藏以 `.` 开头的条目（`.git` 始终跳过）。
   */
  'fs.list': {
    params: z.object({
      projectId: Id,
      path: z.string().max(4096).optional(),
      showHidden: z.boolean().optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    }),
    result: z.object({
      entries: z.array(FileTreeEntry),
      truncated: z.boolean(),
    }),
  },
  /**
   * 读取项目内一个文件的内容（文件树预览）。按读取文件的规则解码：BOM、UTF-16、
   * 含 NUL 的视为二进制；二进制与超过 `FILE_CONTENT_MAX_CHARS` 的文本只返回大小。
   * 目标是目录时报 `fs.is_directory`。
   */
  'fs.read': {
    params: z.object({
      projectId: Id,
      path: z.string().min(1).max(4096),
    }),
    result: z.object({ content: FileContent }),
  },
  /**
   * 输入框 `@` 引用的候选（ADR-0037）：在会话的工作区或项目目录里按路径模糊搜索文件和目录。
   * 遵守 `.gitignore`，跳过 `.git`；空查询返回第一层的目录与文件。
   */
  'fs.search': {
    params: z
      .object({
        /** 在会话的工作区里搜（隔离工作区时是它自己的目录）。 */
        sessionId: Id.optional(),
        /** 还没有会话时（新对话页）在项目目录里搜。 */
        projectId: Id.optional(),
        query: z.string().max(512),
        limit: z.number().int().min(1).max(100).optional(),
      })
      .refine((p) => (p.sessionId === undefined) !== (p.projectId === undefined), {
        message: 'exactly one of sessionId and projectId',
      }),
    result: z.object({ entries: z.array(FileSearchEntry), truncated: z.boolean() }),
  },
  /**
   * 把助手消息里提到的文件引用解析成项目内的相对路径（正文里的文件名因此可以点开）。
   * 键是消息里写的引用，值是项目内的真实相对路径；只有文件名的引用会按文件名在项目里找。
   * 不存在、越界或不是文件的引用不会出现在结果里。
   */
  'fs.exists': {
    params: z.object({
      projectId: Id,
      paths: z.array(z.string().min(1).max(4096)).max(MAX_EXISTS_PATHS),
    }),
    result: z.object({ resolved: z.record(z.string(), z.string()) }),
  },
  /** 新建文件或目录；父目录必须已经存在，目标已存在时报 `fs.conflict`。 */
  'fs.create': {
    params: z.object({
      projectId: Id,
      path: z.string().min(1).max(4096),
      kind: FileTreeEntryKind,
    }),
    result: z.object({ path: z.string() }),
  },
  /** 重命名或移动；目标已存在时报 `fs.conflict`。 */
  'fs.rename': {
    params: z.object({
      projectId: Id,
      from: z.string().min(1).max(4096),
      to: z.string().min(1).max(4096),
    }),
    result: z.object({ path: z.string() }),
  },
  /** 递归删除文件或目录；项目根目录不能删除。 */
  'fs.delete': {
    params: z.object({ projectId: Id, path: z.string().min(1).max(4096) }),
    result: z.object({}),
  },
  /** 在系统文件管理器中定位项目或某个条目。 */
  'fs.reveal': {
    params: z.object({
      projectId: Id,
      path: z.string().max(4096).optional(),
    }),
    result: z.object({}),
  },
  /** 列出会话产物（合并事件归因与磁盘扫描）及用户发送的会话附件（ADR-0059）。 */
  'artifact.list': {
    params: z.object({ sessionId: Id, watch: z.boolean().optional() }),
    result: ArtifactListResult,
  },
  /** 读取会话产物内容（文本、图片 data URL 或二进制元信息）。 */
  'artifact.read': {
    params: z.object({ sessionId: Id, path: z.string().min(1).max(4096) }),
    result: z.object({ content: ArtifactContent }),
  },
  /** 重命名会话产物；只读快照（如 `plan.md`）或冲突时报 `artifact.*`。 */
  'artifact.rename': {
    params: z.object({
      sessionId: Id,
      from: z.string().min(1).max(4096),
      to: z.string().min(1).max(4096),
    }),
    result: z.object({ path: z.string() }),
  },
  /** 删除会话产物。 */
  'artifact.delete': {
    params: z.object({ sessionId: Id, path: z.string().min(1).max(4096) }),
    result: z.object({}),
  },
  /** 在系统文件管理器中显示产物目录或某个产物文件。 */
  'artifact.reveal': {
    params: z.object({ sessionId: Id, path: z.string().max(4096).optional() }),
    result: z.object({}),
  },
  /** 用系统默认应用打开产物（例如 HTML / PDF）。 */
  'artifact.openExternal': {
    params: z.object({ sessionId: Id, path: z.string().min(1).max(4096) }),
    result: z.object({}),
  },
  /** 将产物另存到关联项目的指定相对路径（已存在时不覆盖，报 `artifact.conflict`）。 */
  'artifact.saveToProject': {
    params: z.object({
      sessionId: Id,
      path: z.string().min(1).max(4096),
      targetPath: z.string().min(1).max(4096),
    }),
    result: z.object({ path: z.string() }),
  },
  /**
   * 保存一个粘贴 / 拖入的附件（ADR-0052）。`data` 是 base64，按内容寻址写入 blob 存储，
   * 相同内容只存一份。图片（PNG、JPEG、WebP、GIF，按文件头识别）作为图片附件直接给模型看；
   * 其余文件在发送时抽取文字。超过 `MAX_FILE_BYTES` 报 `attachment.too_large`，
   * 图片超过 `MAX_IMAGE_BYTES` 同样报 `attachment.too_large`。
   */
  'attachment.save': {
    params: z.object({
      name: z.string().min(1).max(255),
      mimeType: z.string().min(1).max(255),
      data: z.string().min(1).max(MAX_ATTACHMENT_DATA_CHARS),
    }),
    result: z.object({
      blobRef: Id,
      kind: z.enum(['image', 'file']),
      name: z.string().min(1).max(255),
      mimeType: z.string().min(1).max(255),
      size: z.number().int().nonnegative(),
    }),
  },
  /** 读取附件内容（界面显示图片缩略图）；返回 base64。不存在时报 `attachment.not_found`。 */
  'attachment.read': {
    params: z.object({ blobRef: Id }),
    result: z.object({ data: z.string() }),
  },
}

export const filesEvents = {
  /** 会话产物目录发生变化（`fs.watch` 或操作后，ADR-0059）；界面重新读取 `artifact.list`。 */
  'artifact.changed': z.object({ sessionId: Id }),
}
