**English** | [简体中文](CHANGELOG.zh-CN.md)

# Alma Console release history

[Back to the user guide](README.md)

## 0.80.2 · 2026-12-26

- Replaced the Alma app icon with an [original console icon](docs/images/console-icon.svg) in the catalog, workbench and sidebar. The previous icon is no longer bundled. See [historical attribution](plugin/THIRD_PARTY_NOTICES.md).
- The catalog description and both READMEs now identify Alma Console as an unofficial community plugin with no affiliation with or endorsement by Alma or yetone.
- Added regression checks for the listing disclosure and icon to prevent the old image from being reintroduced.
- No new permissions, dependencies or feature changes since 0.80.1. The plugin name and ID are unchanged. Standalone ACP stays at 0.80.0 and the optional MCP bridge stays at 0.70.0.

## 0.80.1 · 2026-12-26

This release brings worktree selection, source navigation, native file diffs and draft review comments to users of 0.70.0. It includes the sidebar, composer and compatibility updates described below. Review the new `workspace:read`, `workspace:write` and `workspace:create` permissions before upgrading. The standalone ACP adapter is experimental. The optional MCP bridge remains at 0.70.0.

Verified on macOS with 244 plugin tests, 51 offline browser checks, 7 simulated ACP tests and 8 read-only Alma API probes. The 8 UI module tests are included in the plugin total. The plugin was also loaded in Orca at sidebar and workbench widths.

- **Official MIT-licensed Alma brand icon & 0.80.1 manifest/build**:
  - Bundled the upstream `yetone/alma` icon (`desktop-native/resources/icon.png`, commit `aa61d3deaf57b2aedbd0801feb6077d09041b94d`, git blob `82f5d87cb7b00f7285dc6104940ecf68b490c067`, MIT `Copyright (c) 2025-2026 yetone`) verbatim at `plugin/src/alma-brand.png` with full provenance and license attribution in `plugin/THIRD_PARTY_NOTICES.md`.
  - Replaced the purple `A` monogram in the sidebar header and narrow drawer with the official transparent-background icon + `Alma` wordmark (gracefully degrading to a clean `A` fallback on load error).
  - Updated `plugin/orca-plugin.json` to `0.80.1` with `icon: "src/alma-brand.png"` on top-level `icon`, `contributes.newFiles[0]`, and `contributes.customEditors[0]` (keeping `panels[0].icon: "bot"` and `statusBarItems[0].icon: "bot"`).
  - Updated `scripts/build-local.mjs` so default builds bundle `src/alma-brand.png` and its manifest icon entries, while `--alma-icon <png>` overrides it and strips top-level `icon` plus contribution `icon` entries when the override PNG is ineligible (<128×128, non-square, or >256 KiB).
- **Layout polish & one-click code block copy**:
  - Kept sidebar footer links (`编排` / `用量` / `更多`) single-line without orphan wrapping.
  - Added wide-screen (`>= 631px`) bottom-right clearance on `.composer-region` so Orca's floating overlay does not obscure the Send button, while keeping narrow panes compact and shortening composer placeholder and shortcut hints.
  - Added a zero-dependency one-click **复制** button on Markdown fenced code blocks copying exact verbatim code, with automatic `Range` text selection + manual-copy hint fallback when clipboard permission is denied.
- **Async draft, attachment, branch & send race hardening + regression coverage**:
  - Captured `{ draftKey, selectionVersion }` synchronously on image paste/drop before `FileReader` or any `await`; aborts and calls `alma.attachment.unstage` if the active draft/session changes mid-flight, preventing stale feedback or focus jumps.
  - Tracked per-draft in-flight attachment count so sending is disabled only for the draft with pending attachment work (never blocking other drafts/sessions).
  - Restricted drag-and-drop local path attachment strictly to host-provided absolute `File.path` on real dropped `File` objects (never inferring paths from `text/uri-list`, even when basenames match); image bytes continue chunked staging while non-image files without a trusted absolute `File.path` open the manual path entry popover.
  - Hardened `branchFrom`, `switchVersion`, `regenerate`, and `generateThreadTitle` with `selectionVersion` and `threadId` guards so late responses never steal focus, overwrite feedback, or destroy new-chat drafts (late branches and titles still update the sidebar catalog).
  - Guarded `sendMessage` synchronously against rapid double-click / repeated Enter duplicates, and ensured finished or failed sends never clear a newly switched draft or newer edits/attachments made after switching out and back to the same thread while preserving failed drafts for retry.
  - Closed the attach popover and cleared attach errors on session switch; switched `@` reference transient failures to a short cooldown instead of permanent lockout and reset availability on reconnect.
  - Aligned `README.md` CSP documentation with Orca's isolated guest `img-src 'self' data: blob:` policy.
  - Added PNG serving to `plugin/src/smoke/panel-init.mjs` and regression tests in `plugin/src/ui-modules.test.mjs` and `plugin/src/smoke/panel-init.mjs` covering delayed image read + session switch, rapid double-send, same-thread switch-out-and-back send preservation, late `branchFrom` focus-stealing protection, strict `File.path` drag-and-drop, `--alma-icon` top-level `icon` stripping, brand icon load/fallback, code block copy + permission-denied fallback, and wide/narrow layout checks.
- **Unchanged boundaries**: Standalone `acp/` stays at `0.80.0`, optional `bridge/` MCP server stays at `0.70.0`, and plugin `id`, `engines.orca`, capabilities, and runtime dependencies are unchanged.

## 0.80.0 · Development snapshot included in 0.80.1

- **Removed internal ACP from Console & self-contained `acp/`**: Alma Console now communicates solely via Alma's native HTTP + WebSocket API. Removed the chat ACP toggle, internal ACP send/cancel/draft branches, and `acp` protocol field while preserving upstream `source: 'acp'` tool approval risk recognition. Migrated `plugin/src/acp-agent.mjs` into `acp/agent.mjs` so `acp/` is completely standalone.
- **Redesigned layout & interaction (inspired by Alma Go+Mygo client)**:
  - Streamlined sidebar default chat, header quick-open in native Alma (`#open-native-quick` on macOS), crisp SVG icons, refined light/dark theme (`light-dark(...)` light fallback when host theme variables are absent) and 320px narrow responsiveness (collapsing other-session pending approvals and questions behind expandable count toggles when a session is selected while keeping current-session alerts expanded), and folded low-frequency management entries into a **更多** (`#more-tools`) menu that restores visible focus to its summary trigger on dialog close without dropping any existing capabilities or the docked review split pane.
  - Grouped model picker by provider and model family with search and keyboard navigation (`plugin/src/model-picker.mjs`).
  - Collapsible consecutive tool call groups with prominent running / failed / pending-approval badges preserving message order and text/diff attribution without extra model calls (`plugin/src/tool-groups.mjs`).
  - Long-conversation reading never force-scrolls to the bottom and shows unread count on the jump-to-latest button.
- **Modular composer enhancements (`plugin/src/composer-ui.mjs`)**:
  - `@` reference lookup via optional `/api/refs/search` (strict `alma://` URI validation without guessing from `id` or leaking `meta`, inserting `@[label](alma://kind/id)` on explicit selection, debounced, race-guarded, silent degradation).
  - `/` slash menu combining existing skills and prompts with keyboard navigation, Chinese IME safety, and no accidental send while loading or empty.
  - Clipboard image paste (chunked over Orca's 64 KiB frame lane via `alma.attachment.stage`/`unstage`, up to 4 MiB per image with MIME + magic-byte validation, rejecting with guidance instead of silently evicting other drafts' staged images at capacity, purging expired items before send while preserving staged images for retry on send failure) and local-only drag-and-drop (rejecting remote-host or credential `file://` URIs, with local path fallback).
  - Client-side per-session input history (`Alt+↑/↓`) preserving unsent draft text; does not fabricate unverified thinking-effort or server-queue APIs.
- **Worktree linkage, line ranges & read-only compatibility check**:
  - Unique `realpath` and Git branch validation for current Orca worktree (`alma.trees.match`) that never suggests auto-association on invalid, truncated, ambiguous, or non-local trees, with one-click directory association (`#work-associate`) that re-checks `treeMatchSeq`, current draft edits, and target draft occupancy (`tree`/`text`/`attachments`/`model`) so existing sessions or drafts are never overwritten.
  - Extended file reference parsing for line ranges (`path:10-20`, `path#L10-L20`) with an explicit notice when native Orca jump targets the start line.
  - Strictly read-only API compatibility self-check (`alma.compat.check` / `plugin/src/compat-check.mjs`).
- **Unchanged boundaries**: Plugin `id`, `name`, `engines.orca`, capabilities, runtime dependencies, and the optional `bridge/` MCP server (0.70.0) remain unchanged.

## 0.72.0 · Historical development snapshot

The experimental in-panel ACP mode described here was removed before release.

- Added the [Alma ACP v1 agent](acp/README.md) and an opt-in text mode in the plugin. Both share a session handler for local project checks, history, streaming, tool status and cancellation. Tool approval stays with Alma.
- Added branch, terminal, review and cumulative change controls above the draft. Recent writes to one file share a row. Project conversations can reuse a matching worktree without starting over.
- Dock the review above the composer or next to the conversation. Switching layouts preserves in-progress notes. Approval and question cards share a scroll area to keep the transcript usable.
- Plugin permissions are unchanged from 0.71.0. The optional MCP bridge is unchanged. No native provider registration is available in Orca 1.4.323.

Verification on 2026-12-26 covered 232 plugin tests, 50 offline browser checks and 7 stdio tests. The live host loaded the development package and displayed the dock and mode switch. Model execution and cancellation used simulated services.

## 0.71.0 · Development snapshot included in 0.80.1

[English walkthrough](README.md#worktrees-and-code-review) · [中文使用说明](REVIEW.md)

The plugin now supports code review from chat. The optional MCP bridge stays at 0.70.0. Existing bridge registrations need no changes for this update.

- Choose a local Orca worktree for a new chat, create an isolated one from a branch or focus an existing terminal. New worktrees skip setup scripts.
- Inspect a reply or a recent write, open the native file diff and jump to a source line. Unverified edits stay under the current workspace label.
- Add review notes to the original chat draft with the branch, worktree, file, line and a short excerpt. The user chooses when to send.
- Check the current project, branch and file revision before navigation. Partial staging disables unsafe index-to-disk jumps.
- Added workspace read, write and create permissions. See [使用说明](REVIEW.md) for scope and limitations.

Verification on 2026-12-26 covered 231 plugin tests, 47 offline browser checks, TypeScript and Orca validation. On macOS with Orca 1.4.323, a real reply led to the expected source lines and native file diff. Worktree creation was exercised with a simulated host.

## Published versions

### 0.70.0 — return Alma results to the dispatching Orca Agent

- The optional MCP bridge now returns Alma task outcomes and the latest assistant reply to the
  originating Orca chat. `alma_thread_spawn` and `alma_thread_send` default to `notify` when the
  bridge starts with the Orca chat session ID. Use `block` for a result in the same tool call or
  `none` for a dispatch receipt only. Other MCP clients default to `none`.
- The bridge checks Alma's run status before sending the callback and reads the newest transcript
  page for follow-up turns. `alma_bridge_info` reports the active default return mode.
- Update the bridge at the path your MCP registration launches, then open a new agent session.
  A running bridge keeps its loaded code and its completion watches are process-local. Keep the
  Alma thread ID to recover the result after reconnecting. [Bridge setup and modes](bridge/README.md#common-flows)
- In live Orca tests, both a successful GPT-6 Luna reply and a failed Alma run returned to the
  originating chat and triggered a new turn. The live panel smoke passed all 34 checks, including
  a project task that finished with the orchestration dialog closed.

### 0.69.2 — dispatch result follow-through

- Results already read in **编排** stay read: the read state is persisted, so a restart no longer
  announces old results as new.
- A project receipt keeps its own outcome, so a finished task does not fall back to `已开始` once its
  row has aged out of the twelve most recent results.
- A result is committed before it is announced and announced exactly once. A completion whose address
  was switched away mid-flight, or whose worker restarted, is still reported when that service is next
  reconciled.
- Dispatches are read concurrently and locked per row, so one Alma read that hangs delays only that
  dispatch. Pending dispatches are bounded, so one Alma can never settle cannot grow the store.
- Verified on Orca 1.4.287 with 218 unit tests, 45 browser startup checks, 34 live smoke checks,
  TypeScript and plugin validation. The browser checks cover a receipt whose row has aged out of the
  recent list and read state surviving a restart; the unit tests cover an unannounced result delivered
  after a switch back, a stalled read not holding another dispatch, and the pending bound.

### 0.69.1 — dispatch completion in Orca

- **项目任务** and **后台派发** report completion, failure or stop even while **编排** is closed.
  **最近派发结果** links each available result to its conversation, and project receipts show the outcome.
- Orca confirms project completion through Alma's run status and tracks personal dispatches by run ID.
  Switching Alma addresses also switches the result history.
- Verified on Orca 1.4.287 with 214 unit tests, 45 browser startup checks, 34 live smoke checks,
  TypeScript and plugin validation. The live project task finished with **编排** closed and opened its
  reply from the result list. Tests with a simulated Alma cover personal completion and restart recovery.

### 0.69.0 — active project conversations

- **编排 → 总览 → 项目会话** lists running project conversations and surfaces pending approvals
  and questions first, including when Alma reports a waiting conversation as idle.
- **在 Orca 中打开** returns to the conversation with its usual run controls. The list follows
  Alma's existing catalog and pending-request events and drops resolved, idle conversations.

### 0.68.0 — project task dispatch

- **编排 → 项目任务** creates a conversation in the selected Alma project and starts it with the
  task and optional model.
- **在 Orca 中打开** goes to that conversation with its usual run controls, approvals, and transcript.
- If Alma cannot confirm the send, the form keeps the task and offers the created conversation for
  inspection before another dispatch.

### 0.67.0 — orchestration overview

- **总览** adds quick access to active loops, running subagents and MCP connections.
- The attention tile uses the same seven-day window as Alma's activity ledger.
- The new counts load independently on open and refresh. The personal runtime keeps its existing
  four-second refresh.

### 0.66.0 — Alma status

- **状态** in the rail footer reads `GET /api/alma/vitals` on open and refresh.
- The dialog shows mood, energy, fatigue, wakefulness and day or night. **心情更新** refers to the
  mood timestamp. Fields without a usable value have an explicit unavailable state.
- A failed read can be retried. Closing and reopening the dialog discards outstanding results
  from earlier opens.

### 0.65.0 — extensions catalog

- **扩展** opens a read-only catalog of Alma's native plugins and prompt apps from the rail footer.
- The worker reads both catalogs in parallel and maps display metadata into rows. Each section
  has its own empty or unavailable state, so the other catalog remains usable if a read fails.
- Refresh reads both catalogs again. Plugin settings and prompt templates stay in Alma.

### 0.64.0 — storage and cloud sync

- The **用量** dialog gains **存储**: Alma's local data footprint (`GET /api/data/storage`) and its
  cloud-sync state (`GET /api/cloud-sync/state`), through one request, `alma.storage`.
- The footprint is required — a failure hides only this section. The sync read is best-effort: a
  failure draws `状态不可用` and still shows the footprint.
- A row reads `存储占用 256 MB`; the sync row reads `已开启`/`未开启` with `最近快照 M/D HH:MM` or
  `还没有快照`. The sync directory is a machine path and never crosses.
- It is read once per open, so switching the usage period never re-reads it.

### 0.63.0 — sleeping terminals

- **终端会话** gains **休眠终端** under the roster: the panes Alma parked, read through
  `alma.herdr.sleeping` (`GET /api/herdr/sleeping`, at most 50), each with its agent, title, folder
  and `休眠于 M/D HH:MM`.
- **唤醒** takes two clicks (the first arms it for six seconds) and posts `POST /api/herdr/wake`
  with exactly `{pane}` through `alma.herdr.wake`. Waking resumes a real agent and spends its
  quota, so nothing is retried automatically; a woken pane re-reads both the sleeping list and the
  roster. A failed read hides the rows and offers **重试**; a failed wake keeps its row.
- The worker bounds the agent, title and folder, caps the list at 50, and never carries a pane's
  `agent_session`, `args` or `asleep` state.

### 0.62.0 — image gallery

- The rail's footer gains **图片**, a paged, read-only grid of Alma's cached images over one request
  (`alma.gallery` → `GET /api/gallery/images?limit=24&offset=`), with **加载更多** and **↻**.
- Each tile shows a 72px thumbnail from the existing data-URL pipeline (never an absolute path or
  gallery URL), the filename, `W×H · time` and the conversation title, with **打开会话** through
  `alma.thread.open`.
- The worker clamps the page to 1–60, drops rows without an id or a drawable gallery path, infers
  `hasMore` when Alma omits it, and never carries `filePath`, `messageId` or `partIndex`. A failed
  page keeps what was drawn and retries that offset.

### 0.61.0 — connections

- The rail's footer gains **连接**, a read-only list of Alma's integrations in one request
  (`alma.connections`): GitHub, 飞书, Telegram, Discord, mail accounts, cloud sync, the Claude
  subscription, Copilot and paired remote computers.
- The worker fans out to nine endpoints in parallel and each is best-effort, so a missing or failing
  service becomes one 不可用 row with Alma's own message; it never fails the dialog.
- Each row is a label, a Chinese state badge, a short detail and — where the surface has a list —
  its count. Only a boolean, a short status word, a count and GitHub's own account name cross: never
  a sync directory, a log file, an account id, a token or an e-mail address. Nothing writes.
- A failure shows 重试, which re-reads the whole fan-out.

### 0.60.0 — overview strip

- The **编排** dialog gains **总览** at its very top, above the dispatch form: one row of eight tiles
  (**运行中**, **等待批准**, **今日失败**, **例程**, **蜂群**, **看板**, **终端**, **心跳**) that
  turns every section into one glanceable summary. Each tile is a button that scrolls to its section
  and focuses its heading, and the dialog stays open.
- The counts come only from state the dialog already holds: the orchestration read for the first
  three, and each section's own read for routines (enabled count plus `共 N 条`), swarms (blocked
  total plus `在线` / `离线`), boards (needs-you total), terminals (chat total plus `N 个工作区`) and
  the heartbeat (`已启用` / `已暂停` plus `服务运行中` / `服务未运行`). A source still loading or
  failed reads `—` and its tile is disabled, never a zero it does not know.
- UI only: no new worker request and no protocol change. The strip redraws with the four-second poll
  and on every section render, and its tiles carry `data-focus-key` so a poll never moves focus.

### 0.59.0 — heartbeat

- The **编排** dialog gains **心跳** under **例行**: whether Alma's heartbeat service is running,
  whether it will tick, when it last ticked, and its interval and active hours. A new
  `alma.heartbeat` read maps `GET /api/heartbeat/status`; a new `alma.heartbeat.set` writes
  `PUT /api/heartbeat/config` with only the fields the person changed.
- Alma validates nothing, so the panel checks the switch is a boolean, the interval an integer
  from 1 to 1440 minutes, and the hours 0–23, and refuses locally before any request. Group
  patrol is drawn read-only and never written.
- The read runs on open, on **↻** and after a save, never on the four-second poll, so a refresh
  cannot clobber a form being typed into. A save changes Alma's real heartbeat schedule.

### 0.58.0 — Alma's own day

- The **编排** dialog gains **今日** at its top: what Alma's personal runtime finished on its own
  and what needs the person. The existing `alma.orchestration` read gains one best-effort request,
  `GET /api/personal/today?days=7`; a failed read leaves the runs and approvals untouched and draws
  an empty 今日.
- The answer carries Alma's three disjoint lists: **attention** (failed runs, with the machine word,
  the retry count and Alma's readable summary), **items** (finished runs worth telling about) and
  **quiet** (finished runs that said `Nothing to report`, collapsed under a count). Each is capped
  at 50 rows in Alma's own order; the worker maps only id, kind, title, status, completion moment,
  thread id, failure, retries and summary.
- **打开** on a row reuses `alma.thread.open`, so a run's conversation opens in Alma's own window
  like any other row in the dialog.

### 0.57.0 — AI titles for a conversation

- The thread menu gains **AI 标题**: Alma regenerates the conversation's title from its own
  messages with its tool model and answers the new title, which the header, the catalog and the
  sidebar take at once. It is a new request, `alma.thread.retitle` →
  `POST /api/threads/:id/regenerate-title`; Alma writes the title itself, so this only asks.
- Alma's English refusals get a Chinese lead-in: a 404 reads 会话不存在或已被删除, a 409 正在生成,
  a 400 keeps Alma's own reason after `Alma 无法生成标题：`, and a 502 points at the tool model in
  Settings. An empty reply is `Alma 没有返回标题`. A second click while one is in flight is ignored.
- The title is trimmed and capped at 200 characters. A failure leaves the old title in place and
  explains itself in the composer's feedback line.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **194 tests**, `orca plugin
  check plugin` valid for 0.57.0, `tsc` clean, the startup harness **39 checks** (message actions
  now also clicks AI 标题, checks the posted thread id, the new header title, the feedback line and
  that the menu closed) and the live browser harness **30 checks**.

### 0.56.0 — model providers

- **模型** in the rail's footer opens a read-only list of Alma's configured providers over one
  request (`alma.providers` → `GET /api/providers`): each row's name and 已启用/未启用 badge, Alma's
  type word, `N/M 个模型` and whether a key is present.
- **模型** on a row expands that provider's models from the same read — name, id when it differs, an
  enabled badge, and the context window and vision/tool/reasoning capabilities Alma reports. An
  enabled model missing from Alma's available list is still drawn, without capabilities. Expanding
  never asks Alma again; **↻** collapses every expansion.
- The worker keeps at most 50 providers and 300 models, bounds every string, and never carries a
  provider's api key, base URL, custom headers, ACP command or account ids — only whether a key is
  present. Nothing is written.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **193 tests**, `orca plugin
  check plugin` valid for 0.56.0, `tsc` clean, the startup harness **39 checks** (the new `providers`
  mode covers the seventh footer link at the narrow width, both rows, the cached expansion with its
  facts and badges, and a failed read with 重试) and the live browser harness **30 checks**.

### 0.55.0 — MCP resources

- The **MCP** dialog now lists resources beside tools: **资源** on a server row expands the
  resources that server exposes — title (or name), uri, and a muted `mimeType · N 字节` line when
  Alma gave a size — from the same read that already loaded the servers and tools, so expanding
  never asks Alma again.
- **读取** reads one resource (`alma.mcp.resource` → `POST /api/mcp-client/resources/read` with
  `{serverName, uri}`) and draws its text in a wrapped monospace box with the newlines kept, up to
  4000 characters. A binary resource shows only its size (`二进制内容（N 字节），不显示`) — the blob
  itself never crosses, and the size is the decoded byte count, not the base64 string's length. A
  text resource's size is the whole text's length even when the panel truncates it. A second click
  collapses from the cache without another request; a failed read draws Alma's own message with its
  own **重试**. **↻** drops every expansion and cached read.
- The worker keeps at most 50 servers, 300 tools and 200 resources, and bounds every string
  (server 80, uri 400, name 80, title 120, description 200, mime 80, content mime 120, text 4000).
  It still never carries a server's config, a tool's input schema, or a resource's id and
  annotations.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **191 tests**, `orca plugin
  check plugin` valid for 0.55.0, `tsc` clean, the startup harness **38 checks** (the extended `mcp`
  mode covers 资源 expansion, a text read with its newlines, the cached collapse, a failed read with
  重试, and a binary size) and the live browser harness **30 checks**.

### 0.54.0 — token savings in the usage dialog

- The 用量 dialog gains a **节省** section after the model bars: **提示压缩** (tokens Alma saved by
  compacting tool results before the model saw them) and **命令压缩** (tokens saved from command
  output), each with the tokens saved and its own counters — runs and tool calls, or commands and
  the average percent saved. Both are lifetime totals, so unlike the rest of the dialog they do not
  follow the period switch, and the switch never re-reads them.
- New request: `alma.savings` reads `GET /api/ptc/stats` and `GET /api/rtk/stats`, both
  best-effort — a failed or malformed reply leaves that side `available: false` with zeroed
  counters and never fails the request. `available` is trusted only when Alma sends an exact
  `true`; counters are coerced, and the RTK average is rounded to one decimal.
- A failed savings read simply hides the section; the usage totals and their own error are
  untouched.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **190 tests**, `orca plugin
  check plugin` valid for 0.54.0, `tsc` clean, the startup harness **38 checks** (the extended
  `usage` mode covers both savings rows, their numbers, the period switch not re-reading them and
  a failed read hiding the section) and the live browser harness **30 checks**.

### 0.53.0 — the rearview ledger

- **回顾** in the rail's footer opens a read-only dialog over Alma's rearview ledger: the summary
  `共 N 次 · 已完成 A · 失败 B · 未完成 C`, a line with `平均 x.x 个环节` and the top eight
  waypoints, then the newest 100 turns — each with a 成功/失败/未完成 badge, the local time as
  `M/D HH:MM`, the thread's title and a **打开** button that asks Alma to focus that thread, and
  the turn's waypoint chain as chips with their own worst marks.
- New request: `alma.rearview` fans out to `GET /api/rearview/status` and
  `GET /api/rearview/entries?limit=200` (both required; a failure or malformed reply keeps Alma's
  message) and the best-effort `GET /api/rearview/stats` (a failure leaves zeroed totals, the rows
  still draw). At most 100 entries, 20 chain steps and 24 waypoints; counts coerced.
- The ledger holds only fixed waypoints, a minute time, a mark and optionally a thread id — no
  prompt, output, argument or identity crosses. The panel maps Alma's `✓`/`!`/`?` to
  成功/失败/未完成 and the fixed waypoint vocabulary to Chinese labels.
- The rail footer now wraps at narrow widths so six links stay clickable; the status text gives up
  its width first.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **187 tests**, `orca plugin
  check plugin` valid for 0.53.0, `tsc` clean, the startup harness **38 checks** (the new
  `rearview` mode covers the summary, stats, all three rows, 打开 and a failed read with 重试)
  and the live browser harness **30 checks**.

### 0.52.0 — MCP servers in the panel

- **MCP** in the rail's footer opens a read-only dialog of Alma's configured MCP servers: each
  row shows the name, a 已连接/未连接/连接中 badge, the transport word (`stdio`/`http`) and
  `N 个工具 · M 个资源`, with Alma's last error when it has one. **工具** expands one server's
  tools — name and one-line description — from the same read, so a second click collapses
  without asking Alma again; **↻** re-reads and collapses every expansion.
- New request: `alma.mcp.servers` fans out to `GET /api/mcp-servers` (required; a failure or a
  non-array reply keeps Alma's message), `GET /api/mcp-client/status` and
  `GET /api/mcp-client/tools` (each best-effort — a failed status read draws 未连接 with zero
  counters, a failed tools read leaves nothing expandable). At most 50 servers and 300 tools,
  every string bounded, counters coerced.
- The worker never carries a server's command, args, url, headers or env, nor a tool's input
  schema: any of those can hold a token.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **184 tests**, `orca plugin
  check plugin` valid for 0.52.0, `tsc` clean, the startup harness **37 checks** (the new `mcp`
  mode covers both rows, the cached 工具 expansion and a failed read with 重试) and the live
  browser harness **30 checks**.

### 0.51.0 — per-turn traces for a chat

- **逐轮追踪** in the thread menu (the `···` popover, beside 删除会话) opens a read-only dialog
  listing Alma's own record of the selected chat's turns, newest first: `#N · model · 状态 ·
  steps 步 · duration · tokens`, with the input/cached/output/context split, the turn-end reason
  and Alma's error under it. A **步骤** button expands one turn into its steps — type, duration,
  token split, the tool names and the step's text preview — and a second click collapses it
  without asking Alma again.
- New requests: `alma.thread.traces` (`GET /api/threads/:id/traces?limit=…`; the worker asks for
  up to 200, keeps the newest 50 and reverses Alma's oldest-first order, drops rows without an id
  or message id, bounds every string, coerces every counter, 404 → 会话不存在或已被删除) and
  `alma.trace.steps` (`GET /api/messages/:id/trace`; at most 60 steps, 20 tool names of at most
  80 characters each, preview flattened to 200, a 200 without a `steps` key is an empty list,
  404 → 这条消息没有追踪记录).
- Both are reads. A failed turn read shows Alma's error with 重试; a failed step read stays inside
  its row with its own 重试; a chat with no recorded turns reads 还没有可用的追踪.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **181 tests**, `orca plugin
  check plugin` valid for 0.51.0, `tsc` clean, the startup harness **36 checks** (the new
  `traces` mode draws both turns, expands and collapses steps without a second read, and
  retries both a failed turn read and a failed step read) and the live browser harness
  **30 checks**.

### 0.50.0 — recent tasks on the Agents tab

- **最近任务** lists Alma's `recent` array: the 20 most recently finished subagent tasks
  (completed or failed), newest first, each with a ✓/✗/· mark, a 成功/失败 badge,
  `model · 完成于 <time>`, Alma's error text when it sent one, and a **查看** button. That button
  opens the same **子代理任务** dialog from 0.49.0, so a finished task can be inspected and, when
  it is not running, continued.
- `alma.agents` gains `recentTasks`. Rows without an id are dropped, every string is bounded,
  `success` is `true`/`false` only when Alma sent a boolean (otherwise `null`, and the panel falls
  back to the status), stamps go through the shared helper, and the error is flattened to one line
  of at most 400 characters. The list keeps Alma's own order and its 20-row limit.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **179 tests**, `orca plugin
  check plugin` valid for 0.50.0, `tsc` clean, the startup harness **35 checks** (the project
  check now draws both recent rows and opens the failed one's dialog) and the live browser
  harness **30 checks**.

### 0.49.0 — open a subagent task, and continue it

- The Agents tab now lists what is running under **正在运行的子代理**: each task's description,
  `model · 已运行 N 分钟` and status, up to 20, with a **查看** button. The 运行 popover's
  正在运行的子代理 rows carry the same **查看**.
- **查看** opens a **子代理任务** dialog with the type, model and status, the creation and update
  times, the prompt with its line breaks, the result when Alma sent one, and the last 60 messages
  with each role and local time (`仅显示最近 60 条消息` when Alma sent more). A failed read draws
  Alma's error with 重试; the refresh button re-reads without closing.
- **继续任务** needs two clicks (the first relabels it 确认继续任务) and sends
  `alma.agents.resume` — `POST /api/agents/tasks/:id/resume` with no body — which starts a new run
  of the same subagent in its parent thread, so it costs a model call. A success reads 已继续任务
  and re-reads the detail; Alma's 409 (`Task is already running`, `Thread is currently generating.
  Stop it before resuming a subagent.`, or a missing resume context) is shown as Alma's own
  message after `Alma 无法继续任务：` and is never retried. A task in running/created/resumed hides
  the button and reads 任务正在运行 instead.
- New requests: `alma.agents.task` (`GET /api/agents/tasks/:id`; prompt kept with newlines up to
  4000, result flattened, last 60 messages with content up to 2000 and a `truncated` flag, 404 →
  任务不存在或已被删除) and `alma.agents.resume`. `alma.agents` gains `runningTasks`, and its
  `running` count is that list's length, so the tile always matches the rows drawn under it.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **179 tests**, `orca plugin
  check plugin` valid for 0.49.0, `tsc` clean, the startup harness **35 checks** (the extended
  `activity` mode covers 查看, the prompt/result/messages, the armed first click, the exact resume
  body, 已继续任务 and the failed read's 重试) and the live browser harness **30 checks**.

### 0.48.0 — every running loop in one place

- **循环** in the rail footer opens a dialog listing every loop timer Alma is running, across all
  threads (see [循环总览](docs/reference.md#循环总览)). Each row shows the thread title, the prompt, `每 <interval> ·
  已运行 N 次 · 下次 <time>` and a two-click **停止循环** that calls `alma.thread.loop.stop` and
  re-reads the list; a stop in flight disables every stop button. The summary reads
  `N 个循环正在运行`, an empty list says so, and a failed read shows Alma's error with 重试.
- One new read-only request, `alma.loops` (`GET /api/loops`). The worker keeps at most 50 rows,
  drops any row without a thread id or a prompt, and maps through the same bounded helpers as the
  activity read; Alma's own epoch-millisecond stamps are accepted alongside ISO strings. An empty
  list is not an error, and a 500 is passed through with Alma's own message rather than rewritten.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **178 tests**, `orca plugin
  check plugin` valid for 0.48.0, `tsc` clean, the startup harness **35 checks** (the new `loops`
  mode covers both rows, the two-click stop, the empty state and the retry) and the live browser
  harness **30 checks**.

### 0.47.0 — set goals, start loops, read the todo list

- The 运行 popover can now create what the previous version could only inspect. With no goal, 目标
  carries an inline form (condition + 设定目标, hinting that Alma starts working immediately,
  because `PUT …/goal` begins a turn). With a goal, **修改条件** opens the same textarea prefilled;
  saving sends `{condition, edit: true}`, which replaces the condition and starts no turn.
- With no running loop, 循环 carries a prompt, an interval number and a 分钟/小时 unit, and
  **启动循环**; the interval is checked locally (1 minute–24 hours) and sent as milliseconds. Alma
  rounds it to whole minutes, clamps it to that same range, fires the first time one interval
  later, and stops the loop itself after 7 days or 200 iterations.
- A new read-only **待办** section draws Alma's own TodoWrite list (`GET /api/todos?threadId=…`)
  with ✓ / ▶ / · marks and `待办 N · 已完成 M`. It is a separate request from
  `alma.thread.activity`, so a failure only empties that section, with its own 重试. The panel
  never writes todos.
- New requests: `alma.thread.goal.set`, `alma.thread.loop.start`, `alma.thread.todos`. The two
  writes map 404 to 会话不存在或已被删除, keep Alma's message after a Chinese lead-in for a 400,
  and refuse empty text before any request.
- Drafts belong to the thread they were typed in: switching threads clears them, and the popover's
  four-second re-render keeps the caret and scroll position while a form is being typed.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **177 tests**, `orca plugin
  check plugin` valid for 0.47.0, `tsc` clean, the startup harness **34 checks** (goal create and
  edit, loop start, todo rows and retry) and the live browser harness **30 checks**.

### 0.46.0 — goals and loops, visible and controllable

- The 运行 popover now carries a **目标** section and a **循环** section between 状态 and
  文件改动. 目标 shows the condition, its real state (运行中 / 已暂停 / 已达成 / 已停止), the
  evaluation count and tokens, and the last reason; 循环 shows the prompt, `每 <interval> ·
  已运行 N 次` and the stop reason. A thread that has only a goal or a loop now shows the chip
  too, without claiming 运行中.
- `alma.thread.activity` gains two more best-effort GETs (`/goal`, `/loop`), so an older Alma
  simply omits the sections. The goal's `active` comes from Alma's envelope; `paused` and
  `achieved` come from its stamps, because Alma still reports `active: true` for a paused goal.
  Interval labels are whole days, whole hours, else minutes.
- Three writes, and no creation: `alma.thread.goal.paused` re-reads the goal and `PUT`s
  `{condition, paused}` (refused with 还没有目标 when there is none), `alma.thread.goal.clear`
  and `alma.thread.loop.stop` `DELETE`. Pause/resume act in one click; clearing and stopping
  need two, the first click relabelling the button 确认清除目标 / 确认停止循环. Every call
  validates the thread id, maps 404 to 会话不存在或已被删除, and refreshes the popover.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **175 tests**, `orca plugin
  check plugin` valid for 0.46.0, `tsc` clean, the startup harness **34 checks** (including the
  two sections, both two-click actions and the goal-only chip) and the live browser harness
  **30 checks**.

### 0.45.0 — run supervision

- A read-only **运行** chip now sits next to the context meter. It appears only when the selected
  thread has something to watch, reads **运行中 · 改动 N** while work is in progress and
  **运行 · 改动 N** once it is idle, and opens a popover with 状态, 文件改动, 最近写入,
  正在运行的子代理 and 任务编队 (see [Run supervision](docs/reference.md#run-supervision)).
- One new worker request, `alma.thread.activity`, fans out to Alma's
  `GET /api/threads/:id/run-status` and `/diff-stats` (both required — a failure fails the read
  so a misleading picture is never drawn) plus `/file-writes`, `/subagents/live` and
  `/agent-crew` (best-effort: an older Alma without one only empties that section). Every call
  is a GET; the feature has no write path at all.
- The reply is bounded in the worker: files newest first up to 20 (Alma returns them
  oldest-first), subagents up to 10, missions up to 5 newest, paths at 400 characters and
  previews/titles/counts capped. File bodies, edit strings, tool-call ids and message ids are
  never mapped into the reply; the panel draws every value with `textContent`.
- Polling is deliberately narrow: every four seconds, and only while the thread is working, the
  popover is open, or the first read for the thread has not landed. The transcript sync also
  reconciles once when it sees the thread go idle, so a stale **运行中** chip does not linger.
  An idle thread with a closed popover makes no activity requests.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **174 tests**, `orca plugin
  check plugin` valid for 0.45.0, `tsc` clean, the startup harness **34 checks** (including the
  new chip and popover), and the live browser harness **30 checks** against the local Alma
  (including one real read of a no-tool thread: the chip clears and the request returns zero
  files/subagents). A first live run found the chip lingering for up to one poll beat after the
  run ended; the transcript-sync reconcile was added and the run was repeated.

### 0.44.0 — approvals you can explain, rules you can clear, failures you can see

- **拒绝并说明**: denying a tool request now opens a small inline box instead of deciding at
  once. **直接拒绝** sends the plain `deny`; **拒绝并说明** sends `deny_with_reason` with the
  text you typed (trimmed, at most 800 characters, matching Alma's own cap). Opening the box
  decides nothing, Escape or 取消 closes it, and empty text falls back to a plain deny, so the
  box can never send a meaningless `deny_with_reason`. Enter submits the reasoned denial.
- **清除全部规则**: the project rules tab now has the clear-all control that the worker always
  had. It takes two clicks, revokes every rule, turns the project switch off and returns the
  scope to 仅记住的命令, so re-enabling later starts narrow. It only appears when there is
  something to clear, and leaving the tab disarms it.
- **Pending reads are visible**: a failed `GET /api/handoff/tool-approvals` or
  `/api/handoff/user-questions` used to look exactly like "nothing is waiting". Each channel now
  draws its error above the composer with a **重试** button; an Alma without the endpoint stays
  silent, as before.
- An armed clear or scope confirmation is dropped when the project tab changes or the worker
  broadcasts a new policy, so a stale click cannot act on a state the person did not see.
- Verified 2026-12-03 from this tree: `orca plugin check plugin` valid for 0.44.0, `tsc` clean,
  the startup harness **33 checks** (new: the deny box, the clear-all two clicks, the pending
  read error and retry), the live browser harness **29 checks**, and **173** plugin unit tests
  unchanged — the worker already accepted `deny_with_reason` and `rules.clear`.

### 0.43.0 — a wider approval scope, still gated

- The project approval switch gained a **scope**. The default, **仅记住的命令** (`rules`), is
  the previous behaviour: only the fixed read-only project commands and the exact command
  texts remembered from cards are answered. The new **Alma 判定的只读命令** (`readonly`)
  answers *any* request that passes every existing safety gate, without a stored rule, so a
  project's routine work stops asking without remembering each command by hand.
- The broader scope is opt-in behind a second confirmation. Choosing the radio only expands
  the explanation; nothing is written until **确认开启只读命令自动批准** is pressed, and the
  worker's `alma.approval.rules.scope` handler refuses a call without
  `confirmReadOnly: true`. Enabling it also turns the project switch on, because a scope that
  never applies would be misleading. Switching back to `rules` needs no confirmation and
  takes effect immediately; **清除** resets the scope too, so re-enabling starts narrow.
- It skips **only** the exact-text test. The request is still re-read from Alma's pending
  list, its thread and project are still read fresh, and it must still be local or
  `thread-send`, `bash`, type `warning`, risk `medium`, explicitly non-writing, and on the
  current service. `commitApprovalMatch` re-reads the policy and refuses when the scope
  changed, the project was disabled, or the service was switched — and still posts only
  `allow_once`, never `allow_always`, and never touches Alma's grants or settings. Because
  the broader scope trusts Alma's `medium`/non-write classification, a command Alma
  misjudges as non-writing would be approved; the panel says so before it is enabled.
- Every automatic approval now leaves a bounded receipt under the project: an `autoCount`
  and up to 20 `recentAuto` entries holding only the time, the operation id (a catalog id,
  `stored-command`, or `safe-readonly`) and the command flattened to one line and truncated
  to 160 characters. A failed receipt write never undoes an approval Alma accepted. The rules
  tab lists them as **最近的自动通过（累计 N 次，显示最近 M 条）**, which is the after-the-fact
  record for approvals that happen before the card is drawn.
- A store written before the scope existed reads as `rules`; nothing is silently broadened.
  `alma.approval.auto` carries `ruleId: null` for the broader scope, since no rule matched.
- Verified 2026-12-03 from this tree: `orca plugin test plugin` **173 tests**, `orca plugin
  check plugin` valid for 0.43.0, `tsc` clean, the startup harness **32 checks**, the live
  browser harness **29 checks** against the local Alma (its own disposable project, archived
  afterwards), and `npm --prefix bridge test` **26 tests** unchanged. The scope contract
  covers the default, the required confirmation, invalid values, a cross-service refusal,
  and that high-risk, write-classified, ACP, cron, dispatch, routed and forged requests all
  stay manual in either scope.

### 0.42.0 — verifying the dispatched model

The bridge reads the thread back after a model-selected spawn, compares the recorded model
(ignoring at most one provider prefix), and reports a genuine mismatch as an error that
keeps the thread id, a failed read-back as unconfirmed, and adds the read-only
`alma_bridge_info` for spotting a stale MCP process. The approval card labels Alma's own
grant 「本会话始终允许」. Details are in [Optional MCP bridge](README.md#optional-mcp-bridge-for-agents-orca-launches)
and [Project approval rules](docs/reference.md#project-approval-rules).

### 0.41.0 — model-selected MCP dispatch and board create, rename and delete

- `alma_thread_spawn` gained an optional `model`. Omitting it keeps the old single
  `alma thread spawn [--project id] <title>` call. With `provider:model`, the bridge runs
  `alma thread create <title> [--project id]` and then
  `alma thread send <id> --model <model> --file -`: the first turn runs with exactly that
  model, never Alma's default, and Alma records that model on the thread. The tool returns
  the thread id first and the send line (with the model Alma resolved) second. Both paths
  write the prompt to the CLI's stdin, so flag-like prompt text is not parsed as options.
- `model` is validated before any call: an explicitly empty, whitespace-only or non-string
  value returns an error and creates nothing; only an omitted field uses Alma's default.
- When `project` is omitted, the two-step path resolves the caller's workspace from
  `$ALMA_THREAD_ID` with `alma project current` and passes it to `thread create`, matching
  `alma thread spawn`'s inheritance (temporary workspaces included). A failed lookup
  creates without a project, as spawn does.
- The create and send are separate calls on purpose. Alma 0.4.1333's CLI does accept
  `--model` on `thread spawn` — its help text omits it — and passes it to both
  `POST /api/threads` and `POST /api/threads/:id/send`, but it prints the new id only after
  the send. A failed send would leave a thread the caller cannot name, so a retry would
  create a duplicate. Here a failed send returns the id already created. The CLI exits 1
  both for a connection lost after the POST and for an HTTP error, so delivery is unknown:
  the error says so, points at `alma_thread_messages` / `alma_thread_wait`, and says to
  retry that same thread with `alma_thread_send` (same id, same model) only if the prompt
  is absent. A failed create may also have reached Alma; the error asks for inspection
  first. An unreadable create id sends nothing. The bridge never retries and never falls
  back to another model.
- The stdin write now ignores stream errors, so a child that exits before reading a large
  prompt no longer crashes the bridge (bridge REVIEW finding 1).
- The **看板** panel now writes at board level as well as card level. **＋ 新建看板** creates
  a board in the selected project's `cwd` with `parallel: 0`; **改名** sends only the new
  name and warns that Alma re-runs auto-start on any board save, so a board with
  `parallel > 0` can start its To do cards; **删除** takes two confirmations, deletes the
  board with its cards and attachment files, and does not close its running chats. The
  worker adds `POST /api/boards`, `PATCH /api/boards/:id` and `DELETE /api/boards/:id`, and
  no other board route; tests cover the create payload, the rename-only body and the delete.
- Verified 2026-12-03 from this tree:
  - `(cd bridge && npm test)`: **16 tests passed**. They start the real stdio server
    against a fake `alma`: the optional schema; both paths' argv and stdin; invalid model
    values and missing title/prompt, all of which call nothing; flag-like prompt text;
    create and send failures; the unknown-delivery message and exactly two calls (no
    retry); workspace inheritance, a temporary workspace, an uncategorized caller and a
    failed lookup; an explicit project skipping the lookup; and a 100 000-byte stdin to a
    child that exits before reading it, after which the server still answers.
  - `orca plugin test plugin`: **168 tests passed**; `orca plugin check plugin`: valid for
    **0.41.0**, no errors or warnings, and the Workbench editor loads its five files.
  - Live through the normal MCP stdio entry (`node bridge/server.mjs`, default
    `~/.local/bin/alma`; nothing registered or installed), in a dedicated project, with
    `magpie:mint/auto/deepseek-v4.1-flash` and a no-tool marker prompt:
    - explicit `project`: the returned id, `alma_thread_wait` and `alma_thread_messages`
      on that same id gave the marker; the thread read-back had the requested workspace,
      the requested model, `isGenerating=false` and no tool calls.
    - `project` omitted with `$ALMA_THREAD_ID` set to a caller in that project: the new
      thread landed in the caller's workspace (its first user message records
      `fromThreadId`), the prompt containing literal `--file` and `--model` was stored
      verbatim, the model matched, and the final reply was the marker.
    The transcripts are kept in the ignored `.local/` as `bridge-0.41.0-*.log`.
  - From a newly opened agent that Orca launched, through the bridge registered locally on
    that machine (an independent registration, not the plugin's `mcpServers` contribution):
    the first `alma_thread_spawn` request fixed Mint DeepSeek V4.1 Flash and named the target
    workspace; the spawn receipt matched that thread and model; `alma_thread_wait` and
    `alma_thread_messages` on the same thread returned the marker. Per-message metadata has
    no `model` field, and the development host's default is the same model, so this run
    does not independently prove the model was forced rather than defaulted; no switch to a
    different model was exercised.

### 0.40.0 — task-graph write operations

- The **任务图** tab is no longer read-only. Its top toolbar carries **领取下一步** and
  **刷新任务计划**; a claim draws Alma's work packet in a scrollable `<pre>` filled with
  `textContent`, names the block ref and whether it was already claimed, and calls a feedback
  item `这是评审反馈返工` with its feedback id. A `kind:"none"` answer shows Alma's reason.
- Implementation blocks gained **提交报告** (inline textarea) and **标记受阻** (inline reason);
  a blocked block shows **解除受阻** instead. Review blocks gained **评审** with a
  `通过` / `要求修改` select and notes, where `要求修改` is refused without notes. An open
  review note adds **处理评审反馈** with an inline rework report. Finished blocks offer no write.
- **重置计划** and **归档计划** each take two clicks: the first arms the button, explains the
  consequence, and disarms after four seconds. Archive's success notice says only `已归档`;
  Alma's archived machine path never reaches the panel. Every success shows a notice and
  re-reads the plan; a refusal leaves the inline form and everything typed in it in place.
  Empty plans and failed reads offer none of the write controls.
- Seven worker requests were added: `alma.plan.claim`, `.submit`, `.review`, `.blocked`,
  `.resolve`, `.reset` and `.archive`. All of them reuse one workspace→directory helper split
  out of the old `getPlan` (there is no duplicated resolution). Inputs are checked before any
  request: refs must look like `T1:B1`, reports and notes are trimmed and capped at 20 000
  characters, reasons at 500, and the review verdict must be `passed` or `needs_changes`.
  Alma's common English refusals (no plan, no open feedback, another thread owns the plan,
  a required report/notes/reason, already done, not blocked) are mapped to Chinese. A
  successful write calls the existing `scheduleRefresh()`. Claim, submit and review return
  narrow results without `reportPath`/`resultPath`; blocked and reset return the re-read
  `AlmaPlan`; archive returns only `{archived}`.
- Verified 2026-12-02 from this tree:
  - `orca plugin test plugin`: **163 tests passed**, none failed or skipped. Four are new:
    claim's exact route/body and narrow block/feedback/idle shapes (plus refresh), submit and
    review bodies and their pre-request refusals, blocked/unblocked/reset/archive routes and
    their re-reads and pathless archive, and Alma's 400/404/409 wording.
  - `tsc -p scripts/tsconfig.check.json`: **zero errors**.
  - `orca plugin check plugin`: valid, no errors or warnings, reporting **0.40.0**; the
    workbench entry loads its five files.
  - `node plugin/src/smoke/panel-init.mjs`: **all 32 startup checks passed**, with the task
    graph check rewritten. It presses every write once, proves the packet's `<b>` stays text
    (a `<pre>` with no child elements), keeps a refused report's textarea unchanged, refuses
    an empty `needs_changes` review before the bridge, disarms reset after four seconds,
    two-click archives, and draws no write control on an empty plan or a failed read.
  - The live browser smoke passed **all 28 checks** (**214** bridge requests, **88** posts).
    It created a disposable two-block plan through Alma's HTTP route, opened the real tab,
    saw **领取下一步**, **重置计划** / **归档计划** and the block actions, compared the drawn
    1 task / 2 blocks with Alma's own plan, recorded **0** plan write requests, then deleted
    the fixture and archived its workspace.
  - A real API round trip on one disposable workspace: create plan (2 tasks) → claim
    `T1:B1` (packet 431 characters) → submit (run 1, done) → claim review `T1:B2` → review
    `needs_changes` (cycle 1, feedback `FB-1`) → resolve `FB-1` → claim `T1:B2` → review
    `passed` (outcome `passed`) → block and unblock `T2:B1` (reason 等待外部接口) → reset
    (progress 0 / 3) → archive. Cleanup then deleted the plan (`{deleted:true}`) and archived
    the disposable workspace (read back and verified). The **11** pre-existing real workspace
    plan rows were snapshotted before and after: **0 changed**, and the `/tmp` folder was
    removed.

### 0.39.0 — creating, editing and deleting routines

- The **例行** list now has **新建例程** above it. It opens an inline form with a name, a prompt,
  a schedule type (`cron` / `every` / `at`), the schedule expression with an example hint that
  follows the type, and a `保存后启用` switch. A create always posts one isolated job
  (`executionMode: "isolated"`, `payload: {agentTurn: prompt}`) and no timezone, so Alma fills in
  her own; a main-mode routine cannot be created from the panel.
- Each row gained **编辑** and **删除**. Editing reuses the form prefilled from the job and sends
  `PUT /api/cron/jobs/:id` with only the fields that changed, after reading the job once. A prompt
  update carries only `payload.agentTurn`; a main-mode routine's prompt is drawn read-only with an
  explanation, and the worker refuses to write its payload at all. Deleting takes two clicks, the
  first arming the row and saying `删除后不再运行，也无法恢复。`.
- Three worker requests were added: `alma.routine.create`, `alma.routine.update` and
  `alma.routine.delete`. Each validates its input before calling Alma (name ≤ 120 characters,
  prompt ≤ 8000, five-field cron, `15m`-style intervals or a parseable time), maps 400/404/503 to
  readable Chinese, and schedules the existing directory refresh after a successful write.
  `alma.routines` now carries an isolated job's prompt; a main-mode job's payload still never
  leaves the worker. A failed save keeps the form and everything typed in it.
- Verified 2026-12-02 from this tree with mock hosts, fixtures and the live read-only smoke:
  - `orca plugin test plugin --json`: **159 tests passed**, none failed or skipped. Six are new
    and the list test was rewritten: one covers the list's enabled-first order and the per-job
    prompt (a main job reads `''`); one covers create's exact route, body and input refusals; one
    covers create passing Alma's own 400 text through; one covers update sending only changed
    fields and refusing a main-mode prompt; one covers update's 404/503/400 wording; one covers
    delete's exact DELETE and `removed:false`; and one covers the refresh after a successful
    write. `tsc --noEmit` (including `@types/node`) reported **zero errors**.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting **0.39.0**; the
    workbench entry loads its five files.
  - `node plugin/src/smoke/panel-init.mjs`: **all 32 startup checks passed**, with the routines
    check extended. It proves 新建例程 sends exactly
    `{name, scheduleType, schedule, prompt, enabled}`, the list and its heading count grow, a
    failed create keeps the name, prompt and schedule and says 新建例程失败, editing prefills and
    sends only `{id, name, schedule}`, a main routine's prompt is read-only and mentions Alma, and
    the first **删除** click sends nothing while the second deletes exactly one job.
  - The live browser smoke passed **all 28 checks** read-only, and its disposable workspace was
    archived. It opened the real **例行** list and compared **4** jobs (**3** enabled) with Alma's
    own `GET /api/cron/jobs`, including each job's prompt, then read the bridge calls back: no
    `alma.routine.toggle`, `.run`, `.create`, `.update` or `.delete` was sent, and no delete was
    armed.
  - A real API round trip used one disposable
    `orca-smoke-routine-2026-12-02-03af42`: create, read, edit the name, schedule and prompt, then
    a second prompt-only edit that left `timezone`, `timeoutSeconds` and `sourceThreadId` intact,
    then delete and a 404 read. The list returned to 4. All four real routines and their runs
    compared identical to a snapshot taken before the work.

### 0.38.0 — deleting a conversation and the recycle bin

- The thread menu now ends with **删除会话**. Deleting takes two clicks: the first only arms the
  item as **确认删除** and says the conversation moves to the recycle bin and can be restored; the
  second sends Alma's soft delete and returns the panel to a new chat in the same project with
  the unsent draft still in the composer. The receipt reads
  `已移到回收站，可在回收站恢复。`.
- A new **回收站** button in the rail footer lists Alma's deleted conversations with their title,
  message count, deletion time and expiry. **恢复** works in one click and removes the row;
  **永久删除** needs a second click and an explicit `永久删除后无法恢复。` warning. The dialog has
  its own loading, empty and failure-with-**重试** states, a refresh button, and leaves the
  composer's draft untouched while it opens and closes. Restoring a conversation whose project is
  archived says the directory still cannot show it.
- Four worker requests were added: `alma.thread.delete`, `alma.trash.list`,
  `alma.trash.restore` and `alma.trash.purge`. Each validates the id before calling Alma, maps
  404s and unreadable answers to the messages in [回收站](docs/reference.md#回收站-trash), and schedules the
  existing directory refresh after a successful delete, restore or purge.
- Verified 2026-12-02 from this tree with mock hosts, fixtures and the live read-only smoke:
  - `orca plugin test plugin --json`: **153 tests passed**, none failed or skipped. Four are
    new: one covers the exact delete route, its input refusal, its 404 wording and the directory
    refresh; one covers the trash list's mapping, malformed-row filtering and unreadable answers;
    one covers restore's POST, mapped thread, 404/409 wording and refresh; the last covers purge's
    exact DELETE and refresh. `tsc --noEmit` (including `@types/node`) reported **zero errors**.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting **0.38.0**; the
    workbench entry loads its five files.
  - `node plugin/src/smoke/panel-init.mjs`: **all 32 startup checks passed**, including the new
    trash check. It proves the first delete click sends nothing, the second sends exactly
    `alma.thread.delete {threadId}`, the view clears and keeps the draft, the dialog's loading
    state and three rows draw with the right counts and dates, one **恢复** click sends exactly
    one restore and reports the archived project, the first **永久删除** click sends nothing and
    shows the warning, the second purges exactly once, a failed read offers **重试**, the empty
    state appears, and the draft survives opening and closing the dialog.
  - The live browser smoke passed **all 28 checks** read-only, and its disposable workspace was
    archived. It opened the real **回收站** and compared **4** entries title by title and count by
    count (including their deletion and expiry timestamps) with Alma's own
    `GET /api/trash/threads`, refreshed the list, then read Alma again: no
    `alma.thread.delete`, `alma.trash.restore` or `alma.trash.purge` was sent, and all four rows
    and their timestamps were unchanged.

### 0.37.1 — the project directory follows Alma's own list

- The sidebar no longer asks Alma for archived workspaces. The catalog reads
  `GET /api/workspaces?includeHiddenTemporary=true&includeWorktrees=true` only, and defensively
  drops any row that still carries `archivedAt`, so projects deleted or archived in Alma stop
  piling up under **其他项目**.
- A session or temporary workspace (`isSession`, `isTemporary`) is folded into **其他项目** the
  same way a hidden one (`showInList:false`) already was; it is never drawn as a formal project.
- A thread whose `workspaceId` is not among the workspaces of the same load is dropped: it
  belongs to an archived or deleted project that Alma itself no longer lists. A thread with no
  workspace at all stays under **未分类**.
- **其他项目** is drawn only when one of its workspaces actually holds a thread, so empty session
  shells no longer add project rows. Formal projects still always appear (with `暂无会话` when
  empty), and a search filters both lists the same way.
- A selected thread that leaves the catalog is forgotten as well. When a catalog refresh no longer
  lists the open thread — archived or deleted in Alma, most often a selection restored from
  storage at startup — the panel returns to a new chat in that project, keeps the unsent draft
  under the project's new-chat key, and says the conversation is no longer visible in Alma rather
  than claiming it was deleted (an archive lands here too). A history read already in flight for
  that thread is discarded by the selection version instead of redrawing it.
- A thread opened from **message search** is exempt while the directory has never listed it.
  Alma's search reaches threads in archived workspaces that the catalog deliberately omits, so the
  panel marks such a selection as not coming from the directory: a later catalog push keeps the
  conversation on screen, and only that thread's own history read (a 404) forgets it. If a push
  lists it again it becomes an ordinary directory selection. New and branched threads keep the
  existing creation grace instead.
- Verified 2026-12-02 from this tree with mock hosts, fixtures and the live read-only smoke:
  - `orca plugin test plugin --json`: **149 tests passed**, none failed or skipped. Two are
    new: one proves an archived workspace never reaches the catalog and threads from archived or
    deleted projects are dropped while unclassified threads stay; the other proves hidden,
    session and temporary workspaces are marked extra while their threads keep a home.
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting 0.37.1.
  - `node plugin/src/smoke/panel-init.mjs`: **all 31 startup checks passed**. The navigation
    check pushes a catalog with two formal projects (one empty), an empty session shell, an
    archived workspace and one non-empty extra, then asserts only the formal rows draw, the
    archived and empty shells do not, **其他项目** contains only the non-empty extra, and searches
    for a formal or an extra thread narrow the two lists correctly. A second new check opens a
    thread, pushes a catalog without it, and asserts the chat returns to a new chat, the
    navigation drops it, the unsent draft survives and its history is not requested again; a
    startup page holds the restored thread's history read open, drops it from the catalog while
    that read is in flight, and asserts the late answer cannot redraw it. A third check opens a
    search hit the pushed catalog never listed, pushes a directory without it, and asserts the
    conversation stays drawn with its history, no **已不可见** feedback and exactly one history
    read.
  - The live browser smoke passed **all 27 checks** read-only, and its disposable workspace was
    archived. Against the live Alma the directory now has **5 formal projects** and no archived
    workspace; of 6 session workspaces, 3 hold a thread and are drawn under **其他项目**, and the
    3 empty ones are not drawn. 288 of 305 threads were dropped as belonging to archived
    projects; the 3 threads with no workspace stayed under **未分类**.

### 0.37.0 — posting to a swarm as the person

- An expanded swarm's detail now ends with **在蜂群发言**: a message box, an optional channel box
  (`#ops`, `ops` and `#Ops` all name the same channel) and a **发言** button. The first click only
  arms it — the button becomes **确认发言** and a preview shows the exact trimmed message and
  channel — and the second click sends. Every input and the button are disabled while the request
  is in flight. A successful post clears the draft and appends Alma's returned board row; a failed
  one keeps the draft and channel and shows the reason. A detail or roster refresh redraws the form
  without clearing the draft.
- The new `alma.swarm.post` request sends exactly `POST /api/herdr/swarm/post` with
  `{as:"you", id, text, channel?}`: speaking as the person, the swarm's own id, and the message.
  Nothing else is sent, and the worker builds no add, kill, end, model, title, plan or channel
  route. Text is required and capped at 4000 characters after trimming its edges (inner spacing is
  kept); the channel is optional, at most 64 characters, and loses its leading `#`. An empty,
  oversized or ill-formed id, empty or over-long text, and a non-string, blank (`#`) or over-long
  channel are refused before any request leaves the worker.
- Alma's reply is mapped with the same board-row mapper as the detail read. A 400 reads
  `发言内容不能为空`, a 404 with `no_channel` reads `蜂群没有这个频道`, any other 404 reads
  `蜂群不存在或已被结束`, a 502 reads `Herdr 离线，无法在蜂群发言`, and a reply without a usable
  post reads `Alma 返回的蜂群发言无法读取`.
- **Boundaries:** a posted message is visible to every member of the swarm, an `@member` in the
  text wakes that member, and the message is a real write to Alma's shared board that cannot be
  undone from this panel. The panel never posts on its own; only the second click sends one.
- Verified 2026-12-02 from this tree with mock hosts, fixtures and the live read-only smoke:
  - `orca plugin test plugin --json`: **147 tests passed**, none failed or skipped. Three are
    new: one POST with the exact contract body (`as`, normalized id/text/channel), no extra fields
    and the returned-row mapping; empty, too-long, invalid-id and invalid-channel refusals that
    never reach fetch; and 400/404 `no_channel`/404 `not_found`/502 plus unreadable bodies.
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting 0.37.0.
  - `node plugin/src/smoke/panel-init.mjs`: **all 28 startup checks passed**. The new check
    expands a mock swarm, reads the visibility/@-wake hint, refuses empty text locally, fills a
    draft and channel and proves the first click only previews (`确认发言`) and sends nothing,
    holds the request open to see every input and the button disabled (`发送中…`), then asserts the
    exact `{swarmId, text, channel}` body, the appended row and the cleared draft. A failing post
    keeps its draft and channel and shows the reason, a detail refresh keeps that draft, and no
    swarm route other than the roster, detail read and the two posts is sent.
  - The live browser smoke passed **all 27 checks** read-only, and its disposable workspace was
    archived. Its swarm step still reads the real roster; when a swarm exists it now expands one
    only to assert the posting input and button exist, collapses it before the screenshot, and
    asserts no `alma.swarm.post` was sent. This machine has no swarm, so the run exercised the
    empty state.

### 0.36.1 — the memory dialog reports the embedding model

- The **记忆** dialog now shows, right under the search box, which embedding model Alma uses
  for memory search and writes. It reads `GET /api/memories/embedding-model` through the new
  read-only `alma.memory.embedding` request and draws one of four lines: `语义检索由 <model> 提供`
  when Alma names a model, `Alma 未配置嵌入模型，语义检索不可用` when the model is `null`,
  `正在读取嵌入模型状态…` while the read is in flight, and `无法读取嵌入模型状态：…` with a
  **重试** button when the read fails.
- The worker only GETs. A non-empty string model is returned trimmed, `null` or a missing
  `model` is returned as `null`, and any other shape is an error. A 404 reads
  `这个 Alma 版本不支持读取嵌入模型状态`, a 503 reads `Alma 的记忆服务还没有就绪`, and an
  unreadable body reads `Alma 返回的嵌入模型状态无法读取`.
- The status read starts alongside the list when the dialog opens and on **刷新**, and never
  blocks the list. It changes nothing about search: the box stays enabled, Enter sends exactly
  the trimmed query and limit it sent before, and no search is ever run implicitly.
- Verified 2026-12-02 from this tree with mock hosts, fixtures and one read-only live GET:
  - `orca plugin test plugin --json`: **144 tests passed**, none failed or skipped. Two are
    new: one GET returning a trimmed model with `null`, a missing `model` and a blank string all
    reading as `null`; and an unreadable `model`, an unreadable body, a 404 and a 503 each
    reading their own message.
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting 0.36.1.
  - `node plugin/src/smoke/panel-init.mjs`: **all 27 startup checks passed**. The memory check
    now also asserts the `null` status text is visible while the search box stays enabled, then
    switches the shim to a model (`语义检索由 … 提供`), forces a failed read (visible text plus a
    **重试** that recovers), and re-runs a search to prove it still sends exactly
    `{query, limit}`. The memory write assertions ignore the new status read.
  - The live browser smoke's memory step reads the real
    `/api/memories/embedding-model` and asserts the panel's `alma.memory.embedding` result and
    drawn status line match it — `null` on this machine, so
    `Alma 未配置嵌入模型，语义检索不可用`. All 27 live checks passed read-only; the disposable
    workspace was archived.

### 0.36.0 — reading one swarm's members and board messages

- A swarm row in **编排 → 蜂群** now expands in place, read-only. It loads
  `GET /api/herdr/swarm?id=<swarmId>` through the new `alma.swarm.detail` request on the first
  click and draws the member roster — name, role, state, agent/model, current activity, unread
  count and brief — followed by the newest board messages with their `@author`, time, text and
  channel. A second click collapses the row; **刷新** re-reads only that swarm, and the dialog's
  refresh re-reads the roster and every expanded detail.
- The worker validates the id against Alma's own id shape before building the query, then maps
  members in Alma's order and posts in ascending `seq` order, keeping at most the newest 50 and
  dropping any post without both an author and text. `swarm:null` is an empty state
  (`这个蜂群已经不存在了。`); a 404 reads `蜂群不存在或已被结束`, a 502 reads
  `Herdr 离线，无法读取蜂群详情`, and a body without a usable swarm reads
  `Alma 返回的蜂群详情无法读取`. The panel keeps the error visible with **重试**.
- The detail is cached per swarm id, so switching or expanding a second row can never show the
  first row's members or messages. Details are loaded on demand, not by the four-second poll.
- **No swarm is ever written**: the panel sends only `alma.swarms` and `alma.swarm.detail`, both
  GETs. There is no add, post, end, kill, model, title or plan control, and the worker builds no
  mutating `/api/herdr/swarm/...` route.
- Verified 2026-12-02 from this tree with mock hosts and fixtures only:
  - `orca plugin test plugin --json`: **142 tests passed**, none failed or skipped. Three are
    new: one GET from a valid id with member-order mapping, ascending `seq`, the newest 50 and
    dropped bad rows; `swarm:null` plus 404, 502 and unreadable bodies; and invalid ids refused
    before any request.
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting 0.36.0.
  - `node plugin/src/smoke/panel-init.mjs`: **all 27 startup checks passed**. The new check
    expands both mock swarms, reads the lead member's role, state, agent/model, activity, unread
    and brief, checks the post authors, channel, text and time, refreshes one detail, switches
    between swarms without either row showing the other's data, shows the empty state, a visible
    failed read and its retry, and the offline badge — while the only swarm routes requested are
    the roster and the detail read.
  - The live browser smoke's swarm step asserts the collapsed row and refresh control exist,
    reads no detail, and still proves no mutating swarm route is sent. All 27 live checks passed
    read-only; this machine has no swarm to expand. The herdr screen comparison now re-reads the
    pane and compares exactly only when the screen stayed still, so an agent actively rewriting
    its screen is reported instead of failing the run. The disposable workspace was archived.

### 0.35.0 — remembering one real command as a project rule

- An approval card now gives the person two actions on an eligible request: **记住此命令** saves
  the exact command as a rule for the request's own project, and **记住并允许这一次** saves it and
  allows only this request once. Both are two clicks. The first click reveals the full command and
  a note that remembering alone does not decide the current request; nothing is sent until the
  second click. A failed save keeps the card and the request exactly as they were. Remembering
  alone never posts a decision; the combined action posts exactly one `allow_once` from the worker,
  after its own confirmation, never from the panel.
- A stored command is created only from a request that is still in Alma's own pending list
  (`GET /api/handoff/tool-approvals`), with a matching `requestId`. It must be a local-origin
  `source: bash` request of `type: warning` with an explicit `riskLevel: medium`,
  `metadata.mightModifyFiles: false`, and a verified project thread. High-risk, write-classified,
  ACP/script, external-origin and forged/stale/already-settled requests are refused. The command
  must be non-empty, at most 2000 characters and free of newline, NUL, other control characters and
  DEL; it is never parsed, prefixed, regex-matched or normalized.
- Rules remain stored under `alma.approval.rules.v3` as
  `services[normalized service].projects[workspaceId]` and are still scoped to the Alma service and
  project. A stored command records the directory it was created in for display only: matching is
  byte-for-byte on the command text, so a moved project path disables catalog/directory rules but
  does not affect stored commands. The rules tab lists each one as **记住的命令** with its full
  command, `保存目录 …（仅展示）`, and the note that only identical text is matched; **撤销** and
  **清除** remove them like any other rule. The coverage note counts remembered commands and says
  they match **逐字节**.
- The worker exposes `alma.approval.rule.remember` (`{requestId, approveRequest?, service?}`). Its
  input carries no project or workspace: the project is derived from the pending request's own
  thread, so a card cannot name another project. A malformed id, a missing row, an ineligible
  request or a bad command writes nothing. `approveRequest: true` re-checks the current service and
  posts only `{action: 'allow_once'}`; a conflict counts as already settled, and any other failure
  returns `approved: false` plus the saved rules and an error, leaving the card.
- A remembered command auto-approves the same text in every thread of its project on that service,
  including `thread-send` subagent threads, through the same verification path as a catalog rule.
  Another project, another Alma service, a different command (even one extra space), a high-risk or
  write request, and an external origin never match. Revoking or clearing a rule returns that text
  to manual approval immediately. The whole policy is re-read before answering, so a revoke,
  disable, clear or address switch that races a request wins.
- Verified 2026-12-02 from this tree with local sources, mock hosts and fixtures only:
  - `orca plugin test plugin --json`: **139 tests passed**, none failed or skipped. Ten are new:
    a real pending row saved with no approval and the exact body; remember-and-allow sending
    exactly one `allow_once`; forged/unknown/malformed ids writing nothing; high-risk, write,
    external-origin and non-bash refusals; empty/whitespace-only, multi-line, control-character
    and over-long commands; cross-thread auto-approval; another project or service not matching;
    revoke returning the text to manual; a moved project path invalidating directory rules but not a
    stored command; and a tampered store keeping only well-formed command rows without deriving
    any command.
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting 0.35.0.
  - `node plugin/src/smoke/panel-init.mjs`: **all 26 startup checks passed**. The new check proves
    the button is visible, the first click only reveals `/usr/bin/touch x` and sends nothing, the
    second sends exactly `{requestId}` with no `approveRequest`, the card and its pending feedback
    stay, the separate **记住并允许这一次** action confirms first, then sends
    `{requestId, approveRequest: true}`, removes the card and names the command — while no
    `alma.approval.respond` is ever posted. The rules check also lists a stored command with its
    full text, **记住的命令**, **自动覆盖** and the exact-text note, and revokes it by id.
  - The live browser smoke gained a step that pushes a synthetic in-page `alma.approval.show`
    through the local harness, asserts **记住此命令** is visible, and never clicks or approves
    anything. All 27 live checks passed read-only, and the disposable workspace was archived. No
    real pending approval was touched; every allow receipt here is simulated.

### 0.34.0 — editing a board card's title and body

- Every card now offers **编辑**. It opens an inline form prefilled with the card's title and body
  and saves with `PATCH /api/boards/cards/:id` through the new `alma.board.edit` request. The
  request carries only the fields the person actually changed — never `column`, `index`,
  `workspace`, `cwd`, `agent` or an attach field, because a column change can start the card.
  Moving a card stays the column picker's own separate write.
- The worker trims the title, requires it to be non-empty and limits it to 200 characters; it
  trims the body, allows it to be empty (which clears the card's body) and limits it to 20000. An
  update with neither field reads `没有要保存的更改`; a non-text field reads
  `卡片标题必须是文本` / `卡片内容必须是文本`. Alma's card is mapped back exactly as a move's card
  is, so the panel can replace its cached copy.
- A 404 reads `卡片不存在或已被删除`; a 400 keeps Alma's own explanation, or reads
  `Alma 认为这个更改无效` when Alma sent none; a 200 with an error object shows Alma's message (or
  `Alma 无法保存这张卡片`); an answer without a usable card reads
  `Alma 返回的看板卡片无法读取`.
- The form closes the send form when it opens, and opening a send form closes it, so a card never
  shows two inline forms. Only one edit form is open at a time; opening another card's replaces it
  and drops the first draft. **取消** discards the draft without a request. Collapsing a board keeps
  an unsaved edit draft and reopening its cached cards draws the form again; closing the dialog
  drops it. An unchanged form is refused in the panel (`没有要保存的更改`) and an empty title reads
  `先写下卡片标题`, so neither leaves the panel. While saving, the form's fields and every card
  action are disabled; a failed save keeps the form and what was typed and shows why. A successful
  save replaces the cached card, shows `已保存「…」` and reloads the boards for fresh counts. Editing
  works on a card with an agent but no chat: it never needs a live chat.
- Verified 2026-12-02 from this tree with local sources, mock hosts and fixtures only:
  - `orca plugin test plugin --json`: **129 tests passed**, none failed or skipped. Two are new:
    only-title, only-body, both and a cleared body send exactly those fields (the body never
    contains a column or agent) and map Alma's card; and the missing id, empty update, empty or
    long title, long body, non-text fields, 404, both kinds of 400, an error-object refusal and an
    unreadable answer.
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin check plugin --json`: valid, no errors or warnings, reporting 0.34.0.
  - `node plugin/src/smoke/panel-init.mjs`: **all 25 startup checks passed**. The board check opens
    **编辑** on the agent card while it still has no live chat (it prefills and cancels without a
    request); after **发送** gives that card a chat, its form prefills the current title and body;
    opening another card's form leaves exactly one form and prefills the other card; **取消** sends
    nothing and reopens from the card; an unchanged save is refused locally; a title-only save sends
    exactly `{cardId:'c2', title:'写文档（修订）'}` (no body), redraws the cached card, closes the
    form and reloads the board counts; a refused save keeps the form and the typed title and shows
    Alma's reason; and an unsaved draft survives collapsing and reopening the board before it is
    cancelled.
  - The live browser smoke (`run.mjs`) was not run against a real Alma. Its board step now only
    asserts that every drawn card has a visible **编辑** button; it never opens the form and never
    submits an edit. No real board was written to, and no card was edited, moved, started, sent to
    or deleted outside the mock fixtures.

### 0.33.0 — typing keys and running a line from a chat's screen

- A chat's screen dialog now has a key row: `Enter`, `Esc`, `Tab`, `↑`, `↓`, `←`, `→` and
  `Ctrl-C`. It posts `POST /api/herdr/rpc` with `{method:'pane.send_keys', params:{pane_id,
  keys:[…]}}` through the new `alma.herdr.keys`. The worker trims and lowercases each name and
  accepts only herdr's fixed list (`enter`, `esc`, `tab`, `up`, `down`, `left`, `right`, `space`,
  `backspace`, `ctrl+c`), at most four per request; an unknown name, an empty list or more than
  four is refused before any request is made. Only `pane.send_keys` is ever sent.
- Each key button asks twice: the first click arms it (`确认 Enter`, red), and a second click
  within five seconds sends it. After a send the dialog shows a brief `已向「…」发送 …` and
  re-reads the screen. A failed send is reported and never retried.
- A bare shell — a pane whose roster entry has no agent — also gets a command box, through
  `alma.herdr.run`. The worker proves on the spot from `GET /api/herdr/workspaces` that the pane
  exists and has no agent; a pane with an agent is refused with
  `这个终端正在运行 agent，不能用「运行命令」；请用「发送任务」` and nothing is sent. A missing
  pane reads `终端会话不存在，请刷新后重试`; the command is trimmed, must be non-empty and at
  most 2000 characters. It types the line with `pane.send_text`, waits 150 ms, then sends
  `pane.send_keys` `['enter']` — the same pause Alma's own CLI uses. When typing the text fails,
  Enter is not pressed. The form says the line runs in this terminal and cannot be undone, and
  **运行命令** is armed by a first click (`确认运行`).
- Keys and 运行命令 are real terminal input: they reach the agent's own process, Ctrl-C
  interrupts it, and nothing undoes it. They are local, manual actions only — never scheduled,
  auto-clicked or replayed — and neither a unit test nor a smoke run ever sends a key or command
  to a real pane.
- Errors are never treated as success: a 502 on a key reads `Herdr 离线，无法发送按键`; a 502
  while proving a bare shell reads `Herdr 离线，无法确认这个终端会话`; a 502 on a run reads
  `Herdr 离线，无法在这台终端运行命令`; `pane_not_found` reads
  `终端会话不存在，请刷新后重试`; `bad_request` shows Alma's message (or
  `Alma 认为这个请求无效`); and an answer without `result.ok:true` reads
  `Alma 返回的按键结果无法读取` / `Alma 返回的命令结果无法读取`.
- Verified 2026-12-02 from this tree with local sources, mock hosts and fixtures only:
  - `orca plugin test plugin --json`: **127 tests passed**, none failed or skipped. Five are
    new: the allow-list (mixed case and spaces normalized, all names accepted, an empty/non-array/
    over-four/unknown/empty/non-string key refused without any request), key error mapping (502,
    `pane_not_found`, `bad_request` with and without a message, a result without `ok:true`), a
    bare-shell run (roster proof, exact `pane.send_text` then `pane.send_keys` `['enter']`, the
    150 ms pause), run refusals (an agent chat, a missing pane, empty and over-long text, with no
    request sent) and run error mapping (offline roster and RPC, an unreadable roster,
    `pane_not_found`, `bad_request`, a failed `send_text` that never presses Enter, a failed
    Enter that is not retried).
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin validate plugin --json` and `orca plugin check plugin --json`: valid, no errors
    or warnings, reporting 0.33.0.
  - `node plugin/src/smoke/panel-init.mjs`: **all 25 startup checks passed**. The herdr check
    sees all eight key buttons, clicks Ctrl-C once to see `确认 Ctrl-C` with no request, clicks it
    again to send exactly `{paneId:'hc:t1', keys:['ctrl+c']}` and re-read the screen; on a bare
    shell it sees the command box, refuses an empty command, fills `echo hi`, arms `确认运行`,
    then sends exactly `{paneId:'hc:t3', text:'echo hi'}`; on an agent chat the command box is
    hidden. The live browser smoke (`run.mjs`) was not run against a real Alma; its herdr step
    now only asserts that the key row has eight buttons and that the command box is shown or
    hidden where it belongs. It never clicks a key and never runs a command.



- **跟随** and **新建会话** now carry an Alma `thread_id`, chosen explicitly by the person. The
  panel reads the eligible conversations with the new `alma.herdr.followTargets`: the personal
  agent's main thread from `GET /api/personal`, the recent run threads from
  `GET /api/personal/runs?limit=20`, and `GET /api/threads?ids=` to confirm each run's
  `metadata.personalRun` is parented to that main thread (an absent parent defaults to it). This
  mirrors Alma's own `followerOf`, so past threads, other agents' threads and runs parented
  elsewhere are never offered. A 503 from `/api/personal` reads
  `Alma 的个人助手还没有就绪，暂时无法跟随终端会话`; a response without a usable main thread
  id yields an empty list. A failed run or row read keeps the main thread and falls back to its
  title, and a failed list leaves the select empty with the reason under it.
- The follow form has no preselected conversation. Choosing one, writing the task and pressing
  **跟随** posts `POST /api/herdr/follow` with exactly `{pane, task, thread_id}`. **取消跟随**
  posts only `{pane, stop:true}`, even if a stale task or thread is still in the form. The worker
  refuses an empty task (`先写下这个会话在做什么、什么算完成`), a missing conversation
  (`先选择一个可跟随的 Alma 会话`), an invalid id (`Alma 会话 ID 无效`) and maps Alma's
  `missing_thread` / `not_followed` refusals to Chinese explanations.
- **新建会话** defaults to `不跟随`; choosing a conversation sends `thread_id` with
  `POST /api/herdr/task` and reports `followed` or `notFollowed`. Alma returns
  `notFollowed: missing_thread` even when no thread was offered, so a launch that never asked to
  follow stays quiet instead of showing a false refusal.
- A screen opened from a board card starts from the herdr roster's `followed` flag, because the
  board card's chat object does not carry one. If the roster is still loading, the dialog reads
  it before deciding, and the follow target list is loaded lazily the first time the follow form
  is actually shown (including after 取消跟随), so the select is never an empty dead end.
- The boundary is unchanged: following hands the chat to Alma's personal agent and stops with
  the pane alone. The plugin does not create or alter Alma threads, does not choose a past or
  unrelated thread, and does not approve anything as part of following.
- Verified 2026-12-02 from this tree with local sources, mock hosts and fixtures only:
  - `orca plugin test . --json`: **122 tests passed**, none failed or skipped. Three are new:
    the follow-target list (main thread, explicit and default-parent runs, an ineligible run, a
    missing row, a duplicate and bare metadata; query order asserted), its degraded paths (no
    personal thread, 503, unreadable runs and rows, invalid id), and a launch that offers a
    thread (request body, `followed`, and both refusal codes, plus the no-thread launch that
    ignores Alma's `missing_thread`). The follow test now asserts
    `{pane:'hc:t1', task:'等它跑完测试', thread_id:'personal'}` and that stop sends
    `{pane:'hc:t1', stop:true}` even with stale task/thread values; error coverage adds missing
    task/thread, a long task, an invalid id, 502, `missing_thread`, `not_followed`,
    `pane_not_found`, a silent code and an unreadable result.
  - TypeScript (`tsc --noEmit`, including `@types/node`): zero errors.
  - `orca plugin validate . --json` and `orca plugin check . --json`: valid, no errors or
    warnings, reporting 0.32.1.
  - `node plugin/src/smoke/panel-init.mjs`: **all 25 startup checks passed**. The herdr check
    reads the follow targets exactly once, sees `不跟随 / 个人助手 · Smoke 助手 /
    后台运行 · 后台写文档` on the launch select and a required
    `选择一个可跟随的 Alma 会话` placeholder plus both targets on the follow select, proves an
    empty thread is refused before selecting one, then launches and follows with the chosen ids
    and proves unfollow sends neither task nor thread. The boards check opens a card whose roster
    row is `followed:true` and requires **取消跟随** with the follow form hidden.
  - The live browser smoke passed all 26 checks read-only. It opened a real chat's screen, read
    the follow-target list exactly once for the shown form, and compared the screen with Alma.
    It did not launch, follow, unfollow or close anything, and it archived its own disposable
    workspace afterwards. No real approval was sent and no live probe was run. The eligibility
    rules were read from the installed Alma 0.4.1333 `server.mjs`; every request above beyond the
    read-only smoke ran against mocked `fetch`/WebSocket/host fixtures.

### 0.32.0 — project-level approval rules

- The project dialog has a fifth tab, **批准规则**. It enables, lists, adds and revokes the
  plugin's own rules for the current Alma project. The switch is off by default; rules are
  persisted under the plugin's `storage` keyed by the normalized Alma service address, Alma's
  `workspaceId` **and** the project's verified absolute directory, so a new thread, a subagent
  thread or a `thread-send` turn in the same project on the same service reuses them, another
  project never does, and the same project id on another Alma instance never inherits them. A
  legacy `v1` (workspace id only) or `v2` (no path) store is ignored and never auto-enables.
- The catalog contains two fixed, read-only commands whose operand is the project's absolute
  path: `/bin/ls -la '<path>'` and `/bin/pwd && /bin/ls -la '<path>'`. The path comes from
  Alma's workspace row, must be canonical and absolute, and is POSIX single-quote escaped. The
  panel displays and copies the exact command for use in a thread. Nothing that depends on the
  working directory, no arbitrary prefix/suffix, glob, script, write or network command is
  offered; git is never offered because it may execute repo-configured hooks or helpers. The
  worker matches the request's `metadata.command` by exact string equality — no prefix, regex,
  normalization or shell parsing — after proving the project from the request thread's
  `workspaceId` with `/api/threads?ids=` and re-reading the request from Alma's own pending list.
- The request must be positively verified before it can be answered: `source: bash`, `type:
  warning`, an explicit `riskLevel: medium`, `mightModifyFiles: false`, and a local origin
  (absent, or `thread-send` from `alma thread send` / `spawn`). These are the values Alma's real
  analysis branch returns for the absolute-path reads when no tool model is configured. A missing
  value, `safe`/`low`, `high`/`danger`, a write-classified request, an unknown/external origin, a
  forged/stale frame or a non-`warning` type stays manual.
- Rules bind the directory Alma reported when they were created. If Alma later reports a different
  path for the project, the rule is shown as **路径已变化**, matches nothing, and must be re-added;
  re-adding the operation refreshes the stored path. The panel separates **会被自动覆盖** from
  **仍然需要人工处理** so the person can see which routine request will be answered and which will
  still ask.
- A match answers exactly one `allow_once`; the feature never posts `allow_always`, never writes
  an Alma grant, never changes Alma settings and never extends Alma's permissions. The policy and
  Alma's workspace path are re-read immediately before answering, so a revoke, disable, clear, path
  change or Alma address switch that races the request wins and leaves it to the person.
- Pending lists, dedupe sets and retry counts are keyed by service + request. Switching the Alma
  address closes the old sockets, clears that state, posts empty approval/question lists, and
  refuses to send the original service's callback to the new one. Rule writes carry the service
  they were loaded from; a write naming the old address is refused.
- The tab explains the service, project and verified directory before enabling, and separates
  **会被自动覆盖** from **仍然需要人工处理**. Active rules show the full command with a **复制**
  button, the bound directory, and a **路径已变化** warning with **更新路径** when Alma reports a
  different directory. The catalog shows the same copyable commands. Writes broadcast
  `alma.approval.rules.changed` for the current service only; the panel ignores a state belonging to
  another service. An auto-approval posts `alma.approval.auto` so the card leaves and the exact
  command is named in the feedback line.
- Verified 2026-12-02 from this tree: 119 plugin tests passed, seventeen of them about project
  approval rules. They cover default-off CRUD and catalog/path validation; a project without an
  absolute path; two in-project dev threads and `thread-send`; a panel save → a real-format
  approval frame → one `allow_once` receipt flow, with the pending request and the receipt
  simulated by the mock host and fake `fetch`/WebSocket; cross-project isolation, prefix/suffix,
  unquoted and other-directory commands, and no-workspace fallbacks; a project whose switch is
  off; disable/remove/clear revocation; reconnect snapshot and duplicate frames; missing
  thread/command/risk/non-write flag, `safe`/`low`, `danger`/high, non-bash and unknown/external
  origins; a tampered store with non-canonical paths; a legacy `v1`/`v2` store ignored; a moved
  project path invalidating its rules until re-added; a path containing `'`, `$`, backticks, `;`,
  `&` and spaces quoted as one operand (a trailing space preserved, a control character refused);
  and two Alma services with the same project id sharing neither rules nor callbacks.
  TypeScript reported zero errors. `orca plugin validate` and `orca plugin check` were valid with
  no errors or warnings, reporting 0.32.0. All twenty-five startup checks passed, including the
  rules panel: the service+project+path scope note, the two fixed absolute-path commands with
  copy buttons, covered/manual separation, add/enable/revoke carrying the service, a
  foreign-service broadcast ignored, and auto-approval feedback naming the command. Nine isolated
  mock checks exercised the smoke's archive cleanup: only this run's own
  `orca-smoke-<date>-<run>` name and matching `/tmp` folder may be archived, anything else is
  refused, an already-archived row and the read-back are handled, and one run archives once even
  when `finally` and a signal both ask. The contract was also observed against the installed Alma
  (0.4.1333). A development thread requested an absolute directory listing (shown here with the
  example path `/bin/ls -la '/example/project'`). Alma reported `source: bash`, `type: warning`,
  `riskLevel: medium`, `mightModifyFiles: false`, `metadata.source: thread-send`, `isSubagent: false`
  and `basis: unchecked`. The payload omitted the working directory. The probe ended with a denial.
  Automated allow receipts were verified using simulated pending requests. The separate live
  browser smoke passed all 26 checks, and the test workspace was confirmed archived and absent
  from the default workspace list.

### 0.31.0 — following a chat with Alma's personal agent

- A chat with an agent now offers **跟随**: write what it is doing and what counts as done, then
  press **跟随**. It posts `POST /api/herdr/follow` with `{pane, task}` through the new
  `alma.herdr.follow`. The request carries only the pane and the task, no `thread_id`, so it asks
  Alma's personal agent to watch that chat; the worker reads only `followed` and does not promise
  that Alma reports back, or where. While it watches, the dialog shows **取消跟随** instead of the
  form; that posts `{pane, stop:true}` and only stops the watching, leaving the chat open. A chat
  the roster already marks `跟随中` opens with **取消跟随**.
- An empty task is refused in the panel (`先写下这个会话在做什么、什么算完成`), and the text is
  trimmed (20000 characters at most). The worker reads a 502 as
  `Herdr 离线，无法跟随这个会话`, shows Alma's own refusal when it sends one, and reads an answer
  without `ok:true` as `Alma 返回的跟随结果无法读取`.
- **Correction in 0.32.1**: omitting `thread_id` does not work against Alma 0.4.1333 — its
  `/api/herdr/follow` requires the id and only follows a thread its `followerOf` resolves to the
  personal agent's main thread, so this release's request was refused with `missing_thread` and
  no chat was actually followed. 0.32.1 adds the explicit conversation selection and sends the
  id; the rest of this section remains the historical 0.31.0 description.
- Verified 2026-12-02 from this tree: 102 plugin tests passed (two new: the trimmed task and the
  followed flag, and stopping with the pane alone; and the missing pane/task, long words, offline
  502, Alma's refusal with and without a message, and an unreadable answer). TypeScript reported
  zero errors. `orca plugin check` was valid with no errors or warnings. All twenty-four startup
  checks passed; the herdr check now refuses empty work, follows with trimmed text, proves the
  unfollow button replaces the form, then unfollows and proves the form returns; a bare shell keeps
  the form hidden. The live browser smoke run passed all 26 checks without following anything: it
  asserts the follow controls match the chat's `跟随中` state and never clicks them.

### 0.30.0 — deleting a board card

- Every card now offers **删除**, armed by a first click and carried out by a second one within
  five seconds. It sends `DELETE /api/boards/cards/:id` through the new `alma.board.remove`
  request. The card leaves its column at once and the boards reload for fresh counts. Alma keeps
  the card's chat open, so deleting never touches herdr; closing that chat is still the screen's
  own **关闭会话**.
- The worker trims and requires the card id (`卡片 ID 不能为空`), reads a deleted card as
  `卡片不存在或已被删除`, shows Alma's own refusal when it sends one (`Alma 无法删除这张卡片`
  otherwise), and reads an answer without `ok:true` as `Alma 返回的删除结果无法读取`.
- Verified 2026-12-02 from this tree: 100 plugin tests passed (two new: the trimmed id and the
  removed card; and the missing id, deleted card, refusal and unreadable answer). TypeScript
  reported zero errors. `orca plugin check` was valid with no errors or warnings. All twenty-four
  startup checks passed; the board check now arms and deletes a card after reopening the cached
  board and proves it left its column. The live browser smoke run passed all 26 checks without
  deleting anything: this machine has no boards, and the run asserts no board write was sent.

### 0.29.0 — sending a card more work

- Every card now offers **发送**: type the next piece of work and press **发送**. It posts
  `POST /api/boards/cards/:id/send` with `{text}` through the new `alma.board.send` request. A
  card whose chat is live hands the text to that chat and returns to `进行`; a card with no live
  chat has the text appended to its body and is started again, which spends that agent's own
  quota — the form says so. Empty work is refused in the panel, and the text is trimmed (20000
  characters at most).
- Alma answers with the card and, when it had to restart the card and could not, a reason. That
  reason stays in the form with the typed text so nothing is lost, while the card's new column is
  drawn behind it. The worker reads a 502 as `Herdr 离线，无法把任务交给这张卡片`, a deleted card as
  `卡片不存在或已被删除`, and an unreadable answer as `Alma 返回的看板卡片无法读取`.
- Verified 2026-12-02 from this tree: 98 plugin tests passed (two new: the trimmed text with both
  a live and a restarted card plus Alma's error; and the missing card/text, long work, deleted
  card, offline 502, refusal and unreadable answer). TypeScript reported zero errors.
  `orca plugin check` was valid with no errors or warnings. All twenty-four startup checks
  passed; the board check now refuses empty work locally, sends one piece of trimmed work, and
  proves it reached the worker, the card returned to In progress and the form closed. The live
  browser smoke run passed all 26 checks without sending anything: this machine has no boards,
  and the run asserts no board write was sent.

### 0.28.0 — closing a chat from its screen

- Every chat screen, with or without an agent, now ends with **关闭会话**. The first click arms it
  for five seconds (the button reads **确认关闭**), the second ends the chat. It posts
  `POST /api/herdr/close` with `{pane}` through the new `alma.herdr.close` request. Closing ends
  whatever that chat is doing; when Alma opened the workspace for it and no other chat is left,
  the workspace closes too, and the confirmation says which of the two happened. Either way the
  dialog closes and the roster reloads without the chat. The button is disabled while the screen
  is sending, answering or already closing, and an armed click goes away after five seconds.
- The worker trims and requires the pane (`终端会话 ID 不能为空`), maps Alma's
  `{pane_id, closed_workspace, workspace, kept}` back into
  `{paneId, closedWorkspace, workspace, kept}`, and reads a 502 as
  `Herdr 离线，无法关闭这个会话`. Alma's own refusal message is shown when it sends one, and
  `Alma 无法关闭这个会话` otherwise.
- Verified 2026-12-02 from this tree: 96 plugin tests passed (two new: the trimmed pane and both
  a closed and a kept workspace; and the missing pane, offline 502, Alma's refusal and a refusal
  with no message). TypeScript reported zero errors. `orca plugin check` was valid with no errors
  or warnings. All twenty-four startup checks passed; the herdr check now closes the bare-shell
  chat with two clicks, proves the first click sends nothing and the second closes `hc:t3`, and
  that the chat leaves both the roster and the shim. The live browser smoke run passed all 26
  checks without closing anything: it checks that the close button is offered in both an agent
  chat and a bare shell and asserts no close route was sent.

### 0.27.0 — adding a card to a board

- An expanded board now ends with **＋ 加卡片**. A title and an optional description are posted as
  `POST /api/boards/:id/cards` with `{title, body?, column:'todo'}` through the new
  `alma.board.add` request; an empty title is refused in the panel, the new card is drawn in To do
  at once, and the boards reload for fresh counts. Adding itself starts no agent because the card
  lands in To do; Alma's board may still dispatch a To do card on its own later.
- The worker trims the title (200 characters at most) and the description (20000 at most), drops
  an empty description rather than sending it, and maps Alma's answer back into the card the panel
  draws. A deleted board reads `看板不存在或已被删除`, an unreadable answer reads
  `Alma 返回的看板卡片无法读取`, and a long title or description is refused before it leaves the
  panel. Editing, sending to and deleting a card still belong to Alma.
- Verified 2026-12-02 from this tree: 94 plugin tests passed (two new: the trimmed title and
  description, the dropped empty description and mapped card; and the missing board/title, long
  title and description, deleted board and unreadable answer). TypeScript reported zero errors.
  `orca plugin check` was valid with no errors or warnings. All twenty-four startup checks
  passed; the board check now refuses an empty title locally, adds one card, proves the body and
  title reach the worker and the card is drawn in To do, and still proves the cached collapse.
  The live browser smoke run passed all 26 checks without writing to a board: this machine has no
  boards, and the run asserts no move, start or add was sent.

### 0.26.0 — answering a choice on a chat's screen

- The **查看** dialog for a chat with an agent now carries an answer row: type the option number
  from the screen, an optional note, then **回答**; **提交** presses Enter on the highlighted
  choice. The form posts `POST /api/herdr/answer` with `{pane, option?, text?, submit}` through
  the new `alma.herdr.answer` request. After an answer the inputs clear, the screen and the
  roster reload, and any next choice Alma reports is listed under the form.
- Alma parses the screen itself. When nothing is waiting its own message (for example
  `no choice is waiting on hc:t9's screen`) is shown instead of typing a stray key, and a number
  the screen does not offer comes back with Alma's reason. The worker requires a pane and at
  least one of an option, words or 提交 (`先选一个选项编号，或直接提交`), accepts only whole numbers
  from 1 to 20 (`选项编号看起来不对`), and reads a 502 as `Herdr 离线，无法回答这个会话`. The
  option numbers and wording remain the screen's own; nothing is guessed or re-typed.
- Verified 2026-12-02 from this tree: 92 plugin tests passed (two new: the option/text body,
  trimmed answer and mapped next prompt; and the submit body plus the missing answer, bad
  numbers, offline 502, no-prompt message and refused number). TypeScript reported zero errors.
  `orca plugin check` was valid with no errors or warnings. All twenty-four startup checks
  passed; the herdr check now answers one choice with an option and note, proves the next prompt
  is drawn and the screen reloads, then sends 提交 alone and proves the form clears. The live
  browser smoke run passed all 26 checks without answering anything: it checks that an agent
  chat is offered the answer form (and a bare shell is not) and asserts no answer route was sent.

### 0.25.0 — moving and starting board cards

- A card in **看板** now carries a column picker and, while it is still `todo` or `doing`, a
  **运行** button. Picking another column patches `/api/boards/cards/:id` with `{column}` through
  the new `alma.board.move` request; **运行** takes two clicks — the first arms the card for five
  seconds, the second posts `/api/boards/cards/:id/run` through `alma.board.run`. A started card
  redraws with its new chat status, and the boards reload for fresh counts.
- A card with a chat also gets **查看**, which opens that chat's visible screen in the existing
  screen dialog; its composer can hand the chat its next task. Starting a card spends that
  agent's own quota, so only a card that is still `todo` or `doing` offers it.
- The worker trims and validates the card id, accepts only `todo`, `doing`, `review` or `done`
  as a column (`看板列只能是 todo、doing、review 或 done`), and maps Alma's answer back into the
  card the panel draws. A deleted card reads `卡片不存在或已被删除`. A start that could not
  launch its chat still answers with the card and is shown as `运行卡片失败：…`. Creating,
  editing, sending to and deleting cards or boards stays in Alma.
- Verified 2026-12-02 from this tree: 90 plugin tests passed (four new: the move body and mapped
  card; the missing card/column, unknown column, deleted card and unreadable answer; the start
  body, card and Alma's start error; and the missing/deleted card, top-level error and unreadable
  answer). TypeScript reported zero errors. `orca plugin check` was valid with no errors or
  warnings. All twenty-four startup checks passed; the board check now opens a card's screen,
  moves one card, starts another with two clicks, redraws both and proves no other write went
  out. The live browser smoke run passed all 26 checks without touching a card: this machine has
  no boards, and the run asserts only the two board reads were sent.

### 0.24.0 — continuing an open herdr chat

- The **查看** dialog now gives a chat that has an agent a composer: type its next task and
  **发送**. The task goes to that same chat through `POST /api/herdr/task` with `{pane, text}`
  and the new `alma.herdr.send` request; on success the box clears, the workspaces behind the
  dialog reload and the screen is read again. A bare shell, or a chat whose agent exited, hides
  the composer and stays read-only.
- The worker trims the task (20000 characters at most), requires both the pane and the task,
  and never sends a workspace or an agent: the chat already exists. A 502 reads
  `Herdr 离线，无法把任务交给这个会话`; a busy or waiting chat is Alma's HTTP 200 `error` object,
  whose message (for example `chat hc:t9 is busy`) is shown in the form; a reply without a pane
  still belongs to the pane that was asked. The form states that sending spends that agent's
  own quota.
- Verified 2026-12-02 from this tree: 86 plugin tests passed (two new: the task body, trimming,
  the mapped answer and the silent-reply fallback; and the missing pane/task, offline 502, busy
  message and message-less refusal). TypeScript reported zero errors. `orca plugin check` was
  valid with no errors or warnings. All twenty-four startup checks passed; the herdr check now
  also sends one task from the composer, proves the box clears and the screen is re-read, and
  proves a bare shell has no composer. The live browser smoke run passed all 26 checks without
  sending anything: it reads the first real chat's screen, checks that its composer is offered
  (or hidden for a shell), and asserts that only workspace and screen reads were sent.

### 0.23.0 — reading a herdr chat's screen

- **查看** on a chat row in **终端会话** opens that pane's visible screen read-only, with **↻** to
  read it again and Esc or **×** to close. The dialog names the chat, strips terminal escapes and
  carriage returns, and shows the text monospaced in its own scroll. Nothing is typed into the
  pane, and the screen is never edited or sent back; following, answering prompts and closing a
  chat remain Alma's herdr panel's job.
- The new worker request `alma.herdr.read` posts `POST /api/herdr/rpc` with
  `{method:'pane.read', params:{pane_id, source:'visible'}}`, keeps the text verbatim (capped at
  20000 characters) and trims the pane id. A missing id reads `终端会话 ID 不能为空`; a 502 reads
  `Herdr 离线，无法读取终端屏幕`; Alma's HTTP 200 `error` object shows its message as-is; a reply
  without a `result` reads `Alma 返回的终端屏幕无法读取`. An empty screen is a normal answer and
  draws `这个终端没有可显示的屏幕内容`.
- Verified 2026-12-02 from this tree: 84 plugin tests passed (two new: the RPC body, verbatim text,
  empty screen, 20000 cap and clean answer; and the missing pane, offline 502, Alma's own error,
  missing message and missing result refusals). TypeScript reported zero errors. `orca plugin
  check` was valid with no errors or warnings. All twenty-four startup checks passed; the herdr
  check now also opens 查看, proves terminal escapes are stripped and both the initial read and a
  refresh reach the worker exactly once. The live browser smoke run passed all 26 checks: it reads
  the first real chat's visible screen through the panel, compares it with Alma's own
  `pane.read` answer without screenshooting it, closes the dialog, and asserts no other herdr
  route was sent.

### 0.22.0 — launching herdr chats

- **新建会话** in **终端会话** starts a real coding agent through Alma: pick an Alma workspace,
  an agent (`Alma 默认 agent` or an installed `claude` / `codex` / `pi`), an optional name and the
  task, then **启动**. The form posts `POST /api/herdr/task` through the new `alma.herdr.new`
  request, reloads the workspaces and expands the one that took the task; `reused:true` means a
  free pane took it instead of a new chat. The form states that this consumes the agent's own
  quota, refuses an empty task before it leaves the panel, and closes on Esc.
- The worker trims the task (20000 characters at most), requires a workspace, drops an empty
  agent or title rather than sending them, caps the title at 120 characters and accepts only
  `claude`, `codex` or `pi` as an explicit agent. A 502 reads
  `Herdr 离线，无法启动终端会话`; a busy or blocked pane comes back as Alma's HTTP 200 with an
  `error` object, whose message is shown as-is; a reply without a pane id reads
  `Alma 没有返回新的终端会话`.
- Verified 2026-12-02 from this tree: 82 plugin tests passed (two new: the launch body, omitted
  defaults and the reused/opened mapping; and the empty/long task, missing workspace, bad agent,
  offline 502, busy error, missing message and missing pane refusals). TypeScript reported zero
  errors. `orca plugin check` was valid with no errors or warnings. All twenty-four startup
  checks passed; the herdr check now also proves an empty task never reaches the worker, the
  launch sends exactly the chosen workspace, agent, name and task, the new pane appears in an
  expanded workspace, and no other herdr route is touched. The live browser smoke run passed all
  26 checks: it opens the launch form in the real panel and cancels it without starting an agent
  (`08k-herdr-form.png`), and asserts that no `alma.herdr.new` or other herdr write was sent.
  Actually launching an agent is left to the person because it spends that agent's quota.

### 0.21.0 — herdr workspaces

- **终端会话** in the **编排** dialog lists herdr's workspaces and the coding chats open in them,
  read-only: each workspace's label, folder and `n 个会话 · m 空闲`, expanding to its panes with
  their tab name, pane id, agent and status chip (`空闲`, `完成`, `工作中`, `等待`, `等待你`,
  `启动中`, `已停止`, `出错`, `状态未知`), plus `跟随中` for a followed chat. A bare shell reads
  `无 agent`; an empty workspace and an empty or offline herdr each explain themselves.
- The new worker request `alma.herdr.workspaces` reads `GET /api/herdr/workspaces` and keeps
  Alma's order. It drops a workspace without an id (label falling back to the folder and then the
  id) and a chat without a pane id (name falling back to the agent's title and then the pane id),
  reads a missing status as `unknown`, and raises `Alma 返回的终端工作区无法读取` when the list is
  not an array. Collapsing a workspace keeps its chats, and nothing sends a herdr write.
- Verified 2026-12-02 from this tree: 80 plugin tests passed (two new: the workspace and pane
  mapping with fallbacks and row dropping, and the empty/unreadable list). TypeScript reported
  zero errors. `orca plugin check` was valid with no errors or warnings. All twenty-four startup
  checks passed, including the new herdr check (order, counts, expansion, statuses, the followed
  mark, a bare shell, cached collapse, both empty states and no other herdr route). The live
  browser smoke run passed all 26 checks: a new step compares the workspace order with
  `GET /api/herdr/workspaces`, expands the first workspace and compares its pane ids
  (`08j-herdr-workspaces.png`). This machine has two workspaces (one with a single chat and one
  with nineteen), so the live run exercised both an expanded chat and a collapsed workspace. The
  live run writes nothing to herdr.

### 0.20.0 — writing memories

- The **记忆** dialog is no longer read-only. **新增** opens a form for content, comma-separated
  tags and `长期` / `临时`; **编辑** prefills the same form; **删除** arms itself as `确认删除`
  and needs a second click within four seconds. A write returns to the first page so the new or
  edited memory is visible, and a delete re-reads the page so the row that moved up fills in.
- The new worker requests are `alma.memory.create` (`POST /api/memories`, metadata
  `{source:"manual", durability, tags}`), `alma.memory.update` (`PUT /api/memories/:id`, metadata
  `{durability, tags}` so Alma's recorded source survives) and `alma.memory.delete`
  (`DELETE /api/memories/:id`, answering `{deleted:true}` on Alma's 204). Content is trimmed and
  capped at 4000 characters; tags are split on commas or newlines, stripped of a leading `#`,
  deduplicated and capped at 20; an unknown durability reads as `长期`. A 404 reads as
  `记忆不存在或已被删除`, a 503 as `Alma 的记忆服务还没有就绪`, and Alma's missing-embedding 400 as
  `Alma 没有配置可用的嵌入模型，无法写入记忆`.
- Verified 2026-12-02 from this tree: 78 plugin tests passed (three new: create trimming and tag
  normalisation; create's empty/long content, starting service, missing embedding model and
  unreadable answer; update preserving the source plus delete over a 204 and the 404/empty-id
  refusals). TypeScript reported zero errors. `orca plugin check` was valid with no errors or
  warnings. All twenty-three startup checks passed; the memory check now also proves an empty
  form never reaches the worker, create/edit/delete send the expected inputs, one delete click
  sends nothing, and no other memory route is touched. The live browser smoke run passed all 25
  checks unchanged: it still only browses, because this machine has no embedding provider to
  create with, and the write paths are covered by the unit and startup checks.
- Note for this machine: Alma reports no stored embedding model, so a real create or edit here
  would answer with Alma's missing-provider 400 and the panel would show the friendly message.
  Configure an embedding provider in Alma to write memories from the panel.

### 0.19.0 — memories

- The thread menu's **记忆** opens Alma's long-term memory store, read-only: a page of memories
  with each row's content, source (`会话` / `手动` / `睡眠整理` / `导入`), durability (`临时` /
  `长期`), `#tags`, write time and a **会话** button that opens the memory's thread. **加载更多**
  asks for the next offset and appends; the summary reads `共 N 条 · 已显示 M 条`. Pressing
  **Enter** in the search box runs Alma's semantic search (typing never does), and clearing the
  box and pressing Enter returns to the first page. A search with no hits says so.
- The new worker requests are `alma.memories` (`GET /api/memories?limit=&offset=`, limit clamped
  to 1–50, offset to ≥0) and `alma.memories.search` (`POST /api/memories/search`, trimmed query
  capped at 500 characters). The worker reads a metadata bag stored as an object or a JSON
  string, keeps only a known `temporary` / `permanent` durability, trims and caps tags at 20,
  drops a row without an id or content, and passes a search score through as `score`. A 503 reads
  as `Alma 的记忆服务还没有就绪`, and a 400 naming a missing embedding provider as
  `Alma 没有配置可用的嵌入模型，无法搜索记忆`. Nothing creates, edits or deletes a memory.
- Verified 2026-12-02 from this tree: 75 plugin tests passed (three new: page mapping with
  object/JSON metadata, row dropping and clamping; page clamping plus the unreadable-list and
  starting-service errors; and search trimming, scores, the missing-embedding message and the
  empty/too-long query refusals). TypeScript reported zero errors. `orca plugin check` was valid
  with no errors or warnings. All twenty-three startup checks passed, including the new memory
  check (first page, **加载更多** offsets `0,20`, the thread button, semantic search on Enter only,
  the empty search and no mutating memory route). The live browser smoke run passed all 25
  checks: a new step compares the first page and total with `GET /api/memories` and proves no
  memory search or write was sent (`08h-memories.png`; semantic search is left to the person
  because it embeds the query and counts an access). This machine's memory store is empty, so
  the live run exercised the empty state; the non-empty mapping, paging and search are covered
  by the unit and startup checks. The live run writes nothing. The run also fixed a reply-text
  race in the harness: `waitIdle` can arrive a beat before the last streamed delta, so reply
  steps now wait for the marker text itself.

### 0.18.0 — swarms and herdr

- **蜂群** in the **编排** dialog reads Alma's herdr layer read-only: a `Herdr 在线` / `Herdr 离线`
  badge, the agents it can start (`可启动：claude、codex`), and the swarm roster with each
  swarm's title, `已结束` mark and non-zero member counts (`成员`, `工作中`, `等待`, `受阻`,
  `完成`). Alma's newest-first order is kept, and an empty roster explains itself.
- The new worker request `alma.swarms` reads `GET /api/herdr/swarms`, `/api/herdr/info` and
  `/api/herdr/agents` together. An unreachable herdr answers `online:false` with the roster
  intact, not an error; a roster that is not a list is `Alma 返回的蜂群列表无法读取`. The worker
  drops a swarm without an id, falls back to the id when the title is missing, and clamps every
  counter. Nothing adds, posts to, ends or kills a swarm.
- Verified 2026-12-02 from this tree: 72 plugin tests passed (two new: the roster mapping, herdr
  availability and agent list with clamping and row dropping; and the offline-herdr answer plus
  the unreadable-roster error). TypeScript reported zero errors. `orca plugin check` was valid
  with no errors or warnings. All twenty-two startup checks passed, including the new swarm check
  (online and offline badges, the agent line, counts, the finished mark, the empty roster and no
  mutating route). The live browser smoke run passed all 24 checks: a new step compares the
  online flag, agents and roster with Alma's three herdr endpoints and proves no mutating swarm
  route was sent (`08f-swarms.png`). This machine reports `online:true`, two agents and no
  swarms, so the live run exercised the empty roster; the non-empty mapping is covered by the
  unit and startup checks. The live run writes nothing.

### 0.17.0 — task graph and boards

- **任务图** is the project dialog's fourth tab: Alma's per-project plan, read-only. It draws
  progress (`已完成 done / total`) with a bar, the plan's title and goal, the block in progress,
  each task's status chip, id, title and dependencies, and each block's status, type
  (`实现` / `评审`), run count, review count and blocked reason. An open review note is shown
  only as `有未处理的评审反馈`; its text never leaves the worker. **保存** is hidden on the tab,
  and **刷新** re-reads the plan.
- The new worker request `alma.plan` reads `GET /api/workspaces/:id` for the workspace's
  absolute `path`, then `GET /api/plan?dir=<encodeURIComponent(path)>`. A missing workspace
  is `项目不存在或已被删除`, a 400 or 404 from the plan route is `读取任务计划失败`, and a
  workspace without a path answers an empty plan without asking. The worker drops a task
  without an id and a block without a ref and a title, clamps counters and progress to
  non-negative integers, and never exposes the feedback object. Nothing writes a plan.
- **看板** in the **编排** dialog lists Alma's task boards, read-only. Each row shows the name,
  `并发 n`, the `待办 / 进行 / 评审 / 完成` counts and `需要你 n`; expanding one groups its
  cards by column with each card's agent, body, chat status and needs-you mark. Collapsing
  keeps the cards cached, and no mutating board route is ever built. `alma.boards`
  (`GET /api/boards`) sorts by name then id and clamps counts; `alma.board.cards`
  (`GET /api/boards/:id`) validates the id, maps the four columns, and drops a card without an
  id or title.
- Verified 2026-12-02 from the merged tree: 70 plugin tests passed (six new: three for the
  plan path lookup, mapping and feedback secrecy, the missing-plan/pathless-workspace answer,
  and the deleted-workspace/400/empty-id paths; three for the board counts and order, card
  mapping, and the unknown/empty board id). TypeScript reported zero errors.
  `orca plugin check` was valid with no errors or warnings. All twenty-one startup checks
  passed, including the new task-graph check (the tab opens with **保存** hidden, progress,
  title, statuses, dependencies, the feedback line and the empty state render, refresh
  re-reads the plan, and no write-shaped request is made) and the new boards check (counts,
  needs-you, columns, cached collapse and the empty state, all read-only). The live browser
  smoke run passed all 23 checks: the project-card step compares the task graph with
  `GET /api/plan?dir=` for the disposable project and proves **保存** is hidden
  (`05c-project-plan.png`), and a new boards step compares the list and order with
  `GET /api/boards` and expands a board only when one exists (`08g-boards.png`). This machine
  has no boards, so the live run exercised the empty state; the non-empty mapping is covered
  by the unit and startup checks. The live run claims, moves, runs and writes nothing.

### 0.16.0 — routines and steering

- **例行** inside the **编排** dialog lists Alma's cron jobs beside the background runs: an
  enabled/disabled chip, the job's name and raw cron expression (with `下次 …` when Alma has a
  next run), its last result in two lines, an inline history of up to ten runs (start time,
  duration, Alma's result label, and a click that opens the run's conversation), a two-click
  **运行**, and **停用** / **启用**.
- **跟进** on a running or waiting background run opens an inline box and sends guidance into
  that run (`POST /api/personal/send`). Enter sends, Escape or **取消** closes without writing,
  and stopping the run clears the box. Text is trimmed and capped at 4000 characters; a 404 is
  reported as the run being gone or already finished.
- New worker requests: `alma.personal.steer` (`POST /api/personal/send`), `alma.routines`
  (`GET /api/cron/jobs`), `alma.routine.toggle` (`POST /api/cron/jobs/:id/toggle` with
  `{enabled}`), `alma.routine.run` (`GET /api/cron/jobs/:id`, then an unawaited
  `POST /api/cron/jobs/:id/run`) and `alma.routine.runs`
  (`GET /api/cron/jobs/:id/runs?limit=1..50`, default 10). The worker drops a job without an
  id or a name, never exposes `payload`, treats a missing `enabled` as enabled, sorts enabled
  jobs first and then by name, maps 404 and 503 to their own Chinese messages, and validates
  every id, boolean, text and limit.
- Verified 2026-12-02 from this worktree: 64 plugin tests passed (five new: the steer body,
  trimming and its 404/validation paths; the routine list with coercion, row dropping, no
  payload and the sort; toggle's body plus the 404/503/validation paths; run-now answering
  while its run POST never resolves; and history mapping with the limit clamp). TypeScript
  reported zero errors. `orca plugin check` was valid with no errors or warnings. All nineteen
  startup checks passed, including steering (open, empty, Enter, body, close) and routines
  (list, toggle, two-click run, history, open-thread). The live browser smoke run passed all
  22 checks: the new one compares the routine list and its order with `GET /api/cron/jobs`,
  proves no toggle or run request was made, and saves `08f-routines.png`; the orchestration
  step also opens and cancels a steer box on a running run without sending. The live run
  dispatches, steers, toggles and runs nothing, so it neither spends budget nor changes a
  schedule.

### 0.15.0 — orchestration

- **编排** in the rail's footer turns Alma's personal runtime into an agent the panel drives:
  today's budget with running and pending-approval counts, a task dispatched to the background,
  the recent runs with status, kind, elapsed time, steps, cost and detail, a two-click stop,
  the approvals waiting on those runs with allow/deny, and a click that opens a run's own
  conversation in Alma.
- New worker requests: `alma.orchestration` (`GET /api/personal` plus
  `/api/personal/runs?limit=20`), `alma.personal.dispatch` (`POST /api/personal/dispatch`),
  `alma.personal.stop` (`POST /api/personal/stop`) and `alma.personal.decide`
  (`POST /api/personal/approvals/:id`). The worker validates the task and the optional title,
  caps the title at 80 characters, treats a 404 as "this run is gone", surfaces Alma's 402
  budget refusal as sent, and never sends `undefined` across the bridge. The dialog re-reads
  every four seconds while open and stops its timer when it closes.
- Verified 2026-12-02: 59 plugin tests passed (two new: the orchestration read with an
  unreadable run and approval dropped, coercion, fallback counters and newest-first order; and
  dispatch/stop/decide with their exact bodies, the 402, the 404s and the validation).
  TypeScript reported zero errors; `orca plugin check` was clean; all eighteen startup checks
  passed (the new one covers the summary, dispatch, two-click stop, an approval and
  open-thread); and the live browser smoke run passed all 21 checks, including a new one that
  compares the dialog's runs, approvals and budget with Alma's own endpoints and proves an
  empty dispatch never leaves the panel (`08e-orchestration.png` in the ignored shots
  directory). The live run dispatches nothing, so it neither spends budget nor adds to the
  personal thread.

### 0.14.0 — prompt library

- **提示词** beside **＋ 附件** opens Alma's saved prompt library: a searchable list of
  templates, each inserted into the composer with one click, plus create, edit and delete.
- Reads are `GET /api/prompts` on every open; writes are `POST /api/prompts` and
  `PUT /api/prompts/:id` with the two fields Alma's own prompt screen posts, and
  `DELETE /api/prompts/:id`. The worker trims the name, rejects an empty name or content
  before anything reaches Alma, surfaces Alma's duplicate-name error as sent, and treats
  DELETE's empty 204 as success. Delete takes two clicks, since a sandboxed frame cannot
  show a confirm dialog.
- Verified 2026-12-02: 57 plugin tests passed (one new: the list with rows that cannot be
  drawn, create/update/delete, the duplicate-name error, the 404s and the validation). TypeScript
  reported zero errors; `orca plugin check` was clean; all seventeen startup checks passed
  (the new one inserts, creates, edits, two-click-deletes and searches); and the live browser
  smoke run passed all 20 checks, including a new one that creates a prompt through the form,
  reads it back from Alma, inserts it into the composer, renames it and deletes it — leaving
  only the prompt it created removed (`08c-prompt-library.png`, `08d-prompt-edit.png` in the
  ignored shots directory). The new composer chip pushed the model picker off a 400px frame
  in the narrow check; the picker now anchors to the model control's left edge and is never
  wider than it. The live run now picks `mint/auto/deepseek-v4.1-flash` (the routing group
  this development session runs on) instead of the provider's bare default.

### 0.13.0 — usage statistics

- **用量** in the rail's footer shows Alma's own usage totals for today, the last 7 days, this
  month or this year: tokens, estimated cost and message count, the input/output/cached/
  reasoning split, a column chart of the period (daily, or monthly for a year), a table of the
  same numbers, and the busiest eight models with their token counts and cost.
- One read-only request per open and per period switch: `GET /api/usage/stats?period=…`
  through the new `alma.usage` request. The worker validates the period (Alma ignores an
  unknown one and answers all-time) and coerces every number, so a missing field cannot reach
  the frame as `undefined`. Days with no messages are filled in so a gap in the chart is real.
- Verified 2026-12-02: 56 plugin tests passed (one new: a period read that sorts models and
  days, coerces malformed rows to zeroes, and refuses an unknown period). TypeScript reported
  zero errors; `orca plugin check` was clean; all sixteen startup checks passed (the new one
  opens the dialog, reads totals, counts the daily columns, checks the gap day, the model order
  and the unpriced note, then switches to a year and sees monthly columns); and the live
  browser smoke run passed all 19 checks, including a new one that compares the dialog with
  `GET /api/usage/stats` for the period it asked, switches to the year and compares again
  (`08a-usage-week.png`, `08b-usage-year.png` in the ignored shots directory).

### 0.12.0 — context usage and manual compaction

- The composer hint now shows **上下文 N%** for the selected thread, computed for the model the
  next turn would use, with a click-through panel for the exact token numbers and a
  **压缩上下文** button (also in the thread menu).
- Reads go through `GET /api/threads/:id/context-usage?model=…`; the worker uses the draft's
  model when one is picked and otherwise reads the thread's own model first. Compaction posts
  `POST /api/threads/:id/compact`, waits up to the frame's 120-second budget, and reports what
  Alma said — including the normal `没有可压缩的内容` for a short thread. The meter refreshes on
  every thread sync and hides itself when Alma cannot answer.
- Verified 2026-12-02: 55 plugin tests passed (two new: a context read that uses the given
  model, falls back to the thread's, clamps out-of-range numbers and names a thread without
  one; and a compaction that maps both a real result and `nothing_to_compact`). TypeScript
  reported zero errors; `orca plugin check` was clean; all fifteen startup checks passed (the
  new one draws the meter, opens its numbers and posts one compaction); and the live browser
  smoke run passed all 18 checks, including a new one that compares the meter and panel
  numbers with Alma's own endpoint for the thread on screen and confirms a compaction of a
  short thread answers `nothing_to_compact` without changing its messages
  (`07a-context-panel.png`, `07b-context-compacted.png` in the ignored shots directory).

### 0.11.0 — skill library

- **技能库** in the thread menu browses Alma's skill library: rows grouped by source
  (bundled, personal, Claude Code), a live search over name and description, the markdown
  body in a read-only view, and a switch per skill.
- Reads are `GET /api/skills` (scanned with the active project's folder in scope, as Alma's
  own screen does) and `GET /api/skills/:id` for the body, which the list endpoint strips.
  The switch writes `{enabled}` through `PUT /api/skills/:id` and keeps the row Alma
  returns; **重新扫描** posts `POST /api/skills/refresh` so skills added on disk appear.
  Deleting a skill is left to Alma's own screen: it removes files from disk.
- Verified 2026-12-02: 53 plugin tests passed (three new: the list with a malformed row
  dropped and the personal folder read in parallel; a detail read that keeps the body and
  never `fullContent`, plus a 404; and a toggle that PUTs only `enabled` beside a refresh
  that re-scans). TypeScript reported zero errors; `orca plugin check` was clean; all
  fourteen startup checks passed (the new one groups the rows, filters by search, flips a
  switch, opens a body and rescans); and the live browser smoke run passed all 17 checks,
  including a new one that lists this machine's 53 skills, toggles the first one off, reads
  the same state back from Alma, opens its body and rescans — then restores the switch
  (`06a-skills.png`, `06b-skill-detail.png` in the ignored shots directory).

### 0.10.0 — project card, run configuration and Alma agents

- The Workbench now shows and edits the two JSON settings Alma keeps on every project row:
  the **project card** (brief, focus, resume deep links) and the **run configuration**
  (preferred agents and skills, default model and reasoning effort, and the tool/model/agent/
  MCP boundary). It also lists Alma's own **agents**: discovered coding CLIs with their
  version and installed state, and managed profiles with their model, focus and enabled
  state, plus the runtime's running/completed/failed counts.
- Reads go through `GET /api/workspaces/:id` (the row carries both settings as JSON strings;
  a broken one is reported as absent, not as a failure). Saves go through
  `PUT …/project-card` and `PUT …/project-config`, then re-read the row so the dialog shows
  what Alma actually stored. Because Alma replaces the configuration wholesale, the worker
  merges the edited fields over the current configuration; because it silently drops resume
  links it cannot open, both the frame and the worker accept only `alma://kind/id`.
  Managed agent profiles are read-only: Alma has no profile endpoint, only a full settings
  `PUT` that also carries relay tokens.
- Verified 2026-12-02: 50 plugin tests passed (five new: reading the card and configuration
  off the workspace row with foreign links dropped and a broken row reported as absent; a
  card save that trims, defaults a label to its URI, clears an empty card and refuses a
  foreign link before any request; a configuration save that merges over the current one,
  dedupes and trims lists, clears an emptied field, and rejects a bad effort or a non-list;
  and the agent map dropping a nameless CLI and an id-less profile while keeping counts
  non-negative). TypeScript reported zero errors; `orca plugin check` was clean; all
  thirteen startup checks passed (the new one opens the dialog, refuses a foreign resume
  link, saves the card and the configuration, and shows both agents lists); and the live
  browser smoke run passed all 16 checks, including a new one that writes a real card and a
  real configuration into the disposable project, reads them back from Alma's own endpoint,
  and lists this machine's coding CLIs (`05a-project-card.png`, `05b-project-agents.png` in
  the ignored shots directory).

### 0.9.0 — attachments and images

- The composer can attach local files by path (**＋ 附件**): the worker inspects each path,
  reads the bytes, and uploads them through Alma's own attachment endpoints — images to
  `POST /api/attachments/image`, everything else to `POST /api/attachments/file`. The turn
  then goes over `/ws/threads` as `generate_response` with Alma's own part shapes, the
  thread's normal tools (`tools: ['__auto__']`) and the chosen model. Text-only sends keep the
  plain HTTP path, so nothing that worked before changed.
- Chips above the draft show each file's name, size and whether it is an image; a bad path is
  explained in the form and adds nothing; up to 10 files ride one message, with or without
  text. An image in the transcript draws as a thumbnail with its filename: the frame's policy
  allows only `data:` images, so the worker fetches the gallery copy and hands over a bounded
  (600 KiB) `data:` URL, falling back to a filename chip when the image is larger or missing.
- Paths are the only viable input: an Orca frame has no file dialog, cannot read a file, and
  its request lane is 64 KiB, so the bytes have to be read worker-side. Pending chips live in
  memory only, because storage refuses values over 256 KiB and the draft is written on every
  keystroke.
- Verified 2026-12-02: 45 plugin tests passed (three new: inspect classifying good and bad
  paths beside each other, a send that uploads each file and posts one `generate_response` with
  Alma's own parts, and the gallery-image reader with its size, type and path guards);
  `orca plugin check` was clean; all twelve startup checks passed (the new one adds a path,
  reports a bad one, removes the chip and draws a gallery image from its `data:` URL); and the
  live browser smoke run passed all 15 checks, including a new one that attaches a real PNG
  from the disposable project folder, sends it with a short prompt, and finds the image drawn
  back from the gallery (`04a-attach-form.png`, `04b-attachment.png` in the ignored shots
  directory). A real Alma turn answered "红、绿、蓝，从上到下三条" for a three-band test image,
  which is what it shows.

### 0.8.0 — branches, versions and regeneration

- Every transcript message now carries the actions Alma's own window offers, shown on hover
  (or focus, and always on touch): version arrows `‹ n/m ›` for a message with alternatives
  (a regenerate, edit or retry), **重新生成** on a reply and **重试** on a user message, and
  **分支** on either. All of them are disabled while a turn runs or another action is in
  flight, so two writes cannot race.
- Version arrows post `POST /api/messages/:id/switch-version` and re-read the thread. Regenerate
  and retry send a `generate_response` frame over `/ws/threads` — the channel Alma's own window
  uses — and always include `tools: ['__auto__']`, because an omitted `tools` array makes Alma
  run the turn with no tools at all instead of keeping the thread's selection. Branching posts
  `POST /api/threads/:id/branch`, lists the thread Alma returns and switches to it; a thread
  with a `parentThreadId` is drawn in the explorer with a `⑂` marker naming its parent.
- Verified 2026-12-02: 42 plugin tests passed (six new: branch mapping and both 404 wordings,
  version switching with its two refusals, the exact `generate_response` frames with no target,
  a reply target and a user-message target with a model, and an unavailable socket); TypeScript
  reported zero errors;
  `orca plugin check` was clean; all eleven startup checks passed (the new one switches
  versions, branches, proves the `⑂` marker and posts one regenerate from the branch); and the
  live browser smoke run passed all 14 checks. On the desktop, the installed 0.8.0 panel showed
  the action row on every message of a real smoke thread (`deepseek:deepseek-flash`); with
  **DeepSeek V4.1 Flash** picked in the composer, **重新生成** on the first reply replaced it in
  place — the thread's four messages became five, the reply gained `‹ 2/2 ›` and the arrows
  switched it back to `1/2` and re-read the transcript, which matched Alma's API. **分支** on
  that reply created a two-message branch (`parentThreadId` set to the source), opened it, and
  the explorer drew it with the `⑂` marker; a branch taken from a user message held that one
  message, as Alma copies up to and including the target. The screenshot is
  `.local/desktop-messages-080.png` (ignored). One fix came out of the desktop pass: regenerate
  used to send `regenerate: true` for a reply, which asks Alma to regenerate the thread's
  *trailing* answer, so an older reply grew an extra answer at the end instead of being
  replaced; both roles now target their message with `retryOfMessageId`.

### 0.7.0 — answering Alma's questions

- Alma's `AskUserQuestion` prompts now reach the Workbench instead of waiting only in Alma's
  own window. A card above the composer shows each question's header, text and options (single
  or multi-select, with descriptions), plus a custom-answer box when Alma allows one and a
  masked field for secret questions. **提交回答** stays disabled until every question is
  answered; **拒绝回答** declines.
- The worker follows `/ws/handoff/user-questions`, fetches the pending list when the socket
  connects, and posts answers to `POST /api/handoff/user-questions` with one entry per
  question in Alma's order (a custom answer overrides the picked labels). The status bar shows
  `Alma · 待回答 N` (`Alma · 待处理 N` when approvals and questions both wait), and the new
  `notifyOnQuestion` setting (default on) adds an **Alma 等待回答** notification.
- Verified 2026-12-02: TypeScript reported zero errors; 36 plugin tests passed (three new:
  request mapping with unusable rows, the socket `show`/`resolved` with status and
  notification, and answer posting with its invalid shapes); `orca plugin check` was clean;
  all ten startup checks passed (the new one renders a question, gates submit, posts the answer
  and clears the card); and the live browser smoke run passed all 14 checks. On the desktop,
  the installed 0.7.0 panel showed a real `AskUserQuestion` from the **Question probe** thread
  (`deepseek:deepseek-flash`) with `Alma · 待回答 1` in the status bar, `需要回答 · Color`, the
  Red/Blue options and the custom box; **提交回答** was disabled until Blue was picked, and
  submitting cleared the card, showed `已回答 Alma 的问题`, returned the status bar to `Alma`,
  and Alma's tool output recorded `"Which color do you prefer?": "Blue"` with `skipped: false`.
  The screenshot is `.local/desktop-questions-070.png` (ignored).

### 0.6.0 — pins and favorites

- The `···` menu now favorites a thread, pins that favorite to the top of the favorites list, and
  pins a thread to one of Alma's three sidebar slots. These are the flags and endpoints Alma's
  own sidebar writes (`PUT /api/threads/:id` for favorites, `PUT /api/threads/:id/sidebar-pin`
  for slots), with `skipUpdatedAt` so a favorite does not jump the recency list. Unfavoriting
  clears the favorite's pin, as Alma does.
- The explorer draws **已固定** (slot order) and **收藏** (pinned favorites first, then recency)
  above **全部会话**. A thread in a slot is shown once, in **已固定**; project lists still mark
  favorites with a star. With all three slots taken, the Workbench asks you to unpin one first
  (Alma's own window offers a slot picker instead).
- Verified 2026-12-02: 33 plugin tests passed (one new: the three writes and their invalid
  shapes); TypeScript reported zero errors; `orca plugin check` was clean; all nine startup
  checks passed (the new one draws both sections and proves a pinned thread is not repeated);
  and the live browser smoke run passed all 14 checks. On the desktop, the installed 0.6.0
  panel favorited the selected thread (feedback plus a **收藏** section), pinned the favorite
  (`favoritePinnedOrder: 1`), and pinned it to a sidebar slot (**已固定** appeared and the
  thread left **收藏**); each field read back through Alma's API, and all three actions were
  undone afterwards to leave the test thread as it was.

### 0.5.0 — search across sessions

- The explorer's search box now searches message text, not only titles. A query of two
  characters or more is sent to Alma's full-text index (`GET /api/search/threads`, metadata
  and two snippets per thread), and the sidebar draws a **消息匹配** section above the
  projects: thread title, how many messages matched, project name and the first snippet.
- **Enter** opens the first match. A row opens its thread even when the catalog has not listed
  it. The title filter keeps working instantly while the server query waits for a pause in
  typing, and a late reply for an old query is dropped.
- Clearing the box (or shortening the query below two characters) removes the matches with
  it. That last case was a bug the desktop run caught: the state was reset but the sidebar was
  not redrawn until the next render, so stale rows stayed under an empty box.
- Verified 2026-12-02: TypeScript reported zero errors; 32 plugin tests passed (two new:
  mapping with unusable rows and the older-Alma 404); `orca plugin check` was clean; all eight
  startup checks passed (the new one searches, opens a hit and clears the query); and the live
  browser smoke run passed all 14 checks. On the desktop, the installed 0.5.0 panel answered
  `ORCA-SMOKE-OK-1` with `消息匹配 · 13`, each row showing `2 条`, its project and the snippet;
  clicking the first opened that thread and its transcript; shortening the query to one
  character removed the section.

### 0.4.0 — tool approvals in the Workbench

- A tool that Alma holds for approval now appears above the composer with Alma's own title,
  message and risk type, and **拒绝 / 始终允许 / 允许一次** buttons. Decisions are posted to
  Alma's approval channel (`POST /api/handoff/tool-approvals`), the same one its desktop
  dialog and remote clients use, so a request settles everywhere.
- The worker follows `/ws/handoff/tool-approvals` (`show` / `resolved`), fetches the pending
  list on connect, and reports the wait in the status bar as `Alma · 待批准 N`; the new
  `notifyOnApproval` setting (default on) adds a **Alma 等待批准** notification.
- Alma writes a request's `message` verbatim into its JSON, and a message with a newline is
  therefore invalid JSON. The worker repairs control characters inside strings before parsing,
  so one pending request cannot hide the whole list.
- Verified 2026-12-02: TypeScript reported zero errors; 30 plugin tests passed (four new:
  request mapping with an unusable id, the raw-newline repair, socket `show`/`resolved` with
  the status count and notification, and the respond/409 path); `orca plugin check` was clean;
  all seven startup checks passed (the new one draws a pending request and posts a deny); and
  the live browser smoke run passed all 14 checks. On the desktop, the installed 0.4.0 drew
  the card for a real `touch /tmp/alma-orca-approval-1`: **Deny** left the tool failed with
  `Command denied by user.` and no file; a second request for `...-approval-2` was **Allowed**,
  the command ran with exit code 0, the file appeared, and the card cleared. The status bar
  read `Alma · 待批准 1` while the request waited. Adding the setting made Orca ask for a new
  approval on update (same source, one new settings key).

### 0.3.3 — streamed replies

- Assistant replies now render incrementally while Alma generates. The worker forwards the
  `/ws/threads` `message_delta` text chunks as `alma.stream.delta` and `message_added` as
  `alma.stream.added`; the panel keeps one overlay for the selected thread, applies chunks by
  `partIndex` and monotonic `seq` (stale or replayed chunks are ignored), and replaces the
  overlay with Alma's stored message once HTTP history carries it and the turn is over.
  Switching threads discards it. Deltas cause no HTTP refresh of their own.
- With an Alma that sends no chunks, 0.3.2 behaviour stands: the 5-second poll and the
  existing thread events refresh the transcript.
- Verified 2026-12-01: TypeScript reported zero errors; 26 plugin tests passed (three new:
  the worker's stream-event mapping and two overlay-merge units); `orca plugin check` was
  clean; all six startup checks passed; and the live browser smoke run, against the real
  Alma, saw a running reply already drawn from deltas before it ended.

### 0.3.2 — tab and menu portrait

- `--alma-icon` now wires the brand PNG into the manifest as well as the CSS when Orca can
  use it: square, at least 128×128, at most 256 KiB. The generated manifest points
  `contributes.newFiles[].icon` (the **Alma 会话工作台** item in the tab-bar **+** menu) and
  `contributes.customEditors[].icon` (the editor tab of a `.alma-chat` file) at
  `src/alma-brand.png`. The classic portrait therefore appears in both native places too,
  not only in the Workbench rail and sidebar drawer.
- A valid but ineligible PNG, such as the 64×64 `64-mac.png`, is still used in `src/chat.css`
  only. The manifest keeps no `icon` fields, so the bundle remains valid. Without
  `--alma-icon`, no image is referenced at all and the letter mark stays.
- Verified offline on 2026-12-01 with `--validate` in isolated `.local/` directories: a
  128×128 branded build with the MCP entry (both icon fields, `valid=true`), a 64×64 build
  (CSS only, no icon fields, manifest byte-identical to `plugin/orca-plugin.json`,
  `valid=true`), and a portable build (`valid=true`, no image). Removing the two icon fields
  and `mcpServers` from the branded manifest leaves the tracked manifest exactly.
- Orca updated the installed bundle and kept the existing approval. The live host listed
  image URLs for both the new-file launcher and the custom editor. A desktop capture
  confirmed the portrait on an open `.alma-chat` tab. The menu icon was verified through
  its registered contribution.

### 0.3.1 — desktop verified

- The Workbench uses expandable project groups, a dedicated transcript and a bottom composer
  with the model selector. At narrow widths, the project rail becomes a drawer. The local
  build shows the classic black-and-white Alma portrait.
- Sidebar startup now proceeds while the Orca document request is pending. Orca 1.4.284
  gives the sidebar the editor document API when it shares the editor's entry file. Only the
  editor receives the document, so waiting for it blocked the sidebar's composer and draft
  storage. `node plugin/src/smoke/panel-init.mjs` checks both surfaces and a frame without
  the document API using the Playwright dependency described above.
- On 2026-12-01, Orca updated from 0.3.0 using the same local source and kept its approval.
  The installed sidebar and the Workbench each completed a first send and a same-thread
  follow-up in the isolated `orca-desktop-031` project. Alma returned both expected replies
  per thread with `deepseek:deepseek-flash` and reported `done` with `busy: false`. The
  Workbench also loaded the sidebar's conversation. Desktop captures confirmed the 900 px
  Workbench and its portrait, plus the 400 px sidebar composer and transcript.
- TypeScript, the editor check, 23 plugin tests, six startup regression checks and all 14
  live browser smoke checks passed. Both the bundle with the local icon and the portable
  bundle validated.

### 0.3.0 — prior desktop install

- **Goal:** the native project/chat workflow and streamed state — list projects and
  threads, open a thread, send and follow-up in the same thread, watch running state arrive
  over the WebSocket, stop a turn, read back the model the provider really used.
- **Packaging (this pass):** portable manifest; ignored local build with the bridge, its
  writes confined to a real `.local/` and developer files left out; reproducible `npm ci`;
  documented approval flow; a type-check command that needs nothing added to `plugin/`; no
  secrets, machine artifacts, `node_modules` or screenshots tracked.
- **Verified in the packaging pass (Orca 1.4.284, Node 26.13.1, 2026-12-01):** `npm ci` twice
  with an identical result; `orca plugin validate plugin` and `inspect`; `orca plugin check
  plugin` clean for the editor's static check; the generated bundle validates and leaves out
  every developer file; the build script's refusals exercised (outside `.local/`, a symlinked
  `.local/` or ancestor, a foreign non-empty directory — all refused with nothing touched);
  the bridge starts, lists 75 tools, and two read-only calls (`alma_health`, `alma_models`)
  succeed against the local Alma with the default CLI path; every typed tool's argv compared
  against `alma --help` and `alma swarm help`. Re-exercised by the packaging successor at
  21:14: the same build and refusals, `--without-mcp` producing a byte-identical tracked
  manifest, and the 75-tool listing over stdio.
- **Verified independently by the project coordinator (same day):** the checked-in server
  lists 75 tool schemas and `alma_health` and `alma_models` succeed; through Codex's
  app-server (an ephemeral read-only thread and a direct `mcpServer/tool/call`, no model
  turn) `alma_health` succeeds — an earlier `codex exec` smoke test timed out; Claude Code
  had earlier exercised `alma_thread_list` through the installed copy. No Orca bot has used
  the server; there is no bot on the host.
- **Browser Workbench checks (2026-12-01, project `orca-smoke-20261201T132024`):** all
  14 checks passed in headless Chrome using the plugin's real UI, its worker, and an
  Orca API shim. Alma created the project, accepted the first message and a follow-up
  in the same thread, returned both replies, and reported the selected
  `deepseek:deepseek-flash` model with no fallback. A retry posted into the thread created
  before a simulated dispatch failure. A separate turn returned partial output and then
  reached `stopped` after the Stop button was clicked. The harness injected the history
  cursor and sanitization input and simulated an unreachable endpoint. It verified draft
  recovery using the shim's storage and checked the composer and model picker at 400 px.
- **Final source checks (2026-12-01):** `orca plugin test plugin` passed 23 of 23.
  `orca plugin check plugin` reported zero editor issues or warnings. TypeScript reported
  zero errors with `scripts/tsconfig.check.json`.
- **Orca desktop acceptance (2026-12-01):** Orca installed 0.3.0 from the local bundle
  with the user's approval. The Workbench created an isolated Alma project, used
  `deepseek:deepseek-flash`, and completed two turns in the same thread. The installed
  right sidebar displayed the catalog but left model selection and sending disabled.
  Orca registered the `alma` MCP contribution. The 0.2.0 follow-up draft remained in
  the legacy panel store.
- **Publication note:** development happened in a private workspace, so the desktop
  record above names that machine's paths and Alma thread ids. Everything privacy-relevant
  lives outside Git (see [Privacy](README.md#privacy)); the repository itself carries none of it.

### 0.2.0 — earlier install

The version installed on the development machine. Its validation covered loading and
rendering only; **it never exercised sending a message**, so the send path had no evidence
before 0.3. Its sidebar's unsent draft stays in Orca's legacy plugin storage for that panel
and is not migrated into 0.3.

### Later

- Rich attachments in messages (images and files beyond today's name-only chips).
- Orca bot delegation. Driving Alma *through* an Orca bot as the plugin's backend is **not
  supported by any Orca surface verified for this build series**: the manifest format
  reserves `agentHarnesses` (it must stay empty), so a plugin cannot contribute an agent
  harness. Only the reverse direction — Orca-launched agents calling Alma through the bridge
  — exists, and `orca bot tools add` merely gives one bot that server.
