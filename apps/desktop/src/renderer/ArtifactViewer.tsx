/**
 * 右侧工作台会话产物预览（ADR-0059）：
 * - Markdown 支持「预览」（GFM + 代码块）与「源码」切换；
 * - 图片直接内嵌展示；
 * - 纯文本 / 代码使用 `CodeCard` 语法高亮；
 * - HTML 显示安全提示并支持系统浏览器打开；PDF 与其他二进制文件提供系统应用打开、定位与另存到项目。
 */
import { ExternalLink, FolderInput, FolderOpen } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import { translateError } from '@cairn/i18n'
import { RpcError, type ArtifactContent } from '@cairn/protocol'
import { getMainApi } from './api.js'
import { CodeCard } from './CodeCard.js'
import { FileTypeIcon } from './file-icons.js'
import { HtmlSandboxPreview } from './HtmlSandboxPreview.js'
import { languageForPath } from './languages.js'
import { Markdown } from './Markdown.js'
import { lastSegment } from './paths.js'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  IconButton,
  SegmentedControl,
} from './ui/index.js'

export function formatArtifactBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const isMarkdownPath = (filePath: string) => /\.(?:md|markdown)$/i.test(filePath)
const isHtmlPath = (filePath: string) => /\.(?:html|htm)$/i.test(filePath)

export function ArtifactViewer({
  sessionId,
  path,
  view,
}: {
  readonly sessionId: string
  readonly path: string
  readonly view: SessionView | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const { t: tc } = useTranslation()
  const [content, setContent] = useState<ArtifactContent>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [mode, setMode] = useState<'preview' | 'source'>('preview')
  const [saveOpen, setSaveOpen] = useState(false)
  const [targetPath, setTargetPath] = useState('')
  const [notice, setNotice] = useState<string>()

  const markdown = isMarkdownPath(path)
  const html = isHtmlPath(path)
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

  const load = useCallback(async () => {
    const api = getMainApi()
    if (!api) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(undefined)
    try {
      const result = await api.request('artifact.read', { sessionId, path })
      setContent(result.content)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setLoading(false)
    }
  }, [formatError, path, sessionId])

  useEffect(() => {
    setMode('preview')
    setNotice(undefined)
    void load()
  }, [load])

  useEffect(() => {
    const api = getMainApi()
    if (!api) return
    return api.on('artifact.changed', (event) => {
      if (event.sessionId === sessionId) void load()
    })
  }, [load, sessionId])

  const reveal = () => {
    void getMainApi()?.request('artifact.reveal', { sessionId, path })
  }

  const openExternal = () => {
    void getMainApi()?.request('artifact.openExternal', { sessionId, path })
  }

  const openSaveDialog = () => {
    setTargetPath(lastSegment(path))
    setNotice(undefined)
    setSaveOpen(true)
  }

  const submitSaveToProject = async () => {
    const trimmed = targetPath.trim()
    if (trimmed === '') return
    const api = getMainApi()
    if (!api) return
    try {
      const saved = await api.request('artifact.saveToProject', {
        sessionId,
        path,
        targetPath: trimmed,
      })
      setSaveOpen(false)
      setNotice(t('artifacts.savedNotice', { path: saved.path }))
    } catch (err) {
      setError(formatError(err))
      setSaveOpen(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b-hairline border-hair px-3 py-1.5">
        <FileTypeIcon name={lastSegment(path)} />
        <span className="min-w-0 flex-1 truncate font-mono text-note text-fg" title={path}>
          {path}
        </span>
        {content !== undefined && (
          <span className="shrink-0 text-note text-faint tabular-nums">
            {formatArtifactBytes(content.size)}
          </span>
        )}
        {(markdown || html) && content?.kind === 'text' && (
          <SegmentedControl
            label={t('artifacts.preview')}
            value={mode}
            options={[
              { value: 'preview', label: t('artifacts.preview') },
              { value: 'source', label: t('artifacts.source') },
            ]}
            onChange={setMode}
          />
        )}
        {hasProject && (
          <IconButton
            label={t('artifacts.saveToProject')}
            title={t('artifacts.saveToProject')}
            size="icon-sm"
            onClick={openSaveDialog}
          >
            <FolderInput />
          </IconButton>
        )}
        <IconButton
          label={t('artifacts.openExternal')}
          title={t('artifacts.openExternal')}
          size="icon-sm"
          onClick={openExternal}
        >
          <ExternalLink />
        </IconButton>
        <IconButton
          label={t('artifacts.reveal')}
          title={t('artifacts.reveal')}
          size="icon-sm"
          onClick={reveal}
        >
          <FolderOpen />
        </IconButton>
      </div>

      {notice !== undefined && (
        <p
          role="status"
          className="border-b-hairline border-hair bg-sunk px-3 py-1.5 text-note text-fg2"
        >
          {notice}
        </p>
      )}

      {error !== undefined && (
        <p role="alert" className="px-4 py-3 text-note text-danger">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {loading && content === undefined && error === undefined && (
          <p role="status" className="px-4 py-3 text-note text-muted">
            {t('artifacts.loading')}
          </p>
        )}

        {content?.kind === 'image' && (
          <div className="flex min-h-full items-center justify-center p-4">
            <img
              src={content.dataUrl}
              alt={lastSegment(path)}
              className="max-h-full max-w-full rounded-item border-hairline border-hair bg-sunk object-contain"
            />
          </div>
        )}

        {content?.kind === 'text' && (
          <div className="flex flex-col">
            {html && (
              <div className="flex items-center justify-between gap-2 border-b-hairline border-hair bg-sunk px-3 py-2 text-note text-muted">
                <span>{t('artifacts.htmlBanner')}</span>
                <Button size="sm" variant="ghost" onClick={openExternal}>
                  <ExternalLink />
                  {t('artifacts.openExternal')}
                </Button>
              </div>
            )}
            {content.truncated && (
              <p className="border-b-hairline border-hair bg-sunk px-3 py-1.5 text-note text-muted">
                {t('artifacts.truncated')}
              </p>
            )}
            {markdown && mode === 'preview' ? (
              <div className="px-4 py-3">
                <Markdown text={content.text} sessionId={sessionId} codeWrap />
              </div>
            ) : html && mode === 'preview' ? (
              <div className="p-3">
                <HtmlSandboxPreview html={content.text} title={lastSegment(path)} maxHeight={960} />
              </div>
            ) : (
              <div className="p-2">
                <CodeCard
                  code={content.text}
                  language={languageForPath(path)}
                  path={path}
                  defaultWrap
                />
              </div>
            )}
          </div>
        )}

        {content?.kind === 'other' && (
          <div className="flex flex-col items-start gap-3 px-4 py-6">
            <p className="text-note text-muted">{t('artifacts.binaryHint')}</p>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="primary" onClick={openExternal}>
                <ExternalLink />
                {t('artifacts.openExternal')}
              </Button>
              <Button size="sm" variant="ghost" onClick={reveal}>
                <FolderOpen />
                {t('artifacts.reveal')}
              </Button>
            </div>
          </div>
        )}
      </div>

      <Dialog open={saveOpen} onOpenChange={(next) => !next && setSaveOpen(false)}>
        <DialogContent>
          <DialogTitle>{t('artifacts.saveDialogTitle')}</DialogTitle>
          <DialogDescription>{path}</DialogDescription>
          <input
            autoFocus
            aria-label={t('artifacts.saveTargetLabel')}
            className="mt-4 h-9 w-full rounded-item bg-sunk px-3 font-mono text-ui text-fg outline-none focus:shadow-focus"
            value={targetPath}
            onChange={(event) => setTargetPath(event.target.value)}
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
