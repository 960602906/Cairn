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

/** 项目信任状态（ADR-0068，M13-03）。`unknown` 与 `untrusted` 都按未信任处理。 */
export const ProjectTrustState = z.enum(['unknown', 'untrusted', 'trusted'])
export type ProjectTrustState = z.infer<typeof ProjectTrustState>

/** 项目级可执行/高影响配置文件的状态（M13-03）。 */
export const ProjectTrustConfigEntry = z.object({
  /** 相对工作区的路径，例如 `.cairn/hooks.json` 或 `.cairn/agents/reviewer.md`。 */
  path: z.string(),
  /** 因项目未信任或安全模式而被禁用。 */
  blockedByTrust: z.boolean(),
})
export type ProjectTrustConfigEntry = z.infer<typeof ProjectTrustConfigEntry>

/** 项目信任与可执行配置状态查询结果（M13-03）。 */
export const ProjectConfigStatus = z.object({
  projectId: Id,
  trustState: ProjectTrustState,
  /** 项目已信任且未处于安全模式时才为 true。 */
  effectiveTrusted: z.boolean(),
  safeMode: z.boolean(),
  /** 等价于 `!effectiveTrusted`。 */
  blockedByTrust: z.boolean(),
  hooks: z.array(ProjectTrustConfigEntry),
  agents: z.array(ProjectTrustConfigEntry),
})
export type ProjectConfigStatus = z.infer<typeof ProjectConfigStatus>

/**
 * 已打开过的项目（M1-16a，M3-02 补上会话数、最近使用和两个开关）。
 * 后加的字段都是可选的：省略 `readAgentsMd` 表示读取，省略 `enableProjectSkills` 表示开启（项目内技能默认读取），
 * 省略 `sessionCount` 表示 0；省略 `trustState` 表示未信任（`unknown`）。
 */
export const ProjectSummary = z.object({
  projectId: Id,
  name: z.string(),
  /** 项目目录的绝对路径。 */
  path: z.string().min(1),
  /**
   * 挂载的副目录绝对路径（多目录工作区）。旧项目没有这个字段时按空数组处理。
   * 副目录不属于 Git 主目录；管理入口只从这里增删。
   */
  folders: z.array(z.string().min(1)).optional(),
  createdAt: Timestamp,
  /** 未归档的会话数。 */
  sessionCount: z.number().int().nonnegative().optional(),
  /** 最近一个会话的更新时间；还没有会话时不出现。 */
  lastUsedAt: Timestamp.optional(),
  /** 是否在每轮开始时读取 `AGENTS.md`。省略表示读取。 */
  readAgentsMd: z.boolean().optional(),
  /** 是否启用项目内 Skills（M3-07 起生效）。省略表示开启。 */
  enableProjectSkills: z.boolean().optional(),
  /** 项目信任状态（ADR-0068，M13-03）。省略表示 `unknown`（未信任）。 */
  trustState: ProjectTrustState.optional(),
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
   * 修改项目（M3-02）：名称、是否读取 `AGENTS.md`、是否启用项目内 Skills、信任状态。至少给出一项。
   * 名称去掉首尾空白后不能为空。项目不在列表中时报 `project.not_found`。
   */
  'project.update': {
    params: z
      .object({
        projectId: Id,
        name: z.string().max(PROJECT_NAME_MAX_LENGTH).optional(),
        readAgentsMd: z.boolean().optional(),
        enableProjectSkills: z.boolean().optional(),
        trustState: ProjectTrustState.optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      })
      .refine(
        (patch) =>
          patch.name !== undefined ||
          patch.readAgentsMd !== undefined ||
          patch.enableProjectSkills !== undefined ||
          patch.trustState !== undefined ||
          patch.pinned !== undefined ||
          patch.archived !== undefined,
      ),
    result: ProjectSummary,
  },
  /**
   * 项目信任与项目级可执行配置状态（ADR-0068，M13-03）：Hooks 与项目 Agent 在未信任或安全模式下
   * 均标记 `blockedByTrust: true`。传 `sessionId` 时读取该会话工作区（Worktree 继承主项目信任）。
   */
  'project.configStatus': {
    params: z.object({ projectId: Id, sessionId: Id.optional() }),
    result: ProjectConfigStatus,
  },
  /**
   * 挂载副目录（多目录工作区）。路径必须是已存在的绝对目录：不能是主目录、不能与主目录互相包含、
   * 不能重复挂载；同一个目录可以挂到不同项目。只记录挂载关系，不执行 git init，也不要求 Git。
   */
  'project.addFolder': {
    params: z.object({ projectId: Id, path: z.string().min(1).max(4096) }),
    result: ProjectSummary,
  },
  /** 取消挂载副目录；磁盘上的目录与内容保持不变。 */
  'project.removeFolder': {
    params: z.object({ projectId: Id, path: z.string().min(1).max(4096) }),
    result: ProjectSummary,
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
