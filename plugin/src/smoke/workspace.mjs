// Archive exactly the disposable workspace one smoke run created — and nothing else.
//
// `run.mjs` creates a project through the panel: a folder under /tmp and an Alma workspace row. A
// run that ends, normally or not, must not leave that row in the person's project list. Alma
// archives a workspace when it is PUT with an `archivedAt` timestamp; the row, its threads and the
// folder all stay, so the move is reversible (`archivedAt: null` restores it). This module performs
// that single PUT, and refuses to touch anything it cannot prove belongs to this run: the id it was
// handed, the run's own `orca-smoke-<date>-<run>` name and the matching `/tmp/alma-smoke-<date>-<run>`
// folder must all agree with the row Alma returns before a byte is written. The `<run>` suffix is
// random per run, so two runs started in the same second still name different rows. It never
// deletes anything.
import { randomBytes } from 'node:crypto'

const idPattern = /^[A-Za-z0-9_-]{1,128}$/
const namePattern = /^orca-smoke-(\d{8}T\d{6})-([0-9a-f]{8})$/
const dirPattern = /^\/tmp\/alma-smoke-(\d{8}T\d{6})-([0-9a-f]{8})$/

// macOS resolves /tmp to /private/tmp; either spelling names the same folder, so compare one form.
const normalizePath = value => {
  const text = String(value ?? '').trim().replace(/\/+$/, '')
  return text.startsWith('/private/tmp/') ? text.slice('/private'.length) : text
}

const readJson = async response => {
  const body = await response.text().catch(() => '')
  if (!body) return null
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

const refuse = message => {
  throw new Error(message)
}

/**
 * Wrap an async task so concurrent callers share one run. Cleanup is asked for twice (the `finally`
 * path and a signal handler) but one run owns one workspace and must archive it once.
 */
export function singleFlight(task) {
  let pending = null
  return () => (pending ??= task())
}

// The run's own name and folder must both carry the same date and the same random run suffix, and
// the folder must be the disposable one under /tmp — a project anywhere else is the person's, not
// ours. The suffix is what makes the pair unique even when two runs start in the same second.
function assertOwnStamp(name, dir) {
  const named = namePattern.exec(String(name ?? ''))
  if (!named) refuse(`refusing to archive: "${name}" is not this run's project name (orca-smoke-<date>-<run>)`)
  const folded = dirPattern.exec(normalizePath(dir))
  if (!folded) refuse(`refusing to archive: "${dir}" is not a /tmp/alma-smoke folder`)
  if (named[1] !== folded[1] || named[2] !== folded[2]) {
    refuse(`refusing to archive: name ${name} and folder ${dir} belong to different runs`)
  }
  return { stamp: named[1], run: named[2] }
}

/**
 * The identity of one run: a readable UTC date plus a random run suffix. Two calls in the same
 * second produce different names and folders, so the fallback lookup can only ever find its own row.
 */
export function smokeWorkspaceIdentity(now = new Date(), random = () => randomBytes(4).toString('hex')) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
  if (!/^\d{8}T\d{6}$/.test(stamp)) refuse(`refusing to build an identity from ${String(now)}`)
  const run = String(random()).toLowerCase()
  if (!/^[0-9a-f]{8}$/.test(run)) refuse(`refusing to build an identity from run suffix ${JSON.stringify(run)}`)
  const tag = `${stamp}-${run}`
  return { stamp, run, tag, name: `orca-smoke-${tag}`, dir: `/tmp/alma-smoke-${tag}` }
}

const workspaceUrl = (baseUrl, id) => `${String(baseUrl).replace(/\/+$/, '')}/api/workspaces/${encodeURIComponent(id)}`

/**
 * Read-only: the workspace this run created, found by its exact name and /tmp folder.
 * Returns null when Alma holds no such row, and refuses when the pair names more than one row.
 */
export async function findSmokeWorkspace({ baseUrl, name, dir, fetchImpl = fetch }) {
  assertOwnStamp(name, dir)
  const url = `${String(baseUrl).replace(/\/+$/, '')}/api/workspaces?includeArchived=true&includeHiddenTemporary=true&includeWorktrees=true`
  const response = await fetchImpl(url)
  if (!response.ok) refuse(`could not list Alma workspaces (HTTP ${response.status})`)
  const rows = await readJson(response)
  if (!Array.isArray(rows)) refuse('Alma returned a workspace list that is not an array')
  const wanted = normalizePath(dir)
  const matches = rows.filter(row => row && row.name === name && normalizePath(row.path) === wanted)
  if (matches.length > 1) refuse(`refusing to pick a workspace: ${matches.length} rows are named ${name} in ${dir}`)
  const row = matches[0]
  if (!row) return null
  if (!idPattern.test(String(row.id ?? ''))) refuse(`the workspace named ${name} has an unusable id`)
  return row
}

/**
 * Archive the one workspace this run created. Returns a record for the run's report; throws (with
 * nothing written) when the row does not match this run, and throws after the PUT when Alma did not
 * store the timestamp. Already archived is a success: the PUT is not repeated.
 */
export async function archiveSmokeWorkspace({ baseUrl, id, name, dir, fetchImpl = fetch, now = () => new Date() }) {
  assertOwnStamp(name, dir)
  if (!idPattern.test(String(id ?? ''))) refuse(`refusing to archive: "${id}" is not a workspace id`)

  const url = workspaceUrl(baseUrl, id)
  const before = await fetchImpl(url)
  const row = await readJson(before)
  if (!before.ok) refuse(`could not read workspace ${id} (HTTP ${before.status})`)
  if (!row || row.id !== id) refuse(`refusing to archive: Alma returned ${JSON.stringify(row?.id ?? null)} for ${id}`)
  if (row.name !== name) refuse(`refusing to archive ${id}: name is ${JSON.stringify(row.name)}, not ${JSON.stringify(name)}`)
  if (normalizePath(row.path) !== normalizePath(dir)) refuse(`refusing to archive ${id}: path is ${JSON.stringify(row.path)}, not ${JSON.stringify(dir)}`)

  const record = { workspaceId: id, name: row.name, path: row.path, archivedAt: null, alreadyArchived: false, verified: false }
  if (row.archivedAt) {
    record.archivedAt = row.archivedAt
    record.alreadyArchived = true
    record.verified = Number.isFinite(Date.parse(row.archivedAt))
    return record
  }

  const moment = now()
  const archivedAt = moment.toISOString()
  if (!Number.isFinite(Date.parse(archivedAt))) refuse('refusing to archive: the cleanup timestamp is not a date')
  const response = await fetchImpl(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ archivedAt })
  })
  const stored = await readJson(response)
  if (!response.ok) refuse(`archiving ${id} failed (HTTP ${response.status}${stored?.error ? `: ${stored.error}` : ''})`)

  // Read the row back: an accepted PUT that stored nothing would still leave the project listed.
  const after = await fetchImpl(url)
  const updated = await readJson(after)
  if (!after.ok || !updated) refuse(`archiving ${id} could not be read back (HTTP ${after.status})`)
  const landed = updated.archivedAt
  if (!landed || !Number.isFinite(Date.parse(landed))) refuse(`archiving ${id} was accepted but archivedAt is ${JSON.stringify(landed ?? null)}`)
  if (Math.abs(Date.parse(landed) - Date.parse(archivedAt)) > 60_000) {
    refuse(`archiving ${id} stored archivedAt ${JSON.stringify(landed)}, not ${JSON.stringify(archivedAt)}`)
  }
  record.archivedAt = landed
  record.verified = true
  return record
}

/**
 * Clean up after one run: archive the row for its identity, finding it by the run's own unique name
 * and folder when the run never got to record an id (a lost create response). Returns null when Alma
 * holds no such row, so a run that stopped before creating anything reports that plainly. Retries
 * only the read: a row can appear a moment after the create was sent.
 */
export async function archiveRunWorkspace({
  baseUrl, id = null, name, dir, attempts = 3, retryMs = 500, fetchImpl = fetch, now = () => new Date(),
  wait = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  assertOwnStamp(name, dir)
  let workspaceId = id
  for (let attempt = 0; !workspaceId && attempt < attempts; attempt++) {
    const found = await findSmokeWorkspace({ baseUrl, name, dir, fetchImpl })
    if (found) workspaceId = found.id
    else if (attempt < attempts - 1) await wait(retryMs)
  }
  if (!workspaceId) return null
  return archiveSmokeWorkspace({ baseUrl, id: workspaceId, name, dir, fetchImpl, now })
}
