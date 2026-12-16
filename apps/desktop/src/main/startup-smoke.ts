/**
 * 启动冒烟检查（从 `startup.ts` 拆出）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 启动接线的依赖种类多，类型在 startup.ts 处已确定 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createJobObject, loadKernel32 } from '@cairn/shell'
import { app, type BrowserWindow } from 'electron'
import { BUILTIN_SMOKE_SKILL } from '../../scripts/builtin-skill.mjs'
import { installRuntimeProbe } from './runtime-metrics.js'
import { isTracing, mark } from './startup-trace.js'
import { checkBundledSearch } from './smoke-search.js'
import {
  RENDERER_PROBE_SCRIPT,
  runSmokeChecks,
  type CredentialCheck,
  type RendererProbe,
} from './smoke.js'
import { recordPickedPath } from './services/trusted-paths.js'
import { EventTypes } from '@cairn/protocol'

export interface StartupSmokeDeps {
  readonly [key: string]: any
}

export function createStartupSmoke(deps: StartupSmokeDeps) {
  const { credentials, events, paths, ripgrepPath, sessions, skills } = deps

  function startSmoke(window: BrowserWindow): void {
    const { webContents } = window
    void runSmokeChecks({
      waitForLoad: () =>
        webContents.isLoading()
          ? new Promise((resolve) => webContents.once('did-finish-load', () => resolve()))
          : Promise.resolve(),
      probeRenderer: async () =>
        (await webContents.executeJavaScript(RENDERER_PROBE_SCRIPT)) as RendererProbe,
      runTurn: () =>
        new Promise((resolve, reject) => {
          // 冒烟的工作区由主进程自己选定（不是渲染层传入），登记为可信路径（P1-2）。
          const projectPath = app.getPath('userData')
          recordPickedPath(projectPath)
          const { sessionId } = sessions.create({ projectPath })
          const off = events.subscribe((id: string, batch: any[]) => {
            if (id !== sessionId) return
            for (const event of batch) {
              if (event.type === EventTypes.TURN_COMPLETED) {
                off()
                resolve()
              } else if (
                event.type === EventTypes.TURN_FAILED ||
                event.type === EventTypes.SESSION_CRASHED
              ) {
                off()
                reject(new Error(`${event.type}: ${JSON.stringify(event.payload)}`))
              }
            }
          })
          sessions.prompt({ sessionId, content: [{ type: 'text', text: 'smoke' }] })
        }),
      checkCredentials: smokeCredentials,
      // ADR-0051：各平台均可保存；无系统加密时走本机文件回退
      credentialsRequired: true,
      checkSearch: () =>
        checkBundledSearch(ripgrepPath, join(app.getPath('userData'), 'smoke-workspace')),
      checkNative: smokeNativeProcessTree,
      checkSkills: async () => {
        const names = skills
          .list({})
          .skills.filter((skill: any) => skill.source === 'builtin')
          .map((skill: any) => skill.name)
        if (!names.includes(BUILTIN_SMOKE_SKILL)) {
          throw new Error(`built-in skill ${BUILTIN_SMOKE_SKILL} not found`)
        }
        return names
      },
      expectedText: 'Cairn',
      userData: app.getPath('userData'),
      report: (line: string) => process.stdout.write(`${line}\n`),
      exit: (code: number) => app.exit(code),
    })
  }

  /** 验证 koffi 原生模块与 Job Object 在打包后仍可加载（M5-02）。 */
  async function smokeNativeProcessTree(): Promise<string> {
    if (process.platform !== 'win32') return 'unsupported'
    const { kernel32, layout } = await loadKernel32()
    const job = createJobObject(kernel32, layout)
    if (!job) throw new Error('koffi loaded but the Job Object could not be created')
    job.close()
    return 'job-object'
  }

  /** 保存、解析并删除一个测试 Key（冒烟检查；ADR-0051 含系统加密与本机文件回退）。 */
  async function smokeCredentials(): Promise<CredentialCheck> {
    const ref = 'smoke-test'
    const secret = `smoke-secret-${process.pid}`
    await credentials.set(ref, secret)
    const resolved = await credentials.resolve(ref)
    const onDisk = readFileSync(paths.credentials, 'utf8')
    await credentials.delete(ref)
    if (resolved?.apiKey !== secret) throw new Error('credential store returned a different key')
    if (onDisk.includes(secret)) throw new Error('credential store wrote the key in plain text')
    return 'stored'
  }

  mark('services_ready')
  // trace 模式下允许 `kill -USR2 <pid>` 按需采样；不开 trace 时不注册任何监听。
  if (isTracing()) installRuntimeProbe()

  return { startSmoke }
}
