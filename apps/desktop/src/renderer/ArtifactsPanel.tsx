/**
 * 右侧工作台「产物」面板（ADR-0059）：
 * - 第一组「Agent 产出」：展示本会话独立产物目录中的文件（按主会话与委派子运行分组），支持预览、
 *   重命名、删除、系统定位、外部打开与另存到工作区；
 * - 第二组「我发送的附件」：从会话用户消息聚合粘贴截图与文件附件（只读），点击定位到原消息。
 */
import {
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  Image as ImageIcon,
  MessageSquare,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { translateError } from '@cairn/i18n'
import {
  RpcError,
  toArtifactVirtualPath,
  type ArtifactEntry,
  type SessionAttachmentEntry,
} from '@cairn/protocol'
import { getMainApi } from './api.js'
import { formatArtifactBytes } from './ArtifactViewer.js'
import { FileTypeIcon } from './file-icons.js'
import type { SessionPanelContext } from './SessionPanels.js'
import {
  Badge,
  Button,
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
  IconButton,
  PanelEmpty,
  PanelSectionTitle,
} from './ui/index.js'

function AttachmentThumbnail({
  blobRef,
  mimeType,
}: {
  readonly blobRef: string
  readonly mimeType: string
}) {
  const [dataUrl, setDataUrl] = useState<string>()

  useEffect(() => {
    const api = getMainApi()
    if (!api) return
    let alive = true
    void api
      .request('attachment.read', { blobRef })
      .then((res) => {
        if (alive) setDataUrl(`data:${mimeType};base64,${res.data}`)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [blobRef, mimeType])

  if (!dataUrl) {
    return (
      <span className="grid size-6 shrink-0 place-items-center rounded-[4px] bg-sunk text-muted [&_svg]:size-3.5">
        <ImageIcon />
      </span>
    )
  }
  return (
    <img
      src={dataUrl}
      alt=""
      aria-hidden
      className="size-6 shrink-0 rounded-[4px] border border-hair object-cover"
    />
  )
}

export function ArtifactsPanel({
  sessionId,
  view,
  active,
  onOpenFile,
  onFileRenamed,
  onFileDeleted,
}: SessionPanelContext) {
  const { t, i18n } = useTranslation('session')
  const { t: tc } = useTranslation()
  const [artifacts, setArtifacts] = useState<readonly ArtifactEntry[]>([])
  const [attachments, setAttachments] = useState<readonly SessionAttachmentEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()

  const [renameTarget, setRenameTarget] = useState<ArtifactEntry | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ArtifactEntry | null>(null)
  const [saveTarget, setSaveTarget] = useState<ArtifactEntry | null>(null)
  const [saveValue, setSaveValue] = useState('')

  const hasProject = view?.info?.projectId !== undefined

  const formatError = useCallback(
    (err: unknown) =>
      err instanceof RpcError
        ? translateError(i18n, { code: err.code, ...(err.params ? { params: err.params } : {}) })
        : err instanceof Error
          ? err.message
          : String(err),
    [i18n],
  )

  const refresh = useCallback(async () => {
    if (!sessionId) return
    const api = getMainApi()
    if (!api) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(undefined)
    try {
      const result = await api.request('artifact.list', { sessionId, watch: active })
      setArtifacts(result.artifacts)
      setAttachments(result.attachments)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setLoading(false)
    }
  }, [formatError, sessionId])

  useEffect(() => {
    if (!active || !sessionId) return
    const api = getMainApi()
    if (!api) {
      setLoading(false)
      return undefined
    }
    void refresh()
    return () => {
      void api.request('artifact.list', { sessionId, watch: false }).catch(() => undefined)
    }
  }, [active, refresh, sessionId])

  useEffect(() => {
    const api = getMainApi()
    if (!api) return
    return api.on('artifact.changed', (event) => {
      if (event.sessionId === sessionId && active) void refresh()
    })
  }, [active, refresh, sessionId])

  const delegationLabels = useMemo(() => {
    const map = new Map<string, string>()
    for (const del of view?.delegations ?? []) {
      const label = del.task.trim() || del.agent.id
      map.set(del.childRunId, label.length > 28 ? `${label.slice(0, 28)}…` : label)
    }
    return map
  }, [view?.delegations])

  const groupedArtifacts = useMemo(() => {
    const rootItems: ArtifactEntry[] = []
    const byRun = new Map<string, ArtifactEntry[]>()
    for (const item of artifacts) {
      if (!item.runId) {
        rootItems.push(item)
      } else {
        const list = byRun.get(item.runId) ?? []
        list.push(item)
        byRun.set(item.runId, list)
      }
    }
    return { rootItems, subruns: [...byRun.entries()] }
  }, [artifacts])

  const openFolder = () => {
    void getMainApi()?.request('artifact.reveal', { sessionId })
  }

  const revealArtifact = (entryPath: string) => {
    void getMainApi()?.request('artifact.reveal', { sessionId, path: entryPath })
  }

  const openExternal = (entryPath: string) => {
    void getMainApi()?.request('artifact.openExternal', { sessionId, path: entryPath })
  }

  const submitRename = async () => {
    if (!renameTarget) return
    const next = renameValue.trim()
    if (next === '' || next === renameTarget.path) {
      setRenameTarget(null)
      return
    }
    const api = getMainApi()
    if (!api) return
    try {
      const result = await api.request('artifact.rename', {
        sessionId,
        from: renameTarget.path,
        to: next,
      })
      onFileRenamed?.(toArtifactVirtualPath(renameTarget.path), toArtifactVirtualPath(result.path))
      setRenameTarget(null)
      await refresh()
    } catch (err) {
      setError(formatError(err))
      setRenameTarget(null)
    }
  }

  const submitDelete = async () => {
    if (!deleteTarget) return
    const api = getMainApi()
    if (!api) return
    try {
      await api.request('artifact.delete', { sessionId, path: deleteTarget.path })
      onFileDeleted?.(toArtifactVirtualPath(deleteTarget.path))
      setDeleteTarget(null)
      await refresh()
    } catch (err) {
      setError(formatError(err))
      setDeleteTarget(null)
    }
  }

  const submitSaveToProject = async () => {
    if (!saveTarget) return
    const next = saveValue.trim()
    if (next === '') return
    const api = getMainApi()
    if (!api) return
    try {
      const saved = await api.request('artifact.saveToProject', {
        sessionId,
        path: saveTarget.path,
        targetPath: next,
      })
      setSaveTarget(null)
      setNotice(t('artifacts.savedNotice', { path: saved.path }))
    } catch (err) {
      setError(formatError(err))
      setSaveTarget(null)
    }
  }

  const jumpToMessage = (messageId: string) => {
    const el = document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  const renderArtifactRow = (entry: ArtifactEntry) => {
    const virtualPath = toArtifactVirtualPath(entry.path)
    const displayPath = entry.runId ? entry.path.replace(/^runs\/[^/]+\//, '') : entry.path
    return (
      <li key={entry.path}>
        <div className="group flex items-center gap-2 rounded-item px-2 py-1.5 hover:bg-hover">
          <button
            type="button"
            onClick={() => onOpenFile?.(virtualPath)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <FileTypeIcon name={entry.name} />
            <span className="min-w-0 flex-1 truncate text-ui text-fg" title={entry.path}>
              {displayPath}
            </span>
            {entry.source === 'plan' && <Badge tone="neutral">{t('artifacts.badge.plan')}</Badge>}
            {entry.source === 'command' && (
              <Badge tone="neutral">{t('artifacts.badge.command')}</Badge>
            )}
            <span className="shrink-0 text-note text-faint tabular-nums">
              {formatArtifactBytes(entry.size)}
            </span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('artifacts.actions')}
                onClick={(event) => event.stopPropagation()}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-raise hover:text-fg focus-visible:opacity-100 data-[state=open]:opacity-100 [&_svg]:size-3.5"
              >
                <MoreHorizontal />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
              <DropdownMenuItem onSelect={() => onOpenFile?.(virtualPath)}>
                <Eye />
                {t('artifacts.preview')}
              </DropdownMenuItem>
              {hasProject && (
                <DropdownMenuItem
                  onSelect={() => {
                    setNotice(undefined)
                    setSaveTarget(entry)
                    setSaveValue(entry.name)
                  }}
                >
                  <FolderInput />
                  {t('artifacts.saveToProject')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => openExternal(entry.path)}>
                <ExternalLink />
                {t('artifacts.openExternal')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => revealArtifact(entry.path)}>
                <FolderOpen />
                {t('artifacts.reveal')}
              </DropdownMenuItem>
              {entry.path !== 'plan.md' && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      setRenameTarget(entry)
                      setRenameValue(entry.path)
                    }}
                  >
                    <Pencil />
                    {t('artifacts.rename')}
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem tone="danger" onSelect={() => setDeleteTarget(entry)}>
                <Trash2 />
                {t('artifacts.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </li>
    )
  }

  const totalEmpty = !loading && artifacts.length === 0 && attachments.length === 0

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b-[0.5px] border-hair px-4 py-2">
        <h3 className="truncate text-ui font-semibold text-fg">{t('sidePanel.artifacts')}</h3>
        <IconButton
          label={t('artifacts.openFolder')}
          title={t('artifacts.openFolder')}
          size="icon-sm"
          onClick={openFolder}
        >
          <FolderOpen />
        </IconButton>
      </div>

      {notice !== undefined && (
        <p
          role="status"
          className="border-b-[0.5px] border-hair bg-sunk px-4 py-1.5 text-note text-fg2"
        >
          {notice}
        </p>
      )}

      {error !== undefined && (
        <p role="alert" className="px-4 py-2 text-note text-danger">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {loading && artifacts.length === 0 && attachments.length === 0 ? (
          <p role="status" className="px-2 py-2 text-note text-muted">
            {t('artifacts.loading')}
          </p>
        ) : totalEmpty ? (
          <PanelEmpty>{t('artifacts.empty')}</PanelEmpty>
        ) : (
          <div className="flex flex-col gap-4">
            <section aria-label={t('artifacts.agentOutputs')} className="flex flex-col gap-1">
              <div className="px-2">
                <PanelSectionTitle title={t('artifacts.agentOutputs')} count={artifacts.length} />
              </div>
              {artifacts.length === 0 ? (
                <p className="px-2 py-1 text-note text-faint">{t('artifacts.outputsEmpty')}</p>
              ) : (
                <>
                  {groupedArtifacts.rootItems.length > 0 && (
                    <div className="flex flex-col gap-0.5">
                      {groupedArtifacts.subruns.length > 0 && (
                        <span className="px-2 pt-1 text-[11px] font-medium text-faint">
                          {t('artifacts.group.root')}
                        </span>
                      )}
                      <ul>{groupedArtifacts.rootItems.map(renderArtifactRow)}</ul>
                    </div>
                  )}
                  {groupedArtifacts.subruns.map(([runId, items]) => (
                    <div key={runId} className="flex flex-col gap-0.5">
                      <span className="px-2 pt-1 text-[11px] font-medium text-faint">
                        {t('artifacts.group.subrun', {
                          label: delegationLabels.get(runId) ?? runId.slice(0, 8),
                        })}
                      </span>
                      <ul>{items.map(renderArtifactRow)}</ul>
                    </div>
                  ))}
                </>
              )}
            </section>

            <section aria-label={t('artifacts.userAttachments')} className="flex flex-col gap-1">
              <div className="px-2">
                <PanelSectionTitle
                  title={t('artifacts.userAttachments')}
                  count={attachments.length}
                />
              </div>
              {attachments.length === 0 ? (
                <p className="px-2 py-1 text-note text-faint">{t('artifacts.attachmentsEmpty')}</p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {attachments.map((att, idx) => (
                    <li key={`${att.messageId}-${att.blobRef}-${idx}`}>
                      <button
                        type="button"
                        title={t('artifacts.jumpToMessage')}
                        onClick={() => jumpToMessage(att.messageId)}
                        className="flex w-full items-center gap-2 rounded-item px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        {att.kind === 'image' ? (
                          <AttachmentThumbnail blobRef={att.blobRef} mimeType={att.mimeType} />
                        ) : (
                          <span className="grid size-6 shrink-0 place-items-center rounded-[4px] bg-sunk text-muted [&_svg]:size-3.5">
                            <Paperclip />
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate text-ui text-fg">{att.name}</span>
                        {att.size > 0 && (
                          <span className="shrink-0 text-note text-faint tabular-nums">
                            {formatArtifactBytes(att.size)}
                          </span>
                        )}
                        <MessageSquare aria-hidden className="size-3.5 shrink-0 text-faint" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>

      <Dialog open={renameTarget !== null} onOpenChange={(next) => !next && setRenameTarget(null)}>
        <DialogContent>
          <DialogTitle>{t('artifacts.renameTitle')}</DialogTitle>
          <DialogDescription>{renameTarget?.path}</DialogDescription>
          <input
            autoFocus
            aria-label={t('artifacts.renameLabel')}
            className="mt-4 h-9 w-full rounded-item bg-sunk px-3 font-mono text-ui text-fg outline-none focus:shadow-[0_0_0_1.5px_var(--accent)]"
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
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
          <DialogTitle>{t('artifacts.deleteTitle')}</DialogTitle>
          <DialogDescription>
            {t('artifacts.deleteConfirm', { name: deleteTarget?.name ?? '' })}
          </DialogDescription>
          <DialogFooter>
            <DialogClose asChild>
              <Button size="lg">{tc('action.cancel')}</Button>
            </DialogClose>
            <Button size="lg" variant="danger" onClick={() => void submitDelete()}>
              {t('artifacts.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={saveTarget !== null} onOpenChange={(next) => !next && setSaveTarget(null)}>
        <DialogContent>
          <DialogTitle>{t('artifacts.saveDialogTitle')}</DialogTitle>
          <DialogDescription>{saveTarget?.path}</DialogDescription>
          <input
            autoFocus
            aria-label={t('artifacts.saveTargetLabel')}
            className="mt-4 h-9 w-full rounded-item bg-sunk px-3 font-mono text-ui text-fg outline-none focus:shadow-[0_0_0_1.5px_var(--accent)]"
            value={saveValue}
            onChange={(event) => setSaveValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                void submitSaveToProject()
              }
            }}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button size="lg">{tc('action.cancel')}</Button>
            </DialogClose>
            <Button size="lg" variant="primary" onClick={() => void submitSaveToProject()}>
              {t('artifacts.saveConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
