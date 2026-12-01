# alma-orca-bridge

An MCP (Model Context Protocol) server, over stdio, that exposes the local `alma` CLI as
**75 tools** so that any MCP client — Claude Code, Codex, an Orca bot — can drive Alma:
spawn threads and collect their replies, run managed agents and swarms, open coding chats in
herdr, work a plan, manage projects, memory and skills.

Every tool ultimately runs `alma` with an **argv array (never a shell)**. Typed tools make the
common flows self-documenting; `alma_run` passes any argv through verbatim.

It is **optional**. The Orca plugin in this repository ([`plugin/`](../README.md)) talks to
Alma's HTTP + WebSocket API itself and does not use this bridge. Register the bridge only if
you want agents to call Alma as a tool — and read [REVIEW.md](REVIEW.md) first: several tools
are destructive or execute code, and none carries MCP annotations.

## Files

```
bridge/
  server.mjs          the MCP server (one file, no build step)
  package.json        depends on @modelcontextprotocol/sdk
  package-lock.json   pinned; `npm ci` installs exactly this
  node_modules/       created by npm ci; never committed
  REVIEW.md           tool metadata review: risks, verified and untested coverage
```

## Requirements

- Node **≥ 18** (the MCP SDK's floor).
- The `alma` CLI at `~/.local/bin/alma`, or wherever `ALMA_BIN` points.
- Alma running at `http://localhost:23001` (the CLI's default; `ALMA_API_URL` overrides it).

## Install and smoke-test

```bash
(cd bridge && npm ci)      # exact install from package-lock.json; ~95 packages, no install scripts
```

List the tools without calling any of them (stdout is JSON-RPC; logs go to stderr):

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"0"}}}' \
              '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
              '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node bridge/server.mjs 2>/dev/null | tail -n 1 | jq '.result.tools | length'
```

`75` means the server starts and answers. It does not mean Alma is reachable; a real call
such as `alma_health` does.

## Registering with a client (optional, and yours to run)

Nothing in this repository registers the bridge anywhere. These are the commands each
client documents for a stdio server; `<checkout>` is this repository's path on your machine.
The `add` commands below were not exercised in this packaging pass. The existing Claude
Code and Codex registrations on the development host use a separately installed copy of the
bridge. Claude Code called `alma_thread_list`, and Codex's app-server made a direct
`mcpServer/tool/call` for `alma_health` in an ephemeral read-only thread. The project copy
was tested independently over stdio. No Orca bot was available for a tool call.

| Client | Command |
|---|---|
| Claude Code (user scope) | `claude mcp add --scope user alma -- node <checkout>/bridge/server.mjs` |
| Codex | `codex mcp add alma -- node <checkout>/bridge/server.mjs` |
| An Orca bot | `orca bot tools add "node <checkout>/bridge/server.mjs" --name alma --bot <name>` |
| Orca itself, for the agents it launches | Install the plugin from the local build: `node scripts/build-local.mjs --validate`, then `orca plugin install .local/alma-console` (see the [main README](../README.md#optional-mcp-bridge-for-agents-orca-launches)). Needs Orca ≥ 1.4.276; the server then appears under *From plugins* in Settings → MCP servers. |

The last route is the only one this repository automates, and only up to generating the
manifest: the plugin's tracked manifest has no `mcpServers` entry because the entry needs an
absolute path, so the build script writes it into an ignored copy. The server Orca launches
from the app does not see your shell profile; set `ALMA_BIN`/`ALMA_API_URL` while building
and the script records them in the entry's `env`.

## Tool map

| Group | Tools |
|---|---|
| status | `alma_health`, `alma_status`, `alma_providers`, `alma_models` |
| threads | `alma_thread_list/spawn/send/wait/messages/search/rename/compact/notify/switch/delete` |
| agents | `alma_agent_list/create/delete` |
| swarm | `alma_swarm_add/post/read/wait/status/title/model/kill/channel` |
| herdr | `alma_herdr_computers/workspaces/chats/new/send/read/card/answer/close/run/keys/follow` |
| plan | `alma_plan_template/set/status/claim/show/submit/review/resolve/block/reset` |
| projects | `alma_project_list/create/show/assign/switch/card/card_draft/card_propose/config` |
| memory | `alma_memory_list/search/add/delete` |
| skills | `alma_skill_list/search/install/uninstall` |
| Alma tools | `alma_tool_list`, `alma_tool_call` |
| refs / boards / delivery | `alma_ref_search/resolve/graph`, `alma_board`, `alma_send_file`, `alma_send_photo` |
| escape hatch | `alma_run` — any `alma` argv, e.g. `{ "args": ["herdr", "chats"] }` |

## Common flows

Delegate and collect:

```
alma_thread_spawn   { title, prompt }                       → thread id
alma_thread_wait    { thread_ids: [id], timeout: "30m" }
alma_thread_messages{ thread_id: id, limit: 20, full: true }
```

Swarm: the first `alma_swarm_add` makes the caller coordinator; workers report with
`alma_swarm_post "@coordinator [done] ..."`. Per `alma swarm help`, swarm commands must run
inside a herdr chat.

Launch a real coding agent in herdr: `alma_herdr_new { cwd, agent: "claude", task }`.

## Configuration

- `ALMA_BIN` — the `alma` executable (default `~/.local/bin/alma`, derived from the home
  directory at start-up). Applies to the bridge process; when Orca launches it, set it while
  building the local plugin copy so it is recorded in the manifest entry.
- `ALMA_API_URL` — read by the CLI, not the bridge (default `http://localhost:23001`).
- Timeouts: typed wait tools size their own; `alma_run` accepts `timeout_ms` (default 120 s).

## Notes

- The server logs to **stderr only**; stdout is reserved for MCP JSON-RPC.
- The `alma` child inherits the bridge's whole environment, so when the client was itself
  started by Alma, `$ALMA_THREAD_ID` is visible to the CLI and tools that pass no explicit
  target (`alma_send_file`, `alma_send_photo`, `alma_project_switch`'s "move this
  conversation") act on that thread.
- Tools run under the client's permission model; the bridge adds no prompts. In a client
  running without prompts, destructive tools (`alma_thread_delete`, `alma_agent_delete`,
  `alma_memory_delete`, `alma_swarm_kill`, `alma_herdr_close`, `alma_plan_reset`,
  `alma_skill_uninstall`) act immediately, and so do the ones that execute code or read
  arbitrary paths (`alma_herdr_run`, `alma_herdr_new`, `alma_tool_call`, `alma_send_file`,
  `alma_skill_install`, `alma_run`).
- `alma_run` is the passthrough; `alma run` (the CLI's own subcommand) is something else.
  An agent that wants the latter calls the former with `args: ["run", …]`.
- Details, the stdin/EPIPE crash, and what has and has not been tested: [REVIEW.md](REVIEW.md).
