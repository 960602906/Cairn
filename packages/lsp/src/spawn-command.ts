/**
 * Resolve how to spawn a language-server binary: npm `.bin` copies and symlinks may lack the
 * executable bit while still being valid Node or shell entrypoints.
 */
import { accessSync, constants, readFileSync } from 'node:fs'
import { shouldSpawnLanguageServerInShell } from './spawn-shell.js'

/** When the main process is Electron, spawning `process.execPath` needs this for Node semantics. */
export function languageServerProcessEnv(
  command: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (command === process.execPath && process.versions.electron) {
    return { ...base, ELECTRON_RUN_AS_NODE: '1' }
  }
  return base
}

function canExecute(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function shebangInterpreter(filePath: string): 'node' | 'sh' | undefined {
  let head: string
  try {
    head = readFileSync(filePath, 'utf8').slice(0, 256)
  } catch {
    return undefined
  }
  const match = /^#!\s*(.+)/.exec(head)
  if (!match) return undefined
  const line = (match[1] ?? '').toLowerCase()
  if (line.includes('node')) return 'node'
  if (/\bsh\b/.test(line) || line.endsWith('sh')) return 'sh'
  return undefined
}

export function resolveLanguageServerSpawn(
  command: string,
  args: readonly string[],
): { readonly command: string; readonly args: string[]; readonly shell: boolean } {
  if (shouldSpawnLanguageServerInShell(process.platform, command)) {
    return { command, args: [...args], shell: true }
  }
  const via = shebangInterpreter(command)
  if (via === 'node' && !canExecute(command)) {
    return { command: process.execPath, args: [command, ...args], shell: false }
  }
  if (canExecute(command)) {
    return { command, args: [...args], shell: false }
  }
  if (via === 'sh' && process.platform !== 'win32') {
    return { command: '/bin/sh', args: [command, ...args], shell: false }
  }
  return { command, args: [...args], shell: false }
}
