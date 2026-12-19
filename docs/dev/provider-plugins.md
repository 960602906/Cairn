# 供应商插件 / Provider plugins

> **插件功能已移除（2026-12-05）。** Agent、供应商与主题插件、官方插件目录、市场入口、
> 目录安装 / 更新 / 卸载与启动同步均已移除（ADR-0050 / 0057）。设置里保留一个「插件」占位入口，
> 等插件能力重新设计后再接入；当前版本的 Agent、模型供应商与全部主题（含 Prism 套装）由应用内置。
>
> **Plugin support was removed on 2026-12-05.** Agent, provider and theme plugins, the official
> catalogs, marketplace entries, catalog install/update/uninstall and startup sync are gone
> (ADR-0050 / 0057). Settings keeps a placeholder "Plugins" entry until plugins are redesigned;
> agents, model providers, and all themes (including the Prism suite) are built in.

本文档保留为历史说明：Cairn 曾用声明式 JSON 文件扩展供应商目录，插件只包含数据、不运行代码。
Provider plugins are data-only JSON manifests that used to extend the provider catalog. See
ADR-0050 for the historical format.
