# Alma Console for Orca

An [Orca](https://github.com/stablyai/orca) plugin that brings [Alma](#what-alma-is) into the
editor: browse Alma projects and chats, read and continue conversations, choose a model per
message, and watch running sessions — in an editor-tab **Workbench** or in a right-sidebar
panel. An **optional** MCP bridge exposes the same Alma to the agents Orca launches.

```
orca-alma/
├── plugin/            the Orca plugin (installs on its own, no other prerequisites)
│   ├── orca-plugin.json
│   └── src/           worker (src/worker.ts), UI (src/chat.html + src/chat.mjs),
│                      streamed-reply overlay (src/stream.mjs), shared types
├── bridge/            optional MCP server: 76 tools that drive the alma CLI (needs Node + alma)
├── scripts/
│   ├── build-local.mjs      generates .local/alma-console/, the install bundle (plugin + this checkout's bridge)
│   └── tsconfig.check.json  developer type-check config
└── .gitignore
```

**Current version 0.70.0**
See [Status and roadmap](#status-and-roadmap) for the desktop verification record.

## What Alma is

Alma is a local AI agent application with an HTTP + WebSocket API (default
`http://127.0.0.1:23001`) and a command-line tool, `alma`. It owns projects, chat threads,
models from several providers, and long-running agent sessions. This repository does not
contain Alma; it only talks to it.

## What you get

| Contribution | Where it shows up | What it does |
|---|---|---|
| Custom editor **Alma 会话工作台** (`.alma-chat`) | Editor tab; view toggle beside *Source* | The full chat Workbench. [How to open it](#editor-workbench). |
| New-file kind **Alma 会话工作台** | Tab-bar **+** menu and the Command Palette | Creates an untitled `.alma-chat` file in the active workspace, which opens in the editor above. |
| Panel **Alma** (bot icon) | Right sidebar activity bar | The same UI as a sidebar panel: the [fallback](#right-panel-fallback) when you don't want an editor tab. |
| Status bar item **Alma** | Status bar | `Alma` normally, `Alma · N` with N sessions running, `Alma · 待批准 N` while N tools wait for a decision, `Alma · 待回答 N` while N questions wait for an answer, `Alma · 待处理 N` when both do, `Alma · 离线` when Alma cannot be reached. |
| Search | Explorer search box | Filters listed titles as you type, then adds message matches from Alma's full-text index. |
| Questions | Above the composer | Draws Alma's `AskUserQuestion` prompts with their options and a custom-answer box, and posts the answer back. |
| Message actions | On each transcript message (hover or focus) | Version arrows (`‹ n/m ›`), **重新生成** / **重试**, and **分支** — see [Branches, versions and regeneration](#branches-versions-and-regeneration). |
| Attachments | Composer **＋ 附件** | Sends local files and images by path: images upload to Alma's image endpoint and draw back as thumbnails, other files attach as saved paths. See [Attachments and images](#attachments-and-images). |
| Thread menu | Chat header `···` | Rename, **AI 标题** (asks Alma to retitle the conversation from its messages with its tool model), move, favorite (and pin the favorite), pin to one of Alma's three sidebar slots, open in Alma, **删除会话** (two clicks, moves the conversation to Alma's recycle bin), and **项目卡片与设置**. |
| Context usage | Composer hint, bottom right | How full the thread's context is for the model it would run with, as a percentage; click it for the token numbers and **压缩上下文**. See [Context usage and compaction](#context-usage-and-compaction). |
| Usage statistics | Rail footer **用量** | Alma's own usage totals for today, the last 7 days, this month or this year: tokens, estimated cost, messages, a daily or monthly column chart, the busiest models, lifetime compression **节省** and a **存储** section with the local data footprint and cloud-sync state. See [Usage statistics](#usage-statistics). |
| Model providers | Rail footer **模型** | Alma's configured providers, read-only: each one's name, type, enabled state, whether a key is present, its enabled/total model count, and a cached expansion of every model with its context window and vision/tool/reasoning capabilities. See [模型供应商](#模型供应商). |
| Gallery | Rail footer **图片** | Alma's cached images in a paged, read-only grid: each tile's thumbnail (drawn from a data URL, never an absolute path), filename, dimensions and time, its conversation, **打开会话**, and **加载更多**. See [图片库](#图片库). |
| Connections | Rail footer **连接** | Alma's integrations in one read-only list: GitHub, 飞书, Telegram, Discord, mail accounts, cloud sync, the Claude subscription, Copilot and paired remote computers — each a state word, a short detail and a count, with a refresh and a retrying error state. See [连接](#连接). |
| Extensions | Rail footer **扩展** | Browse Alma's native plugins and prompt apps in two sections, with each item's name, description and enabled state. See [扩展](#扩展). |
| Alma status | Rail footer **状态** | Alma's reported mood, energy, fatigue, wakefulness and day or night. See [Alma 状态](#alma-状态). |
| Prompt library | Composer **提示词** | Alma's saved prompt templates: search them, insert one into the composer, and create, edit or delete them. See [Prompt library](#prompt-library). |
| Orchestration | Rail footer **编排** | Alma as a background agent: today's budget, dispatch a task, watch recent runs, follow up on a running one, stop one, answer the approvals they wait on, and open a run's own conversation. See [Orchestration](#orchestration). |
| Routines | Rail footer **编排** → **例行** | Alma's scheduled agents beside the background runs: each job's schedule, next run and last result, a switch to enable or disable it, a two-click run now, and its recent runs with the conversation each used. **新建例程** adds one with a name, prompt, schedule and enabled switch; **编辑** reuses that form prefilled; **删除** takes two clicks. See [Routines](#routines). |
| Boards | Rail footer **编排** → **看板** | Alma's task boards: each board's per-column counts and needs-you mark, board-level **＋ 新建看板** for the current project (parallel 0), **改名**, and a two-click **删除** (its cards and attachments go; running chats continue), plus its cards grouped by column with each card's agent, body and chat status, **查看** for the card's screen, a column picker to move it, a two-click **运行** to start it, **发送** to hand it more work, **编辑** to change its title and body, a two-click **删除** to remove it and **＋ 加卡片** to add one. See [Boards](#boards-看板). |
| Swarms | Rail footer **编排** → **蜂群** | Alma's herdr swarms: whether herdr is online and which agents it can start, then each swarm's member, working, waiting, blocked and done counts. Expanding a swarm shows its members (name, role, state, agent/model, current activity, unread count and brief) and its newest board messages (`@author`, time, text, channel), with a **刷新** that re-reads only that swarm. An **在蜂群发言** box at the bottom posts a message as you, optionally to a channel, after a two-click confirmation. See [Swarms and herdr](#swarms-and-herdr-蜂群). |
| Herdr workspaces | Rail footer **编排** → **终端会话** | The herdr workspaces and the coding chats open in them, plus **休眠终端**: the panes Alma parked, each with its agent, folder and sleep time, and a two-click **唤醒** that resumes it. See [Herdr workspaces](#herdr-workspaces-终端会话). |
| Skills | Thread menu **技能库** | Browsing Alma's skill library: search by name or description, see where each skill came from, read its markdown body, and switch it on or off. See [Skill library](#skill-library). |
| Memories | Thread menu **记忆** | Alma's stored memories: a paged list with each memory's source, durability and tags, the embedding model status beside the search box, semantic search on Enter, and writing a new memory, editing or deleting one. See [Memories (记忆)](#memories-记忆). |
| Recycle bin | Rail footer **回收站** | Alma's deleted conversations: each row's title, message count, deletion time and 30-day expiry, with **恢复** in one click and **永久删除** after a two-click warning, plus loading, empty, failure-and-retry states and a refresh. See [Recycle bin](#回收站-trash). |
| Project card and run configuration | Chat header `▤` and thread menu **项目卡片与设置** | Four tabs: the project card (brief, focus, resume links), the run configuration (preferred agents and skills, default model and reasoning effort, and the tool/model/agent/MCP boundary), Alma's agents (discovered coding CLIs and managed profiles, with run counts), and the task graph with its write operations. See [Project card and run configuration](#project-card-and-run-configuration). |
| Task graph | Project dialog **任务图** tab | Alma's per-project plan: progress, title and goal, the block in progress, each task's status and dependencies, and each block's status, type, run and review counts and blocked reason. **领取下一步** shows Alma's work packet; implementation blocks submit a report or block/unblock; review blocks post a verdict; open review notes are resolved; the whole plan can be reset or archived after two clicks. See [Task graph](#任务图-task-graph). |
| Commands | Command Palette | `Alma: 刷新` (refresh catalog and models), `Alma: 查看运行中的会话` (notification listing running sessions). |
| Settings | Settings → Plugins → Alma Console | See [Settings](#settings). |
| `mcpServers` (optional, local build only) | Settings → MCP servers → *From plugins* | Offers `bridge/server.mjs` to agents Orca launches. See [MCP bridge](#optional-mcp-bridge-for-agents-orca-launches). |

## Requirements

| For | Need |
|---|---|
| The plugin | Orca desktop **≥ 1.4.276** (the `mcpServers`, `statusBarItems`, `settings`, `customEditors` and `newFiles` contributions it declares all need at most this; verified with 1.4.284 only). |
| The plugin | Alma running and reachable at the `baseUrl` setting (default `http://127.0.0.1:23001`). The plugin talks to Alma's HTTP API and WebSockets directly; it does **not** need the `alma` CLI. |
| The plugin | A worker Node with a global `WebSocket`. Orca 1.4.284 embeds Electron 45.4.1 / Node 24.22.3, which has it. Other Orca versions in the supported range were not checked. |
| The optional bridge | Node **≥ 18** (the MCP SDK's floor) and the `alma` CLI at `~/.local/bin/alma`, or wherever `ALMA_BIN` points. |
| Building the local install directory | Node ≥ 18; no npm packages. |
| Developer type-check | TypeScript 5.9 and `@types/node`, installed dev-only into the ignored `.local/dev/` (see [Verifying a build](#verifying-a-build)). |

The plugin UI strings are in Chinese; this README is in English.

## Install the plugin (no bridge)

The tracked manifest is portable: it has no absolute paths, so the plugin installs on its
own and asks for nothing beyond its own code.

**From a folder (this checkout):**

```bash
orca plugin validate plugin          # offline; never runs plugin code
orca plugin install  plugin          # exit 3 → read the grants → see Approval flow
```

Prefer installing from the generated bundle: `node scripts/build-local.mjs --without-mcp`
writes `.local/alma-console/` with only what an install needs. `plugin/` is the source tree
and also holds developer files — `src/*.test.ts` (run by `orca plugin test`), the live smoke
harness `src/smoke/` (developer-run against a real Alma) and the Orca-generated `.orca/`
(typings, screenshots). None of them is imported by `src/worker.ts`, so an install made from
`plugin/` directly, folder or GitHub tree, ships them as inert files — but they are hashed,
and the typings change whenever they are regenerated. The generated bundle, not `plugin/`,
is therefore the build that gets verified.

**From GitHub** (a tree URL installs that subfolder; the manifest is not at
the repository root):

```bash
orca plugin install https://github.com/Mike666wq/orca-alma/tree/main/plugin
```

Confirm with `orca plugin list`: the plugin appears as `local.alma-console` from a folder
(or `<owner>.alma-console` from GitHub) and should be `running`.

## Approval flow (exact)

Anything that runs code needs explicit approval; Orca never installs it silently and this
repository never approves on your behalf. `scripts/build-local.mjs` only generates files —
it never runs `install`, `dev load`, or `--approve`.

1. Install without `--approve`:

   ```bash
   orca plugin install .local/alma-console        # or: orca plugin install plugin
   ```

   It exits **3** (`approval_required`) and writes nothing. The error lists what the plugin
   would be granted and the exact command to re-run, ending in `--approve <fingerprint>`.

2. **Read that list before continuing.** For this plugin it is:

   - execution `trusted-worker`: *"Runs its own code in a separate Node.js process on the
     Orca host, with your user account's access to that machine."*
   - capabilities `storage:own`, `settings:own`, `notifications:show`
   - contributions: panel, commands, custom editor, new-file kind, status bar item — and,
     for the local build, `mcpServers alma (node <path>/bridge/server.mjs)`
   - the publisher (`local` for a folder) and, for Git installs, the source repository

   `node scripts/build-local.mjs --validate` prints the same list offline, from
   `orca plugin validate`.

3. Only when you want exactly this plugin with exactly this access, re-run the command Orca
   printed, fingerprint included:

   ```bash
   orca plugin install .local/alma-console --approve <fingerprint-from-step-1>
   ```

Exit codes for every `orca plugin` command: `0` ok · `1` error · `2` the plugin is invalid
(`plugin_invalid`) · `3` approval is needed (`approval_required`, or `approval_stale` when
the fingerprint no longer matches). `plugin check` uses `1` for a failed check instead.

The fingerprint is bound to the plugin, its version, its files and its access. Any change —
a source edit, a version bump, a new capability or command, a different `mcpServers` path —
needs a new one, and `orca plugin update` asks again for new access. Rules of thumb:

- Never pass a fingerprint Orca did not just print for that exact install.
- Never approve as part of a script, Makefile or agent run; approval is a person's decision.
- `plugin_system_disabled` means someone must click **Turn on plugins** in Settings → Plugins.
- To stop using it: `orca plugin disable <plugin-key>` or `orca plugin uninstall <plugin-key>`.

For iterating on the source, `orca plugin dev watch plugin` loads the folder as a
*development folder* (Settings → Plugins), overriding an installed plugin with the same key;
it needs the same approval and prints the `dev reload … --approve` command itself. Later code
edits run without asking again; new access does not.

## Using it

### Editor Workbench

The Workbench is the custom editor **Alma 会话工作台**, served by `src/chat.html`. Open it
either way:

- **Tab-bar + menu** → **Alma 会话工作台**, or
- **Command Palette** (`⇧⌘P` / `Ctrl+Shift+P`) → type **Alma 会话工作台**.

Either creates an untitled `*.alma-chat` file in the active workspace and opens it in the
editor area, where you get the full layout: a project/thread explorer on the left (collapses
to a drawer under 630 px), the transcript in the middle, and the composer at the bottom.
Opening any `*.alma-chat` file from a workspace lands in the same editor; the view toggle
next to *Source* switches back to the raw (empty) file. The file itself is only a tab to host
the editor — the conversation lives in Alma, and the Workbench does not read or write the
file's text.

The explorer lists what Alma's API returns, not every thread in Alma's database: Alma can
leave out team and cron threads, and a project's thread counter can be higher than the number
of threads listed under it.

Composer: **Enter** sends, **Shift+Enter** is a newline. The model button on the left picks
the model for the next message (*Alma 默认模型* leaves the choice to Alma). While Alma
generates, the reply is drawn into the transcript as text chunks arrive over the WebSocket,
and replaced by Alma's stored message when the turn ends; an Alma that sends no chunks falls
back to the event-driven and 5-second refresh. The `···` menu
renames a thread, asks Alma to retitle it from its own messages (**AI 标题**:
`POST /api/threads/:id/regenerate-title` through `alma.thread.retitle`; Alma writes the title
itself and answers only `{title}`, which the header and the sidebar take), moves it to another
project, favorites it (and pins that favorite to the top
of the favorites list), pins it to one of Alma's three sidebar slots, or opens it in the Alma app
(**在 Alma 中打开**: the worker runs `/usr/bin/open alma://thread/<id>` on that click, with
the id as the single argument; only macOS registers the scheme, so elsewhere the item fails
with a message). **■ 停止** stops the running turn; it needs the live WebSocket and is
disabled while offline.

### Attachments and images

**＋ 附件** opens a small form that takes a **local file path** (`~/Pictures/shot.png`,
`/tmp/report.pdf`; a leading `~` is expanded). **添加** inspects the path and, if it is a
readable regular file up to 50 MB, adds a chip above the draft with its name, size and whether
it will go as an image or a file. A path that cannot be attached (missing, a directory, empty,
too large) is reported in the form and adds nothing; **Enter** adds, **Escape** closes the
form. Up to 10 files ride one message, with or without text; the send button is enabled by an
attachment alone.

The design follows from what an Orca frame can do. A panel or editor frame cannot open a file
dialog, read a file, or carry more than 64 KiB per request, so the composer sends **paths**:
the worker inspects them, reads the bytes, and uploads them through Alma's own endpoints —
`POST /api/attachments/image` for images, `POST /api/attachments/file` for everything else.
The turn itself then goes over the WebSocket as `generate_response` with Alma's own part
shapes (`{type: "file", mediaType, url, filename}` for an image, `{type: "text", text:
<uploaded path>}` for a file), the thread's normal tool selection (`tools: ["__auto__"]`) and
the chosen model, exactly as Alma's own composer would send it. Text-only messages still take
the plain HTTP path.

In the transcript an image draws as a thumbnail with its filename. The frame's content policy
allows only `data:` images, so the worker fetches the gallery copy
(`/api/gallery/cache/<file>`) and hands the panel a `data:` URL, capped at 600 KiB; a larger or
missing image falls back to a filename chip. Other attachments keep the one-line
`附件 · <path>` note Alma records for them. Pending chips are kept in memory only: storage
refuses values over 256 KiB and the draft is written on every keystroke, so attachments do not
survive closing the panel — which is the right outcome for a stale path.

### Searching messages

The explorer's search box does two things. As you type it filters the listed threads by
title, without asking Alma. After a quarter-second pause it also asks Alma's full-text index
(`GET /api/search/threads`) and draws a **消息匹配** section above the projects: each row is a
thread whose messages matched, with its project, how many messages matched, and the first
snippet. **Enter** opens the first match, and a row opens its thread even when the catalog
has not listed it. A query shorter than two characters stays local; a failed search (an Alma
too old for the endpoint, or a query the server refuses) is shown in the section instead of
results, and the title filter keeps working. The worker asks for metadata only
(`metadataOnly=1`) plus two snippets per thread, so the reply stays small.

### Pins and favorites

The `···` menu writes the same flags Alma's own sidebar writes. **收藏** sets `isFavorited`
(and unfavoriting also clears the favorite's pin, as Alma does); **置顶收藏** sets
`isFavoritePinned` with the next `favoritePinnedOrder`; **固定到侧栏** uses the first free of
Alma's three `sidebarPinSlot` slots, or clears the thread's slot. All of these go through
`PUT /api/threads/:id` (favorites) or `PUT /api/threads/:id/sidebar-pin` (slots) with
`skipUpdatedAt`, so favoriting does not push a thread to the top of a recency list.

The explorer draws **已固定** for the threads in the three slots (in slot order) and **收藏**
for the other favorites (pinned favorites first, then by recency), above **全部会话** and the
projects; the project lists still mark favorites with a star. A thread can be in both a slot
and the favorites list — it is shown once, in **已固定**. If all three slots are taken, the
Workbench asks you to unpin one rather than silently replacing another thread; Alma's own
window offers a slot picker for that case. The worker refreshes the catalog after each write,
and Alma's `thread_updated` broadcast keeps its window and this panel in step.

### Tool approvals

Alma asks before it runs a shell command its analyzer flags, before an ACP provider's tool
call, and before programmatic tool calling (`run_script`) — unless `security.autoApproveToolRequests`
is on in Alma, the thread is a subagent, cron or channel thread, or an *always allow* grant
already covers the command. When a request is waiting, the Workbench draws a card above the
composer with Alma's own title and message (command, risk level, what it may modify) and three
buttons:

- **允许一次 / Allow** (`allow_once`) — this call only.
- **本会话始终允许** (`allow_always`) — also persists Alma's grant for that thread and command, so
  the same call stops asking **in this thread**. This is the same grant Alma's desktop dialog
  writes, and it is keyed per thread: the same command in another thread asks again. The label
  says so, because the plugin's own project rules (below) are what carry across threads.
- **拒绝 / Deny** (`deny`) — the tool call fails with `Command denied by user.` and the turn
  continues. Denying first opens a small box: **直接拒绝** sends the plain deny, and
  **拒绝并说明** sends `deny_with_reason` with what you typed (trimmed, at most 800 characters,
  as Alma itself caps it). Opening the box decides nothing, and empty text falls back to a
  plain deny.

If the pending list cannot be read, the panel now says so above the composer with a **重试**
button instead of showing nothing; an Alma too old to have the endpoint stays silent. The same
applies to the question list.

A request from another thread is still listed, with its thread title as a button that switches
to it. The status bar shows `Alma · 待批准 N` while anything waits, and the decision is posted
back through Alma's own channel (`POST /api/handoff/tool-approvals`), so the request settles
everywhere: answering in the Workbench closes Alma's desktop dialog, and the other way round.
The worker follows `/ws/handoff/tool-approvals` for live requests and fetches the pending list
when it connects, so requests raised while the panel was closed appear too. Requests time out
in Alma after 12 minutes and are denied automatically; a card whose request is already settled
says so and disappears. With `notifyOnApproval` on, a desktop notification named **Alma 等待批准**
fires for each new request.

The card otherwise remains a decision surface, not a policy editor: apart from the two-click
**记住此命令** / **记住并允许这一次** actions on eligible local requests (see below), Alma still
decides *whether* to ask, and its settings and grants remain the source of truth. Remembering never
implicitly approves the current request.

#### Project approval rules

The project dialog's **批准规则** tab adds the plugin's own allowlist for two fixed, read-only
commands whose operand is the project's verified absolute path:

- `/bin/ls -la '<project path>'`
- `/bin/pwd && /bin/ls -la '<project path>'`

The path comes from Alma's own workspace row, must be canonical and absolute, and is quoted as a
single POSIX shell word (a `'` becomes `'\''`). The panel shows the full command and a **复制**
button, so the same command can be sent to a project thread as-is. Nothing that depends on the
working directory, no arbitrary prefix or suffix, no glob, no script, no write and no network
command is offered. Git in particular is never offered: it may execute repo-configured hooks or
external helpers.

Rules are scoped to the **normalized Alma service address, the project and the directory**. They
are stored in the plugin's own `storage` under `alma.approval.rules.v3` as
`services[scheme://host[:port][/prefix]].projects[workspaceId]`, with each project recording
`enabled`, its `scope` (`rules` or `readonly`), its `rules`, and the bounded `autoCount` /
`recentAuto` receipts. Each rule records the absolute `path` it was created for. The same
`workspaceId` on another Alma instance never inherits them, and stores written before path binding
existed (`v2`, context-free `pwd`; `v1`, workspace id only) are ignored rather than migrated or
enabled; a project written before the scope existed is read as `rules`, never silently broadened. If Alma reports a different path for the project
(moved or changed directory), the old rule is shown as **路径已变化**, matches nothing, and must be
re-added; re-adding the operation refreshes the rule to the current path. Rules are not Alma grants,
and the feature never writes `allow_always`, changes Alma settings or extends Alma's permissions.

##### Remembering one real command

0.35.0 adds a second rule kind, a **stored command**. It can only be created from a real pending
request shown on an approval card, and only by the person: **记住此命令** saves the rule while the
current request still follows the normal flow, and **记住并允许这一次** saves the rule and allows
just this request once. Both are two clicks: the first click only reveals the exact command that
would be saved, and nothing is sent until the second click confirms. Remembering alone never posts
a decision; the combined action posts exactly one `allow_once`, and only after its own second
click. A failed save leaves the approval card and the request exactly as they were.

A pending request can be remembered only when it is in Alma's own pending list
(`GET /api/handoff/tool-approvals`), is a local `bash` request of type `warning` with an explicit
`riskLevel` of `medium` and `metadata.mightModifyFiles: false`, comes from a local interactive or
per-project thread (`thread-send` included), and its command is non-empty, at most 2000
characters and free of newline, NUL, other control characters and DEL. The exact text is stored,
including the absolute path; the worker does not parse the shell and never matches a prefix,
suffix, glob or regex. High-risk, write-classified, ACP/script, channel/cron/other-origin requests
cannot be remembered, and a forged, stale or already-settled `requestId` is refused with nothing
written to the store.

Stored commands are saved under the same service + `workspaceId` and shown with the directory
they were created in, but that directory is display-only: matching is byte-for-byte on the
command text. A changed project path therefore disables catalog/directory rules but does not
affect a stored command. Every thread of that project on that Alma service is covered; nothing
from another project or another service is. Once the project switch is on, an identical command
is answered with exactly one `allow_once`, exactly as a catalog rule is, and a revoke or **清除**
returns that text immediately to manual approval. The rules tab lists stored commands with
**记住的命令** and their full command, and **撤销** removes one. **清除全部规则** takes two
clicks: it revokes every rule, turns the project switch off and returns the scope to
仅记住的命令, so re-enabling later starts from the narrow default. The control only appears when
there is something to clear.

##### The two scopes

0.43.0 separates *which requests the switch covers* from *whether the switch is on*. A project
stores `scope` beside `enabled`:

- **仅记住的命令** (`rules`, the default) — only the rules listed in the tab are matched: the fixed
  read-only project commands and the exact command texts remembered from approval cards.
- **Alma 判定的只读命令** (`readonly`) — any request that passes every safety gate below is
  answered once, even when its exact command text was never saved. This is what makes routine
  project work stop asking without having to remember each command by hand.

`readonly` is opt-in and needs an explicit confirmation: the first click on the option only
reveals what it will do, and nothing is written until **确认开启只读命令自动批准** is pressed. The
handler also requires `confirmReadOnly: true`; a request without it is refused, so the panel
cannot turn it on by accident. Turning it on also turns the project switch on, because a scope
that is never applied would be misleading. Switching back to 仅记住的命令 needs no confirmation,
narrows immediately, and a request that matched under the broader scope but commits after the
switch is left to the person. **清除** resets both the rules and the scope, so re-enabling later
starts from the narrow default rather than silently restoring the broad one.

`readonly` does not skip a single safety gate: the request is still re-read from Alma's own
pending list, the thread and its project are still read fresh, and it must still be local or
`thread-send`, `bash`, type `warning`, risk `medium`, explicitly non-writing, and on the current
service. It skips **only** the final exact-text test, because those gates are what qualify the
request. This means its correctness depends on Alma's classification: a command Alma labels
`medium` and non-writing but that in fact writes would be auto-approved. Treat it as trusting
Alma's read-only analysis for this one project, not as a sandbox. Writes, high-risk requests,
ACP tools, other origins, other projects and other Alma services keep asking.

Every automatic approval is recorded as a bounded receipt under the project — a counter and the
most recent entries (newest first, at most 20), each holding only the time, the operation id
(a catalog id, `stored-command`, or `safe-readonly`) and the command flattened to one line and
truncated to 160 characters. The full request body and message are never stored. A failed
receipt write never undoes an approval Alma already accepted. The rules tab lists them as
**最近的自动通过（累计 N 次，显示最近 M 条）**. Because a broad-scope approval happens before the
card is drawn, that list is the after-the-fact record — check it if you want to know what was
answered.

When a request arrives on `/ws/handoff/tool-approvals` (or is found by the reconnect snapshot),
the frame is treated only as a hint. The worker may answer it only when **all** of these hold:

- the request is re-read from Alma's own pending list (`GET /api/handoff/tool-approvals`); a
  forged, stale or already-settled frame has no effect;
- its source is `bash`, its type is exactly `warning`, Alma records an explicit
  `riskLevel` of `medium`, and `metadata.mightModifyFiles` is exactly `false`. These are the
  values Alma's analysis branch produces for the absolute-path reads above when no tool model is
  configured; a missing value, `safe`/`low`, `high`/`danger` or a write-classified request is not
  covered;
- its `metadata.source` is absent (local interactive) or exactly `thread-send`, the origin Alma's
  own `alma thread send` / `alma thread spawn` gives work started in another project thread.
  Any other present value — channel, cron, heartbeat, dispatch, routed, steering, … — is
  self-declared and is not trusted here;
- it carries a valid `requestId`, `threadId` and `metadata.command`;
- Alma's `/api/threads?ids=` proves that thread's `workspaceId` and that the project has rules
  enabled on the current service. A catalog operation rule must also still match the project's
  current path, and the request's command must equal the exact rendered catalog command. A stored
  command rule ignores the current path and requires **byte-for-byte equality** with its saved
  text (no prefix, suffix, whitespace normalization, regex or shell parsing);
- a fresh read of the policy and of Alma's workspace path immediately before answering still finds
  the same rule enabled on the same service, the same directory for an operation rule (or the
  same service and project for a stored command rule), and the same exact command — a revoke,
  disable, clear, path change or Alma address switch that landed after matching wins and leaves
  the request to the person. Under the `readonly` scope this re-read instead proves the switch is
  still on, the scope is still `readonly`, and the project still has a verified absolute path; a
  switch back to `rules` in the meantime also wins.

A match posts exactly one `{action: 'allow_once'}` and removes the card; the worker announces
`alma.approval.auto` and `alma.approval.resolved`. Duplicate `show` frames are answered once,
the attempt count is capped, and a settled request is never redrawn. Anything unprovable — a
missing thread, a thread with no workspace, a missing rule under the `rules` scope, an
ACP/script/channel request, a missing/`safe`/`high` risk, a missing non-write flag, a
non-`warning` type, an unknown origin or a changed path — falls back to Alma's original manual
approval. The panel separates **会被自动覆盖** (enabled, current path, local/thread-send, medium
non-write, plus the exact command under `rules`) from **仍然需要人工处理** (everything else) so the
person can see which routine request will be answered and which will still ask.

Ephemeral bookkeeping (pending lists, dedupe, attempts) is keyed by service + request. When the
configured address changes, the worker closes the old sockets first, clears that state, posts
empty lists, and refuses to commit a match or accept the old service's late callback against the
new one. Rule reads and writes name the service the panel loaded; a write still naming the old
address is refused rather than applied to the new service.

The tab explains, before the switch, the exact service and project (rules apply to **all threads**
in that project on that service), the exact operation and its command, and the directory
requirement (only commands that do not depend on a working directory are offered). Changes
broadcast `alma.approval.rules.changed` only for the current service; the panel ignores a state
belonging to another service.

### Answering Alma's questions

Alma's `AskUserQuestion` tool stops a turn until the user answers, and until 0.7.0 that prompt
existed only in Alma's own window. The Workbench now follows Alma's user-question channel
(`/api/handoff/user-questions` and `/ws/handoff/user-questions`) and draws each pending request
above the composer:

- Every question shows its header and text. Its options are buttons — one choice, or several
  when Alma marks the question `multiSelect` — and an option's description is shown beneath its
  label. A question that allows a custom answer gets a text box; a secret question masks it.
- **提交回答** stays disabled until every question has a picked option or custom text. The
  answer is posted as `{action: 'accept', answers: [...]}` with one entry per question, in
  Alma's order; a custom answer overrides the picked labels there, exactly as in Alma's own UI.
- **拒绝回答** posts `{action: 'decline'}` and the turn continues without an answer.

A request from another thread is still listed, with its thread title as a button that switches
to it. The status bar shows `Alma · 待回答 N` while anything waits (or `Alma · 待处理 N` when
approvals and questions are both pending), and a decision made in Alma's window or by Alma's
timeout removes the card here. The worker fetches the pending list when the socket connects, so
questions raised while the panel was closed appear too. With `notifyOnQuestion` on, a desktop
notification named **Alma 等待回答** fires for each new request.

Alma still decides when to ask: subagent, cron and channel threads decline these prompts
automatically, and the default timeout is 10 minutes (30 at most). The Workbench only displays
the request and returns the answer.

### Branches, versions and regeneration

Each message in the transcript grows a small action row on hover (or on focus, and always on
touch screens), matching what Alma's own window offers:

- **Version arrows** — `‹ n/m ›` appears on a message Alma stores several alternatives for: a
  regenerate, an edit or a retry keeps its version beside the original in the same slot, and
  only one sits on the thread's active path. The arrows post
  `POST /api/messages/:messageId/switch-version` with `{direction}`, and the worker then
  re-reads the thread, so the transcript shows whichever version is now active. Alma leaves
  the path untouched if the message it is asked about is not on the active path, so the arrows
  are drawn only for messages the history returned.
- **重新生成** on an assistant reply re-runs the turn that produced it, replacing that reply in
  place even when it is not the thread's last message. **重试** on a user message re-runs from
  that point: Alma treats a `retryOfMessageId` naming a message before the trailing one as a
  fresh branch of the turn, and one naming the trailing user message as a plain regenerate.
  Both go over the thread WebSocket as a `generate_response` frame — the same channel Alma's
  own window uses — with the composer's chosen model when one is picked. The frame always
  carries `tools: ['__auto__']`: without a `tools` array Alma runs the turn with **no** tools
  rather than falling back to the thread's stored selection, so the auto sentinel is what keeps
  a regenerate behaving like a normal turn.
- **分支** copies the conversation up to and including the chosen message into a new thread
  (`POST /api/threads/:id/branch` with `{targetMessageId}`). The worker maps the thread Alma
  returns, the panel lists it and switches to it. A thread Alma reports a `parentThreadId` for
  is drawn in the explorer with a `⑂` marker whose tooltip names its parent.

Every action is disabled while a turn runs or another message action is in flight, so two
writes cannot race. Alma's own window and this panel stay in step through the usual
`thread_updated` broadcast and the panel's refresh.

### Project card and run configuration

The header's `▤` button (and **项目卡片与设置** in the thread menu) opens the active project's
Alma-native settings in four tabs. Everything it shows is what Alma itself stores; the
plugin writes it back through the same endpoints Alma's own window uses.

- **项目卡片** — the brief, the focus, and the resume links Alma keeps for a project. Each
  resume entry is an `alma://kind/id` deep link (a thread, a skill, an agent…) with a label
  and a note. The panel refuses any other URI before it is sent, and the worker refuses it
  again at the trust boundary, because Alma silently drops entries it cannot open. Saving
  posts `PUT /api/workspaces/:id/project-card` with `{brief, focus, resume}`.
- **运行配置** — the preferred agents and skills, the default model and reasoning effort
  (`minimal`, `low`, `medium`, `high`), and the restriction boundary: tools, models, agents
  and MCP servers that a run in this project may not use. Lists are typed as comma- or
  newline-separated text and trimmed. Alma replaces this configuration wholesale, so the
  worker reads the current one first and merges the edited fields over it — fields the panel
  does not show (completion templates, for instance) survive a save. An emptied list deletes
  that field rather than storing an empty array.
- **Agent** — Alma's discovered coding CLIs (`GET /api/agents`: name, binary, version,
  installed or not) and the managed profiles from Alma's settings (`name`, summary, focus,
  model, execution mode, built-in or not, enabled or not), beside the runtime's running,
  completed and failed counts. Under them, **正在运行的子代理** lists the tasks in Alma's
  `running` array (description, `model · 已运行 N 分钟`, status), up to 20. **查看** opens the
  task in a dialog (`alma.agents.task`, `GET /api/agents/tasks/:id`) with its meta, prompt,
  result and the last 60 messages; **继续任务** needs two clicks and sends
  `alma.agents.resume` (`POST /api/agents/tasks/:id/resume`, no body), which starts a new run
  of that subagent in its parent thread. Below that, **最近任务** lists Alma's `recent` array —
  the 20 most recently finished subagent tasks (completed or failed), newest first — each with
  its description, a 成功/失败 badge, `model · 完成于 <time>`, the error when Alma sent one, and
  the same **查看** dialog. Profiles are **read-only here on purpose**: Alma
  writes them only by replacing its whole settings object, which also holds relay tokens, so
  the panel points to Alma's own settings instead of carrying that write.

### 任务图 (task graph)

**任务图** is the project dialog's fourth tab: it draws Alma's per-project task graph and
offers the same claim, submit, review, block, resolve, reset and archive operations Alma's
own plan mode has. The worker reads the workspace row first
(`GET /api/workspaces/:id`) for its absolute `path`, then asks
`GET /api/plan?dir=<encodeURIComponent(path)>`; an unknown directory answers `exists:false`,
while a 400 or 404 from the plan route is reported as a failure rather than as "no plan".
Every write starts from that same workspace→directory helper, so no route guesses a path.

- Progress is `已完成 done / total` with a matching bar. The summary carries Alma's plan
  title, its goal, and the block in progress (`进行中：T2:B1`). Each task shows a status chip,
  its id, its title and `依赖：…` for its dependencies. Each block shows a status chip, its
  type (`实现` / `评审`), its title, `第 n 次` once it has run, `评审 n 次` for a review block,
  and its blocked reason when Alma reports one. An open review note is reduced to
  `有未处理的评审反馈`: the note's own text never reaches the panel.
- The top toolbar has **领取下一步** and **刷新任务计划**. A claim shows Alma's work packet in
  a scrollable `<pre>` filled with `textContent` (so instructions that look like markup stay
  text), the block ref, and whether it was already claimed; a feedback claim says
  `这是评审反馈返工` and names the feedback id instead of a ref. A `kind:"none"` answer shows
  Alma's reason. Nothing is claimed until the button is pressed.
- An implementation block offers **提交报告** (an inline report textarea) and **标记受阻**
  (an inline reason field); a blocked block offers **解除受阻** instead. A review block offers
  **评审** with a `通过` / `要求修改` select and an inline notes field; `要求修改` cannot be
  submitted without notes. When an open review note exists, **处理评审反馈** takes an inline
  rework report. Finished blocks offer no write.
- **重置计划** and **归档计划** each need two clicks. The first click arms the button, explains
  what will be lost, and disarms itself after four seconds; the second click writes. Archive's
  success notice says only `已归档` — Alma's archived machine path never leaves the worker.
- A refused write leaves the form and everything typed into it in place and prints Alma's
  refusal as Chinese (no plan, no open feedback, another thread owns the plan, a required
  report/notes/reason, an already-finished or unblocked block). A successful write shows a
  notice and re-reads the plan; the worker also schedules the usual catalog refresh.
- The write operations appear only for a plan that exists and whose read succeeded. An empty
  plan, or a failed read, hides **领取下一步**, every block action and reset/archive; only the
  read-only **刷新任务计划** stays. **保存** is hidden on the tab throughout.
- The worker maps defensively: a task without an id, or a block without a ref and a title, is
  dropped, counters and progress are clamped to non-negative integers, and one malformed row
  cannot hide the rest of the plan. A project whose Alma row has no directory returns an
  empty plan instead of guessing one. Refs are checked as `<taskId>:<blockId>` before any
  request; reports and notes are trimmed and capped at 20 000 characters, reasons at 500.
  Claim, submit and review answer with narrow results that carry no `reportPath` or
  `resultPath`; blocked and reset answer with the re-read plan; archive answers only whether
  the plan is gone. The tab never creates a plan.

### Skill library

**技能库** in the thread menu opens Alma's skill library. Rows are grouped by where Alma
found them: **内置** (bundled with Alma), **个人** (the person's own Alma skills folder),
and **Claude Code** (`~/.claude/skills`). The search box narrows the rows as you type.

- The list comes from `GET /api/skills`, scanned with the active project's folder in scope —
  the same call Alma's own Skills screen makes. A row's **body** comes only from
  `GET /api/skills/:id`, because the list endpoint strips it; it is drawn read-only as
  markdown with the same sanitizer the transcript uses.
- Each row's switch writes the one field Alma's own screen writes: `PUT /api/skills/:id`
  with `{enabled}`. The panel disables the switch while the write is in flight and keeps the
  row Alma returns. **Recan** (`↻`) posts `POST /api/skills/refresh` so skills added on disk
  appear without restarting Alma.
- Nothing is cached between open and reopen: every open re-reads the library. Deleting a
  skill is not offered — that removes files from disk, and Alma's own screen is the place
  for it.

### Context usage and compaction

The composer hint shows **上下文 N%** for the selected thread — how much of the model's context
window the conversation occupies, computed for the model the next turn would use (the draft's
choice, else the thread's own). Clicking it opens a small panel with the exact numbers (used,
window, output reserve) and a **压缩上下文** button; the thread menu carries the same action.

- The read is `GET /api/threads/:id/context-usage?model=…`. Alma requires the model, so the
  worker passes the draft's choice when there is one and otherwise reads the thread's own
  model first.
- Compaction posts `POST /api/threads/:id/compact`, which asks Alma to summarise the earlier
  messages with its summary model; Alma archives the originals to a new thread and keeps the
  recent ones. It is disabled while a turn runs, and the panel says what Alma reported
  (`已压缩 N 条消息，节省约 …`, or `没有可压缩的内容` for a short thread). A compaction can
  take a while, so the request gets the frame's full 120-second budget.
- The meter refreshes with every thread sync — after a send, after a run ends, when the model
  changes, and after a compaction — and hides itself when Alma cannot answer (an older Alma,
  or a thread it no longer has), so it never blocks the composer.

### Run supervision

Next to the context meter the composer hint shows a **运行** chip whenever the selected
thread has something to watch: a run in progress, a diff, recent file writes, live subagents or
missions, or a goal or loop. It reads **运行中 · 改动 N** while the thread is working and
**运行 · 改动 N** once it is idle. Clicking it opens a small panel with up to eight sections,
each dropped when empty except 目标 and 循环, which draw a creation form when there is neither:

- **状态** — Alma's run state, plus a line for each non-zero counter (后台命令, 后台任务, 排队消息,
  待恢复, 目标循环) and `结束于 …` when the thread has ended.
- **目标** — the goal's condition in full, its state, and how far it has got. The state reads
  运行中, 已暂停, 已达成 or 已停止; a paused goal still reports `active: true` in Alma's own
  reply, so the panel reads the pause stamp rather than that flag. When Alma counted them, the
  line `第 N 次评估 · M tokens` follows, then the last evaluation's reason.
  **暂停目标** pauses a running goal and **继续目标** resumes a paused one, each in one click;
  **清除目标** needs two clicks — the first arms it and relabels it 确认清除目标, the second
  clears it. **修改条件** opens the condition in place as a textarea with **保存** / **取消**;
  saving replaces the condition and starts no turn. A thread with no goal draws the same section
  as a small form instead: a condition, the hint 设定后 Alma 会立即开始工作, and **设定目标** —
  Alma creates the goal and starts working at once.
- **循环** — a running loop's prompt, `每 <interval> · 已运行 N 次` (the interval is Alma's
  milliseconds as whole days, whole hours, else minutes: `1d`, `2h`, `30m`) and the stop reason
  when there is one. **停止循环** needs two clicks, the first arming it as 确认停止循环. When no
  loop is running the section draws a form instead: a prompt, a whole-number interval with a
  分钟/小时 unit, and **启动循环**. Alma clamps the interval to whole minutes between one minute
  and one day, the first run comes one interval later, and Alma stops the loop by itself after
  seven days or 200 iterations. A value outside that range is refused before any request, with
  间隔需在 1 分钟到 24 小时之间.
- **文件改动** — the diff totals: `+additions −deletions，N 个文件`.
- **最近写入** — the most recent file writes and edits, newest first (up to 20).
- **正在运行的子代理** — live subagents with their task id and latest message (up to 10).
  **查看** opens that task in a dialog: its type, model and status, the prompt, the result,
  and the last 60 messages with each role and local time. **继续任务** needs two clicks (the
  first relabels it 确认继续任务) and sends `alma.agents.resume`, which starts a new run of the
  same subagent in its parent thread — so it costs a model call. Alma refuses with its own
  message while the task is running or the parent thread is generating, and the panel shows
  that message rather than retrying; a task in `running`/`created`/`resumed` hides the button
  and reads 任务正在运行 instead.
- **任务编队** — missions with status, run counts and the latest agent (up to 5).
- **待办** — Alma's own TodoWrite list, read-only and drawn last: `待办 N · 已完成 M`, one line per
  todo with `✓` completed, `▶` in progress and `·` anything else. The plugin never writes it. A
  failed read shows 待办读取失败 with a **重试** that asks only for the list again.

The read is `alma.thread.activity`, one request that fans out to Alma's
`GET /api/threads/:id/run-status` and `diff-stats` (both required) plus `file-writes`,
`subagents/live`, `agent-crew`, `goal` and `loop` (best-effort — a failure there only empties that
section). File content, edit strings and tool-call ids are never mapped into the reply. A second
request, `alma.thread.todos` (`GET /api/todos?threadId=…`), runs after it and draws 待办; its
failure empties only that section, never the panel. The panel polls every four seconds, and only
while the thread is working, the popover is open, or the first read for the thread has not landed
yet; an idle thread with a closed popover makes no requests. A failed activity read leaves the
chip visible with the error and a **重试** button.

The writes here re-read the thread afterwards: pause and resume are one `alma.thread.goal.paused`
request (`GET …/goal` first, because Alma requires the condition on the `PUT`; a thread with no
goal is refused with 还没有目标), clearing is `alma.thread.goal.clear` (`DELETE …/goal`), stopping
is `alma.thread.loop.stop` (`DELETE …/loop`), **设定目标**/**修改条件** are `alma.thread.goal.set`
(`PUT …/goal`, with `edit: true` for an edit), and **启动循环** is `alma.thread.loop.start`
(`PUT …/loop`). A successful write shows a short confirmation; a failed one shows Alma's error and
leaves the panel as it was.

The turns behind those counters — their duration, token split and tool calls — are listed by
[逐轮追踪](#逐轮追踪).

### 循环总览

**循环** in the rail's footer opens a small dialog listing every loop Alma's timer is running,
across all threads. It is one read-only request per open (`alma.loops`, `GET /api/loops`), plus one
more after each stop; nothing is cached between opens. Each row shows the thread's title, the loop's
prompt, and `每 <interval> · 已运行 N 次 · 下次 <time>`, where the interval is Alma's milliseconds
as whole days, whole hours, else minutes (`1d`, `2h`, `30m`) and the next run is the local time
Alma reports (or `—` when it reports none). **停止循环** needs two clicks: the first arms it and
relabels it 确认停止, the second sends `alma.thread.loop.stop` for that thread, shows
`已停止「…」的循环` and re-reads the list. While a stop is in flight every stop button is disabled.
The summary reads `N 个循环正在运行`, or `没有正在运行的循环` when none run; a failed read shows
Alma's error with a **重试** button. Alma stops a loop by itself after seven days or 200 iterations.

### MCP 服务器

**MCP** in the rail's footer opens a read-only dialog listing the MCP servers Alma has configured.
It is one request per open and per refresh (`alma.mcp.servers`), plus a re-read from **重试** after a
failure and one more per **读取** of a resource. Behind it the worker reads four Alma endpoints:
`GET /api/mcp-servers` for the configured servers (required — a failure or a non-array reply is the
request's error, with Alma's own message), and the best-effort `GET /api/mcp-client/status`,
`GET /api/mcp-client/tools` and `GET /api/mcp-client/resources` for each server's runtime state, its
tools and its resources. A failed status read leaves every server drawn as 未连接 with zero counters;
a failed tools or resources read leaves no expandable rows or resources. None of the three fails the
dialog.

- The summary reads `N 个服务器 · M 个工具` (M counts the tools the read returned), or
  `Alma 还没有配置 MCP 服务器` when Alma has none.
- Each row, in Alma's order, shows the server's name, a badge (已连接, 未连接, 连接中, else Alma's own
  status word), and a muted line with its transport word (`stdio` or `http`, only when Alma gave one)
  and `N 个工具 · M 个资源`. Alma's last error, when it has one, is drawn under the row in red.
- **工具** on a row that has tools expands that server's tools — each tool's name and its one-line
  description — and a second click collapses it. The tools came with the same read, so expanding
  never asks Alma again; **↻** re-reads every list and collapses every expansion.
- **资源** on a row that has resources expands that server's resources — each resource's title (or
  name), its uri in monospace, and a muted `mimeType · N 字节` line (the size only when Alma gave
  one) — without asking Alma for anything. **读取** then reads that one resource
  (`alma.mcp.resource` → `POST /api/mcp-client/resources/read` with `{serverName, uri}`) and draws
  its text in a wrapped monospace box with its newlines kept, up to 4000 characters. A binary
  resource is reported by its size only (`二进制内容（N 字节），不显示`): its blob never crosses. A
  second click on **读取** collapses the box from the cache without another request; a failed read
  draws Alma's own message with its own **重试**, which reads again. Expanding 资源 never asks Alma
  anything; only **读取** does. **↻** drops every expansion and cached read as well.

The worker keeps at most 50 servers, 300 tools and 200 resources, and bounds every string. It never
carries a server's command, args, url, headers or env, a tool's input schema, or a resource's id and
annotations: any of those can hold a token.

### 模型供应商

**模型** in the rail's footer opens a read-only dialog listing the model providers Alma has
configured. It is one request per open and per refresh (`alma.providers`), plus a re-read from
**重试** after a failure, over one Alma endpoint: `GET /api/providers`. A failure or a non-array
reply is the request's error, with Alma's own message.

- The summary reads `N 个供应商 · M 个已启用模型` (M counts the models Alma lists as enabled), or
  `Alma 还没有配置模型供应商` when Alma has none.
- Each row, in Alma's order, shows the provider's name and a badge (已启用 or 未启用), then a muted
  line with Alma's type word (`deepseek`, `custom`, …), `N/M 个模型` (enabled of all) and whether a
  key is configured (已配置密钥 or 未配置密钥).
- **模型** on a row expands that provider's models from the same read: each model's name, its id
  when it differs, a 已启用/未启用 badge, and a muted line with the context window (`上下文 1.0M`)
  and the capabilities Alma reports (视觉, 工具, 推理). An enabled model Alma did not list as
  available is still drawn, without capabilities. Expanding never asks Alma again, and **↻**
  collapses every expansion.

The worker keeps at most 50 providers and 300 models, and bounds every string. It never carries a
provider's api key, base URL, custom headers, ACP command or account ids: a row only says whether a
key is present. Nothing here writes; enabling, disabling or adding a provider stays in Alma.

### 连接

**连接** in the rail's footer opens a read-only list of Alma's integrations. It is one request per
open and per refresh (`alma.connections`), plus a re-read from **重试** after a failure. The worker
fans out to nine Alma endpoints in parallel, and each one is best-effort, so a service that is
missing or failing becomes one row reading 不可用 with Alma's own message instead of failing the
whole dialog:

| row | endpoint | what it reads |
|---|---|---|
| GitHub | `GET /api/github/status` | installed/authenticated and Alma's GitHub account name |
| 飞书 | `GET /api/feishu/status` | whether the Feishu bridge is running |
| Telegram | `GET /api/channels/telegram` | the channel count |
| Discord | `GET /api/discord/servers` | the server count |
| 邮件 | `GET /api/email/accounts` | the account count |
| 云同步 | `GET /api/cloud-sync/state` | enabled and whether a snapshot exists |
| Claude 订阅 | `GET /api/claude-subscription/status` | signed in and whether the token is valid |
| Copilot | `GET /api/copilot/accounts` | signed in and the account count |
| 远程电脑 | `GET /api/herdr/computers` | the paired-computer count |

Each row shows its label, a badge with Alma's state in Chinese (已连接/未连接, 运行中/未运行,
已配置/未配置, 已启用/未启用, 已登录/未登录, 已配对/未配对, or 不可用), a short detail and, when the
surface has a list, its count. The worker bounds every string and keeps only a boolean, a short
status word, a count and GitHub's own account name — never a sync directory, a log file, an account
id, a token or an e-mail address. Nothing here writes.

### 扩展

**扩展** in the rail footer opens Alma's read-only catalog of native plugins and prompt apps.
The sections read `GET /api/plugins` and `GET /api/prompt-apps` in parallel. Each reports an empty
catalog or a failed read independently. The catalog shows display metadata such as the name,
description and enabled state, with the plugin version when available. Refresh to read both
catalogs again. Plugin settings and prompt app templates stay in Alma.

### Alma 状态

**状态** in the rail footer shows the snapshot Alma reports through `GET /api/alma/vitals`.
The dialog shows mood, energy on a 0–10 scale, fatigue on a 0–100 scale with its wakefulness
label, and whether Alma reports day or night. **心情更新** appears when Alma provides a valid
mood timestamp. The snapshot loads on open and refresh, and a failed read offers **重试**.

### 图片库

**图片** in the rail's footer opens a paged, read-only grid of every image Alma has cached for its
conversations. One request reads a page (`alma.gallery` → `GET /api/gallery/images?limit=24&offset=`),
and **加载更多** reads the next one; **↻** goes back to the first page. A page that fails keeps what
was already drawn and offers **重试** for that same offset.

- Each tile draws a 72px thumbnail, the filename, `W×H · M/D HH:MM` and the conversation's title.
  The thumbnail is a `data:` URL from the existing image-bytes request (`alma.attachment.image`), so
  no gallery URL or absolute file path is ever drawn; the bytes are cached by gallery path, so a
  redraw or a later page never re-fetches one. **打开会话** reuses `alma.thread.open`.
- The worker asks for pages of 24 (clamped 1–60), maps the id, thread, title, media type, filename,
  size, time and gallery path, drops a row without an id or a drawable path, and infers `hasMore`
  when Alma does not send it. It never carries `filePath`, `messageId` or `partIndex`.
- The summary reads `共 N 张 · 已载入 M 张`; at the end the hint reads `已经到底了` and **加载更多**
  disappears.

### 回顾

**回顾** in the rail's footer opens a read-only dialog listing what Alma's rearview ledger recorded
for the newest turns. It is one request per open and per refresh (`alma.rearview`), plus a re-read
from **重试** after a failure. Behind it the worker reads three Alma endpoints: `GET
/api/rearview/status` for the ledger's count and milestones and `GET /api/rearview/entries?limit=200`
for its rows (both required — a failure or a malformed reply is the request's error, with Alma's own
message), and the best-effort `GET /api/rearview/stats` for the whole ledger's totals. A failed
stats read still returns the status and rows, with zeroed numbers.

The ledger records fixed waypoints and a mark, never a prompt, an output, an argument or an
identity: each entry is the minute a turn ended, the chain of waypoints it passed and, optionally,
the thread it belongs to. The waypoints are a fixed vocabulary, drawn in Chinese: turn 回合, agent
子代理, support 辅助, provider 模型, reference 参考, bash 命令, read 读取, edit 修改, write 写入,
glob 匹配, grep 搜索, task 任务, skill 技能, websearch 检索, webfetch 网页, run_script 脚本,
browser 浏览器, computer_use 电脑, send_file 文件, image 图片, todo 待办, mail 消息, mcp MCP,
plugin_tool 插件 and tool 工具; an unknown waypoint keeps its raw key. Alma's mark characters map to
stable words: `✓` is 成功, `!` is 失败 and `?` is 未完成; a chip whose own station ended badly carries
a muted `!` or `?` after its label.

- The summary reads `共 N 次 · 已完成 A · 失败 B · 未完成 C`, or `还没有可用的回顾` when the ledger
  is empty. The line under it gives `平均 x.x 个环节` and the top eight waypoints by count.
- Each row, newest first, shows its mark badge, the local time as `M/D HH:MM`, the thread's title
  (or `无标题会话`) and, when the row names a thread, **打开**.
- **打开** only asks Alma to focus that thread (`alma.thread.open`); it shows
  `已在 Alma 中打开「…」` on success and Alma's error in the dialog on failure, keeping the rows.
- A failed read shows Alma's error with **重试**, which reads all three paths again. **↻** does the
  same on demand.

The worker asks Alma for up to 200 rows and keeps the newest 100, at most 20 chain steps per row and
at most 24 waypoints in the stats line. The stats cover the whole ledger, while the rows cover only
those newest 100.

### 逐轮追踪

**逐轮追踪** in the thread menu (the `···` popover, next to 删除会话) opens a read-only dialog listing
Alma's own record of the selected chat's turns: one row per turn of its model loop, newest first. It
is two reads — `alma.thread.traces` (`GET /api/threads/:id/traces?limit=…`) for the turns, and
`alma.trace.steps` (`GET /api/messages/:id/trace`) for one turn's steps when 步骤 is opened. Nothing
is cached between opens and nothing is written.

- Each row reads `#N · <model> · <状态> · <steps> 步 · <duration> · <tokens> tokens`, numbered from
  the newest (`#1`); the duration is `M 分 S 秒` or `S.S 秒`, and tokens use a `k` suffix at 1000+.
  The muted line under it gives `输入 X（缓存 Y）· 输出 Z · 上下文 C`, Alma's turn-end reason, and
  the error when the turn failed. The state reads 运行中, 已完成 or 失败.
- **步骤** expands that turn's steps in place: `#seq · <type> · <duration> · 输入 X / 输出 Z`, the
  tool names (`工具：Bash, Read`) and the step's text preview when Alma recorded one. A second click
  collapses it without asking Alma again; a failed step read stays in its row with its own 重试.
- The worker asks Alma for up to 200 turns and keeps the newest 50, and keeps at most 60 steps per
  turn (20 tool names, each one bounded line). A failed turn read shows Alma's error with 重试; a
  chat with no recorded turns reads 还没有可用的追踪.

Alma records one turn per pass of its model loop, so the list is a record of what the assistant did,
not a transcript: the counters and tool names are Alma's own.

### Usage statistics

**用量** in the rail's footer opens Alma's own usage totals for the period chosen above them:
**今天**, **近 7 天**, **本月** or **今年**. It is one read-only request per open and per period
switch (`GET /api/usage/stats?period=…`); nothing is cached between opens.

- Three totals come first — tokens, estimated cost and messages — then the input / output /
  cached / reasoning split. When Alma has models without a price, the line says so
  (`N 个模型没有价格，费用可能偏低`), so a cost is never presented as exact when it is not.
- The chart draws one column per day for a day, week or month period, filling days with no
  messages so a gap reads as a gap; a year is drawn by month, because 365 two-pixel columns
  say nothing. Every column carries its date, tokens, cost and message count on hover, the
  busiest one is marked, and the same numbers are in a table under the chart for screen
  readers and for copying.
- The busiest eight models follow, each with its token count and cost, as bars scaled to the
  busiest. Cost formatting matches Alma's own screen (cents stay visible below $1).
- The worker validates the period before asking: Alma silently ignores an unknown `period`
  and would answer all-time, so an invalid one is refused in the panel instead. Every number
  is coerced to a non-negative number, so a missing field cannot reach the frame as
  `undefined`.
- **节省** follows the model bars with what Alma's own compression saved: **提示压缩** comes from
  `GET /api/ptc/stats` (tokens saved by compacting tool results before the model saw them) and
  **命令压缩** from `GET /api/rtk/stats` (tokens saved from command output). Both are lifetime
  totals over the whole ledger, so unlike the rest of the dialog they do not follow the period
  switch. Each row shows the tokens saved and its own counters — runs and tool calls for prompt
  compression, commands and the average percent saved for command compression. Each read is
  best-effort: a store that is not running simply hides that row, and a failed read hides the
  whole section rather than showing an error.

### Prompt library

**提示词** beside **＋ 附件** opens Alma's saved prompt library. Rows are Alma's own prompt
templates, with a name and the first two lines of their text, searchable by both.

- Clicking a row inserts its text into the composer — appended after anything already there,
  separated by a blank line — and leaves the caret at the end. Anything in `{{braces}}` is
  inserted as written; it is a placeholder for you to fill in, not something the panel
  substitutes.
- **＋ 新建** and **编辑** open the same small form: a name (up to 120 characters) and the
  text. **保存** posts `POST /api/prompts` or, when editing, `PUT /api/prompts/:id` with the
  two fields Alma's own prompt screen writes. Alma's duplicate-name answer is shown as it
  sent it.
- **删除** is two clicks: the first arms the button (`确认删除`) and nothing leaves Alma until
  the second, because a sandboxed frame cannot open a confirm dialog. Only the prompted row
  is deleted; nothing else is touched.
- Every open re-reads the library (`GET /api/prompts`), and the list keeps Alma's order — a
  create can change it, so the panel re-reads after saving instead of guessing where the new
  row belongs.

### Orchestration

Open **编排 → 项目任务** to select an Alma project, enter a task and optionally pick a title and
model. **开始项目任务** creates a project conversation and sends the first message. The receipt
shows the model Alma reports. Use **在 Orca 中打开** to follow the conversation, handle approvals,
or read the reply. If the first send cannot be confirmed, the form keeps the task and links to
that conversation so you can check it before sending again.

**编排 → 总览 → 项目会话** shows running conversations and conversations awaiting tool approval
or an answer across the projects in Alma's conversation directory. Waiting conversations come
first. **在 Orca 中打开** takes you to the original conversation to respond or supervise the run.
The list follows catalog, approval, and question updates while the dialog is open. A conversation
leaves this list once it is idle and has no pending request. It remains in the conversation directory.

**后台派发** runs under Alma's personal daily budget. The dialog reads `GET /api/personal` and
`GET /api/personal/runs?limit=20` through `alma.orchestration` and refreshes that budget, run list,
and approval queue every four seconds while open. Project tasks use the regular project conversation
workflow and bypass the personal runtime budget.

For new tasks dispatched from either form, Orca tracks the outcome even while **编排** is closed.
The **编排** button marks new results. In **最近派发结果**, use **在 Orca 中查看** to read the conversation.
The worker retains the 12 most recent results for each Alma address across restarts. The completion
notification setting controls desktop alerts. Orca agents that dispatch through MCP retrieve their
results with `alma_thread_wait` and `alma_thread_messages`.

- **后台派发** hands one task to Alma's personal runtime (`POST /api/personal/dispatch`). The
  name is optional (Alma uses the task's first 60 characters) and so is the model (Alma uses
  its personal default, or the one picked here). The run starts immediately in the background
  and spends against Alma's daily budget; when the overview says the budget is over, the
  button is disabled and the hint says why.
- **后台运行** lists the recent runs newest first: status (`运行中`, `完成`, `失败`,
  `已停止`, `等待批准`), kind (`例行`, `派发`, `来信`), start time, elapsed time, steps,
  cost, and the error / last step / summary in two lines. A running or waiting run offers
  **停止** — two clicks, like deleting, because a sandboxed frame cannot open a confirm
  dialog. `POST /api/personal/stop` stops just that run; Alma's `{stopped:false}` is reported
  as such, not as an error.
- **跟进** on a running or waiting run opens an inline text box and posts
  `POST /api/personal/send` (`{runId, text}`) — guidance into that one run, trimmed and capped
  at 4000 characters. It does not dispatch a new run. Enter sends, Escape or **取消** closes
  the box, and the box is cleared whenever the run stops; a 404 is reported as the run being
  gone or already finished.
- **等待批准** lists Alma's personal-runtime approvals (`web`, `browser`, `files`, `send`,
  `spend`) with **允许** and **拒绝**, posting the one field Alma's own approval screen posts
  (`POST /api/personal/approvals/:id` with `decision: approve|deny`).
- Clicking a run opens its own conversation in Alma (`alma.thread.open`); the panel does not
  mirror that thread. The worker parses every timestamp, coerces every number, drops a row
  without an id, and sorts by start time rather than trusting Alma's order. An empty overview
  reads as a usable empty state, not an error.
- A dispatch or stop is shown immediately and then confirmed by a quiet refresh, because the
  four-second poll may be in flight when the write lands.

**总览** sits above the dispatch form. It shows running work, pending approvals, enabled routines,
blocked swarms, boards that need you, terminal chats and heartbeat status. It also shows active
loops, running subagents and MCP connections. **需处理** uses the same seven-day window as the
activity ledger.

The tiles move keyboard focus to the matching section or open the relevant detail dialog. Open
**循环** to inspect timers, **子代理** to see running tasks and open the task inspector, or **MCP**
to inspect servers. A `—` indicates that the count is loading or unavailable. The lightweight
loop, subagent and MCP reads run on open and refresh, separately from the four-second runtime poll.

**今日** lists what Alma did on its own. `alma.orchestration` reads
`GET /api/personal/today?days=7` when it refreshes the runs beside it. The
**attention** list is what needs the person (a failed run with its retry count and Alma's readable
reason), **items** is what finished worth telling about, and **quiet** is what finished saying
`Nothing to report`, drawn collapsed under a count. **打开** reuses `alma.thread.open` to open that
row's conversation, with no confirmation because it only opens one. The worker caps each list at 50
rows in Alma's newest-first order and carries only the readable summary — never Alma's prompt,
output, message or job ids — and a missing or failed today read leaves the runs and approvals
intact with an empty 今日.

**心跳** sits under **例行** and shows Alma's own heartbeat service: whether it is running
(`服务运行中` / `服务未运行`), whether it will tick (`已启用` / `已暂停`), when it last ticked, and
the interval and active hours. One read — `GET /api/heartbeat/status` — becomes `alma.heartbeat`;
the form's save posts only the fields the person changed to `PUT /api/heartbeat/config` and maps
Alma's merged echo back. Alma validates nothing (it will persist a string or an out-of-range
number), so the panel checks every value first — a boolean switch, an integer interval of 1–1440
minutes, and hours 0–23 — and refuses locally before any request. Group patrol is drawn read-only
(`群巡逻：… · 冷却 … 分 · 静默 … 分 · 每次最多 … 组`) and is never written by the panel. The read
happens on open, on **↻** and after a save, never on the four-second poll, so a refresh cannot
overwrite a form being typed into. A save changes Alma's real heartbeat schedule.

### Routines

The same **编排** dialog lists Alma's cron jobs above the background runs, under **例行**. One
read — `GET /api/cron/jobs` — becomes `alma.routines`. Jobs are sorted enabled first, then by
name; a job without an id or a name is dropped, and a main-mode job's `payload` (the check-in's
thread and system event) never leaves the worker. Only an isolated job's prompt
(`payload.agentTurn`) travels with its row, because the edit form prefills it.

- Each row shows `启用` / `停用`, the name, the raw schedule expression with `下次 …` when Alma
  has a next run, and the last result clamped to two lines.
- **历史** expands up to ten runs inline under the row: start time, duration, and Alma's result
  label (`result` or `error`, shown as-is). Clicking a run opens the conversation it used
  (`alma.thread.open`) when Alma recorded one.
- **运行** takes two clicks, like stopping a background run. Before posting
  `POST /api/cron/jobs/:id/run` the worker checks the job with `GET /api/cron/jobs/:id`, then
  fires the POST without awaiting it and answers at once — Alma keeps that request open for the
  whole run, which can take minutes.
- **停用** / **启用** posts the one field Alma writes (`POST /api/cron/jobs/:id/toggle` with
  `{enabled}`) and re-reads the list.
- **新建例程** sits above the list and opens an inline form: name, prompt, schedule type
  (`cron` / `every` / `at`), the schedule expression with an example hint that follows the type,
  and a `保存后启用` switch. A create always posts `POST /api/cron/jobs` with
  `executionMode: "isolated"` and `payload: {agentTurn: prompt}` — a main-mode routine can never
  be made from the panel — and no `timezone`, so Alma fills in her own. The name is trimmed and
  at most 120 characters; the prompt is trimmed, at most 8000; a `cron` expression needs five
  fields, `every` needs `15m`-style intervals, and `at` takes the same interval or a parseable
  time. Alma barely validates, so the panel does these checks itself; when Alma does refuse, her
  own 400 text is shown. An empty list still offers the button.
- **编辑** reuses that form, prefilled from the job. It sends `PUT /api/cron/jobs/:id` with only
  the fields the person actually changed — never the whole job — after reading it once with
  `GET /api/cron/jobs/:id`. A prompt update carries only `payload.agentTurn`; Alma deep-merges
  `payload`, so `timezone`, `timeoutSeconds` and `sourceThreadId` survive (verified against the
  live API). A main-mode routine's prompt is drawn read-only with an explanation that Alma
  manages it, and the worker refuses to write that payload at all. An unchanged form reads
  `没有要保存的更改` and sends nothing.
- **删除** takes two clicks: the first arms the row as **确认删除** and says
  `删除后不再运行，也无法恢复。`; the second sends `DELETE /api/cron/jobs/:id`, drops the row and
  re-reads the list. Alma answers a missing job with `200 {removed: false}`, which reads as
  `例行任务不存在或已被删除`.
- A failed save keeps the form and everything typed in it and shows why; saving disables the
  controls. Routines are read when the dialog opens, on the refresh button and after each write;
  they are not part of the four-second poll, because they change slowly. A 404 reads as "this
  routine is gone", and a 503 as Alma's cron service not being started. Toggling, running and
  history are untouched.

### Boards (看板)

The same **编排** dialog lists Alma's task boards under **看板**. A board's cards each run in
their own herdr chat, so the list is the closest thing Alma has to a task queue: `GET /api/boards`
gives every board with Alma's per-column counts (`todo`, `doing`, `review`, `done`) and the cards
waiting on the person (`needsYou`), and clicking a board reads its cards with
`GET /api/boards/:id`.

- **＋ 新建看板** above the list creates a board for the project selected in the panel. It
  posts `POST /api/boards` with `{name, parallel: 0, cwd: <project folder>}` (`alma.board.create`):
  the board is tied to the project whose form opened it, so switching projects cannot retarget
  it, and `parallel: 0` means it does not start its To do cards by itself. Without a selected
  project the button is disabled; a blank or over-200-character name is refused in the panel.
  `cwd` is the project's folder, never a herdr workspace label; Alma opens or reuses a herdr
  workspace there when a card starts.
- A board row also carries **改名** and **删除**. **改名** opens an inline form prefilled with
  the name and sends only `{name}` to `PATCH /api/boards/:id` (`alma.board.rename`). The name
  is trimmed, must be 1–200 characters, and an unchanged name is refused. Alma re-runs its
  auto-start after any board save, so on a board with `parallel > 0` and herdr online a rename
  can start its To do cards and spend agent quota; the form says so before saving.
- **删除** removes the whole board. It takes two clicks: the first arms the board for six
  seconds and draws what goes with it — its cards and attachment files, including thumbnails
  — while running chats are not closed and continue; the second sends
  `DELETE /api/boards/:id` (`alma.board.delete`). Only one board can be armed, and the
  deletion cannot be undone.
- A board row shows its name, `并发 n` when it runs cards in parallel, the four column counts,
  and `需要你 n` when a card's chat is blocked. Expanding it groups the cards under Alma's four
  columns, in Alma's order; each card shows its title, agent, body, chat status (`工作中`,
  `等待你`, `完成`, `状态未知`, `会话已关闭`) and `需要你` when Alma says so.
- **查看** on a card with a chat opens that chat's visible screen in the same dialog the
  **终端会话** list uses; its composer can hand that chat its next task.
- A card's column picker moves it: choosing another column patches only
  `/api/boards/cards/:id` with `{column}` (`alma.board.move`) and redraws the card there, then
  reloads the boards for fresh counts. Its place inside the column stays Alma's own.
- **运行** starts a card's chat. It takes two clicks — the first arms the card for five seconds,
  the second posts `/api/boards/cards/:id/run` (`alma.board.run`). Alma answers with the card
  plus, when the chat could not start, a reason that is shown beside the board. Starting spends
  that agent's own quota, so only a card that is still `todo` or `doing` offers it.
- **发送** hands a card more work: type what to do and press **发送**. It posts
  `POST /api/boards/cards/:id/send` with `{text}` (`alma.board.send`). A card whose chat is live
  gets the text and returns to `进行`; a card with no live chat has the text appended to its body
  and is started again, which spends that agent's quota, so the form says so. The text is trimmed
  (20000 characters at most) and an empty one never leaves the panel. When Alma has to restart the
  card and cannot, it still answers with the card; the reason stays in the form with the text so
  nothing is lost.
- **编辑** changes a card's title and body. It opens an inline form prefilled from the card and
  saves with `PATCH /api/boards/cards/:id` (`alma.board.edit`), carrying only the fields the person
  actually changed — never `column`, `index`, `workspace`, `cwd`, `agent` or an attach field, because
  a column change can start the card; moving stays the picker's own write. The title is trimmed,
  must be non-empty and is at most 200 characters; the body is trimmed, may be emptied to clear it,
  and is at most 20000. An unchanged form is refused in the panel (`没有要保存的更改`) and an empty
  title reads `先写下卡片标题`, so neither leaves the panel. The returned card replaces the cached
  one and the boards reload for fresh counts; a failed save keeps the form and what was typed and
  shows why. Only one edit form is open at a time, and opening it closes the send form. Collapsing
  a board keeps an unsaved edit draft, so reopening the cached cards draws the form again; cancelling
  or closing the dialog drops it.
- **删除** removes a card from its board. It takes two clicks like **运行** — the first arms the
  card for five seconds, the second sends `DELETE /api/boards/cards/:id` (`alma.board.remove`).
  The card leaves its column at once and the boards reload for fresh counts. Alma keeps the card's
  chat open, so deleting never touches herdr; closing that chat is still the screen's own
  **关闭会话**.
- **＋ 加卡片** under an expanded board adds a card to To do: a title (200 characters at most)
  and an optional description (20000 at most). It posts `POST /api/boards/:id/cards` with
  `{title, body?, column:'todo'}` (`alma.board.add`). An empty title is refused before anything
  leaves the panel, and the new card is drawn at once while the boards reload for fresh counts.
  Adding itself only creates the card in To do and starts no agent from the panel; whether Alma's
  board later dispatches that card is Alma's own scheduling.
- Collapsing a board keeps its cards cached: the second click makes no request. The cards are
  read again only when the dialog is opened or the refresh button is pressed, not by the
  four-second personal poll.
- **Only these writes**: the board and card reads, **＋ 新建看板**, **改名**, **删除** on a
  board, **＋ 加卡片**, the column picker, and **运行**, **发送**, **编辑** and **删除** on a
  card; the worker builds no other board route. A board without an id or name is dropped,
  counts are clamped to non-negative integers, an unknown column reads as `todo`, and a card
  without an id or title is dropped. Moving to a column Alma does not know reads
  `看板列只能是 todo、doing、review 或 done`; a missing board or card reads
  `看板不存在或已被删除` / `卡片不存在或已被删除`; a duplicate board name reads
  `已有同名看板「…」`; a board Alma refuses reads her own 400 text or
  `Alma 认为这个看板设置无效`; a board answer without the expected board reads
  `Alma 返回的看板无法读取`, and a delete answer that is not `{ok: true}` reads
  `Alma 返回的删除结果无法读取`. A 502 on sending reads
  `Herdr 离线，无法把任务交给这张卡片`; a 400 on editing keeps Alma's own explanation (or reads
  `Alma 认为这个更改无效`), and an answer without a card reads `Alma 返回的看板卡片无法读取`.

### Swarms and herdr (蜂群)

Above the boards, the same **编排** dialog reads Alma's herdr layer: whether herdr is reachable
(`GET /api/herdr/info`), which coding agents it can start (`GET /api/herdr/agents`), and the swarm
roster (`GET /api/herdr/swarms`). The three are one worker answer, `alma.swarms`.

- The heading carries a `Herdr 在线` / `Herdr 离线` badge and, when agents are installed,
  `可启动：claude、codex`. An offline herdr is a normal state, not an error: the roster still
  draws, and only a failed roster read is reported.
- Each swarm row shows its title, `已结束` once Alma marks it done, and its non-zero counts
  (`成员`, `工作中`, `等待`, `受阻`, `完成`), with Alma's newest-first order kept. A swarm without
  a title falls back to its id, and a row without an id is dropped; counters are clamped to
  non-negative integers.
- The roster is read on open and on the refresh button, not by the four-second personal poll.
- Clicking a swarm expands it in place and reads `GET /api/herdr/swarm?id=<swarmId>` once
  (`alma.swarm.detail`). The row stays a collapsed/expanded button with `aria-expanded`; a
  second click collapses it without another request.
- The detail shows each member's name, role, state (`工作中`, `等待`, `等待你`, `完成`, …), agent
  and model, current activity, unread count and brief, in Alma's member order. Below them are the
  newest board messages, each with its `@author`, time, text and channel. Alma's `seq` order is
  kept; only the newest 50 messages are mapped, and a row without both an author and text is
  dropped. A detail without members or messages says `这个蜂群还没有成员。` /
  `这个蜂群还没有看板消息。`.
- **刷新** on the detail re-reads only that swarm; the dialog's own refresh button re-reads the
  roster and each expanded detail. Details are cached per swarm id, so expanding a second swarm
  never shows the first one's members or messages.
- A detail that no longer exists (`swarm:null`) reads `这个蜂群已经不存在了。`; a 404 reads
  `蜂群不存在或已被结束`, a 502 reads `Herdr 离线，无法读取蜂群详情`, and a body without a
  usable swarm reads `Alma 返回的蜂群详情无法读取`. A failed read stays visible with **重试**.
  Ids that Alma could not have issued are refused before any request (`蜂群 ID 格式无效`).
- **在蜂群发言** sits at the bottom of an expanded detail. The person writes a message, may name a
  channel (`#ops`, `ops` and `#Ops` all mean the same channel; at most 64 characters), and presses
  **发言**. The first click only arms the action: the button becomes **确认发言** and a preview shows
  the exact trimmed message and channel, with nothing sent. The second click sends
  `POST /api/herdr/swarm/post` with `{as:"you", id, text, channel?}` through `alma.swarm.post`;
  no other field and no other swarm route is built. Text is required and at most 4000 characters
  (its inner spacing is kept; only the edges are trimmed), and the channel loses its leading `#`.
  Every input and the button are disabled while the request is in flight. A success clears the
  draft and appends Alma's returned row to the board list; a failure keeps the draft and channel
  and shows the reason. A **刷新** or a roster refresh redraws the form but never clears the draft.
- A posted message is **visible to every member of the swarm**, and an `@member` in the text is
  what wakes that member. The post is a real write to Alma's shared board: it cannot be undone
  from this panel (nor by editing it). The panel never posts on its own; only the second click
  sends one.
- A 400 reads `发言内容不能为空`, a 404 with `no_channel` reads `蜂群没有这个频道`, any other 404
  reads `蜂群不存在或已被结束`, a 502 reads `Herdr 离线，无法在蜂群发言`, and a reply without a
  usable post reads `Alma 返回的蜂群发言无法读取`. An empty, oversized, ill-formed id or a
  non-string, blank (`#`) or over-long channel is refused before any request leaves the worker.
- **No other swarm write exists here**: there is no add, end, kill, model, title, plan or channel
  control, and the worker builds no such route. Reading a detail is a GET and posting one message
  is the only POST; steering the membership belongs to Alma's own swarm panel.

### Herdr workspaces (终端会话)

Under the swarm roster, **终端会话** lists the herdr workspaces Alma can hand work to and the
chats open in them, from `GET /api/herdr/workspaces` (one worker answer,
`alma.herdr.workspaces`).

- A workspace row shows its label, `n 个会话 · m 空闲` (a chat counts as free when its status is
  `idle` or `done`) and its folder's last path segment; the full folder is the row's tooltip.
  Clicking it expands the chats, and collapsing keeps them cached, so reopening asks Alma for
  nothing.
- A chat row shows its tab name, pane id (`hc:t1`), agent, and a status chip (`空闲`, `完成`,
  `工作中`, `等待`, `等待你`, `启动中`, `已停止`, `出错`, `状态未知`), plus `跟随中` when Alma is
  following it. A pane with no agent — a bare shell or an agent that exited — reads `无 agent`
  rather than vanishing. The full `cwd` is the row's tooltip when it differs from the workspace.
- An empty workspace says `这个工作区还没有会话`; an empty herdr says `还没有终端会话` (or
  `Herdr 离线，暂无终端会话` when the roster already knows herdr is unreachable). The list is read
  on open and on refresh, not by the four-second poll.
- **新建会话** starts a real coding agent: pick one of Alma's workspaces, an agent (`Alma 默认
  agent`, or one of the installed `claude` / `codex` / `pi`), an optional name and the task, then
  **启动**. The panel posts `POST /api/herdr/task` (`alma.herdr.new`) and reloads the workspaces,
  expanding the one that took the task. This consumes that agent's own quota, so the form says so
  and an empty task never leaves the panel. A busy or blocked pane is Alma's own HTTP 200 with an
  `error` object; its message is shown in the form. `reused:true` means a free pane in the
  workspace took the task instead of a new chat opening.
- **查看** on a chat opens its visible screen read-only. The dialog reads
  `POST /api/herdr/rpc` with `{method:'pane.read', params:{pane_id, source:'visible'}}`
  (`alma.herdr.read`), strips terminal escapes and carriage returns, and shows the text
  monospaced with its own scroll; **↻** reads it again. Opening the dialog types nothing; the
  screen is never edited or sent back. An empty screen says `这个终端没有可显示的屏幕内容`.
- **按键**: the screen dialog also has a row of keys — `Enter`, `Esc`, `Tab`, `↑`, `↓`, `←`,
  `→`, `Ctrl-C` — for operating the chat without typing a task. Each button sends only that one
  key. The first click arms it (`确认 Enter` and the button turns red, reset after five seconds);
  the second click posts `POST /api/herdr/rpc` with
  `{method:'pane.send_keys', params:{pane_id, keys:[…]}}` (`alma.herdr.keys`). The worker
  accepts only the fixed names `enter`, `esc`, `tab`, `up`, `down`, `left`, `right`, `space`,
  `backspace` and `ctrl+c` (trimmed and lowercased), at most four per request, and sends
  nothing but `pane.send_keys`. These keys reach the real terminal: Ctrl-C interrupts whatever
  the agent is doing, an arrow changes a choice, and nothing undoes it. A send therefore asks
  twice, shows a brief `已向「…」发送 …`, re-reads the screen, and is never retried on failure.
- **运行命令**: a bare shell — a pane whose roster entry has no agent — also gets a command box.
  It types the line with `POST /api/herdr/rpc` `{method:'pane.send_text', params:{pane_id,
  text}}` and presses Enter 150 ms later with
  `{method:'pane.send_keys', params:{pane_id, keys:['enter']}}` (`alma.herdr.run`), the same
  pause Alma's own CLI uses. Before anything is sent, the worker re-reads
  `GET /api/herdr/workspaces` and refuses unless that pane is there with no agent:
  `这个终端正在运行 agent，不能用「运行命令」；请用「发送任务」`. A missing pane reads
  `终端会话不存在，请刷新后重试`; the command must be non-empty (`先写下要运行的命令`) and at
  most 2000 characters (`命令太长了`) and is trimmed. When typing the text fails, Enter is not
  pressed. The form states that the line runs in this terminal and cannot be undone, and
  **运行命令** is armed by a first click (`确认运行`) and run by the second.
- **继续会话**: the same dialog gives a chat that has an agent a composer — type its next task
  and **发送**. That posts `POST /api/herdr/task` with `{pane, text}` (`alma.herdr.send`), trims
  the task (20000 characters at most), refuses an empty one, and after success clears the box,
  reloads the workspaces behind the dialog and re-reads the screen. Only a free chat (`idle` or
  `done`) takes work; a busy or waiting one comes back as Alma's HTTP 200 `error` object and its
  message is shown in the form. Sending consumes that agent's own quota, so the form says so. A
  bare shell or a chat whose agent exited hides the composer and stays read-only.
- **回答选择**: a chat with an agent also gets an answer row — type the option number shown on the
  screen, an optional note, then **回答**; **提交** is the same as pressing Enter on the
  highlighted choice. It posts `POST /api/herdr/answer` with `{pane, option?, text?, submit}`
  (`alma.herdr.answer`). Alma parses the screen itself, so when nothing is waiting its own
  message (for example `no choice is waiting on hc:t9's screen`) is shown rather than typing a
  stray key; a refused number comes back with its own reason.
  After an answer the input clears, the screen and the roster reload, and any next choice Alma
  reports is shown under the form. The option numbers and wording are the screen's own.
- **跟随**: a chat with an agent can be handed to Alma's personal agent. The follow form first
  asks which Alma conversation is doing the following: it lists the personal agent's own main
  thread and only the personal-run threads whose `metadata.personalRun` is parented to that main
  thread, read through `alma.herdr.followTargets` (`GET /api/personal`,
  `GET /api/personal/runs?limit=20` and `GET /api/threads?ids=`). Those are exactly the threads
  Alma's own `followerOf` accepts; a past thread, another agent's thread or a run belonging to
  another main thread is never offered. Nothing is preselected: choose a conversation, write what
  the chat is doing and what counts as done, then press **跟随**. It posts
  `POST /api/herdr/follow` with `{pane, task, thread_id}` (`alma.herdr.follow`). Without a chosen
  conversation the panel refuses with `先选择一个可跟随的 Alma 会话`; an empty task is refused
  with `先写下这个会话在做什么、什么算完成`, and the text is trimmed (20000 characters at most).
  A personal agent that is not ready reads `Alma 的个人助手还没有就绪，暂时无法跟随终端会话`;
  a failure to read the list leaves the select empty, shows the reason under it, and still refuses
  to follow. While Alma is watching, the form is replaced by **取消跟随**, which posts only
  `{pane, stop:true}` — no task and no `thread_id` — and only stops the watching; the chat stays
  open. A chat the roster already marks `跟随中` opens with **取消跟随** instead of the form.
  The roster is the source of that initial state even when the screen is opened from a board card,
  whose chat object carries no `followed` field: if the roster has not arrived yet, the dialog
  reads it before deciding, so a followed card does not briefly offer a stale follow form.
- The worker maps Alma's follow refusals: `missing_thread` reads
  `Alma 没有收到可跟随的会话，请重新选择一个 Alma 会话`, `not_followed` reads
  `这个 Alma 会话不能跟随终端：只有个人助手的会话可以跟随`, and any other message is shown
  as Alma sent it. An answer without `ok:true` reads `Alma 返回的跟随结果无法读取`.
- **新建会话** takes the same optional choice: its select defaults to `不跟随`, and when a
  conversation is chosen the launch posts `thread_id` with the task and reads back `followed` /
  `notFollowed`. A launch that chose no conversation is never reported as a refusal, even though
  Alma answers `notFollowed: missing_thread` when no thread is offered; only a launch that did
  offer one can show `已启动终端会话，但 Alma 没有跟随：…`.
- **关闭会话**: every chat screen ends with **关闭会话**, armed by a first click and carried out
  by a second one within five seconds. It posts `POST /api/herdr/close` with `{pane}`
  (`alma.herdr.close`). This is the dialog's one destructive action: it ends whatever the chat is
  doing, and when Alma opened the workspace for that chat and no other chat is left, the
  workspace closes with it — the confirmation says which happened. Either way the chat leaves the
  roster behind the dialog.
- **休眠终端**: under the roster, the panes Alma parked to save quota, from
  `GET /api/herdr/sleeping` (`alma.herdr.sleeping`, at most 50). Each row shows the agent, the
  pane's title, its folder and `休眠于 M/D HH:MM`; **唤醒** takes two clicks (the first arms it as
  确认唤醒 for six seconds) and posts `POST /api/herdr/wake` with exactly `{pane}` through
  `alma.herdr.wake`. Waking resumes a real agent and spends its quota, so nothing is retried
  automatically; a woken pane moves back into its workspace and both lists re-read. A failed read
  hides the rows and offers **重试**; a failed wake keeps the row and explains itself. The worker
  never carries a pane's `agent_session`, `args` or `asleep` state.
- **Nothing else writes**: there is no workspace button, no arbitrary RPC passthrough and no
  agent launch beyond **新建会话**. The worker builds no other herdr route. Reading a screen is
  read-only; keys and 运行命令 are the only controls that type into a pane, and both ask twice.
  Everything here is a local, manual action by the person using the plugin: nothing is
  scheduled, auto-clicked or replayed, and no key or command is ever sent from a test or smoke
  run.
- A workspace without an id is dropped and one without a label names itself after its folder; a
  chat without a pane id is dropped, its name falls back to what the agent calls itself and then
  to the pane id, and a missing status reads `unknown`. A list that is not an array is
  `Alma 返回的终端工作区无法读取`; a 502 on launch reads `Herdr 离线，无法启动终端会话`, a 502
  on a screen read reads `Herdr 离线，无法读取终端屏幕`, a 502 on continuing a chat reads
  `Herdr 离线，无法把任务交给这个会话`, and a 502 on answering reads
  `Herdr 离线，无法回答这个会话`; a 502 on closing reads `Herdr 离线，无法关闭这个会话`, a
  502 on following reads `Herdr 离线，无法跟随这个会话`, a 502 on a key reads
  `Herdr 离线，无法发送按键`, and a 502 while proving a bare shell or running a command reads
  `Herdr 离线，无法确认这个终端会话` / `Herdr 离线，无法在这台终端运行命令`. For keys and
  运行命令, `pane_not_found` reads `终端会话不存在，请刷新后重试`, `bad_request` shows Alma's
  message (or `Alma 认为这个请求无效`), and a result without `ok:true` reads
  `Alma 返回的按键结果无法读取` / `Alma 返回的命令结果无法读取`; a failed answer is never
  treated as success.

### Memories (记忆)

The thread menu's **记忆** opens Alma's long-term memory store. Memory is what Alma keeps between
sessions: facts, preferences and notes it wrote while working, tagged with where they came from
and whether they are temporary or permanent.

- The list is Alma's own page (`GET /api/memories?limit=20&offset=0`), newest first in Alma's
  order. Each row shows the content (clamped to four lines), `会话` / `手动` / `睡眠整理` /
  `导入` as its source, `临时` or `长期` as its durability, its `#tags`, the relevance when it
  came from a search, and the time it was written. A memory that names its thread gets a
  **会话** button that opens that conversation in Alma.
- **加载更多** asks for the next offset and appends, so the list never re-sorts what the panel
  cannot see the whole of. The summary reads `共 N 条 · 已显示 M 条`.
- Typing in the search box is free; pressing **Enter** runs Alma's semantic search
  (`POST /api/memories/search`), because each search embeds the query and counts an access on
  the memories it returns. Clearing the box and pressing Enter goes back to the first page. A
  search with no hits says so, and a missing embedding provider reads as
  `Alma 没有配置可用的嵌入模型，无法搜索记忆` rather than a raw 400.
- Beside the search box a status line reports which embedding model Alma's memory search and
  writes use, read from `GET /api/memories/embedding-model` through the new
  `alma.memory.embedding` request. A configured model reads `语义检索由 <model> 提供`; a `null`
  model — Alma has no provider — reads `Alma 未配置嵌入模型，语义检索不可用`; while the read is
  in flight it reads `正在读取嵌入模型状态…`; and a failed read reads
  `无法读取嵌入模型状态：…` with a **重试** button. The status is read in parallel with the list
  and never blocks it, and it only reports: the search box is never disabled and Enter still
  sends exactly the trimmed query it did before. The read is a plain GET; nothing about the
  model is written.
- **新增** opens a small form: content, comma-separated tags and `长期` / `临时`. Saving posts
  `POST /api/memories` with `source: "manual"` and returns to the first page, where the new
  memory is at the top. **编辑** prefills the same form and saves with `PUT /api/memories/:id`,
  keeping the source Alma already recorded for that memory. Both need an embedding provider,
  because Alma embeds the content when it stores it; without one the form shows
  `Alma 没有配置可用的嵌入模型，无法写入记忆`.
- **删除** takes two clicks within four seconds: the first arms the button as `确认删除`, the
  second sends `DELETE /api/memories/:id` and re-reads the page so the row that moved up from
  the next offset fills in. In a search answer the hit is removed locally instead, because
  re-searching would embed the query again.
- The worker trims content (4000 characters at most), splits tags on commas or newlines,
  strips a leading `#`, deduplicates and caps them at 20, and keeps only `temporary` or
  `permanent` as durability (anything else reads as `长期`). A memory without an id or content
  is dropped, a metadata bag stored as a JSON string is read like an object, and a 503 reads
  as `Alma 的记忆服务还没有就绪`, a 404 as `记忆不存在或已被删除`.
- The list is read when the dialog opens and on the refresh button, not by the four-second
  poll. Refresh returns to the plain list, so a leftover query never re-runs a search. Refresh
  also re-reads the embedding status.
- The embedding read maps errors in the panel's usual style: a 404 reads
  `这个 Alma 版本不支持读取嵌入模型状态`, a 503 reads `Alma 的记忆服务还没有就绪`, and a body
  whose `model` is neither a string nor `null` — or no readable JSON at all — reads
  `Alma 返回的嵌入模型状态无法读取`. A blank string counts as no model.

### 回收站 (trash)

Alma's `DELETE /api/threads/:id` is a soft delete: the conversation leaves the directory but
stays in a recycle bin for 30 days. The thread menu and the rail footer expose both halves of
that.

- **删除会话** in the thread menu takes two clicks within four seconds. The first turns the item
  into **确认删除** and explains that the conversation moves to the recycle bin and can be
  restored; the second sends `DELETE /api/threads/:id`. On success the transcript returns to a
  new chat in the same project, the unsent draft is kept under that project's new-chat key, and
  the feedback reads `已移到回收站，可在回收站恢复。`. A conversation whose project has since been
  archived follows the same directory cleanup as any other vanished selection.
- **回收站** in the rail footer opens the bin. The list is Alma's own page
  (`GET /api/trash/threads`) in Alma's order; each row shows the title, `N 条消息`, the deletion
  time and the expiry. Times are parsed from Alma's ISO stamps into milliseconds, or `null` when
  a row carries none; a row without a valid id is dropped instead of drawn.
- **恢复** is one click, because it only brings a conversation back: it posts
  `POST /api/trash/threads/:id/restore`, removes the row, refreshes the directory and reports
  `已恢复「…」`. If the restored conversation still does not appear because its project is
  archived, the report says `已恢复「…」，但它所在的项目已归档，目录中仍不可见` instead of
  changing the directory.
- **永久删除** takes two clicks within four seconds. The first becomes **确认永久删除** and
  shows `永久删除后无法恢复。`; the second sends `DELETE /api/trash/threads/:id`, removes the
  row and reports `已永久删除「…」`. There is no undo on this path.
- While the list is loading it reads `正在读取回收站…`; a failed read shows
  `读取回收站失败：…` with a **重试** button; an empty bin reads `回收站是空的`; and the **↻**
  button re-reads the list. Opening or closing the dialog never changes the composer's draft.
- The worker rejects a blank or malformed id before any request is sent. A delete whose thread is
  already gone reads `会话不存在或已被删除，无法移到回收站`; a missing restore or purge row
  reads `回收站中没有这个会话，可能已被恢复或永久删除`; a restore onto an existing id reads
  `Alma 中已存在同 ID 的会话，无法恢复`; a recycle-bin list that is not an array reads
  `Alma 返回的回收站列表无法读取`, and a restore answer without a readable thread reads
  `Alma 返回的恢复结果无法读取`. A 404 on the list reads
  `这个 Alma 版本不支持回收站`. Successful delete, restore and purge all trigger the existing
  directory refresh, so the sidebar and the bin stay in step.

### Right panel fallback

The **Alma** panel (bot icon in the right-sidebar activity bar) runs the identical
`src/chat.html` in a narrower frame — the same explorer, transcript and composer, with the
explorer behind the `☰` button. Use it when you'd rather keep editor tabs for code. To bring
it up from a terminal: `orca plugin open <plugin-key> --panel alma`.

### Status bar and notifications

The status bar item is updated by the worker every `pollSeconds` and shows `Alma · N` while
N sessions run, `Alma · 待批准 N` while N tool requests wait for a decision, or
`Alma · 待回答 N` while N questions wait for an answer (`Alma · 待处理 N` when both do). With
`notifyOnDone` on, a desktop notification named **Alma 会话完成** fires once for each session
you started or waited on from this plugin when it finishes. With `notifyOnApproval` on,
**Alma 等待批准** fires once for each new tool approval; with `notifyOnQuestion` on,
**Alma 等待回答** fires once for each new question.

## Settings

Settings → Plugins → Alma Console. All are optional.

| Key | Default | Meaning |
|---|---|---|
| `baseUrl` | `http://127.0.0.1:23001` | Alma API base URL. Trailing slashes are ignored. |
| `pollSeconds` | `3` | How often the worker refreshes the catalog (1–60). WebSocket events refresh sooner. |
| `defaultProject` | *(empty)* | Project selected when the panel opens. |
| `defaultModel` | *(empty)* | Model preselected for new chats; existing chats keep their own model. |
| `notifyOnDone` | `true` | Desktop notification when a tracked session completes. |
| `notifyOnApproval` | `true` | Desktop notification when a tool request waits for approval. |
| `notifyOnQuestion` | `true` | Desktop notification when Alma asks a question. |

The plugin's own storage (`storage:own`) holds only view state and unsent drafts, under
separate keys so that the sidebar and an editor tab cannot overwrite each other: the selected
project and thread under `alma.chat.view.v2`, and one key per draft under
`alma.chat.draft.v1:` (`thread:<id>` or `new:<project>`), written only when that draft
changes (up to 150 000 characters each). A frame follows another frame's draft writes through
`storage.onDidChange`. The first frame build kept everything in one blob under
`alma.chat.view.v1`; that blob is folded into the new keys once and removed. No credentials
are stored. The unsent draft from the 0.2 sidebar is not migrated: it stays in Orca's legacy
per-plugin storage for that panel.

## How it works

There are two distinct ways Alma gets driven from Orca. They share nothing at runtime.

### Native Alma API execution — the plugin

```
src/chat.html + src/chat.mjs        (sandboxed frame: panel or editor; no network)
        │  host.plugin.request('alma.*')
        ▼
src/worker.ts                       (trusted-worker: separate Node process on the Orca host)
        │  HTTP  GET  /api/workspaces · /api/threads?fields=list · /api/threads?ids= · /api/threads/:id · /api/models
        │       GET  /api/search/threads
        │       GET  /api/workspaces/:id · /api/agents · /api/settings        PUT /api/workspaces/:id/project-card · /project-config
        │       GET  /api/plan?dir=<workspace path>                            (task graph)
        │       POST /api/plan/{claim,submit,review,blocked,resolve,reset,archive}  (its writes)
        │       GET  /api/boards · /api/boards/:id                             (boards and cards)
        │       POST /api/boards · PATCH /api/boards/:id · DELETE /api/boards/:id  (create, rename, delete a board)
        │       POST /api/boards/:id/cards                                    (adds a To do card)
        │       PATCH /api/boards/cards/:id · DELETE /api/boards/cards/:id    (moves or deletes a card)
        │       POST …/:id/run · …/:id/send                                   (starts or continues a card)
        │       GET  /api/herdr/swarms · /api/herdr/info · /api/herdr/agents    (swarm roster and herdr)
        │       GET  /api/herdr/swarm?id=                                      (one swarm's members and board)
        │       POST /api/herdr/swarm/post                                     (one board message as you)
        │       GET  /api/herdr/workspaces                                     (read-only terminal chats)
        │       POST /api/herdr/task                                           (opens or reuses a chat)
        │       POST /api/herdr/rpc  (pane.read)                               (a chat's visible screen)
        │       POST /api/herdr/rpc  (pane.send_keys)                          (a key into a chat's terminal)
        │       POST /api/herdr/rpc  (pane.send_text then pane.send_keys)      (runs a line in a bare shell)
        │       POST /api/herdr/task  (pane)                                   (continues an open chat)
        │       POST /api/herdr/answer                                        (answers a choice on screen)
        │       POST /api/herdr/close                                         (ends a chat, and its solo workspace)
        │       POST /api/herdr/follow                                        (with an eligible thread_id, or stop)
        │       GET  /api/memories?limit=&offset=   POST /api/memories/search   (memories, read and written)
        │       POST /api/memories   PUT /api/memories/:id   DELETE /api/memories/:id
        │       GET  /api/skills[/:id] · /api/skills-path   PUT /api/skills/:id   POST /api/skills/refresh
        │       GET  /api/threads/:id/context-usage   POST /api/threads/:id/compact
        │       GET  /api/usage/stats?period=day|week|month|year
        │       GET  /api/prompts   POST /api/prompts   PUT /api/prompts/:id   DELETE /api/prompts/:id
        │       GET  /api/personal · /api/personal/runs?limit=20 · /api/threads?ids=
        │                                       (personal thread and its eligible runs, for following)
        │       POST /api/personal/dispatch · /api/personal/stop · /api/personal/send · /api/personal/approvals/:id
        │       GET  /api/cron/jobs · /api/cron/jobs/:id · /api/cron/jobs/:id/runs?limit=10
        │       POST /api/cron/jobs/:id/toggle · /api/cron/jobs/:id/run
        │       GET  /api/handoff/tool-approvals · POST /api/handoff/tool-approvals
        │       GET  /api/handoff/user-questions · POST /api/handoff/user-questions
        │       POST /api/threads · /api/threads/:id/send · /api/workspaces        PUT /api/threads/:id · /api/threads/:id/sidebar-pin
        │       POST /api/threads/:id/branch · /api/messages/:id/switch-version
        │       POST /api/attachments/image · /api/attachments/file · GET /api/gallery/cache/:file
        │  WS    /ws/threads  /ws/providers   (events refresh the catalog; message_delta text chunks
        │                                       stream into the transcript; stop_generation stops a turn;
        │                                       generate_response regenerates or retries a turn)
        │       /ws/handoff/tool-approvals    (tool requests waiting for allow/deny)
        │       /ws/handoff/user-questions    (questions waiting for an answer)
        ▼
Alma                                (runs the model, its tools and its permissions itself)
```

The UI never talks to Alma. It asks its own worker through `plugin.request`, and the worker
calls Alma's local API with `fetch` and a `WebSocket`. Here **Alma executes**: it owns the
model, the tools and the session state. The plugin displays the transcript and surfaces
Alma's own approval requests, then submits the user's decision back to Alma, which remains
the authority on whether a tool may run. This path needs nothing but Orca and a running Alma.

### Orca bot tool delegation — the optional MCP bridge

```
An agent Orca launched (Claude Code, Codex, an Orca bot …)
        │  MCP tools: alma_thread_spawn, alma_thread_wait, alma_herdr_new, alma_run, …
        ▼
bridge/server.mjs                  (stdio MCP server, offered through contributes.mcpServers)
        │  spawns  alma <argv>   (argv array, never a shell)
        ▼
alma CLI  ──HTTP──▶  Alma
```

Here **Orca's agent drives and Alma is the tool backend**. The plugin's UI and worker are not
involved at all. Orca offers the server to the agents it launches on that host and lists it
under *From plugins* in Settings → MCP servers (Orca ≥ 1.4.276). Every tool is subject to
the launching client's normal permission model; the bridge adds no prompts of its own.

`alma_thread_spawn` takes an optional `model` beside `project`, and both paths pass the
prompt on the CLI's stdin so text that looks like an option stays text. Without a model it
runs the old single `alma thread spawn` call. With one, the bridge creates the thread,
resolves the caller's workspace from `$ALMA_THREAD_ID` when `project` is omitted (the same
inheritance spawn has), then sends its first turn with exactly that model — never Alma's
default — and returns the thread id followed by the model Alma resolved. A send that exits
0 does not prove the model was applied (an older Alma accepts `--model` and ignores it), so
the bridge then reads the thread back with `GET /api/threads/:id` and compares the recorded
model. Alma may complete a bare model id with its provider prefix (requesting
`mint/auto/hy4flash-free` can read back as `magpie:mint/auto/hy4flash-free`), so the
comparison removes at most one leading `<provider>:` token from each side before requiring
equality: a prefix-only difference passes, two qualified forms must agree, and a genuinely
different model id is still an error. A match returns the normal result; a different model
is an error that names both, keeps the thread id and does not retry; a read-back failure is
reported as **verification unknown** — neither success nor mismatch. An explicitly empty or
non-string model is rejected, not downgraded. The thread is created before the send, so a send failure carries
the id already created: delivery is unknown, so inspect that thread's messages first and
retry the same thread (same id, same model) only if the prompt is absent, instead of
spawning a duplicate. A failed create may also have reached Alma, so inspect recent threads
before retrying. The bridge never retries or changes the model by itself.

On 2026-12-03 the bridge was also exercised from a newly opened agent that Orca itself
launched. Through the server registered locally on that machine it called
`alma_thread_spawn` to dispatch into a named workspace, with Mint DeepSeek V4.1 Flash fixed
in the first request. The spawn receipt named that thread and model, and
`alma_thread_wait` and `alma_thread_messages` on the same thread returned the requested
marker. That was an independent local registration, not the plugin's `mcpServers`
contribution: the contribution path is still verified only up to the generated manifest and
Orca's *From plugins* listing.

Per-message metadata carries no `model` field, and the development host's default is the
same model, so the spawn receipt alone cannot prove the model was forced rather than
defaulted. The thread read-back is what the bridge compares against the request. On
2026-12-03 the read-back path was exercised with a **non-default** model in a dedicated
project: both a bare `mint/auto/hy4flash-free` request (Alma read it back as
`magpie:mint/auto/hy4flash-free`) and a fully qualified `magpie:mint/auto/hy4flash-free`
request passed without a verification warning, an independent `GET /api/threads/:id`
recorded the qualified model, and `alma_thread_wait` returned each prompt's marker.

`alma_bridge_info` is a read-only tool that reports the running process's bridge version,
`started_at`, `uptime_seconds` and `supports_model_dispatch`/`supports_model_readback`.
Use it to recognise a stale session: **a running MCP server keeps the code it started
with**, so after updating the bridge the client must start a new session. An old process
either answers *Unknown tool: alma_bridge_info* or reports a `started_at` earlier than the
updated `server.mjs`'s modification time; restarting the session is the only fix.

| | Plugin (native API) | Bridge (bot delegation) |
|---|---|---|
| Who initiates | You, in the UI | An agent, as a tool call |
| Surface | Projects, threads, messages, models, stop, per-message versions/regenerate/branch | 76 tools: threads, agents, swarms, herdr coding chats, plans, projects, memory, skills, refs, boards — and a raw `alma` passthrough |
| Needs `alma` CLI | No | Yes |
| Needs Node on PATH | No (Orca's worker Node) | Yes (Orca starts `node bridge/server.mjs`) |
| Verified here | `validate` + `check`; a first send and a follow-up in one thread through the browser harness (real UI files, real worker, real Alma, `mint/auto/deepseek-v4.1-flash`) | Starts, lists 76 tools; `alma_health` and `alma_models` succeed; two live stdio `alma_thread_spawn` calls with `magpie:mint/auto/deepseek-v4.1-flash` — one with an explicit project, one inheriting `$ALMA_THREAD_ID` and carrying literal `--file`/`--model` tokens in its prompt — returned threads whose workspace and model matched and whose final reply was the requested marker; a newly opened Orca-launched agent then used the locally registered server to spawn into a named workspace with Mint DeepSeek V4.1 Flash fixed in its first request, and `alma_thread_wait`/`alma_thread_messages` on that same thread returned the marker |

## Optional MCP bridge for agents Orca launches

The tracked manifest has no `mcpServers` entry on purpose: the entry must name the absolute
path of `bridge/server.mjs`, which is different on every machine. `scripts/build-local.mjs`
writes that variant into `.local/alma-console/`, which `.gitignore` excludes.

```bash
(cd bridge && npm ci)                       # exact install from package-lock.json; ~95 packages
node scripts/build-local.mjs --validate     # writes .local/alma-console/ and validates it offline
orca plugin install .local/alma-console     # exit 3 → Approval flow
```

The script's write rules are hard (no override flag): it only writes to a real subdirectory of
this checkout's `.local/`, refuses any symbolic link on the way, and replaces an existing
destination only when it is empty or was generated by a previous run.

What the script does and does not do:

- Copies `plugin/` minus the developer files above — `*.test.ts`/`*.spec.ts`, `src/smoke/`,
  `.orca/` — and also `node_modules/`, any other dot-directory, `.DS_Store`, `*.log`; a
  symbolic link in `plugin/` stops the build instead of being skipped — and prints what it
  left out. Writes the manifest as plain JSON — the tracked manifest, plus the one
  `mcpServers` entry and, when an eligible `--alma-icon` is given, `icon` on the `alma-chat`
  new-file and custom-editor contributions:
  `{ "name": "alma", "command": "node", "args": ["<checkout>/bridge/server.mjs"] }`. The text
  is re-serialized, so compare parsed JSON rather than diffs; this prints nothing:

  ```bash
  diff <(jq -S 'del(.contributes.mcpServers, .contributes.newFiles[].icon, .contributes.customEditors[].icon)' \
             .local/alma-console/orca-plugin.json) \
       <(jq -S 'del(.contributes.newFiles[].icon, .contributes.customEditors[].icon)' \
             plugin/orca-plugin.json)
  ```

- Writes only inside `.local/`, and only to a real directory. `--out` must name a subdirectory
  of `.local/` (relative paths are taken from the checkout root); `.local/` itself and every
  existing component of the destination must be a real directory, never a symbolic link; and
  an existing destination is replaced only when it is empty or carries the
  `.build-local.json` marker a previous run wrote. There is no override flag. A marked
  directory is replaced wholesale on every run, so keep nothing of your own in it.
- Refuses to build the MCP variant when `bridge/node_modules/` is missing, because the server
  would fail to start; says so and prints the `npm ci` line. Stops before writing anything
  when `plugin/orca-plugin.json` already contributes `mcpServers`.
- Records `ALMA_BIN` and `ALMA_API_URL` in the entry's `env` when they are set while
  building, since the app-launched server does not see your shell profile. Nothing else from
  the environment is copied. `ALMA_ORCA_NODE=/abs/path/node` pins the interpreter instead of
  `node` on PATH.
- Never runs `orca` unless `--validate` is given, and then only the offline `plugin validate`.
- `--without-mcp` produces a clean copy with the tracked manifest, byte for byte (plus the
  marker), unless an eligible `--alma-icon` adds the two icon fields.
- `--alma-icon /path/to/icon.png` adds a local PNG to the generated bundle and uses it in
  the Workbench project rail and the sidebar project drawer (`src/chat.css`). When the PNG
  also meets Orca's manifest-icon rule — square, at least 128×128 and at most 256 KiB
  (Orca accepts PNG or WebP; this script accepts PNG) — its relative path is written to
  `contributes.newFiles[].icon`, beside the **Alma 会话工作台** item in the tab-bar **+**
  menu, and to `contributes.customEditors[].icon`, on the editor tab of a `.alma-chat` file.
  A valid PNG that is smaller, non-square or over 256 KiB is used in the CSS only; the
  manifest gets no `icon` fields and the build still validates. The source and builds
  without this option use the letter mark. On the development Mac, the classic portrait came
  from
  `/Applications/Alma.app/Contents/Resources/alma-server/resources/AppIcons/Assets.xcassets/AppIcon.appiconset/64-mac.png`;
  the 0.3.2 tab, menu and editor-tab icons use the 128×128 `128-mac.png` from the same
  `AppIcon.appiconset`.

To update an existing installation from the same bundle directory, rebuild it and run
`orca plugin update local.alma-console`. Orca keeps the existing approval when the update
requests the same access.

Existing registrations of the same bridge elsewhere (Claude Code's `claude mcp add`, Codex's
`config.toml`, `orca bot tools add`) are untouched by any of this; see
[bridge/README.md](bridge/README.md) for those clients. Upgrading or updating the plugin does
not update such a registration: when the installed panel contributes no `mcpServers` entry of
its own, the agent keeps launching whatever `server.mjs` that independent registration names.
Point the registration at the actual current `bridge/server.mjs` (or reinstall the package it
uses) and start a new session, because a running MCP server keeps the code it started with.
`orca bot tools add` gives a single Orca bot the server; the development host has no bot, so
that route is documented but untested.

## Verifying a build

All commands are local. `validate` and `inspect` are offline and never run plugin code;
`check` and `test` run the plugin's code **unsandboxed** on the `node` on PATH — only for
code you trust.

| Command | Covers | Does not cover |
|---|---|---|
| `(cd bridge && npm ci)` | Installs exactly `package-lock.json` (lockfile v3, public registry, integrity for every package, no install scripts). Two runs produce identical `node_modules/.package-lock.json`. | Runtime behaviour of the server. |
| `node scripts/build-local.mjs --validate` | Copies `plugin/` into `.local/`, writes the manifest with the bridge entry (and, for an eligible `--alma-icon`, the two icon fields), applies the write rules above, then runs the offline `validate` on the result. | Installing; anything executed. |
| `orca plugin validate plugin --json` | Manifest schema, `engines.orca` floor, every named file, each literal `orca.host.call` name; reports `needsApproval` and the grants. | Anything executed. |
| `orca plugin inspect plugin --json` | The install content hash and file count. | — |
| `orca plugin check plugin --json` | Validation plus a static check of the custom editor (`src/chat.html`, `src/chat.mjs`, `src/vendor/marked.esm.js`): syntax, missing files, refused imports. | The `ui: "html"` panel is not rendered; the worker is not mounted; no network. |
| `orca plugin test plugin --json` | `src/*.test.ts` through `node:test` with the `orca/testing` kit (mock host, stubbed `fetch`). | The real Orca app, the real Alma. |
| `npm install --prefix .local/dev --no-save typescript@5.9.3 @types/node@24` then `.local/dev/node_modules/.bin/tsc -p scripts/tsconfig.check.json` | Type-check of `plugin/src` with the Orca typings (`orca plugin types plugin` first) plus Node's — dev-only, in the ignored `.local/`; nothing is added to `plugin/`. Both paths are relative to the checkout root, so the command is the same on any machine. | Runtime. |
| Bridge: start it and send `initialize` + `tools/list` over stdio | 76 tools, every `inputSchema` an object. | Tool calls against a real Alma. |
| `(cd bridge && npm test)` | The spawn tool over the real stdio server with a fake `alma`: both paths' argv and stdin, workspace inheritance, invalid models, create and send failures, unknown delivery without retry, model read-back match/mismatch/unknown with provider-prefix normalization, `alma_bridge_info`, and recovery from a large-stdin EPIPE. | Real Alma and any model call. |

To run the browser checks against a local Alma, install Playwright into the ignored
`.local/` directory and point the harness at it:

```bash
npm install --prefix .local/smoke --no-save playwright@1.65.1
ALMA_SMOKE_DEPS="$PWD/.local/smoke/node_modules" ALMA_SMOKE_SHOTS="$PWD/.local/smoke/shots" \
  node plugin/src/smoke/run.mjs
```

The harness uses local Chrome on macOS by default. Use `ALMA_SMOKE_CHROME` to select a
browser executable and `ALMA_SMOKE_BASE` to select the Alma API address. Each run creates
an isolated project in Alma and prints its project and thread IDs. When the run ends — normally,
on failure or on Ctrl-C — it archives that one workspace, so the project does not stay in the
default project list; Alma keeps the row and its threads, and the disposable `/tmp` folder is
left in place. Screenshots can contain local project names and should stay on the development
machine.

See [Status and roadmap](#status-and-roadmap) for the observed results.

## Status and roadmap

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
  threads (see [循环总览](#循环总览)). Each row shows the thread title, the prompt, `每 <interval> ·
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
  正在运行的子代理 and 任务编队 (see [Run supervision](#run-supervision)).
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
grant 「本会话始终允许」. Details are in [Optional MCP bridge](#optional-mcp-bridge-for-agents-orca-launches)
and [Project approval rules](#project-approval-rules).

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
  404s and unreadable answers to the messages in [回收站](#回收站-trash), and schedules the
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
  lives outside Git (see [Privacy](#privacy)); the repository itself carries none of it.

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

## Security notes

- `trusted-worker` means the plugin's worker runs as your user. Keep the install to this
  repository's files and read the grant list before approving.
- The plugin contacts only `baseUrl`. Links in rendered markdown open through Orca's
  `shell.openExternal`, which takes `http:`, `https:` and `mailto:` only, needs a click or key
  press in the frame, and asks the person before an http(s) host the plugin was not allowed.
- The bridge spawns `alma` with your full environment, and its output (including stderr)
  flows back to the calling agent. Its typed tools include destructive ones
  (`alma_thread_delete`, `alma_agent_delete`, `alma_memory_delete`, `alma_swarm_kill`,
  `alma_herdr_close`, `alma_plan_reset`), and `alma_run` reaches **every** `alma` subcommand,
  including ones the typed surface leaves out. Tools carry no MCP annotations, so clients
  cannot tell read-only from destructive calls. Details and open issues:
  [bridge/REVIEW.md](bridge/REVIEW.md).
- Nothing in this repository needs a secret. Do not put tokens in `settings`, the manifest's
  `env`, or anything committed; `alma` keeps its own provider credentials.

## Privacy

What stays off GitHub and why:

- `.local/` (ignored) — the generated install bundle, the pinned MCP entry with this
  checkout's absolute path, the local brand icon taken from the installed Alma.app, desktop
  screenshots and test fixtures. Desktop captures can show local project names.
- Alma data — projects, threads and drafts created while testing (for example the
  `orca-desktop-031` and `orca-smoke-*` projects) live in the local Alma, not in this
  repository. Names in the README's verification record identify those projects so the
  results can be reproduced; they carry nothing beyond that.
- Provider credentials — kept by `alma` itself; nothing here reads or stores tokens.

## License

[MIT](LICENSE). The upstream Orca plugin schema is documented by Orca's own `orca plugin types`
output; the classic Alma portrait used for local builds belongs to Alma and is **not**
included in this repository — builds on other machines render the letter mark.

## Publishing checklist

Released so far: `v0.3.2`, `v0.3.3`, `v0.4.0`, `v0.5.0`, `v0.6.0`, `v0.7.0`, `v0.8.0`, `v0.9.0`, `v0.10.0`, `v0.11.0`, `v0.12.0`, `v0.13.0`, `v0.14.0`, `v0.15.0`, `v0.16.0`, `v0.17.0`, `v0.18.0`, `v0.19.0`, `v0.20.0`, `v0.21.0`, `v0.22.0`, `v0.23.0`, `v0.24.0`, `v0.25.0`, `v0.26.0`, `v0.27.0`, `v0.28.0`, `v0.29.0`, `v0.30.0`, `v0.31.0`, `v0.32.0`, `v0.32.1`, `v0.33.0`, `v0.34.0`, `v0.35.0`, `v0.36.0`, `v0.36.1`, `v0.37.0`, `v0.37.1`, `v0.38.0`, `v0.39.0`, `v0.40.0`, `v0.41.0`, `v0.42.0`, `v0.43.0`, `v0.44.0`, `v0.45.0`, `v0.46.0`, `v0.47.0`, `v0.48.0`, `v0.49.0`, `v0.50.0`, `v0.51.0`, `v0.52.0`, `v0.53.0`, `v0.54.0`, `v0.55.0`, `v0.56.0`, `v0.57.0`, `v0.58.0`, `v0.59.0`, `v0.60.0`, `v0.61.0`, `v0.62.0`, `v0.63.0`, `v0.64.0`, `v0.65.0`, `v0.66.0`, `v0.67.0`, `v0.68.0`, `v0.69.0`, `v0.69.1`, `v0.69.2` and `v0.70.0`. For a new version, run the verification table above,
bump `plugin/orca-plugin.json`, update the status line and the version's section here, commit
and push `main`, tag the version, and create the GitHub release. Before a catalog listing,
optionally add `license`, `repository`, `homepage` and `author` to the manifest and print the
catalog entry with `orca plugin release-entry plugin --json`. Screenshots for the plugin page
are optional manifest fields; by policy none are kept in this repository.
