import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { requiredDirectories, resolveAppPaths } from './app-paths.js'

const appData = join('base', 'AppData', 'Roaming')

describe('resolveAppPaths', () => {
  it('uses <appData>/Cairn in production', () => {
    const root = join(appData, 'Cairn')
    expect(resolveAppPaths({ appData, dev: false })).toEqual({
      root,
      data: join(root, 'data'),
      database: join(root, 'data', 'cairn.db'),
      blobs: join(root, 'data', 'blobs'),
      artifacts: join(root, 'artifacts'),
      checkpoints: join(root, 'checkpoints'),
      worktrees: join(root, 'worktrees'),
      autoFixWorktrees: join(root, 'autofix-worktrees'),
      settings: join(root, 'settings.json'),
      windowState: join(root, 'window-state.json'),
      defaultProject: join(root, 'default-project'),
      credentials: join(root, 'credentials.json'),
      updateBackups: join(root, 'backups'),
      logs: join(root, 'logs'),
      session: join(root, 'session'),
    })
  })

  it('uses a separate directory in development', () => {
    const paths = resolveAppPaths({ appData, dev: true })
    expect(paths.root).toBe(join(appData, 'Cairn-dev'))
    expect(paths.database).toBe(join(appData, 'Cairn-dev', 'data', 'cairn.db'))
  })

  it('honours CAIRN_USER_DATA_DIR and ignores a blank value', () => {
    const custom = resolveAppPaths({ appData, dev: true, env: { CAIRN_USER_DATA_DIR: ' tmp/x ' } })
    expect(custom.root).toBe(resolve('tmp/x'))
    expect(custom.logs).toBe(join(resolve('tmp/x'), 'logs'))

    const blank = resolveAppPaths({ appData, dev: false, env: { CAIRN_USER_DATA_DIR: '  ' } })
    expect(blank.root).toBe(join(appData, 'Cairn'))
  })
})

describe('requiredDirectories', () => {
  it('lists directories only, not files', () => {
    const paths = resolveAppPaths({ appData, dev: false })
    expect(requiredDirectories(paths)).toEqual([
      paths.root,
      paths.data,
      paths.blobs,
      paths.artifacts,
      paths.checkpoints,
      paths.worktrees,
      paths.updateBackups,
      paths.logs,
    ])
  })
})
