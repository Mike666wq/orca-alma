**English** | [简体中文](README.zh-CN.md) · [Main README](../README.md)

# alma-orca-bridge

An MCP (Model Context Protocol) server, over stdio, that exposes the local `alma` CLI as
**76 tools** so that any MCP client — Claude Code, Codex, an Orca bot — can drive Alma:
spawn threads and collect their replies, run managed agents and swarms, open coding chats in
herdr, work a plan, manage projects, memory and skills.

Every tool ultimately runs `alma` with an **argv array (never a shell)**. Typed tools make the
common flows self-documenting; `alma_run` passes any argv through verbatim.

It is **optional**. The Orca plugin in this repository ([`plugin/`](../README.md)) talks to
Alma's HTTP + WebSocket API itself and does not use this bridge. Register the bridge only if
you want agents to call Alma as a tool — and read [REVIEW.md](REVIEW.md) first: several tools
are destructive or execute code, and none carries MCP annotations.

## Compatibility with Alma Console 0.80.0

The standalone [ACP agent](../acp/README.md) and Alma Console (`plugin/`) run independently of this MCP server. Starting in **0.80.0**, Alma Console talks solely to Alma's native HTTP + WebSocket API (with internal ACP removed) and requires no changes to MCP settings.

The optional bridge stays at **0.70.0** with 76 tools and unchanged functionality. The plugin handles [worktree selection and code review](../README.md#worktrees-and-code-review) through the local Orca host and Git. Existing MCP registrations need no changes for this plugin update. Use [the Chinese guide](../REVIEW.md) for line comments and [the bridge review](REVIEW.md) for tool risks.

## Files

```
bridge/
  server.mjs          the MCP server (one file, no build step)
  server.test.mjs     targeted spawn tests over stdio with a fake alma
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

`76` means the server starts and answers. It does not mean Alma is reachable; a real call
such as `alma_health` does.

Targeted `alma_thread_spawn` tests start the same stdio server with a fake `alma`
executable, so they contact no model and create no thread:

```bash
(cd bridge && npm test)    # Dispatch, model read-back, and simulated Orca callbacks
```

## Registering with a client (optional, and yours to run)

Nothing in this repository registers the bridge anywhere. These are the commands each
client documents for a stdio server; `<checkout>` is this repository's path on your machine.
The `add` commands below were not exercised in this packaging pass. The existing Claude
Code and Codex registrations on the development host use a separately installed copy of the
bridge. Claude Code called `alma_thread_list`, and Codex's app-server made a direct
`mcpServer/tool/call` for `alma_health` in an ephemeral read-only thread. A newly opened
agent that Orca launched then used the bridge registered locally on that machine to call
`alma_thread_spawn` into a named workspace, with Mint DeepSeek V4.1 Flash fixed in its first
request; the spawn receipt matched, and `alma_thread_wait` and `alma_thread_messages` on the
same thread returned the marker. The project copy was tested independently over stdio. No
Orca bot was available for a tool call.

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

Updating the panel is not updating these registrations. When the installed panel contributes
no `mcpServers` entry of its own, upgrading it leaves an independently registered bridge
untouched, and that registration keeps launching whatever `server.mjs` it names. Point it at
the actual current `bridge/server.mjs` (or reinstall the package it uses) and start a new
session: a running MCP server keeps the code it started with.

## Tool map

| Group | Tools |
|---|---|
| status | `alma_health`, `alma_status`, `alma_providers`, `alma_models`, `alma_bridge_info` |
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
alma_thread_spawn   { title, prompt, project, model, return_mode, timeout }  → thread id, then the send line
alma_thread_wait    { thread_ids: [id], timeout: "30m" }
alma_thread_messages{ thread_id: id, limit: 20, full: true }
```

`return_mode` controls result delivery for both `alma_thread_spawn` and `alma_thread_send`.

- **`notify`** is the default when the bridge starts inside an Orca chat with
  `ORCA_AGENT_SESSION_ID`. The tool returns the dispatch receipt immediately. The bridge
  confirms a terminal result with two consecutive Alma status reads and queues a message to
  the originating chat with `orca agent send`. The message includes the outcome, thread ID,
  and the latest assistant reply when available. At the deadline it reports that completion
  is still unconfirmed. Orca queues the message behind any current turn.
- **`block`** keeps the tool call open until Alma finishes and returns the result in that call.
  A failed wait includes the thread ID and CLI error.
- **`none`** returns the dispatch receipt only. It is the default outside an Orca chat. Follow
  up with `alma_thread_wait` and `alma_thread_messages`.

`timeout` defaults to two hours for both result modes. A notification watch lives in the bridge
process. After a disconnect or restart, use the receipt's thread ID to recover the result with
`alma_thread_wait` or `alma_thread_messages`. CLI rejection is logged on stderr. For an
existing thread, wait for its outstanding dispatch to settle before sending another prompt.
Use `alma_bridge_info` to check the current process's `default_return_mode`.

`project` and `model` are both optional. A receipt-only spawn without `model` uses the original
`alma thread spawn` path. With `provider:model` (for
example `magpie:mint/auto/deepseek-v4.1-flash`), it runs `alma thread create` and then
`alma thread send <id> --model <model> --file -`: the first turn runs with exactly the
requested model, never Alma's default. The output is the thread id on the first line, then
the send line that names that model. In both paths the prompt is written to the CLI's stdin
(`--file -`), so text that looks like a CLI option is still sent as text.

A send that exits 0 does not by itself prove the model was applied: an Alma process that
predates model dispatch accepts `--model` and ignores it. So after a successful send the
bridge reads the thread back with `GET /api/threads/:id` (the CLI has no subcommand that
prints a thread's model) and compares the recorded `model` with the request.

Alma may **complete the provider prefix** on the thread: a request for the bare
`mint/auto/hy4flash-free` can read back as `magpie:mint/auto/hy4flash-free`. The comparison
therefore removes at most one leading `<provider>:` token from each side and then requires
exact equality — so a bare id matches its qualified form, two qualified forms must agree,
and a genuinely different model id still fails. That is the only normalization; nothing
else about the model string is rewritten.

- **Match** — the normal result: thread id, then the send line.
- **Different model** — an error that names both models, keeps the thread id, and says the
  bridge did not retry or send again. Continue that same thread with `alma_thread_send`
  (same id, same model) only if the model is still required; do not spawn another thread.
- **Read-back failed** (HTTP error, timeout, unreachable API, non-JSON, no `model` field) —
  reported as **verification unknown**, not as success and not as a mismatch. The send
  succeeded and `--model` may well have been applied; the bridge simply could not prove it.
  The thread id is still returned. Check the thread yourself before relying on the model.
  Alma can briefly return a thread record without `model` while a turn starts; that is
  covered by this same unknown result.

The read-back is the only way to tell a forced model from a default one: per-message
metadata carries no `model` field, and where the development host's default is the same
model, the send line cannot distinguish them either. It was exercised on 2026-12-03 with a
non-default model in a dedicated project: both a bare `mint/auto/hy4flash-free` request
(read back as `magpie:mint/auto/hy4flash-free`) and a fully qualified
`magpie:mint/auto/hy4flash-free` request passed without a verification warning, an
independent `GET /api/threads/:id` recorded exactly the qualified model, and
`alma_thread_wait` returned each prompt's marker.

`model` is checked before anything runs. An explicitly supplied empty, whitespace-only or
non-string value is an error, not a quiet fallback to Alma's default; omit the field to use
the default.

When `project` is omitted, the two-step path resolves the caller's workspace from
`$ALMA_THREAD_ID` with `alma project current` and passes it to `thread create`, matching
what `alma thread spawn` inherits (including a temporary workspace). If that lookup fails,
the thread is created without a project — again what spawn does.

The two steps are deliberate. Alma's CLI accepts `--model` on `thread spawn` (its help does
not list it) but prints the id only after the send, so a failed send would leave a thread
the caller cannot name. Here a failed send returns the id it already created and a recovery
instruction: delivery is unknown (the CLI exits nonzero for a lost response as well as an
HTTP error), so inspect `alma_thread_messages` / `alma_thread_wait` first, and retry that
same thread with `alma_thread_send` (same id, same model) only if the prompt is absent.
Never spawn another thread for the task. A failed create may also have reached Alma, so
inspect recent threads before retrying; an unreadable create id sends nothing and asks for
the same inspection. The bridge never retries and never falls back to a different model.

Swarm: the first `alma_swarm_add` makes the caller coordinator; workers report with
`alma_swarm_post "@coordinator [done] ..."`. Per `alma swarm help`, swarm commands must run
inside a herdr chat.

Launch a real coding agent in herdr: `alma_herdr_new { cwd, agent: "claude", task }`.

## Which bridge process am I talking to?

`alma_bridge_info` is read-only and makes no Alma call. It returns this process's
`name`, `version`, `pid`, `started_at` (wall clock) and `uptime_seconds`, plus
`supports_model_dispatch` and `supports_model_readback` (both `true` in this version), the
`alma_api_url` used for read-back, and a reminder about sessions. The main agent can call it
before delegating a model-sensitive task.

This tool is also the stale-process detector. **An MCP client keeps the server code it
started with; updating `server.mjs` on disk does not affect a running MCP server.** If
`alma_bridge_info` answers *Unknown tool*, that process predates this version and is still
running the old bridge — model dispatch there is unverified or ignored. Either way, after
updating the bridge:

1. Replace the file the registration actually launches (`~/.local/share/alma-orca-bridge/`
   for the user-level Claude/Codex registrations on this host, or this checkout's
   `bridge/server.mjs`).
2. **Start a new client session.** A running session cannot load the new code.
3. Call `alma_bridge_info` and compare `started_at` with the file's modification time. A
   start time earlier than the update means the session is still stale.

## Configuration

- `ALMA_BIN` — the `alma` executable (default `~/.local/bin/alma`, derived from the home
  directory at start-up). Applies to the bridge process; when Orca launches it, set it while
  building the local plugin copy so it is recorded in the manifest entry.
- `ALMA_API_URL` — Alma's HTTP base (default `http://localhost:23001`). Read by the CLI for
  every command, and by the bridge for the `GET /api/threads/:id` model read-back, so keep
  the two pointing at the same Alma. Read-back has a 10 s timeout.
- Timeouts: typed wait tools size their own; `alma_run` accepts `timeout_ms` (default 120 s).

## Notes

- The server logs to **stderr only**; stdout is reserved for MCP JSON-RPC.
- The `alma` child inherits the bridge's whole environment, so when the client was itself
  started by Alma, `$ALMA_THREAD_ID` is visible to the CLI and tools that pass no explicit
  target (`alma_send_file`, `alma_send_photo`, `alma_project_switch`'s "move this
  conversation") act on that thread. `alma_thread_spawn` also uses it: without `model` the
  CLI spawn inherits the workspace, and with `model` the bridge resolves that workspace
  before `thread create` so both paths land in the same project.
- Tools run under the client's permission model; the bridge adds no prompts. In a client
  running without prompts, destructive tools (`alma_thread_delete`, `alma_agent_delete`,
  `alma_memory_delete`, `alma_swarm_kill`, `alma_herdr_close`, `alma_plan_reset`,
  `alma_skill_uninstall`) act immediately, and so do the ones that execute code or read
  arbitrary paths (`alma_herdr_run`, `alma_herdr_new`, `alma_tool_call`, `alma_send_file`,
  `alma_skill_install`, `alma_run`).
- `alma_run` is the passthrough; `alma run` (the CLI's own subcommand) is something else.
  An agent that wants the latter calls the former with `args: ["run", …]`.
- Details, the stdin/EPIPE crash, and what has and has not been tested: [REVIEW.md](REVIEW.md).
