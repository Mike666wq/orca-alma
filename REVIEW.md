[中文主页](README.zh-CN.md) · [English](README.md) · [中文更新日志](CHANGELOG.zh-CN.md)

# 在 Orca 里使用 Alma Console（v0.80.2 快捷入口）

> 本插件为社区维护的非官方 Orca 插件，未获 Alma 或 yetone 背书，与其无隶属关系。

本页保留为旧链接兼容入口。完整的中文文档已拆分为以下页面：

- **[中文主页（README.zh-CN.md）](README.zh-CN.md)**：功能总览、界面截图、上手例子与许可说明
- **[安装、升级与权限指南](docs/installation.md)**：从零安装、0.70.0 升级授权、本地构建、卸载与退出开发模式
- **[日常使用指南](docs/usage.md)**：侧栏与 `.alma-chat`、模型、审批与追问、中文输入、附件上限与管理入口
- **[工作树与代码审查](docs/review.md)**：工作树隔离、本轮改动与当前工作区、行级批注与跳转限制
- **[常见问题与排查](docs/troubleshooting.md)**：离线排查、自检、拖放与开发覆盖冲突

---

## 快速安装 v0.80.2 正式版

适用版本：[Alma Console v0.80.2](https://github.com/Mike666wq/orca-alma/releases/tag/v0.80.2)（独立 ACP 适配层 `0.80.0`，可选 MCP Bridge `0.70.0`）。先启动本机 Alma，再运行：

```bash
orca plugin install https://github.com/Mike666wq/orca-alma/tree/v0.80.2/plugin
```

首次运行会退出码 `3` 并打印权限清单与 `--approve <fingerprint>` 命令，核对后再次执行即可。你也可以在 Orca 社区目录查找 **Alma Console**（目录同步时间以实际展示为准）。

- **从 0.70.0 升级**：新增 `workspace:read`、`workspace:write`、`workspace:create` 三项工作区权限，升级时需重新确认授权。
- **工作树初始化说明**：通过插件新建独立工作树时固定传入 `setup: 'skip'`，**不会**触发项目初始化脚本。
- **权限与数据范围**：`trusted-worker` 与三项工作区权限的具体行为说明见 [安装与权限指南](docs/installation.md)。

## 从源码临时加载开发版

```bash
node scripts/build-local.mjs --without-mcp --out .local/alma-console-0.80.2 --validate
orca plugin dev load .local/alma-console-0.80.2
orca plugin list | grep alma-console
```

开发模式会临时覆盖同名正式安装；需要退出并恢复正式版时运行：

```bash
orca plugin dev unload local.alma-console
```

## 可选模块（独立于插件本体）

- 独立实验版 ACP 适配层（`0.80.0`）：[acp/README.zh-CN.md](acp/README.zh-CN.md) · [English](acp/README.md)
- 可选 MCP Bridge（`0.70.0`）：[bridge/README.zh-CN.md](bridge/README.zh-CN.md) · [English](bridge/README.md) · [工具风险审查](bridge/REVIEW.md)
