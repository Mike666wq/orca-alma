[English](README.md) | **简体中文** · [返回中文主页](../README.zh-CN.md)

# Alma 独立 ACP 适配层（实验版 `0.80.0`）

本目录提供一个独立的 stdio [Agent Client Protocol (ACP v1)](https://agentclientprotocol.com/) 入口，供支持自定义 ACP 命令的**外部编辑器或客户端**连接本机 Alma。

> **重要边界说明**：
> - **实验性模块**：仅面向需要外部 ACP 客户端接入的用户。
> - **与 Orca 插件完全解耦**：自 `0.80.0` 起，Alma Console（`plugin/`，当前 `0.80.2`）已彻底移除内置 ACP，仅走 Alma 原生 HTTP + WebSocket API。
> - **无法在 Orca 内注册**：本入口不能注册为 Orca 插件或 Orca 内置 Agent；日常在 Orca 中使用 Alma 无需配置本目录。

---

## 版本关系

- 独立 ACP 适配层：`0.80.0`（完全自包含在 `acp/server.mjs` + `acp/agent.mjs`，无需 `npm install`）
- Alma Console 插件：`0.80.2`（见 [中文主页](../README.zh-CN.md)）
- 可选 MCP Bridge：`0.70.0`（见 [bridge/README.zh-CN.md](../bridge/README.zh-CN.md)）

---

## 使用步骤

1. **启动本机 Alma**：配置好模型，并在 Alma 中打开目标项目。项目路径必须唯一匹配外部客户端传入的绝对工作目录；独立入口**不会**自动创建项目或 Git 分支。
2. **获取可执行路径**：保留完整的 `acp/` 目录，在终端查出 Node.js（需要 **22.13+**）与 `acp/server.mjs` 的绝对路径：
   ```bash
   command -v node
   realpath acp/server.mjs
   ```
3. **在外部客户端配置**：将自定义 ACP 命令的可执行文件填为 `node` 绝对路径，参数填 `acp/server.mjs` 绝对路径。每个客户端使用独立进程。
4. **自定义本机地址（可选）**：默认连接 `http://127.0.0.1:23001`。可通过环境变量 `ALMA_BASE_URL` 覆盖，但**只接受本机回环地址**，不允许带路径、凭据或重定向。

---

## 离线自检

以下命令仅验证本地 JSON-RPC 握手与模拟测试，不会触发真实模型调用：

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' | node acp/server.mjs
node --test acp/server.test.mjs
```

---

## 协议能力与限制

- **支持的方法**：`initialize`（协商 v1）、`session/new`（新建 Alma 会话）、`session/load`（校验项目并回放用户/助手文本）、`session/prompt`（仅接受纯文本）、`session/update`（推送助手文本分片与工具名称/状态，不含工具输入输出与思考块）、`session/cancel`。
- **不支持的功能**：图片、客户端自定义工具、模式切换、客户端文件系统请求；`mcpServers` 应保持空数组 `[]`。
- **模型与权限**：独立进程的模型选择跟随 Alma 默认设置，工具执行与权限审批仍在 Alma 侧完成。工作区校验仅用于绑定正确项目，**不提供**模型工具沙箱。
- **并发与取消注意事项**：不要在多个客户端同时操作同一会话；中断后请等待 Alma 空闲再重新 `session/load`。追踪状态 30 分钟后过期；`session/cancel` 仅在消息匹配、确认已启动且事件通道存活时尝试停止 Alma，若连接异常请直接在 Alma 确认。
- **安全提醒**：外部客户端将获得当前本机用户的 Alma 会话访问权，请仅在受信任的客户端中使用。
