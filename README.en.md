# Cairn

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
    <img src="docs/images/home-light.png" alt="Cairn desktop app home" width="100%">
  </picture>
</p>

<p align="center">
  A local-first desktop coding agent<br>
  <strong>Our own agent platform + a pluggable agent engine</strong> (pi preferred)
</p>

<p align="center">
  <a href="README.md">中文</a> · English
</p>

## What it is

Cairn is a **local-first** desktop coding agent. Pick a local project folder, describe a task in
natural language, and the agent reads code, edits files and runs commands on its own. Every step,
tool call and file change is visible in the UI; sensitive actions require approval, and every
change can be rolled back.

Architecturally, Cairn = **our own agent platform** + **a pluggable agent engine**:

- **Platform (ours)**: run orchestration, context, the tool registry and tool pipeline, permissions
  and approvals, checkpoints, the event log, storage, credentials, UI, and multi-agent
  collaboration.
- **Engine (replaceable)**: only the agent loop (call the model → parse tool calls → feed results
  back) and model communication, plugged in through the `AgentRuntime` interface; pi is the
  preferred engine. Tool execution stays in the platform, so swapping engines does not affect
  permissions, auditing or storage.

> **Status**: 0.1.x beta, MIT licensed. Active development; see the [changelog](CHANGELOG.md).

## Highlights

- **Local first**: sessions, projects, file changes and checkpoints live in local SQLite. API keys
  are stored in local app data (OS safeStorage when available, otherwise a local file); no cloud account needed.
- **Controlled**: tool calls are shown live; writing files and running commands require approval by
  default; project-level permission rules and sandboxed execution are supported.
- **Reviewable**: diffs per file and per hunk; accept or revert a single file or hunk, or return to
  any checkpoint.
- **Multi-model**: Anthropic, OpenAI and Gemini protocol formats, with custom `baseUrl`; services
  like DeepSeek work through the OpenAI-compatible format.
- **Extensible**: built-in tools, skills, MCP servers, custom agents, delegation and isolated
  workspaces all go through one tool registry.
- **Remembering**: agents can remember project conventions and preferences across sessions. Items
  are strictly scoped to this session / this project / all projects, written only after you confirm
  by default, and can be edited or deleted at any time.
- **Collaborative**: common multi-agent setups can be saved as team templates with maker/checker
  review loops and fixed-stage pipelines; templates are versioned and published like agents.
- **Observable**: activity center, background commands, run inspector and context usage so you can
  see what the agent is doing and how much context it uses.
- **Self-healing**: watch a PR for failing CI, merge conflicts and new review comments; Cairn opens
  a fix session, edits and verifies the code in an isolated worktree, then pushes to the PR branch.
  It never merges or force-pushes, and stops with a notification once attempts run out.
- **Scheduled**: run unattended sessions on a 5-field cron or one-time schedule from Settings or via
  approval-gated chat tools; tasks default to read-only and never catch up while the app is closed.
- **Handy**: type `/` in the composer for 20+ built-in commands, and `/help` for the full command
  and shortcut list; switch agents, change the permission mode or check context and run status
  without leaving the chat.

## Screenshots

| Chat and tool timeline | Change review |
| --- | --- |
| <img src="docs/images/chat-light.png" alt="Chat and tool timeline" width="100%"> | <img src="docs/images/changes-light.png" alt="Per-file change review and diff" width="100%"> |
| **Built-in commands** | **Commands and shortcuts** |
| <img src="docs/images/commands-light.png" alt="Built-in / command panel in the composer" width="100%"> | <img src="docs/images/help-light.png" alt="All commands and shortcuts from /help" width="100%"> |
| **Model providers** | **Dark theme** |
| <img src="docs/images/settings-providers-light.png" alt="Single-column provider and model list" width="100%"> | <img src="docs/images/chat-dark.png" alt="Chat in dark theme" width="100%"> |
| **Team templates** | **Team conversation** |
| <img src="docs/images/team-picker.png" alt="Team template picker" width="100%"> | <img src="docs/images/team-chat.png" alt="Team-mode conversation with member avatars and names" width="100%"> |

> The chat screenshots come from a real DeepSeek model run, for illustration only; actual content
> depends on the model you configure.

## Architecture

```mermaid
flowchart LR
  UI["Renderer<br/>React · chat · workspace · settings"] --> Main["Main process<br/>windows · IPC · session scheduling<br/>sole SQLite writer · credentials · updates"]
  Main --> Host["Agent host<br/>one utilityProcess per running session"]
  Host --> Engine["AgentRuntime<br/>pi adapter preferred"]
  Host --> Cap["Tool pipeline<br/>tools · skills · MCP · shell"]
  Host --> Guard["Permissions & approvals<br/>checkpoints · context"]
  Engine --> LLM["Anthropic · OpenAI · Gemini"]
```

Three key boundaries:

- **UI ↔ main process**: the UI has no Node access; it can only call the typed API exposed by the
  preload script.
- **Main process ↔ agent host**: one process per session, so a crash or hang does not affect the
  window or other sessions.
- **Business code ↔ engine**: only `packages/runtime-pi` may reference pi; everything else uses the
  `AgentRuntime` interface.

See [architecture](docs/architecture.md) and the [ADRs](docs/adr/README.md) for details.

## Quick start

Requires **Node 24.11+** (matching the Node major inside Electron 45) and **pnpm 10**
(`corepack enable`).

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dev     # run the app in development mode (data goes to a separate Cairn-dev folder)
pnpm build   # build the desktop app
pnpm smoke   # startup smoke test against the build output
pnpm e2e     # end-to-end tests against the build output (Playwright; on headless Linux use xvfb-run -a pnpm e2e)
```

See [release](docs/dev/release.md), [install](docs/dev/install.md) and
[troubleshooting](docs/dev/troubleshooting.md) for packaging and day-to-day usage.

## Docs

- [Architecture / 架构设计](docs/architecture.md)
- [Architecture decision records / 架构决策记录](docs/adr/README.md)
- [Install, upgrade and uninstall](docs/dev/install.md)
- [Credential storage](docs/dev/credentials.md)
- [Troubleshooting](docs/dev/troubleshooting.md)
- [Changelog](CHANGELOG.md)
- [Privacy notice](PRIVACY.md)
- [Contributing](CONTRIBUTING.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [MIT license](LICENSE)

## License

MIT — see [LICENSE](LICENSE).

Author: 960602906