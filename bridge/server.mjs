#!/usr/bin/env node
/**
 * alma-orca-bridge
 *
 * An MCP (Model Context Protocol) server that exposes Alma's full agent
 * capability surface to MCP clients (Orca-hosted Claude Code, Codex, Orca bots).
 *
 * Every tool ultimately runs the local `alma` CLI with an argv array (no shell),
 * so anything Alma's CLI supports is reachable. Typed tools add ergonomic,
 * self-documenting wrappers for the common orchestration flows.
 *
 * stdout is reserved for MCP JSON-RPC. All logging goes to stderr.
 */

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const ALMA_BIN = process.env.ALMA_BIN || `${homedir()}/.local/bin/alma`;

const DEFAULT_TIMEOUT_MS = 120_000;

/** The Alma Console release this bridge ships with; shown by alma_bridge_info. */
const BRIDGE_VERSION = "0.70.0";

/** Same default as the alma CLI; used only to read a thread back after a model send. */
const ALMA_API_URL = (process.env.ALMA_API_URL || "http://localhost:23001").replace(/\/+$/, "");
const READBACK_TIMEOUT_MS = 10_000;

/** Wall-clock start of this process, not of this module, so it dates the running copy. */
const STARTED_AT = new Date(Date.now() - process.uptime() * 1000);

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function durMs(v, defMs) {
  if (!v) return defMs;
  const m = String(v).trim().match(/^(\d+)(s|m|h)?$/i);
  if (!m) return defMs;
  const n = Number(m[1]);
  const u = (m[2] || "s").toLowerCase();
  return n * (u === "s" ? 1000 : u === "m" ? 60_000 : 3_600_000);
}

function pushFlag(argv, flag, val) {
  if (val === undefined || val === null || val === "") return;
  if (val === true) argv.push(flag);
  else argv.push(flag, String(val));
}

/** One Alma CLI run, formatted the way a failed tool call reports it. */
function failureText(argv, res, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let text = res.out.trim();
  if (res.timedOut) text += `\n\n[timed out after ${timeoutMs} ms]`;
  return `alma ${argv.join(" ")} exited ${res.code}\n--- stdout ---\n${text || "(empty)"}\n--- stderr ---\n${res.err.trim() || "(empty)"}`;
}

/** The id printed by `alma thread create`, e.g. ✅ Created thread: <id> "<title>". */
function parseCreatedThreadId(out) {
  const m = String(out).match(/Created thread:\s*(\S+)/);
  return m ? m[1] : "";
}

/**
 * The workspace id printed by `alma project current`: normally
 * "<id>  <name>  <path>"; for a temporary workspace the id appears in
 * "(uncategorized — temporary workspace <id>)". An uncategorized thread
 * with no workspace yields no id, matching `thread spawn`'s inheritance.
 */
function parseCurrentProjectId(out) {
  const s = String(out).trim();
  const m =
    s.match(/^([A-Za-z0-9_-]+)\s/) ||
    s.match(/temporary workspace ([A-Za-z0-9_-]+)/) ||
    s.match(/^\(workspace ([A-Za-z0-9_-]+) not found\)$/);
  return m ? m[1] : "";
}

/** Run the alma binary. argv is passed verbatim (never through a shell). */
function runAlma(argv, { stdin, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };

    let child;
    try {
      child = spawn(ALMA_BIN, argv, {
        env: {
          ...process.env,
          PATH:
            process.env.PATH ||
            "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      finish({ code: -1, out: "", err: String(e), timedOut: false });
      return;
    }

    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
      }, 2000);
    }, timeoutMs);

    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      finish({ code: -1, out, err: err + String(e), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({ code, out, err, timedOut });
    });

    try {
      // The child may exit before reading stdin; without this listener that
      // would crash the bridge with an unhandled EPIPE.
      child.stdin.on("error", () => {});
      if (stdin !== undefined && stdin !== null) child.stdin.write(String(stdin));
      child.stdin.end();
    } catch {}
  });
}

/**
 * Read a thread's current model back from Alma (GET /api/threads/:id).
/**
 * Read a thread's current model back from Alma (GET /api/threads/:id).
 *
 * The CLI has no subcommand that prints a thread's model, and `thread send`
 * exiting 0 does not prove the requested model was applied — an older daemon
 * can ignore --model. This is the check. Any failure here is reported as
 * unknown, never as a mismatch and never as success: the send may still have
 * used the requested model.
 */
/**
 * How a finished Alma thread gets back to the agent that dispatched it.
 *
 * `alma thread wait` blocks the tool call and hands the result back as the tool
 * result, which works with every MCP client. `orca agent send` is the only way
 * to reach a running Orca chat session from outside it: it queues the message
 * behind the current turn (or steers it with --now), so a dispatched task can
 * report back while the agent has already ended its turn. A bridge started in
 * an Orca chat defaults to notify; other clients keep receipt-only behavior.
 */
const RETURN_MODES = new Set(["block", "notify", "none"]);
const RETURN_MODE_DESCRIPTION = "How the finished turn comes back: 'block' waits, 'notify' messages the originating Orca chat, and 'none' returns only the dispatch receipt. Defaults to 'notify' in Orca chats and 'none' elsewhere.";

function defaultReturnMode() {
  return orcaSessionId() ? "notify" : "none";
}

/** The Orca chat session this bridge process was started by, when there is one. */
function orcaSessionId() {
  const id = process.env.ORCA_AGENT_SESSION_ID;
  return typeof id === "string" && id.trim() ? id.trim() : "";
}

/** `orca agent send` needs the binary Orca put on PATH for its own agents. */
function orcaBin() {
  // An explicit override wins, so a test (or a host with its own Orca build)
  // can point this at a specific binary without relying on inherited variables.
  if (process.env.ALMA_BRIDGE_ORCA_BIN) return process.env.ALMA_BRIDGE_ORCA_BIN;
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND;
  const dir = process.env.ORCA_CLI_BIN_DIR;
  return dir ? `${dir.replace(/\/+$/, "")}/orca` : "orca";
}

/**
 * Run a command with an argv array (never a shell) and collect its output.
 * Never rejects: a failure is a value the caller decides how to report.
 */
function runCommand(bin, argv, { stdin, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, argv, { env: { ...process.env }, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: -1, out: "", err: String(e), timedOut: false });
      return;
    }
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 2000);
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e), timedOut }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out, err, timedOut }); });
    if (stdin !== undefined) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

/**
 * Hand a finished thread back to the Orca chat that dispatched it.
 *
 * Returns what actually happened, so the caller can tell the agent whether a
 * wake-up was delivered, refused, or never attempted. A message that is only
 * accepted is not a delivered answer, so this never claims more than the CLI
 * reported.
 */
async function notifyOrcaSession(threadId, title, reply, detail = "") {
  const session = orcaSessionId();
  if (!session) return { ok: false, reason: "no Orca session id in this bridge's environment" };
  const text =
    `Alma task finished: ${title}\n` +
    `Thread: ${threadId}\n` +
    `Read the full result with alma_thread_messages { "thread_id": "${threadId}", "limit": 20, "full": true }.\n\n` +
    (detail ? `Status detail:\n${detail}\n\n` : "") +
    `Last reply:\n${reply || "(no reply text)"}`;
  // No --retry-request: Orca accepts only a UUID it issued itself for an
  // earlier send, and rejects anything else. A watch sends at most once per
  // thread anyway, so there is no duplicate to replay.
  const res = await runCommand(orcaBin(), ["agent", "send", session, text, "--json"], {
    timeoutMs: 30_000,
  });
  // The exit code alone is not the whole answer: a JSON reply with ok:false is
  // a refusal even if the CLI ever exits 0.
  let reported;
  try {
    reported = JSON.parse(res.out.trim());
  } catch {
    reported = null;
  }
  if (res.code === 0 && reported?.ok === true) {
    console.error(`alma-orca-bridge: reported ${threadId} back to Orca session ${session}`);
    return { ok: true, detail: res.out.trim() };
  }
  const why = reported?.error?.message || (res.err || res.out).trim() || "missing Orca acceptance receipt";
  // A wake-up that did not land must never be silent: the agent was told it
  // would be messaged, so say on stderr that it was not.
  console.error(`alma-orca-bridge: could not message Orca session ${session} about ${threadId}: ${why}`);
  return { ok: false, reason: why };
}

/**
 * What a dispatched thread does after Alma accepted it.
 *
 * `none` keeps the historical answer: the id and the send line, nothing more.
 * `block` waits for the turn and returns its result as this tool's result, the
 * way a subagent's result returns. `notify` returns at once and lets a
 * background watch message the dispatching Orca chat when the thread finishes.
 */
async function settleDispatch(threadId, title, sendLine, returnMode, waitMs) {
  if (returnMode === "none") return { text: `${threadId}\n${sendLine}` };

  if (returnMode === "notify") {
    // Not awaited: the tool result must not wait for the watch.
    void watchThread(threadId, title, { timeoutMs: waitMs }).catch((error) => {
      console.error(`alma-orca-bridge: could not track ${threadId}: ${error.message}`);
    });
    return {
      text:
        `${threadId}\n${sendLine}\n\n` +
        `Return mode: notify. This call returns now; when the thread finishes, the bridge messages this Orca chat with the outcome, ` +
        `and you can read the full result with alma_thread_messages. The bridge reports a timeout if it cannot confirm completion within ${Math.round(waitMs / 1000)} seconds.`,
    };
  }

  const timeout = `${Math.max(1, Math.round(waitMs / 1000))}s`;
  const argv = ["thread", "wait", threadId, "--timeout", timeout];
  const waited = await runAlma(argv, { timeoutMs: waitMs + 60_000 });
  if (waited.code !== 0) {
    return {
      isError: true,
      text:
        `Thread ${threadId} was started, but waiting for it did not succeed. The thread is kept and nothing was retried; ` +
        `inspect it with alma_thread_messages.\n${failureText(argv, waited, waitMs + 60_000)}`,
    };
  }
  return {
    text:
      `${threadId}\n${sendLine}\n\n` +
      `Return mode: block. The thread finished within this call.\n\n--- result ---\n${lastReplyOf(waited.out)}`,
  };
}

/** Read Alma's latest message page. The CLI defaults to offset 0 (the oldest page). */
async function readLatestReply(threadId) {
  const limit = 3;
  const argv = ["thread", "messages", threadId, String(limit), "--full", "--json"];
  try {
    const first = await runAlma(argv, { timeoutMs: 60_000 });
    if (first.code !== 0) return "";
    const parsed = JSON.parse(first.out);
    const offset = Number.isSafeInteger(parsed?.total) ? parsed.total - limit : 0;
    if (offset <= 0) return replyTextFrom(parsed);
    const latest = await runAlma([...argv, "--offset", String(offset)], { timeoutMs: 60_000 });
    return latest.code === 0 ? replyTextFrom(JSON.parse(latest.out)) : "";
  } catch {
    return "";
  }
}

/** Find the latest assistant text after the latest user message. */
function replyTextFrom(parsed, max = 2000) {
  const rows = Array.isArray(parsed?.messages) ? parsed.messages : Array.isArray(parsed) ? parsed : [];
  for (const row of rows.slice().reverse()) {
    const message = row?.message ?? row;
    if (message?.role === "user") break;
    if (message?.role !== "assistant" || !Array.isArray(message.parts)) continue;
    const text = message.parts
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text.trim())
      .filter(Boolean)
      .join("\n");
    if (text) return lastReplyOf(text, max);
  }
  return "";
}

function lastReplyOf(text, max = 4000) {
  const trimmed = String(text || "").trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}\n…(truncated)` : trimmed;
}

/**
 * One background watch per dispatched thread. It polls Alma's own run status
 * (the authoritative read, not the CLI's own waiting loop) and, once the thread
 * is quiescent, reports back through `orca agent send`. A watch never sends a
 * second message for the same watch, and stops on its own if the thread
 * disappears.
 */
const watches = new Map();
const pendingSends = new Set();

async function readRunStatus(threadId) {
  const url = `${ALMA_API_URL}/api/threads/${encodeURIComponent(threadId)}/run-status`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READBACK_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
    if (res.status === 404) return { ok: false, missing: true, error: "thread not found" };
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    const state = String(data?.state || "");
    if (data?.busy) return { ok: true, busy: true, state };
    // `idle` is not terminal: a queued continuation or subagent can start right
    // after a generation ends, so it is treated as still running.
    if (state === "done" || state === "error" || state === "stopped") return { ok: true, busy: false, state, endedAt: data.endedAt, error: data.error };
    return { ok: true, busy: true, state };
  } catch (e) {
    return { ok: false, error: e?.name === "AbortError" ? `timed out after ${READBACK_TIMEOUT_MS} ms` : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

function watchThread(threadId, title, { timeoutMs = 7_200_000 } = {}) {
  if (watches.has(threadId)) return watches.get(threadId);
  const watch = (async () => {
    const deadline = Date.now() + timeoutMs;
    let settled = 0;
    let lastRun;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(5000, deadline - Date.now())));
      if (Date.now() >= deadline) break;
      const run = await readRunStatus(threadId);
      if (!run.ok) {
        if (run.missing) return { ok: false, reason: "the thread no longer exists in Alma" };
        settled = 0;
        continue;
      }
      if (run.busy) { settled = 0; continue; }
      // Two matching terminal reads, like `alma thread wait`, so a turn that
      // ends just before a queued continuation starts is not reported as done.
      const sameRun = run.state === lastRun?.state && run.endedAt === lastRun?.endedAt;
      settled = sameRun ? settled + 1 : 1;
      lastRun = run;
      if (settled < 2) continue;
      const reply = await readLatestReply(threadId);
      const outcome = run.state === "error" ? "failed" : run.state === "stopped" ? "stopped" : "finished";
      const detail = run.state === "error" ? lastReplyOf(run.error, 500) : "";
      const sent = await notifyOrcaSession(threadId, `${title} (${outcome})`, reply, detail);
      return sent.ok ? { ok: true, state: run.state } : { ok: false, state: run.state, reason: sent.reason };
    }
    const reason = `The bridge could not confirm completion within ${Math.round(timeoutMs / 1000)} seconds. Alma may still be running.`;
    return notifyOrcaSession(threadId, `${title} (timed out)`, "", reason);
  })().finally(() => watches.delete(threadId));
  watches.set(threadId, watch);
  return watch;
}

async function readThreadModel(threadId) {
  const url = `${ALMA_API_URL}/api/threads/${encodeURIComponent(threadId)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READBACK_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, error: `${url} returned HTTP ${res.status}` };
    let data;
    try {
      data = await res.json();
    } catch {
      return { ok: false, error: `${url} did not return JSON` };
    }
    if (typeof data?.model !== "string" || !data.model) {
      return { ok: false, error: `${url} has no model field` };
    }
    return { ok: true, model: data.model };
  } catch (e) {
    const reason =
      e?.name === "AbortError"
        ? `timed out after ${READBACK_TIMEOUT_MS} ms`
        : String(e?.message || e);
    return { ok: false, error: `could not GET ${url}: ${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Alma may record a model fully qualified as "<provider>:<model>" even when the
 * request used the bare model id: requesting "mint/auto/hy4flash-free" can read
 * back as "magpie:mint/auto/hy4flash-free". Remove at most one leading
 * "<provider>:" token from each side, then require exact equality. This is the
 * only normalization — a genuinely different model id still fails.
 */
function stripProviderPrefix(model) {
  return String(model).replace(/^[A-Za-z0-9._-]+:/, "");
}

function modelsMatch(requested, recorded) {
  const requestedId = stripProviderPrefix(requested);
  const recordedId = stripProviderPrefix(recorded);
  if (requestedId !== requested && recordedId !== recorded) return requested === recorded;
  return requestedId === recordedId;
}

/* ------------------------------------------------------------------ */
/* tool definitions                                                    */
/* ------------------------------------------------------------------ */

const S = (description, extra = {}) => ({ type: "string", description, ...extra });
const N = (description) => ({ type: "number", description });
const B = (description) => ({ type: "boolean", description });
const A = (description, items = { type: "string" }) => ({
  type: "array",
  description,
  items,
});

/** A tool whose handler returns { argv, stdin?, timeoutMs?, json? }. */
function tool(name, description, inputSchema, handler) {
  // MCP clients (notably Claude Code) require inputSchema.type === "object"
  // and a properties map, even for tools that take no arguments.
  const schema = inputSchema && inputSchema.type ? { ...inputSchema } : { ...(inputSchema || {}) };
  if (schema.type !== "object") schema.type = "object";
  if (!schema.properties) schema.properties = {};
  return { name, description, inputSchema: schema, handler };
}

const seq = (...parts) => parts.filter((p) => p !== undefined && p !== null && p !== "");

const TOOLS = [
  /* ---------------- status / models ---------------- */
  tool(
    "alma_health",
    "Check that Alma is running and healthy. Returns the Alma server health JSON.",
    {},
    () => ({ argv: ["health"], json: true })
  ),
  tool(
    "alma_status",
    "Show Alma app status (URL, running state).",
    {},
    () => ({ argv: ["status"] })
  ),
  tool(
    "alma_providers",
    "List model providers configured in Alma (e.g. deepseek, magpie).",
    {},
    () => ({ argv: ["providers"] })
  ),
  tool(
    "alma_models",
    "List all models available to Alma across its providers.",
    {},
    () => ({ argv: ["models"] })
  ),

  tool(
    "alma_bridge_info",
    "Read-only. Report this bridge process's version, when it started, and whether it supports model dispatch with read-back verification. Call this first when a requested model seems ignored: 'Unknown tool: alma_bridge_info' means the MCP server process predates this tool and is stale, so the client session must be restarted to load the updated bridge.",
    {},
    () => ({
      text: JSON.stringify(
        {
          name: "alma-orca-bridge",
          version: BRIDGE_VERSION,
          pid: process.pid,
          started_at: STARTED_AT.toISOString(),
          uptime_seconds: Math.round(process.uptime()),
          supports_model_dispatch: true,
          supports_model_readback: true,
          default_return_mode: defaultReturnMode(),
          model_verification: "after a send with model, GET /api/threads/:id must record the requested model",
          alma_api_url: ALMA_API_URL,
          note: "A running MCP server keeps the code it started with. After updating the bridge, start a new client session; compare started_at with the server.mjs modification time.",
        },
        null,
        2
      ),
    })
  ),

  /* ---------------- threads ---------------- */
  tool(
    "alma_thread_list",
    "List Alma chat threads (most recent first). Optionally filter by project.",
    {
      type: "object",
      properties: {
        limit: N("Max number of threads to return."),
        all: B("Return all threads."),
        project: S("Project (workspace) id to filter by."),
      },
    },
    (a) => {
      const argv = ["threads"];
      if (a.all) argv.push("--all");
      else if (a.limit) argv.push(String(a.limit));
      pushFlag(argv, "--project", a.project);
      argv.push("--json");
      return { argv, json: true };
    }
  ),
  tool(
    "alma_thread_spawn",
    "Create a new Alma thread and immediately send it a prompt. Returns the new thread id. With model, the thread is created first and its first turn is sent with exactly that model; the thread is then read back (GET /api/threads/:id) to confirm the model, comparing after removing one leading provider: prefix so a bare id matches Alma's qualified form, and a genuinely different recorded model is an error that keeps the thread id and does not retry. If the read-back itself fails, the result says verification is unknown rather than claiming success or failure. If the send fails, the error carries the already-created thread id so the same thread can be retried instead of spawning a duplicate. This is the main way to start an Alma agent working on a task. With return_mode \"block\" the call waits for the turn to finish and returns its result, the way a subagent's result returns; with \"notify\" it returns at once and the bridge messages the Orca chat that dispatched it when the thread finishes. Omit return_mode in an Orca chat for automatic completion. Outside Orca, the default is a dispatch receipt.",
    {
      type: "object",
      properties: {
        title: S("Short title for the new thread."),
        prompt: S("The task/prompt for the Alma thread to work on."),
        project: S("Optional project id to create the thread in."),
        model: S("Optional provider:model for the first turn, e.g. 'magpie:mint/auto/deepseek-v4.1-flash'. Omit to keep Alma's default behavior."),
        return_mode: S(RETURN_MODE_DESCRIPTION, { enum: ["block", "notify", "none"] }),
        timeout: S("For return_mode 'block' or 'notify': how long to wait, like '30m' or '2h' (default 2h)."),
      },
      required: ["title", "prompt"],
    },
    async (a) => {
      if (typeof a.title !== "string" || typeof a.prompt !== "string") {
        return {
          isError: true,
          text: "Invalid arguments: title and prompt must both be strings. No thread was created and no message was sent.",
        };
      }

      // Omitted means Alma's default. Anything explicitly provided must be a
      // non-empty string; never let a bad value silently select the default.
      if (a.model !== undefined && (typeof a.model !== "string" || !a.model.trim())) {
        return {
          isError: true,
          text:
            "Invalid model: expected a non-empty provider:model string. " +
            "No thread was created and no message was sent. Omit `model` to use Alma's default behavior.",
        };
      }
      const model = a.model === undefined ? "" : a.model.trim();

      // An unrecognised mode is refused rather than silently treated as `none`:
      // a caller that asked for a result must never be left without one.
      const returnMode = a.return_mode === undefined ? defaultReturnMode() : a.return_mode;
      if (!RETURN_MODES.has(returnMode)) {
        return {
          isError: true,
          text: `Invalid return_mode: expected "block", "notify" or "none". No thread was created and no message was sent.`,
        };
      }
      // Waking a chat is a real side effect, so it is only offered where the
      // bridge actually knows which Orca chat to wake.
      if (returnMode === "notify" && !orcaSessionId()) {
        return {
          isError: true,
          text:
            "return_mode \"notify\" needs this bridge to run inside an Orca chat session, and this one has no ORCA_AGENT_SESSION_ID. " +
            "No thread was created and no message was sent. Use return_mode \"block\" to wait for the result instead.",
        };
      }
      const waitMs = durMs(a.timeout, 7_200_000);

      // The prompt goes on stdin in both paths so flag-like text ("--file",
      // "--model") is sent as text and never parsed as a CLI option.
      if (!model && returnMode === "none") {
        const argv = ["thread", "spawn"];
        pushFlag(argv, "--project", a.project);
        argv.push("--file", "-", a.title);
        return { argv, stdin: a.prompt, timeoutMs: 120_000 };
      }

      // Create first, then send with the model. `alma thread spawn --model` does
      // the same two steps internally but prints the id only after the send, so a
      // failed send would leave an unrecoverable thread. Here the id survives.
      //
      // `thread create` does not inherit $ALMA_THREAD_ID's workspace the way
      // `thread spawn` does, so resolve it explicitly when project is omitted.
      let project = a.project;
      if (!project && process.env.ALMA_THREAD_ID) {
        const cur = await runAlma(["project", "current"], { timeoutMs: 15_000 });
        if (cur.code === 0) project = parseCurrentProjectId(cur.out);
        // On any lookup failure, create without a project, as spawn does.
      }

      const createArgv = ["thread", "create"];
      pushFlag(createArgv, "--project", project);
      createArgv.push(a.title);
      const created = await runAlma(createArgv, { timeoutMs: 60_000 });
      if (created.code !== 0) {
        return {
          isError: true,
          text:
            "No message was sent. The create request may have reached Alma before the CLI failed, " +
            "so a thread may exist; inspect recent threads before retrying.\n" +
            failureText(createArgv, created, 60_000),
        };
      }

      const threadId = parseCreatedThreadId(created.out);
      if (!threadId) {
        return {
          isError: true,
          text:
            "A thread may have been created, but its id could not be read from `alma thread create`; no message was sent. " +
            "Inspect recent threads in Alma before retrying.\n" +
            `--- stdout ---\n${created.out.trim() || "(empty)"}\n--- stderr ---\n${created.err.trim() || "(empty)"}`,
        };
      }

      const sendArgv = ["thread", "send", threadId];
      pushFlag(sendArgv, "--model", model);
      sendArgv.push("--file", "-");
      const sent = await runAlma(sendArgv, { stdin: a.prompt, timeoutMs: 120_000 });
      if (sent.code !== 0) {
        const timing = sent.timedOut ? "The send did not finish within 120 s. " : "";
        const recovery =
          "Delivery is unknown: the request may have reached Alma even though the CLI exited nonzero. " +
          "Do not spawn another thread for this task. Inspect this thread first with alma_thread_messages " +
          "(or alma_thread_wait) to see whether the prompt was recorded; only if it is absent, retry the " +
          `same thread with alma_thread_send { "thread_id": "${threadId}", "model": "${model}", "prompt": ... }. ` +
          "The bridge will not retry automatically.";
        return {
          isError: true,
          text:
            `Thread ${threadId} was created, but its first message was not confirmed.\n` +
            `${timing}${recovery}\n${failureText(sendArgv, sent, 120_000)}`,
        };
      }

      // The id stays the first line; the send line names the model Alma resolved.
      // A send exit code alone does not prove --model was applied (an older Alma
      // daemon ignores it), so read the thread's model back and compare it.
      // Alma may add the provider prefix to a bare model id, so compare after
      // removing at most one "<provider>:" from each side.
      const readback = model ? await readThreadModel(threadId) : null;
      const settled = await settleDispatch(threadId, a.title, sent.out.trim(), returnMode, waitMs);
      if (!readback || (readback.ok && modelsMatch(model, readback.model))) return settled;
      if (readback.ok) {
        return {
          isError: true,
          text:
            `Thread ${threadId} was created and its first message was sent, but the model Alma recorded does not match the request.\n` +
            `Requested: ${model}\nRecorded:  ${readback.model}\n` +
            "The thread was kept, and the bridge did not retry and did not send another message. " +
            "Inspect it with alma_thread_messages; only if this model is still required, continue that same thread " +
            `with alma_thread_send { "thread_id": "${threadId}", "model": "${model}", "prompt": ... } instead of spawning another thread.\n` +
            `--- dispatch ---\n${settled.text}`,
        };
      }
      // The send succeeded; only the verification failed. Report it as unknown
      // so neither a working nor a broken dispatch is claimed.
      return {
        ...settled,
        text:
          `${settled.text}\n\n` +
          `Model dispatch verification: unknown. The message was sent, but the thread's model could not be read back ` +
          `(${readback.error}), so the bridge cannot confirm that ${model} is the model that ran. ` +
          "The thread was kept and nothing was retried. Check GET /api/threads/" +
          `${threadId} or alma_thread_messages before relying on the model.`,
      };
    }
  ),
  tool(
    "alma_thread_send",
    "Send a prompt to an existing Alma thread as if the user typed it. Returns at once; use alma_thread_wait to wait for completion. With return_mode \"block\" the call waits for the turn to finish and returns its result, the way a subagent's result returns; with \"notify\" it returns at once and the bridge messages the Orca chat that sent it when the thread finishes. Defaults to automatic completion in Orca chats and a dispatch receipt elsewhere.",
    {
      type: "object",
      properties: {
        thread_id: S("Target thread id."),
        prompt: S("Prompt to send."),
        model: S("Optional model override, e.g. 'magpie:mint/auto/deepseek-v4.1-flash'."),
        return_mode: S(RETURN_MODE_DESCRIPTION, { enum: ["block", "notify", "none"] }),
        timeout: S("For return_mode 'block' or 'notify': how long to wait, like '30m' or '2h' (default 2h)."),
      },
      required: ["thread_id", "prompt"],
    },
    async (a) => {
      const returnMode = a.return_mode === undefined ? defaultReturnMode() : a.return_mode;
      if (!RETURN_MODES.has(returnMode)) {
        return {
          isError: true,
          text: `Invalid return_mode: expected "block", "notify" or "none". Nothing was sent.`,
        };
      }
      if (returnMode === "notify" && !orcaSessionId()) {
        return {
          isError: true,
          text:
            "return_mode \"notify\" needs this bridge to run inside an Orca chat session, and this one has no ORCA_AGENT_SESSION_ID. " +
            "Nothing was sent. Use return_mode \"block\" to wait for the result instead.",
        };
      }
      if (pendingSends.has(a.thread_id) || watches.has(a.thread_id)) {
        return { isError: true, text: `Thread ${a.thread_id} already has a dispatch in progress through this bridge.` };
      }
      const argv = ["thread", "send", a.thread_id];
      pushFlag(argv, "--model", a.model);
      if (returnMode === "none") {
        argv.push(a.prompt);
        return { argv, timeoutMs: 60_000 };
      }

      // Keep the accepted send and its result watch together for this thread.
      pendingSends.add(a.thread_id);
      try {
        argv.push("--file", "-");
        const sent = await runAlma(argv, { stdin: a.prompt, timeoutMs: 60_000 });
        if (sent.code !== 0) {
          return {
            isError: true,
            text:
              "Delivery is unknown: the request may have reached Alma even though the CLI exited nonzero. " +
              "Inspect the thread with alma_thread_messages before retrying; the bridge will not retry automatically.\n" +
              failureText(argv, sent, 60_000),
          };
        }
        return await settleDispatch(a.thread_id, `thread ${a.thread_id}`, sent.out.trim(), returnMode, durMs(a.timeout, 7_200_000));
      } finally {
        pendingSends.delete(a.thread_id);
      }
    }
  ),
  tool(
    "alma_thread_wait",
    "Block until one or more Alma threads are idle, then return each one's status and last reply.",
    {
      type: "object",
      properties: {
        thread_ids: A("Thread ids to wait on."),
        timeout: S("Timeout like '30m' or '2h' (default 2h).", { default: "2h" }),
      },
      required: ["thread_ids"],
    },
    (a) => {
      const t = a.timeout || "2h";
      const argv = ["thread", "wait", ...a.thread_ids, "--timeout", t];
      return { argv, timeoutMs: durMs(t, 7_200_000) + 60_000 };
    }
  ),
  tool(
    "alma_thread_messages",
    "Read a page of messages from an Alma thread.",
    {
      type: "object",
      properties: {
        thread_id: S("Thread id."),
        limit: N("Number of messages to read."),
        offset: N("Offset into the message history."),
        full: B("Return full message bodies instead of short previews."),
      },
      required: ["thread_id"],
    },
    (a) => {
      const argv = ["thread", "messages", a.thread_id];
      if (a.limit) argv.push(String(a.limit));
      if (a.full) argv.push("--full");
      pushFlag(argv, "--offset", a.offset);
      argv.push("--json");
      return { argv, json: true };
    }
  ),
  tool(
    "alma_thread_search",
    "Search Alma threads by text.",
    {
      type: "object",
      properties: {
        query: S("Search query."),
        project: S("Optional project id to scope the search."),
      },
      required: ["query"],
    },
    (a) => {
      const argv = ["thread", "search", a.query];
      pushFlag(argv, "--project", a.project);
      argv.push("--json");
      return { argv, json: true };
    }
  ),
  tool(
    "alma_thread_rename",
    "Rename an Alma thread.",
    { type: "object", properties: { thread_id: S("Thread id."), title: S("New title.") }, required: ["thread_id", "title"] },
    (a) => ({ argv: ["thread", "rename", "--thread", a.thread_id, a.title] })
  ),
  tool(
    "alma_thread_compact",
    "Compact a thread's context.",
    { type: "object", properties: { thread_id: S("Thread id.") }, required: ["thread_id"] },
    (a) => ({ argv: ["thread", "compact", a.thread_id], timeoutMs: 180_000 })
  ),
  tool(
    "alma_thread_notify",
    "Add a visible notice to a thread without running the model.",
    {
      type: "object",
      properties: {
        thread_id: S("Thread id."),
        text: S("Notice text."),
        no_context: B("If true, the model never sees this notice."),
      },
      required: ["thread_id", "text"],
    },
    (a) => {
      const argv = ["thread", "notify", a.thread_id];
      if (a.no_context) argv.push("--no-context");
      argv.push(a.text);
      return { argv };
    }
  ),
  tool(
    "alma_thread_switch",
    "Switch the current Alma chat to a different thread.",
    { type: "object", properties: { thread_id: S("Thread id.") }, required: ["thread_id"] },
    (a) => ({ argv: ["thread", "switch", a.thread_id] })
  ),
  tool(
    "alma_thread_delete",
    "Delete an Alma thread. Destructive.",
    { type: "object", properties: { thread_id: S("Thread id.") }, required: ["thread_id"] },
    (a) => ({ argv: ["thread", "delete", a.thread_id] })
  ),

  /* ---------------- managed agents ---------------- */
  tool(
    "alma_agent_list",
    "List Alma's managed agent profiles.",
    {},
    () => ({ argv: ["agent", "list"] })
  ),
  tool(
    "alma_agent_create",
    "Create a custom managed Alma agent (usable via Task agent_id / @agent). The prompt is sent on stdin.",
    {
      type: "object",
      properties: {
        name: S("Agent name."),
        prompt: S("Full agent prompt/instructions (sent via stdin)."),
        summary: S("One-line summary."),
        focus: A("Focus tags."),
        model: S("provider:model, e.g. 'magpie:mint/auto/deepseek-v4.1-flash'."),
        execution_mode: S("Execution lane."),
      },
      required: ["name", "prompt"],
    },
    (a) => {
      const argv = ["agent", "create", a.name, "--prompt", "-"];
      pushFlag(argv, "--summary", a.summary);
      if (Array.isArray(a.focus) && a.focus.length) pushFlag(argv, "--focus", a.focus.join(","));
      pushFlag(argv, "--model", a.model);
      pushFlag(argv, "--execution-mode", a.execution_mode);
      return { argv, stdin: a.prompt };
    }
  ),
  tool(
    "alma_agent_delete",
    "Delete a custom managed Alma agent profile.",
    { type: "object", properties: { id: S("Agent id.") }, required: ["id"] },
    (a) => ({ argv: ["agent", "delete", a.id] })
  ),

  /* ---------------- swarm ---------------- */
  tool(
    "alma_swarm_add",
    "Add a worker to the current swarm (the first add makes the caller coordinator). The worker runs in its own herdr chat.",
    {
      type: "object",
      properties: {
        name: S("Worker name."),
        brief: S("The worker's complete brief; it is the worker's first message."),
      },
      required: ["name", "brief"],
    },
    (a) => ({ argv: ["swarm", "add", a.name, "--brief", a.brief] })
  ),
  tool(
    "alma_swarm_post",
    "Post a message to the swarm board. Use @name to wake a member.",
    { type: "object", properties: { text: S("Message text.") }, required: ["text"] },
    (a) => ({ argv: ["swarm", "post", a.text] })
  ),
  tool(
    "alma_swarm_read",
    "Read the swarm board.",
    {
      type: "object",
      properties: { since: N("Only posts after this index."), mentions: B("Only posts that mention you.") },
    },
    (a) => {
      const argv = ["swarm", "read"];
      pushFlag(argv, "--since", a.since);
      if (a.mentions) argv.push("--mentions");
      return { argv };
    }
  ),
  tool(
    "alma_swarm_wait",
    "Block until a swarm post names you (or anything, with all=true).",
    {
      type: "object",
      properties: {
        since: N("Only posts after this index."),
        all: B("Wake on any post, not just mentions of you."),
        timeout: N("Timeout in seconds."),
      },
    },
    (a) => {
      const argv = ["swarm", "wait"];
      pushFlag(argv, "--since", a.since);
      if (a.all) argv.push("--all");
      pushFlag(argv, "--timeout", a.timeout);
      return { argv, timeoutMs: durMs(a.timeout, 600) * 1000 + 60_000 };
    }
  ),
  tool(
    "alma_swarm_status",
    "Show each swarm member's state, agent, model and posts.",
    {},
    () => ({ argv: ["swarm", "status"] })
  ),
  tool(
    "alma_swarm_title",
    "Name the current swarm (coordinator only).",
    { type: "object", properties: { title: S("Swarm title.") }, required: ["title"] },
    (a) => ({ argv: ["swarm", "title", a.title] })
  ),
  tool(
    "alma_swarm_model",
    "Switch a swarm member's model while keeping its conversation.",
    {
      type: "object",
      properties: { name: S("Member name."), model: S("New model id.") },
      required: ["name", "model"],
    },
    (a) => ({ argv: ["swarm", "model", a.name, a.model] })
  ),
  tool(
    "alma_swarm_kill",
    "Close a swarm member's chat for good.",
    { type: "object", properties: { name: S("Member name.") }, required: ["name"] },
    (a) => ({ argv: ["swarm", "kill", a.name] })
  ),
  tool(
    "alma_swarm_channel",
    "Manage swarm channels.",
    {
      type: "object",
      properties: {
        action: S("One of: list, create, subscribe, unsubscribe, archive.", { enum: ["list", "create", "subscribe", "unsubscribe", "archive"] }),
        name: S("Channel name (for create/subscribe/unsubscribe/archive)."),
      },
      required: ["action"],
    },
    (a) => ({ argv: seq("swarm", "channel", a.action, a.name) })
  ),

  /* ---------------- herdr orchestration ---------------- */
  tool(
    "alma_herdr_computers",
    "List other computers whose herdr can take work.",
    {},
    () => ({ argv: ["herdr", "computers"] })
  ),
  tool(
    "alma_herdr_workspaces",
    "List herdr workspaces: id, label, folder, and how many chats are free.",
    {},
    () => ({ argv: ["herdr", "workspaces"] })
  ),
  tool(
    "alma_herdr_chats",
    "List every herdr chat (pane id, agent, status, last activity), optionally for one workspace.",
    { type: "object", properties: { workspace: S("Workspace id/name.") } },
    (a) => ({ argv: seq("herdr", "chats", a.workspace) })
  ),
  tool(
    "alma_herdr_new",
    "Open a new coding chat in herdr and (optionally) send it a task. This launches a real agent (claude/codex/pi).",
    {
      type: "object",
      properties: {
        workspace: S("Workspace id/name to open in."),
        cwd: S("Folder to open in (alternative to workspace)."),
        agent: S("Agent to launch: claude, codex or pi.", { enum: ["claude", "codex", "pi"] }),
        title: S("Chat title."),
        task: S("Task to send once the chat opens."),
        computer: S("Target another computer by name."),
      },
    },
    (a) => {
      const argv = ["herdr", "new"];
      pushFlag(argv, "--computer", a.computer);
      if (a.workspace) pushFlag(argv, "--workspace", a.workspace);
      else pushFlag(argv, "--cwd", a.cwd);
      pushFlag(argv, "--agent", a.agent);
      pushFlag(argv, "--title", a.title);
      if (a.task) argv.push(a.task);
      return { argv, timeoutMs: 180_000 };
    }
  ),
  tool(
    "alma_herdr_send",
    "Continue a free herdr chat with a task.",
    { type: "object", properties: { pane: S("Pane id."), task: S("Task text."), computer: S("Target computer.") }, required: ["pane", "task"] },
    (a) => {
      const argv = ["herdr", "send"];
      pushFlag(argv, "--computer", a.computer);
      argv.push("--pane", a.pane, a.task);
      return { argv };
    }
  ),
  tool(
    "alma_herdr_read",
    "Read a herdr pane's screen and history.",
    { type: "object", properties: { pane: S("Pane id."), lines: N("History lines above the screen.") }, required: ["pane"] },
    (a) => {
      const argv = ["herdr", "read", "--pane", a.pane];
      pushFlag(argv, "--lines", a.lines);
      return { argv };
    }
  ),
  tool(
    "alma_herdr_card",
    "Print a herdr chat's card line (busy or not); sends nothing.",
    { type: "object", properties: { pane: S("Pane id.") }, required: ["pane"] },
    (a) => ({ argv: ["herdr", "card", "--pane", a.pane] })
  ),
  tool(
    "alma_herdr_answer",
    "Answer a choice waiting on a herdr chat's screen.",
    {
      type: "object",
      properties: {
        pane: S("Pane id."),
        option: N("Option number to choose."),
        text: S("Free-text answer."),
        submit: B("Submit instead of choosing an option."),
      },
      required: ["pane"],
    },
    (a) => {
      const argv = ["herdr", "answer", "--pane", a.pane];
      if (a.submit) argv.push("--submit");
      else {
        pushFlag(argv, "--option", a.option);
        pushFlag(argv, "--text", a.text);
      }
      return { argv };
    }
  ),
  tool(
    "alma_herdr_close",
    "Close a herdr chat (and its workspace when Alma opened it and no other chat is left).",
    { type: "object", properties: { pane: S("Pane id.") }, required: ["pane"] },
    (a) => ({ argv: ["herdr", "close", "--pane", a.pane] })
  ),
  tool(
    "alma_herdr_run",
    "Type a shell command into a herdr pane and press Enter.",
    {
      type: "object",
      properties: { pane: S("Pane id."), command: S("Command to run."), wait: N("Seconds to wait.") },
      required: ["pane", "command"],
    },
    (a) => {
      const argv = ["herdr", "run", "--pane", a.pane, a.command];
      pushFlag(argv, "--wait", a.wait);
      return { argv, timeoutMs: durMs(a.wait, 30) * 1000 + 60_000 };
    }
  ),
  tool(
    "alma_herdr_keys",
    "Press keys in a herdr pane (ctrl+c, enter, escape, up, tab).",
    { type: "object", properties: { pane: S("Pane id."), keys: A("Keys to press.") }, required: ["pane", "keys"] },
    (a) => ({ argv: ["herdr", "keys", "--pane", a.pane, ...a.keys] })
  ),
  tool(
    "alma_herdr_follow",
    "Follow a herdr chat until its task is done, or stop following it.",
    {
      type: "object",
      properties: { pane: S("Pane id."), task: S("Task to follow."), stop: B("Stop following.") },
      required: ["pane"],
    },
    (a) => {
      const argv = ["herdr", "follow", "--pane", a.pane];
      if (a.stop) argv.push("--stop");
      else if (a.task) argv.push(a.task);
      return { argv, timeoutMs: 3_600_000 };
    }
  ),

  /* ---------------- plan (task graph) ---------------- */
  tool("alma_plan_template", "Print an example plan.json (task graph format).", {}, () => ({ argv: ["plan", "template"] })),
  tool(
    "alma_plan_set",
    "Create/replace the workspace plan from JSON. Provide either a file path or the JSON content on stdin.",
    { type: "object", properties: { file: S("Path to plan JSON."), json: S("Plan JSON content (sent on stdin)."), force: B("Replace an existing plan.") } },
    (a) => {
      const argv = ["plan", "set"];
      if (a.json !== undefined) { argv.push("--file", "-"); if (a.force) argv.push("--force"); return { argv, stdin: a.json }; }
      pushFlag(argv, "--file", a.file || "-");
      if (a.force) argv.push("--force");
      return { argv, stdin: a.file ? undefined : "" };
    }
  ),
  tool("alma_plan_status", "Show the task graph with block statuses.", { type: "object", properties: { json: B("Machine-readable JSON.") } }, (a) => {
    const argv = ["plan", "status"];
    if (a.json) argv.push("--json");
    return { argv, json: !!a.json };
  }),
  tool("alma_plan_claim", "Claim the next work item and print its work packet.", {}, () => ({ argv: ["plan", "claim"] })),
  tool("alma_plan_show", "Inspect one plan block (status, artifacts).", { type: "object", properties: { ref: S("taskId:blockId") }, required: ["ref"] }, (a) => ({ argv: ["plan", "show", a.ref] })),
  tool(
    "alma_plan_submit",
    "Submit an implementation report and mark a block done. Report via file or stdin.",
    { type: "object", properties: { ref: S("Block ref."), report_file: S("Path to report."), report: S("Report text (stdin).") }, required: ["ref"] },
    (a) => {
      const argv = ["plan", "submit", a.ref];
      if (a.report !== undefined) { argv.push("--report", "-"); return { argv, stdin: a.report }; }
      if (a.report_file) { argv.push("--report", a.report_file); return { argv }; }
      argv.push("--report", "-");
      return { argv, stdin: "" };
    }
  ),
  tool(
    "alma_plan_review",
    "Close a review gate with a verdict.",
    { type: "object", properties: { ref: S("Block ref."), verdict: S("passed or needs_changes.", { enum: ["passed", "needs_changes"] }), notes: S("Review notes.") }, required: ["ref", "verdict", "notes"] },
    (a) => ({ argv: ["plan", "review", a.ref, "--verdict", a.verdict, "--notes", a.notes] })
  ),
  tool(
    "alma_plan_resolve",
    "Resolve open review feedback with a rework report.",
    { type: "object", properties: { report_file: S("Path to report."), report: S("Report text (stdin).") } },
    (a) => {
      const argv = ["plan", "resolve"];
      if (a.report !== undefined) { argv.push("--report", "-"); return { argv, stdin: a.report }; }
      if (a.report_file) { argv.push("--report", a.report_file); return { argv }; }
      argv.push("--report", "-");
      return { argv, stdin: "" };
    }
  ),
  tool("alma_plan_block", "Mark a block externally blocked.", { type: "object", properties: { ref: S("Block ref."), reason: S("Reason.") }, required: ["ref", "reason"] }, (a) => ({ argv: ["plan", "block", a.ref, "--reason", a.reason] })),
  tool("alma_plan_reset", "Reset, archive or delete the plan.", { type: "object", properties: { action: S("reset, archive or delete.", { enum: ["reset", "archive", "delete"] }) }, required: ["action"] }, (a) => ({ argv: ["plan", a.action] })),

  /* ---------------- projects / workspaces ---------------- */
  tool("alma_project_list", "List Alma projects (workspaces) with thread counts.", {}, () => ({ argv: ["project", "list"] })),
  tool("alma_project_create", "Create a new Alma project.", { type: "object", properties: { name: S("Project name."), path: S("Folder path (defaults to ~/AlmaProjects/<slug>).") }, required: ["name"] }, (a) => {
    const argv = ["project", "create", a.name];
    pushFlag(argv, "--path", a.path);
    return { argv };
  }),
  tool("alma_project_show", "Show project details (path, thread count).", { type: "object", properties: { id: S("Project id.") }, required: ["id"] }, (a) => ({ argv: ["project", "show", a.id] })),
  tool("alma_project_assign", "Move a thread into a project.", { type: "object", properties: { thread_id: S("Thread id."), id: S("Project id.") }, required: ["thread_id", "id"] }, (a) => ({ argv: ["project", "assign", a.thread_id, a.id] })),
  tool("alma_project_switch", "Switch to a project (new thread in it, or move this conversation).", { type: "object", properties: { id: S("Project id."), title: S("Optional new title.") }, required: ["id"] }, (a) => ({ argv: seq("project", "switch", a.id, a.title) })),
  tool("alma_project_card", "Show a project card (brief/focus/resume + config).", { type: "object", properties: { id: S("Project id or 'current'.") }, required: ["id"] }, (a) => ({ argv: ["project", "card", a.id] })),
  tool("alma_project_card_draft", "Draft a project card update via the tool model (lands as a proposal).", { type: "object", properties: { id: S("Project id or 'current'."), hint: S("Short hint.") }, required: ["id"] }, (a) => {
    const argv = ["project", "card", "draft", a.id];
    pushFlag(argv, "--hint", a.hint);
    return { argv };
  }),
  tool("alma_project_card_propose", "Propose a project card update (user confirms in UI).", { type: "object", properties: { id: S("Project id or 'current'."), focus: S("Proposed focus."), reason: S("Reason.") }, required: ["id", "focus", "reason"] }, (a) => ({ argv: ["project", "card", "propose", a.id, "--focus", a.focus, "--reason", a.reason] })),
  tool("alma_project_config", "Show a project's run configuration.", { type: "object", properties: { id: S("Project id or 'current'.") }, required: ["id"] }, (a) => ({ argv: ["project", "config", a.id] })),

  /* ---------------- memory / skills ---------------- */
  tool("alma_memory_list", "List all Alma memories.", {}, () => ({ argv: ["memory", "list"] })),
  tool("alma_memory_search", "Search Alma memories.", { type: "object", properties: { query: S("Query.") }, required: ["query"] }, (a) => ({ argv: ["memory", "search", a.query] })),
  tool("alma_memory_add", "Add a new Alma memory.", { type: "object", properties: { content: S("Memory content.") }, required: ["content"] }, (a) => ({ argv: ["memory", "add", a.content] })),
  tool("alma_memory_delete", "Delete an Alma memory by id.", { type: "object", properties: { id: S("Memory id.") }, required: ["id"] }, (a) => ({ argv: ["memory", "delete", a.id] })),
  tool("alma_skill_list", "List Alma's installed skills.", {}, () => ({ argv: ["skill", "list"] })),
  tool("alma_skill_search", "Search skills via skills.sh.", { type: "object", properties: { query: S("Query.") }, required: ["query"] }, (a) => ({ argv: ["skill", "search", a.query] })),
  tool("alma_skill_install", "Install an Alma skill from skills.sh or GitHub.", { type: "object", properties: { source: S("Skill source.") }, required: ["source"] }, (a) => ({ argv: ["skill", "install", a.source], timeoutMs: 300_000 })),
  tool("alma_skill_uninstall", "Uninstall an Alma skill.", { type: "object", properties: { name: S("Skill name.") }, required: ["name"] }, (a) => ({ argv: ["skill", "uninstall", a.name] })),

  /* ---------------- tools (Alma's own tool server) ---------------- */
  tool("alma_tool_list", "List invocable Alma tools with name, description and JSON schema.", {}, () => ({ argv: ["tool", "list"], json: true })),
  tool(
    "alma_tool_call",
    "Invoke one of Alma's own tools directly, e.g. Read {file_path}. Pass JSON arguments.",
    { type: "object", properties: { name: S("Tool name from alma_tool_list."), args: S("JSON arguments object as a string.") }, required: ["name"] },
    (a) => ({ argv: seq("tool", "call", a.name, a.args), timeoutMs: 300_000 })
  ),

  /* ---------------- refs / boards / delivery ---------------- */
  tool("alma_ref_search", "Find objects in Alma and get alma:// URIs.", { type: "object", properties: { query: S("Query."), kind: S("Reference kind.") }, required: ["query"] }, (a) => {
    const argv = ["ref", "search", a.query];
    pushFlag(argv, "--kind", a.kind);
    argv.push("--json");
    return { argv, json: true };
  }),
  tool("alma_ref_resolve", "Describe an object by its alma:// URI.", { type: "object", properties: { uri: S("alma:// URI."), full: B("Include body/transcript/file text.") }, required: ["uri"] }, (a) => {
    const argv = ["ref", "resolve", a.uri];
    if (a.full) argv.push("--full");
    return { argv };
  }),
  tool("alma_ref_graph", "Neighbourhood graph (nodes + edges) around an object.", { type: "object", properties: { uri: S("alma:// URI."), depth: N("Depth.") }, required: ["uri"] }, (a) => {
    const argv = ["ref", "graph", a.uri];
    pushFlag(argv, "--depth", a.depth);
    return { argv };
  }),
  tool("alma_board", "Show Alma boards (coding tasks as cards run in herdr chats).", {}, () => ({ argv: ["board"] })),
  tool(
    "alma_send_file",
    "Send a file to the user in Alma's chat (shows as a card).",
    { type: "object", properties: { path: S("Absolute file path."), caption: S("Optional caption.") }, required: ["path"] },
    (a) => ({ argv: seq("send", "file", a.path, a.caption) })
  ),
  tool(
    "alma_send_photo",
    "Send a picture to the user in Alma's chat.",
    { type: "object", properties: { path: S("Absolute image path."), caption: S("Optional caption.") }, required: ["path"] },
    (a) => ({ argv: seq("send", "photo", a.path, a.caption) })
  ),

  /* ---------------- generic passthrough ---------------- */
  tool(
    "alma_run",
    "Run ANY Alma CLI subcommand verbatim (argv array, no shell). Use this for capabilities not covered by a typed tool. Example: args=['thread','messages','<id>','--json'].",
    {
      type: "object",
      properties: {
        args: A("The alma argv, e.g. ['thread','list'] or ['herdr','chats']."),
        stdin: S("Optional text to write to stdin."),
        timeout_ms: N("Optional timeout in milliseconds."),
      },
      required: ["args"],
    },
    (a) => ({ argv: a.args, stdin: a.stdin, timeoutMs: a.timeout_ms || DEFAULT_TIMEOUT_MS })
  ),
];

/* ------------------------------------------------------------------ */
/* MCP server                                                          */
/* ------------------------------------------------------------------ */

const server = new Server(
  { name: "alma-orca-bridge", version: BRIDGE_VERSION },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params?.name;
  const args = req.params?.arguments || {};
  const def = TOOLS.find((t) => t.name === name);

  if (!def) {
    return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
  }

  let spec;
  try {
    spec = await def.handler(args);
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: `Bad arguments: ${String(e?.message || e)}` }] };
  }

  // A handler may answer directly when it needs more than one Alma call.
  if (spec && typeof spec.text === "string") {
    return spec.isError
      ? { isError: true, content: [{ type: "text", text: spec.text }] }
      : { content: [{ type: "text", text: spec.text || "(no output)" }] };
  }

  if (!spec || !Array.isArray(spec.argv) || spec.argv.some((x) => typeof x !== "string")) {
    return { isError: true, content: [{ type: "text", text: "Internal error: invalid argv." }] };
  }

  const res = await runAlma(spec.argv, {
    stdin: spec.stdin,
    timeoutMs: spec.timeoutMs || DEFAULT_TIMEOUT_MS,
  });

  let text = res.out.trim();
  if (spec.json && text) {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      /* leave as-is */
    }
  }

  if (res.timedOut) text += `\n\n[timed out after ${spec.timeoutMs || DEFAULT_TIMEOUT_MS} ms]`;

  if (res.code !== 0) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `alma ${spec.argv.join(" ")} exited ${res.code}\n--- stdout ---\n${text || "(empty)"}\n--- stderr ---\n${res.err.trim() || "(empty)"}`,
        },
      ],
    };
  }

  if (!text && res.err.trim()) text = res.err.trim();
  return { content: [{ type: "text", text: text || "(no output)" }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`alma-orca-bridge ready (bin: ${ALMA_BIN}, tools: ${TOOLS.length})`);
