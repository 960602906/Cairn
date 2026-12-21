/**
 * 设置页“MCP 服务”（M3-10，管理界面 §10.2）：列表、添加 / 编辑、详情、工具权限与连接日志。
 *
 * - 配置里不保存环境变量值与令牌；界面只显示“已设置”，留空表示保持原值。
 * - 保存后立即连接，返回的详情带着当前工具列表；连接状态变化由 `mcp.status` 推动刷新。
 * - 工具默认 `network` / `ask`，用户可以按工具修改类别与默认效果。
 */
import { Cloud, ListChecks, Plus, TriangleAlert, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  McpAuthKind,
  McpLogEntry,
  McpServerDetail,
  McpServerKind,
  McpServerSummary,
  McpToolSummary,
  PermissionEffect,
  ToolCategory,
} from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  IconButton,
  Spinner,
  Switch,
} from '../ui/index.js'
import { Field, inputClass, selectClass, SettingsCard, SettingsEmpty } from './Field.js'
import { ListFilter } from './ListFilter.js'
import { SettingsHeader } from './SettingsPage.js'
import { McpGlyph } from './SettingIcons.js'
import { McpMarketDialog } from './McpMarketDialog.js'
import { useSettingsData } from './settings-data-cache.js'
import {
  AUTH_KINDS,
  emptyForm,
  formOf,
  inputOf,
  McpToolLoadingCard,
  ServerCard,
  ToolRow,
  type EnvDraft,
  type FormState,
} from './mcp-settings-parts.js'

export function McpSettings() {
  const { t, i18n } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const listMcpServers = useSessionStore((s) => s.listMcpServers)
  const getMcpServer = useSessionStore((s) => s.getMcpServer)
  const addMcpServer = useSessionStore((s) => s.addMcpServer)
  const updateMcpServer = useSessionStore((s) => s.updateMcpServer)
  const removeMcpServer = useSessionStore((s) => s.removeMcpServer)
  const reconnectMcpServer = useSessionStore((s) => s.reconnectMcpServer)
  const setMcpServerEnabled = useSessionStore((s) => s.setMcpServerEnabled)
  const setMcpTool = useSessionStore((s) => s.setMcpTool)
  const mcpLogs = useSessionStore((s) => s.mcpLogs)
  const onMcpStatus = useSessionStore((s) => s.onMcpStatus)
  const mcpToolLoadingMode = useSessionStore((s) => s.settings?.mcpToolLoadingMode) ?? 'auto'
  const mcpLazyLoadThreshold = useSessionStore((s) => s.settings?.mcpLazyLoadThreshold) ?? 15
  const updateSettings = useSessionStore((s) => s.updateSettings)

  const {
    value: serverData,
    failed: serversFailed,
    reload: reloadServers,
  } = useSettingsData('settings:mcp', listMcpServers)
  const servers = serverData ?? []
  const load = useCallback(async () => {
    await reloadServers()
  }, [reloadServers])
  const [form, setForm] = useState<FormState | undefined>()
  const [saving, setSaving] = useState(false)
  const [detail, setDetail] = useState<McpServerDetail | undefined>()
  const [logs, setLogs] = useState<readonly McpLogEntry[]>([])
  const [deleting, setDeleting] = useState<readonly McpServerSummary[]>([])
  const [query, setQuery] = useState('')
  const [batchMode, setBatchMode] = useState(false)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(false)
  const [marketOpen, setMarketOpen] = useState(false)

  const normalized = query.trim().toLocaleLowerCase()
  const visible =
    normalized === ''
      ? servers
      : servers.filter((server) =>
          [
            server.name,
            t(`mcp.kind.${server.kind}`),
            t(`mcp.status.${server.status}`),
            t('mcp.summary', { count: server.toolCount }),
            server.error ? `${server.error.code} ${server.error.message}` : '',
          ]
            .join(' ')
            .toLocaleLowerCase()
            .includes(normalized),
        )
  const selectedServers = visible.filter((server) => selected.includes(server.serverId))
  const allVisibleSelected =
    visible.length > 0 && visible.every((server) => selected.includes(server.serverId))

  const loadDetail = useCallback(
    async (serverId: string) => {
      const [server, entries] = await Promise.all([getMcpServer(serverId), mcpLogs(serverId)])
      if (server) setDetail(server)
      if (entries) setLogs(entries)
    },
    [getMcpServer, mcpLogs],
  )

  useEffect(() => {
    return onMcpStatus((event) => {
      void load()
      if (detail?.serverId === event.serverId) void loadDetail(event.serverId)
    })
  }, [detail?.serverId, load, loadDetail, onMcpStatus])

  const openDetail = (serverId: string) => {
    setLogs([])
    void loadDetail(serverId)
  }

  const submit = async () => {
    if (!form || saving) return
    setSaving(true)
    const input = inputOf(form)
    const result = form.serverId
      ? await updateMcpServer(form.serverId, input)
      : await addMcpServer(input)
    setSaving(false)
    if (!result) return
    setForm(undefined)
    await load()
    openDetail(result.serverId)
  }

  const toggle = async (server: McpServerSummary, enabled: boolean) => {
    const updated = await setMcpServerEnabled(server.serverId, enabled)
    if (updated) await load()
  }

  const reconnect = async (target: McpServerDetail) => {
    await reconnectMcpServer(target.serverId)
    await load()
    await loadDetail(target.serverId)
  }

  const changeTool = async (
    target: McpServerDetail,
    tool: McpToolSummary,
    patch: { category?: ToolCategory; effect?: PermissionEffect },
  ) => {
    const updated = await setMcpTool({
      serverId: target.serverId,
      name: tool.name,
      ...patch,
    })
    if (!updated) return
    setDetail({
      ...target,
      tools: target.tools.map((item) => (item.name === updated.name ? updated : item)),
    })
  }

  const confirmDelete = async () => {
    if (deleting.length === 0) return
    const targets = deleting
    setDeleting([])
    const removed = await Promise.all(
      targets.map(async (target) => ({
        serverId: target.serverId,
        ok: await removeMcpServer(target.serverId),
      })),
    )
    if (removed.some((target) => target.ok && target.serverId === detail?.serverId)) {
      setDetail(undefined)
    }
    await load()
  }

  const applyBatch = async (enabled: boolean) => {
    if (busy || selectedServers.length === 0) return
    setBusy(true)
    await Promise.all(
      selectedServers.map((server) => setMcpServerEnabled(server.serverId, enabled)),
    )
    setBusy(false)
    setSelected([])
    setBatchMode(false)
    await load()
  }

  const toggleBatch = () => {
    setBatchMode(!batchMode)
    setSelected([])
  }

  const patchForm = (patch: Partial<FormState>) => {
    if (form === undefined) return
    setForm({ ...form, ...patch })
  }

  const patchEnv = (index: number, patch: Partial<EnvDraft>) => {
    if (form === undefined) return
    setForm({
      ...form,
      env: form.env.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
    })
  }

  const addEnv = () => {
    if (form === undefined) return
    setForm({ ...form, env: [...form.env, { name: '', value: '', configured: false }] })
  }

  const removeEnv = (index: number) => {
    if (form === undefined) return
    setForm({ ...form, env: form.env.filter((_entry, i) => i !== index) })
  }

  const canSave =
    form !== undefined &&
    form.name.trim() !== '' &&
    (form.kind === 'stdio' ? form.command.trim() !== '' : form.url.trim() !== '') &&
    (form.auth !== 'header' || form.headerName.trim() !== '')

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SettingsHeader
          icon={<McpGlyph />}
          title={t('section.mcp.title')}
          description={t('section.mcp.description')}
        />
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => setMarketOpen(true)}>
            <Cloud />
            {t('mcp.market.button')}
          </Button>
          <Button onClick={() => setForm(emptyForm())}>
            <Plus />
            {t('mcp.add')}
          </Button>
        </div>
      </div>

      {servers.length > 0 && (
        <McpToolLoadingCard
          totalTools={servers
            .filter((server) => server.enabled)
            .reduce((sum, server) => sum + server.toolCount, 0)}
          mode={mcpToolLoadingMode}
          threshold={mcpLazyLoadThreshold}
          onChangeMode={(mode) => void updateSettings({ mcpToolLoadingMode: mode })}
          onChangeThreshold={(threshold) =>
            void updateSettings({ mcpLazyLoadThreshold: threshold })
          }
        />
      )}

      {servers.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <ListFilter
            value={query}
            onChange={(value) => {
              setQuery(value)
              setSelected([])
            }}
            label={t('mcp.search')}
            placeholder={t('mcp.searchPlaceholder')}
          />
          <Button
            variant={batchMode ? 'secondary' : 'ghost'}
            aria-pressed={batchMode}
            onClick={toggleBatch}
          >
            <ListChecks />
            {batchMode ? t('mcp.batch.exit') : t('mcp.batch.toggle')}
          </Button>
        </div>
      )}

      {batchMode && (
        <div className="flex flex-wrap items-center gap-2 rounded-card bg-sunk px-3 py-2">
          <Checkbox
            checked={allVisibleSelected}
            indeterminate={selected.length > 0 && !allVisibleSelected}
            aria-label={t('mcp.batch.selectAll')}
            onChange={(event) =>
              setSelected(
                event.currentTarget.checked ? visible.map((server) => server.serverId) : [],
              )
            }
          />
          <span className="text-note text-muted">
            {t('mcp.batch.selected', { count: selected.length })}
          </span>
          <span className="flex-1" />
          <Button
            size="sm"
            disabled={selectedServers.length === 0 || busy}
            onClick={() => void applyBatch(true)}
          >
            {t('mcp.batch.enable')}
          </Button>
          <Button
            size="sm"
            disabled={selectedServers.length === 0 || busy}
            onClick={() => void applyBatch(false)}
          >
            {t('mcp.batch.disable')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-danger hover:bg-danger-soft hover:text-danger"
            disabled={selectedServers.length === 0 || busy}
            onClick={() => setDeleting(selectedServers)}
          >
            {t('mcp.batch.remove')}
          </Button>
        </div>
      )}

      {serverData === undefined && !serversFailed ? (
        <div className="flex items-center justify-center py-10 text-muted">
          <Spinner className="size-4" />
        </div>
      ) : servers.length === 0 ? (
        <SettingsEmpty
          icon={<McpGlyph />}
          title={t('mcp.emptyTitle')}
          description={t('mcp.empty')}
        />
      ) : visible.length === 0 ? (
        <SettingsCard className="items-center gap-2 py-8 text-center">
          <p className="text-note text-muted">{t('mcp.searchEmpty')}</p>
        </SettingsCard>
      ) : (
        <ul aria-label={t('mcp.list')} className="flex flex-col gap-3">
          {visible.map((server) => (
            <ServerCard
              key={server.serverId}
              server={server}
              selectionMode={batchMode}
              selected={selected.includes(server.serverId)}
              onSelect={(next) =>
                setSelected((current) =>
                  next
                    ? [...current.filter((id) => id !== server.serverId), server.serverId]
                    : current.filter((id) => id !== server.serverId),
                )
              }
              onOpen={openDetail}
              onToggle={(item, enabled) => void toggle(item, enabled)}
            />
          ))}
        </ul>
      )}

      <Dialog
        open={form !== undefined}
        onOpenChange={(open) => {
          if (!open) setForm(undefined)
        }}
      >
        {form && (
          <DialogContent className="w-[min(640px,calc(100vw-32px))]">
            <DialogTitle>
              {form.serverId === undefined ? t('mcp.new.title') : t('mcp.edit.title')}
            </DialogTitle>
            <DialogDescription>{t('mcp.form.description')}</DialogDescription>
            <div className="mt-4 flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1">
              <Field label={t('mcp.field.name')} labelFor="mcp-name">
                <input
                  id="mcp-name"
                  className={inputClass}
                  value={form.name}
                  onChange={(event) => patchForm({ name: event.target.value })}
                />
              </Field>
              <Field label={t('mcp.field.kind')} labelFor="mcp-kind">
                <select
                  id="mcp-kind"
                  className={selectClass}
                  value={form.kind}
                  onChange={(event) => patchForm({ kind: event.target.value as McpServerKind })}
                >
                  <option value="stdio">{t('mcp.kind.stdio')}</option>
                  <option value="http">{t('mcp.kind.http')}</option>
                </select>
              </Field>

              {form.kind === 'stdio' ? (
                <>
                  <Field label={t('mcp.field.command')} labelFor="mcp-command">
                    <input
                      id="mcp-command"
                      className={inputClass}
                      value={form.command}
                      onChange={(event) => patchForm({ command: event.target.value })}
                    />
                  </Field>
                  <Field
                    label={t('mcp.field.args')}
                    labelFor="mcp-args"
                    hint={t('mcp.field.args.hint')}
                  >
                    <textarea
                      id="mcp-args"
                      className={`${inputClass} h-20 py-2`}
                      value={form.args}
                      onChange={(event) => patchForm({ args: event.target.value })}
                    />
                  </Field>
                  <Field label={t('mcp.field.cwd')} labelFor="mcp-cwd">
                    <input
                      id="mcp-cwd"
                      className={inputClass}
                      value={form.cwd}
                      onChange={(event) => patchForm({ cwd: event.target.value })}
                    />
                  </Field>
                </>
              ) : (
                <>
                  <Field label={t('mcp.field.url')} labelFor="mcp-url">
                    <input
                      id="mcp-url"
                      className={inputClass}
                      value={form.url}
                      onChange={(event) => patchForm({ url: event.target.value })}
                    />
                  </Field>
                  <Field label={t('mcp.field.auth')} labelFor="mcp-auth">
                    <select
                      id="mcp-auth"
                      className={selectClass}
                      value={form.auth}
                      onChange={(event) => patchForm({ auth: event.target.value as McpAuthKind })}
                    >
                      {AUTH_KINDS.map((auth) => (
                        <option key={auth} value={auth}>
                          {t(`mcp.auth.${auth}`)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {form.auth === 'header' && (
                    <Field label={t('mcp.field.headerName')} labelFor="mcp-header-name">
                      <input
                        id="mcp-header-name"
                        className={inputClass}
                        value={form.headerName}
                        onChange={(event) => patchForm({ headerName: event.target.value })}
                      />
                    </Field>
                  )}
                  {form.auth !== 'none' && (
                    <>
                      <Field
                        label={t('mcp.field.token')}
                        labelFor="mcp-token"
                        hint={
                          form.tokenConfigured
                            ? t('mcp.field.token.keep')
                            : t('mcp.field.token.hint')
                        }
                      >
                        <input
                          id="mcp-token"
                          type="password"
                          className={inputClass}
                          placeholder={
                            form.tokenConfigured
                              ? t('mcp.field.token.keep')
                              : t('mcp.field.token.placeholder')
                          }
                          value={form.token}
                          onChange={(event) =>
                            patchForm({ token: event.target.value, clearToken: false })
                          }
                        />
                      </Field>
                      {form.tokenConfigured && (
                        <label className="flex items-center justify-end gap-2 text-note text-muted">
                          {t('mcp.field.token.clear')}
                          <Switch
                            checked={form.clearToken}
                            aria-label={t('mcp.field.token.clear')}
                            onCheckedChange={(clearToken) => patchForm({ clearToken, token: '' })}
                          />
                        </label>
                      )}
                    </>
                  )}
                </>
              )}

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-ui text-fg2">{t('mcp.field.env')}</p>
                  <Button variant="ghost" size="sm" onClick={addEnv}>
                    <Plus />
                    {t('mcp.field.env.add')}
                  </Button>
                </div>
                {form.env.length === 0 ? (
                  <p className="text-note text-muted">{t('mcp.field.env.empty')}</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {form.env.map((entry, index) => (
                      <li key={index} className="flex items-start gap-2">
                        <input
                          className={inputClass}
                          aria-label={t('mcp.field.env.name')}
                          placeholder={t('mcp.field.env.name')}
                          value={entry.name}
                          onChange={(event) => patchEnv(index, { name: event.target.value })}
                        />
                        <input
                          className={inputClass}
                          type="password"
                          aria-label={t('mcp.field.env.valueAria', { name: entry.name })}
                          placeholder={
                            entry.configured
                              ? t('mcp.field.env.configured')
                              : t('mcp.field.env.value')
                          }
                          value={entry.value}
                          onChange={(event) => patchEnv(index, { value: event.target.value })}
                        />
                        <IconButton
                          label={t('mcp.field.env.remove', { name: entry.name })}
                          size="icon-sm"
                          onClick={() => removeEnv(index)}
                        >
                          <Trash2 />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-note text-muted">{t('mcp.field.env.hint')}</p>
              </div>
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button size="lg">{tc('action.cancel')}</Button>
              </DialogClose>
              <Button
                size="lg"
                variant="primary"
                disabled={!canSave || saving}
                onClick={() => void submit()}
              >
                {t('mcp.save')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <McpMarketDialog
        open={marketOpen}
        onOpenChange={setMarketOpen}
        onInstalled={(serverId) => {
          void load().then(() => openDetail(serverId))
        }}
      />

      <Dialog
        open={detail !== undefined}
        onOpenChange={(open) => {
          if (!open) setDetail(undefined)
        }}
      >
        {detail && (
          <DialogContent className="w-[min(760px,calc(100vw-32px))]">
            <DialogTitle>{detail.name}</DialogTitle>
            <DialogDescription>
              {t('mcp.detail.description', {
                kind: t(`mcp.kind.${detail.kind}`),
                status: t(`mcp.status.${detail.status}`),
              })}
            </DialogDescription>
            {detail.error && (
              <p className="mt-2 text-note text-danger">
                {t('mcp.error', { code: detail.error.code, message: detail.error.message })}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => void reconnect(detail)}>
                {t('mcp.reconnect')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setForm(formOf(detail))
                  setDetail(undefined)
                }}
              >
                {t('mcp.edit')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-danger hover:bg-danger-soft hover:text-danger"
                onClick={() => setDeleting([detail])}
              >
                {t('mcp.delete')}
              </Button>
            </div>

            <h3 className="mt-5 mb-2 text-ui font-medium text-fg">{t('mcp.tools')}</h3>
            {detail.tools.length === 0 ? (
              <p className="text-note text-muted">{t('mcp.tools.empty')}</p>
            ) : (
              <ul
                aria-label={t('mcp.tools')}
                className="flex max-h-64 flex-col gap-2 overflow-y-auto"
              >
                {detail.tools.map((tool) => (
                  <ToolRow
                    key={tool.name}
                    tool={tool}
                    onChange={(patch) => void changeTool(detail, tool, patch)}
                  />
                ))}
              </ul>
            )}

            <h3 className="mt-5 mb-2 text-ui font-medium text-fg">{t('mcp.logs')}</h3>
            {logs.length === 0 ? (
              <p className="text-note text-muted">{t('mcp.logs.empty')}</p>
            ) : (
              <ol
                aria-label={t('mcp.logs')}
                className="max-h-48 overflow-y-auto rounded-card bg-paper px-3 py-2 shadow-hair2"
              >
                {logs.map((entry, index) => (
                  <li key={`${entry.ts}-${index}`} className="flex gap-2 py-0.5 text-note">
                    <span className="shrink-0 tabular text-faint">
                      {new Date(entry.ts).toLocaleTimeString(i18n.language)}
                    </span>
                    <span
                      className={
                        entry.level === 'error'
                          ? 'text-danger'
                          : entry.level === 'warn'
                            ? 'text-warn'
                            : 'text-fg2'
                      }
                    >
                      {entry.message}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button size="lg">{tc('action.close')}</Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog
        open={deleting.length > 0}
        onOpenChange={(open) => {
          if (!open) setDeleting([])
        }}
      >
        {deleting.length > 0 && (
          <DialogContent tone="danger" icon={<TriangleAlert />}>
            <DialogTitle>
              {deleting.length === 1 && deleting[0]
                ? t('mcp.delete.title', { name: deleting[0].name })
                : t('mcp.batch.removeTitle', { count: deleting.length })}
            </DialogTitle>
            <DialogDescription>{t('mcp.delete.description')}</DialogDescription>
            <DialogFooter>
              <DialogClose asChild>
                <Button size="lg">{tc('action.cancel')}</Button>
              </DialogClose>
              <Button size="lg" variant="danger" onClick={() => void confirmDelete()}>
                {t('mcp.delete.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  )
}
