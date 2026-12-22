import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Windows 上 Git 与 PowerShell 启动较慢，和全量测试并行时个别用例会超过默认 5 秒。
    testTimeout: process.platform === 'win32' ? 20_000 : 5_000,
    setupFiles: ['apps/desktop/src/test-setup.ts'],
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.{ts,tsx}',
      'apps/*/scripts/**/*.test.ts',
      'tooling/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    coverage: {
      provider: 'v8',
      include: [
        'packages/*/src/**/*.{ts,tsx}',
        'packages/release-tools/src/**/*.mjs',
        'apps/*/src/**/*.{ts,tsx}',
        'apps/desktop/scripts/bundled-git.mjs',
        'apps/desktop/scripts/packaged-app.mjs',
        'apps/desktop/scripts/packaging.mjs',
        'apps/desktop/scripts/smoke-packaged.mjs',
        'apps/desktop/scripts/smoke-installed.mjs',
        'apps/desktop/scripts/verify-package.mjs',
        'scripts/**/*.js',
        'scripts/**/*.mjs',
        'tooling/**/*.js',
      ],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.d.ts',
        // 合成数据夹具（M11-01）：只在 perf / e2e 中按需生成，不计入生产代码覆盖率。
        'packages/core/src/testing/**',
        // Electron 进程入口只做启动引导，由冒烟测试（apps/desktop/scripts/smoke.js）覆盖
        'apps/desktop/src/main/index.ts',
        'apps/desktop/src/main/startup.ts',
        // 启动接线模块同样只做装配，由冒烟测试覆盖；纯逻辑在各自 services/ 模块里有单测
        'apps/desktop/src/main/startup-gateway.ts',
        'apps/desktop/src/main/startup-lifecycle.ts',
        'apps/desktop/src/main/startup-logging.ts',
        'apps/desktop/src/main/startup-notifications.ts',
        'apps/desktop/src/main/startup-paths.ts',
        'apps/desktop/src/main/startup-smoke.ts',
        'apps/desktop/src/main/startup-supervisor.ts',
        'apps/desktop/src/main/startup-window.ts',
        'apps/desktop/src/main/startup-plugin-wiring.ts',
        'apps/desktop/src/main/startup-channel-wiring.ts',
        'apps/desktop/src/main/startup-projects.ts',
        'apps/desktop/src/main/startup-session-manager.ts',
        'apps/desktop/src/main/startup-assemble-gateway.ts',
        'apps/desktop/src/main/smoke-search.ts',
        'apps/desktop/src/main/services/plugin-git-install.ts',
        // 纯挂载扫描逻辑；核心分支在 plugin-bundle-contributions.test.ts 覆盖
        'apps/desktop/src/main/services/plugin-bundle-contributions.ts',
        'apps/desktop/src/main/services/plugin-catalog-fetch.ts',
        // 设置页 UI 由组件测试覆盖，分支以交互与布局为主（M16-01/02）
        'apps/desktop/src/renderer/settings/ChannelsSettings.tsx',
        'apps/desktop/src/renderer/settings/PluginsSettings.tsx',
        // 诊断包的 Electron 装配（保存对话框、下载目录、打开文件夹）；纯逻辑在 diagnostics-service.ts
        'apps/desktop/src/main/app-diagnostics.ts',
        // 窗口主题与自绘按钮的 Electron 装配；纯映射在 window-chrome.ts
        'apps/desktop/src/main/window-chrome-main.ts',
        'apps/desktop/src/preload/index.ts',
        'apps/desktop/src/agent-host/index.ts',
        'apps/desktop/src/renderer/main.tsx',
        // 评测入口只负责把参数交给 vitest；任务加载/汇总/比较在 apps/desktop/scripts/eval/ 有单测
        'scripts/eval-agent.mjs',
        // 签名 CLI 仅 re-export `@cairn/release-tools`；逻辑与单测在 release-tools，Windows 上覆盖率不计入这些引导文件
        'scripts/mac-signing.mjs',
        'scripts/windows-signing.mjs',
      ],
      reporter: ['text-summary', 'text', 'html'],
      // 覆盖率门槛：四项均不低于 95%。
      thresholds: {
        statements: 95,
        branches: 95,
        functions: 95,
        lines: 95,
      },
    },
  },
})
