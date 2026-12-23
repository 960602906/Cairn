import { describe, expect, it, vi } from 'vitest'
import { createStartupProjects, pickProjectDirectory } from './startup-projects.js'
import { createProjectService } from './services/project-service.js'

vi.mock('./services/project-service.js', () => ({
  createProjectService: vi.fn(() => ({ kind: 'projects' })),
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
