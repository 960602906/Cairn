export function shouldSpawnLanguageServerInShell(platform: string, command: string): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(command)
}
