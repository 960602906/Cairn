/**
 * electron-vite 构建配置（ADR-0002，架构 §4、§24）。
 *
 * 四个入口：
 * - `main`：主进程，`src/main/index.ts`；
 * - `startup`：单实例锁内的启动模块，`src/main/startup.ts`（与 `index.ts` 同目录，保持 `import.meta.dirname`）；
 * - `agent-host`：agent 宿主（utilityProcess），`src/agent-host/index.ts`，与主进程同属 Node 环境，
 *   作为 main 构建的第二个入口输出到 `out/main/agent-host.js`；
 * - `preload`：`src/preload/index.ts`，在沙箱中运行，输出 CommonJS（`out/preload/index.cjs`）；
 * - `renderer`：React 界面，`src/renderer/index.html`。
 *
 * 工作区包（`@cairn/*`）以 TypeScript 源码导出，必须打进产物，不能作为外部依赖。
 * pi（`@earendil-works/*`）只是 runtime-pi 的依赖，不在本包的 dependencies 中，因此同样打进宿主产物（S1：
 * 依赖外置时 app.asar 几乎全是 node_modules，打包后宿主加载更快）。各接口格式的实现是按需加载的独立分块。
 * koffi（@cairn/shell 的 Job Object，M1-09b）相反，列在本包的 dependencies 中、不打进产物：它按自身所在位置
 * 查找各平台的预编译二进制（`@koromix/koffi-<平台>`），打包时（M5）需列入 asarUnpack。
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { rgPath } from '@vscode/ripgrep'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import { buildContentSecurityPolicy } from './src/main/security.js'

const root = import.meta.dirname
const workspacePackages = [
  '@cairn/protocol',
  '@cairn/core',
  '@cairn/storage',
  '@cairn/i18n',
  '@cairn/runtime-pi',
  '@cairn/tools',
  '@cairn/shell',
  '@cairn/checkpoint',
  '@cairn/skills',
  '@cairn/mcp',
  '@cairn/lsp',
]

/** 工作区包里纯 TypeScript、可以安全摇树的包（首屏只用到其中很少一部分）。 */
const TREESHAKE_SAFE_PACKAGES = ['protocol', 'core', 'i18n']

function isTreeshakeSafeSource(id: string): boolean {
  const normalized = id.replaceAll('\\', '/')
  return TREESHAKE_SAFE_PACKAGES.some((pkg) => normalized.includes(`/packages/${pkg}/src/`))
}

/** 把 CSP 以 `<meta>` 写入界面 HTML（`file:` 加载时没有响应头）。开发服务器使用放宽的版本。 */
function contentSecurityPolicy(): Plugin {
  let dev = false
  return {
    name: 'cairn-csp',
    configResolved(config) {
      dev = config.command === 'serve'
    },
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: buildContentSecurityPolicy({ dev }),
          },
          injectTo: 'head-prepend',
        },
      ]
    },
  }
}

/**
 * 把当前平台的 ripgrep（`@vscode/ripgrep` 的平台包）复制到 `out/bin/`，供 `search` 工具使用（M1-07b）。
 * 安装包打包时（M5）需把 `out/bin/` 列入 asarUnpack；许可证见 THIRD_PARTY_NOTICES。
 */
function bundleRipgrep(): Plugin {
  return {
    name: 'cairn-ripgrep',
    apply: 'build',
    closeBundle() {
      const dir = resolve(root, 'out/bin')
      const target = resolve(dir, basename(rgPath))
      mkdirSync(dir, { recursive: true })
      copyFileSync(rgPath, target)
      chmodSync(target, 0o755)
    },
  }
}

/**
 * 把 Linux 沙箱包装器复制到 `out/bin/`（ADR-0054）。二进制由 CI 的 build-linux 任务
 * 或 `packages/shell/native/linux-sandbox/build.sh` 预先构建，存放在该目录；只在
 * Linux 构建机上复制（其他平台不需要）。文件缺失时跳过——Windows/macOS 不受影响，
 * Linux 打包由 verify-package 检查缺失并失败。
 */
function bundleLinuxSandbox(): Plugin {
  return {
    name: 'cairn-linux-sandbox',
    apply: 'build',
    closeBundle() {
      if (process.platform !== 'linux') return
      const source = resolve(root, '../../packages/shell/native/linux-sandbox/cairn-linux-sandbox')
      if (!existsSync(source)) {
        // 构建脚本先于 electron-vite 运行（package.json 的 build 流程）；缺失说明构建顺序错误
        throw new Error(
          'cairn-linux-sandbox is missing: run packages/shell/native/linux-sandbox/build.sh before building the desktop app on Linux',
        )
      }
      const dir = resolve(root, 'out/bin')
      const target = resolve(dir, 'cairn-linux-sandbox')
      mkdirSync(dir, { recursive: true })
      copyFileSync(source, target)
      chmodSync(target, 0o755)
    },
  }
}

export default defineConfig({
  main: {
    plugins: [bundleRipgrep(), bundleLinuxSandbox()],
    build: {
      externalizeDeps: { exclude: workspacePackages },
      rollupOptions: {
        input: {
          index: resolve(root, 'src/main/index.ts'),
          startup: resolve(root, 'src/main/startup.ts'),
          'agent-host': resolve(root, 'src/agent-host/index.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      // 沙箱中的 preload 不能 require 第三方模块，所有依赖（含 zod）都必须打进产物
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(root, 'src/preload/index.ts') },
        // 沙箱中的 preload 只支持 CommonJS
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(root, 'src/renderer'),
    // 文件树图标按需从静态资源加载，避免把整套 SVG 打进 JS。
    publicDir: resolve(root, 'node_modules/vscode-material-icons/generated/icons'),
    plugins: [contentSecurityPolicy(), react(), tailwindcss()],
    server: {
      /**
       * 在 dev server 启动时就转换首屏模块（入口及其静态依赖），与主进程启动、Electron 开窗并行，
       * 界面请求这些模块时直接命中缓存。按需加载的视图不在静态图里，不会被预热。
       */
      warmup: { clientFiles: ['./main.tsx'] },
    },
    build: {
      rollupOptions: {
        input: { index: resolve(root, 'src/renderer/index.html') },
        /**
         * 工作区包没有导入副作用，但 `export *` 桶会把 zod 与全部协议 schema 一起带进首屏，
         * 只有把它们标成"无副作用"才摇得掉。只在渲染进程构建里这么做：主进程与 agent 宿主
         * 共用一次构建、多个入口，改掉摇树策略后共享分块会反向引用宿主入口（`agent-host.js`
         * 会被拉进主进程求值，`process.parentPort` 因此崩掉）。
         */
        treeshake: { moduleSideEffects: (id) => !isTreeshakeSafeSource(id) },
      },
    },
  },
})
