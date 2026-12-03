import { describe, expect, it } from 'vitest'
import {
  ArtifactContent,
  ArtifactListResult,
  inferArtifactMimeType,
  isArtifactVirtualPath,
  stripArtifactVirtualPrefix,
  toArtifactVirtualPath,
} from './artifacts.js'

describe('artifact protocol helpers', () => {
  it('identifies and strips @artifacts virtual paths', () => {
    expect(isArtifactVirtualPath('@artifacts')).toBe(true)
    expect(isArtifactVirtualPath('@artifacts/notes.md')).toBe(true)
    expect(isArtifactVirtualPath('@artifacts\\sub\\img.png')).toBe(true)
    expect(isArtifactVirtualPath('artifacts/notes.md')).toBe(false)
    expect(isArtifactVirtualPath('@artifacts-extra/notes.md')).toBe(false)

    expect(stripArtifactVirtualPrefix('@artifacts')).toBe('')
    expect(stripArtifactVirtualPrefix('@artifacts/')).toBe('')
    expect(stripArtifactVirtualPrefix('@artifacts/dir/report.md')).toBe('dir/report.md')
    expect(stripArtifactVirtualPrefix('src/index.ts')).toBeUndefined()

    expect(toArtifactVirtualPath('')).toBe('@artifacts')
    expect(toArtifactVirtualPath('report.md')).toBe('@artifacts/report.md')
    expect(toArtifactVirtualPath('/runs/r2/out.txt')).toBe('@artifacts/runs/r2/out.txt')
  })

  it('infers common MIME types and validates schemas', () => {
    expect(inferArtifactMimeType('plan.md')).toBe('text/markdown')
    expect(inferArtifactMimeType('chart.PNG')).toBe('image/png')
    expect(inferArtifactMimeType('doc.pdf')).toBe('application/pdf')
    expect(inferArtifactMimeType('README')).toBe('text/plain')
    expect(inferArtifactMimeType('archive.bin')).toBe('application/octet-stream')

    expect(
      ArtifactListResult.parse({
        artifacts: [
          {
            path: 'plan.md',
            name: 'plan.md',
            size: 42,
            mimeType: 'text/markdown',
            updatedAt: 1000,
            source: 'plan',
          },
        ],
        attachments: [
          {
            blobRef: 'b'.repeat(64),
            name: 'image-1.png',
            mimeType: 'image/png',
            size: 120,
            kind: 'image',
            messageId: 'm1',
            createdAt: 1000,
          },
        ],
      }).artifacts,
    ).toHaveLength(1)

    expect(
      ArtifactContent.parse({
        kind: 'text',
        text: '# Hello',
        mimeType: 'text/markdown',
        size: 7,
      }).kind,
    ).toBe('text')
  })
})
