/** 技能页的详情抽屉、安装预览与卸载确认（M11-06 从 SkillsSettings.tsx 拆出）。 */
import { ChevronRight, Trash2, TriangleAlert, X } from 'lucide-react'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { SkillDetail, SkillFileInfo, SkillInstallSource, SkillSummary } from '@cairn/protocol'
import { CopyButton } from '../CopyButton.js'
import { FileTypeIcon } from '../file-icons.js'
import { Markdown } from '../Markdown.js'
import {
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DrawerContent,
  IconButton,
  Switch,
} from '../ui/index.js'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function FileList({
  files,
  truncated,
}: {
  readonly files: readonly SkillFileInfo[]
  readonly truncated?: true | undefined
}) {
  const { t } = useTranslation('settings')
  if (files.length === 0) return <p className="text-note text-muted">{t('skills.files.empty')}</p>
  return (
    <>
      <ul className="flex flex-col gap-1">
        {files.map((file) => (
          <li
            key={file.path}
            data-script-file={file.script ? '' : undefined}
            className="flex min-w-0 items-center gap-2 text-note text-fg2"
          >
            <FileTypeIcon name={file.path} />
            <span className="truncate font-mono [font-variant-ligatures:none]">{file.path}</span>
            {file.script && (
              <span className="shrink-0 rounded-full bg-sunk2 px-1.5 py-0.5 text-micro text-fg2">
                {t('skills.files.script')}
              </span>
            )}
            <span className="ml-auto shrink-0 tabular text-caption text-faint">
              {formatBytes(file.bytes)}
            </span>
          </li>
        ))}
      </ul>
      {truncated && <p className="mt-1 text-note text-muted">{t('skills.files.truncated')}</p>}
    </>
  )
}

export interface SkillsDialogsProps {
  readonly detail: { readonly skill: SkillSummary; readonly data?: SkillDetail } | undefined
  readonly onCloseDetail: (restore?: boolean) => void
  readonly restoreFocus: RefObject<boolean>
  readonly detailTrigger: RefObject<HTMLElement | undefined>
  readonly sourceLabel: (skill: SkillSummary) => string
  readonly onToggleDetail: (enabled: boolean) => void
  readonly onUninstall: (skill: SkillSummary) => void
  readonly scriptFiles: readonly SkillFileInfo[]
  readonly onExpandScripts: () => void
  readonly onOpenPermissions?: (() => void) | undefined
  readonly usage: string | undefined
  readonly detailSkill: SkillSummary | undefined
  readonly filesOpen: boolean
  readonly onFilesOpenChange: (open: boolean) => void
  readonly filesRef: RefObject<HTMLDivElement | null>
  readonly preview: { readonly source: SkillInstallSource; readonly skill: SkillDetail } | undefined
  readonly onClosePreview: () => void
  readonly installing: boolean
  readonly onConfirmInstall: () => void
  readonly uninstalling: readonly SkillSummary[]
  readonly onUninstallingChange: (skills: readonly SkillSummary[]) => void
  readonly onConfirmUninstall: () => void
}

/** 详情抽屉与两个确认弹窗；状态仍由 SkillsSettings 持有。 */
export function SkillsDialogs(props: SkillsDialogsProps) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const {
    detail,
    onCloseDetail: closeDetail,
    restoreFocus,
    detailTrigger,
    sourceLabel,
    onToggleDetail: toggleDetail,
    scriptFiles,
    onExpandScripts: expandScripts,
    onOpenPermissions,
    usage,
    detailSkill,
    filesOpen,
    onFilesOpenChange: setFilesOpen,
    filesRef,
    preview,
    onClosePreview,
    installing,
    onConfirmInstall: confirmInstall,
    uninstalling,
    onUninstallingChange: setUninstalling,
    onConfirmUninstall: confirmUninstall,
  } = props
  const setPreview = (next: undefined) => {
    if (next === undefined) onClosePreview()
  }
  return (
    <>
      <Dialog
        open={detail !== undefined}
        modal={false}
        onOpenChange={(open) => {
          if (!open) closeDetail()
        }}
      >
        {detail && (
          // 右侧抽屉：标题行固定，正文在自己的区域滚动；不锁滚动、不加遮罩，左侧列表仍可点击。
          <DrawerContent
            aria-label={t('skills.drawerAria', { name: detail.skill.name })}
            onPointerDownOutside={(event) => event.preventDefault()}
            onFocusOutside={(event) => event.preventDefault()}
            onInteractOutside={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              if (!restoreFocus.current) return
              const target = detailTrigger.current
              if (target !== undefined && target.isConnected) target.focus()
            }}
          >
            <div className="flex shrink-0 items-start gap-3">
              <div className="min-w-0 flex-1">
                <DialogTitle className="truncate">{detail.skill.name}</DialogTitle>
                <DialogDescription>
                  {t('skills.detail.description', {
                    source: sourceLabel(detail.skill),
                    sha: detail.skill.sha256.slice(0, 8),
                  })}
                </DialogDescription>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 pt-1">
                <Switch
                  checked={detail.skill.enabled}
                  aria-label={t('skills.enabledAria', { name: detail.skill.name })}
                  title={t('skills.enabled')}
                  onCheckedChange={(enabled) => void toggleDetail(enabled)}
                />
                {detail.skill.source === 'user' && (
                  <IconButton
                    label={t('skills.uninstallAria', { name: detail.skill.name })}
                    size="icon-sm"
                    className="hover:bg-danger-soft hover:text-danger"
                    onClick={() => {
                      setUninstalling([detail.skill])
                      closeDetail(false)
                    }}
                  >
                    <Trash2 />
                  </IconButton>
                )}
                <DialogClose asChild>
                  <IconButton label={tc('action.close')} size="icon-sm">
                    <X />
                  </IconButton>
                </DialogClose>
              </div>
            </div>

            {scriptFiles.length > 0 && (
              <div className="mt-4 flex shrink-0 items-start gap-2 rounded-card bg-warn-soft px-3 py-2 text-warn">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={expandScripts}
                    className="block w-full cursor-pointer text-left text-note leading-relaxed outline-none hover:opacity-90 focus-visible:ring-1 focus-visible:ring-warn"
                  >
                    {t(
                      scriptFiles.length === 1
                        ? 'skills.scripts.hintOne'
                        : 'skills.scripts.hintOther',
                      { n: scriptFiles.length },
                    )}
                  </button>
                  {onOpenPermissions !== undefined && (
                    <button
                      type="button"
                      onClick={onOpenPermissions}
                      className="mt-1 cursor-pointer text-note font-medium underline underline-offset-2 outline-none focus-visible:ring-1 focus-visible:ring-warn"
                    >
                      {t('skills.scripts.permissions')}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="mt-4 flex shrink-0 items-start gap-1.5" data-skill-usage>
              <p className="min-w-0 flex-1 text-note leading-relaxed text-fg2">{usage}</p>
              {detailSkill !== undefined && detailSkill.enabled && !detailSkill.shadowed && (
                <CopyButton
                  text={`/${detailSkill.name} `}
                  className="ml-0.5 text-muted hover:bg-hover hover:text-fg"
                />
              )}
            </div>

            <div
              data-skill-body
              className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-card bg-paper px-4 py-3 text-ui text-fg2 shadow-hair2"
            >
              {detail.data ? (
                <Markdown text={detail.data.body} />
              ) : (
                <p className="text-note text-muted">{t('skills.detail.loading')}</p>
              )}
            </div>
            {detail.data && (
              <Collapsible open={filesOpen} onOpenChange={setFilesOpen} className="mt-3 shrink-0">
                <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 rounded-item py-1 text-left text-ui font-medium text-fg outline-none hover:text-fg2 focus-visible:ring-1 focus-visible:ring-accent">
                  <ChevronRight
                    aria-hidden
                    className={cn(
                      'size-3.5 shrink-0 text-faint transition-transform',
                      filesOpen && 'rotate-90',
                    )}
                  />
                  {t('skills.files')}
                  <span className="tabular text-note font-normal text-faint">
                    {detail.data.files.length}
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div ref={filesRef} className="mt-1.5 max-h-40 overflow-y-auto pr-1">
                    <FileList files={detail.data.files} truncated={detail.skill.filesTruncated} />
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
          </DrawerContent>
        )}
      </Dialog>

      <Dialog
        open={preview !== undefined}
        onOpenChange={(open) => {
          if (!open) setPreview(undefined)
        }}
      >
        {preview && (
          <DialogContent className="w-[min(560px,calc(100vw-32px))]">
            <DialogTitle>
              {t('skills.install.preview.title', { name: preview.skill.name })}
            </DialogTitle>
            <DialogDescription>
              {t('skills.install.preview.description', {
                kind:
                  preview.source.kind === 'directory'
                    ? t('skills.install.directory')
                    : t('skills.install.zip'),
                path: preview.source.path,
              })}
            </DialogDescription>
            <p className="mt-2 text-ui text-fg2">{preview.skill.description}</p>
            <div className="mt-4 max-h-56 overflow-y-auto rounded-card bg-paper px-4 py-3 text-ui text-fg2 shadow-hair2">
              <Markdown text={preview.skill.body} />
            </div>
            <p className="mt-3 text-note text-muted">
              {t('skills.install.preview.files', {
                files: preview.skill.files.length,
              })}
            </p>
            <FileList files={preview.skill.files} truncated={preview.skill.filesTruncated} />
            {preview.skill.hasScripts && (
              <p className="mt-3 text-note text-muted">{t('skills.install.preview.scripts')}</p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button size="lg">{tc('action.cancel')}</Button>
              </DialogClose>
              <Button
                size="lg"
                variant="primary"
                disabled={installing}
                onClick={() => void confirmInstall()}
              >
                {t('skills.install.preview.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <ConfirmDialog
        open={uninstalling.length > 0}
        onOpenChange={(open) => {
          if (!open) setUninstalling([])
        }}
        tone="danger"
        icon={<TriangleAlert />}
        title={
          uninstalling.length === 1 && uninstalling[0]
            ? t('skills.uninstall.title', { name: uninstalling[0].name })
            : t('skills.batch.uninstallTitle', { count: uninstalling.length })
        }
        description={
          uninstalling.length === 1
            ? t('skills.uninstall.description')
            : t('skills.batch.uninstallDescription')
        }
        cancelLabel={tc('action.cancel')}
        confirmLabel={t('skills.uninstall.confirm')}
        buttonSize="lg"
        onConfirm={confirmUninstall}
      />
    </>
  )
}
