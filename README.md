# Cairn

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
    <img src="docs/images/chat-light.png" alt="Cairn 对话界面" width="100%">
  </picture>
</p>

<p align="center">
  本地优先的桌面编程助手<br>
  选项目、说任务，一步步看清它如何读代码、改文件、跑命令
</p>

<p align="center">
  中文 · <a href="README.en.md">English</a>
</p>

## Cairn 是什么

Cairn 是一款运行在电脑上的**编程助手**。你指定一个本地项目文件夹，用自然语言描述想做的事，它会阅读代码、修改文件、执行终端命令，并把每一步展示在界面上。默认「完全访问」：写文件和执行命令不再逐条询问，你随时可以在设置或输入框把权限收紧为询问、自动或只读；所有改动都可以逐条审阅，也可以撤回到之前的版本。

> **状态**：当前为 0.1.x 测试版，MIT 开源。功能仍在快速迭代，详见[更新日志](CHANGELOG.md)。

## 你能用它做什么

- **数据留在本机**：不需要注册云端账号；会话、项目与改动记录保存在电脑上，模型 API Key 也只存在本机。
- **权限由你定**：默认「完全访问」，写文件、执行命令不再逐条询问；可在设置或输入框切换成询问、自动或只读，也可以按项目设置更宽松或更严格的规则。
- **改动看得清、撤得掉**：按文件和代码块查看 diff，可以只接受一部分，或整个文件、整块改动一键撤销，还能回到更早的检查点。
- **自选模型**：支持 DeepSeek、OpenAI、Claude、Gemini 等常见供应商，按你的账号与偏好配置即可。
- **多人协作模式**：让多个 Agent 分工处理复杂任务，各自在独立对话里工作，你再汇总结果。
- **记住项目习惯**：助手可以跨会话记住你确认的约定与偏好（按「本会话 / 本项目 / 全部项目」区分），写入前会请你确认，也可随时编辑或删除。
- **盯着 PR 修 CI**：监视指定 Pull Request 的 CI、合并冲突与新评审意见，自动开修复会话，在独立副本里改代码并推回分支（不会替你合并或强制推送）。
- **定时无人值守**：在应用内按时间表自动发起只读或可审批的任务，适合周期性检查或提醒类工作。

## 界面一览

| 对话（浅色） | 审阅改动 |
| --- | --- |
| <img src="docs/images/chat-light.png" alt="对话与工具调用时间线" width="100%"> | <img src="docs/images/changes-light.png" alt="按文件查看 diff 并接受或撤销" width="100%"> |
| 模型回复、工具调用与时间线同屏展示，全程可追踪。 | 每个文件的改动以 diff 呈现，可按块或按文件处理。 |

| 对话（深色） | 选择协作团队 |
| --- | --- |
| <img src="docs/images/chat-dark.png" alt="深色主题下的对话" width="100%"> | <img src="docs/images/team-picker.png" alt="选择 Agent 团队与分工" width="100%"> |
| 支持浅色与深色界面，跟随系统或手动切换。 | 为复杂任务配置多 Agent 团队与角色。 |

| 团队协作进行中 |
| --- |
| <img src="docs/images/team-chat.png" alt="团队模式下各 Agent 的对话" width="100%"> |
| 各成员在独立线程中推进，你在主对话里统筹与下达指示。 |

对话类截图来自真实模型运行，仅作界面示意；实际内容与回复取决于你配置的模型。

## 开始使用

1. 在 [GitHub Releases](https://github.com/960602906/Cairn/releases) 下载适合你系统的安装包（Windows、macOS 或 Linux）。
2. 安装并打开 Cairn。
3. 选择或添加一个本地项目文件夹。
4. 在设置中添加模型供应商与 API Key，选好要用的模型。
5. 在对话里描述任务，随时审阅改动、撤销或回到更早的检查点。

**macOS 用户**：测试版采用 ad-hoc 签名，首次打开时系统可能提示「无法验证开发者」。可在「系统设置 → 隐私与安全性」中选择仍要打开，或右键应用选择「打开」。

## 许可与说明

- [更新日志](CHANGELOG.md)
- [隐私说明](PRIVACY.md)
- [MIT 许可证](LICENSE)

想参与开发或提交代码，请参阅 [CONTRIBUTING.md](CONTRIBUTING.md)。