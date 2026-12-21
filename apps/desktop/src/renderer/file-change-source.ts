/**
 * 文件标签的改动来源：一个文件可能来自本会话写文件改动、子运行待审阅改动集，或 Git 工作区的真实未提交改动。
 *
 * 优先级：
 * 1. 会话改动（从改动列表打开时只要记录还在就显示；从文件树等处打开时，若 Git 工作区状态已知且该文件已干净提交，
 *    则不再展示过期的会话改动，直接回到源码预览）；
 * 2. 子运行待审阅（`pending`）的改动集；
 * 3. Git 工作区真实未提交改动（覆盖跨会话遗留、终端/格式化命令产生或外部编辑器修改的文件）。
 */
import { useEffect, useMemo } from 'react'
import type { ChangeSetFileInfo, ChangeSetSummary, GitWorkingFile } from '@cairn/protocol'
import { fileEntries, type FileEntry } from './file-changes.js'
import { useSessionStore } from './store-context.js'
import { useGitWorkingStatus } from './use-git-working-status.js'

export type FileChangeSource =
  /** 还在判断：有待审阅改动集的详情没读完。 */
  | { readonly status: 'loading' }
  /** 这个文件没有改动，显示源码预览。 */
  | { readonly status: 'none' }
  /** 主工作区的会话改动。 */
  | { readonly status: 'session'; readonly entry: FileEntry }
  /** 子运行待审阅的改动集。 */
  | {
      readonly status: 'changeSet'
      readonly changeSet: ChangeSetSummary
      readonly file: ChangeSetFileInfo
      /** 同一文件还出现在其余几个待审阅改动集里。 */
      readonly additional: number
    }
  /** Git 工作区尚未提交的真实改动（对比 HEAD）。 */
  | {
      readonly status: 'workingTree'
      readonly projectId: string
      readonly file: GitWorkingFile
    }

export interface FileChangeSourceOptions {
  /**
   * 从「文件改动」或「本轮变更」列表打开：只要会话改动记录还在就显示当时记下的 diff，
   * 不因当前分支的 Git 工作区里没有这个未提交改动（例如切到没有该文件的分支）改去预览。
   */
  readonly fromChanges?: boolean | undefined
}

export function useFileChangeSource(
  sessionId: string | undefined,
  path: string,
  projectId?: string | undefined,
  options: FileChangeSourceOptions = {},
): FileChangeSource {
  const changes = useSessionStore((state) =>
    sessionId === undefined ? undefined : state.changes[sessionId],
  )
  const changeSets = useSessionStore((state) =>
    sessionId === undefined ? undefined : state.changeSets?.[sessionId],
  )
  const details = useSessionStore((state) => state.changeSetDetails)
  const errors = useSessionStore((state) => state.changeSetErrors)
  const ensureChangeSetLoaded = useSessionStore((state) => state.ensureChangeSetLoaded)
  const entry = useMemo(
    () => (changes === undefined ? undefined : fileEntries(changes).find((e) => e.path === path)),
    [changes, path],
  )
  const pending = useMemo(
    () => (changeSets ?? []).filter((changeSet) => changeSet.status === 'pending'),
    [changeSets],
  )
  const matches = useMemo(
    () =>
      pending.flatMap((changeSet) => {
        const file = details[changeSet.changeSetId]?.files.find((item) => item.path === path)
        return file === undefined ? [] : [{ changeSet, file }]
      }),
    [details, path, pending],
  )
  const missing = pending.some(
    (changeSet) =>
      details[changeSet.changeSetId] === undefined && errors[changeSet.changeSetId] === undefined,
  )
  const { status: workingStatus } = useGitWorkingStatus(projectId, {
    enabled: sessionId !== undefined && projectId !== undefined && !missing,
    sessionId,
  })

  const workingFile = useMemo(
    () =>
      workingStatus?.isRepo === true
        ? workingStatus.files.find((item) => item.path === path)
        : undefined,
    [path, workingStatus],
  )

  useEffect(() => {
    if (sessionId === undefined) return
    for (const changeSet of pending) {
      if (
        details[changeSet.changeSetId] !== undefined ||
        errors[changeSet.changeSetId] !== undefined
      )
        continue
      void ensureChangeSetLoaded(sessionId, changeSet.changeSetId)
    }
  }, [details, ensureChangeSetLoaded, errors, pending, sessionId])

  const sessionStillDirty =
    options.fromChanges === true ||
    (workingStatus?.isRepo === true ? workingFile !== undefined : true)
  if (entry !== undefined && sessionStillDirty) return { status: 'session', entry }

  const first = matches[0]
  if (first !== undefined)
    return {
      status: 'changeSet',
      changeSet: first.changeSet,
      file: first.file,
      additional: matches.length - 1,
    }

  if (workingFile !== undefined && projectId !== undefined) {
    return { status: 'workingTree', projectId, file: workingFile }
  }

  return missing ? { status: 'loading' } : { status: 'none' }
}
