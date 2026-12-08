// @ts-check
/**
 * 桌面应用打包（M5-02 / M6-02 / M6-03，ADR-0035 / ADR-0041 / ADR-0042）。
 *
 * staging、运行时依赖探测与校验在 Windows、macOS 与 Linux 间共用；安装包目标按平台选择
 * （NSIS 只在 Windows，DMG/ZIP 只在 macOS，AppImage/deb 只在 Linux）。
 *
 * electron-builder 不能直接把 pnpm 工作区作为项目目录：工作区链接与虚拟 store 会让 `app.asar`
 * 膨胀到约 145 MB。这里先把构建产物、技能资源与“实际被主进程加载的外部依赖”复制到扁平 staging，
 * 在 staging 中安装生产依赖，再交给 electron-builder。
 *
 * 运行时依赖不手工维护：扫描 `out/main` 与 `out/preload` 中实际出现的非 Node 内建导入，并与
 * `apps/desktop/package.json` 的 dependencies 对照。遗漏会在这里失败，而不是等到安装后启动才发现。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { init as initLexer, parse as parseImports } from 'es-module-lexer'
import {
  macSigningBuilderArgs,
  macSigningEnvironment,
  readMacSigningConfig,
  readSigningConfig,
  signingBuilderArgs,
  signingEnvironment,
} from '@cairn/release-tools'
import { BUILTIN_SKILLS } from './builtin-skill.mjs'
import { verifyPackage } from './verify-package.mjs'

const THIS_DIR = import.meta.dirname
export const DESKTOP_ROOT = path.resolve(THIS_DIR, '..')
export const DEFAULT_STAGE_DIR = path.join(DESKTOP_ROOT, '.package/app')
export const DEFAULT_OUTPUT_DIR = path.join(DESKTOP_ROOT, 'dist')
export const BUILDER_CONFIG = path.join(DESKTOP_ROOT, 'electron-builder.yml')
/** `--publish never` 不生成 `app-update.yml`，由该钩子补写（M5-10）。 */
export const AFTER_PACK_HOOK = path.join(DESKTOP_ROOT, 'scripts/after-pack.cjs')
export const SCAN_DIRECTORIES = ['out/main', 'out/preload']

/** 主进程导入但不来自 npm 的模块。 */
const NON_PACKAGE_MODULES = new Set(['electron'])

/**
 * 把导入说明符映射到 npm 包名；相对路径、绝对路径、URL、Node 内建模块与 Electron 返回 undefined。
 * @param {string} specifier
 * @returns {string | undefined}
 */
export function packageNameOf(specifier) {
  const name = specifier.trim()
  if (name === '' || name.startsWith('.') || name.startsWith('/') || name.includes('://')) {
    return undefined
  }
  if (path.isAbsolute(name) || isBuiltin(name) || NON_PACKAGE_MODULES.has(name)) return undefined
  const parts = name.split('/')
  if (name.startsWith('@')) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined
  return parts[0]
}

let lexerReady

/**
 * 从构建后的 JavaScript 中提取静态与动态导入说明符。使用语法分析而不是正则，
 * 避免把注释里的 `require('debug')` 示例当成真实依赖。
 * @param {string} source
 * @returns {Promise<string[]>}
 */
export async function extractModuleSpecifiers(source) {
  lexerReady ??= initLexer
  await lexerReady
  const [imports] = parseImports(source)
  return imports.flatMap((entry) => (entry.n === undefined ? [] : [entry.n]))
}

/**
 * @param {string} directory
 * @returns {string[]}
 */
function javascriptFiles(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:c?js|mjs)$/i.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
}

/**
 * 计算必须随安装包分发的直接生产依赖。
 * @param {{
 *   desktopRoot?: string;
 *   dependencies: Readonly<Record<string, string>>;
 *   scanDirectories?: readonly string[];
 * }} options
 * @returns {Promise<{ dependencies: Record<string, string>; modules: string[] }>}
 */
export async function resolveRuntimeDependencies({
  desktopRoot = DESKTOP_ROOT,
  dependencies,
  scanDirectories = SCAN_DIRECTORIES,
}) {
  const required = new Set()
  for (const relative of scanDirectories) {
    for (const file of javascriptFiles(path.join(desktopRoot, relative))) {
      for (const specifier of await extractModuleSpecifiers(readFileSync(file, 'utf8'))) {
        const name = packageNameOf(specifier)
        if (name !== undefined) required.add(name)
      }
    }
  }
  const missing = [...required].filter((name) => !(name in dependencies))
  if (missing.length > 0) {
    throw new Error(
      `runtime imports are missing from apps/desktop/package.json dependencies: ${missing.join(', ')}`,
    )
  }
  const selected = Object.fromEntries(
    [...required].sort().map((name) => [name, /** @type {string} */ (dependencies[name])]),
  )
  return { dependencies: selected, modules: Object.keys(selected).sort() }
}

/**
 * 生成 staging 的应用清单：只保留运行时字段、直接生产依赖与 electron 版本。
 * @param {{
 *   manifest: Record<string, unknown>;
 *   dependencies: Readonly<Record<string, string>>;
 * }} options
 * @returns {Record<string, unknown>}
 */
export function createStagedManifest({ manifest, dependencies }) {
  for (const field of ['name', 'version', 'type', 'main']) {
    if (typeof manifest[field] !== 'string' || manifest[field] === '') {
      throw new Error(`apps/desktop/package.json is missing ${field}`)
    }
  }
  const electron = /** @type {Record<string, unknown> | undefined} */ (
    manifest['devDependencies']
  )?.['electron']
  if (typeof electron !== 'string' || electron === '') {
    throw new Error('apps/desktop/package.json is missing the electron devDependency')
  }
  if (Object.keys(dependencies).length === 0) {
    throw new Error('no runtime dependencies were discovered in the built main process')
  }
  return {
    name: manifest['name'],
    version: manifest['version'],
    productName: manifest['productName'] ?? 'Cairn',
    description: manifest['description'] ?? 'Cairn desktop application',
    author: manifest['author'] ?? 'Cairn contributors',
    copyright: manifest['copyright'] ?? '',
    homepage: manifest['homepage'],
    repository: manifest['repository'],
    private: true,
    type: manifest['type'],
    main: manifest['main'],
    dependencies,
    devDependencies: { electron },
    // npm 不支持 allowScripts（pnpm 字段）：安装脚本的执行与否由下方 installProductionDependencies
    // 的最小环境白名单与锁文件控制，写在这里只会造成“只允许 koffi”的假象。
  }
}

/**
 * @param {string} file
 * @returns {Record<string, unknown>}
 */
export function readJsonFile(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object`)
  }
  return /** @type {Record<string, unknown>} */ (parsed)
}

/**
 * 从 pnpm-lock.yaml 的 `importers.apps/desktop.dependencies` 段读出每个依赖的锁定版本
 * （`version: 1.2.3`，去掉 `(peer@x)` 后缀）。staging 清单按这些精确版本安装，npm 的解析
 * 与 CI 验证过的 pnpm 树一致（M6-03）。锁文件里没有的依赖保持原声明。
 * @param {Readonly<Record<string, string>>} dependencies
 * @param {string} [desktopRoot]
 * @returns {Record<string, string>}
 */
export function lockedRuntimeVersions(dependencies, desktopRoot = DESKTOP_ROOT) {
  const lockPath = path.join(desktopRoot, '..', '..', 'pnpm-lock.yaml')
  if (!existsSync(lockPath)) return { ...dependencies }
  const lines = readFileSync(lockPath, 'utf8').split('\n')
  const versions = new Map()
  let inDesktop = false
  let inDeps = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (/^ {2}apps\/desktop:$/.test(line)) {
      inDesktop = true
      continue
    }
    if (inDesktop && !inDeps && /^ {2}\S/.test(line)) {
      inDesktop = false
      continue
    }
    if (!inDesktop) continue
    if (/^ {4}dependencies:$/.test(line)) {
      inDeps = true
      continue
    }
    if (inDeps) {
      if (/^ {4}\S/.test(line)) {
        inDeps = false
        continue
      }
      const name = /^ {6}['"]?([^'":]+)['"]?:$/.exec(line)?.[1]
      if (name !== undefined) {
        // 条目格式为 `name:` / `specifier:` / `version:`，version 在 name 之后一到两行。
        const version =
          /^ {8}version: (\S+)/.exec(lines[i + 1] ?? '')?.[1] ??
          /^ {8}version: (\S+)/.exec(lines[i + 2] ?? '')?.[1]
        if (version !== undefined && version !== 'link:') {
          versions.set(name, version.replace(/\(.*\)$/, ''))
        }
      }
    }
  }
  return Object.fromEntries(
    Object.entries(dependencies).map(([name, specifier]) => [
      name,
      versions.get(name) ?? specifier,
    ]),
  )
}

/**
 * 构建产物里随包的 ripgrep 相对路径：Windows 带 `.exe`，macOS / Linux 不带。
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function stagedBinaryPath(platform = process.platform) {
  return `bin/${platform === 'win32' ? 'rg.exe' : 'rg'}`
}

/**
 * 复制构建产物到独立 staging，并写入裁剪后的 package.json。
 * @param {{
 *   desktopRoot?: string;
 *   stageDir?: string;
 *   dependencies: Readonly<Record<string, string>>;
 *   platform?: NodeJS.Platform;
 * }} options
 * @returns {{ manifest: Record<string, unknown>; modules: string[] }}
 */
export function stageApplication({
  desktopRoot = DESKTOP_ROOT,
  stageDir = DEFAULT_STAGE_DIR,
  dependencies,
  platform = process.platform,
}) {
  const outDir = path.join(desktopRoot, 'out')
  for (const required of [
    'main/index.js',
    'main/startup.js',
    'main/agent-host.js',
    'preload/index.cjs',
    'renderer/index.html',
    stagedBinaryPath(platform),
    // Linux 沙箱包装器（ADR-0054）：Linux 构建必须带上；其他平台没有这个文件
    ...(platform === 'linux' ? ['bin/cairn-linux-sandbox'] : []),
    'build-info.json',
    'THIRD_PARTY_NOTICES.txt',
  ]) {
    if (!existsSync(path.join(outDir, required))) {
      throw new Error(`apps/desktop/out/${required} is missing; run \`pnpm build\` first`)
    }
  }
  for (const name of BUILTIN_SKILLS) {
    const skillFile = path.join(desktopRoot, 'resources/skills', name, 'SKILL.md')
    if (!existsSync(skillFile)) throw new Error(`built-in skills are missing: ${skillFile}`)
  }

  const desktopManifest = readJsonFile(path.join(desktopRoot, 'package.json'))
  const stagedManifest = createStagedManifest({ manifest: desktopManifest, dependencies })
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })
  cpSync(outDir, path.join(stageDir, 'out'), { recursive: true })
  cpSync(path.join(desktopRoot, 'resources'), path.join(stageDir, 'resources'), {
    recursive: true,
  })
  cpSync(path.join(desktopRoot, 'build'), path.join(stageDir, 'build'), { recursive: true })
  writeFileSync(path.join(stageDir, 'package.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`)
  // 隔离开发机的 ~/.npmrc（可能包含 authToken 或 npm 11 不接受的项目级 allow-scripts）。
  writeFileSync(
    path.join(stageDir, '.npmrc'),
    'registry=https://registry.npmjs.org/\nfund=false\naudit=false\n',
  )
  return { manifest: stagedManifest, modules: Object.keys(dependencies).sort() }
}

/**
 * 依赖安装脚本能读到的环境变量白名单（M6-03）：npm 需要路径、家目录、临时目录与工具链定位；
 * 签名 / 公证 / 发布口令等密钥绝不透传，任何依赖的安装脚本都无法读到它们。
 * Windows 的环境变量名不区分大小写，比较时统一小写。
 */
const INSTALL_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'USERPROFILE',
  'TEMP',
  'TMP',
  'TMPDIR',
  'COMSPEC',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'LOCALAPPDATA',
  'APPDATA',
  'PROGRAMDATA',
  'XDG_CACHE_HOME',
  'npm_config_cache',
  // 企业代理（URL 可能带凭据，但安装必须联网；与签名密钥相比风险更低，仍列入白名单）。
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
])

/** 按白名单从进程环境挑选变量，只返回名单内的条目。 */
export function installChildEnv(/** @type {NodeJS.ProcessEnv} */ env) {
  /** @type {NodeJS.ProcessEnv} */
  const child = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (lower === 'npm_config_allow_scripts') continue
    if (![...INSTALL_ENV_KEYS].some((allowed) => allowed.toLowerCase() === lower)) continue
    child[key] = value
  }
  return child
}

/**
 * 在 staging 中执行扁平生产依赖安装。两步：
 * 1. `npm install --package-lock-only --ignore-scripts`：按（已精确固定的）清单生成锁文件，不运行任何脚本；
 * 2. `npm ci --omit=dev`：按锁文件重装，运行安装脚本（koffi 借此放置平台预编译二进制），
 *    树与 CI 验证过的 pnpm 解析保持一致（M6-03）。
 * 两步都使用最小环境白名单，签名 / 公证口令不进入依赖的安装脚本。
 * @param {{
 *   stageDir?: string;
 *   runner?: typeof spawnSync;
 *   env?: NodeJS.ProcessEnv;
 *   platform?: NodeJS.Platform;
 * }} [options]
 */
export function installProductionDependencies({
  stageDir = DEFAULT_STAGE_DIR,
  runner = spawnSync,
  env = process.env,
  platform = process.platform,
} = {}) {
  const npm = platform === 'win32' ? 'npm.cmd' : 'npm'
  const childEnv = {
    ...installChildEnv(env),
    NPM_CONFIG_USERCONFIG: path.join(stageDir, '.npmrc'),
    npm_config_userconfig: path.join(stageDir, '.npmrc'),
    NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/',
  }
  const base = ['--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/']
  const run = (/** @type {string[]} */ args) =>
    runner(npm, args, {
      cwd: stageDir,
      env: childEnv,
      stdio: 'inherit',
      windowsHide: true,
      shell: platform === 'win32',
    })
  const locked = run(['install', '--package-lock-only', '--ignore-scripts', ...base])
  if (locked.status !== 0) {
    throw new Error(
      `npm install --package-lock-only in the staging directory failed with ${locked.status ?? locked.signal}`,
    )
  }
  const result = run(['ci', '--omit=dev', ...base])
  if (result.status !== 0) {
    throw new Error(`npm ci in the staging directory failed with ${result.status ?? result.signal}`)
  }
}

/**
 * 删除 staging 中与目标平台无关的原生预编译文件和 better-sqlite3 的 C 源码。
 * 安装包只支持各平台 x64（macOS 另有 arm64）；保留其他平台只会增加体积与扫描面。
 *
 * macOS 在同一个构建里产出 arm64 与 x64 两个应用，因此两份 darwin 预编译都必须保留，
 * 否则 x64 应用会加载 arm64 的 better-sqlite3（M6-07 修正）。
 * @param {{
 *   stageDir?: string;
 *   platform?: NodeJS.Platform;
 *   arch?: NodeJS.Architecture;
 * }} [options]
 * @returns {{ removed: string[]; kept: string[] }}
 */
export function pruneStagedDependencies({
  stageDir = DEFAULT_STAGE_DIR,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const prebuilds = path.join(stageDir, 'node_modules/better-sqlite3/prebuilds')
  const keep =
    platform === 'darwin' ? ['darwin-arm64.node', 'darwin-x64.node'] : [`${platform}-${arch}.node`]
  const removed = []
  if (existsSync(prebuilds)) {
    for (const entry of readdirSync(prebuilds, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (keep.includes(entry.name)) continue
      rmSync(path.join(prebuilds, entry.name), { force: true })
      removed.push(entry.name)
    }
  }
  const sqliteDeps = path.join(stageDir, 'node_modules/better-sqlite3/deps')
  if (existsSync(sqliteDeps)) {
    rmSync(sqliteDeps, { recursive: true, force: true })
    removed.push('better-sqlite3/deps')
  }
  const ptyPrebuilds = path.join(stageDir, 'node_modules/node-pty/prebuilds')
  const ptyKeep = platform === 'darwin' ? ['darwin-arm64', 'darwin-x64'] : [`${platform}-${arch}`]
  if (existsSync(ptyPrebuilds)) {
    for (const entry of readdirSync(ptyPrebuilds, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (ptyKeep.includes(entry.name)) {
        if (platform !== 'win32') {
          const helper = path.join(ptyPrebuilds, entry.name, 'spawn-helper')
          if (existsSync(helper)) chmodSync(helper, 0o755)
        }
        continue
      }
      rmSync(path.join(ptyPrebuilds, entry.name), { recursive: true, force: true })
      removed.push(`node-pty/prebuilds/${entry.name}`)
    }
  }
  if (platform !== 'win32') {
    const releaseHelper = path.join(stageDir, 'node_modules/node-pty/build/Release/spawn-helper')
    if (existsSync(releaseHelper)) chmodSync(releaseHelper, 0o755)
  }
  return { removed, kept: keep }
}

/**
 * @param {string} desktopRoot
 * @returns {string}
 */
export function electronBuilderCli(desktopRoot = DESKTOP_ROOT) {
  const require = createRequire(path.join(desktopRoot, 'package.json'))
  return path.join(path.dirname(require.resolve('electron-builder/package.json')), 'cli.js')
}

/**
 * 运行 electron-builder；普通构建永远不发布。
 * @param {{
 *   target: 'dir' | 'nsis' | 'mac' | 'linux';
 *   desktopRoot?: string;
 *   stageDir?: string;
 *   outputDir?: string;
 *   runner?: typeof spawnSync;
 *   env?: NodeJS.ProcessEnv;
 *   platform?: NodeJS.Platform;
 *   signing?: ReturnType<typeof readSigningConfig>;
 *   macSigning?: ReturnType<typeof readMacSigningConfig>;
 * }} options
 */
export function runElectronBuilder({
  target,
  desktopRoot = DESKTOP_ROOT,
  stageDir = DEFAULT_STAGE_DIR,
  outputDir = DEFAULT_OUTPUT_DIR,
  runner = spawnSync,
  env = process.env,
  platform = process.platform,
  signing = readSigningConfig(env),
  macSigning = platform === 'darwin' ? readMacSigningConfig(env) : { mode: 'adhoc' },
}) {
  // 安装包只能在对应平台上构建：NSIS 需要 Windows，DMG 需要 macOS，AppImage/deb 需要 Linux
  // （ADR-0035、ADR-0041、ADR-0042）。
  if (target === 'nsis' && platform !== 'win32') {
    throw new Error('NSIS packaging is supported on Windows only (ADR-0035)')
  }
  if (target === 'mac' && platform !== 'darwin') {
    throw new Error('macOS packaging must run on macOS (ADR-0041)')
  }
  if (target === 'linux' && platform !== 'linux') {
    throw new Error('Linux packaging must run on Linux (ADR-0042)')
  }
  const args = [
    electronBuilderCli(desktopRoot),
    '--projectDir',
    stageDir,
    '--config',
    BUILDER_CONFIG,
    '--config.directories.output',
    outputDir,
    '--config.afterPack',
    AFTER_PACK_HOOK,
    '--publish',
    'never',
  ]
  // 签名材料只进入对应平台的参数与环境变量，不出现在命令行与构建日志里。
  if (platform === 'win32') args.push(...signingBuilderArgs(signing))
  if (platform === 'darwin') args.push(...macSigningBuilderArgs(macSigning))
  if (target === 'dir') args.push('--dir')
  else if (target === 'nsis') args.push('--win', 'nsis')
  // 命令行的目标名会覆盖配置里的 arch 列表，默认只构建宿主架构；这里显式要求两个架构，
  // 否则 Apple Silicon 构建机只会产出 arm64，发布校验会因缺 x64 而失败（ADR-0041）。
  else if (target === 'mac') args.push('--mac', 'dmg', 'zip', '--x64', '--arm64')
  else args.push('--linux', 'AppImage', 'deb')
  const result = runner(process.execPath, args, {
    cwd: desktopRoot,
    env:
      platform === 'darwin'
        ? macSigningEnvironment(macSigning, env)
        : platform === 'win32'
          ? signingEnvironment(signing, env)
          : env,
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`electron-builder failed with ${result.status ?? result.signal}`)
  }
}

/**
 * 写 SHA-256 校验和（`<hex>  <file name>`）。
 * @param {string} file
 * @returns {string} 校验和文件路径
 */
export function writeChecksum(file) {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
  const target = `${file}.sha256`
  writeFileSync(target, `${hash}  ${path.basename(file)}\n`)
  return target
}

/**
 * macOS 安装包里必须出现的产物：两个架构各一个 DMG（安装）与 ZIP（更新用）。
 * @param {readonly string[]} files dist 目录中的文件名
 * @param {string} version
 * @returns {{ missing: string[]; present: string[] }}
 */
export function macArtifacts(files, version) {
  const required = ['arm64', 'x64'].flatMap((arch) =>
    ['dmg', 'zip'].map((ext) => `Cairn-${version}-mac-${arch}.${ext}`),
  )
  const present = required.filter((name) => files.includes(name))
  return { missing: required.filter((name) => !present.includes(name)), present }
}

/**
 * Linux 安装包里必须出现的产物：AppImage（更新用）与 deb（系统安装）。
 * @param {readonly string[]} files dist 目录中的文件名
 * @param {string} version
 * @returns {{ missing: string[]; present: string[] }}
 */
export function linuxArtifacts(files, version) {
  const required = ['AppImage', 'deb'].map((ext) => `Cairn-${version}-linux-x64.${ext}`)
  const present = required.filter((name) => files.includes(name))
  return { missing: required.filter((name) => !present.includes(name)), present }
}

/**
 * 解析命令行参数并执行完整打包。
 * @param {{
 *   argv?: readonly string[];
 *   desktopRoot?: string;
 *   stageDir?: string;
 *   outputDir?: string;
 *   install?: typeof installProductionDependencies;
 *   build?: typeof runElectronBuilder;
 *   verify?: typeof verifyPackage;
 *   platform?: NodeJS.Platform;
 *   log?: (line: string) => void;
 * }} [options]
 * @returns {Promise<number>}
 */
export async function main({
  argv = process.argv.slice(2),
  desktopRoot = DESKTOP_ROOT,
  stageDir = DEFAULT_STAGE_DIR,
  outputDir = DEFAULT_OUTPUT_DIR,
  install = installProductionDependencies,
  build = runElectronBuilder,
  verify = verifyPackage,
  platform = process.platform,
  log = (line) => console.log(line),
} = {}) {
  const target = argv.includes('--mac')
    ? 'mac'
    : argv.includes('--linux')
      ? 'linux'
      : argv.includes('--nsis')
        ? 'nsis'
        : argv.includes('--dir')
          ? 'dir'
          : undefined
  if (target === undefined) {
    throw new Error('usage: packaging.mjs --dir|--nsis|--mac|--linux')
  }
  const desktopManifest = readJsonFile(path.join(desktopRoot, 'package.json'))
  const dependencies = /** @type {Record<string, string>} */ (desktopManifest['dependencies'] ?? {})
  const runtime = await resolveRuntimeDependencies({ desktopRoot, dependencies })
  // staging 安装用 pnpm-lock 的精确版本（M6-03），npm 树与许可证检查的 pnpm 树一致
  const pinned = lockedRuntimeVersions(runtime.dependencies, desktopRoot)
  log(`package: ${runtime.modules.length} runtime dependencies: ${runtime.modules.join(', ')}`)
  const staged = stageApplication({
    desktopRoot,
    stageDir,
    dependencies: pinned,
    platform,
  })
  log(`package: staged Cairn ${String(staged.manifest['version'])} in ${stageDir}`)
  install({ stageDir })
  const pruned = pruneStagedDependencies({ stageDir })
  log(`package: pruned ${pruned.removed.length} unnecessary native/source entries`)
  build({ target, desktopRoot, stageDir, outputDir, platform })
  const version = String(staged.manifest['version'])
  if (target === 'nsis') {
    const installer = path.join(outputDir, `Cairn-${version}-windows-x64-setup.exe`)
    if (!existsSync(installer)) throw new Error(`NSIS installer was not created: ${installer}`)
    writeChecksum(installer)
  }
  if (target === 'mac' || target === 'linux') {
    const files = existsSync(outputDir) ? readdirSync(outputDir) : []
    const { missing, present } =
      target === 'mac' ? macArtifacts(files, version) : linuxArtifacts(files, version)
    if (missing.length > 0) {
      throw new Error(
        `${target === 'mac' ? 'macOS' : 'Linux'} artifacts were not created: ${missing.join(', ')}`,
      )
    }
    for (const name of present) writeChecksum(path.join(outputDir, name))
  }
  const problems = await verify({ desktopRoot, outputDir, target, platform })
  if (problems.length > 0) {
    for (const problem of problems) console.error(`package: ${problem}`)
    return 1
  }
  const labels = {
    dir: 'unpacked application',
    nsis: 'NSIS installer',
    mac: 'DMG and ZIP',
    linux: 'AppImage and deb',
  }
  log(`package: ${labels[target]} verified`)
  return 0
}

/* v8 ignore start -- CLI bootstrap is executed by `pnpm package:*`, not by unit tests. */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
/* v8 ignore stop */
