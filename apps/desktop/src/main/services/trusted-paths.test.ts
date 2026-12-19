import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isPickedPath,
  recordPickedPath,
  recordTrustedRoot,
  TRUST_ROOTS_ENV,
  trustedRootsFromEnv,
} from './trusted-paths.js'

const base = path.join(tmpdir(), 'cairn-trusted-paths-test')

describe('trusted-paths（P1-2）', () => {
  it('只放行主进程对话框确认过的路径，伪造的无关路径被拒绝', () => {
    const picked = path.join(base, 'picked', 'project')
    recordPickedPath(picked)
    expect(isPickedPath(picked)).toBe(true)
    expect(isPickedPath(`${picked}-other`)).toBe(false)
    expect(isPickedPath(path.join(base, 'picked'))).toBe(false)
  })

  it('可信根放行根及其下任意路径，前缀相同的邻居与上跳路径被拒绝', () => {
    const root = path.join(base, 'root')
    recordTrustedRoot(root)
    expect(isPickedPath(root)).toBe(true)
    expect(isPickedPath(path.join(root, 'project'))).toBe(true)
    // 名字以两个点开头的子项仍在根内（不是上跳）。
    expect(isPickedPath(path.join(root, '..foo'))).toBe(true)
    expect(isPickedPath(`${root}-sibling`)).toBe(false)
    expect(isPickedPath(path.join(root, '..'))).toBe(false)
    expect(isPickedPath(path.join(root, '..', 'outside'))).toBe(false)
  })

  it('从启动环境解析可信根：忽略空项与相对路径', () => {
    const one = path.join(base, 'one')
    const two = path.join(base, 'two')
    expect(trustedRootsFromEnv({})).toEqual([])
    expect(trustedRootsFromEnv({ [TRUST_ROOTS_ENV]: '  ' })).toEqual([])
    expect(
      trustedRootsFromEnv({
        [TRUST_ROOTS_ENV]: ` ${one} ${path.delimiter}relative/dir${path.delimiter}${two} `,
      }),
    ).toEqual([one, two])
  })
})
