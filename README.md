**English** | [简体中文](README.zh-CN.md)

<p align="center">
  <img src="plugin/src/alma-brand.png" alt="Alma Console icon" width="56" height="56">
</p>

# Alma Console for Orca

Chat with your local [Alma](https://github.com/yetone/alma) directly inside the [Orca](https://github.com/stablyai/orca) sidebar or an editor tab. Start tasks in isolated Git worktrees, inspect changes from a reply, jump to a source line, and draft review comments in the same conversation.

> **Unofficial community plugin notice**: This repository is an **unofficial community plugin** for Orca. It is **not affiliated with, sponsored by, or endorsed by Alma or yetone**. Thanks to **yetone** ([`yetone/alma`](https://github.com/yetone/alma)) for creating Alma. This repository does not bundle Alma; it connects to your local Alma service over HTTP + WebSocket.

**[v0.80.2](https://github.com/Mike666wq/orca-alma/releases/tag/v0.80.2)** (standalone ACP `0.80.0` · optional MCP bridge `0.70.0`) · [Full Technical Reference](docs/reference.md) · [简体中文主页](README.zh-CN.md) · [Changelog](CHANGELOG.md)

![Alma Console workbench](docs/images/workbench.png)

---

## Documentation map

| Guide | Audience & topics |
| --- | --- |
| [Full English Technical Reference](docs/reference.md) | Complete feature guide, settings, architecture, security notes, and build verification |
| [简体中文主页 (README.zh-CN.md)](README.zh-CN.md) | Chinese home page with quickstart, examples, and navigation |
| [中文安装与权限指南](docs/installation.md) | Installation, 0.70.0 upgrade permissions, local builds, uninstall & dev unload |
| [中文日常使用指南](docs/usage.md) | Sidebar vs `.alma-chat`, models, approvals, `@` / `/`, attachments, shortcuts, management tools |
| [中文工作树与代码审查](docs/review.md) | Worktree isolation (`setup: 'skip'`), change attribution, line comments & jump limits |
| [中文常见问题与排查](docs/troubleshooting.md) | Connection checks, read-only self-check, drag-and-drop & dev-override troubleshooting |
| [Standalone ACP agent](acp/README.md) ([中文](acp/README.zh-CN.md)) | Experimental standalone stdio ACP v1 adapter (`0.80.0`, external clients only) |
| [Optional MCP bridge](bridge/README.md) ([中文](bridge/README.zh-CN.md)) | Optional 76-tool MCP server (`0.70.0`) for Claude Code, Codex, or Orca agents |

---

## What Alma is

Alma is a local AI agent application with an HTTP + WebSocket API (default `http://127.0.0.1:23001`) and a command-line tool, `alma`. It owns projects, chat threads, models from several providers, and long-running agent sessions. This repository does not contain Alma; it only talks to it.

## Requirements

| For | Need |
| --- | --- |
| The plugin | Orca desktop **≥ 1.4.276** (worktrees and review workflow verified on 1.4.323). |
| The plugin | Local Alma running at `baseUrl` (default `http://127.0.0.1:23001`). Talks to Alma's HTTP + WebSocket API directly; does **not** need the `alma` CLI. |
| Worktrees and review | Local Alma, a local Git worktree registered in Orca, and `git` and `orca` on the worker `PATH`. |
| Optional MCP bridge | Node **≥ 18** and the `alma` CLI (`~/.local/bin/alma` or `ALMA_BIN`). |
| Local build script | Node **≥ 18**; no npm packages. |

The plugin UI strings are in Chinese.

## Install the plugin (no bridge)

Start your local Alma service first, then install the **v0.80.2** release tag:

```bash
orca plugin install https://github.com/Mike666wq/orca-alma/tree/v0.80.2/plugin
```

Or build a clean local bundle from this checkout (omitting developer tests and smoke files):

```bash
node scripts/build-local.mjs --without-mcp --validate
orca plugin install .local/alma-console
```

You can also find **Alma Console** in Orca's community plugin catalog (catalog sync timing depends on the directory).

> **Upgrading from 0.70.0**: v0.80.2 adds `workspace:read`, `workspace:write`, and `workspace:create` for worktree selection, source jumps, and creating worktrees on request. Orca will ask you to review and approve the updated grants.

Confirm installation with `orca plugin list` (status should be `running`).

## Approval flow (exact)

Orca never installs executable plugin code silently, and `scripts/build-local.mjs` never runs `install`, `dev load`, or `--approve`.

1. Run `orca plugin install ...` without `--approve`. It exits **3** (`approval_required`), writes nothing, and prints the exact grants plus a command ending in `--approve <fingerprint>`.
2. Review the grants carefully:
   - Execution: `trusted-worker` (separate local Node.js process with your OS user account's access).
   - Capabilities: `storage:own`, `settings:own`, `notifications:show`, `workspace:read`, `workspace:write`, `workspace:create`.
   - **Orca grant scope vs. plugin behavior**: Orca's workspace capabilities cover broad host operations; this plugin only lists worktrees/terminals, opens source files or native diffs, focuses existing terminals without typing into them, and creates a worktree only when you explicitly request one (always passing `setup: 'skip'`, so project setup scripts are **not** run).
   - Contributions: right-sidebar panel, `.alma-chat` custom editor and new-file kind, commands, status bar item, and settings. Only the optional bridge build adds `mcpServers`.
3. Re-run the exact command Orca printed with `--approve <fingerprint>`.

To disable, uninstall, or exit a local dev override:

```bash
orca plugin disable <plugin-key>
orca plugin uninstall <plugin-key>
orca plugin dev unload local.alma-console   # exits a local dev load/watch override
```

See the [Full Technical Reference](docs/reference.md#approval-flow-exact) for exit codes and details.

## Worktrees and code review

![Reviewing changes and drafting line comments](docs/images/review.png)

- **Worktree isolation**: Open **工作树** to start a new thread in a selected worktree, create an isolated worktree from a branch (passing `setup: 'skip'` so setup scripts are skipped), or focus an existing terminal.
- **Change review & line comments**: Open **审查改动** (docked beside the chat on wide panes, above the composer on narrow panes) to inspect **本轮改动** vs **当前工作区**, jump to source lines (`src/app.ts:42`, `src/app.ts:10-20`, `src/app.ts#L10-L20`), open Orca's **原生 Diff**, and draft line comments into the composer before sending manually.
- **Attachments & composer**: Grouped model picker, `@` refs, `/` skills & prompts, 4 MiB chunked clipboard image paste, strict drag-and-drop (trusting only host-provided absolute `File.path` on real dropped `File` objects, never inferring paths from `text/uri-list`; non-image files without a trusted path open manual path entry), one-click code block copy, and single-line footer management tools (**编排**, **用量**, **更多**).

Full walkthroughs: [Full Technical Reference](docs/reference.md#using-it) · [中文工作树与代码审查](docs/review.md) · [中文日常使用指南](docs/usage.md).

## Optional MCP bridge for agents Orca launches

Alma Console talks to Alma directly and does **not** require MCP. If you want Claude Code, Codex, or Orca-launched agents to call Alma as 76 MCP tools, see [bridge/README.md](bridge/README.md) ([中文](bridge/README.zh-CN.md)) and read [bridge/REVIEW.md](bridge/REVIEW.md) first:

```bash
(cd bridge && npm ci)
node scripts/build-local.mjs --validate
orca plugin install .local/alma-console
```

For full `build-local.mjs` options (including `--alma-icon`, `--without-mcp`, and `--out`), see [Full Technical Reference](docs/reference.md#optional-mcp-bridge-for-agents-orca-launches).

## Verifying a build

All verification commands are local and offline (`validate` and `inspect` never execute plugin code):

```bash
node scripts/build-local.mjs --without-mcp --validate
orca plugin validate plugin --json
orca plugin check plugin --json
orca plugin test plugin --json
node --test plugin/src/ui-modules.test.mjs
```

See the full verification matrix in [Full Technical Reference](docs/reference.md#verifying-a-build).

## Privacy

By default the plugin only communicates with your local Alma service (`http://127.0.0.1:23001`). Clipboard images are held transiently in worker memory and never persisted to storage. Adding a review comment to a draft copies the branch name, worktree path, line number, and up to 120 characters of code context into your composer for manual review before sending. See [Full Technical Reference](docs/reference.md#privacy) for full details.

## License

Code and the original geometric console icon (`plugin/src/alma-brand.png`, source at `docs/images/console-icon.svg`) in this repository are licensed under the [MIT License](LICENSE). The upstream `yetone/alma` icon is no longer distributed; see [plugin/THIRD_PARTY_NOTICES.md](plugin/THIRD_PARTY_NOTICES.md) for historical attribution.
