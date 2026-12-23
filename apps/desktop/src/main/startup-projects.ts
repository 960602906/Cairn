/** 项目服务装配（从 startup.ts 拆出，控制单文件体积）。 */
import type { BrowserWindow, OpenDialogOptions } from 'electron'
import type { GitRunner } from '@cairn/checkpoint'
import type { Storage } from '@cairn/storage'
import { createProjectService } from './services/project-service.js'
import { cloneGitRepository } from './services/git-clone.js'
import {
  checkoutGitBranch,
  createGitBranch,
  pullGitBranch,
  pushGitBranch,
  readGitInfo,
} from './services/git-info.js'

export function createStartupProjects(options: {
  readonly storage: Storage
  readonly defaultProjectPath: string
  readonly projectGit: GitRunner
  readonly onError: (error: unknown) => void
  readonly onProjectRemoved: (projectId: string) => void
  readonly showOpenDirectory: () => Promise<string | undefined>
}) {
  return createProjectService({
    storage: options.storage,
    defaultProjectPath: options.defaultProjectPath,
    onError: options.onError,
    onProjectRemoved: options.onProjectRemoved,
    pickDirectory: options.showOpenDirectory,
    cloneRepository: (input) => cloneGitRepository(options.projectGit, input),
    readGitInfo: (path) => readGitInfo(options.projectGit, path),
    checkoutGitBranch: (path, branch) => checkoutGitBranch(options.projectGit, path, branch),
    createGitBranch: (path, branch) => createGitBranch(options.projectGit, path, branch),
    pullGitBranch: (path) => pullGitBranch(options.projectGit, path),
    pushGitBranch: (path) => pushGitBranch(options.projectGit, path),
  })
}

export async function pickProjectDirectory(
  parent: BrowserWindow | undefined,
  showOpenDialog: (
    parent: BrowserWindow,
    options: OpenDialogOptions,
  ) => Promise<Electron.OpenDialogReturnValue>,
  showOpenDialogNoParent: (options: OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>,
): Promise<string | undefined> {
  const options: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
  const result = parent
    ? await showOpenDialog(parent, options)
    : await showOpenDialogNoParent(options)
  return result.canceled ? undefined : result.filePaths[0]
}
