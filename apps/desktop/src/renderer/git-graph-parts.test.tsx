// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { GitRefBadge } from '@cairn/protocol'
import { RefBadgePill } from './git-graph-parts.js'

afterEach(cleanup)

const badge = (over: Partial<GitRefBadge>): GitRefBadge => ({
  name: 'main',
  kind: 'branch',
  current: false,
  ...over,
})

describe('RefBadgePill', () => {
  it('styles current, tag, remote and local badges', () => {
    const { container } = render(
      <>
        <RefBadgePill badge={badge({ current: true })} />
        <RefBadgePill badge={badge({ kind: 'tag', name: 'v1' })} />
        <RefBadgePill badge={badge({ kind: 'remote', name: 'origin/main' })} />
        <RefBadgePill badge={badge({ kind: 'branch', name: 'feature' })} />
      </>,
    )
    const spans = container.querySelectorAll('span[title]')
    expect(spans).toHaveLength(4)
    expect(spans[0]?.className).toContain('text-ok')
    expect(spans[1]?.className).toContain('text-warn')
    expect(spans[2]?.className).toContain('text-muted')
    expect(spans[3]?.className).toContain('text-fg2')
  })
})
