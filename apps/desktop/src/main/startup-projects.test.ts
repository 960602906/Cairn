import { describe, expect, it, vi } from 'vitest'
import { cloneGitRepository } from './services/git-clone.js'
import {
  checkoutGitBranch,
  createGitBranch,
  pullGitBranch,
  pushGitBranch,
  readGitInfo,
} from './services/git-info.js'
import { createProjectService } from './services/project-service.js'
import { createStartupProjects, pickProjectDirectory } from './startup-projects.js'

vi.mock('./services/project-service.js', () => ({
  createProjectService: vi.fn(() => ({ kind: 'projects' })),
}))

vi.mock('./services/git-clone.js', () => ({
  cloneGitRepository: vi.fn(async () => ({ path: '/cloned' })),
}))

vi.mock('./services/git-info.js', () => ({
  readGitInfo: vi.fn(async () => ({ branch: 'main' })),
  checkoutGitBranch: vi.fn(async () => undefined),
  createGitBranch: vi.fn(async () => undefined),
  pullGitBranch: vi.fn(async () => undefined),
  pushGitBranch: vi.fn(async () => undefined),
}))

describe('startup-projects', () => {
  it('delegates to createProjectService with git helpers', () => {
    const storage = {} as never
    const projectGit = { run: vi.fn() } as never
    const showOpenDirectory = vi.fn()
    const result = createStartupProjects({
      storage,
      defaultProjectPath: '/default',
      projectGit,
      onError: vi.fn(),
      onProjectRemoved: vi.fn(),
      showOpenDirectory,
    })
    expect(result).toEqual({ kind: 'projects' })
    const opts = vi.mocked(createProjectService).mock.calls.at(-1)![0]
    expect(opts.defaultProjectPath).toBe('/default')
    expect(opts.pickDirectory).toBe(showOpenDirectory)
    expect(opts.cloneRepository).toBeTypeOf('function')
    expect(opts.readGitInfo).toBeTypeOf('function')
  })

  it('forwards git helpers to the injected runner', async () => {
    const projectGit = { run: vi.fn() } as never
    createStartupProjects({
      storage: {} as never,
      defaultProjectPath: '/default',
      projectGit,
      onError: vi.fn(),
      onProjectRemoved: vi.fn(),
      showOpenDirectory: vi.fn(),
    })
    const opts = vi.mocked(createProjectService).mock.calls.at(-1)![0]
    const cloneInput = {
      remoteUrl: 'https://example.com/r.git',
      parentPath: '/parent',
      name: 'repo',
    }
    await opts.cloneRepository!(cloneInput)
    expect(cloneGitRepository).toHaveBeenCalledWith(projectGit, cloneInput)
    await opts.readGitInfo!('/work')
    expect(readGitInfo).toHaveBeenCalledWith(projectGit, '/work')
    await opts.checkoutGitBranch!('/work', 'dev')
    expect(checkoutGitBranch).toHaveBeenCalledWith(projectGit, '/work', 'dev')
    await opts.createGitBranch!('/work', 'feature')
    expect(createGitBranch).toHaveBeenCalledWith(projectGit, '/work', 'feature')
    await opts.pullGitBranch!('/work')
    expect(pullGitBranch).toHaveBeenCalledWith(projectGit, '/work')
    await opts.pushGitBranch!('/work')
    expect(pushGitBranch).toHaveBeenCalledWith(projectGit, '/work')
  })

  it('pickProjectDirectory returns undefined when canceled', async () => {
    const show = vi.fn(async () => ({ canceled: true, filePaths: [] }))
    expect(await pickProjectDirectory({} as never, show as never, vi.fn() as never)).toBeUndefined()
    expect(show).toHaveBeenCalledWith({}, { properties: ['openDirectory', 'createDirectory'] })
  })

  it('pickProjectDirectory returns the chosen path with or without parent', async () => {
    const withParent = vi.fn(async () => ({ canceled: false, filePaths: ['/picked'] }))
    expect(await pickProjectDirectory({} as never, withParent as never, vi.fn() as never)).toBe(
      '/picked',
    )
    const withoutParent = vi.fn(async () => ({ canceled: false, filePaths: ['/solo'] }))
    expect(await pickProjectDirectory(undefined, vi.fn() as never, withoutParent as never)).toBe(
      '/solo',
    )
    expect(withoutParent).toHaveBeenCalledWith({ properties: ['openDirectory', 'createDirectory'] })
  })
})
