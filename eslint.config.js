// @ts-check
import { builtinModules } from 'node:module'
import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import noCrossPackageRelative from './tooling/eslint/no-cross-package-relative.js'
import noLiteralUiText from './tooling/eslint/no-literal-ui-text.js'
import noMagicProtocolStrings from './tooling/eslint/no-magic-protocol-strings.js'

/**
 * 依赖边界（ADR-0015，架构 §5）：每个包允许引用的 @cairn/* 包。
 * 新建包时必须在这里登记，否则它不能引用任何 @cairn/* 包。
 * 依赖方向自上而下，禁止反向引用。
 */
const ALLOWED_CAIRN_DEPS = {
  'packages/protocol': [],
  'packages/core': ['protocol'],
  'packages/storage': ['protocol', 'core'],
  'packages/i18n': [],
  'packages/runtime-pi': ['protocol', 'core'],
  'packages/tools': ['protocol', 'core', 'shell'],
  'packages/shell': [],
  'packages/checkpoint': [],
  'packages/skills': [],
  'packages/mcp': [],
  'packages/lsp': [],
  'packages/release-tools': [],
  'apps/desktop': [
    'protocol',
    'core',
    'storage',
    'i18n',
    'runtime-pi',
    'tools',
    'shell',
    'checkpoint',
    'skills',
    'mcp',
    'lsp',
    'release-tools',
  ],
}

/** 只有 runtime-pi 可以引用 pi（ADR-0004）。包含旧的包作用域。 */
const PI_PACKAGES = '^@(earendil-works|mariozechner)/'
const PI_OWNER = 'packages/runtime-pi'

/** 渲染进程没有任何 Node 能力（架构 §3、§17）。 */
const NODE_BUILTINS = builtinModules.filter((m) => !m.startsWith('_'))

/**
 * @param {string} pkg
 * @param {{ extraPatterns?: { regex: string, message: string }[] }} [extra]
 * @returns {import('eslint').Linter.RuleEntry}
 */
function restrictedImports(pkg, extra = {}) {
  const allowed = ALLOWED_CAIRN_DEPS[/** @type {keyof typeof ALLOWED_CAIRN_DEPS} */ (pkg)] ?? []
  // 允许子路径入口（如 `@cairn/protocol/runtime`）：包名之后是 `/` 或结束都算同一依赖。
  const cairnRegex = allowed.length ? `^@cairn/(?!(${allowed.join('|')})(/|$))` : '^@cairn/'
  /** @type {{ regex: string, message: string }[]} */
  const patterns = [
    {
      regex: cairnRegex,
      message: `Dependency boundary: ${pkg} may only import @cairn/{${allowed.join(',')}} (see eslint.config.js ALLOWED_CAIRN_DEPS).`,
    },
  ]
  if (pkg !== PI_OWNER) {
    patterns.push({
      regex: PI_PACKAGES,
      message:
        'Only packages/runtime-pi may import pi (ADR-0004). Use the AgentRuntime interface from @cairn/core.',
    })
  }
  if (pkg.startsWith('packages/')) {
    patterns.push({
      regex: '^electron$',
      message: 'Library packages must not depend on Electron; only apps/desktop may.',
    })
  }
  patterns.push(...(extra.extraPatterns ?? []))
  return ['error', { patterns }]
}

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/coverage/**',
      '.cache/**',
      '.scratch/**',
      'apps/desktop/resources/git/**',
      'design/**/*.cjs',
      'spikes/m5/work/**',
      'spikes/m5/downloads/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      cairn: {
        rules: {
          'no-cross-package-relative': noCrossPackageRelative,
          'no-literal-ui-text': noLiteralUiText,
          'no-magic-protocol-strings': noMagicProtocolStrings,
        },
      },
    },
    rules: {
      'cairn/no-cross-package-relative': 'error',
      // 所有文件（含 JS，经 checkJs）都由 tsc 检查未定义变量，no-undef 会对 Node 全局变量误报。
      'no-undef': 'off',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  ...Object.keys(ALLOWED_CAIRN_DEPS).map((pkg) => ({
    files: [`${pkg}/**/*.{ts,tsx,js,mjs}`],
    rules: { 'no-restricted-imports': restrictedImports(pkg) },
  })),
  {
    // 禁止在业务代码中直接使用协议事件名或明确协议状态的魔法字符串
    files: ['packages/*/src/**/*.{ts,tsx}', 'apps/desktop/src/**/*.{ts,tsx}'],
    ignores: [
      '**/*.test.{ts,tsx}',
      '**/*.perf.{ts,tsx}',
      'packages/protocol/src/**',
      'apps/desktop/src/renderer/dev/**',
    ],
    rules: { 'cairn/no-magic-protocol-strings': 'error' },
  },
  {
    // 界面文案一律走 i18n（ADR-0013）；测试文件与只在开发模式出现的组件预览页（dev/）除外
    files: ['apps/desktop/src/renderer/**/*.{tsx,jsx}'],
    ignores: ['**/*.test.{tsx,jsx}', 'apps/desktop/src/renderer/dev/**'],
    rules: { 'cairn/no-literal-ui-text': 'error' },
  },
  {
    // 颜色一律走设计令牌（视觉规范 §3，ADR-0024）；品牌色集中登记，单独豁免
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    ignores: [
      '**/*.test.{ts,tsx}',
      'apps/desktop/src/renderer/settings/provider-brand.ts',
      'apps/desktop/src/renderer/hooks/use-ticker.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='setInterval']",
          message:
            'Do not use setInterval directly in the renderer. Use useTicker from hooks/use-ticker.ts (M11-03).',
        },
        {
          selector:
            "CallExpression[callee.object.name='window'][callee.property.name='setInterval']",
          message:
            'Do not use setInterval directly in the renderer. Use useTicker from hooks/use-ticker.ts (M11-03).',
        },
        {
          selector: 'Literal[value=/#[0-9a-fA-F]{3,8}|rgba?\\(|hsla?\\(/]',
          message:
            'Hard-coded color. Use a design token from tokens.css or its Tailwind class (ADR-0024).',
        },
        {
          selector: 'TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}|rgba?\\(|hsla?\\(/]',
          message:
            'Hard-coded color. Use a design token from tokens.css or its Tailwind class (ADR-0024).',
        },
        {
          selector:
            'Literal[value=/\\b(?:bg|text|border|fill|stroke|ring|shadow|from|to|via|divide|placeholder|decoration|outline)-(?:white|black)\\b/]',
          message:
            'Hard-coded named color. Use a semantic design token instead of white/black (ADR-0024).',
        },
        {
          selector:
            'TemplateElement[value.raw=/\\b(?:bg|text|border|fill|stroke|ring|shadow|from|to|via|divide|placeholder|decoration|outline)-(?:white|black)\\b/]',
          message:
            'Hard-coded named color. Use a semantic design token instead of white/black (ADR-0024).',
        },
        {
          selector: 'Literal[value=/\\btext-\\[[0-9.]+(?:px|rem)\\]/]',
          message:
            'Absolute font size. Use a type token (text-ui / text-note / text-caption / text-micro / text-glyph) instead (visual-style §4).',
        },
        {
          selector: 'TemplateElement[value.raw=/\\btext-\\[[0-9.]+(?:px|rem)\\]/]',
          message:
            'Absolute font size. Use a type token (text-ui / text-note / text-caption / text-micro / text-glyph) instead (visual-style §4).',
        },
        {
          selector: 'Literal[value=/\\brounded-\\[[0-9.]+px\\]/]',
          message:
            'Absolute radius. Use a radius token (rounded-micro / rounded-xs / rounded-sm / rounded-item / rounded-card / rounded-dialog) instead (visual-style §5).',
        },
        {
          selector: 'TemplateElement[value.raw=/\\brounded-\\[[0-9.]+px\\]/]',
          message:
            'Absolute radius. Use a radius token (rounded-micro / rounded-xs / rounded-sm / rounded-item / rounded-card / rounded-dialog) instead (visual-style §5).',
        },
        {
          selector: 'Literal[value=/\\bshadow-\\[/]',
          message:
            'Arbitrary shadow. Use a shadow token (shadow-focus / shadow-field / shadow-hair / shadow-hair-top …) instead (visual-style §3–§5).',
        },
        {
          selector: 'TemplateElement[value.raw=/\\bshadow-\\[/]',
          message:
            'Arbitrary shadow. Use a shadow token (shadow-focus / shadow-field / shadow-hair / shadow-hair-top …) instead (visual-style §3–§5).',
        },
        {
          selector: 'Literal[value=/\\b(?:border(?:-[trblxy])?|ring|leading)-\\[[0-9.]+px\\]/]',
          message:
            'Absolute border/ring/leading. Use border-hairline, border-t-hairline, ring-control, or a type token instead (visual-style §5).',
        },
        {
          selector:
            'TemplateElement[value.raw=/\\b(?:border(?:-[trblxy])?|ring|leading)-\\[[0-9.]+px\\]/]',
          message:
            'Absolute border/ring/leading. Use border-hairline, border-t-hairline, ring-control, or a type token instead (visual-style §5).',
        },
      ],
    },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx,js}'],
    rules: {
      'no-restricted-imports': restrictedImports('apps/desktop', {
        extraPatterns: [
          {
            regex: `^(node:.*|${NODE_BUILTINS.map((m) => m.replace(/[/]/g, '\\/')).join('|')})$`,
            message:
              'The renderer has no Node access. Use the typed API exposed by the preload script.',
          },
          {
            regex: '^@cairn/runtime-pi$',
            message: 'The renderer must not import the model runtime. It runs in the agent host.',
          },
          {
            regex: '^@cairn/tools$',
            message: 'The renderer must not import tools. They run in the agent host.',
          },
          {
            regex: '^@cairn/skills$',
            message: 'The renderer must not import skills. They are loaded in the main process.',
          },
          {
            regex: '^electron(\\/.*)?$',
            message:
              'The renderer must not import Electron. Use the typed API exposed by the preload script.',
          },
        ],
      }),
    },
  },
)
