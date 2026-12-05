# 供应商插件 / Provider plugins

供应商插件为“设置 → 模型供应商 → 添加供应商”的目录添加更多服务（ADR-0050）。插件是一个 JSON 文件，
只有数据、不运行代码。用户从插件添加的供应商与内置服务一样，只需粘贴 Key。

A provider plugin is a JSON file that adds services to the catalog under Settings → Model providers →
Add provider (ADR-0050). It contains only data and runs no code. Providers added from a plugin work
like built-in ones: the user pastes a key and is done.

> **插件市场已移除（2026-12-05）。** 官方插件目录、市场入口、目录安装/更新/卸载与启动同步均已移除，
> ADR-0050 / 0057 的目录部分标为废弃，待重新规划。本文件保留插件格式说明：已安装的插件仍会被加载，
> 也可以把 JSON 文件放进应用数据目录使用。

## 安装 / Installing

把插件文件放进应用数据目录下的 `provider-plugins/`（与 `credentials.json` 同级，见
[凭据存储](credentials.md)），重新打开“添加供应商”对话框即可；同 id 的文件只使用一个。
Drop the plugin file into `provider-plugins/` in the app data folder (next to `credentials.json`) and
reopen the Add provider dialog. Plugins are data only and never run code.

已用它添加的供应商不受插件文件删除影响：创建时所有值都复制进了供应商配置。
Providers already added from a plugin keep working if the plugin file is removed.

## 插件类型 / Plugin types

插件文件用 `type` 区分用途：

- **`provider`**（API / 模型供应商）：省略时视为 `provider`，放在 `provider-plugins/` 下。
- **`agent`**（Agent 模板，ADR-0057）：放在 `agent-plugins/` 下，由 Agent 列表加载；设置 → Agents
  仍可通过“从文件安装…”导入 JSON 文件。

Only `provider` plugins belong in `provider-plugins/`; agent template plugins live in `agent-plugins/`.

## 来源 / Origin

插件可以声明 `source`（`official` 或 `third-party`），已安装列表会显示来源。`source` 只是显示用的声明，
不代表 Cairn 审核过插件。

`source` is a display claim, not a trust decision. Only use plugins you trust.

## 格式 / Format

完整示例见 [`examples/provider-plugin.example.json`](examples/provider-plugin.example.json)
（测试会校验它，保证示例始终可用）。Schema：`@cairn/protocol` 的 `ProviderPluginManifest`。

```json
{
  "schemaVersion": 1,
  "type": "provider",
  "id": "acme",
  "name": "Acme Cloud",
  "author": "Acme Inc.",
  "source": "third-party",
  "version": "1.0.0",
  "homepage": "https://acme.example",
  "icon": "icons/acme.svg",
  "providers": [
    {
      "id": "gateway",
      "name": "Acme Gateway",
      "kind": "openai",
      "baseUrl": "https://api.acme.example/v1",
      "homepage": "https://acme.example",
      "keysUrl": "https://console.acme.example/keys",
      "suggestedModels": ["acme-coder"]
    }
  ]
}
```

顶层字段 / Top-level fields:

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | 是 | 固定为 `1`。更高的版本会被拒绝（“需要更新版本的 Cairn”）。 |
| `type` | 否 | 插件类型；省略或 `provider`。其他值被拒绝，见“插件类型”。 |
| `id` | 是 | 小写字母、数字与 `-`，1～64 个字符。决定文件名与模板 id 前缀。 |
| `name` | 是 | 插件名，显示在插件列表中。 |
| `author` | 否 | 作者（个人或组织名，最多 80 个字符），显示在目录、预览与已安装列表中。官方插件写 `Cairn`。 |
| `source` | 否 | `official` 或 `third-party`，只是声明，见“官方与第三方”。 |
| `version`、`description` | 否 | 显示在插件列表中。 |
| `homepage` | 否 | 插件的 https 网站，显示为可点击的文字链接；没有 `icon` 时从这里取网站图标。 |
| `icon` | 否 | 插件的图标，显示在插件列表与目录中；规则见下文。 |
| `providers` | 是 | 1～32 个服务，条目 `id` 不能重复。 |

每个服务 / Each provider:

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 同插件 id 的规则。模板 id 为 `<插件 id>.<条目 id>`，也是新建供应商的默认 id。 |
| `name` | 是 | 服务名，显示在目录与新建的供应商上。 |
| `kind` | 是 | 接口格式：`openai`（Chat Completions）、`anthropic`（Messages）或 `gemini`。 |
| `baseUrl` | 是 | 默认地址，`http` 或 `https`，不能带用户名或密码。`openai` 通常以 `/v1` 结尾；`anthropic` 不带 `/v1`；`gemini` 带版本，如 `/v1beta`。 |
| `category` | 否 | `vendor`、`relay`（默认）或 `local`，决定在目录中的分组。 |
| `regions` | 否 | 2～4 个接入点 `{ "id": "global" \| "cn", "baseUrl", "keysUrl"? }`；`baseUrl` 必须是其中之一。中文界面默认选 `cn`。 |
| `requiresKey` | 否 | 默认 `true`。本机服务设为 `false`，Key 变为可选，打开即拉取模型列表。 |
| `keysUrl` | 否 | 申请 Key 的 https 页面，显示为“获取 API Key”。 |
| `homepage` | 否 | 服务的 https 网站；没有 `icon` 时优先从这里取网站图标。省略时用插件的 `homepage`。 |
| `icon` | 否 | 服务的图标，显示在目录、编辑弹窗与供应商列表中；规则见下文。 |
| `compat` | 否 | OpenAI 兼容服务之间的差异（只对 `openai` 生效），字段同 `ModelCompat`：`thinkingFormat`（`openai`、`deepseek`、`qwen`、`openrouter`、`zai`）、`maxTokensField`、`supportsDeveloperRole`、`supportsStore`、`supportsReasoningEffort`、`supportsUsageInStreaming`、`requiresReasoningContentOnAssistantMessages`、`supportsStrictMode`。未知字段会报错。 |
| `models` | 否 | 预置的模型，最多 64 个。只有 `id` 必填，其余能力缺省时取 `modelDefaults`。 |
| `suggestedModels` | 否 | 没有预置模型时，填 Key 后拉取到的列表中自动启用这些模型（大小写不敏感，不存在的忽略）。 |
| `modelDefaults` | 否 | 手动添加或拉取到的模型的默认能力：`contextWindow`、`maxOutputTokens`、`supportsTools`、`supportsParallelToolCalls`、`supportsReasoning`。缺省时为 128k 上下文、16k 输出、支持工具与并行工具调用、不支持思考。 |

顶层与服务中的未知字段会被忽略，便于以后扩展格式。

## 图标 / Icons

`icon` 可以是 / may be:

- `https://…` 图片地址；
- `data:image/(png|jpeg|gif|webp|svg+xml|x-icon);base64,…` 内联图片（不超过约 96 KB）；
- 相对路径只在官方目录中解析；本地插件文件里的相对路径会被忽略（退回网站图标）。

查找顺序 / Fallback order:

1. 服务自己的 `icon`；没有时用插件的 `icon`。
2. 都没有（或图片加载失败）时，用**网站图标（favicon）**，像浏览器一样查找：依次打开 `homepage`、`keysUrl`、
   `baseUrl` 所在站点（`api.` 之类的子域名再试上一级域名）的页面，读取 `<link rel="icon">` /
   `apple-touch-icon`（SVG 与大尺寸优先；大页面只读开头），都没有时用站点根目录的 `/favicon.ico`。
   网站排在申请 Key 的页面之前：控制台页面常常跳到通用的登录页，图标不准确。
3. 仍然没有时显示名称首字母（插件显示拼图符号）。内置服务同样如此：DeepSeek、Anthropic、OpenAI、Gemini 用随
应用的品牌图标，其余用网站图标，所以不需要每个服务都自带图片。

When `icon` is omitted or fails, Cairn uses the site favicon, found the way a browser would (homepage,
then key page, then the API host and its parent domain; `<link rel="icon">`, then `/favicon.ico`), and
falls back to initials.

- 图标由主进程下载，以 `data:` 地址交给界面（界面的 CSP 不加载远程图片）。只访问公网的 https 地址，每一跳
  跳转都检查；本机服务（如 `localhost`）不查找图标。
- 图片按内容识别格式，只接受 PNG、JPEG、GIF、WebP、ICO 与 SVG，单个不超过 96 KB；SVG 以 `<img>` 显示，
  不会执行脚本。
- 结果缓存在应用数据目录的 `icon-cache/`：找到的保留 14 天，找不到的 1 天后再试。图标在后台加载，不会挡住
  对话框。

## 注意 / Notes

- 用户为插件中的服务填写的 Key 会发送到它声明的地址。只使用你信任的插件。
  Keys are sent to the addresses a plugin declares, so only use plugins you trust.
- 插件只能使用 Cairn 已支持的接口格式与兼容参数。需要特殊鉴权或请求改写的服务需要在 `runtime-pi` 中适配。
- 需要 Key 而地址就在本机的服务（例如带 Key 的自建网关），把 `category` 设为 `local`、`requiresKey`
  保持 `true` 即可。
