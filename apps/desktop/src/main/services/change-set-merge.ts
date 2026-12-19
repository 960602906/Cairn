/**
 * 改动集合并的基线读取与三方合并（M4-09 / ADR-0031，跨会话协作跟进）。
 *
 * 基线内容来自工作区创建时的影子仓库提交；合并用 `git merge-file -p` 做逐行三方合并。
 * 非 UTF-8 文本、二进制、超限内容或任何 Git 失败一律返回冲突（undefined），
 * 由调用方保持冲突状态而不写主工作区，避免静默丢改动。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { GitRunner } from '@cairn/checkpoint'
import { decodeFile } from '@cairn/tools'
import { sha256 } from './blob-store.js'

/** 超过这个大小的文本文件不生成 diff，也不做自动三方合并。 */
export const CHANGE_SET_MAX_PATCH_BYTES = 1024 * 1024
/** 超过这个大小的文件不读取内容，只记录元数据（需要用户手动处理）。 */
export const CHANGE_SET_MAX_FILE_BYTES = 10 * 1024 * 1024

/** 文件内容不存在时的指纹（与 64 位 sha256 不会冲突）。 */
export const ABSENT_HASH = 'absent'

export interface BaselineEntry {
  /** Git 中的路径。 */
  readonly path: string
  /** 基线内容的 blob id。 */
  readonly oid: string
}

/** 路径比较用小写（Windows 与 macOS 默认大小写不敏感）。 */
export const fold = (value: string) => value.toLowerCase()

/** Git blob 的对象 id：`sha1("blob <size>\0" + content)`。 */
export function gitBlobOid(content: Buffer): string {
  const hash = createHash('sha1')
  hash.update(`blob ${content.length}\0`)
  hash.update(content)
  return hash.digest('hex')
}

/** 文本内容；二进制返回 undefined。 */
export function textOf(content: Buffer): string | undefined {
  const decoded = decodeFile(content)
  return decoded.binary ? undefined : decoded.text
}

/** 基线提交里的全部文件：路径（小写）→ 路径与 blob id。 */
export async function readBaseline(
  git: GitRunner,
  gitDir: string,
  commit: string,
): Promise<Map<string, BaselineEntry>> {
  const result = await git.run(
    ['--git-dir', gitDir, 'ls-tree', '-r', '-z', '--full-tree', commit],
    {
      allowFail: true,
    },
  )
  if (result.code !== 0) {
    throw new Error(`ls-tree failed with ${result.code}`)
  }
  const entries = new Map<string, BaselineEntry>()
  for (const record of result.stdout.toString('utf8').split('\0')) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const [mode, type, oid] = record.slice(0, tab).split(' ')
    // 只看普通文件：子模块（commit）与符号链接（mode 120000）都不参与比较。
    if (type !== 'blob' || oid === undefined || mode === '120000') continue
    const filePath = record.slice(tab + 1)
    entries.set(fold(filePath), { path: filePath, oid })
  }
  return entries
}

/** 基线文件的大小（`cat-file -s`），用于判断是否超过读取上限。 */
export async function baselineBlobSize(
  git: GitRunner,
  gitDir: string,
  oid: string,
): Promise<number | undefined> {
  const result = await git.run(['--git-dir', gitDir, 'cat-file', '-s', oid], { allowFail: true })
  if (result.code !== 0) return undefined
  const size = Number.parseInt(result.stdout.toString('utf8').trim(), 10)
  return Number.isFinite(size) ? size : undefined
}

/** 基线文件的内容。 */
export async function readBaselineBlob(
  git: GitRunner,
  gitDir: string,
  oid: string,
): Promise<Buffer | undefined> {
  const result = await git.run(['--git-dir', gitDir, 'cat-file', 'blob', oid], { allowFail: true })
  return result.code === 0 ? result.stdout : undefined
}

/** 三方合并是否安全：只处理 UTF-8（含 BOM）文本，且不超过 diff 上限。 */
function mergeable(content: Buffer): boolean {
  if (content.length > CHANGE_SET_MAX_PATCH_BYTES) return false
  const decoded = decodeFile(content)
  if (decoded.binary) return false
  return decoded.encoding === 'UTF-8' || decoded.encoding === 'UTF-8 with BOM'
}

/**
 * 用 `git merge-file -p` 对 base / current / child 做三方合并。
 * 返回 undefined 表示冲突（重叠、Git 失败、二进制或超限），调用方不得写主工作区。
 */
export async function mergeThreeWay(
  git: GitRunner,
  base: Buffer,
  current: Buffer,
  child: Buffer,
): Promise<Buffer | undefined> {
  if (!mergeable(base) || !mergeable(current) || !mergeable(child)) return undefined
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-merge-'))
  try {
    await Promise.all([
      fs.writeFile(path.join(dir, 'base'), base),
      fs.writeFile(path.join(dir, 'current'), current),
      fs.writeFile(path.join(dir, 'child'), child),
    ])
    const result = await git.run(['merge-file', '-p', 'current', 'base', 'child'], {
      cwd: dir,
      allowFail: true,
    })
    // exit code 0 = 干净合并；>0 = 冲突块数量；<0 = 错误。
    return result.code === 0 ? result.stdout : undefined
  } catch {
    return undefined
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** 当前内容指纹；文件不存在时用 ABSENT_HASH。 */
export const contentHash = (content: Buffer | undefined) =>
  content === undefined ? ABSENT_HASH : sha256(content)
