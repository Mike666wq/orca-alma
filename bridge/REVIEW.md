# Bridge review — tool metadata, risk and coverage

**Scope for Alma Console 0.80.2.** This historical review covers the optional MCP server, whose functionality remains unchanged at 0.70.0. The standalone [ACP agent](../acp/README.md) (`acp/`) is self-contained and outside this review; Alma Console (`plugin/`) no longer embeds internal ACP and uses Alma's native HTTP + WebSocket API. The workspace permissions belong to the plugin worker (unchanged since 0.71.0). See [plugin permissions](../README.md#approval-flow-exact), [review data and privacy](../README.md#privacy) and [the Chinese guide](../REVIEW.md) for that workflow.

A read-only review of `bridge/server.mjs` (one file, 75 tools) done for the 0.3 packaging
pass on 2026-12-01: Orca 1.4.284, Node 26.13.1, `alma` at `~/.local/bin/alma`. **Nothing in
this review was changed in the server.** The only edit the packaging pass made to the bridge
is the removal of a hard-coded home path (`ALMA_BIN` now defaults to `~/.local/bin/alma`
derived from `os.homedir()`, line 24).

> **0.42.0 addendum (2026-12-03).** The server now lists **76** tools: `alma_bridge_info`
> was added (read-only, no Alma call). `alma_thread_spawn` with `model` now reads the thread
> back (`GET /api/threads/:id`) and compares the recorded model after removing at most one
> leading `<provider>:` token from each side, because Alma may qualify a bare model id with
> its provider (`mint/auto/hy4flash-free` reads back as
> `magpie:mint/auto/hy4flash-free`); a genuinely different model is an error that keeps the
> thread id and does not retry, and a read-back failure is reported as verification unknown.
> The body below is the unchanged 0.41.0 review snapshot, so its counts (75 tools, 15
> no-argument tools, 69 never called) describe that version, not the current file. No other
> tool's behavior changed.

## Method

- Static read of the server; `tools/list` over stdio; every typed tool's argv compared with
  `alma --help` and `alma swarm help`.
- `runAlma()` edge cases exercised on a verbatim copy, with harmless argv only (`--help`,
  a usage error, a missing binary, `node -e`).
- Live read-only calls through the real server: `alma_health`, `alma_models`.
- Independently by the project coordinator, same day: the checked-in server lists 75 schemas
  and `alma_health`/`alma_models` succeed; a direct `mcpServer/tool/call` for `alma_health`
  through Codex's app-server (ephemeral read-only thread, no model turn) succeeds, while an
  earlier `codex exec` smoke test timed out; Claude Code had earlier exercised
  `alma_thread_list` through the installed copy. No Orca bot has used the server.
- 2026-12-03: a newly opened agent that Orca launched used the bridge registered locally on
  that machine (an independent registration, not the plugin's `mcpServers` contribution) to
  call `alma_thread_spawn` into a named workspace, with Mint DeepSeek V4.1 Flash fixed in its
  first request; the spawn receipt matched, and `alma_thread_wait` and
  `alma_thread_messages` on that same thread returned the marker. Per-message metadata has
  no `model` field, and the development host's default is the same model, so this does not
  independently prove the model was forced rather than defaulted; no other model was tried.

No tool that writes, deletes, executes or installs was called. No destructive tool was
called. Nothing here is a penetration test; it is a map of what each tool can reach.

## Summary

| # | Severity | Area | Finding |
|---|---|---|---|
| 1 | High | availability | A child that exits before reading a **large** stdin payload crashed the whole bridge (`EPIPE`). **Fixed in 0.41.0.** |
| 2 | High | policy | None of the 75 tools carries MCP `annotations`; clients cannot tell read-only from destructive. |
| 3 | High | policy | `alma_run` reaches **every** `alma` subcommand, including ones the typed surface deliberately omits. |
| 4 | High | policy | Several typed tools make Alma execute code, launch agents, read arbitrary paths or install third-party code. |
| 5 | Medium | semantics | `alma_run` (passthrough) collides with `alma run` (the CLI's own AI-completion command). |
| 6 | Medium | context | Swarm tools only work inside a herdr chat; some tools act on an ambient thread the caller may not expect. |
| 7 | Low | error report | A timeout is reported as `exited null`. |
| 8 | Low | environment | The child inherits the client's whole environment; its stderr is returned to the agent. |
| 9 | Low | robustness | Tool calls can legitimately last hours; no output size cap. |
| 10 | Info | schema | Schemas are consistent objects; the "Destructive." label is applied inconsistently. |

## Findings

### 1. `EPIPE` crash on large stdin — fixed in 0.41.0

`child.stdin.write(…)` was wrapped in `try/catch`, but the stream emits its failure
asynchronously as an `error` event on `child.stdin`, which had no listener. When the child
exited before reading a payload larger than the pipe buffer, the pending write failed with
`EPIPE` and the exception was uncaught: the bridge process died and every client connected
to it lost the server for that session.

Reproduced with a verbatim copy of `runAlma` against the real binary and a harmless argv
that exits without reading stdin (`alma thread rename`, a usage error):

| stdin bytes | result |
|---|---|
| 10 · 60 000 · 65 536 | clean: `code: 1`, usage text on stderr |
| 65 537 · 100 000 | `UNCAUGHT EXCEPTION: EPIPE`, process exit 99 |

Affected every tool that sends stdin — `alma_agent_create` (prompt), `alma_plan_set`
(JSON), `alma_plan_submit` / `alma_plan_resolve` (report), `alma_run` (`stdin`) — whenever
Alma rejected the call before reading stdin (a duplicate agent name, an invalid plan, a
missing workspace).

Fixed in 0.41.0 with `child.stdin.on("error", () => {});` before the write; the `close`
handler still reports the child's exit code and stderr. A bridge test sends a 100 000-byte
prompt to a fake `alma` that exits without reading it, then checks that `tools/list` still
answers.

### 2. No MCP annotations — `server.mjs:120-127, 736-738`

`tools/list` returns `name`, `description` and `inputSchema` only; `annotations`
(`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) are absent on all 75
tools. Clients that gate calls on annotations — or that show a "read-only" badge — see
`alma_health` and `alma_thread_delete` as the same kind of thing. The `tool()` helper would
have to accept and keep an `annotations` object, and each tool would need one.

### 3. `alma_run` is the whole CLI — `server.mjs:711-724`

`alma_run` passes `args` verbatim, with optional stdin. The typed tools stop at threads,
agents, swarms, herdr, plans, projects, memory, skills, refs and boards; the CLI also has
`config set`, `provider add|delete`, `secret set|rm`, `project delete`, `activity start`,
`mail send`, `skill …`, `alma run` and more. Any care taken in the typed surface — e.g.
marking `alma_thread_delete` "Destructive." — is bypassable through `alma_run`. Options, all
unapplied: an allowlist of subcommands, omitting `alma_run` from registrations that cannot
prompt, or at least stating in its description that it includes destructive and
credential-adjacent commands.

### 4. Tools that act beyond Alma's own data

These do not run code in the bridge process; they make **Alma** do something with the
user's account, files or network. The launching client's permission model is the only gate.

| Tool | What it reaches |
|---|---|
| `alma_herdr_run` (551-563), `alma_herdr_keys` (566) | Types a shell command / key presses into a live terminal pane and presses Enter. |
| `alma_herdr_new` (464-495), `alma_herdr_send` (495-505), `alma_herdr_answer` | Launch or continue a real coding agent (claude/codex/pi) with a task, optionally in any `cwd`. |
| `alma_tool_call` (673) | Invokes Alma's own tools directly, e.g. `Read {file_path}` — whatever Alma's tools can touch. |
| `alma_send_file`, `alma_send_photo` (697-708) | Read an arbitrary absolute path and upload it into a chat. |
| `alma_skill_install` (667) | Installs third-party code from skills.sh or GitHub into Alma. |
| `alma_thread_delete` (312), `alma_agent_delete` (350), `alma_memory_delete` (664), `alma_swarm_kill` (432), `alma_herdr_close` (546), `alma_plan_reset` (639), `alma_skill_uninstall` | Destructive; act at once. |

### 5. Name collision: `alma_run` vs `alma run` — `server.mjs:712`

`alma run` is the CLI's own command (an AI completion). The bridge tool `alma_run` is the
argv passthrough. An agent that wants the former must call `alma_run` with
`args: ["run", …]`, which reads as a mistake. A rename (breaking) or a sentence in the
description would remove the trap.

### 6. Context-bound tools

- `alma swarm help`: "Usage: alma swarm <command> (run inside a herdr chat)". The nine
  `alma_swarm_*` tools (358-437) therefore fail or misbehave when called from a client that
  is not a herdr chat.
- The child inherits the client's environment (`server.mjs:60-65`). When the client was
  itself started by Alma, `$ALMA_THREAD_ID` is set, and tools that pass no explicit target
  act on that thread: `alma_send_file`/`alma_send_photo` pass neither `--chat` nor
  `--thread` (the CLI's usage: "Send a file to a chat or thread"), and
  `alma_project_switch` (650) offers "or move this conversation".
  (`alma_thread_rename` is **not** in this group: it passes `--thread <id>` explicitly, 278.)

### 7. Timeout reported as `exited null` — `server.mjs:776-785`

On timeout the child is killed and `close` fires with `code: null`; the tool result then
reads `alma … exited null`. The `[timed out after N ms]` suffix is appended to the stdout
section, so the information is there, but the headline is misleading. Escalation itself
works: a child ignoring `SIGTERM` is `SIGKILL`ed after 2 s (measured 2.2 s).

### 8. Environment and output — `server.mjs:60-65, 782`

The `alma` child gets the full `process.env` of the client process, including anything
secret in it. The child's stderr is returned to the agent verbatim; whether the CLI ever
prints a token there was not checked.

### 9. Long calls — `server.mjs:229-231, 583`

`alma_thread_wait` may run up to two hours plus a minute, `alma_herdr_follow` one hour.
Clients with shorter tool timeouts will abandon the call while the bridge keeps the child.
There is no cap on captured stdout/stderr size.

### 10. Schema notes

All 75 `inputSchema` are `type: "object"` with a `properties` map (15 take no arguments), and
`required` is used throughout — good for clients that insist on both. "Destructive." appears
in `alma_thread_delete` only; `alma_agent_delete`, `alma_memory_delete`, `alma_swarm_kill`,
`alma_herdr_close`, `alma_plan_reset` and `alma_skill_uninstall` do not say so.

A missing binary is handled cleanly: `spawn` `ENOENT` reaches the `error` handler and the
tool returns `code: -1` with `spawn … ENOENT` (confirmed).

## Coverage

"Shape" below means the tool's argv was compared with `alma --help`; "live" means a call was
actually made.

| Group | Shape | Live | Notes |
|---|---|---|---|
| status | 4/4 | `alma_health`, `alma_models` (both passes) | `alma_status`, `alma_providers` not called |
| threads | 11/11 | `alma_thread_list` (Claude Code, earlier, via the installed copy); `spawn`, `wait`, `messages` (Orca-launched agent, 2026-12-03, independent local registration) | `send`/`delete`… not called |
| agents | 3/3 | — | `create` sends its prompt on stdin |
| swarm | 9/9 | — | herdr-chat-bound (finding 6) |
| herdr | 12/12 | — | execution surface (finding 4) |
| plan | 10/10 | — | `set`/`submit`/`resolve` send stdin |
| projects | 9/9 | — | |
| memory | 4/4 | — | |
| skills | 4/4 | — | `install` pulls third-party code |
| Alma tools | 2/2 | — | `alma_tool_call` unbounded |
| refs / boards / delivery | 6/6 | — | `send_file`/`send_photo` read arbitrary paths |
| passthrough | 1/1 | — | whole CLI (finding 3) |
| **Total** | **75/75** | **6 distinct tools** | 69 never called in this pass |

Not exercised at all: the plugin's `mcpServers` contribution — the Orca-launched agent above
used an independent local registration instead; `orca bot tools add` (no bot on the host);
the Claude Code and Codex registration commands as written in [README.md](README.md);
concurrent calls; a client disconnecting mid-call.

## Suggested order of work (finding 1 applied in 0.41.0; the rest not applied)

1. Finding 1 — applied in 0.41.0: the stdin `error` listener, plus a 100 000-byte regression
   test.
2. Findings 2 and 10 — annotations and consistent labels; small, mechanical, and what
   permission-aware clients need.
3. Findings 3 and 5 — decide whether `alma_run` stays, and under what description.
4. Finding 7 — say "timed out" in the headline.
