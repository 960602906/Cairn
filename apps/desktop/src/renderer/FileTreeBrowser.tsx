/**
 * 可复用的工作空间文件树：懒加载目录、展开/折叠、搜索过滤、
 * 新建文件/目录、重命名、删除、复制路径与在系统文件管理器中定位。
 *
 * 右侧工作台的文件树使用 `variant="panel"`，工具栏收成图标按钮，避免在窄侧栏里
 * 挤成两行文字。数据来自 `fs.*` RPC，只展示当前项目的相对路径。
 */
import {
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FilePlus,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  parseFolderVirtualPath,
  toFolderVirtualPath,
  type FileTreeEntry,
  type ProjectSummary,
} from '@cairn/protocol'
import { getMainApi } from './api.js'
import { FileTypeIcon, FolderTypeIcon } from './file-icons.js'
import { fileDragProps } from './file-drag.js'
import { gitStatusDisplayLetter, gitStatusToneClass } from './git-working-model.js'
import { projectDisplayName } from './project-name.js'
import { lastSegment } from './paths.js'
import {
  buildWorkingTreeDecorationMap,
  refreshGitWorkingStatus,
  useGitWorkingStatus,
} from './use-git-working-status.js'
import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  PanelEmpty,
  Spinner,
} from './ui/index.js'

type Children = Readonly<Record<string, readonly FileTreeEntry[]>>
type Draft = { kind: 'file' | 'dir'; parent: string; value: string }

const join = (parent: string, name: string) => (parent === '' ? name : `${parent}/${name}`)

function ToolbarButton({
  label,
  onClick,
  children,
}: {
  readonly label: string
  readonly onClick: () => void
  readonly children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}

export function FileTreeBrowser({
  project,
  active = true,
  variant = 'dialog',
  refreshKey,
  onOpenFile,
  onFileRenamed,
  onFileDeleted,
}: {
  readonly project: ProjectSummary | undefined
  /** 是否处于打开状态；隐藏时停止重新加载，标签页挂载即视为打开。 */
  readonly active?: boolean
  /** `panel` 使用紧凑工具栏，`dialog` 保留带文字的按钮。 */
  readonly variant?: 'dialog' | 'panel'
  /** 会话运行状态与改动指纹；变化时自动同步文件树上的 Git 改动染色。 */
  readonly refreshKey?: string | number | undefined
  /** 单击文件时打开预览标签。 */
  readonly onOpenFile?: ((path: string) => void) | undefined
  /** 重命名后同步已打开的文件标签。 */
  readonly onFileRenamed?: ((from: string, to: string) => void) | undefined
  /** 删除后关闭受影响的文件标签。 */
  readonly onFileDeleted?: ((path: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const compact = variant === 'panel'
  const { status: gitWorkingStatus } = useGitWorkingStatus(project?.projectId, {
    enabled: compact && active && project !== undefined,
    refreshKey,
  })
  const gitDecorations = useMemo(
    () =>
      buildWorkingTreeDecorationMap(gitWorkingStatus?.isRepo ? gitWorkingStatus.files : undefined),
    [gitWorkingStatus],
  )
  const folderRoots = useMemo(() => project?.folders ?? [], [project?.folders])
  const rootEntries = useMemo<readonly FileTreeEntry[]>(
    () =>
      folderRoots.map((root) => ({
        path: toFolderVirtualPath(root),
        name: lastSegment(root) || root,
        kind: 'dir',
        hidden: false,
      })),
    [folderRoots],
  )
  const [children, setChildren] = useState<Children>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(['']))
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set())
  const [selected, setSelected] = useState('')
  const [query, setQuery] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [renameTarget, setRenameTarget] = useState<FileTreeEntry | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<FileTreeEntry | null>(null)
  /** 已经初始化过的项目 + 隐藏项组合；切到文件标签再回来时不重建树。 */
  const treeKey = useRef<string | undefined>(undefined)

  const childrenRef = useRef(children)
  childrenRef.current = children
  const load = useCallback(
    async (dir: string, force = false) => {
      if (!project) return
      if (!force && childrenRef.current[dir] !== undefined) return
      setLoading((current) => new Set(current).add(dir))
      setError(null)
      try {
        const result = await getMainApi()?.request('fs.list', {
          projectId: project.projectId,
          ...(dir === '' ? {} : { path: dir }),
          showHidden,
        })
        if (result)
          setChildren((current) =>
            force || current[dir] === undefined ? { ...current, [dir]: result.entries } : current,
          )
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setLoading((current) => {
          const next = new Set(current)
          next.delete(dir)
          return next
        })
      }
    },
    [project, showHidden],
  )

  useEffect(() => {
    if (!active || !project) return
    const key = `${project.projectId}\0${showHidden}`
    if (treeKey.current === key) return
    treeKey.current = key
    setChildren({})
    setExpanded(new Set(['', ...rootEntries.map((entry) => entry.path)]))
    setSelected('')
    setQuery('')
    setError(null)
    void load('', true)
    for (const root of rootEntries) void load(root.path, true)
    // 只在新项目、隐藏项开关、副目录变化或面板首次打开时重置。
  }, [active, project?.projectId, showHidden, folderRoots.join('\0')])

  const toggle = (entry: FileTreeEntry) => {
    setSelected(entry.path)
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(entry.path)) next.delete(entry.path)
      else next.add(entry.path)
      return next
    })
    if (!expanded.has(entry.path)) void load(entry.path)
  }

  const refreshDirs = async (dirs: ReadonlySet<string>) => {
    setChildren({})
    const loads = [load('', true)]
    for (const dir of dirs) if (dir !== '') loads.push(load(dir, true))
    await Promise.all(loads)
  }

  const refresh = () => {
    void refreshDirs(expanded)
    if (compact && project) void refreshGitWorkingStatus(project.projectId)
  }

  const runAction = async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const submitDraft = async () => {
    if (!project || !draft || draft.value.trim() === '') return
    const name = draft.value.trim()
    const path = join(draft.parent, name)
    await runAction(async () => {
      await getMainApi()?.request('fs.create', {
        projectId: project.projectId,
        path,
        kind: draft.kind,
      })
      setDraft(null)
      await load(draft.parent, true)
      if (draft.kind === 'dir') {
        setExpanded((current) => new Set(current).add(path))
      }
      setSelected(path)
      if (compact) void refreshGitWorkingStatus(project.projectId)
    })
  }

  const submitRename = async () => {
    if (!project || !renameTarget || renameValue.trim() === '') return
    const to = join(renameTarget.path.split('/').slice(0, -1).join('/'), renameValue.trim())
    await runAction(async () => {
      await getMainApi()?.request('fs.rename', {
        projectId: project.projectId,
        from: renameTarget.path,
        to,
      })
      onFileRenamed?.(renameTarget.path, to)
      let nextExpanded = expanded
      if (renameTarget.kind === 'dir') {
        const prefix = `${renameTarget.path}/`
        nextExpanded = new Set(
          [...expanded].map((dir) =>
            dir === renameTarget.path
              ? to
              : dir.startsWith(prefix)
                ? `${to}/${dir.slice(prefix.length)}`
                : dir,
          ),
        )
        setExpanded(nextExpanded)
      }
      setRenameTarget(null)
      await refreshDirs(nextExpanded)
      setSelected(to)
      if (compact) void refreshGitWorkingStatus(project.projectId)
    })
  }

  const submitDelete = async () => {
    if (!project || !deleteTarget) return
    await runAction(async () => {
      await getMainApi()?.request('fs.delete', {
        projectId: project.projectId,
        path: deleteTarget.path,
      })
      onFileDeleted?.(deleteTarget.path)
      const prefix = `${deleteTarget.path}/`
      const nextExpanded = new Set(
        [...expanded].filter((dir) => dir !== deleteTarget.path && !dir.startsWith(prefix)),
      )
      setExpanded(nextExpanded)
      setDeleteTarget(null)
      await refreshDirs(nextExpanded)
      if (compact) void refreshGitWorkingStatus(project.projectId)
    })
  }

  const copyPath = (path: string) => {
    const folder = parseFolderVirtualPath(path)
    const full = folder
      ? join(folder.root, folder.relative)
      : project
        ? `${project.path.replace(/[\\/]+$/, '')}/${path}`
        : path
    void navigator.clipboard?.writeText(full)
  }

  const reveal = (path?: string) => {
    if (!project) return
    void getMainApi()?.request('fs.reveal', {
      projectId: project.projectId,
      ...(path ? { path } : {}),
    })
  }

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (needle === '') return children
    const filtered: Record<string, FileTreeEntry[]> = {}
    for (const [dir, entries] of Object.entries(children)) {
      filtered[dir] = entries.filter((entry) => entry.name.toLowerCase().includes(needle))
    }
    filtered['\0roots'] = rootEntries.filter(
      (entry) =>
        query.trim() === '' || entry.name.toLowerCase().includes(query.trim().toLowerCase()),
    )
    return filtered
  }, [children, query, rootEntries])

  const renderRows = (dir: string, depth: number): ReactNode => {
    const entries = visible[dir] ?? []
    const isRoot = dir === '\0roots'
    return entries.map((entry) => {
      const isDir = entry.kind === 'dir'
      const isExpanded = expanded.has(entry.path)
      const isLoading = loading.has(entry.path)
      const gitFile = isDir ? undefined : gitDecorations.fileMap.get(entry.path)
      const dirDirty = isDir && gitDecorations.dirtyDirs.has(entry.path)
      return (
        <li key={entry.path}>
          <div
            {...fileDragProps(entry.path, entry.kind)}
            className={cn(
              'group flex h-[28px] cursor-default items-center gap-1 rounded-sm pr-1 text-note',
              selected === entry.path ? 'bg-accent-soft text-fg' : 'text-fg2 hover:bg-hover',
              entry.hidden && 'opacity-65',
            )}
            style={{ paddingLeft: 4 + depth * 14 }}
            onClick={() => {
              setSelected(entry.path)
              if (!isDir) onOpenFile?.(entry.path)
            }}
            onDoubleClick={() => {
              if (isDir) toggle(entry)
            }}
          >
            <button
              type="button"
              aria-label={isExpanded ? t('fileTree.collapse') : t('fileTree.expand')}
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded hover:bg-raise',
                !isDir && 'invisible',
              )}
              onClick={(event) => {
                event.stopPropagation()
                toggle(entry)
              }}
            >
              {isLoading ? (
                <Spinner className="size-3" />
              ) : (
                <ChevronRight
                  className={cn('size-3.5 transition-transform', isExpanded && 'rotate-90')}
                />
              )}
            </button>
            {isDir ? (
              <FolderTypeIcon name={entry.name} expanded={isExpanded} />
            ) : (
              <FileTypeIcon name={entry.name} />
            )}
            <span
              className={cn(
                'min-w-0 flex-1 truncate',
                gitFile !== undefined && gitStatusToneClass(gitFile.code),
              )}
              title={entry.path}
            >
              {entry.name}
              {isRoot && (
                <span className="shrink-0 rounded-xs bg-accent-soft px-1 text-micro text-muted">
                  {t('fileTree.secondaryFolder')}
                </span>
              )}
            </span>
            {dirDirty && (
              <span
                data-git-dirty-dir=""
                title={t('fileTree.gitModified')}
                aria-label={t('fileTree.gitModified')}
                className="mr-1 size-1.5 shrink-0 rounded-full bg-warn"
              />
            )}
            {gitFile !== undefined && (
              <span
                data-git-status={gitFile.code}
                title={t(`gitWorking.status.${gitFile.code}`)}
                aria-label={t(`gitWorking.status.${gitFile.code}`)}
                className={cn(
                  'w-4 shrink-0 text-center font-mono text-micro font-semibold select-none',
                  gitStatusToneClass(gitFile.code),
                )}
              >
                {gitStatusDisplayLetter(gitFile.code)}
              </span>
            )}
            {!isRoot && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={t('fileTree.actions')}
                    onClick={(event) => event.stopPropagation()}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-xs text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-raise hover:text-fg focus-visible:opacity-100 data-[state=open]:opacity-100 [&_svg]:size-3.5"
                  >
                    <MoreHorizontal />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" onClick={(event) => event.stopPropagation()}>
                  <DropdownMenuItem
                    onSelect={() => {
                      setRenameTarget(entry)
                      setRenameValue(entry.name)
                    }}
                  >
                    <Pencil />
                    {t('fileTree.rename')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => copyPath(entry.path)}>
                    <Copy />
                    {t('fileTree.copyPath')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => reveal(entry.path)}>
                    <FolderOpen />
                    {t('fileTree.reveal')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem tone="danger" onSelect={() => setDeleteTarget(entry)}>
                    <Trash2 />
                    {t('fileTree.delete')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {isDir && isExpanded ? <ul>{renderRows(entry.path, depth + 1)}</ul> : null}
        </li>
      )
    })
  }

  const parentDir = selected === '' ? '' : selected.split('/').slice(0, -1).join('/')
  const selectedEntry =
    selected === '' ? undefined : children[parentDir]?.find((entry) => entry.path === selected)
  const draftParent = selectedEntry?.kind === 'dir' ? selectedEntry.path : parentDir

  return (
    <div className="flex h-full min-h-0 flex-col">
      {compact ? (
        <div className="flex shrink-0 items-center gap-1 border-b-hairline border-hair px-2 py-1.5">
          <span className="relative min-w-16 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint"
            />
            <input
              aria-label={t('fileTree.search')}
              placeholder={t('fileTree.searchPanelPlaceholder')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-7 w-full min-w-0 rounded-sm bg-sunk pr-2 pl-7 text-note text-fg outline-none placeholder:text-faint focus:shadow-focus"
            />
          </span>
          <ToolbarButton
            label={t('fileTree.newFile')}
            onClick={() => setDraft({ kind: 'file', parent: draftParent, value: '' })}
          >
            <FilePlus />
          </ToolbarButton>
          <ToolbarButton
            label={t('fileTree.newFolder')}
            onClick={() => setDraft({ kind: 'dir', parent: draftParent, value: '' })}
          >
            <FolderPlus />
          </ToolbarButton>
          <ToolbarButton label={t('fileTree.refresh')} onClick={refresh}>
            <RefreshCw />
          </ToolbarButton>
          <ToolbarButton
            label={t(showHidden ? 'fileTree.hideHidden' : 'fileTree.showHidden')}
            onClick={() => setShowHidden((current) => !current)}
          >
            {showHidden ? <EyeOff /> : <Eye />}
          </ToolbarButton>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-2 border-b-hairline border-hair px-3 py-2">
          <input
            aria-label={t('fileTree.search')}
            placeholder={t('fileTree.searchPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-7 min-w-0 flex-1 rounded-sm bg-sunk px-2 text-note text-fg outline-none placeholder:text-faint focus:shadow-focus"
          />
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('fileTree.newFile')}
            onClick={() => setDraft({ kind: 'file', parent: draftParent, value: '' })}
          >
            <FilePlus />
            {t('fileTree.newFile')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('fileTree.newFolder')}
            onClick={() => setDraft({ kind: 'dir', parent: draftParent, value: '' })}
          >
            <FolderPlus />
            {t('fileTree.newFolder')}
          </Button>
          <ToolbarButton label={t('fileTree.refresh')} onClick={refresh}>
            <RefreshCw />
          </ToolbarButton>
          <ToolbarButton
            label={t(showHidden ? 'fileTree.hideHidden' : 'fileTree.showHidden')}
            onClick={() => setShowHidden((current) => !current)}
          >
            {showHidden ? <EyeOff /> : <Eye />}
          </ToolbarButton>
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="shrink-0 border-b-hairline border-hair px-4 py-2 text-note text-danger"
        >
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {!project ? (
          <PanelEmpty icon={<FolderOpen />} className="px-2">
            {t('fileTree.noProject')}
          </PanelEmpty>
        ) : loading.has('') && children[''] === undefined ? (
          <p role="status" className="px-3 py-2 text-note text-muted">
            {t('fileTree.loading')}
          </p>
        ) : (visible[''] ?? []).length === 0 && rootEntries.length === 0 ? (
          <p className="px-3 py-2 text-note text-faint">
            {t(query.trim() === '' ? 'fileTree.empty' : 'fileTree.noMatches')}
          </p>
        ) : (
          <ul>
            {rootEntries.length > 0 && renderRows('\0roots', 0)}
            {renderRows('', 0)}
          </ul>
        )}
      </div>

      {!compact && (
        <footer className="flex shrink-0 items-center gap-2 border-t-hairline border-hair px-4 py-2 text-micro text-faint">
          <span className="truncate" title={project?.path}>
            {project?.path ?? t('fileTree.noProject')}
          </span>
          <span className="ml-auto shrink-0">{t('fileTree.hint')}</span>
        </footer>
      )}

      <Dialog open={draft !== null} onOpenChange={(next) => !next && setDraft(null)}>
        <DialogContent>
          <DialogTitle>
            {t(draft?.kind === 'dir' ? 'fileTree.newFolder' : 'fileTree.newFile')}
          </DialogTitle>
          <DialogDescription>
            {draft?.parent || projectDisplayName(project, tc('project.defaultName'))}
          </DialogDescription>
          <input
            autoFocus
            aria-label={t('fileTree.name')}
            className="mt-4 h-9 w-full rounded-item bg-sunk px-3 text-ui text-fg outline-none focus:shadow-focus"
            value={draft?.value ?? ''}
            onChange={(event) =>
              setDraft((current) => (current ? { ...current, value: event.target.value } : current))
            }
            onKeyDown={(event) => {
              // 输入法组字时的 Enter 属于候选词确认，不提交。
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submitDraft()
            }}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button size="lg">{tc('action.cancel')}</Button>
            </DialogClose>
            <Button size="lg" variant="primary" onClick={() => void submitDraft()}>
              {tc('action.ok')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renameTarget !== null} onOpenChange={(next) => !next && setRenameTarget(null)}>
        <DialogContent>
          <DialogTitle>{t('fileTree.rename')}</DialogTitle>
          <DialogDescription>{renameTarget?.path}</DialogDescription>
          <input
            autoFocus
            aria-label={t('fileTree.name')}
            className="mt-4 h-9 w-full rounded-item bg-sunk px-3 text-ui text-fg outline-none focus:shadow-focus"
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
              // 输入法组字时的 Enter 属于候选词确认，不提交。
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submitRename()
            }}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button size="lg">{tc('action.cancel')}</Button>
            </DialogClose>
            <Button size="lg" variant="primary" onClick={() => void submitRename()}>
              {tc('action.ok')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(next) => !next && setDeleteTarget(null)}>
        <DialogContent tone="danger">
          <DialogTitle>{t('fileTree.deleteTitle', { name: deleteTarget?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('fileTree.deleteDescription')}</DialogDescription>
          <DialogFooter>
            <DialogClose asChild>
              <Button size="lg">{tc('action.cancel')}</Button>
            </DialogClose>
            <Button size="lg" variant="danger" onClick={() => void submitDelete()}>
              {t('fileTree.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
