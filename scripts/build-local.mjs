#!/usr/bin/env node
/**
 * build-local.mjs — generate an installable copy of plugin/ for this machine.
 *
 * The tracked manifest (plugin/orca-plugin.json) is portable and installs on its
 * own. It deliberately does not contribute an MCP server, because that entry
 * needs the absolute path of this checkout's bridge/server.mjs, which differs on
 * every machine. This script writes that variant into an ignored directory:
 *
 *   .local/alma-console/            a copy of plugin/ — only what an install needs:
 *     orca-plugin.json              tracked manifest + contributes.mcpServers → <checkout>/bridge/server.mjs
 *     .build-local.json             marker: "a script run wrote this directory; it may be replaced"
 *
 * Left out, because they are developer files of the source tree and never loaded by
 * src/worker.ts: *.test.ts / *.spec.ts, the live smoke harness under src/smoke/, the
 * generated .orca/ (typings, screenshots), any other dot-directory, node_modules,
 * editor/OS droppings and *.log. The script lists what it skipped.
 *
 * The optional --alma-icon PNG is copied only into the generated bundle; it is never
 * copied into plugin/ and never tracked. Without the flag the source stays portable:
 * no image is referenced and the panel keeps its letter mark. When the PNG is also
 * eligible as an Orca icon (square, >=128x128, <=256 KiB), its relative path is written
 * to contributes.newFiles[].icon and contributes.customEditors[].icon for the alma-chat
 * entries, so the portrait shows in the tab-bar + menu and on the editor tab as well as
 * in the CSS-driven project rail and drawer. A valid but ineligible PNG stays CSS-only.
 *
 * It never installs, never loads the plugin into Orca and never approves
 * anything: `orca plugin install` is yours to run, and the --approve fingerprint
 * can only come from Orca (see --validate below).
 *
 * Where it may write — hard rules, there is no override flag:
 *   - only a subdirectory of this checkout's .local/ (--out cannot leave it);
 *   - .local/ and every existing component of the destination must be a real
 *     directory, never a symbolic link;
 *   - an existing destination is replaced only when it is empty or carries the
 *     marker a previous run wrote. Anything else is left untouched.
 *
 * Usage:
 *   node scripts/build-local.mjs [--without-mcp] [--out <dir>] [--alma-icon <png>] [--validate]
 *
 *   --without-mcp   copy plugin/ unchanged (no mcpServers entry, no bridge check)
 *   --out <dir>     destination, a subdirectory of .local/ (default .local/alma-console);
 *                   resolved against the checkout root, not the current directory
 *   --alma-icon <png>
 *                   copy this PNG to src/alma-brand.png and append a build-only rule to
 *                   src/chat.css (Workbench project rail and sidebar project drawer). When
 *                   the PNG is square, at least 128x128 and at most 256 KiB, its relative
 *                   path is also written to contributes.newFiles[].icon (tab-bar + menu
 *                   item) and contributes.customEditors[].icon (editor tab); any other
 *                   valid PNG is used in the CSS only. The source tree never references the
 *                   image, so a build without the flag keeps the letter mark and requests
 *                   no missing file. The file must be a real PNG and is checked before
 *                   anything is written.
 *   --validate      afterwards run the offline `orca plugin validate <dir> --json`
 *                   and print what Orca says the plugin would be granted
 *
 * Environment:
 *   ALMA_ORCA_NODE   executable recorded as the MCP server command
 *                    (default "node", resolved on PATH by Orca when it launches)
 *   ALMA_BIN, ALMA_API_URL
 *                    when set, recorded in the entry's env so the server Orca
 *                    launches sees them despite not running in your shell
 */

import { access, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "usage: node scripts/build-local.mjs [--without-mcp] [--out <dir>] [--alma-icon <png>] [--validate]";
const HELP = `${USAGE}

  --without-mcp   copy plugin/ unchanged (no mcpServers entry, no bridge check)
  --out <dir>     destination, a subdirectory of .local/ (default .local/alma-console);
                  resolved against the checkout root, not the current directory
  --alma-icon <png>
                  copy this PNG to src/alma-brand.png and use it in src/chat.css. When the
                  PNG is square, at least 128x128 and at most 256 KiB, its relative path is
                  also written to contributes.newFiles[].icon (tab-bar + menu item) and
                  contributes.customEditors[].icon (editor tab). Any other valid PNG is
                  used in the CSS only; without the flag the letter mark stays.
  --validate      afterwards run the offline \`orca plugin validate <dir> --json\`
                  and print what Orca says the plugin would be granted
`;
const MARKER = ".build-local.json";
const GENERATOR = "orca-alma/scripts/build-local.mjs";
const BRAND_FILE = "alma-brand.png";
const BRAND_REL_PATH = `src/${BRAND_FILE}`;
const ICON_CONTRIBUTION_ID = "alma-chat";
// Orca's manifest icon rule (from the installed 1.4.284 schema): PNG or WebP, square,
// at least 128x128 and at most 256 KiB. This script accepts PNG only.
const ICON_MIN_PX = 128;
const ICON_MAX_BYTES = 256 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Appended to the generated chat.css only when an icon was supplied: the source CSS shows the
// letter, and the built bundle swaps in the image without ever requesting a file it lacks.
const BRAND_RULE = `\n/* Generated by scripts/build-local.mjs --alma-icon: local brand image. */\n.brand-mark { background-image: url("./${BRAND_FILE}"); background-size: contain; background-position: center; background-repeat: no-repeat; }\n.brand-mark .brand-letter { visibility: hidden; }\n`;
/** Developer-only directories inside plugin/, by path relative to it. */
const DEV_DIRS = new Set(["src/smoke"]);
const DROPPINGS = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
const isTestFile = (name) => /\.(test|spec)\.(m|c)?[jt]sx?$/.test(name);

function parseArgs(argv) {
  const opts = { withoutMcp: false, validate: false, out: undefined, almaIcon: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--without-mcp") opts.withoutMcp = true;
    else if (a === "--validate") opts.validate = true;
    else if (a === "--out") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) fail(`--out needs a directory\n${USAGE}`);
      opts.out = v;
    } else if (a === "--alma-icon") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) fail(`--alma-icon needs a PNG file\n${USAGE}`);
      opts.almaIcon = v;
    } else if (a === "--help" || a === "-h") {
      console.log(HELP);
      process.exit(0);
    } else fail(`unknown argument: ${a}\n${USAGE}`);
  }
  return opts;
}

function fail(message) {
  console.error(`build-local: ${message}`);
  process.exit(1);
}

/** True when the bytes carry a PNG signature, an IHDR first chunk and a final IEND chunk. */
function isPng(buffer) {
  return (
    buffer.length >= 45 &&
    buffer.subarray(0, 8).equals(PNG_SIGNATURE) &&
    buffer.toString("ascii", 12, 16) === "IHDR" &&
    buffer.toString("ascii", buffer.length - 8, buffer.length - 4) === "IEND"
  );
}

/** Width and height from a PNG's IHDR; only called after isPng(). */
function pngSize(buffer) {
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Why a valid PNG cannot be an Orca manifest icon, or null when Orca accepts it. */
function iconIneligibleReason(buffer) {
  const { width, height } = pngSize(buffer);
  if (buffer.length > ICON_MAX_BYTES) {
    return `${buffer.length} bytes is over the ${ICON_MAX_BYTES}-byte limit`;
  }
  if (width < ICON_MIN_PX || height < ICON_MIN_PX) {
    return `${width}x${height} is smaller than ${ICON_MIN_PX}x${ICON_MIN_PX}`;
  }
  if (width !== height) return `${width}x${height} is not square`;
  return null;
}

/** A path as typed from here; absolute when it lies outside the current directory. */
const show = (path) => {
  const rel = relative(process.cwd(), path);
  return rel.startsWith("..") ? path : rel || ".";
};

/** Why an entry of plugin/ is not copied, or null when it is. relPath is relative to plugin/. */
function excludedReason(entry, relPath) {
  if (entry.isDirectory() && (entry.name.startsWith(".") || entry.name === "node_modules" || DEV_DIRS.has(relPath))) {
    return "directory";
  }
  if (entry.isFile() && (isTestFile(entry.name) || DROPPINGS.has(entry.name) || /\.(log|tmp|swp|orig|rej)$/.test(entry.name))) {
    return "file";
  }
  return null;
}

const omitted = [];

/**
 * Copy src → dst, leaving out developer and machine files. Anything else that is
 * not a plain file or directory (a symbolic link, a socket …) stops the build:
 * the copy would silently differ from plugin/.
 */
async function copyTree(src, dst, rel = "") {
  let files = 0;
  await mkdir(dst, { recursive: true });
  for (const entry of await readdir(src, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    const why = excludedReason(entry, relPath);
    if (why) {
      omitted.push(why === "directory" ? `${relPath}/` : relPath);
      continue;
    }
    const from = join(src, entry.name);
    const to = join(dst, entry.name);
    if (entry.isDirectory()) {
      files += await copyTree(from, to, relPath);
    } else if (entry.isFile()) {
      await writeFile(to, await readFile(from));
      files++;
    } else {
      fail(`${show(from)} is not a plain file or directory; the copy would differ from plugin/`);
    }
  }
  return files;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Walk from `base` (a real directory) down to `target`, one component at a
 * time. Every component that exists must be a real directory; a symbolic link
 * anywhere on the way stops the build. Returns whether `target` exists.
 */
async function checkComponents(base, target) {
  let current = base;
  for (const part of relative(base, target).split(sep)) {
    current = join(current, part);
    const st = await lstat(current).catch((e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (st === null) return false;
    if (st.isSymbolicLink()) fail(`refusing: ${show(current)} is a symbolic link`);
    if (!st.isDirectory()) fail(`refusing: ${show(current)} is not a directory`);
  }
  return true;
}

/** True when `dir` carries the marker a previous run of this script wrote. */
async function isGenerated(dir) {
  const marker = await readFile(join(dir, MARKER), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => null);
  return marker?.generator === GENERATOR;
}

/**
 * The tracked manifest re-serialized as plain JSON, with the requested build-only
 * additions: an optional mcpServers entry, and `icon` on the alma-chat new-file and
 * custom-editor contributions when the brand PNG is eligible as an Orca icon.
 */
function manifestFor(source, { mcpEntry, iconPath }) {
  const manifest = JSON.parse(source);
  if (iconPath) {
    for (const kind of ["newFiles", "customEditors"]) {
      const item = (manifest.contributes[kind] ?? []).find((c) => c.id === ICON_CONTRIBUTION_ID);
      if (!item) {
        fail(`plugin/orca-plugin.json has no contributes.${kind} entry with id "${ICON_CONTRIBUTION_ID}" to attach the icon to`);
      }
      item.icon = iconPath;
    }
  }
  if (mcpEntry) manifest.contributes.mcpServers = [mcpEntry];
  return JSON.stringify(manifest, null, 2) + "\n";
}

const opts = parseArgs(process.argv.slice(2));
const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = await realpath(join(scriptDir, ".."));
const pluginDir = join(root, "plugin");
const localDir = join(root, ".local");
const outDir = resolve(root, opts.out || join(".local", "alma-console"));
const bridgeEntry = join(root, "bridge", "server.mjs");
const nodeBin = process.env.ALMA_ORCA_NODE || "node";

/* ---- inputs ---------------------------------------------------------------- */

const manifestPath = join(pluginDir, "orca-plugin.json");
if (!(await exists(manifestPath))) fail(`no plugin manifest at ${show(manifestPath)}`);
const manifestText = await readFile(manifestPath, "utf8");
const manifest = JSON.parse(manifestText);
// Validate the optional icon before the destination is touched: a missing or forged file
// must leave an existing bundle exactly as it was.
let brandIcon;
let brandIconIneligible;
if (opts.almaIcon) {
  const iconPath = resolve(opts.almaIcon);
  const info = await stat(iconPath).catch(() => null);
  if (!info?.isFile()) fail(`--alma-icon ${show(iconPath)} is not a file`);
  brandIcon = await readFile(iconPath).catch((error) => fail(`could not read --alma-icon ${show(iconPath)}: ${error.message}`));
  if (!isPng(brandIcon)) fail(`--alma-icon ${show(iconPath)} is not a valid PNG`);
  brandIconIneligible = iconIneligibleReason(brandIcon);
}
// An eligible PNG is referenced from the manifest as well as the CSS; a valid but
// ineligible one stays CSS-only so the build remains installable.
const manifestIcon = brandIcon && !brandIconIneligible ? BRAND_REL_PATH : undefined;
// Orca launches the server from the app, where shell profiles do not apply, so
// overrides set while building are recorded in the entry (never secrets).
const mcpEnv = Object.fromEntries(
  ["ALMA_BIN", "ALMA_API_URL"].filter((k) => process.env[k]).map((k) => [k, process.env[k]]),
);
const mcpEntry = { name: "alma", command: nodeBin, args: [bridgeEntry], ...(Object.keys(mcpEnv).length && { env: mcpEnv }) };

if (!opts.withoutMcp) {
  if (manifest.contributes.mcpServers) {
    fail("plugin/orca-plugin.json already contributes mcpServers; this script would replace that entry");
  }
  if (!(await exists(bridgeEntry))) fail(`no bridge entry at ${show(bridgeEntry)}`);
  const sdk = join(root, "bridge", "node_modules", "@modelcontextprotocol", "sdk", "package.json");
  if (!(await exists(sdk))) {
    fail(
      `bridge dependencies are missing; the MCP server would fail to start.\n` +
        `  run:  npm ci --prefix ${show(join(root, "bridge"))}\n` +
        `  or skip the MCP contribution with --without-mcp`,
    );
  }
}

/* ---- destination: a real directory inside the real .local/, nothing else ----- */

const rel = relative(localDir, outDir);
if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
  fail(`refusing to write ${show(outDir)}: --out must name a subdirectory of ${show(localDir)}`);
}
// .local/ is created when missing; when present it must already be a real directory.
await mkdir(localDir).catch((e) => {
  if (e.code !== "EEXIST") throw e;
});
if (!(await checkComponents(root, localDir))) fail(`${show(localDir)} disappeared while building`);
const existsAlready = await checkComponents(localDir, outDir);
if (existsAlready && (await readdir(outDir)).length && !(await isGenerated(outDir))) {
  fail(
    `refusing to replace ${show(outDir)}: it is not empty and was not generated by this script.\n` +
      `  move your files out, or delete the directory yourself, then run again.`,
  );
}

/* ---- generate -------------------------------------------------------------- */

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
// The marker goes in first: a bundle this run leaves behind unfinished is still replaceable.
const marker = { generator: GENERATOR, plugin: manifest.id, version: manifest.version, mcp: !opts.withoutMcp };
await writeFile(join(outDir, MARKER), JSON.stringify(marker, null, 2) + "\n");
const files = await copyTree(pluginDir, outDir);
// Without an MCP entry and without an eligible icon the copied tracked manifest stays
// byte for byte as it was; otherwise rewrite it with only those additions.
if (!opts.withoutMcp || manifestIcon) {
  await writeFile(
    join(outDir, "orca-plugin.json"),
    manifestFor(manifestText, { mcpEntry: opts.withoutMcp ? undefined : mcpEntry, iconPath: manifestIcon }),
  );
}
if (brandIcon) {
  await writeFile(join(outDir, "src", BRAND_FILE), brandIcon);
  const cssPath = join(outDir, "src", "chat.css");
  const css = await readFile(cssPath, "utf8").catch((error) => fail(`could not read ${show(cssPath)}: ${error.message}`));
  await writeFile(cssPath, `${css.trimEnd()}\n${BRAND_RULE}`);
}

console.log(`generated ${show(outDir)} (${files} files from plugin/ + ${MARKER})`);
if (omitted.length) console.log(`left out (developer or machine files): ${omitted.join(", ")}`);
if (!brandIcon) {
  console.log("brand icon: none (letter mark; no image requested)");
} else if (manifestIcon) {
  console.log(
    `brand icon: ${BRAND_REL_PATH} from ${show(resolve(opts.almaIcon))} (CSS + contributes.newFiles[].icon + contributes.customEditors[].icon)`,
  );
} else {
  console.log(
    `brand icon: ${BRAND_REL_PATH} from ${show(resolve(opts.almaIcon))} (CSS only; manifest icon omitted: ${brandIconIneligible})`,
  );
}
if (opts.withoutMcp) {
  console.log("no mcpServers entry: this copy is identical in behaviour to plugin/");
} else {
  console.log(`contributes.mcpServers: ${nodeBin} ${show(bridgeEntry)}`);
  for (const [k, v] of Object.entries(mcpEnv)) console.log(`  env ${k}=${v}`);
}

/* ---- optional offline validation ------------------------------------------- */

if (opts.validate) {
  const run = spawnSync("orca", ["plugin", "validate", outDir, "--json"], { encoding: "utf8" });
  if (run.error && run.error.code === "ENOENT") {
    fail("--validate was asked for but `orca` is not on PATH; validation did not run");
  }
  let result;
  try {
    result = JSON.parse(run.stdout).result;
  } catch {
    fail(`could not read orca plugin validate output (exit ${run.status}):\n${run.stderr.trim()}`);
  }
  const plugin = result?.plugin ?? {};
  console.log(`orca plugin validate: valid=${result?.valid} exit=${run.status} pluginKey=${plugin.pluginKey ?? "?"} version=${plugin.version ?? "?"}`);
  if (Array.isArray(result?.errors) && result.errors.length) {
    for (const e of result.errors) console.log(`  error: ${JSON.stringify(e)}`);
  }
  if (plugin.needsApproval) {
    const grants = plugin.grants ?? {};
    console.log("installing this will ask for approval of:");
    console.log(`  ${grants.execution}: ${grants.executionDescription ?? ""}`);
    for (const c of grants.capabilities ?? []) console.log(`  capability ${c.kind} — ${c.description ?? ""}`);
    for (const c of grants.contributions ?? []) console.log(`  ${c.kind} ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  }
  process.exit(run.status ?? 1);
}

/* ---- next steps (for you to run; nothing here is automatic) ---------------- */

console.log("\nnext steps:");
console.log(`  orca plugin validate ${show(outDir)}`);
console.log(`  orca plugin install  ${show(outDir)}        # exits 3 with approval_required and the exact --approve command`);
console.log(`  orca plugin install  ${show(outDir)} --approve <fingerprint-from-that-message>   # only after reading the grants`);
