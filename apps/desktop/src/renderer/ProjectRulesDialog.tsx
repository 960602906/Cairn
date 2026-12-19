/**
 * 项目规则与兼容设置对话框（M14 R-05）。
 *
 * 允许按项目调整：
 * - `readAgentsMd`：是否读取项目指令；
 * - `readScopedRules`：是否按路径/子目录加载 `.cairn/rules`、`.claude/rules` 与子目录 `AGENTS.md`；
 * - `claudeCompatMode`：`CLAUDE.md` 兼容模式（`off` / `fallback` / `merge`）；
 * 并通过 `project.rules.inspect` 只读展示当前项目已发现的规则文件清单。
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ClaudeCompatMode, ProjectRulesInspectResult, ProjectSummary } from '@cairn/protocol'
import { useSessionStore } from './store-context.js'
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './ui/index.js'

const COMPAT_MODES: readonly ClaudeCompatMode[] = ['off', 'fallback', 'merge']

export interface ProjectRulesDialogProps {
  readonly project: ProjectSummary
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

export function ProjectRulesDialog({ project, open, onOpenChange }: ProjectRulesDialogProps) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const updateProject = useSessionStore((s) => s.updateProject)
  const inspectProjectRules = useSessionStore((s) => s.inspectProjectRules)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [inspected, setInspected] = useState<ProjectRulesInspectResult>()

  const readAgentsMd = project.readAgentsMd ?? true
  const readScopedRules = project.readScopedRules ?? true
  const claudeCompatMode: ClaudeCompatMode = project.claudeCompatMode ?? 'fallback'

  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true)
    void inspectProjectRules(project.projectId).then((res) => {
      if (!alive) return
      setInspected(res)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [
    open,
    project.projectId,
    readAgentsMd,
    readScopedRules,
    claudeCompatMode,
    inspectProjectRules,
  ])

  const patch = async (next: {
    readAgentsMd?: boolean
    readScopedRules?: boolean
    claudeCompatMode?: ClaudeCompatMode
  }) => {
    setBusy(true)
    await updateProject(project.projectId, next)
    setBusy(false)
  }

  const totalFiles = (inspected?.rootFiles.length ?? 0) + (inspected?.scopedFiles.length ?? 0)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(520px,calc(100vw-32px))]">
        <DialogTitle>{t('workspace.rules.title')}</DialogTitle>
        <DialogDescription>{t('workspace.rules.description')}</DialogDescription>

        <div className="mt-4 space-y-3 text-note">
          <label className="flex items-center justify-between gap-3">
            <span className="text-fg">{t('workspace.rules.readAgentsMd')}</span>
            <input
              type="checkbox"
              checked={readAgentsMd}
              disabled={busy}
              onChange={(e) => void patch({ readAgentsMd: e.target.checked })}
            />
          </label>

          <label className="flex items-center justify-between gap-3">
            <span className="text-fg">{t('workspace.rules.readScopedRules')}</span>
            <input
              type="checkbox"
              checked={readScopedRules}
              disabled={busy || !readAgentsMd}
              onChange={(e) => void patch({ readScopedRules: e.target.checked })}
            />
          </label>

          <label className="block space-y-1">
            <span className="block text-fg2">{t('workspace.rules.claudeCompat')}</span>
            <select
              aria-label={t('workspace.rules.claudeCompat')}
              value={claudeCompatMode}
              disabled={busy || !readAgentsMd}
              onChange={(e) => void patch({ claudeCompatMode: e.target.value as ClaudeCompatMode })}
              className="w-full rounded-item border border-hair2 bg-sunk px-2.5 py-1.5 text-note text-fg focus:border-accent focus:outline-none"
            >
              {COMPAT_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {t(`workspace.rules.claudeCompat.${mode}`)}
                </option>
              ))}
            </select>
          </label>

          <div className="border-t-hairline border-hair pt-3">
            <div className="mb-1.5 text-caption font-medium text-muted">
              {t('workspace.rules.discovered')}
            </div>
            {loading ? (
              <p className="text-caption text-muted">{t('workspace.rules.loading')}</p>
            ) : totalFiles === 0 ? (
              <p className="text-caption text-muted">{t('workspace.rules.empty')}</p>
            ) : (
              <ul className="max-h-44 space-y-1.5 overflow-y-auto rounded-item bg-sunk p-2">
                {inspected?.rootFiles.map((file) => (
                  <li
                    key={`root:${file.relPath}`}
                    className="flex items-center gap-2 text-caption text-fg"
                  >
                    <Badge tone="accent">{t('workspace.rules.kind.root')}</Badge>
                    <span className="min-w-0 flex-1 truncate font-mono">{file.relPath}</span>
                    {file.truncated && <Badge tone="warn">{t('workspace.rules.truncated')}</Badge>}
                  </li>
                ))}
                {inspected?.scopedFiles.map((file) => (
                  <li
                    key={`scoped:${file.relPath}`}
                    className="flex flex-col gap-0.5 text-caption text-fg"
                  >
                    <div className="flex items-center gap-2">
                      <Badge tone="sunk2">{t(`workspace.rules.kind.${file.kind}`)}</Badge>
                      <span className="min-w-0 flex-1 truncate font-mono">{file.relPath}</span>
                      {file.warning && <Badge tone="warn">{t('workspace.rules.warning')}</Badge>}
                      {file.truncated && (
                        <Badge tone="warn">{t('workspace.rules.truncated')}</Badge>
                      )}
                    </div>
                    {file.paths && file.paths.length > 0 && (
                      <span className="truncate pl-1 font-mono text-micro text-muted">
                        {file.paths.join(', ')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost" size="sm">
              {tc('action.close')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
