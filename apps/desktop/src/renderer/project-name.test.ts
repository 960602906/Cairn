import { describe, expect, it } from 'vitest'
import type { ProjectSummary } from '@cairn/protocol'
import { projectDisplayName, projectNameForPath } from './project-name.js'

describe('projectDisplayName', () => {
  it('uses the localized default name when the project is marked default', () => {
    expect(
      projectDisplayName(
        { name: 'saved', isDefault: true } satisfies Pick<ProjectSummary, 'name' | 'isDefault'>,
        'Localized default',
      ),
    ).toBe('Localized default')
  })

  it('falls back to the saved name for a default project without an override', () => {
    expect(
      projectDisplayName({ name: 'saved', isDefault: true } satisfies Pick<
        ProjectSummary,
        'name' | 'isDefault'
      >),
    ).toBe('saved')
  })

  it('returns the fallback when no project is provided', () => {
    expect(projectDisplayName(undefined, 'ignored', 'Path tail')).toBe('Path tail')
  })
})

describe('projectNameForPath', () => {
  it('returns undefined for an undefined path', () => {
    expect(projectNameForPath(undefined, [], 'Default')).toBeUndefined()
  })

  it('uses the path tail when the project list has no match', () => {
    const projects: ProjectSummary[] = [
      { name: 'Other', path: '/other', isDefault: false } as ProjectSummary,
    ]
    expect(projectNameForPath('/work/demo', projects, 'Default')).toBe('demo')
  })
})
