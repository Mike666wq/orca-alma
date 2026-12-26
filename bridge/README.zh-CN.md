[English](README.md) | **简体中文** · [返回中文主页](../README.zh-CN.md)

# 可选 MCP Bridge（`alma-orca-bridge` · `0.70.0`）

这是一个通过 stdio 运行的**可选** MCP（Model Context Protocol）服务器，将本机 `alma` CLI 包装为 **76 个工具**，供 Claude Code、Codex 或 Orca 启动的 Agent 调用 Alma。

> **重要说明**：
> - **日常使用 Alma Console 插件不需要它**：Orca 插件本体（`v0.80.2`）直接通过 HTTP + WebSocket 连接 Alma，完全不依赖本桥接服务。
> - **版本独立**：本桥接服务保持 `0.70.0`（76 个工具，功能未变）；独立 ACP 适配层为 `0.80.0`。三者互不依赖。
> - **高风险提示**：部分工具会执行代码、修改文件或删除会话，且目前不带 MCP 安全注解。注册前请先阅读 [工具风险审查（bridge/REVIEW.md）](REVIEW.md)。

---

## 环境要求与安装

- Node.js **≥ 18**
- 本机已安装 `alma` CLI（默认 `~/.local/bin/alma`，可用 `ALMA_BIN` 指定路径）
- 本机 Alma 已运行在 `http://localhost:23001`（可用 `ALMA_API_URL` 覆盖）

安装锁定依赖并运行离线自检（不调用真实模型）：

```bash
(cd bridge && npm ci)
(cd bridge && npm test)
```

验证工具列表是否正常导出（应输出 `76`）：

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"0"}}}' \
              '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
              '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node bridge/server.mjs 2>/dev/null | tail -n 1 | jq '.result.tools | length'
```

---

## 配置到客户端（按需选择）

本仓库不会自动向任何客户端注册 MCP 服务。以下 `<checkout>` 代表本仓库在你本机的绝对路径：

| 客户端 | 配置命令 / 方式 |
| --- | --- |
| **Claude Code（用户级）** | `claude mcp add --scope user alma -- node <checkout>/bridge/server.mjs` |
| **Codex** | `codex mcp add alma -- node <checkout>/bridge/server.mjs` |
| **Orca Bot** | `orca bot tools add "node <checkout>/bridge/server.mjs" --name alma --bot <name>` |
| **Orca 启动的 Agent** | 在仓库根目录运行 `node scripts/build-local.mjs --validate`，再执行 `orca plugin install .local/alma-console`（需要 Orca ≥ 1.4.276，安装后出现在 Settings → MCP servers 的 *From plugins* 下）。若环境变量不在 GUI 启动路径中，构建前请先设置 `ALMA_BIN` / `ALMA_API_URL`。 |

> **升级注意**：更新 Alma Console 插件**不会**同步更新你此前在 Claude Code / Codex / Orca Bot 里独立注册的 MCP 路径。如需更新，请指向最新 `bridge/server.mjs` 并重启对应会话。

---

## 常用调用例子

### 派发任务并取回结果

```text
1. alma_thread_spawn    { title, prompt, project, model, return_mode, timeout }  → 返回 thread_id 与发送回执
2. alma_thread_wait     { thread_ids: [id], timeout: "30m" }                     → 等待运行结束
3. alma_thread_messages { thread_id: id, limit: 20, full: true }                 → 读取最终回复
```

### 结果回传模式（`return_mode`）

- **`notify`**（在含 `ORCA_AGENT_SESSION_ID` 的 Orca 会话中默认）：立即返回回执；完成后经两次连续状态确认，通过 `orca agent send` 把结果排入原对话。
- **`block`**：保持工具调用直到 Alma 结束并直接返回结果。
- **`none`**（在 Orca 外部客户端默认）：仅返回回执，后续手动调用 `alma_thread_wait` 与 `alma_thread_messages`。

可用 `alma_bridge_info` 查看当前进程的 `default_return_mode`。

### 指定模型与回读校验

- 当传入 `model`（例如 `provider:model`）时，桥接会用 `alma thread create` + `alma thread send <id> --model <model> --file -` 发送，并通过 `GET /api/threads/:id` 回读确认实际生效的模型。
- 若实际模型与请求不一致，会返回错误并保留 `thread_id`（不会自动重试创建新会话）；若回读接口失败，会明确报告为**验证未知**，请人工核对后再依赖该结果。

---

## 风险与边界提醒

- 所有命令均以 `argv` 数组直接调用 `alma`（不经过 shell），且 prompt 通过 stdin（`--file -`）传入，避免参数注入。
- 尽管如此，工具集包含 `alma_run`（透传任意 `alma` 参数）、`alma_tool_call`、`alma_thread_delete`、`alma_agent_delete`、`alma_skill_install` 等写操作或执行操作。请在受信任环境中使用，并先查阅 [bridge/REVIEW.md](REVIEW.md) 与 [英文完整文档](README.md)。
