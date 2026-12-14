/**
 * 右侧工作台只读「工作区未提交改动」视图（ADR-0060）：
 * - 对齐 VS Code 源代码管理侧边栏：按「已暂存的更改」与「更改」分组，支持扁平列表（文件名突出 + 弱化目录路径）
 *   与紧凑目录树（单子目录自动合并）两种布局；
 * - 单击任意文件直接打开侧栏 `file:<path>` 标签页进入 `FileViewer` 完整语法高亮 Diff；
 * - 支持按路径过滤、拖拽到输入框、一键 `@` 引用到对话以及在系统文件管理器中定位，不包含改写仓库的写操作。
 */
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  FolderTree,
  List,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  RefreshCw,
  Search,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitWorkingFile, GitWorkingStatusResult } from '@cairn/protocol'
import { getMainApi } from './api.js'
import { ChangeCounts } from './DiffCard.js'
import { fileDragProps } from './file-drag.js'
import { FileTypeIcon, FolderTypeIcon } from './file-icons.js'
import {
  buildCompactWorkingTree,
  filterWorkingFiles,
  gitStatusDisplayLetter,
  gitStatusToneClass,
  partitionWorkingFiles,
  splitRepoPath,
  type GitWorkingLayout,
  type WorkingTreeNode,
} from './git-working-model.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { cn, IconButton, PanelEmpty } from './ui/index.js'

export interface GitWorkingChangesProps {
  readonly projectId: string | undefined
  readonly status: GitWorkingStatusResult | undefined
  readonly loading: boolean
  readonly onRefresh: () => void
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly panelExpanded?: boolean | undefined
  readonly onToggleExpand?: (() => void) | undefined
  /** 顶栏左侧嵌入的视图切换器（如「改动 / 提交图」分段控件）。 */
  readonly headerLeading?: ReactNode | undefined
}

function insertPathToChat(filePath: string): void {
  const token = filePath.includes(' ') ? `@"${filePath}" ` : `@${filePath} `
  window.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: token }))
}

function revealInSystem(projectId: string | undefined, filePath: string): void {
  if (!projectId) return
  void getMainApi()?.request('fs.reveal', { projectId, path: filePath })
}

function FileRow({
  file,
  projectId,
  showDir,
  depth = 0,
  onOpenFile,
}: {
  readonly file: GitWorkingFile
  readonly projectId: string | undefined
  readonly showDir: boolean
  readonly depth?: number | undefined
  readonly onOpenFile?: ((path: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const { name, dir } = splitRepoPath(file.path)
  const statusTitle = t(`gitWorking.status.${file.code}`)
  const hasLineCounts = !file.binary && (file.added > 0 || file.removed > 0)

  return (
    <div
      {...fileDragProps(file.path, 'file')}
      style={depth > 0 ? { paddingLeft: 8 + depth * 14 } : undefined}
      className="group flex h-[28px] items-center gap-1.5 rounded-sm px-2 text-note hover:bg-hover"
    >
      <button
        type="button"
        onClick={() => onOpenFile?.(file.path)}
        title={
          file.oldPath !== undefined
            ? `${file.oldPath} → ${file.path} (${statusTitle})`
            : `${file.path} (${statusTitle})`
        }
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <FileTypeIcon name={name} />
        <span
          className={cn(
            'shrink-0 truncate font-medium',
            file.code === 'D' ? 'text-muted line-through' : 'text-fg',
          )}
        >
          {name}
        </span>
        {showDir && dir !== '' && (
          <span className="min-w-0 truncate text-micro text-faint">{dir}</span>
        )}
      </button>

      <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          aria-label={t('gitWorking.insertToChat')}
          title={t('gitWorking.insertToChat')}
          onClick={(event) => {
            event.stopPropagation()
            insertPathToChat(file.path)
          }}
          className="inline-flex size-5 items-center justify-center rounded-xs text-muted outline-none hover:bg-raise hover:text-fg focus-visible:ring-1 focus-visible:ring-accent [&_svg]:size-3"
        >
          <MessageSquarePlus aria-hidden />
        </button>
        {file.code !== 'D' && (
          <button
            type="button"
            aria-label={t('fileTree.reveal')}
            title={t('fileTree.reveal')}
            onClick={(event) => {
              event.stopPropagation()
              revealInSystem(projectId, file.path)
            }}
            className="inline-flex size-5 items-center justify-center rounded-xs text-muted outline-none hover:bg-raise hover:text-fg focus-visible:ring-1 focus-visible:ring-accent [&_svg]:size-3"
          >
            <FolderOpen aria-hidden />
          </button>
        )}
      </span>

      {hasLineCounts && <ChangeCounts added={file.added} removed={file.removed} zeroFaint />}

      <span
        aria-label={statusTitle}
        title={statusTitle}
        className={cn(
          'w-4 shrink-0 text-center font-mono text-micro font-semibold select-none',
          gitStatusToneClass(file.code),
        )}
      >
        {gitStatusDisplayLetter(file.code)}
      </span>
    </div>
  )
}

function TreeNodes({
  nodes,
  depth,
  collapsedDirs,
  onToggleDir,
  projectId,
  onOpenFile,
}: {
  readonly nodes: readonly WorkingTreeNode[]
  readonly depth: number
  readonly collapsedDirs: ReadonlySet<string>
  readonly onToggleDir: (dirPath: string) => void
  readonly projectId: string | undefined
  readonly onOpenFile?: ((path: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  return (
    <ul>
      {nodes.map((node) => {
        if (node.kind === 'file') {
          return (
            <li key={node.path}>
              <FileRow
                file={node.file}
                projectId={projectId}
                showDir={false}
                depth={depth}
                onOpenFile={onOpenFile}
              />
            </li>
          )
        }
        const open = !collapsedDirs.has(node.path)
        return (
          <li key={node.path}>
            <button
              type="button"
              aria-expanded={open}
              aria-label={open ? t('fileTree.collapse') : t('fileTree.expand')}
              onClick={() => onToggleDir(node.path)}
              style={{ paddingLeft: 6 + depth * 14 }}
              className="flex h-[26px] w-full items-center gap-1 rounded-sm pr-2 text-left text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
            >
              {open ? (
                <ChevronDown aria-hidden className="size-3.5 shrink-0 text-faint" />
              ) : (
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint" />
              )}
              <FolderTypeIcon name={node.label.split('/').at(-1) ?? node.label} expanded={open} />
              <span className="min-w-0 truncate">{node.label}</span>
            </button>
            {open && (
              <TreeNodes
                nodes={node.children}
                depth={depth + 1}
                collapsedDirs={collapsedDirs}
                onToggleDir={onToggleDir}
                projectId={projectId}
                onOpenFile={onOpenFile}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

function ChangeSection({
  title,
  files,
  layout,
  projectId,
  onOpenFile,
}: {
  readonly title: string
  readonly files: readonly GitWorkingFile[]
  readonly layout: GitWorkingLayout
  readonly projectId: string | undefined
  readonly onOpenFile?: ((path: string) => void) | undefined
}) {
  const [open, setOpen] = useState(true)
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(() => new Set())
  const tree = useMemo(
    () => (layout === 'tree' ? buildCompactWorkingTree(files) : []),
    [files, layout],
  )

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  return (
    <section className="py-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex h-7 w-full items-center gap-1 px-2 text-left text-micro font-semibold tracking-[0.03em] text-muted uppercase outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
      >
        {open ? (
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-faint" />
        ) : (
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint" />
        )}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="rounded-full bg-sunk px-1.5 py-0.2 font-mono text-micro font-medium text-muted tabular-nums">
          {files.length}
        </span>
      </button>

      {open &&
        (layout === 'list' ? (
          <ul className="px-1">
            {files.map((file) => (
              <li key={file.path}>
                <FileRow file={file} projectId={projectId} showDir onOpenFile={onOpenFile} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="px-1">
            <TreeNodes
              nodes={tree}
              depth={0}
              collapsedDirs={collapsedDirs}
              onToggleDir={toggleDir}
              projectId={projectId}
              onOpenFile={onOpenFile}
            />
          </div>
        ))}
    </section>
  )
}

export function GitWorkingChanges({
  projectId,
  status,
  loading,
  onRefresh,
  onOpenFile,
  panelExpanded = false,
  onToggleExpand,
  headerLeading,
}: GitWorkingChangesProps) {
  const { t } = useTranslation('session')
  const [query, setQuery] = useState('')
  const [layout, setLayout] = useState<GitWorkingLayout>('list')

  const allFiles = status?.files ?? []
  const filtered = useMemo(() => filterWorkingFiles(allFiles, query), [allFiles, query])
  const sections = useMemo(() => partitionWorkingFiles(filtered), [filtered])

  if (!projectId) {
    return <PanelEmpty>{t('gitGraph.noProject')}</PanelEmpty>
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b-hairline border-hair px-2.5 py-1.5">
        {headerLeading}
        <span className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint"
          />
          <input
            type="search"
            aria-label={t('gitWorking.searchPlaceholder')}
            placeholder={t('gitWorking.searchPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-7 w-full min-w-0 rounded-sm bg-sunk pr-2 pl-7 text-note text-fg outline-none placeholder:text-faint focus:shadow-focus"
          />
        </span>

        <IconButton
          label={t(layout === 'list' ? 'gitWorking.layout.tree' : 'gitWorking.layout.list')}
          title={t(layout === 'list' ? 'gitWorking.layout.tree' : 'gitWorking.layout.list')}
          size="icon-sm"
          onClick={() => setLayout((current) => (current === 'list' ? 'tree' : 'list'))}
        >
          {layout === 'list' ? <FolderTree /> : <List />}
        </IconButton>

        <IconButton
          label={t('gitWorking.refresh')}
          title={t('gitWorking.refresh')}
          size="icon-sm"
          onClick={onRefresh}
        >
          <RefreshCw />
        </IconButton>

        {onToggleExpand && (
          <IconButton
            label={t(panelExpanded ? 'gitGraph.collapse' : 'gitGraph.expand')}
            title={t(panelExpanded ? 'gitGraph.collapse' : 'gitGraph.expand')}
            size="icon-sm"
            onClick={onToggleExpand}
          >
            {panelExpanded ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && status === undefined ? (
          <p role="status" className="px-4 py-3 text-note text-muted">
            {t('gitWorking.loading')}
          </p>
        ) : status && !status.isRepo ? (
          <PanelEmpty>{t('gitGraph.notRepo')}</PanelEmpty>
        ) : allFiles.length === 0 ? (
          <PanelEmpty>{t('gitWorking.clean')}</PanelEmpty>
        ) : filtered.length === 0 ? (
          <PanelEmpty>{t('gitWorking.noMatches')}</PanelEmpty>
        ) : (
          <div className="flex flex-col pb-3">
            {sections.staged.length > 0 && (
              <ChangeSection
                title={t('gitWorking.group.staged')}
                files={sections.staged}
                layout={layout}
                projectId={projectId}
                onOpenFile={onOpenFile}
              />
            )}
            {sections.changes.length > 0 && (
              <ChangeSection
                title={t('gitWorking.group.changes')}
                files={sections.changes}
                layout={layout}
                projectId={projectId}
                onOpenFile={onOpenFile}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
