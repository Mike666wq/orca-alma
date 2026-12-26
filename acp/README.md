**English** | [简体中文](README.zh-CN.md) · [Main README](../README.md)

# Alma as an ACP agent (experimental, standalone 0.80.0)

Use this standalone stdio entry point with any editor or client that lets you add a custom [Agent Client Protocol](https://agentclientprotocol.com/) command. Starting in **0.80.0**, Alma Console (`plugin/`) no longer embeds or invokes internal ACP — the Orca plugin talks solely to Alma's native HTTP + WebSocket API, while `acp/` is completely self-contained (`acp/server.mjs` + `acp/agent.mjs`).

## 使用

1. 在本机启动 Alma，配置好模型，在 Alma 中打开目标项目。项目路径必须唯一匹配客户端传入的绝对工作目录。独立入口不创建项目或 Git 分支。
2. 保留 `acp/` 目录。在支持自定义 ACP 命令的客户端里，把可执行文件设为 Node.js 22.13+ 的绝对路径，参数填本仓库 `acp/server.mjs` 的绝对路径。用 `command -v node` 和 `realpath acp/server.mjs` 查询。默认连接 `http://127.0.0.1:23001`。独立进程支持环境变量 `ALMA_BASE_URL`，只接受本机回环地址，无路径、凭据或重定向。
3. 新建会话，或用 Alma 的原会话 ID 恢复同一项目下的空闲会话。发送纯文本。工具确认在 Alma 处理。使用模型会产生正常的模型用量。客户端拥有该本地用户的会话访问权，只在受信任的客户端运行。

独立入口与 Orca 插件 `plugin/` 及可选的 [MCP Bridge](../bridge/README.md) 彼此解耦，各自运行，无需互相依赖。

## Protocol and limits

The entry point is self-contained inside `acp/` (`acp/server.mjs` imports `./agent.mjs`). No npm install is needed. Use a separate process per client. Each JSON-RPC 2.0 packet occupies one line. Diagnostics go to stderr. This offline handshake sends no prompt.

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' | node acp/server.mjs
node --test acp/server.test.mjs
```

- `initialize` negotiates v1. `session/new` creates an Alma thread. `session/load` verifies the project and replays user and assistant text. `session/prompt` accepts text only. `session/update` emits assistant chunks and tool names and states when available. Tool inputs, outputs and reasoning blocks are excluded from tool updates. Ordinary assistant text can contain sensitive content.
- Use `mcpServers: []`. Images, client-supplied tools, mode switching and client filesystem requests are unsupported. Model choice in the standalone process follows Alma. In the plugin the selected model is passed through. Tool execution and permission decisions stay in Alma. A workspace check binds a session to the correct project. It does not sandbox the model's tools.
- Do not run the same thread from multiple clients. A concurrent send can race the last idle check. Alma can turn it into a steer. Inspect the thread before resending after an error. Incomplete histories and busy or ambiguous sessions fail closed. Tracking expires after 30 minutes. Use `session/load` again after an interrupted turn once Alma is idle.
- `session/cancel` ends local tracking and attempts to stop Alma only with a matching user message, a confirmed start, a live event socket and no detected takeover. Alma has no atomic stop-by-turn operation. Verify in Alma if the socket failed or control of a thread changed.
