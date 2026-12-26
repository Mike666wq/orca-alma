[English](README.md) | **简体中文**

<p align="center">
  <img src="plugin/src/alma-brand.png" alt="Alma Console 图标" width="56" height="56">
</p>

# Alma Console for Orca

在 [Orca](https://github.com/stablyai/orca) 里接着聊你在 [Alma](https://github.com/yetone/alma) 里开始的任务。打开原会话，点回复中的行号看源码，再把修改意见发回同一条对话。

[安装与升级](docs/installation.md) · [日常使用](docs/usage.md) · [工作树与代码审查](docs/review.md) · [常见问题](docs/troubleshooting.md)

> **非官方声明**：本项目是社区维护的**非官方** Orca 插件，**未获 Alma 或 yetone 背书，与 Alma / yetone 无任何隶属关系**。感谢 **yetone**（[`yetone/alma`](https://github.com/yetone/alma)）创作并开源 Alma；本仓库不包含 Alma 客户端本体，请先在本机安装并启动 Alma。日常聊天只需要 Orca 和 Alma，无需额外配置 ACP 或 MCP。

**当前正式版**：[v0.80.2](https://github.com/Mike666wq/orca-alma/releases/tag/v0.80.2)（独立 ACP 适配层 `0.80.0` · 可选 MCP Bridge `0.70.0`）· [中文更新日志](CHANGELOG.zh-CN.md) · [English Reference](docs/reference.md)

![在工作台里同时查看对话和购物车代码的改动](docs/images/workbench.png)

*图中使用虚构的示例商店。两张截图均由 v0.80.2 的真实界面加载离线示例数据生成。*

---

## 适合谁用

- 想在 Orca 里边写代码边和本机 Alma 对话，不想频繁切窗口。
- 想在独立 Git 工作树里启动新任务，避免弄乱当前分支。
- 想在聊天回复里直接点开改动预览、对照源码行号并写批注发回 Alma。
- 想在 Orca 里顺手查看 Alma 的待审批工具、提问卡片、用量统计或后台编排任务。

## 快速安装

先在本机启动 Alma（默认监听 `http://127.0.0.1:23001`），并确保 Orca 版本 **≥ 1.4.276**（工作树与审查流程已在 1.4.323 验证）。

**命令行安装 v0.80.2 正式版：**

```bash
orca plugin install https://github.com/Mike666wq/orca-alma/tree/v0.80.2/plugin
```

第一次安装时，Orca 通常会返回退出码 `3`，并列出权限和确认命令。核对发布者、仓库及权限后，再运行它给出的完整命令。也可以在 Orca 社区目录搜索 **Alma Console**，安装前核对目录中的版本。

> **从 0.70.0 升级提示**：v0.80.2 相比 0.70.0 新增了 `workspace:read`、`workspace:write`、`workspace:create` 三项工作区权限，用于查询工作树/终端、打开源码与按需新建工作树。升级时 Orca 会再次要求确认授权。

完整安装方式（含本地构建、更新、停用开发覆盖与卸载）见 [安装与升级指南](docs/installation.md)。

## 上手例子

1. **打开工作台**：点 Orca 右侧栏 **Alma** 图标，或在标签栏 **+** 新建 **Alma 会话工作台**（`.alma-chat`）。
2. **选项目和模型**：在左侧选好项目或点 **工作树** 关联当前仓库，点输入框下方模型按钮按提供方/家族筛选模型。
3. **带上下文提问**：输入 `@` 搜索文件引用，输入 `/` 呼出技能与提示词，直接 `⌘/Ctrl+V` 粘贴截图，或点 **附件** 填写本地路径。
4. **从回复回到代码**。以下图的优惠券问题为例，点回复里的 `src/cart.ts:7` 进入源码。想请 Alma 补测试，就打开 **审查改动**，确认分支是 `fix/checkout`，展开文件，点第 7 行的 **批注**。写下测试要求，点 **加入草稿**，核对后发送。

![在审查面板添加批注并加入草稿](docs/images/review.png)

## 功能导航

| 文档 | 内容概览 |
| --- | --- |
| [安装与升级指南](docs/installation.md) | 从零安装 v0.80.2、本地构建、升级授权变化、权限说明、卸载与退出开发模式 |
| [日常使用指南](docs/usage.md) | 侧栏与 `.alma-chat`、模型选择、审批与追问、中文输入、`@` / `/`、附件与拖放限制、快捷键、管理入口（编排/用量/更多） |
| [工作树与代码审查](docs/review.md) | 工作树隔离（跳过初始化脚本）、本轮改动与当前工作区、行级批注、源码跳转与原生 Diff 限制 |
| [常见问题与排查](docs/troubleshooting.md) | 离线/端口排查、接口自检、0.70.0 升级授权、附件拖放失败、开发模式覆盖冲突 |
| [完整英文技术参考](docs/reference.md) | 架构原理、设置项、全量功能细则、本地构建与校验清单 |

**常用管理入口与边界**：左侧栏底部固定提供 **编排**（任务派发、例行任务、看板、蜂群、终端会话）、**用量** 与 **更多**（回收站、循环、MCP、回顾、图片、模型、连接、扩展、状态、只读接口自检）。插件与 Alma 之间只走原生 HTTP + WebSocket，不需要 `alma` CLI，也不再内置 ACP。

## 权限与隐私

- **运行环境**：插件运行在 Orca 的 `trusted-worker`（本机独立 Node.js 进程，拥有当前系统用户权限）。
- **六项权限**：`storage:own`、`settings:own`、`notifications:show`、`workspace:read`、`workspace:write`、`workspace:create`。
- **工作区访问**。插件可以查询工作树和终端、聚焦已有终端、打开源码和原生 Diff。只有你选择创建工作树时才会新建目录和分支，并跳过项目初始化脚本。
- **隐私与数据**。文字草稿保存在插件存储中。粘贴的图片发送前只在插件进程的内存里暂存。批注会带上分支、工作树路径、行号与最多 120 个字符的代码。发送前请检查是否含有敏感信息，发送后由 Alma 按你的模型和工具配置处理。

## 可选模块

两个模块均与插件本体解耦，日常使用 Alma Console 无需安装：

- **独立 ACP 适配层（实验版 `0.80.0`）**：面向支持自定义 stdio ACP 命令的外部客户端，不可在 Orca 内注册，且 Console 已移除内置 ACP。详见 [acp/README.zh-CN.md](acp/README.zh-CN.md)。
- **可选 MCP Bridge（`0.70.0`）**：将本机 `alma` CLI 暴露为 76 个 MCP 工具，供 Claude Code、Codex 或 Orca 启动的 Agent 调用。含高风险执行工具，使用前请先看 [bridge/README.zh-CN.md](bridge/README.zh-CN.md) 与 [工具风险审查](bridge/REVIEW.md)。

## 常见问题

- **拖入普通文件没自动附加上？** 宿主沙箱未提供可信绝对 `File.path` 时，插件绝不猜测路径，会自动打开 **附件** 弹窗让你手动填路径；图片可直接粘贴或拖入。
- **安装了新版本但界面没变？** 检查之前是否用 `orca plugin dev load` 加载过开发目录，开发模式会覆盖同名正式版，运行 `orca plugin dev unload local.alma-console` 即可退出。
- **更多排查**：见 [常见问题与排查](docs/troubleshooting.md)。

## 反馈、原作与许可

- **问题反馈**：请先在面板点击 **更多 → 自检** 确认接口状态，再到 [GitHub Issues](https://github.com/Mike666wq/orca-alma/issues) 提交复现步骤与 Orca / Alma 版本。
- **开源许可**：本仓库代码及原创几何控制台图标（`plugin/src/alma-brand.png`，矢量源文件 `docs/images/console-icon.svg`）均采用 [MIT License](LICENSE)。上游 `yetone/alma` 图标已不再随包分发，历史说明见 [plugin/THIRD_PARTY_NOTICES.md](plugin/THIRD_PARTY_NOTICES.md)。
