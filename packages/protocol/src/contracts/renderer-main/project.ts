import { z } from 'zod'
import { Id, Timestamp } from '../../common.js'
import {
  GIT_LOG_PAGE_SIZE_MAX,
  GitCommitDetail,
  GitFileDiffResult,
  GitLogResult,
  GitWorkingStatusResult,
} from '../../git-log.js'
import { PROJECT_NAME_MAX_LENGTH } from '../../limits.js'

/** `CLAUDE.md` 兼容策略（M14 R-02）：关闭、无 `AGENTS.md` 时回退、或合并读取。 */
export const ClaudeCompatMode = z.enum(['off', 'fallback', 'merge'])
export type ClaudeCompatMode = z.infer<typeof ClaudeCompatMode>

/** 规则来源类型（M14 R-02）。 */
export const ScopedRuleKindSchema = z.enum(['always', 'path', 'directory'])
export type ScopedRuleKindSchema = z.infer<typeof ScopedRuleKindSchema>

export const ScopedRuleOriginSchema = z.enum(['cairn', 'claude', 'agents-md', 'agents-override'])
export type ScopedRuleOriginSchema = z.infer<typeof ScopedRuleOriginSchema>

/** 项目规则检查项（只读预览，M14 R-02）。 */
export const ProjectRuleInspectItem = z.object({
  relPath: z.string().min(1),
  kind: ScopedRuleKindSchema,
  origin: ScopedRuleOriginSchema,
  bytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
  paths: z.array(z.string()).optional(),
  description: z.string().optional(),
  warning: z.string().optional(),
})
export type ProjectRuleInspectItem = z.infer<typeof ProjectRuleInspectItem>

export const ProjectRulesInspectResult = z.object({
  rootFiles: z.array(
    z.object({
      relPath: z.string().min(1),
      bytes: z.number().int().nonnegative(),
      lines: z.number().int().nonnegative(),
      truncated: z.boolean(),
    }),
  ),
  scopedFiles: z.array(ProjectRuleInspectItem),
})
export type ProjectRulesInspectResult = z.infer<typeof ProjectRulesInspectResult>

/**
 * 已打开过的项目（M1-16a，M3-02 补上会话数、最近使用和两个开关，M14 R-02 补上按需规则与 CLAUDE.md 兼容）。
 * 后加的字段都是可选的：省略 `readAgentsMd` 表示读取，省略 `enableProjectSkills` 表示开启（项目内技能默认读取），
 * 省略 `readScopedRules` 表示开启，省略 `claudeCompatMode` 表示 `fallback`，省略 `sessionCount` 表示 0。
 */
export const ProjectSummary = z.object({
  projectId: Id,
  name: z.string(),
  /** 项目目录的绝对路径。 */
  path: z.string().min(1),
  createdAt: Timestamp,
  /** 未归档的会话数。 */
  sessionCount: z.number().int().nonnegative().optional(),
  /** 最近一个会话的更新时间；还没有会话时不出现。 */
  lastUsedAt: Timestamp.optional(),
  /** 是否在每轮开始时读取 `AGENTS.md`。省略表示读取。 */
  readAgentsMd: z.boolean().optional(),
  /** 是否启用项目内 Skills（M3-07 起生效）。省略表示关闭。 */
  enableProjectSkills: z.boolean().optional(),
  /** 是否按路径/子目录加载 `.cairn/rules`、`.claude/rules` 与子目录 `AGENTS.md`（M14 R-02）。省略表示开启。 */
  readScopedRules: z.boolean().optional(),
  /** `CLAUDE.md` 兼容模式（M14 R-02）。省略表示 `fallback`。 */
  claudeCompatMode: ClaudeCompatMode.optional(),
  /** 是否置顶（目录功能同步）。省略表示未置顶。 */
  isPinned: z.boolean().optional(),
  /** 置顶时间；未置顶时不出现。 */
  pinnedAt: Timestamp.optional(),
  /** 归档时间；未归档时不出现。 */
  archivedAt: Timestamp.optional(),
  /** 是否为首次启动自动创建的默认项目；省略表示不是。 */
  isDefault: z.boolean().optional(),
})
export type ProjectSummary = z.infer<typeof ProjectSummary>

/** 项目目录的 Git 摘要（输入框上方的上下文条与分支菜单）。 */
export const ProjectGitInfoResult = z.object({
  branch: z.string().max(255).optional(),
  /** 本地分支，按名称排序；切换分支的候选。 */
  branches: z.array(z.string().max(255)).optional(),
  /** origin 远端所属平台；没有 origin 时省略。 */
  remote: z.enum(['github', 'gitee', 'git']).optional(),
  /** origin 远端的主机名（例如 `github.com`）；本地路径远端没有。 */
  remoteHost: z.string().max(255).optional(),
})

export const projectRequests = {
  /** 已打开过的项目，按打开时间倒序（M1-16a）。 */
  'project.list': {
    params: z.object({}),
    result: z.object({ projects: z.array(ProjectSummary) }),
  },
  /**
   * 用系统的选择文件夹对话框打开项目（M1-16a）：记录并返回所选目录的项目（已打开过的返回原有记录）。
   * 用户取消时没有 `project`。
   */
  'project.open': {
    params: z.object({}),
    result: z.object({ project: ProjectSummary.optional() }),
  },
  /**
   * 项目目录的 Git 状态（输入框上方的上下文条）：不是 Git 仓库、Git 不可用或
   * 处于游离 HEAD 时没有 `branch`。
   */
  'project.gitInfo': {
    params: z.object({ path: z.string().min(1).max(4096) }),
    result: ProjectGitInfoResult,
  },
  /**
   * 切换项目目录的 Git 分支（上下文条的分支菜单）。分支必须是本地分支；
   * 工作区有未提交改动时由 Git 决定是否允许切换。
   */
  'project.gitCheckout': {
    params: z.object({
      path: z.string().min(1).max(4096),
      branch: z.string().min(1).max(255),
    }),
    result: ProjectGitInfoResult,
  },
  /** 从当前分支新建本地分支并切换（上下文条的分支菜单）。 */
  'project.gitCreateBranch': {
    params: z.object({
      path: z.string().min(1).max(4096),
      branch: z.string().min(1).max(255),
    }),
    result: ProjectGitInfoResult,
  },
  /** 快进拉取当前分支（`git pull --ff-only`）；失败带 Git 的说明。 */
  'project.gitPull': {
    params: z.object({ path: z.string().min(1).max(4096) }),
    result: ProjectGitInfoResult,
  },
  /** 推送当前分支；没有上游、认证或网络失败时带 Git 的说明。 */
  'project.gitPush': {
    params: z.object({ path: z.string().min(1).max(4096) }),
    result: ProjectGitInfoResult,
  },
  /** 只打开系统的选择文件夹对话框并返回路径，不登记项目（新建工作空间时选择克隆位置）。 */
  'project.pickDirectory': {
    params: z.object({}),
    result: z.object({ path: z.string().optional() }),
  },
  /**
   * 克隆 Git 仓库并作为工作空间打开（新建工作空间）：父目录必须是已存在的绝对路径，
   * 名称不能包含路径分隔符，目标目录不能已存在。省略名称时从仓库地址推导。
   */
  'project.clone': {
    params: z.object({
      remoteUrl: z.string().min(1).max(4096),
      parentPath: z.string().min(1).max(4096),
      name: z.string().min(1).max(PROJECT_NAME_MAX_LENGTH).optional(),
      branch: z.string().max(255).optional(),
    }),
    result: z.object({ project: ProjectSummary }),
  },
  /**
   * 修改项目（M3-02）：名称、是否读取 `AGENTS.md`、是否启用项目内 Skills。至少给出一项。
   * 名称去掉首尾空白后不能为空。项目不在列表中时报 `project.not_found`。
   */
  'project.update': {
    params: z
      .object({
        projectId: Id,
        name: z.string().max(PROJECT_NAME_MAX_LENGTH).optional(),
        readAgentsMd: z.boolean().optional(),
        enableProjectSkills: z.boolean().optional(),
        readScopedRules: z.boolean().optional(),
        claudeCompatMode: ClaudeCompatMode.optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      })
      .refine(
        (patch) =>
          patch.name !== undefined ||
          patch.readAgentsMd !== undefined ||
          patch.enableProjectSkills !== undefined ||
          patch.readScopedRules !== undefined ||
          patch.claudeCompatMode !== undefined ||
          patch.pinned !== undefined ||
          patch.archived !== undefined,
      ),
    result: ProjectSummary,
  },
  /** 只读检查项目已发现的根指令与按需规则清单（M14 R-02）。 */
  'project.rules.inspect': {
    params: z.object({
      projectId: Id,
      sessionId: Id.optional(),
    }),
    result: ProjectRulesInspectResult,
  },
  /**
   * 从列表移除项目（M3-02）：只去掉这条记录，不删除目录，也不删除已有会话。
   * 再次打开同一目录会恢复原来的记录和开关。
   */
  'project.remove': {
    params: z.object({ projectId: Id }),
    result: z.object({}),
  },
  /** 读取项目只读 Git 提交图、未提交改动计数与可选分支/搜索分页（ADR-0060）。 */
  'project.gitLog': {
    params: z.object({
      projectId: Id,
      /** 会话 id；worktree 会话传入后读取该会话工作区，而不是项目主目录。 */
      sessionId: Id.optional(),
      branch: z.string().max(255).optional(),
      search: z.string().max(255).optional(),
      skip: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(GIT_LOG_PAGE_SIZE_MAX).optional(),
    }),
    result: GitLogResult,
  },
  /** 读取项目工作区未提交文件清单与暂存/未暂存状态，供改动侧栏、文件树染色与文件 Diff 标签共用（ADR-0060）。 */
  'project.gitWorkingStatus': {
    params: z.object({
      projectId: Id,
      /** 会话 id；worktree 会话传入后读取该会话工作区，而不是项目主目录。 */
      sessionId: Id.optional(),
    }),
    result: GitWorkingStatusResult,
  },
  /** 读取单次提交或工作区（`WORKING`）的变更文件列表与提交说明（ADR-0060）。 */
  'project.gitCommitDetail': {
    params: z.object({
      projectId: Id,
      /** 会话 id；worktree 会话传入后读取该会话工作区，而不是项目主目录。 */
      sessionId: Id.optional(),
      sha: z.string().min(1).max(64),
    }),
    result: GitCommitDetail,
  },
  /** 读取某次提交或工作区（`WORKING`）中单个文件的前后文本供 `DiffCard` 展示（ADR-0060）。 */
  'project.gitFileDiff': {
    params: z.object({
      projectId: Id,
      /** 会话 id；worktree 会话传入后读取该会话工作区，而不是项目主目录。 */
      sessionId: Id.optional(),
      sha: z.string().min(1).max(64),
      path: z.string().min(1).max(4096),
      oldPath: z.string().min(1).max(4096).optional(),
    }),
    result: GitFileDiffResult,
  },
  /**
   * Git 提交作者头像（ADR-0060）：按 Gravatar 哈希由主进程下载并以 `data:` 地址返回（界面的 CSP
   * 不允许直接加载远程图片）。设置未开启时不发起请求；找不到头像是结果里不含 `dataUrl`。
   */
  'gitAvatar.resolve': {
    params: z.object({ hash: z.string().regex(/^[0-9a-f]{32}$/) }),
    result: z.object({ dataUrl: z.string().max(200_000).optional() }),
  },
}
