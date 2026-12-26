[返回中文主页](../README.zh-CN.md) · [English](../README.md#install-the-plugin-no-bridge)

# 安装、升级与权限指南

## 准备工作

- **Orca 桌面端**：**≥ 1.4.276**（代码审查与工作树功能在 1.4.323 验证）。
- **本机 Alma**：已启动并可访问默认地址 `http://127.0.0.1:23001`（可在插件设置中修改 `baseUrl`）。插件直接走 HTTP + WebSocket，**不需要**安装 `alma` CLI。
- **使用工作树与代码审查**：需要本机 Alma、在 Orca 中添加的本地 Git 仓库，以及 worker `PATH` 可调用的 `git` 和 `orca`。

---

## 方式一：安装 v0.80.1 正式版（推荐）

在终端运行：

```bash
orca plugin install https://github.com/Mike666wq/orca-alma/tree/v0.80.1/plugin
```

> 也可以在 Orca 的 **Settings → Plugins** 社区目录中查找 **Alma Console** 安装（目录收录与版本同步以实际展示为准）。

### 授权确认流程

Orca 不会静默安装可执行代码的插件：

1. 首次运行 `orca plugin install ...` 会返回退出码 `3`（`approval_required`），不会写入任何文件，并打印权限清单与一条带 `--approve <fingerprint>` 的命令。
2. 仔细核对打印出的权限与来源仓库。
3. 确认无误后，复制并运行 Orca 给出的完整 `--approve <fingerprint>` 命令。
4. 用 `orca plugin list` 确认状态为 `running`。

如果提示 `plugin_system_disabled`，请先到 Orca 的 **Settings → Plugins** 点击 **Turn on plugins** 开启插件系统。

---

## 方式二：从源码本地构建并安装

适用于你想自行审计源码，或希望同时打包可选的 [MCP Bridge](../bridge/README.zh-CN.md)。需要 Node.js ≥ 18。

```bash
# 仅构建插件（不含 MCP Bridge）
node scripts/build-local.mjs --without-mcp --validate
orca plugin install .local/alma-console
```

如果同时需要为 Orca 启动的 Agent 挂载 MCP Bridge，先执行 `(cd bridge && npm ci)`，再去掉 `--without-mcp` 运行 `node scripts/build-local.mjs --validate`。

> 临时试跑开发目录可用 `orca plugin dev load .local/alma-console`（同样需要授权确认）。

---

## 升级说明

### 从 0.70.0 升级到 0.80.1

- 相比 0.70.0，插件新增了三项工作区权限：`workspace:read`、`workspace:write`、`workspace:create`。
- 因为权限集合发生变化，执行 `orca plugin update <plugin-key>` 时 Orca 会再次要求你核对并确认新指纹。
- 独立 [ACP 适配层](../acp/README.zh-CN.md)（`0.80.0`）与可选 [MCP Bridge](../bridge/README.zh-CN.md)（`0.70.0`）与插件本体解耦，无需跟随插件升级；如果你此前单独注册过 MCP Bridge，更新插件不会自动改写原有注册路径。

### 更新已有安装

- **GitHub 或社区目录安装**。先运行 `orca plugin list`，把 `orca plugin update <plugin-key>` 中的 `<plugin-key>` 换成实际标识。社区安装跟随目录版本，Git 版本标签安装跟随最新版本标签，分支安装跟随分支最新提交，固定到提交的安装会保留原提交。
- **本地目录安装**。先用更新过的源码在原路径重新构建，再运行 `orca plugin update local.alma-console`。此命令会重新复制安装时选用的目录，原目录已移动时请先检查来源。

---

## 权限与安全说明

安装 0.80.1 时，Orca 会请求确认以下授权：

| 授权项 | Orca 平台层面的含义 | 本插件的实际行为 |
| --- | --- | --- |
| `trusted-worker` | 以当前系统用户权限运行独立 Node.js 进程 | 连接本机 Alma API，执行只读 Git diff/状态查询与本机附件读取 |
| `storage:own` | 插件自有键值存储 | 仅保存草稿、上次选中的会话与界面偏好；**不持久化**剪贴板图片 |
| `settings:own` | 插件自有设置项 | 读写 `baseUrl`、轮询间隔、默认项目/模型、通知开关 |
| `notifications:show` | 发送系统通知 | 在会话完成、工具待审批或 Alma 提问时提醒（可在设置中关闭） |
| `workspace:read` | 读取 Orca 工作区与终端列表 | 查询本地 Git 工作树路径/分支与已有终端，用于项目匹配和代码跳转 |
| `workspace:write` | 切换工作区、打开文件或聚焦终端 | 打开源码行、原生 Diff 或聚焦所选工作树的已有终端；**不会**自动向终端输入命令 |
| `workspace:create` | 创建新的 Orca 工作区/工作树 | 仅在你于 **工作树** 弹窗主动选择「从所选分支创建独立工作树」时调用，且固定传 `setup: 'skip'`，**跳过**项目初始化脚本 |

**安全原则**：
- 不要传入非当前安装步骤打印的 `--approve` 指纹，也不要在自动化脚本里无条件批准插件。
- 默认连接 `127.0.0.1:23001`。发出的文字和附件会交给 Alma，是否继续发送给外部服务取决于你选择的模型和工具。

---

## 停用、退出开发模式与卸载

- **仅临时停用**：`orca plugin disable <plugin-key>`
- **彻底卸载**。`orca plugin uninstall <plugin-key>` 会删除插件及其保存的数据。先把未发送的文字草稿复制到安全的地方。只想暂时关掉插件时请用 `disable`。
- **退出开发模式**。先运行 `orca plugin list` 核对插件标识。如果通过 `dev load` 或 `dev watch` 加载了 `local.alma-console`，用下面的命令取消开发覆盖。只有原本装过同一标识的正式版，退出后才有对应的安装可以恢复。

```bash
orca plugin dev unload local.alma-console
```

退出后用 `orca plugin list | grep alma-console` 确认当前运行的是预期版本。
