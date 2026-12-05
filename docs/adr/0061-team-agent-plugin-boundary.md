# ADR-0061 团队模板与 Agent 插件的职责边界

- 状态：已废弃（2026-12-05：团队模板恢复为内置，Agent 插件移除，职责边界不再适用；数据库表与迁移保留）
- 日期：2026-12-05
- 相关决策：ADR-0056、ADR-0057、ADR-0016、ADR-0029

## 背景

ADR-0056 让团队模板可选捆绑 Agent，安装时经 `importPublishedFromPlugin` 复制进本地 Agent 库
（`source: imported`）。ADR-0057 又把官方探索员 / 审查员 / 测试员改为 Agent 插件。两套交付方式
重叠后出现互相干扰：

- 团队安装后，Agent 市场仍显示官方 Agent 未安装（市场只认 `agent-plugins/`）。
- 再从 Agent 市场安装同 ID 插件时，本地 imported 记录在 `agent.list` / `agent.get` 中优先，插件被遮蔽。
- 卸载团队模板不会删除 imported 记录；升级团队模板也不会更新它们（`replaceAgents` 未接线）。
- 同一 Agent 被多个团队共享时，无法判断该由谁清理。

## 决定

- **团队模板只按 ID 引用 Agent，不写本地 Agent 库。** 移除 `AgentService.importPublishedFromPlugin`
  与团队安装的 Agent 复制逻辑；`imported` 仅保留给 Markdown 导入和升级前的遗留记录。
- **捆绑 Agent 定义是补装来源，不是副本。** 团队安装时，对缺失的捆绑 Agent 调用 Agent 插件服务
  写入 `agent-plugins/`（来源随团队：官方 / 第三方 / 本地），与从 Agent 市场安装等价。
- **已有 Agent 一律不覆盖。** 已安装的 Agent 插件、用户 Agent、内置 Agent 都直接引用；
  团队安装不升级、不降级 Agent。Agent 的更新只由 Agent 市场负责。
- **生命周期互不清理。** 卸载团队模板只删除团队文件；卸载 Agent 插件只删除 Agent 文件。
  两边可以独立安装 / 卸载，缺失依赖由界面提示。
- **Agent 插件优先于遗留 imported 副本。** `agent.list` / `agent.get` 中，同 ID 的插件记录遮蔽
  `source: imported` 的 storage 记录，使用户从市场安装后立即生效；卸载插件后遗留副本重新可见。
- **启动同步不补装 Agent。** `teamSync.syncOfficial()` 以 `seedAgents: false` 安装官方团队，
  避免绕过用户对官方 Agent 的卸载选择；显式安装团队时才补装。

## 备选方案

- **团队安装要求 Agent 已安装，缺一个就失败**：离线 / 第三方模板无法自包含，体验差。
- **继续复制进本地 Agent 库，靠 `replaceAgents` 同步**：仍然存在双份数据和遮蔽，无法做到互不干扰。
- **让团队插件在运行时虚拟提供 Agent**：需要 Agent 解析层认识团队插件，改动面更大。

## 后果

- 团队安装预览分为「将补装的 Agent」与「本机已有的 Agent」。
- 旧版本安装留下的 imported 官方 Agent 会成为插件卸载后的回退副本；用户可在 Agent 页面自行删除。
- 官方团队与官方 Agent 的自动同步互不依赖；离线首启时团队可能先于 Agent 安装，界面需容忍缺失依赖。
