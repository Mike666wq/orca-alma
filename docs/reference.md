[English Home](../README.md) | [简体中文](../README.zh-CN.md) · [中文使用指南](usage.md) · [中文安装指南](installation.md)

# Alma Console for Orca — Full Technical Reference

Chat with [Alma](#what-alma-is) in the [Orca](https://github.com/stablyai/orca) sidebar or an editor tab. Inspect changes from a reply, jump to a source line and draft a review comment in the same conversation.

**[v0.80.2](https://github.com/Mike666wq/orca-alma/releases/tag/v0.80.2)** (standalone ACP `0.80.0` · optional MCP bridge `0.70.0`) · [Standalone Alma ACP agent](../acp/README.md) · [中文安装与审查指南](../REVIEW.md) · [Worktrees and code review](#worktrees-and-code-review) · [Changelog](../CHANGELOG.md)

The [latest published release](https://github.com/Mike666wq/orca-alma/releases/latest) can differ from the version on this branch. To try the code here, [install the plugin from this checkout](#install-the-plugin-no-bridge). The optional [MCP bridge](../bridge/README.md) lets agents launched by Orca call Alma tools.

```
orca-alma/
├── plugin/            the Orca plugin for a running Alma service (HTTP + WebSocket only)
│   ├── orca-plugin.json
│   ├── THIRD_PARTY_NOTICES.md  unofficial notice and historical attribution
│   └── src/           worker (src/worker.ts), UI (src/chat.html + src/chat.mjs),
│                      bundled brand icon (src/alma-brand.png), modular UI components
│                      (model-picker.mjs, tool-groups.mjs, composer-ui.mjs,
│                      compat-check.mjs, review-ui.mjs, stream.mjs)
├── acp/               self-contained standalone ACP v1 stdio agent (0.80.0; server.mjs + agent.mjs)
├── bridge/            optional MCP server: 76 tools that drive the alma CLI (unchanged at 0.70.0)
├── REVIEW.md          Chinese setup and review guide
├── CHANGELOG.md       version history and verification notes
├── scripts/
│   ├── build-local.mjs      generates .local/alma-console/, the install bundle (plugin + this checkout's bridge)
│   └── tsconfig.check.json  developer type-check config
└── .gitignore
```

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
| The plugin | Orca desktop **≥ 1.4.276** (the `mcpServers`, `statusBarItems`, `settings`, `customEditors` and `newFiles` contributions it declares all need at most this; the new review workflow was tested on 1.4.323). |
| The plugin | Alma running and reachable at the `baseUrl` setting (default `http://127.0.0.1:23001`). The plugin talks to Alma's HTTP API and WebSockets directly; it does **not** need the `alma` CLI. |
| The plugin | A worker Node with a global `WebSocket`. Orca 1.4.284 embeds Electron 45.4.1 / Node 24.22.3, which has it. Other Orca versions in the supported range were not checked. |
| Worktrees and review | Local Alma, a local Git worktree registered in Orca and `git` and `orca` on the worker PATH. The plugin uses `workspace.list`, `workspace.open`, `workspace.create`, `terminal.list` and `terminal.focus`. |
| The optional bridge | Node **≥ 18** (the MCP SDK's floor) and the `alma` CLI at `~/.local/bin/alma`, or wherever `ALMA_BIN` points. |
| Building the local install directory | Node ≥ 18; no npm packages. |
| Developer type-check | TypeScript 5.9 and `@types/node`, installed dev-only into the ignored `.local/dev/` (see [Verifying a build](#verifying-a-build)). |

The plugin UI strings are in Chinese; this README is in English.

## Install the plugin (no bridge)

The tracked manifest uses relative paths and installs without the MCP bridge. Upgrading from 0.70.0 adds three [workspace permissions](#approval-flow-exact). Read the updated grants before approving the plugin.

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
   - capabilities `storage:own`, `settings:own`, `notifications:show`, `workspace:read`, `workspace:write`, `workspace:create`
   - The three workspace grants let the plugin list worktrees and terminals, open a workspace, focus a terminal and create a worktree on request. The plugin skips setup scripts when creating a worktree. Orca may grant broader operations than these actions use.
   - Contributions include a panel, commands, custom editor, new-file kind, status bar item and settings. Only the optional bridge build adds `mcpServers alma (node <path>/bridge/server.mjs)`.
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

### Composer, worktrees and standalone ACP

The toolbar above the draft shows the bound or matched branch, a one-click **一键关联目录** button when the current Orca local directory is not yet linked to an Alma project, a terminal picker, **审查改动**, and session diff totals. Open the totals to inspect recent writes grouped by path. Open **审查改动** for the current working tree. The dock sits above the draft in a narrow pane and alongside the conversation at 1060 CSS pixels or wider. **弹出** and **停靠** move an open review without losing the note you are editing.

- **Native HTTP + WebSocket only**: Starting in 0.80.0, Alma Console no longer includes an in-panel ACP toggle or in-process ACP execution. All turns use Alma's native HTTP and WebSocket APIs (upstream `source: 'acp'` tool approval risk detection is preserved). Editors with custom ACP command support can run the self-contained [standalone stdio agent](../acp/README.md) (`acp/server.mjs` + `acp/agent.mjs`, version `0.80.0`), which needs no MCP registration.
- **Enhanced composer, brand icon, code copy & narrow-pane safety**: Bundled original geometric console icon (`src/alma-brand.png`, source `docs/images/console-icon.svg`) in the sidebar/drawer header and Orca manifest (`icon`, `contributes.newFiles[0].icon`, `contributes.customEditors[0].icon`, keeping `panels[0].icon` and `statusBarItems[0].icon` as `"bot"`) with clean `A` fallback on load failure; single-line rail footer (`编排` / `用量` / `更多`) and wide-screen composer bottom-right clearance so Orca's floating overlay never covers the Send button; one-click Markdown code block copy copying exact verbatim code with automatic `Range` selection fallback when clipboard permission is denied; grouped model picker by provider/family with search; `@` reference lookup via optional `/api/refs/search` inserting Alma's `@[label](alma://kind/id)` syntax (with cooldown recovery after transient failures and reset on reconnect); `/` slash menu combining skills and prompts with IME safety; clipboard image paste (chunked over Orca's 64 KiB frame lane, up to 4 MiB per image in transient worker memory, never persisted to storage, capturing draft/session context synchronously before async reads so session switches abort & unstage cleanly, disabling send for a draft only while its own attachment work is in flight) and strict local-only drag-and-drop (trusting only host-provided absolute `File.path` on real dropped `File` objects, never inferring paths from `text/uri-list` even when basenames match, staging dropped image bytes in chunks and opening manual path entry for non-image files without a trusted absolute `File.path`); synchronous rapid-send deduplication plus `selectionVersion` guards on `branchFrom`, `switchVersion`, `regenerate`, `generateThreadTitle`, and same-thread switch-out-and-back sends; client-side per-session input history (`Alt+↑/↓`, preserving unsent draft text); and collapsible other-session pending approvals/questions for narrow 320px panels.

### Worktrees and code review

1. Add your local Git repository to Orca. Use the same worktree root for the Alma project. Choose **工作树** beside **新建会话** to reuse a tree, create a new one from a committed branch or focus a terminal. Ordinary chats leave Git alone.
2. Click **查看改动** below a reply. **本轮改动** shows files whose current changes match the message's edit records. **查看整个工作区** includes unrelated changes. When the evidence is incomplete, the panel shows **当前工作区**. Check the branch and directory before following an old reference.
3. Expand a file. Click a line number to open its source, or **原生 Diff** for the whole file in the selected staged or unstaged state. When the index and working copy differ, use the staged diff to avoid an inaccurate line number.
4. Click **批注** on a line, then **加入草稿**. Review the path, branch and excerpt in the draft before sending. Unadded notes live only in the current panel. If a file changes, refresh before jumping again.

![Reviewing a change in the Alma panel with offline sample data](review.png)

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

In the transcript an image draws as a thumbnail with its filename. Orca's isolated guest
content policy sets `img-src 'self' data: blob:` — allowing bundled `'self'` assets (such as
`src/alma-brand.png`), `data:` URLs, and `blob:` URLs, but not external or `http://127.0.0.1`
URLs — so the worker fetches the gallery copy (`/api/gallery/cache/<file>`) and hands the panel
a `data:` URL, capped at 600 KiB; a larger or missing image falls back to a filename chip.
Other attachments keep the one-line `附件 · <path>` note Alma records for them. Drag-and-drop
only trusts host-provided absolute `File.path` on real dropped `File` objects (never inferring
local paths from `text/uri-list` or external strings); dropped or pasted images stage their
bytes in chunks, while non-image files without a trusted absolute `File.path` open the manual
path entry popover. Pending chips are kept in memory only: storage refuses values over 256 KiB
and the draft is written on every keystroke, so attachments do not survive closing the panel —
which is the right outcome for a stale path.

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

- Copies `plugin/` (including the bundled MIT-licensed `src/alma-brand.png` and `THIRD_PARTY_NOTICES.md`) minus the developer files above — `*.test.ts`/`*.spec.ts`, `src/smoke/`,
  `.orca/` — and also `node_modules/`, any other dot-directory, `.DS_Store`, `*.log`; a
  symbolic link in `plugin/` stops the build instead of being skipped — and prints what it
  left out. Writes the manifest as plain JSON — the tracked manifest (which already points
  top-level `icon`, `contributes.newFiles[0].icon`, and `contributes.customEditors[0].icon` at
  `src/alma-brand.png`), plus the one `mcpServers` entry when building with MCP:
  `{ "name": "alma", "command": "node", "args": ["<checkout>/bridge/server.mjs"] }`. The text
  is re-serialized, so compare parsed JSON rather than diffs; this prints nothing:

  ```bash
  diff <(jq -S 'del(.icon, .contributes.mcpServers, .contributes.newFiles[].icon, .contributes.customEditors[].icon)' \
             .local/alma-console/orca-plugin.json) \
       <(jq -S 'del(.icon, .contributes.newFiles[].icon, .contributes.customEditors[].icon)' \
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
- `--without-mcp` produces a clean copy with the tracked manifest (including the bundled
  `src/alma-brand.png` and its top-level + contribution manifest icon fields), unless an
  ineligible `--alma-icon` override strips those manifest `icon` fields.
- `--alma-icon /path/to/icon.png` overrides the bundled `src/alma-brand.png` in the generated
  bundle. When the override PNG meets Orca's manifest-icon rule — square, at least 128×128
  and at most 256 KiB (Orca accepts PNG or WebP; this script accepts PNG) — the manifest
  keeps `icon: "src/alma-brand.png"` on top-level `icon`, `contributes.newFiles[0]`, and
  `contributes.customEditors[0]` (leaving `panels[0].icon` and `statusBarItems[0].icon` as
  `"bot"`). When the override PNG is valid but smaller, non-square, or over 256 KiB, the
  script uses it in the UI only and strips all three manifest `icon` fields so the build still
  validates cleanly.

To update an existing installation from the same bundle directory, rebuild it and run
`orca plugin update local.alma-console`. Orca keeps the existing approval when the update
requests the same access.

Existing registrations of the same bridge elsewhere (Claude Code's `claude mcp add`, Codex's
`config.toml`, `orca bot tools add`) are untouched by any of this; see
[bridge/README.md](../bridge/README.md) for those clients. Upgrading or updating the plugin does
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
| `node scripts/build-local.mjs --validate` | Copies `plugin/` into `.local/`, writes the manifest with the bridge entry (and, for an eligible `--alma-icon`, the top-level and contribution icon fields), applies the write rules above, then runs the offline `validate` on the result. | Installing; anything executed. |
| `orca plugin validate plugin --json` | Manifest schema, `engines.orca` floor, every named file, each literal `orca.host.call` name; reports `needsApproval` and the grants. | Anything executed. |
| `orca plugin inspect plugin --json` | The install content hash and file count. | — |
| `orca plugin check plugin --json` | Validation plus a static check of the custom editor (`src/chat.html`, `src/chat.mjs`, `src/vendor/marked.esm.js`): syntax, missing files, refused imports. | The `ui: "html"` panel is not rendered; the worker is not mounted; no network. |
| `orca plugin test plugin --json` | `src/*.test.ts` through `node:test` with the `orca/testing` kit (mock host, stubbed `fetch`). | The real Orca app, the real Alma. |
| `npm install --prefix .local/dev --no-save typescript@5.9.3 @types/node@24` then `.local/dev/node_modules/.bin/tsc -p scripts/tsconfig.check.json` | Type-check of `plugin/src` with the Orca typings (`orca plugin types plugin` first) plus Node's — dev-only, in the ignored `.local/`; nothing is added to `plugin/`. Both paths are relative to the checkout root, so the command is the same on any machine. | Runtime. |
| Bridge: start it and send `initialize` + `tools/list` over stdio | 76 tools, every `inputSchema` an object. | Tool calls against a real Alma. |
| `(cd bridge && npm test)` | The spawn tool over the real stdio server with a fake `alma`: both paths' argv and stdin, workspace inheritance, invalid models, create and send failures, unknown delivery without retry, model read-back match/mismatch/unknown with provider-prefix normalization, `alma_bridge_info`, and recovery from a large-stdin EPIPE. | Real Alma and any model call. |

The offline browser suite exercises both the sidebar and the editor with sample data. It covers navigation, review drafts and the worktree selector. Set `ALMA_REVIEW_SCREENSHOT` to a PNG path to capture the example dialog.

```bash
npm install --prefix .local/smoke --no-save playwright@1.65.1
ALMA_SMOKE_DEPS="$PWD/.local/smoke/node_modules" node plugin/src/smoke/panel-init.mjs
```

The separate live browser suite below connects to a running Alma and creates temporary test data.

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

### 0.80.2 · 2026-12-26

Alma Console 0.80.2 replaces the previously bundled upstream icon with an original geometric console icon (`docs/images/console-icon.svg` → `plugin/src/alma-brand.png`) and adds explicit unofficial community plugin disclosures in the manifest, READMEs, and notices. No functional, permission, ACP (`0.80.0`), or MCP bridge (`0.70.0`) changes.

### 0.80.1 · 2026-12-26

Alma Console 0.80.1 ships with the experimental standalone ACP adapter at 0.80.0 and the optional MCP bridge at 0.70.0. On macOS, 244 plugin tests, 51 offline browser checks and 7 simulated ACP tests passed. Orca loaded both panel widths, and all 8 read-only compatibility probes succeeded. See the [release history](../CHANGELOG.md).

### Previous checks on the 0.71.0 development snapshot

On 2026-12-26, 231 plugin tests and 47 offline browser checks passed. TypeScript and Orca plugin checks passed too. On macOS with Orca 1.4.323, a real chat opened the correct branch, source lines and native file diff. Worktree creation and draft insertion were verified in isolated tests. See the [Chinese walkthrough](../REVIEW.md) and [previous verification records](../CHANGELOG.md).

The plugin uses Git and the Orca CLI for review. Alma chat still uses HTTP and WebSocket. Focusing a terminal does not attach an ACP process. Review comments are drafted in the plugin. Native diff comments are not imported.

## Security notes

- `trusted-worker` means the plugin's worker runs as your user. Keep the install to this
  repository's files and read the grant list before approving.
- The worker calls the configured Alma service at `baseUrl`. Point it directly at the service because HTTP redirects are rejected. Local review and worktree selection require a loopback service and a local repository registered in Orca. The worker invokes `git` and `orca` for review actions. External links in rendered markdown open through Orca's
  `shell.openExternal`, which takes `http:`, `https:` and `mailto:` only, needs a click or key
  press in the frame, and asks the person before an http(s) host the plugin was not allowed.
- The bridge spawns `alma` with your full environment, and its output (including stderr)
  flows back to the calling agent. Its typed tools include destructive ones
  (`alma_thread_delete`, `alma_agent_delete`, `alma_memory_delete`, `alma_swarm_kill`,
  `alma_herdr_close`, `alma_plan_reset`), and `alma_run` reaches **every** `alma` subcommand,
  including ones the typed surface leaves out. Tools carry no MCP annotations, so clients
  cannot tell read-only from destructive calls. Details and open issues:
  [bridge/REVIEW.md](../bridge/REVIEW.md).
- Nothing in this repository needs a secret. Do not put tokens in `settings`, the manifest's
  `env`, or anything committed; `alma` keeps its own provider credentials.

## Privacy

Opening review reads local Git patches, including non-ignored untracked files. A review comment copies its short code excerpt and working directory into the draft. Check these details before sending. A new worktree may register its local path in Alma. Focusing a terminal never forwards a prompt.

What stays off GitHub and why:

- `.local/` (ignored) — the generated install bundle, the pinned MCP entry with this
  checkout's absolute path, optional local `--alma-icon` overrides, desktop
  screenshots and test fixtures. Desktop captures can show local project names.
- Alma data — projects, threads and drafts created while testing (for example the
  `orca-desktop-031` and `orca-smoke-*` projects) live in the local Alma, not in this
  repository. Names in the [historical verification records](../CHANGELOG.md) identify those projects so the
  results can be reproduced; they carry nothing beyond that.
- Provider credentials — kept by `alma` itself; nothing here reads or stores tokens.

## License

[MIT](../LICENSE). This repository is an **unofficial** Orca plugin for Alma. The upstream Orca
plugin schema is documented by Orca's own `orca plugin types` output. Starting in v0.80.2, `plugin/src/alma-brand.png` is an original geometric console icon
(source at `docs/images/console-icon.svg`) licensed under this repository's MIT License.
The upstream `yetone/alma` icon is no longer distributed; see
[`plugin/THIRD_PARTY_NOTICES.md`](../plugin/THIRD_PARTY_NOTICES.md) for historical attribution.

## Publishing checklist

Released so far: `v0.3.2`, `v0.3.3`, `v0.4.0`, `v0.5.0`, `v0.6.0`, `v0.7.0`, `v0.8.0`, `v0.9.0`, `v0.10.0`, `v0.11.0`, `v0.12.0`, `v0.13.0`, `v0.14.0`, `v0.15.0`, `v0.16.0`, `v0.17.0`, `v0.18.0`, `v0.19.0`, `v0.20.0`, `v0.21.0`, `v0.22.0`, `v0.23.0`, `v0.24.0`, `v0.25.0`, `v0.26.0`, `v0.27.0`, `v0.28.0`, `v0.29.0`, `v0.30.0`, `v0.31.0`, `v0.32.0`, `v0.32.1`, `v0.33.0`, `v0.34.0`, `v0.35.0`, `v0.36.0`, `v0.36.1`, `v0.37.0`, `v0.37.1`, `v0.38.0`, `v0.39.0`, `v0.40.0`, `v0.41.0`, `v0.42.0`, `v0.43.0`, `v0.44.0`, `v0.45.0`, `v0.46.0`, `v0.47.0`, `v0.48.0`, `v0.49.0`, `v0.50.0`, `v0.51.0`, `v0.52.0`, `v0.53.0`, `v0.54.0`, `v0.55.0`, `v0.56.0`, `v0.57.0`, `v0.58.0`, `v0.59.0`, `v0.60.0`, `v0.61.0`, `v0.62.0`, `v0.63.0`, `v0.64.0`, `v0.65.0`, `v0.66.0`, `v0.67.0`, `v0.68.0`, `v0.69.0`, `v0.69.1`, `v0.69.2`, `v0.70.0`, `v0.80.1` and `v0.80.2`. For a new version, run the verification table above,
bump `plugin/orca-plugin.json`, update the status line and the version's section here, commit
and push `main`, tag the version, and create the GitHub release. Before a catalog listing,
optionally add `license`, `repository`, `homepage` and `author` to the manifest and print the
catalog entry with `orca plugin release-entry plugin --json`. Use offline sample data for documentation screenshots. Keep live desktop captures under the ignored `.local/` directory.
