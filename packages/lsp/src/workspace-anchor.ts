/**
 * Pick a real file so LSP can start when the agent passes "." or a directory path.
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  detectLanguageServer,
  detectLanguageServerForGroup,
  languageForFile,
  type LanguageServerSpec,
} from './detect.js'

const MARKERS: readonly {
  readonly file: string
  readonly pick: (root: string) => string | undefined
}[] = [
  {
    file: 'go.mod',
    pick: (root) => findFirstFileWithExtension(root, ['.go'], 4) ?? 'main.go',
  },
  {
    file: 'Cargo.toml',
    pick: (root) =>
      (existsSync(path.join(root, 'src', 'lib.rs')) ? 'src/lib.rs' : undefined) ??
      findFirstFileWithExtension(root, ['.rs'], 4) ??
      'src/lib.rs',
  },
  {
    file: 'pyproject.toml',
    pick: (root) => findFirstFileWithExtension(root, ['.py'], 4) ?? 'setup.py',
  },
  {
    file: 'setup.py',
    pick: (root) => findFirstFileWithExtension(root, ['.py'], 4) ?? 'setup.py',
  },
  {
    file: 'package.json',
    pick: (root) =>
      findFirstFileWithExtension(root, ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts'], 5) ??
      'index.ts',
  },
]

const EXT_SEARCH = ['.go', '.rs', '.py', '.ts', '.tsx', '.c', '.h', '.cpp', '.cc', '.js']

export type LanguageGroupHint = 'typescript' | 'python' | 'go' | 'rust' | 'c-cpp'

export function isWorkspaceRelativePath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/').replace(/\/+$/, '') || '.'
  return norm === '.' || !path.extname(norm)
}

export function resolveLspAnchorPath(workspacePath: string, filePath: string): string {
  const norm = filePath.replace(/\\/g, '/').replace(/\/+$/, '') || '.'
  if (norm !== '.' && path.extname(norm)) return filePath

  const root = path.resolve(workspacePath)
  for (const marker of MARKERS) {
    if (existsSync(path.join(root, marker.file))) {
      const picked = marker.pick(root)
      if (picked && existsSync(path.join(root, picked))) return picked
    }
  }

  const direct = findFirstFileWithExtension(root, EXT_SEARCH, 5)
  if (direct) return direct
  return filePath
}

function findFirstFileWithExtension(
  root: string,
  extensions: readonly string[],
  maxDepth: number,
  depth = 0,
): string | undefined {
  if (depth > maxDepth) return undefined
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return undefined
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git' || name === 'target' || name === 'vendor') {
      continue
    }
    const full = path.join(root, name)
    const ext = path.extname(name).toLowerCase()
    if (extensions.includes(ext) && existsSync(full)) {
      return path.relative(root, full) || name
    }
  }
  if (depth >= maxDepth) return undefined
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git' || name === 'target' || name === 'vendor') {
      continue
    }
    const full = path.join(root, name)
    try {
      if (!statSync(full).isDirectory()) continue
      const nested = findFirstFileWithExtension(full, extensions, maxDepth, depth + 1)
      if (nested) return path.join(name, nested)
    } catch {
      // skip
    }
  }
  return undefined
}

export type DetectLanguageServerDeps = {
  readonly exists?: (p: string) => boolean
  readonly envPath?: string | undefined
}

export function detectLanguageServerForQuery(
  workspacePath: string,
  filePath: string,
  languageGroup?: LanguageGroupHint,
  deps?: DetectLanguageServerDeps,
): LanguageServerSpec | undefined {
  const anchor = resolveLspAnchorPath(workspacePath, filePath)
  if (languageGroup) {
    return (
      detectLanguageServerForGroup(workspacePath, languageGroup, deps) ??
      detectLanguageServer(workspacePath, anchor, deps)
    )
  }
  return detectLanguageServer(workspacePath, anchor, deps)
}

export function languageForQueryPath(
  workspacePath: string,
  filePath: string,
): ReturnType<typeof languageForFile> {
  const anchor = resolveLspAnchorPath(workspacePath, filePath)
  return languageForFile(anchor)
}
