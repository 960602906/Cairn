# Cairn

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
    <img src="docs/images/chat-light.png" alt="Cairn chat UI" width="100%">
  </picture>
</p>

<p align="center">
  A local-first desktop coding assistant<br>
  Pick a project, describe a task, and follow every read, edit, and command step by step
</p>

<p align="center">
  <a href="README.md">中文</a> · English
</p>

## What it is

Cairn is a **coding assistant that runs on your computer**. You choose a local project folder and
describe what you want in plain language. It reads your code, edits files, runs terminal commands,
and shows each step in the app. Full access is the default, so file edits and commands are not
confirmed one by one; you can tighten permissions to Ask, Auto, or Read only in Settings or the
composer at any time. You can review every change and roll back when you need to.

> **Status**: 0.1.x beta, MIT licensed. The product is evolving quickly; see the
> [changelog](CHANGELOG.md) for release notes.

## What you can do

- **Stay local**: No cloud account required. Sessions, projects, and change history stay on your
  machine; model API keys are stored only on this computer.
- **Set the guardrails**: Full access is the default, so file edits and commands are not
  confirmed one by one. Switch to Ask, Auto, or Read only in Settings or the composer, and tune
  stricter or looser rules per project.
- **Review and undo**: See diffs per file and per hunk, accept only what you want, revert a file or
  hunk, or return to an earlier checkpoint.
- **Bring your own model**: Use DeepSeek, OpenAI, Claude, Gemini, and other common providers with
  your own keys and preferences.
- **Work in teams**: Split complex work across multiple agents, each with its own thread, while you
  steer from the main chat.
- **Remember conventions**: The assistant can retain project habits and preferences you confirm
  (scoped to this session, this project, or all projects), with edit and delete any time.
- **Watch a PR**: Monitor a pull request for failing CI, merge conflicts, and new review comments;
  Cairn can open fix sessions, work in an isolated copy, and push updates to the branch—it will not
  merge or force-push for you.
- **Run on a schedule**: Start unattended sessions on a timetable from the app, for recurring
  checks or similar work, with approvals where needed.

## Screenshots

| Chat (light) | Review changes |
| --- | --- |
| <img src="docs/images/chat-light.png" alt="Chat and tool timeline" width="100%"> | <img src="docs/images/changes-light.png" alt="Per-file diff with accept or revert" width="100%"> |
| Replies, tool calls, and the timeline in one view. | Every file change as a diff you can handle per hunk or per file. |

| Chat (dark) | Choose a team |
| --- | --- |
| <img src="docs/images/chat-dark.png" alt="Chat in dark theme" width="100%"> | <img src="docs/images/team-picker.png" alt="Pick agents and roles for a team" width="100%"> |
| Light and dark themes, following the system or your choice. | Configure multi-agent teams for larger tasks. |

| Team collaboration |
| --- |
| <img src="docs/images/team-chat.png" alt="Team mode with separate agent threads" width="100%"> |
| Members work in their own threads while you coordinate in the main conversation. |

Chat screenshots come from a real model run and illustrate the UI only; content depends on the model
you configure.

## Get started

1. Download an installer for your platform (Windows, macOS, or Linux) from
   [GitHub Releases](https://github.com/960602906/Cairn/releases).
2. Install and open Cairn.
3. Select or add a local project folder.
4. Add a model provider and API key in Settings, then choose a model.
5. Describe your task in chat, then review changes, revert, or return to an earlier checkpoint at
   any time.

**macOS**: The beta is ad-hoc signed. On first launch, macOS may say the developer cannot be
verified. Open **System Settings → Privacy & Security** and choose to open anyway, or right-click the
app and choose **Open**.

## License and notices

- [Changelog](CHANGELOG.md)
- [Privacy notice](PRIVACY.md)
- [MIT license](LICENSE)

To contribute code or report issues, see [CONTRIBUTING.md](CONTRIBUTING.md).