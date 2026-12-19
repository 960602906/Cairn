import type { GitRunner } from '@cairn/checkpoint'
import { describe, expect, it, vi } from 'vitest'
import { CHANGE_SET_MAX_PATCH_BYTES, mergeThreeWay } from './change-set-merge.js'

const result = (code: number, stdout = Buffer.alloc(0)) => ({ code, stdout, stderr: '' })
const fakeGit = (run: GitRunner['run']): GitRunner => ({ binary: 'git', run })
const bom = (text: string) =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])

describe('mergeThreeWay', () => {
  it('merges UTF-8 with BOM content and returns the git output', async () => {
    const run = vi.fn(async () => result(0, Buffer.from('merged\n')))
    await expect(
      mergeThreeWay(
        fakeGit(run as unknown as GitRunner['run']),
        bom('base\n'),
        bom('ours\n'),
        bom('theirs\n'),
      ),
    ).resolves.toEqual(Buffer.from('merged\n'))
    expect(run).toHaveBeenCalledWith(
      ['merge-file', '-p', 'current', 'base', 'child'],
      expect.objectContaining({ cwd: expect.any(String), allowFail: true }),
    )
  })

  it('returns undefined when any side is oversized, binary or UTF-16', async () => {
    const run = vi.fn(async () => result(0, Buffer.from('x')))
    const git = fakeGit(run as unknown as GitRunner['run'])
    const text = Buffer.from('x\n')
    const big = Buffer.alloc(CHANGE_SET_MAX_PATCH_BYTES + 1, 0x61)
    const binary = Buffer.from([0x61, 0x00, 0x62])
    const utf16 = Buffer.from([0xff, 0xfe, 0x61, 0x00])
    for (const [base, current, child] of [
      [big, text, text],
      [binary, text, text],
      [text, binary, text],
      [text, text, big],
      [utf16, text, text],
    ] as const) {
      await expect(mergeThreeWay(git, base, current, child)).resolves.toBeUndefined()
    }
    expect(run).not.toHaveBeenCalled()
  })

  it('returns undefined on non-zero git exits or git errors', async () => {
    const conflict = fakeGit(
      vi.fn(async () => result(1, Buffer.from('partial'))) as unknown as GitRunner['run'],
    )
    await expect(
      mergeThreeWay(conflict, Buffer.from('a\n'), Buffer.from('b\n'), Buffer.from('c\n')),
    ).resolves.toBeUndefined()

    const broken = fakeGit(
      vi.fn(async () => {
        throw new Error('git missing')
      }) as unknown as GitRunner['run'],
    )
    await expect(
      mergeThreeWay(broken, Buffer.from('a\n'), Buffer.from('b\n'), Buffer.from('c\n')),
    ).resolves.toBeUndefined()
  })
})
