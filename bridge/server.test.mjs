/**
 * Targeted tests for `alma_thread_spawn`.
 *
 * The bridge is a stdio server, so each test starts the real `server.mjs` over
 * stdio and points ALMA_BIN at a fake executable that records its argv and
 * stdin. No Alma model is contacted and no real thread is created.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, "server.mjs");
const MODEL = "magpie:mint/auto/deepseek-v4.1-flash";
const SHORT_MODEL = "mint/auto/hy4flash-free";
const FULL_MODEL = "magpie:mint/auto/hy4flash-free";

const fakeAlma = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const argv = process.argv.slice(2);
const fail = process.env.FAKE_ALMA_FAIL || "";
const log = (stdin) => {
  if (process.env.FAKE_ALMA_LOG) {
    appendFileSync(process.env.FAKE_ALMA_LOG, JSON.stringify({ argv, stdin }) + "\\n");
  }
};
// Exit before touching stdin, so a large prompt exercises the EPIPE path.
if (argv[0] === "thread" && argv[1] === "send" && fail === "send") {
  log("");
  console.error("fake send failed");
  process.exit(1);
}
let stdin = "";
const fi = argv.indexOf("--file");
if (fi !== -1 && argv[fi + 1] === "-") {
  try { stdin = readFileSync(0, "utf8"); } catch {}
}
log(stdin);
if (argv[0] === "project" && argv[1] === "current") {
  if (fail === "project") { console.error("fake project current failed"); process.exit(1); }
  const mode = process.env.FAKE_ALMA_CURRENT || "";
  if (mode === "none") { console.log("(uncategorized — no workspaceId on current thread)"); process.exit(0); }
  if (mode === "temporary") { console.log("(uncategorized — temporary workspace FAKE-WS-TMP)"); process.exit(0); }
  console.log("FAKE-WS-1  Fake Project  /tmp/fake");
  process.exit(0);
}
if (argv[0] === "thread" && argv[1] === "create") {
  if (fail === "create") { console.error("fake create failed"); process.exit(1); }
  if (process.env.FAKE_ALMA_NO_ID === "1") { console.log("created without an id"); process.exit(0); }
  console.log('✅ Created thread: FAKE-THREAD-1  "fake title"');
  process.exit(0);
}
if (argv[0] === "thread" && argv[1] === "send") {
  const id = argv[2];
  const i = argv.indexOf("--model");
  const model = i === -1 ? "default" : argv[i + 1];
  console.log("✅ Started a turn in " + id + " with " + model + ". Join it with: alma thread wait " + id);
  process.exit(0);
}
if (argv[0] === "thread" && argv[1] === "wait") {
  if (process.env.FAKE_ALMA_WAIT_FAIL === "1") { console.error("fake wait failed"); process.exit(1); }
  console.log(process.env.FAKE_ALMA_WAIT_OUT || "WAITED " + argv[2]);
  process.exit(0);
}
if (argv[0] === "thread" && argv[1] === "messages") {
  // The real CLI answers with the envelope the worker maps: chronological rows
  // whose message carries role and text parts.
  if (process.env.FAKE_ALMA_PAGINATED === "1" && !argv.includes("--offset")) {
    console.log(JSON.stringify({ total: 8, messages: [
      { message: { role: "assistant", parts: [{ type: "text", text: "OLDEST-PAGE" }] } },
    ] }));
    process.exit(0);
  }
  console.log(JSON.stringify({
    messages: [
      { message: { role: "assistant", parts: [{ type: "text", text: "PREVIOUS-REPLY" }] } },
      { message: { role: "user", parts: [{ type: "text", text: "the prompt" }] } },
      { message: { role: "assistant", parts: [{ type: "text", text: process.env.FAKE_ALMA_LAST_REPLY || "fake reply" }] } },
    ],
  }));
  process.exit(0);
}
if (argv[0] === "thread" && argv[1] === "spawn") {
  console.log("OLD-SPAWN-ID");
  process.exit(0);
}
console.log("fake ok");
`;

function makeHarness(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "alma-bridge-test-"));
  const bin = join(dir, "fake-alma");
  const log = join(dir, "calls.jsonl");
  writeFileSync(bin, fakeAlma);
  chmodSync(bin, 0o755);

  // The bridge normally inherits the caller's ALMA_THREAD_ID. Remove it unless a
  // test asks for it, so inheritance is explicit rather than machine-dependent.
  // ALMA_API_URL points nowhere by default: a model read-back must fail locally
  // instead of reaching the real Alma on the development host.
  const baseEnv = { ...process.env };
  delete baseEnv.ALMA_THREAD_ID;
  delete baseEnv.ORCA_AGENT_SESSION_ID;

  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...baseEnv,
      ALMA_BIN: bin,
      FAKE_ALMA_LOG: log,
      ALMA_API_URL: "http://127.0.0.1:9",
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let buf = "";
  let stderr = "";
  let seq = 0;
  const pending = new Map();

  child.stderr.on("data", (d) => (stderr += d.toString()));
  child.stdout.on("data", (d) => {
    buf += d.toString();
    for (;;) {
      const i = buf.indexOf("\n");
      if (i < 0) break;
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timed out waiting for ${method}; stderr=${stderr}`));
      }, 15_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  const notify = (method, params) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");

  t.after(() => {
    try {
      child.kill();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    async start() {
      const init = await request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "bridge-test", version: "0" },
      });
      assert.equal(init.result?.serverInfo?.name, "alma-orca-bridge");
      notify("notifications/initialized", {});
      return this;
    },
    request,
    text(msg) {
      return (msg.result?.content || []).map((c) => c.text).join("\n");
    },
    calls() {
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    argvs() {
      return this.calls().map((c) => c.argv);
    },
    stderr() {
      return stderr;
    },
  };
}

/**
 * A local stand-in for Alma's GET /api/threads/:id. It records every request
 * path so a test can prove the bridge read the thread it just created.
 */
function readbackServer(t, response) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    const r = typeof response === "function" ? response(req) : response;
    res.statusCode = r.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.end(typeof r.body === "string" ? r.body : JSON.stringify(r.body));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      t.after(() => new Promise((done) => server.close(done)));
      resolve({ url: `http://127.0.0.1:${server.address().port}`, requests });
    });
  });
}

test("alma_thread_spawn exposes an optional model", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const msg = await h.request("tools/list", {});
  const spawn = msg.result.tools.find((tool) => tool.name === "alma_thread_spawn");
  assert.ok(spawn, "alma_thread_spawn is listed");
  assert.equal(spawn.inputSchema.properties.model.type, "string");
  assert.deepEqual(spawn.inputSchema.required, ["title", "prompt"]);
});

test("spawn without model keeps the old single command, prompt on stdin", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", project: "proj-1" },
  });

  assert.equal(msg.result.isError, undefined);
  assert.equal(h.text(msg).trim(), "OLD-SPAWN-ID");
  assert.deepEqual(h.calls(), [
    { argv: ["thread", "spawn", "--project", "proj-1", "--file", "-", "t"], stdin: "p" },
  ]);
});

test("spawn with model creates first, then sends with exactly that model", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", project: "proj-1", model: MODEL },
  });

  const text = h.text(msg);
  assert.equal(msg.result.isError, undefined);
  assert.match(text, /^FAKE-THREAD-1\n/);
  assert.ok(text.includes(MODEL), "the send line names the resolved model");
  assert.deepEqual(h.calls(), [
    { argv: ["thread", "create", "--project", "proj-1", "t"], stdin: "" },
    { argv: ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"], stdin: "p" },
  ]);
});

test("explicitly invalid models are rejected without falling back or calling Alma", async (t) => {
  const h = makeHarness(t);
  await h.start();

  for (const model of ["", "   ", 123, null, { id: MODEL }, ["x"]]) {
    const msg = await h.request("tools/call", {
      name: "alma_thread_spawn",
      arguments: { title: "t", prompt: "p", project: "proj-1", model },
    });
    assert.equal(msg.result.isError, true, `model ${JSON.stringify(model)} is an error`);
    const text = h.text(msg);
    assert.match(text, /Invalid model/);
    assert.match(text, /Omit `model`/);
  }
  assert.deepEqual(h.calls(), [], "no create and no send");
});

test("missing or non-string title/prompt creates nothing", async (t) => {
  const h = makeHarness(t);
  await h.start();

  for (const args of [{ title: "t" }, { prompt: "p" }, { title: 1, prompt: "p" }, { title: "t", prompt: null }]) {
    const msg = await h.request("tools/call", { name: "alma_thread_spawn", arguments: args });
    assert.equal(msg.result.isError, true, `args ${JSON.stringify(args)} are an error`);
    assert.match(h.text(msg), /title and prompt must both be strings/);
  }
  assert.deepEqual(h.calls(), []);
});

test("the send prompt is literal stdin text, even when it looks like CLI flags", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const prompt = "--file --model --project not-options";
  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt, model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.calls(), [
    { argv: ["thread", "create", "t"], stdin: "" },
    { argv: ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"], stdin: prompt },
  ]);
});

test("a failed first send keeps the created id and reports unknown delivery", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_FAIL: "send" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, true);
  const text = h.text(msg);
  assert.match(text, /Thread FAKE-THREAD-1 was created/);
  assert.match(text, /Delivery is unknown/);
  assert.match(text, /Do not spawn another thread/);
  assert.match(text, /alma_thread_messages/);
  assert.match(text, /only if it is absent/);
  assert.ok(!text.includes("The message was not sent"), "does not claim the send failed");
  assert.match(text, /fake send failed/);

  const calls = h.calls();
  assert.equal(calls.length, 2, "no automatic retry and no duplicate create");
  assert.deepEqual(calls[0].argv, ["thread", "create", "t"]);
  assert.deepEqual(calls[1].argv, ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"]);
});

test("a child that exits before reading a large stdin does not crash the bridge", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_FAIL: "send" });
  await h.start();

  const prompt = "x".repeat(100_000);
  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt, model: MODEL },
  });

  assert.equal(msg.result.isError, true);
  assert.match(h.text(msg), /Delivery is unknown/);

  const list = await h.request("tools/list", {});
  assert.ok(list.result.tools.length > 0, "the bridge still answers after EPIPE");
});

test("a failed create sends nothing and asks for inspection", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_FAIL: "create" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, true);
  assert.match(h.text(msg), /No message was sent/);
  assert.match(h.text(msg), /may have reached Alma/);
  assert.match(h.text(msg), /inspect recent threads/i);
  assert.deepEqual(h.argvs(), [["thread", "create", "t"]]);
});

test("an unreadable create id sends nothing and asks for inspection", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_NO_ID: "1" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, true);
  assert.match(h.text(msg), /could not be read/);
  assert.deepEqual(h.argvs(), [["thread", "create", "t"]]);
});

test("omitting project inherits the caller workspace like alma thread spawn", async (t) => {
  const h = makeHarness(t, { ALMA_THREAD_ID: "CALLER-1" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.calls(), [
    { argv: ["project", "current"], stdin: "" },
    { argv: ["thread", "create", "--project", "FAKE-WS-1", "t"], stdin: "" },
    { argv: ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"], stdin: "p" },
  ]);
});

test("a temporary caller workspace is inherited too", async (t) => {
  const h = makeHarness(t, { ALMA_THREAD_ID: "CALLER-1", FAKE_ALMA_CURRENT: "temporary" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.argvs(), [
    ["project", "current"],
    ["thread", "create", "--project", "FAKE-WS-TMP", "t"],
    ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"],
  ]);
});

test("an uncategorized caller thread creates without a project", async (t) => {
  const h = makeHarness(t, { ALMA_THREAD_ID: "CALLER-1", FAKE_ALMA_CURRENT: "none" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.argvs(), [
    ["project", "current"],
    ["thread", "create", "t"],
    ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"],
  ]);
});

test("a failed workspace lookup still creates, as spawn does", async (t) => {
  const h = makeHarness(t, { ALMA_THREAD_ID: "CALLER-1", FAKE_ALMA_FAIL: "project" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.argvs(), [
    ["project", "current"],
    ["thread", "create", "t"],
    ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"],
  ]);
});

test("an explicit project skips the workspace lookup", async (t) => {
  const h = makeHarness(t, { ALMA_THREAD_ID: "CALLER-1" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", project: "proj-1", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.argvs(), [
    ["thread", "create", "--project", "proj-1", "t"],
    ["thread", "send", "FAKE-THREAD-1", "--model", MODEL, "--file", "-"],
  ]);
});

test("without a model the old path does not add a workspace lookup", async (t) => {
  const h = makeHarness(t, { ALMA_THREAD_ID: "CALLER-1" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p" },
  });

  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.argvs(), [["thread", "spawn", "--file", "-", "t"]]);
});

/* ---------------- model read-back verification ---------------- */

test("spawn with model reads the thread back and accepts a matching model", async (t) => {
  const rb = await readbackServer(t, { body: { id: "FAKE-THREAD-1", model: MODEL } });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.match(h.text(msg), /^FAKE-THREAD-1\n/);
  assert.ok(!/verification/i.test(h.text(msg)), "a verified dispatch adds no unknown note");
  assert.deepEqual(rb.requests, ["/api/threads/FAKE-THREAD-1"]);
  assert.equal(h.calls().length, 2, "create and send only");
});

test("a bare model id matches the read-back that Alma qualifies with its provider", async (t) => {
  const rb = await readbackServer(t, { body: { id: "FAKE-THREAD-1", model: FULL_MODEL } });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: SHORT_MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.match(h.text(msg), /^FAKE-THREAD-1\n/);
  assert.ok(!/verification/i.test(h.text(msg)), "a prefix-only difference is not reported");
  assert.equal(h.calls().length, 2);
});

test("a provider-qualified request matches a provider-qualified read-back", async (t) => {
  const rb = await readbackServer(t, { body: { id: "FAKE-THREAD-1", model: FULL_MODEL } });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: FULL_MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.match(h.text(msg), /^FAKE-THREAD-1\n/);
  assert.ok(!/verification/i.test(h.text(msg)));
});

test("a model without a provider prefix matches an identical unprefixed read-back", async (t) => {
  const rb = await readbackServer(t, { body: { id: "FAKE-THREAD-1", model: SHORT_MODEL } });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: SHORT_MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  assert.ok(!/verification/i.test(h.text(msg)));
});

test("provider-prefix normalization does not hide a genuinely different model", async (t) => {
  const rb = await readbackServer(t, {
    body: { id: "FAKE-THREAD-1", model: "magpie:mint/auto/hy4std" },
  });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: SHORT_MODEL },
  });

  assert.equal(msg.result.isError, true);
  const text = h.text(msg);
  assert.ok(text.includes(`Requested: ${SHORT_MODEL}`));
  assert.ok(text.includes("Recorded:  magpie:mint/auto/hy4std"));
  assert.match(text, /did not retry/);
  assert.equal(h.calls().length, 2, "no retry");
});

test("a recorded model that differs from the request is an explicit error with the thread id and no retry", async (t) => {
  const rb = await readbackServer(t, {
    body: { id: "FAKE-THREAD-1", model: "magpie:other/model" },
  });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, true);
  const text = h.text(msg);
  assert.match(text, /Thread FAKE-THREAD-1 was created/);
  assert.match(text, /does not match the request/);
  assert.ok(text.includes(`Requested: ${MODEL}`), "names the requested model");
  assert.ok(text.includes("Recorded:  magpie:other/model"), "names the recorded model");
  assert.match(text, /did not retry/);
  assert.match(text, /alma_thread_send/);
  assert.deepEqual(rb.requests, ["/api/threads/FAKE-THREAD-1"]);
  assert.equal(h.calls().length, 2, "no second send and no duplicate create");
});

test("an HTTP failure while reading the thread back is unknown, not success or failure", async (t) => {
  const rb = await readbackServer(t, { status: 503, body: { error: "unavailable" } });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined, "the send itself succeeded");
  const text = h.text(msg);
  assert.match(text, /^FAKE-THREAD-1\n/);
  assert.match(text, /Model dispatch verification: unknown/);
  assert.match(text, /HTTP 503/);
  assert.ok(!/does not match the request/.test(text), "does not claim a mismatch");
  assert.equal(h.calls().length, 2, "nothing retried");
});

test("an unreachable read-back transport is unknown too", async (t) => {
  // The harness default ALMA_API_URL (127.0.0.1:9) has no listener.
  const h = makeHarness(t);
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  const text = h.text(msg);
  assert.match(text, /^FAKE-THREAD-1\n/);
  assert.match(text, /Model dispatch verification: unknown/);
  assert.match(text, /could not GET/);
  assert.equal(h.calls().length, 2);
});

test("a thread record without a model field is unknown, not a model mismatch", async (t) => {
  const rb = await readbackServer(t, { body: { id: "FAKE-THREAD-1" } });
  const h = makeHarness(t, { ALMA_API_URL: rb.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: MODEL },
  });

  assert.equal(msg.result.isError, undefined);
  const text = h.text(msg);
  assert.match(text, /Model dispatch verification: unknown/);
  assert.match(text, /has no model field/);
  assert.ok(!/does not match the request/.test(text));
});

/* ---------------- alma_bridge_info ---------------- */

test("alma_bridge_info is read-only and reports version, start time and model dispatch support", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const list = await h.request("tools/list", {});
  const def = list.result.tools.find((tool) => tool.name === "alma_bridge_info");
  assert.ok(def, "alma_bridge_info is listed");
  assert.equal(def.inputSchema.type, "object");
  assert.deepEqual(def.inputSchema.properties ?? {}, {});

  const msg = await h.request("tools/call", { name: "alma_bridge_info", arguments: {} });
  assert.equal(msg.result.isError, undefined);

  const info = JSON.parse(h.text(msg));
  assert.equal(info.name, "alma-orca-bridge");
  assert.match(info.version, /^\d+\.\d+\.\d+$/);
  assert.equal(info.supports_model_dispatch, true);
  assert.equal(info.supports_model_readback, true);
  assert.ok(!Number.isNaN(Date.parse(info.started_at)), "started_at is a timestamp");
  assert.ok(Date.parse(info.started_at) <= Date.now() + 1000);
  assert.ok(info.uptime_seconds >= 0);
  assert.deepEqual(h.calls(), [], "the tool makes no Alma call");
});

/* ---------------- return modes ---------------- */

test("spawn exposes return_mode and stays return-at-once by default", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const list = await h.request("tools/list", {});
  const spawn = list.result.tools.find((tool) => tool.name === "alma_thread_spawn");
  assert.equal(spawn.inputSchema.properties.return_mode.type, "string");
  assert.deepEqual(spawn.inputSchema.properties.return_mode.enum, ["block", "notify", "none"]);

  // The default must not change: no model, no return mode is still one `thread spawn`.
  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p" },
  });
  assert.equal(h.text(msg).trim(), "OLD-SPAWN-ID");
  assert.deepEqual(h.argvs(), [["thread", "spawn", "--file", "-", "t"]]);
});

test("an unrecognised return_mode is refused before anything is created", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", return_mode: "later" },
  });
  assert.equal(msg.result.isError, true);
  assert.match(h.text(msg), /Invalid return_mode/);
  assert.deepEqual(h.calls(), [], "no Alma call was made");
});

test("return_mode notify is refused when the bridge has no Orca session to wake", async (t) => {
  // The development host runs inside an Orca chat, so the variable must be
  // cleared explicitly for this case to mean what it says.
  const h = makeHarness(t, { ORCA_AGENT_SESSION_ID: "" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", return_mode: "notify" },
  });
  assert.equal(msg.result.isError, true);
  assert.match(h.text(msg), /ORCA_AGENT_SESSION_ID/);
  assert.deepEqual(h.calls(), [], "no Alma call was made");
});

test("return_mode block waits for the thread and returns its result", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_WAIT_OUT: "THE-ANSWER-42", ALMA_THREAD_ID: "parent" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", return_mode: "block", timeout: "30m" },
  });

  assert.equal(msg.result.isError, undefined);
  const text = h.text(msg);
  assert.match(text, /^FAKE-THREAD-1/);
  assert.match(text, /Return mode: block/);
  assert.match(text, /THE-ANSWER-42/, "the result comes back with the call");
  assert.deepEqual(h.argvs(), [
    ["project", "current"],
    ["thread", "create", "--project", "FAKE-WS-1", "t"],
    ["thread", "send", "FAKE-THREAD-1", "--file", "-"],
    ["thread", "wait", "FAKE-THREAD-1", "--timeout", "1800s"],
  ]);
});

test("return_mode block with a model still verifies the model before waiting", async (t) => {
  const alma = await readbackServer(t, { status: 200, body: { model: FULL_MODEL } });
  const h = makeHarness(t, { FAKE_ALMA_WAIT_OUT: "MODELLED-ANSWER", ALMA_API_URL: alma.url });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: SHORT_MODEL, return_mode: "block" },
  });

  assert.equal(msg.result.isError, undefined);
  const text = h.text(msg);
  assert.match(text, /^FAKE-THREAD-1/);
  assert.match(text, /MODELLED-ANSWER/);
  assert.ok(h.argvs().some((argv) => argv[0] === "thread" && argv[1] === "wait"));
  assert.deepEqual(alma.requests, ["/api/threads/FAKE-THREAD-1"]);
});

test("an unavailable model read-back preserves the requested result", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_WAIT_OUT: "WAITED-WITH-UNKNOWN-MODEL" });
  await h.start();
  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", model: SHORT_MODEL, return_mode: "block" },
  });
  assert.match(h.text(msg), /verification: unknown/);
  assert.match(h.text(msg), /WAITED-WITH-UNKNOWN-MODEL/);
});

test("a failed wait is reported without discarding the thread", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_WAIT_FAIL: "1" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "t", prompt: "p", return_mode: "block" },
  });
  assert.equal(msg.result.isError, true);
  assert.match(h.text(msg), /FAKE-THREAD-1/);
  assert.match(h.text(msg), /was started, but waiting for it did not succeed/);
});

test("alma_thread_send keeps its return-at-once default and exposes return_mode", async (t) => {
  const h = makeHarness(t);
  await h.start();

  const list = await h.request("tools/list", {});
  const send = list.result.tools.find((tool) => tool.name === "alma_thread_send");
  assert.deepEqual(send.inputSchema.properties.return_mode.enum, ["block", "notify", "none"]);

  const msg = await h.request("tools/call", {
    name: "alma_thread_send",
    arguments: { thread_id: "T1", prompt: "hello", model: MODEL },
  });
  assert.equal(msg.result.isError, undefined);
  assert.deepEqual(h.argvs(), [["thread", "send", "T1", "--model", MODEL, "hello"]]);
});

test("alma_thread_send with return_mode block waits and returns the result", async (t) => {
  const h = makeHarness(t, { FAKE_ALMA_WAIT_OUT: "SEND-ANSWER" });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_send",
    arguments: { thread_id: "T1", prompt: "hello", return_mode: "block", timeout: "10m" },
  });
  assert.equal(msg.result.isError, undefined);
  assert.match(h.text(msg), /SEND-ANSWER/);
  assert.match(h.text(msg), /Return mode: block/);
  // The prompt rides stdin in this mode so flag-like text cannot be parsed as an option.
  assert.deepEqual(h.argvs(), [
    ["thread", "send", "T1", "--file", "-"],
    ["thread", "wait", "T1", "--timeout", "600s"],
  ]);
  assert.equal(h.calls()[0].stdin, "hello");
});

test("alma_thread_send refuses a bad return_mode and a notify without an Orca session", async (t) => {
  const bad = makeHarness(t);
  await bad.start();
  const invalid = await bad.request("tools/call", {
    name: "alma_thread_send",
    arguments: { thread_id: "T1", prompt: "hello", return_mode: "soon" },
  });
  assert.equal(invalid.result.isError, true);
  assert.match(bad.text(invalid), /Invalid return_mode/);
  assert.deepEqual(bad.calls(), [], "nothing was sent");

  const h = makeHarness(t, { ORCA_AGENT_SESSION_ID: "" });
  await h.start();
  const refused = await h.request("tools/call", {
    name: "alma_thread_send",
    arguments: { thread_id: "T1", prompt: "hello", return_mode: "notify" },
  });
  assert.equal(refused.result.isError, true);
  assert.match(h.text(refused), /ORCA_AGENT_SESSION_ID/);
  assert.deepEqual(h.calls(), [], "nothing was sent");
});

/* ---------------- notify: a finished thread is reported back ---------------- */

// A stand-in for `orca agent send`: records its argv and answers the way the CLI does.
const fakeOrca = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const argv = process.argv.slice(2);
appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify({ argv }) + "\\n");
if (process.env.FAKE_ORCA_FAIL === "1") { console.error("fake orca refused"); process.exit(1); }
console.log(JSON.stringify({ ok: true, requestId: "req-1" }));
process.exit(0);
`;

// A stand-in for Alma's run-status and thread read, so a watch can settle without real Alma.
function almaStatusServer(t, states) {
  let index = 0;
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    const state = states[Math.min(index++, states.length - 1)];
    res.statusCode = state.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(state.body));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      t.after(() => new Promise((done) => server.close(done)));
      resolve({ url: `http://127.0.0.1:${server.address().port}`, requests });
    });
  });
}

function orcaStandIn(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "orca-standin-"));
  const bin = join(dir, "orca");
  const log = join(dir, "orca.jsonl");
  writeFileSync(bin, fakeOrca);
  chmodSync(bin, 0o755);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    // ALMA_BRIDGE_ORCA_BIN overrides the inherited ORCA_CLI_COMMAND, which on a
    // development host points at the real Orca.
    env: { ALMA_BRIDGE_ORCA_BIN: bin, FAKE_ORCA_LOG: log, ...env },
    sent() {
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}

test("the notify message carries the assistant reply text, not the raw JSON", async (t) => {
  const alma = await almaStatusServer(t, [
    { body: { busy: false, state: "done" } },
    { body: { busy: false, state: "done" } },
  ]);
  const orca = orcaStandIn(t);
  const h = makeHarness(t, {
    ALMA_API_URL: alma.url,
    FAKE_ALMA_LAST_REPLY: "PLAIN-REPLY-TEXT",
    FAKE_ALMA_PAGINATED: "1",
    ORCA_AGENT_SESSION_ID: "orca_session_id:test-5",
    ...orca.env,
  });
  await h.start();
  await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "Plain", prompt: "p", return_mode: "notify" },
  });
  const deadline = Date.now() + 20_000;
  while (!orca.sent().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  const text = orca.sent()[0].argv[3];
  assert.match(text, /PLAIN-REPLY-TEXT/);
  assert.doesNotMatch(text, /PREVIOUS-REPLY|OLDEST-PAGE/);
  assert.ok(h.argvs().some((argv) => argv.slice(-2).join(" ") === "--offset 5"));
  assert.ok(!text.includes('"messages"'), `no raw envelope in the message: ${text}`);
});

test("Orca chat dispatches default to notify and return the finished result", async (t) => {
  // Two terminal reads settle the watch; a third would only slow the test down.
  const alma = await almaStatusServer(t, [
    { body: { busy: true, state: "running" } },
    { body: { busy: false, state: "done" } },
    { body: { busy: false, state: "done" } },
  ]);
  const orca = orcaStandIn(t);
  const h = makeHarness(t, {
    ALMA_API_URL: alma.url,
    FAKE_ALMA_LAST_REPLY: "NOTIFY-REPLY-BODY",
    ORCA_AGENT_SESSION_ID: "orca_session_id:test-1",
    ...orca.env,
  });
  await h.start();

  const msg = await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "Docs", prompt: "p" },
  });

  // The call itself must not wait for the task.
  assert.equal(msg.result.isError, undefined);
  assert.match(h.text(msg), /Return mode: notify/);
  assert.match(h.text(msg), /^FAKE-THREAD-1/);
  assert.ok(!h.argvs().some((argv) => argv[0] === "thread" && argv[1] === "wait"), "the call did not block");

  // The watch settles on its own and reports back.
  const deadline = Date.now() + 20_000;
  while (!orca.sent().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  const sent = orca.sent();
  assert.equal(sent.length, 1, "exactly one message was sent");
  assert.deepEqual(sent[0].argv.slice(0, 3), ["agent", "send", "orca_session_id:test-1"]);
  // Orca rejects a --retry-request that it did not issue itself, so none is sent.
  assert.ok(!sent[0].argv.includes("--retry-request"), "no forged replay id");
  assert.equal(sent[0].argv.at(-1), "--json");
  const text = sent[0].argv[3];
  assert.match(text, /Alma task finished: Docs \(finished\)/);
  assert.match(text, /FAKE-THREAD-1/);
  assert.match(text, /NOTIFY-REPLY-BODY/, "the reply travels with the message");
  assert.ok(alma.requests.some((url) => url === "/api/threads/FAKE-THREAD-1/run-status"));
});

test("a watch that Alma cannot settle sends nothing", async (t) => {
  const alma = await almaStatusServer(t, [{ status: 404, body: { error: "No such thread" } }]);
  const orca = orcaStandIn(t);
  const h = makeHarness(t, {
    ALMA_API_URL: alma.url,
    ORCA_AGENT_SESSION_ID: "orca_session_id:test-2",
    ...orca.env,
  });
  await h.start();

  await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "Gone", prompt: "p", return_mode: "notify" },
  });
  await new Promise((r) => setTimeout(r, 8_000));
  assert.deepEqual(orca.sent(), [], "a missing thread is not reported as finished");
});

test("a refused wake-up is never reported as delivered", async (t) => {
  // Real Orca answers an unknown session with ok:false and exit 1; a stand-in
  // that exits 0 while saying ok:false must not be believed either.
  const alma = await almaStatusServer(t, [
    { body: { busy: false, state: "done" } },
    { body: { busy: false, state: "done" } },
  ]);
  const orca = orcaStandIn(t, { FAKE_ORCA_FAIL: "1" });
  const h = makeHarness(t, {
    ALMA_API_URL: alma.url,
    ORCA_AGENT_SESSION_ID: "orca_session_id:test-3",
    ...orca.env,
  });
  await h.start();

  await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "Refused", prompt: "p", return_mode: "notify" },
  });
  const deadline = Date.now() + 20_000;
  while (!orca.sent().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  assert.equal(orca.sent().length, 1, "the bridge tried exactly once");
  // The tool result already returned; the failure is visible on stderr, never silent.
  assert.ok(h.stderr().includes("could not message Orca session"), `stderr names the failure: ${h.stderr()}`);
});

test("an ok:false reply is treated as a refusal even when the command exits 0", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "orca-zero-exit-"));
  const bin = join(dir, "orca");
  const log = join(dir, "orca.jsonl");
  writeFileSync(bin, `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");
console.log(JSON.stringify({ ok: false, error: { message: "chat is fenced" } }));
process.exit(0);
`);
  chmodSync(bin, 0o755);
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const alma = await almaStatusServer(t, [
    { body: { busy: false, state: "done" } },
    { body: { busy: false, state: "done" } },
  ]);
  const h = makeHarness(t, {
    ALMA_API_URL: alma.url,
    ORCA_AGENT_SESSION_ID: "orca_session_id:test-4",
    ALMA_BRIDGE_ORCA_BIN: bin,
    FAKE_ORCA_LOG: log,
  });
  await h.start();
  await h.request("tools/call", {
    name: "alma_thread_spawn",
    arguments: { title: "Zero", prompt: "p", return_mode: "notify" },
  });
  const deadline = Date.now() + 20_000;
  while (!existsSync(log) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 300));
  assert.match(h.stderr(), /chat is fenced/, "the refusal is named, not swallowed");
});
