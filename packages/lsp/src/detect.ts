/**
 * 按文件扩展名识别语言，并在工作区 `node_modules/.bin` 与系统 `PATH` 中探测可用 LSP 可执行文件。
 * 不自动下载或安装任何外部二进制。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'

export interface LanguageInfo {
  readonly languageGroup: string
  readonly languageId: string
}

export interface LanguageServerSpec extends LanguageInfo {
  readonly displayName: string
  readonly command: string
  readonly args: readonly string[]
}

const EXT_TO_LANGUAGE: Readonly<Record<string, LanguageInfo>> = {
  '.ts': { languageGroup: 'typescript', languageId: 'typescript' },
  '.mts': { languageGroup: 'typescript', languageId: 'typescript' },
  '.cts': { languageGroup: 'typescript', languageId: 'typescript' },
  '.tsx': { languageGroup: 'typescript', languageId: 'typescriptreact' },
  '.js': { languageGroup: 'typescript', languageId: 'javascript' },
  '.mjs': { languageGroup: 'typescript', languageId: 'javascript' },
  '.cjs': { languageGroup: 'typescript', languageId: 'javascript' },
  '.jsx': { languageGroup: 'typescript', languageId: 'javascriptreact' },
  '.py': { languageGroup: 'python', languageId: 'python' },
  '.go': { languageGroup: 'go', languageId: 'go' },
  '.rs': { languageGroup: 'rust', languageId: 'rust' },
  '.c': { languageGroup: 'c-cpp', languageId: 'c' },
  '.h': { languageGroup: 'c-cpp', languageId: 'c' },
  '.cpp': { languageGroup: 'c-cpp', languageId: 'cpp' },
  '.cc': { languageGroup: 'c-cpp', languageId: 'cpp' },
  '.cxx': { languageGroup: 'c-cpp', languageId: 'cpp' },
  '.hpp': { languageGroup: 'c-cpp', languageId: 'cpp' },
}

interface ServerCandidate {
  readonly displayName: string
  readonly bin: string
  readonly args: readonly string[]
  readonly checkLocalNodeModules?: boolean
}

const GROUP_CANDIDATES: Readonly<Record<string, readonly ServerCandidate[]>> = {
  typescript: [
    {
      displayName: 'typescript-language-server',
      bin: 'typescript-language-server',
      args: ['--stdio'],
      checkLocalNodeModules: true,
    },
  ],
  python: [
    {
      displayName: 'pyright-langserver',
      bin: 'pyright-langserver',
      args: ['--stdio'],
      checkLocalNodeModules: true,
    },
    { displayName: 'pylsp', bin: 'pylsp', args: [] },
  ],
  go: [{ displayName: 'gopls', bin: 'gopls', args: [] }],
  rust: [{ displayName: 'rust-analyzer', bin: 'rust-analyzer', args: [] }],
  'c-cpp': [{ displayName: 'clangd', bin: 'clangd', args: [] }],
}

export function languageForFile(filePath: string): LanguageInfo | undefined {
  const ext = path.extname(filePath).toLowerCase()
  return EXT_TO_LANGUAGE[ext]
}

function findInPath(
  bin: string,
  envPath: string | undefined,
  exists: (p: string) => boolean,
): string | undefined {
  if (!envPath) return undefined
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue
    for (const suffix of suffixes) {
      const full = path.join(dir, `${bin}${suffix}`)
      if (exists(full)) return full
    }
  }
  return undefined
}

function detectFromCandidates(
  workspacePath: string,
  lang: LanguageInfo,
  candidates: readonly ServerCandidate[],
  deps?: {
    readonly exists?: (p: string) => boolean
    readonly envPath?: string | undefined
  },
): LanguageServerSpec | undefined {
  const exists = deps?.exists ?? existsSync
  const envPath = deps?.envPath ?? process.env['PATH']

  for (const candidate of candidates) {
    if (candidate.checkLocalNodeModules) {
      const localBin = path.join(
        workspacePath,
        'node_modules',
        '.bin',
        process.platform === 'win32' ? `${candidate.bin}.cmd` : candidate.bin,
      )
      if (exists(localBin)) {
        return {
          ...lang,
          displayName: candidate.displayName,
          command: localBin,
          args: candidate.args,
        }
      }
    }
    const globalBin = findInPath(candidate.bin, envPath, exists)
    if (globalBin) {
      return {
        ...lang,
        displayName: candidate.displayName,
        command: globalBin,
        args: candidate.args,
      }
    }
  }
  return undefined
}

export function detectLanguageServerForGroup(
  workspacePath: string,
  languageGroup: string,
  deps?: {
    readonly exists?: (p: string) => boolean
    readonly envPath?: string | undefined
  },
): LanguageServerSpec | undefined {
  const candidates = GROUP_CANDIDATES[languageGroup]
  if (!candidates) return undefined
  const lang =
    Object.values(EXT_TO_LANGUAGE).find((info) => info.languageGroup === languageGroup) ??
    ({
      languageGroup,
      languageId: languageGroup === 'c-cpp' ? 'c' : languageGroup,
    } as LanguageInfo)
  return detectFromCandidates(workspacePath, lang, candidates, deps)
}

export function detectLanguageServer(
  workspacePath: string,
  filePath: string,
  deps?: {
    readonly exists?: (p: string) => boolean
    readonly envPath?: string | undefined
  },
): LanguageServerSpec | undefined {
  const lang = languageForFile(filePath)
  if (!lang) return undefined
  const candidates = GROUP_CANDIDATES[lang.languageGroup]
  if (!candidates) return undefined
  return detectFromCandidates(workspacePath, lang, candidates, deps)
}
