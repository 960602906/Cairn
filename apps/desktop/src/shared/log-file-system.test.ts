import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { nodeLogFileSystem } from './log-file-system.js'

describe('nodeLogFileSystem', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-logs-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('appends and reports the file size; a missing file is zero', () => {
    const file = path.join(dir, 'main.log')
    expect(nodeLogFileSystem.fileSize(file)).toBe(0)
    nodeLogFileSystem.appendFile(file, 'one\n')
    nodeLogFileSystem.appendFile(file, 'two\n')
    expect(fs.readFileSync(file, 'utf8')).toBe('one\ntwo\n')
    expect(nodeLogFileSystem.fileSize(file)).toBe(8)
  })

  it('rename replaces the target and ignores a missing source', () => {
    const from = path.join(dir, 'a.log')
    const to = path.join(dir, 'b.log')
    fs.writeFileSync(from, 'new')
    fs.writeFileSync(to, 'old')
    nodeLogFileSystem.rename(from, to)
    expect(fs.existsSync(from)).toBe(false)
    expect(fs.readFileSync(to, 'utf8')).toBe('new')
    nodeLogFileSystem.rename(path.join(dir, 'missing.log'), to)
    expect(fs.readFileSync(to, 'utf8')).toBe('new')
  })

  it('remove deletes the file and tolerates a missing one', () => {
    const file = path.join(dir, 'x.log')
    fs.writeFileSync(file, 'x')
    nodeLogFileSystem.remove(file)
    expect(fs.existsSync(file)).toBe(false)
    expect(() => nodeLogFileSystem.remove(file)).not.toThrow()
  })
})
