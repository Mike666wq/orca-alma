#!/usr/bin/env node
// UI smoke for the Alma chat panel: the panel's real files in headless Chrome (isolated profile, no
// window), every `plugin.request` served by the real `src/worker.ts` against a real Alma.
//
// Steps: online → disposable project through the dialog (folder under /tmp) → pick a model → send a
// prompt that needs no tools or files, wait for the reply, compare the model Alma reports with the one
// requested (a fallback is reported) → follow-up in the same thread → the thread's run supervision,
// read-only and empty for a no-tool thread → first send of a new thread made
// to fail (draft and thread kept), retry into that thread → an older page through the `before` cursor
// → the recycle bin opened read-only and compared with Alma → Alma's address taken away and restored → stop a running generation (its reply must already be
// drawn from streamed deltas before it ends) → the task-graph tab on a disposable plan, with every
// write entry visible but nothing written → hostile HTML in a message → reload and find the draft
// again. Any request refused for carrying `undefined` fails the run.
//
// Run from the plugin directory (needs a running Alma, and Playwright somewhere on disk):
//   node src/smoke/run.mjs
// Environment: ALMA_SMOKE_DEPS   node_modules holding playwright (default /tmp/alma-orca-ui-deps/node_modules)
//              ALMA_SMOKE_CHROME Chrome executable (default /Applications/Google Chrome.app/Contents/MacOS/Google Chrome)
//              ALMA_SMOKE_MODEL Exact Alma model key for the first conversation (defaults to GPT-6-Luna)
//              ALMA_SMOKE_BASE   Alma API (default http://127.0.0.1:23001)
//              ALMA_SMOKE_SHOTS  screenshots (default /tmp/alma-orca-ui-shots)
// Whatever happens, the run archives the one project it created in `finally` — the row stays in Alma
// (archivedAt only, reversible) and its /tmp folder is left alone. The archive is refused unless this
// run's id, `orca-smoke-<date>-<run>` name and matching `/tmp/alma-smoke-<date>-<run>` folder all
// match the row Alma returns, so a failed run can never archive a real project. The `<run>` suffix is
// random, so two runs started in the same second still own different rows. See `./workspace.mjs`.
// Not a dependency of the plugin; nothing in src/smoke is loaded by the panel or the worker.
import { createRequire } from 'node:module'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startSmokeServer } from './server.mjs'
import { archiveRunWorkspace, singleFlight, smokeWorkspaceIdentity } from './workspace.mjs'

const deps = process.env.ALMA_SMOKE_DEPS || '/tmp/alma-orca-ui-deps/node_modules'
const chrome = process.env.ALMA_SMOKE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const smokeModel = process.env.ALMA_SMOKE_MODEL || 'magpie:mint/codex/gpt-6-luna'
const baseUrl = process.env.ALMA_SMOKE_BASE || 'http://127.0.0.1:23001'
const shotsDir = process.env.ALMA_SMOKE_SHOTS || '/tmp/alma-orca-ui-shots'
const pluginDir = fileURLToPath(new URL('../..', import.meta.url))
// A readable date plus a random per-run suffix: unique even when two runs start in the same second.
const { tag, name: projectName, dir: projectDir } = smokeWorkspaceIdentity()
const noTools = 'Do not use any tools, and do not read or write any files.'
const prompts = {
  first: `Reply with exactly the text ORCA-SMOKE-OK-1 and nothing else. ${noTools}`,
  second: `Reply with exactly the text ORCA-SMOKE-OK-2 and nothing else. ${noTools}`,
  retry: `Reply with exactly the text ORCA-SMOKE-OK-3 and nothing else. ${noTools}`,
  stop: `Write the numbers 1 to 400 in words, one per line, in English. ${noTools}`
}
const hostile = [
  '<img src=x onerror="window.__xss=1">',
  '',
  '<script>window.__xss=2</script>',
  '',
  '[bad](javascript:alert(1)) [good](https://example.com/ok) **bold** `code`',
  '',
  '<b onclick="window.__xss=3">raw</b> <iframe src="https://example.com"></iframe> <svg onload="window.__xss=4"></svg>',
  '<a href="javascript:window.__xss=5">link</a> <a href="javascript:window.__xss=6" onclick="x">link2</a> <marquee>marquee</marquee>'
].join('\n')

const require = createRequire(import.meta.url)
const { chromium } = require(join(deps, 'playwright'))

const report = {
  projectName, projectDir, projectId: null, threads: {}, requestedModel: null, sends: [], fallbacks: [],
  board: null,
  replies: {}, toolParts: 0, steps: [], pageErrors: [], consoleErrors: [], httpErrors: [], refusals: 0, nonJsonPosts: 0,
  cleanup: null
}
// Whether this run got as far as asking the panel to create its project; only then can a row exist.
let createAttempted = false
const assert = (condition, message) => { if (!condition) throw new Error(message) }
const step = async (name, fn, { soft = false } = {}) => {
  const started = Date.now()
  const first = (await state()).requests.length
  try {
    const detail = await fn()
    // Which requests in this step were answered by the harness instead of Alma, for the final report.
    const injected = (await state()).requests.slice(first).filter(entry => entry.injected).map(entry => entry.name)
    report.steps.push({ name, ok: true, ms: Date.now() - started, injected, detail })
    console.log(`ok    ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}${injected.length ? `  [injected: ${[...new Set(injected)].join(', ')}]` : ''}`)
    return detail
  } catch (error) {
    report.steps.push({ name, ok: false, ms: Date.now() - started, error: error.message })
    console.log(`${soft ? 'WARN' : 'FAIL'}  ${name} — ${error.message}`)
    if (soft) return undefined
    throw error
  }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const sameKeys = (object, keys) => JSON.stringify(Object.keys(object).sort()) === JSON.stringify([...keys].sort())
// The panel's own compact token form, so the check compares what is drawn with what Alma answered.
const fmt = value => value >= 1e9
  ? `${(value / 1e9).toFixed(value >= 10e9 ? 0 : 1)}B`
  : value >= 1e6
    ? `${(value / 1e6).toFixed(value >= 10e6 ? 0 : 1)}M`
    : value >= 1000 ? `${Math.round(value / 1000)}K` : String(value)

await mkdir(shotsDir, { recursive: true })
const smoke = await startSmokeServer({ pluginDir, baseUrl })
const { origin } = smoke
const control = async (path, body = {}) => (await fetch(`${origin}/__smoke/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const state = async () => control('state')
const dump = async () => control('storage-dump')
const mark = async () => (await state()).requests.at(-1)?.id || 0
const since = async (name, id) => (await state()).requests.filter(entry => entry.name === name && entry.id > id)
// The harness records an entry when a request starts, so a step waits for the answer, not the entry.
const settled = async (name, id) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = (await since(name, id))[0]
    if (found && found.ok !== undefined) return found
    await sleep(100)
  }
  return undefined
}

const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
page.on('pageerror', error => report.pageErrors.push(error.message))
// Chrome asks for /favicon.ico, which the allowlisted host does not serve; that one 404 is not the panel's.
page.on('console', message => { if (message.type() === 'error' && !/favicon\.ico/.test(message.location().url)) report.consoleErrors.push(message.text()) })
page.on('response', response => { if (response.status() >= 400 && !/favicon\.ico/.test(response.url())) report.httpErrors.push(`${response.status()} ${new URL(response.url()).pathname}`) })
const shot = name => page.screenshot({ path: join(shotsDir, `${name}.png`) })
const text = selector => page.locator(selector).innerText()
const waitText = (selector, expected, timeout = 20000) =>
  page.waitForFunction(([selector, expected]) => (document.querySelector(selector)?.textContent || '').includes(expected), [selector, expected], { timeout })
const waitOnline = () => waitText('#connection', '已连接')
const waitRunning = () => page.waitForFunction(() => document.querySelector('#run-label')?.textContent === '运行中', null, { timeout: 15000 })
const waitIdle = (timeout = 300000) =>
  page.waitForFunction(() => { const label = document.querySelector('#run-label')?.textContent; return !!label && label !== '运行中' && label !== '连接中' }, null, { timeout })
const waitAssistants = (count, timeout = 60000) =>
  page.waitForFunction(count => document.querySelectorAll('article.message.assistant').length >= count, count, { timeout })
const lastAssistant = () => page.locator('article.message.assistant').last().innerText()
// Idle can arrive a beat before the last streamed delta reaches the transcript, so a step that
// asserts on reply text waits for that text rather than sleeping a fixed time.
const waitReply = (marker, timeout = 60000) => page.waitForFunction(marker => {
  const articles = document.querySelectorAll('article.message.assistant')
  return ((articles[articles.length - 1]?.innerText) || '').includes(marker)
}, marker, { timeout })
const send = async prompt => {
  await page.fill('#draft', prompt)
  await page.waitForFunction(() => !document.querySelector('#send').disabled, null, { timeout: 15000 })
  await page.click('#send')
}
const sendRecord = async (entry, expectedThread, extraKeys = []) => {
  assert(entry?.ok, `alma.send did not succeed: ${entry?.error}`)
  assert(entry.input.threadId === expectedThread, `sent to ${entry.input.threadId}, expected ${expectedThread}`)
  assert(sameKeys(entry.input, ['threadId', 'prompt', 'model', ...extraKeys]), `alma.send input keys ${Object.keys(entry.input)}`)
  const record = { threadId: entry.input.threadId, requested: entry.input.model, accepted: entry.result.model, steered: entry.result.steered, ms: entry.ms }
  report.sends.push(record)
  if (record.requested !== record.accepted) report.fallbacks.push(record)
  return record
}

// Archive the one workspace this run created, whatever happened above. Only this run's own row can
// qualify: the id is recorded the moment Alma creates it, and both this run's unique name and its
// /tmp folder are checked against the row Alma returns before the PUT. Nothing is deleted.
const archiveThisRun = async () => {
  const started = Date.now()
  try {
    if (!report.projectId && !createAttempted) {
      report.cleanup = { ok: true, archived: false, reason: 'no workspace was created' }
      console.log('cleanup: no workspace was created')
      return
    }
    // Without an id (the create step threw before recording one) the row is found by this run's own
    // unique name and folder — a read, never a write, and only for the row that matches both.
    const record = await archiveRunWorkspace({ baseUrl, id: report.projectId, name: projectName, dir: projectDir })
    if (!record) {
      report.cleanup = { ok: true, archived: false, reason: 'no workspace was created' }
      console.log('cleanup: no workspace was created')
      return
    }
    report.projectId = record.workspaceId
    report.cleanup = { ok: true, archived: true, ms: Date.now() - started, ...record }
    console.log(`cleanup: archived ${projectName} (${report.projectId})${record.alreadyArchived ? ' — already archived' : ''}${record.verified ? ' — read back' : ''}`)
  } catch (error) {
    report.cleanup = { ok: false, archived: false, ms: Date.now() - started, error: error.message }
    console.log(`FAIL  cleanup — ${error.message}`)
  }
}

// Single-flight: `finally` and a signal can both ask for cleanup, but one run owns one workspace and
// must archive it exactly once. Both await the same promise, so a second request never starts a
// second PUT (and a signal arriving mid-cleanup cannot race it).
const cleanupWorkspace = singleFlight(archiveThisRun)

// A run stopped by hand is still a run that created a project, so Ctrl-C archives it before exiting
// rather than leaving a row behind. `cleanupWorkspace` is single-flight, so the handler and the
// `finally` path share one archive call however they interleave.
let stopping = false
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => {
    if (stopping) return
    stopping = true
    void cleanupWorkspace().then(async () => {
      await browser.close().catch(() => {})
      await smoke.close().catch(() => {})
      process.exit(code)
    })
  })
}

try {
  await step('panel comes online through the real worker', async () => {
    await page.goto(origin)
    await waitOnline()
    const posts = (await state()).posts.map(post => post.event)
    assert(posts.includes('alma.catalog.changed'), 'no catalog posted')
    await shot('01-online')
    return `${(await text('#connection')).trim()}`
  })

  await step('extensions dialog reads both Alma catalogs', async () => {
    const before = await mark()
    await page.click('#open-extensions')
    const read = await settled('alma.extensions', before)
    assert(read?.ok, `alma.extensions failed: ${read?.error}`)
    const { plugins, promptApps } = read.result
    assert(plugins.available && promptApps.available, 'an Alma catalog was unavailable')
    const summary = `${plugins.items.length} 个插件 · ${promptApps.items.length} 个提示词应用`
    await waitText('#extensions-summary', summary)
    const rows = await page.locator('#extensions-dialog .extension-row').count()
    assert(rows === plugins.items.length + promptApps.items.length, `rendered ${rows} extension rows`)
    await page.click('#close-extensions')
    return summary
  })

  await step('Alma status renders the reported energy, fatigue and day or night', async () => {
    const before = await mark()
    await page.click('#open-vitals')
    const read = await settled('alma.vitals', before)
    assert(read?.ok && read.result.available, `alma.vitals was unavailable: ${read?.error}`)
    const { energy, fatigue, isNight, updated } = read.result
    assert(energy >= 0 && energy <= 10 && energy !== null, 'Alma did not report valid energy')
    assert(fatigue >= 0 && fatigue <= 100 && fatigue !== null, 'Alma did not report valid fatigue')
    assert(typeof isNight === 'boolean', 'Alma did not report day or night')
    await waitText('#vitals-list', `${energy} / 10`)
    await waitText('#vitals-list', `${fatigue} / 100`)
    await waitText('#vitals-list', isNight ? '夜间' : '白天')
    const rows = await page.locator('#vitals-list .vitals-row').count()
    assert(rows === (updated === null ? 4 : 5), `rendered ${rows} status rows`)
    await page.click('#close-vitals')
    return 'the panel matches the worker snapshot'
  })

  await step('a pushed bash approval offers 记住此命令，以后自动通过 without approving anything', async () => {
    // The approval is synthetic, broadcast only inside this host: no real pending request is read,
    // clicked or answered. The step never clicks the remember button either.
    const requestId = 'smoke-approval-remember'
    const command = '/usr/bin/touch smoke-remember.txt'
    const before = await mark()
    await control('event', {
      event: 'alma.approval.show',
      payload: {
        requestId, threadId: 'smoke-thread', source: 'bash', title: 'Allow Bash Command?',
        message: `Execute command: ${command}`, confirmLabel: 'Allow', cancelLabel: 'Deny',
        type: 'warning', tool: command, rememberCommand: command
      }
    })
    await page.waitForSelector(`[data-request-id="${requestId}"] .approval-remember`, { timeout: 5000 })
    const label = (await text(`[data-request-id="${requestId}"] .approval-remember`)).trim()
    assert(label === '记住此命令，以后自动通过', `unexpected remember label ${JSON.stringify(label)}`)
    const alwaysLabel = (await text(`[data-request-id="${requestId}"] .approval-always`)).trim()
    assert(alwaysLabel === '本会话始终允许', `unexpected allow-always label ${JSON.stringify(alwaysLabel)}`)
    const scopeNote = (await text(`[data-request-id="${requestId}"] .approval-scope-note`)).trim()
    assert(scopeNote.includes('仅当前会话') && scopeNote.includes('跨会话'), `the scope note does not contrast the two choices ${JSON.stringify(scopeNote)}`)
    assert(await page.isVisible(`[data-request-id="${requestId}"] .approval-remember-allow`), 'the remember-and-allow action is not visible')
    const touched = (await state()).requests.filter(entry => entry.id > before &&
      (entry.name === 'alma.approval.respond' || entry.name === 'alma.approval.rule.remember'))
    assert(!touched.length, `the pushed approval was touched: ${JSON.stringify(touched)}`)
    await control('event', { event: 'alma.approval.resolved', payload: { requestId, approved: false, action: 'deny' } })
    await page.waitForFunction(id => !document.querySelector(`[data-request-id="${CSS.escape(id)}"]`), requestId, { timeout: 5000 })
    return 'visible and untouched'
  })

  await step('disposable project created through the dialog, over HTTP', async () => {
    await page.click('#new-project')
    await page.fill('#edit-name', projectName)
    await page.fill('#edit-path', projectDir)
    const id = await mark()
    createAttempted = true
    await page.click('#apply-edit')
    await waitText('#project-name', projectName)
    await page.waitForSelector('#edit-dialog', { state: 'hidden' })
    const created = (await since('alma.project.create', id))[0]
    assert(created?.ok, `alma.project.create failed: ${created?.error}`)
    // Record the id the moment Alma created it: the `finally` cleanup may only archive this row.
    report.projectId = typeof created.result?.id === 'string' ? created.result.id : null
    assert(report.projectId, `alma.project.create returned no id: ${JSON.stringify(created.result)}`)
    assert(created.result.name === projectName && created.result.path === projectDir, `created ${JSON.stringify(created.result)}`)
    assert(sameKeys(created.input, ['name', 'path']), `alma.project.create input keys ${Object.keys(created.input)}`)
    assert((await stat(projectDir)).isDirectory(), 'folder not created')
    return { id: report.projectId, path: projectDir }
  })

  await step('a model is picked for the new chat', async () => {
    await page.click('#choose-model')
    await page.waitForSelector('#models .model-option')
    await page.fill('#model-search', smokeModel)
    const options = page.locator('#models .model-option')
    assert(await options.count() === 1, `expected one picker result for ${smokeModel}`)
    await options.click()
    report.requestedModel = (await text('#model-label')).trim()
    return report.requestedModel
  })

  let mainId
  await step('first send: thread scoped to the project, model sent, reply arrives, actual model read back', async () => {
    const id = await mark()
    await send(prompts.first)
    await waitRunning()
    await waitIdle()
    const created = (await since('alma.thread.create', id))[0]
    assert(created?.ok, `alma.thread.create failed: ${created?.error}`)
    assert(created.input.workspaceId === report.projectId, `thread created in ${created.input.workspaceId}, expected ${report.projectId}`)
    assert(created.result.workspaceId === report.projectId, `thread landed in ${created.result.workspaceId}`)
    assert(created.input.model === smokeModel, `picker sent ${created.input.model}, expected ${smokeModel}`)
    assert(created.input.model === created.result.model, `thread model ${created.result.model} vs requested ${created.input.model}`)
    mainId = created.result.id
    report.threads.main = mainId
    const record = await sendRecord((await since('alma.send', id))[0], mainId)
    assert(record.requested === created.input.model, `send used ${record.requested}, thread created with ${created.input.model}`)
    const state = await page.locator('#run-label').textContent()
    assert(state !== '执行失败', `Alma run failed for ${record.requested}: ${await text('#feedback')}`)
    await waitAssistants(1)
    await waitReply('ORCA-SMOKE-OK-1')
    report.replies.first = (await lastAssistant()).trim().slice(0, 200)
    assert(report.replies.first.includes('ORCA-SMOKE-OK-1'), `reply was ${JSON.stringify(report.replies.first)}`)
    await shot('02-first-reply')
    return { threadId: mainId, ...record, reply: report.replies.first.slice(0, 60) }
  })

  await step('follow-up send in the same thread keeps the model', async () => {
    const id = await mark()
    await send(prompts.second)
    await waitRunning()
    await waitIdle()
    await waitAssistants(2)
    await waitReply('ORCA-SMOKE-OK-2')
    await sleep(300)
    const record = await sendRecord((await since('alma.send', id))[0], mainId)
    assert((await since('alma.thread.create', id)).length === 0, 'a follow-up created a new thread')
    assert(record.requested === report.requestedModel || record.requested === report.sends[0].requested, `follow-up model ${record.requested}`)
    report.replies.second = (await lastAssistant()).trim().slice(0, 200)
    assert(report.replies.second.includes('ORCA-SMOKE-OK-2'), `reply was ${JSON.stringify(report.replies.second)}`)
    await shot('03-follow-up')
    return record
  })

  await step('run supervision reads the thread activity read-only', async () => {
    const activity = await page.evaluate(id => window.orca.plugin.request('alma.thread.activity', { threadId: id }), mainId)
    assert(activity?.threadId === mainId, `activity thread ${activity?.threadId}`)
    assert(activity.busy === false, `activity still busy: ${activity.busy}`)
    assert(activity.diff && Number.isFinite(activity.diff.filesChanged), 'the diff summary is missing')
    assert(Array.isArray(activity.files) && Array.isArray(activity.subagents) && Array.isArray(activity.missions), 'activity lists missing')
    assert(activity.files.length === 0 && activity.subagents.length === 0, `a no-tool thread reported files/subagents ${activity.files.length}/${activity.subagents.length}`)
    // Nothing to supervise on a clean thread: the chip clears on the next reconcile or poll, so wait
    // for it rather than racing the four-second beat.
    const chipCleared = await page.waitForFunction(() => document.querySelector('#activity-usage')?.hidden === true,
      null, { timeout: 10000 }).then(() => true, () => false)
    assert(chipCleared, 'the activity chip appeared with nothing to supervise')
    return { state: activity.state, files: activity.files.length, missions: activity.missions.length }
  })

  await step('narrow sidebar (400px): composer, model label and picker stay usable', async () => {
    await page.setViewportSize({ width: 400, height: 860 })
    await sleep(300)
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      explorerHidden: getComputedStyle(document.querySelector('#explorer')).visibility === 'hidden',
      menuHidden: getComputedStyle(document.querySelector('#show-explorer')).display !== 'none'
    }))
    assert(layout.overflow <= 0, `horizontal overflow of ${layout.overflow}px at 400px`)
    assert(layout.explorerHidden && layout.menuHidden, `narrow layout ${JSON.stringify(layout)}`)
    assert(await page.locator('#draft').isVisible() && await page.locator('#send').isVisible() && await page.locator('#choose-model').isVisible(), 'composer not visible at 400px')
    const label = (await text('#model-label')).trim()
    assert(label === report.requestedModel, `model label ${label} at 400px`)
    await shot('03b-narrow-composer')
    await page.click('#choose-model')
    await page.waitForSelector('#models .model-option', { state: 'visible' })
    const options = page.locator('#models .model-option')
    const pressed = await options.evaluateAll(items => items.filter(item => item.getAttribute('aria-pressed') === 'true').map(item => item.textContent.trim()))
    assert(pressed.length === 1 && pressed[0].includes(report.requestedModel), `picked option ${JSON.stringify(pressed)}`)
    const picker = await page.locator('#model-picker').boundingBox()
    assert(picker && picker.x >= 0 && picker.x + picker.width <= 400, `picker box ${JSON.stringify(picker)}`)
    await shot('03c-narrow-picker')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#model-picker', { state: 'hidden' })
    await page.setViewportSize({ width: 1280, height: 860 })
    return { ...layout, label, options: await options.count(), pickerWidth: Math.round(picker.width) }
  })

  await step('attachment sent from a local path reaches Alma and draws back from the gallery', async () => {
    const imagePath = join(projectDir, 'orca-smoke.png')
    // 96×64, three colour bands: small enough to inline, large enough to see in the screenshot.
    await writeFile(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAAAd0lEQVR42u3QMQ0AIAwAsKmbCJQgAjnI4UYHDnYuHE2qoHFyUAgFggQJEiRIkCBBCBIkSJAgQYIEIUiQIEGfBOVeFAQJEiRIkCBBggQhSJAgQYIECRKEIEGC2oLGvBQECRIkSJAgQYIEIUiQIEGCBAkShCBBgro8idDJbEw9vw4AAAAASUVORK5CYII=', 'base64'))
    await page.click('#new-chat')
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === '新对话')
    await page.click('#attach')
    await page.fill('#attach-path', imagePath)
    const inspect = await mark()
    await shot('04a-attach-form')
    await page.click('#attach-add')
    await page.waitForSelector('.attachment-chip')
    assert(await page.textContent('.attachment-name') === 'orca-smoke.png', 'chip label does not name the file')
    const inspected = (await since('alma.attachment.inspect', inspect))[0]
    assert(inspected?.ok && inspected.result.attachments?.[0]?.kind === 'image', `inspect ${JSON.stringify(inspected?.result)}`)
    // A short tool-free prompt keeps the turn cheap: the point is the image reaching Alma, not a reply.
    const prompt = `这张图是什么颜色？只回答颜色。${noTools}`
    const id = await mark()
    await page.fill('#draft', prompt)
    await page.click('#send')
    await waitRunning()
    const sent = (await since('alma.send', id))[0]
    assert(sent?.ok, `alma.send failed: ${sent?.error}`)
    assert(sent.input.attachments?.length === 1 && sent.input.attachments[0] === imagePath, `send attachments ${JSON.stringify(sent.input.attachments)}`)
    assert(sent.input.prompt === prompt, `send prompt ${JSON.stringify(sent.input.prompt)}`)
    await waitIdle()
    // The sent turn now holds the image; the panel draws it from the worker's data: URL, not a URL.
    const image = await page.waitForFunction(() => {
      const node = [...document.querySelectorAll('article.message img.attachment-image')].at(-1)
      return node && node.src.startsWith('data:image/') ? node.src.slice(0, 22) : null
    }, null, { timeout: 30000 }).then(value => value.jsonValue(), () => null)
    assert(image?.startsWith('data:image/'), `the sent image did not draw from a data: URL (${image})`)
    const fromGallery = (await state()).requests.some(entry => entry.name === 'alma.attachment.image' && entry.ok && entry.result?.dataUrl?.startsWith('data:image/'))
    assert(fromGallery, 'the worker never returned gallery image bytes')
    await shot('04b-attachment')
    return { path: imagePath, mediaType: inspected.result.attachments[0].mediaType, image: image.slice(0, 16) }
  })

  await step('project card and run configuration round-trip through Alma', async () => {
    const id = await mark()
    await page.click('#project-info')
    await page.waitForFunction(() => document.querySelector('#project-dialog')?.open, null, { timeout: 10000 })
    await page.waitForFunction(name => document.querySelector('#project-title')?.textContent === name, projectName, { timeout: 15000 })
    // The title is set from the catalog before the read lands; the fields are only trustworthy once
    // the info call has answered and the loading line is gone.
    const info = await settled('alma.project.info', id)
    await page.waitForFunction(() => document.querySelector('#project-loading')?.hidden === true, null, { timeout: 15000 })
    assert(info?.ok, `alma.project.info failed: ${info?.error}`)
    assert(info.input.workspaceId === report.projectId, `info asked for ${info.input.workspaceId}`)
    // Write a card: the dialog PUTs it, Alma stores it, and a fresh read returns the same text.
    await page.fill('#card-brief', 'Orca 冒烟项目')
    await page.fill('#card-focus', '验证项目卡片读写')
    await page.fill('#resume-uri', 'alma://skill/dev')
    await page.fill('#resume-label', 'dev')
    await page.click('#resume-add')
    const saved = await mark()
    await page.click('#project-save')
    await page.waitForFunction(() => document.querySelector('#card-stamp')?.textContent.startsWith('上次更新'), null, { timeout: 15000 })
    const cardSave = await settled('alma.project.card.save', saved)
    assert(cardSave?.ok, `alma.project.card.save failed: ${cardSave?.error}`)
    assert(cardSave.result.card?.brief === 'Orca 冒烟项目' && cardSave.result.card?.resume?.[0]?.uri === 'alma://skill/dev', `saved card ${JSON.stringify(cardSave.result.card)}`)
    // The run configuration: a preferred agent and a boundary, read back from the same reply.
    await page.click('#tab-config')
    await page.fill('#config-agents', 'Claude Code')
    await page.fill('#config-tools', 'Bash, Read')
    const configured = await mark()
    await page.click('#project-save')
    const configSave = await settled('alma.project.config.save', configured)
    assert(configSave?.ok, `alma.project.config.save failed: ${configSave?.error}`)
    assert(configSave.result.config?.preferredAgents?.[0] === 'Claude Code', `saved agents ${JSON.stringify(configSave.result.config?.preferredAgents)}`)
    assert(configSave.result.config?.restricted?.tools?.join(',') === 'Bash,Read', `saved boundary ${JSON.stringify(configSave.result.config?.restricted)}`)
    // The agent tab reads Alma's own runtime; this machine has at least one coding CLI.
    const agentsMark = await mark()
    await page.click('#tab-agents')
    await page.waitForFunction(() => (document.querySelector('#agent-stats')?.textContent || '').length > 0, null, { timeout: 15000 })
    const agents = await settled('alma.agents', agentsMark)
    assert(agents?.ok, `alma.agents failed: ${agents?.error}`)
    assert(agents.result.clis.length > 0 && agents.result.profiles.length >= 0, `agents ${JSON.stringify(agents.result).slice(0, 200)}`)
    await shot('05a-project-card')
    await page.click('#tab-agents')
    await shot('05b-project-agents')
    // The task-graph tab on a disposable plan created through Alma's own HTTP route: the write
    // controls must be visible, but this run presses none of them. Only the read leaves the panel,
    // and the plan is deleted again in the same step so the run's folder carries nothing onward.
    const planDoc = {
      title: 'Orca smoke plan',
      goal: '验证任务图在真实项目上只读展示写入入口',
      tasks: [{
        id: 'T1', title: '冒烟任务', blocks: [
          { id: 'B1', type: 'implementation', title: '实现冒烟', instructions: 'Do the disposable smoke work.' },
          { id: 'B2', type: 'review', title: '评审冒烟', instructions: 'Review the disposable smoke work.', deps: ['B1'] }
        ]
      }]
    }
    const created = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: projectDir, plan: planDoc })
    })
    assert(created.ok, `creating the disposable plan failed: ${created.status} ${await created.text()}`)
    const planMark = await mark()
    await page.click('#tab-plan')
    await page.waitForFunction(() => document.querySelectorAll('#plan-list .plan-block').length > 0, null, { timeout: 15000 })
    const plan = await settled('alma.plan', planMark)
    assert(plan?.ok, `alma.plan failed: ${plan?.error}`)
    assert(plan.input.workspaceId === report.projectId, `plan asked for ${plan.input.workspaceId}`)
    assert(await page.locator('#project-save').isHidden(), '保存 is still offered on the plan tab')
    // Every write entry is on screen; none of them is pressed.
    assert(await page.locator('#plan-claim').isVisible(), '领取下一步 is not offered on a real plan')
    assert(await page.locator('#plan-actions').isVisible(), 'reset/archive are not offered on a real plan')
    assert(await page.locator('.plan-block-actions button').count() > 0, 'no block write was offered on a real plan')
    const workspace = await (await fetch(`${baseUrl}/api/workspaces/${report.projectId}`)).json()
    const planNow = await (await fetch(`${baseUrl}/api/plan?dir=${encodeURIComponent(workspace.path)}`)).json()
    assert(planNow.exists === true, `Alma did not create the plan: ${JSON.stringify(planNow).slice(0, 200)}`)
    assert(plan.result.exists === Boolean(planNow.exists), `plan exists ${plan.result.exists} vs Alma ${planNow.exists}`)
    assert(plan.result.tasks.length === (planNow.tasks || []).length, `plan tasks ${plan.result.tasks.length} vs Alma ${(planNow.tasks || []).length}`)
    assert(plan.result.progress.total === (planNow.progress?.total || 0), `plan total ${plan.result.progress.total} vs Alma ${planNow.progress?.total}`)
    assert(plan.result.progress.done === (planNow.progress?.done || 0), `plan done ${plan.result.progress.done} vs Alma ${planNow.progress?.done}`)
    assert(await page.locator('#panel-plan .plan-task').count() === plan.result.tasks.length, 'the plan rows differ from the worker reply')
    // Nothing in this step called a plan write: creating the plan was harness setup over HTTP.
    const planWrites = (await state()).requests.filter(entry => /^alma\.plan\.(claim|submit|review|blocked|resolve|reset|archive)$/.test(entry.name))
    assert(planWrites.length === 0, `the panel wrote a plan: ${planWrites.map(entry => entry.name).join(', ')}`)
    await shot('05c-project-plan')
    // Remove the fixture again: this is cleanup of the run's own disposable workspace, not a panel write.
    const removed = await fetch(`${baseUrl}/api/plan?dir=${encodeURIComponent(workspace.path)}`, { method: 'DELETE' })
    assert(removed.ok, `deleting the disposable plan failed: ${removed.status} ${await removed.text()}`)
    await page.click('#close-project')
    await page.waitForFunction(() => !document.querySelector('#project-dialog')?.open, null, { timeout: 10000 })
    // The card really landed in Alma: the same row the CLI and Alma's window read.
    const stored = await (await fetch(`${baseUrl}/api/workspaces/${report.projectId}/project-card`)).json()
    assert(stored.card?.brief === 'Orca 冒烟项目' && stored.card?.focus === '验证项目卡片读写', `Alma stored ${JSON.stringify(stored.card)}`)
    assert(stored.config?.preferredAgents?.[0] === 'Claude Code' && stored.config?.restricted?.tools?.includes('Read'), `Alma stored ${JSON.stringify(stored.config)}`)
    return {
      card: stored.card.brief, focus: stored.card.focus, resume: stored.card.resume.length,
      agents: stored.config.preferredAgents, boundary: stored.config.restricted.tools,
      clis: agents.result.clis.map(cli => `${cli.name}${cli.installed ? '' : ' (missing)'}`),
      plan: { tasks: plan.result.tasks.length, total: plan.result.progress.total, writes: planWrites.length, fixtureDeleted: removed.ok }
    }
  })

  await step('skill library lists Alma skills, reads a body, and a toggle round-trips', async () => {
    const listed = await mark()
    await page.click('#thread-actions')
    await page.click('#open-skills')
    await page.waitForFunction(() => document.querySelector('#skills-dialog')?.open, null, { timeout: 10000 })
    const list = await settled('alma.skills', listed)
    assert(list?.ok, `alma.skills failed: ${list?.error}`)
    assert(Array.isArray(list.result.skills) && list.result.skills.length > 0, `no skills in ${JSON.stringify(list.result).slice(0, 200)}`)
    await page.waitForFunction(() => document.querySelectorAll('.skill-row').length > 0, null, { timeout: 10000 })
    // The dialog groups rows by source, so the first drawn row need not be the first row Alma listed.
    const firstName = (await page.locator('.skill-row .skill-name').first().innerText()).trim()
    const target = list.result.skills.find(skill => skill.name === firstName)
    assert(target, `the first drawn row is not in the list: ${firstName}`)
    const before = target.enabled
    const restore = async () => {
      await fetch(`${baseUrl}/api/skills/${encodeURIComponent(target.id)}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: before })
      }).catch(() => undefined)
    }
    try {
      // Flip the first row's switch: the panel PUTs `enabled`, and Alma's own endpoint agrees.
      const toggleMark = await mark()
      await page.locator('.skill-row').first().locator('input[type=checkbox]').evaluate(input => {
        input.checked = !input.checked
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
      const toggled = await settled('alma.skill.toggle', toggleMark)
      assert(toggled?.ok, `alma.skill.toggle failed: ${toggled?.error}`)
      assert(toggled.result.enabled === !before, `toggle stored ${toggled.result.enabled}`)
      const stored = await (await fetch(`${baseUrl}/api/skills/${encodeURIComponent(target.id)}`)).json()
      assert(stored.enabled === !before, `Alma stored enabled=${stored.enabled}`)
      await shot('06a-skills')
      // The detail read is the only one that carries the body.
      const detailMark = await mark()
      await page.locator('.skill-row').first().locator('.skill-main').click()
      const detail = await settled('alma.skill', detailMark)
      assert(detail?.ok, `alma.skill failed: ${detail?.error}`)
      assert(detail.result.id === target.id && typeof detail.result.body === 'string', `detail ${JSON.stringify(detail.result).slice(0, 200)}`)
      await page.waitForFunction(() => (document.querySelector('#skill-body')?.textContent || '').length > 0, null, { timeout: 10000 })
      await shot('06b-skill-detail')
      await page.click('#skill-close')
      // Re-scanning the folders returns the same library, not a broken list.
      const refreshed = await mark()
      await page.click('#skills-refresh')
      const scan = await settled('alma.skills.refresh', refreshed)
      assert(scan?.ok && Array.isArray(scan.result), `alma.skills.refresh failed: ${scan?.error}`)
      assert(scan.result.length === list.result.skills.length, `rescan returned ${scan.result.length} of ${list.result.skills.length}`)
      await page.click('#close-skills')
      await page.waitForFunction(() => !document.querySelector('#skills-dialog')?.open, null, { timeout: 10000 })
      return { skills: list.result.skills.length, toggled: `${target.name} → ${toggled.result.enabled}`, body: detail.result.body.length }
    } finally {
      // Leave the library exactly as it was found, even if a check in between failed.
      await restore()
    }
  })

  await step('context meter matches Alma, and compaction answers nothing to compact', async () => {
    // The attachment step leaves its own thread selected, so the meter must describe whichever thread
    // is on screen — the same one the next send would use.
    const ctxMark = await mark()
    await page.click('#refresh')
    const ctx = await settled('alma.thread.context', ctxMark)
    assert(ctx?.ok, `alma.thread.context failed: ${ctx?.error}`)
    const threadId = ctx.input.threadId
    const thread = await (await fetch(`${baseUrl}/api/threads/${threadId}`)).json()
    assert(thread.workspaceId === report.projectId, `context thread ${threadId} is in ${thread.workspaceId}`)
    const usage = await (await fetch(`${baseUrl}/api/threads/${threadId}/context-usage?model=${encodeURIComponent(ctx.input.model)}`)).json()
    assert(ctx.result.totalTokens === usage.totalTokens && ctx.result.contextWindow === usage.contextWindow, `worker ${JSON.stringify(ctx.result)} vs Alma ${JSON.stringify(usage)}`)
    const percent = ctx.result.usagePercent >= 10 ? Math.round(ctx.result.usagePercent) : Math.round(ctx.result.usagePercent * 10) / 10
    const shown = `${percent}%`
    await page.waitForFunction(expected => document.querySelector('#context-percent')?.textContent === expected, shown, { timeout: 10000 })
    await page.click('#context-usage')
    await page.waitForFunction(() => !document.querySelector('#context-panel')?.hidden, null, { timeout: 5000 })
    const total = (await page.textContent('#context-total')).trim()
    assert(total === `${fmt(usage.totalTokens)} tokens`, `panel total ${total} vs ${usage.totalTokens}`)
    await shot('07a-context-panel')
    // A two-message thread has nothing to compact: Alma answers so, and nothing changes.
    const compactMark = await mark()
    await page.click('#compact-thread')
    const compacted = await settled('alma.thread.compact', compactMark)
    assert(compacted?.ok, `alma.thread.compact failed: ${compacted?.error}`)
    assert(compacted.result.code === 'nothing_to_compact' && compacted.result.compactedCount === 0, `compact ${JSON.stringify(compacted.result)}`)
    await page.waitForFunction(() => (document.querySelector('#feedback')?.textContent || '').includes('没有可压缩的内容'), null, { timeout: 5000 })
    const after = await (await fetch(`${baseUrl}/api/threads/${threadId}`)).json()
    assert(after.messages.length === thread.messages.length, `Alma now has ${after.messages.length} messages`)
    await shot('07b-context-compacted')
    return { percent: shown, tokens: usage.totalTokens, compact: compacted.result.code }
  })

  await step('usage dialog matches Alma for the period it asks, and the switch reads the next one', async () => {
    const usageMark = await mark()
    // The usage link lives in the rail's footer: on a desktop-width window the rail is already open,
    // and only a narrow one needs the menu button first.
    if (await page.locator('#show-explorer').isVisible()) await page.click('#show-explorer')
    await page.click('#open-usage')
    const asked = await settled('alma.usage', usageMark)
    assert(asked?.ok, `alma.usage failed: ${asked?.error}`)
    const period = asked.input.period
    assert(period === 'week', `the dialog opened on ${period}`)
    const alma = await (await fetch(`${baseUrl}/api/usage/stats?period=${period}`)).json()
    assert(asked.result.summary.totalTokens === alma.summary.totalTokens, `worker ${asked.result.summary.totalTokens} vs Alma ${alma.summary.totalTokens}`)
    assert(asked.result.summary.messages === alma.summary.messageCount, `worker messages ${asked.result.summary.messages} vs ${alma.summary.messageCount}`)
    assert(asked.result.days.length === alma.byDate.length, `worker days ${asked.result.days.length} vs Alma ${alma.byDate.length}`)
    await page.waitForFunction(expected => document.querySelector('#usage-tokens')?.textContent === expected, fmt(asked.result.summary.totalTokens), { timeout: 10000 })
    await shot('08a-usage-week')
    const yearMark = await mark()
    await page.click('#usage-dialog .usage-periods button[data-period="year"]')
    const year = await settled('alma.usage', yearMark)
    assert(year?.ok && year.input.period === 'year', `year switch ${JSON.stringify(year?.input)}`)
    const almaYear = await (await fetch(`${baseUrl}/api/usage/stats?period=year`)).json()
    assert(year.result.summary.cost === Number(almaYear.summary.totalCost.toFixed(2)) || Math.abs(year.result.summary.cost - almaYear.summary.totalCost) < 1e-6, `year cost ${year.result.summary.cost} vs ${almaYear.summary.totalCost}`)
    await page.waitForFunction(expected => document.querySelector('#usage-tokens')?.textContent === expected, fmt(year.result.summary.totalTokens), { timeout: 10000 })
    // A year is drawn by month, so its columns are months and the last one is the latest recorded month.
    const months = await page.locator('#usage-chart .usage-bar').count()
    const lastMonth = new Date(`${almaYear.byDate.at(-1).date}T00:00:00Z`).getUTCMonth() + 1
    assert(months === lastMonth, `the year chart drew ${months} of ${lastMonth} months`)
    assert((await page.textContent('#usage-chart-heading')) === '每月用量', 'the year chart is not labelled by month')
    await shot('08b-usage-year')
    await page.click('#close-usage')
    return { week: asked.result.summary.totalTokens, year: year.result.summary.totalTokens, models: asked.result.models.length }
  })

  await step('prompt library creates, inserts, edits and deletes a prompt through Alma', async () => {
    const name = `orca-smoke-${tag}`
    const editedName = `${name}-edited`
    const content = 'ORCA-PROMPT-OK\n第二行'
    const listAlma = async () => (await (await fetch(`${baseUrl}/api/prompts`)).json())
    const before = await listAlma()
    let id = ''
    try {
      // Start from an empty draft so the inserted template can be compared exactly.
      await page.fill('#draft', '')
      const listedMark = await mark()
      await page.click('#open-prompts')
      const listed = await settled('alma.prompts', listedMark)
      assert(listed?.ok, `alma.prompts failed: ${listed?.error}`)
      assert(listed.result.prompts.length === before.length, `the dialog lists ${listed.result.prompts.length} of ${before.length}`)
      // Create through the form; Alma stores exactly the two fields its own prompt screen posts.
      await page.click('#prompt-new')
      await page.fill('#prompt-name', name)
      await page.fill('#prompt-content', content)
      const savedMark = await mark()
      await page.click('#prompt-submit')
      const saved = await settled('alma.prompt.save', savedMark)
      assert(saved?.ok && saved.input.name === name && saved.input.content === content, `save ${JSON.stringify(saved?.input)}`)
      id = saved.result.id
      await page.waitForFunction(expected => [...document.querySelectorAll('#prompts-list .prompt-name')]
        .some(node => node.textContent === expected), name, { timeout: 10000 })
      const stored = (await listAlma()).find(prompt => prompt.id === id)
      assert(stored?.content === content, `Alma stored ${JSON.stringify(stored)}`)
      await shot('08c-prompt-library')
      // Inserting puts the template into the composer, then the draft goes back to empty.
      await page.locator('#prompts-list .prompt-row', { hasText: name }).locator('.prompt-main').click()
      await page.waitForFunction(() => !document.querySelector('#prompts-dialog')?.open, null, { timeout: 10000 })
      assert(await page.inputValue('#draft') === content, 'the row did not insert its text')
      await page.fill('#draft', '')
      // Edit through the row's form and confirm Alma kept the new name on the same id.
      await page.click('#open-prompts')
      await page.waitForFunction(expected => [...document.querySelectorAll('#prompts-list .prompt-name')]
        .some(node => node.textContent === expected), name, { timeout: 10000 })
      await page.locator('#prompts-list .prompt-row', { hasText: name }).locator('.prompt-edit').click()
      assert(await page.inputValue('#prompt-name') === name, 'the edit form did not fill with the row')
      await page.fill('#prompt-name', editedName)
      const editMark = await mark()
      await page.click('#prompt-submit')
      const edited = await settled('alma.prompt.save', editMark)
      assert(edited?.ok && edited.input.id === id, `edit ${JSON.stringify(edited?.input)}`)
      const renamed = (await listAlma()).find(prompt => prompt.id === id)
      assert(renamed?.name === editedName, `Alma stored ${JSON.stringify(renamed)}`)
      await page.waitForFunction(expected => [...document.querySelectorAll('#prompts-list .prompt-name')]
        .some(node => node.textContent === expected), editedName, { timeout: 10000 })
      await shot('08d-prompt-edit')
      // Delete takes two clicks: the first arms the row and nothing leaves until the second.
      const row = page.locator('#prompts-list .prompt-row', { hasText: editedName })
      await row.locator('.prompt-delete').click()
      await page.waitForFunction(() => [...document.querySelectorAll('#prompts-list .prompt-delete')]
        .some(node => node.textContent === '确认删除'), null, { timeout: 5000 })
      assert((await listAlma()).some(prompt => prompt.id === id), 'the prompt left Alma on the first click')
      const deleteMark = await mark()
      await row.locator('.prompt-delete').click()
      const deleted = await settled('alma.prompt.delete', deleteMark)
      assert(deleted?.ok && deleted.input.id === id, `delete ${JSON.stringify(deleted?.input)}`)
      assert(!(await listAlma()).some(prompt => prompt.id === id), 'the prompt is still in Alma')
      id = ''
      await page.waitForFunction(() => ![...document.querySelectorAll('#prompts-list .prompt-name')]
        .some(node => node.textContent?.endsWith('-edited')), null, { timeout: 10000 })
      await page.click('#close-prompts')
      return { created: name, edited: editedName, deleted: true }
    } finally {
      // Only the prompt this step created is removed; anything that was there before stays.
      if (id) await fetch(`${baseUrl}/api/prompts/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined)
      if (await page.locator('#prompts-dialog[open]').count()) await page.click('#close-prompts').catch(() => undefined)
    }
  })

  let retryId
  await step('orchestration dialog matches Alma, and an empty dispatch stays in the panel', async () => {
    const overview = await (await fetch(`${baseUrl}/api/personal`)).json()
    const listed = await (await fetch(`${baseUrl}/api/personal/runs?limit=20`)).json()
    const expectedRuns = (listed.runs || [])
      .filter(run => run && typeof run.id === 'string' && run.id.trim())
      .sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0))
    const openedMark = await mark()
    await page.click('#open-orchestration')
    const opened = await settled('alma.orchestration', openedMark)
    assert(opened?.ok, `alma.orchestration failed: ${opened?.error}`)
    await page.waitForFunction(() => document.querySelector('#orchestration-dialog')?.open, null, { timeout: 10000 })
    // The list is Alma's own recent runs, newest first, and the approvals are what it is waiting on.
    assert(opened.result.runs.length === expectedRuns.length, `the dialog lists ${opened.result.runs.length} of ${expectedRuns.length} runs`)
    assert(opened.result.runs.map(run => run.id).join() === expectedRuns.map(run => run.id).join(), 'the run order does not follow Alma')
    // The reply lands before the frame redraws, and the boards read on open can sit between them.
    await page.waitForFunction(count => document.querySelectorAll('#runs-list .run-row').length === count, expectedRuns.length, { timeout: 10000 })
    const rows = await page.locator('#runs-list .run-row').count()
    assert(rows === expectedRuns.length, `the panel drew ${rows} run rows`)
    const approvals = await page.locator('#personal-approvals .approval-row').count()
    assert(approvals === (listed.approvals || []).length, `the panel drew ${approvals} approvals, Alma has ${(listed.approvals || []).length}`)
    // The summary reports today's budget the way Alma does.
    const summary = (await page.textContent('#orchestration-summary')) || ''
    assert(summary.includes('今日'), `the summary has no budget: ${summary}`)
    if (Number(overview.running) > 0) assert(summary.includes(`${overview.running} 个运行中`), `running count missing from ${summary}`)
    if (Number(overview.pendingApprovals) > 0) assert(summary.includes(`${overview.pendingApprovals} 条等待批准`), `approval count missing from ${summary}`)
    await shot('08e-orchestration')
    // An empty task is refused in the panel and never reaches Alma (and spends nothing).
    if (!overview.today?.over) {
      const refusedMark = await mark()
      await page.fill('#dispatch-task', '')
      assert(await page.isEnabled('#dispatch-submit'), 'the dispatch button is disabled with budget left')
      await page.click('#dispatch-submit')
      await page.waitForFunction(() => !document.querySelector('#dispatch-error')?.hidden, null, { timeout: 5000 })
      assert((await page.textContent('#dispatch-error')).includes('先写下'), 'the empty task was not explained')
      assert((await since('alma.personal.dispatch', refusedMark)).length === 0, 'an empty task reached Alma')
    }
    // A running run offers guidance; open the form and cancel it, without writing to Alma.
    const runningRow = page.locator('#runs-list .run-row').filter({ has: page.locator('.run-status[data-state="running"]') }).first()
    if (await runningRow.count()) {
      const steerMark = await mark()
      await runningRow.locator('.run-action', { hasText: '跟进' }).click()
      await page.waitForFunction(() => document.querySelector('#runs-list .run-steer input') === document.activeElement, null, { timeout: 5000 })
      await page.click('#runs-list .run-steer .run-steer-cancel')
      await page.waitForFunction(() => !document.querySelector('#runs-list .run-steer'), null, { timeout: 5000 })
      assert((await since('alma.personal.steer', steerMark)).length === 0, 'cancelling the steer form wrote to Alma')
    }
    await page.click('#close-orchestration')
    await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open, null, { timeout: 5000 })
    return { runs: expectedRuns.length, approvals: (listed.approvals || []).length, running: overview.running }
  })

  await step('orchestration overview shows live counts and opens the existing detail dialogs', async () => {
    const openedMark = await mark()
    await page.click('#open-orchestration')
    const overview = await settled('alma.overview', openedMark)
    assert(overview?.ok, `alma.overview failed: ${overview?.error}`)
    const { loops, subagents, mcp } = overview.result
    assert(loops.known && subagents.known && mcp.known, 'Alma did not return all three overview sources')
    const tile = label => page.locator('#overview-strip .overview-tile').filter({ hasText: label })
    const expected = [['循环', loops.count], ['子代理', subagents.running], ['MCP', mcp.connected]]
    await page.waitForFunction(counts => {
      const tiles = [...document.querySelectorAll('#overview-strip .overview-tile')]
      return counts.every(([label, count]) => tiles.find(tile => tile.querySelector('.overview-label')?.textContent.includes(label))
        ?.querySelector('.overview-count')?.textContent === String(count))
    }, expected)
    const initial = await settled('alma.orchestration', openedMark)
    assert(initial?.ok, 'the initial orchestration read failed')
    assert((await settled('alma.orchestration', initial.id))?.ok, 'the runtime poll failed')
    assert((await since('alma.overview', openedMark)).length === 1, 'the runtime poll reread the overview sources')

    await tile('子代理').press('Enter')
    await page.waitForFunction(() => document.activeElement?.id === 'agents-heading')
    assert(await page.locator('#agents-running [role="listitem"]').count() === subagents.tasks.length, 'the subagent list does not match Alma’s result')

    const loopsMark = await mark()
    await tile('循环').press('Enter')
    await page.locator('#loops-dialog').waitFor({ state: 'visible' })
    assert(!(await page.locator('#orchestration-dialog').isVisible()), 'the loop dialog left orchestration modal')
    assert((await settled('alma.loops', loopsMark))?.ok, 'the loop shortcut did not load Alma’s list')
    await page.click('#close-loops')
    if (!(await page.locator('#orchestration-dialog').isVisible())) await page.click('#open-orchestration')

    const mcpMark = await mark()
    await tile('MCP').press('Enter')
    await page.locator('#mcp-dialog').waitFor({ state: 'visible' })
    assert(!(await page.locator('#orchestration-dialog').isVisible()), 'the MCP dialog left orchestration modal')
    assert((await settled('alma.mcp.servers', mcpMark))?.ok, 'the MCP shortcut did not load Alma’s servers')
    await page.click('#close-mcp')
    if (await page.locator('#orchestration-dialog').isVisible()) await page.click('#close-orchestration')
    return { loops: loops.count, subagents: subagents.running, connected: mcp.connected }
  })

  await step("routines dialog lists Alma's cron jobs without touching them", async () => {
    const jobs = await (await fetch(`${baseUrl}/api/cron/jobs`)).json()
    // The panel's own order: enabled first, then by name (code units), then by id.
    const expected = (Array.isArray(jobs) ? jobs : [])
      .filter(job => job && typeof job.id === 'string' && job.id.trim() && typeof job.name === 'string' && job.name.trim())
      .sort((a, b) => Number(b.enabled !== false) - Number(a.enabled !== false)
        || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const routinesMark = await mark()
    await page.click('#open-orchestration')
    const listed = await settled('alma.routines', routinesMark)
    assert(listed?.ok, `alma.routines failed: ${listed?.error}`)
    assert(listed.result.jobs.length === expected.length, `the dialog lists ${listed.result.jobs.length} of ${expected.length} routines`)
    assert(listed.result.jobs.map(job => job.id).join() === expected.map(job => job.id).join(), 'the routine order does not follow the panel rule')
    // Only an isolated job's prompt travels; a main-mode job's payload stays in the worker.
    for (const job of expected) {
      const drawn = listed.result.jobs.find(item => item.id === job.id)
      const wanted = job.executionMode === 'main' ? '' : String(job.payload?.agentTurn || '').trim()
      assert(drawn.prompt === wanted, `routine ${job.id} carried the wrong prompt`)
    }
    await page.waitForFunction(count => document.querySelectorAll('#routines-list .routine-row').length === count, expected.length, { timeout: 10000 })
    const rows = await page.locator('#routines-list .routine-row').count()
    assert(rows === expected.length, `the panel drew ${rows} routine rows`)
    const heading = (await page.textContent('#routines-heading')) || ''
    assert(heading.startsWith('例行'), `the routines heading is ${heading}`)
    // Reading a routine list must never write: the user's schedule stays untouched.
    for (const route of ['alma.routine.toggle', 'alma.routine.run', 'alma.routine.create', 'alma.routine.update', 'alma.routine.delete']) {
      assert((await since(route, routinesMark)).length === 0, `the check called ${route} on a real routine`)
    }
    // Every row offers 编辑 and 删除 without arming either one.
    const editButtons = await page.locator('#routines-list .routine-edit').count()
    assert(editButtons === expected.length, `the panel drew ${editButtons} edit buttons for ${expected.length} routines`)
    assert((await page.locator('#routines-list .routine-delete.confirm').count()) === 0, 'a delete was armed by the read')
    await shot('08f-routines')
    await page.click('#close-orchestration')
    await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open, null, { timeout: 5000 })
    return { jobs: expected.length, enabled: expected.filter(job => job.enabled !== false).length }
  })

  await step('herdr status and the swarm roster match Alma, read-only', async () => {
    const [listed, info, agents] = await Promise.all([
      fetch(`${baseUrl}/api/herdr/swarms`).then(response => response.json()),
      fetch(`${baseUrl}/api/herdr/info`).then(response => response.json()).catch(() => null),
      fetch(`${baseUrl}/api/herdr/agents`).then(response => response.json()).catch(() => null)
    ])
    const expected = (Array.isArray(listed?.swarms) ? listed.swarms : [])
      .filter(swarm => swarm && typeof swarm.id === 'string' && swarm.id.trim())
    const expectedAgents = (Array.isArray(agents?.installed) ? agents.installed : [])
      .filter(agent => typeof agent === 'string' && agent.trim())
      .slice(0, 20)
    const swarmsMark = await mark()
    await page.click('#open-orchestration')
    const read = await settled('alma.swarms', swarmsMark)
    assert(read?.ok, `alma.swarms failed: ${read?.error}`)
    assert(read.result.online === (info?.online === true), `herdr online ${read.result.online} vs Alma ${info?.online}`)
    assert(read.result.agents.join() === expectedAgents.join(), `agents ${read.result.agents.join()} vs Alma ${expectedAgents.join()}`)
    assert(read.result.swarms.length === expected.length, `the dialog lists ${read.result.swarms.length} of ${expected.length} swarms`)
    assert(read.result.swarms.map(swarm => swarm.id).join() === expected.map(swarm => swarm.id).join(), 'the swarm order does not follow Alma')
    await page.waitForFunction(count => document.querySelectorAll('#swarms-list .swarm-item').length === count, expected.length, { timeout: 10000 })
    const badge = (await page.textContent('#herdr-status .herdr-badge')) || ''
    assert(badge === (read.result.online ? 'Herdr 在线' : 'Herdr 离线'), `the herdr badge reads ${badge}`)
    if (expected.length === 0) {
      assert(((await page.textContent('#swarms-list')) || '').includes('还没有蜂群'), 'the empty swarm state is missing')
    } else {
      // The row is the detail control: it exists collapsed. Expanding the first real swarm only
      // proves the posting controls are there — the box is never filled and the button is never
      // clicked, because this smoke must not speak into a real swarm. The row is collapsed again
      // before the screenshot, so its members and board messages are not captured.
      const rows = page.locator('#swarms-list .swarm-row')
      assert(await rows.count() === expected.length, 'a swarm row has no detail control')
      assert((await rows.first().getAttribute('aria-expanded')) === 'false', 'a swarm row opened without a click')
      await rows.first().click()
      const postingControls = await page.waitForFunction(() =>
        document.querySelector('#swarms-list .swarm-post-input') && document.querySelector('#swarms-list .swarm-post-submit'),
      null, { timeout: 10000 }).then(() => true, () => false)
      assert(postingControls, 'the expanded swarm has no posting input or button')
      assert((await page.textContent('#swarms-list .swarm-post-submit')) === '发言', 'the posting button is not in its idle state')
      await rows.first().click()
      await page.waitForFunction(() => document.querySelector('#swarms-list .swarm-row')?.getAttribute('aria-expanded') === 'false', null, { timeout: 5000 })
    }
    assert(await page.locator('#orchestration-refresh').count() === 1, 'the swarm refresh control is missing')
    // Reading must never post, add, end or kill a member. A detail is read only for the one row the
    // existence check expanded; nothing else about a swarm is requested.
    const requests = (await state()).requests.map(entry => entry.name)
    assert(!requests.some(name => /^alma\.swarm\.(add|kill|end|model|title|plan|channel|wait)$/.test(name)), 'a mutating swarm route was sent')
    assert(!requests.includes('alma.swarm.post'), 'a swarm post was sent')
    const detailReads = requests.filter(name => name === 'alma.swarm.detail').length
    assert(detailReads === (expected.length === 0 ? 0 : 1), `swarm detail reads: ${detailReads}`)
    await shot('08f-swarms')
    await page.click('#close-orchestration')
    await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open, null, { timeout: 5000 })
    return { online: read.result.online, agents: read.result.agents.length, swarms: expected.length }
  })

  await step('boards match Alma, and expanding one only reads its cards', async () => {
    const listed = await (await fetch(`${baseUrl}/api/boards`)).json()
    // The panel's own order: by name (code units), then id.
    const expected = (Array.isArray(listed?.boards) ? listed.boards : [])
      .filter(board => board && typeof board.id === 'string' && board.id.trim() && typeof board.name === 'string' && board.name.trim())
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const boardsMark = await mark()
    await page.click('#open-orchestration')
    const read = await settled('alma.boards', boardsMark)
    assert(read?.ok, `alma.boards failed: ${read?.error}`)
    assert(read.result.boards.length === expected.length, `the dialog lists ${read.result.boards.length} of ${expected.length} boards`)
    assert(read.result.boards.map(board => board.id).join() === expected.map(board => board.id).join(), 'the board order does not follow the panel rule')
    await page.waitForFunction(count => document.querySelectorAll('#boards-list .board-row').length === count, expected.length, { timeout: 10000 })
    const rows = await page.locator('#boards-list .board-row').count()
    assert(rows === expected.length, `the panel drew ${rows} board rows`)
    if (expected.length === 0) {
      assert(((await page.textContent('#boards-list')) || '').includes('还没有看板'), 'the empty board state is missing')
    } else {
      // Expanding is read-only: it asks for the cards and never moves, runs or edits one.
      const first = expected[0]
      const cardsMark = await mark()
      await page.locator('#boards-list .board-row').first().click()
      const cards = await settled('alma.board.cards', cardsMark)
      assert(cards?.ok, `alma.board.cards failed: ${cards?.error}`)
      assert(cards.input.boardId === first.id, `cards asked for ${cards.input.boardId}`)
      const detail = await (await fetch(`${baseUrl}/api/boards/${encodeURIComponent(first.id)}`)).json()
      assert(cards.result.length === (detail.cards || []).length, `cards ${cards.result.length} vs Alma ${(detail.cards || []).length}`)
      // Every card offers 编辑; the live run never opens the form and never submits an edit.
      if (cards.result.length > 0) {
        const edits = await page.locator('#boards-list .board-card-edit').count()
        assert(edits === cards.result.length, `the panel drew ${edits} edit buttons for ${cards.result.length} cards`)
        assert(await page.locator('#boards-list .board-card-edit').first().isVisible(), 'the edit button is not visible')
      }
      // Collapsing keeps the loaded cards: a second click makes no request.
      await page.locator('#boards-list .board-row').first().click()
      await page.waitForTimeout(100)
      assert((await since('alma.board.cards', cardsMark)).length === 1, 'collapsing asked Alma for the cards again')
    }
    await shot('08g-boards')
    // The step only reads: the new card and board buttons are never clicked, and no board write goes out.
    const boardWrites = (await state()).requests.filter(entry => entry.id > boardsMark && /^alma\.board\.(move|run|add|send|remove|edit|create|rename|delete)$/.test(entry.name))
    assert(boardWrites.length === 0, 'the board step sent a write')
    await page.click('#close-orchestration')
    await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open, null, { timeout: 5000 })
    return { boards: expected.length, cards: expected.length ? 'expanded' : 'empty' }
  })

  // One board created for this run's disposable project, renamed and deleted through the panel. It
  // is empty by construction and created with parallel 0, so no card or chat is ever started. A
  // failure removes only this run's board, and only after checking its folder and empty card list.
  let createdBoardId = null
  const removeOwnBoard = async () => {
    if (!createdBoardId) return
    const detail = await fetch(`${baseUrl}/api/boards/${encodeURIComponent(createdBoardId)}`)
      .then(response => (response.ok ? response.json() : null)).catch(() => null)
    const folder = String(detail?.board?.cwd ?? '').replace(/^\/private\/tmp\//, '/tmp/')
    if (folder === projectDir && (detail?.cards || []).length === 0) {
      await fetch(`${baseUrl}/api/boards/${encodeURIComponent(createdBoardId)}`, { method: 'DELETE' })
      console.log(`cleanup: deleted this run's smoke board ${createdBoardId}`)
    }
    createdBoardId = null
  }
  await step('a board is created for the disposable project, renamed and deleted through the panel', async () => {
    try {
      assert((await text('#project-name')).trim() === projectName, `the current project is ${(await text('#project-name')).trim()}`)
      const listed = await (await fetch(`${baseUrl}/api/boards`)).json()
      const beforeIds = (Array.isArray(listed?.boards) ? listed.boards : []).map(board => board.id)
      const boardName = `${projectName} 看板`
      const renamedTo = `${projectName} 改名`
      await page.click('#open-orchestration')
      await page.waitForFunction(() => document.querySelector('#orchestration-dialog')?.open, null, { timeout: 10000 })
      await page.waitForSelector('.board-create-open', { state: 'visible', timeout: 10000 })
      // The form names the project folder the board will run in; an empty name never leaves the panel.
      const target = (await page.textContent('.board-target')) || ''
      assert(target.includes(projectName) && target.includes(projectDir), `create target ${JSON.stringify(target)}`)
      await page.click('.board-create-open')
      await page.waitForSelector('.board-create-form', { state: 'visible', timeout: 5000 })
      await page.click('.board-create-submit')
      assert(((await page.textContent('.board-create-form .dialog-error')) || '').includes('先写下看板名称'), 'an empty board name was accepted')
      const emptyMark = await mark()
      assert((await since('alma.board.create', emptyMark)).length === 0, 'an empty board name reached the worker')
      await page.fill('.board-create-name', boardName)
      const createMark = await mark()
      await page.click('.board-create-submit')
      const created = await settled('alma.board.create', createMark)
      assert(created?.ok, `alma.board.create failed: ${created?.error}`)
      assert(created.input.name === boardName && created.input.cwd === projectDir, `create sent ${JSON.stringify(created.input)}`)
      createdBoardId = created.result.id
      assert(created.result.parallel === 0, `the new board runs parallel ${created.result.parallel}`)
      const detail = await (await fetch(`${baseUrl}/api/boards/${encodeURIComponent(createdBoardId)}`)).json()
      const detailFolder = String(detail.board?.cwd ?? '').replace(/^\/private\/tmp\//, '/tmp/')
      assert(detailFolder === projectDir, `the new board runs in ${detail.board?.cwd}`)
      assert((detail.cards || []).length === 0, 'the new board is not empty')
      await page.waitForFunction(name => [...document.querySelectorAll('#boards-list .board-name')].some(node => node.textContent === name), boardName, { timeout: 10000 })
      // Rename sends only the id and new name. Alma's save can re-run auto-start, but parallel 0
      // means there is nothing to start, and the panel says so in the form.
      const boardRow = page.locator('#boards-list .board-item', { hasText: boardName })
      await boardRow.locator('.board-rename-open').click()
      await page.waitForSelector('.board-rename-form', { state: 'visible', timeout: 5000 })
      assert((await page.inputValue('.board-rename-name')) === boardName, 'the rename form did not prefill the name')
      assert(((await page.textContent('.board-rename-form .project-hint')) || '').includes('并发为 0'), 'the rename form does not say this board starts nothing')
      const renameMark = await mark()
      await page.fill('.board-rename-name', renamedTo)
      await page.click('.board-rename-submit')
      const renamed = await settled('alma.board.rename', renameMark)
      assert(renamed?.ok, `alma.board.rename failed: ${renamed?.error}`)
      assert(renamed.input.boardId === createdBoardId && renamed.input.name === renamedTo, `rename sent ${JSON.stringify(renamed.input)}`)
      const renamedDetail = await (await fetch(`${baseUrl}/api/boards/${encodeURIComponent(createdBoardId)}`)).json()
      assert(renamedDetail.board?.name === renamedTo, `Alma kept the name ${renamedDetail.board?.name}`)
      assert(renamedDetail.board?.parallel === 0, `the rename changed parallel to ${renamedDetail.board?.parallel}`)
      await page.waitForFunction(name => [...document.querySelectorAll('#boards-list .board-name')].some(node => node.textContent === name), renamedTo, { timeout: 10000 })
      // Delete takes two clicks: the first draws the consequences and sends nothing; the second
      // deletes the empty board. No card or chat exists to be affected.
      const renamedRow = page.locator('#boards-list .board-item', { hasText: renamedTo })
      await renamedRow.locator('.board-delete-open').click()
      const warning = (await renamedRow.locator('.board-delete-text').textContent()) || ''
      for (const part of [renamedTo, '卡片', '附件', '运行中的聊天', '不能撤销']) assert(warning.includes(part), `the delete warning misses ${part}`)
      const deleteMark = await mark()
      assert((await since('alma.board.delete', deleteMark)).length === 0, 'the first click deleted the board')
      await page.click('.board-delete-submit')
      const deleted = await settled('alma.board.delete', deleteMark)
      assert(deleted?.ok, `alma.board.delete failed: ${deleted?.error}`)
      assert(deleted.input.boardId === createdBoardId, `delete sent ${JSON.stringify(deleted.input)}`)
      const gone = await fetch(`${baseUrl}/api/boards/${encodeURIComponent(createdBoardId)}`)
      assert(gone.status === 404, `Alma still answers ${gone.status} for the deleted board`)
      await page.waitForFunction(name => ![...document.querySelectorAll('#boards-list .board-name')].some(node => node.textContent === name), renamedTo, { timeout: 10000 })
      const after = await (await fetch(`${baseUrl}/api/boards`)).json()
      const afterIds = (Array.isArray(after?.boards) ? after.boards : []).map(board => board.id)
      assert(beforeIds.every(id => afterIds.includes(id)), 'a board that existed before this step is gone')
      report.board = { id: createdBoardId, name: renamedTo, cwd: projectDir, deleted: true, existingBefore: beforeIds.length }
      createdBoardId = null
      await shot('08h-board-writes')
      await page.click('#close-orchestration')
      await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open, null, { timeout: 5000 })
      return report.board
    } catch (error) {
      await removeOwnBoard().catch(() => {})
      throw error
    }
  })

  await step('herdr workspaces, chats and one visible screen match Alma, read-only', async () => {
    const listed = await (await fetch(`${baseUrl}/api/herdr/workspaces`)).json()
    const expected = (Array.isArray(listed?.workspaces) ? listed.workspaces : [])
      .filter(workspace => workspace && typeof workspace.workspace_id === 'string' && workspace.workspace_id.trim())
    const workspacesMark = await mark()
    await page.click('#open-orchestration')
    const read = await settled('alma.herdr.workspaces', workspacesMark)
    assert(read?.ok, `alma.herdr.workspaces failed: ${read?.error}`)
    assert(read.result.workspaces.length === expected.length, `the dialog lists ${read.result.workspaces.length} of ${expected.length} workspaces`)
    assert(read.result.workspaces.map(workspace => workspace.id).join() === expected.map(workspace => workspace.workspace_id).join(), 'the workspace order does not follow Alma')
    await page.waitForFunction(count => document.querySelectorAll('#herdr-workspaces .herdr-workspace').length === count, expected.length, { timeout: 10000 })
    const heading = (await page.textContent('#herdr-heading')) || ''
    assert(heading === (expected.length ? `终端会话 · ${expected.length}` : '终端会话'), `the herdr heading reads ${heading}`)
    let chats = 0
    if (expected.length === 0) {
      assert(((await page.textContent('#herdr-workspaces')) || '').includes('还没有终端会话'), 'the empty herdr state is missing')
    } else {
      const first = expected[0]
      const panes = (Array.isArray(first.chats) ? first.chats : [])
        .filter(chat => chat && typeof chat.pane_id === 'string' && chat.pane_id.trim())
      chats = panes.length
      await page.locator('#herdr-workspaces .herdr-workspace-row').first().click()
      await page.waitForFunction(count => document.querySelectorAll('#herdr-workspaces .herdr-workspace .herdr-chat').length === count, panes.length, { timeout: 10000 })
      const drawn = await page.locator('#herdr-workspaces .herdr-workspace .herdr-chat-pane').allTextContents()
      assert(drawn.join() === panes.map(chat => chat.pane_id).join(), 'the expanded chats do not follow Alma')
      // 查看 reads the first chat's visible screen. The read is read-only and the screen is personal,
      // so the check compares its text but never screenshots it.
      if (chats) {
        const clean = value => String(value ?? '')
          .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
          .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
          .replace(/\r/g, '')
          .replace(/\s+$/, '')
        const screenMark = await mark()
        await page.locator('#herdr-workspaces .herdr-chat-view').first().click()
        const screenCall = await settled('alma.herdr.read', screenMark)
        assert(screenCall?.ok, `alma.herdr.read failed: ${screenCall?.error}`)
        assert(screenCall.input?.paneId === panes[0].pane_id, `the screen was read from ${JSON.stringify(screenCall.input)}`)
        // Compare the dialog with the exact payload that drew it. Reading the pane again before and
        // after the click takes two snapshots of a screen a live agent keeps rewriting, and the
        // worker's text is capped at 20000 characters, so the earlier separate read could be longer
        // or newer than what the dialog shows even when both are correct.
        const expectedScreen = clean(screenCall.result?.text)
        await page.waitForFunction(() => document.querySelector('#herdr-screen-dialog')?.open === true, null, { timeout: 5000 })
        assert((await page.textContent('#herdr-screen-title')) === (panes[0].tab || ''), 'the screen dialog does not name the chat')
        // The click opens the dialog before the read lands; wait until this read's text is drawn
        // (or, for an empty read, until its explanation replaces the loading line).
        await page.waitForFunction(expected => {
          const node = document.querySelector('#herdr-screen-text')
          if (!node) return false
          return expected ? node.textContent === expected : node.textContent.includes('没有可显示的屏幕内容')
        }, expectedScreen, { timeout: 5000 })
        const shown = (await page.textContent('#herdr-screen-text')) || ''
        assert(!shown.includes('\x1b'), 'the pane screen still contains terminal escapes')
        if (expectedScreen) assert(shown === expectedScreen, 'the shown screen does not match Alma')
        else assert(shown.includes('没有可显示的屏幕内容'), 'an empty screen did not explain itself')
        // The key row is drawn from local state only; this run only checks that it is visible and
        // never clicks it, because a key would type into the person's real terminal.
        assert(await page.locator('#herdr-keys').isVisible(), 'the key row is missing')
        assert(await page.locator('#herdr-keys [data-key]').count() === 8, 'the key row does not list all eight keys')
        // The composer, answer, command and follow controls are offered only where they apply; this run writes to none.
        if (panes[0].agent) {
          assert(await page.locator('#herdr-send-form').isVisible(), 'the composer is hidden for a chat with an agent')
          assert(await page.locator('#herdr-answer-form').isVisible(), 'the answer form is hidden for a chat with an agent')
          assert(await page.locator('#herdr-run-form').isHidden(), 'the run form is shown for a chat with an agent')
          if (panes[0].followed) {
            assert(await page.locator('#herdr-follow-form').isHidden(), 'the follow form is shown for an already followed chat')
            assert(await page.locator('#herdr-unfollow').isVisible(), '取消跟随 is missing for a followed chat')
          } else {
            assert(await page.locator('#herdr-follow-form').isVisible(), 'the follow form is hidden for a chat with an agent')
            assert(await page.locator('#herdr-unfollow').isHidden(), '取消跟随 is shown for a chat nobody follows')
          }
        } else {
          assert(await page.locator('#herdr-send-form').isHidden(), 'the composer is shown for a bare shell')
          assert(await page.locator('#herdr-answer-form').isHidden(), 'the answer form is shown for a bare shell')
          assert(await page.locator('#herdr-follow-form').isHidden(), 'the follow form is shown for a bare shell')
          assert(await page.locator('#herdr-run-form').isVisible(), 'the run form is hidden for a bare shell')
        }
        // The close button exists in both cases but this run never clicks it.
        assert(await page.locator('#herdr-close-chat').isVisible(), 'the close button is missing')
        await page.click('#herdr-screen-close')
        await page.waitForFunction(() => !document.querySelector('#herdr-screen-dialog')?.open, null, { timeout: 5000 })
      }
      // The launch form opens in the real panel; Cancel closes it without starting an agent.
      await page.click('#herdr-new')
      await page.waitForSelector('#herdr-form', { state: 'visible', timeout: 5000 })
      await shot('08k-herdr-form')
      await page.click('#herdr-cancel')
      await page.waitForSelector('#herdr-form', { state: 'hidden', timeout: 5000 })
    }
    // The sleeping list is read on the same open, so its answer is already recorded: take the last
    // one rather than waiting for a new read that this run never triggers (it wakes nothing).
    await page.waitForFunction(() => document.querySelector('#herdr-sleeping') !== null, null, { timeout: 5000 })
    const sleepingCall = [...(await state()).requests].reverse().find(entry => entry.name === 'alma.herdr.sleeping')
    assert(sleepingCall?.ok, `alma.herdr.sleeping failed: ${sleepingCall?.error}`)
    const asleep = Array.isArray(sleepingCall.result?.panes) ? sleepingCall.result.panes : []
    const sleepingRows = await page.locator('#herdr-sleeping-list .herdr-sleeping-row').count()
    assert(sleepingRows === asleep.length, `the dialog lists ${sleepingRows} of ${asleep.length} sleeping panes`)
    const sleepingHead = (await page.textContent('#herdr-sleeping-head')) || ''
    assert(sleepingHead === (asleep.length ? `休眠终端 · ${asleep.length} 个（唤醒会继续消耗该 agent 的额度）` : ''), `the sleeping head reads ${sleepingHead}`)
    if (asleep.length) {
      // The rows are read-only in this run: no wake is clicked, because it would resume a real agent.
      const drawnSleeping = await page.locator('#herdr-sleeping-list .herdr-sleeping-agent').allTextContents()
      assert(drawnSleeping.join() === asleep.map(pane => pane.agent).join(), 'the sleeping agents do not follow Alma')
      assert(await page.locator('#herdr-sleeping-list .herdr-sleeping-wake').count() === asleep.length, 'a sleeping pane has no wake button')
    }
    // The workspaces and the one screen are read-only in this run: no launch, key, command or other herdr route.
    const requests = (await state()).requests.map(entry => entry.name)
    const herdrRoutes = requests.filter(name => /^alma\.herdr\./.test(name))
    assert(herdrRoutes.every(name => name === 'alma.herdr.workspaces' || name === 'alma.herdr.read' || name === 'alma.herdr.followTargets' || name === 'alma.herdr.sleeping'), `an unexpected herdr route was sent: ${herdrRoutes.join(',')}`)
    assert(herdrRoutes.filter(name => name === 'alma.herdr.read').length === (chats ? 1 : 0), 'the screen was not read exactly once')
    // The follow form reads its eligible Alma conversations once, and only when it is actually shown.
    const followShown = chats > 0 && !!expected[0].chats[0].agent && !expected[0].chats[0].followed
    assert(herdrRoutes.filter(name => name === 'alma.herdr.followTargets').length === (followShown ? 1 : 0), `follow targets were read ${herdrRoutes.filter(name => name === 'alma.herdr.followTargets').length} times for a ${followShown ? 'shown' : 'hidden'} follow form`)
    await shot('08j-herdr-workspaces')
    await page.click('#close-orchestration')
    await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open, null, { timeout: 5000 })
    return { workspaces: expected.length, chats, screens: chats ? 1 : 0 }
  })

  await step('the memory list matches Alma page by page, read-only', async () => {
    const listed = await (await fetch(`${baseUrl}/api/memories?limit=20&offset=0`)).json()
    const expectedIds = (Array.isArray(listed?.items) ? listed.items : [])
      .filter(item => item && typeof item.id === 'string' && item.id.trim() && typeof item.content === 'string' && item.content.trim())
      .map(item => item.id)
    const memoryMark = await mark()
    await page.click('#thread-actions')
    await page.click('#open-memories')
    const read = await settled('alma.memories', memoryMark)
    assert(read?.ok, `alma.memories failed: ${read?.error}`)
    assert(read.input.limit === 20 && read.input.offset === 0, `memories asked for ${JSON.stringify(read.input)}`)
    assert(read.result.total === (Number(listed?.total) || 0), `total ${read.result.total} vs Alma ${listed?.total}`)
    assert(read.result.items.map(item => item.id).join() === expectedIds.join(), 'the memory page does not follow Alma')
    // An empty page is drawn only after the read settles, so wait for the summary rather than the row count.
    const summary = `共 ${read.result.total} 条 · 已显示 ${read.result.items.length} 条`
    await page.waitForFunction(text => document.querySelector('#memories-summary')?.textContent === text, summary, { timeout: 10000 })
    await page.waitForFunction(count => document.querySelectorAll('#memories-list .memory-item').length === count, expectedIds.length, { timeout: 10000 })
    const drawn = await page.locator('#memories-list .memory-item').count()
    assert(drawn === expectedIds.length, `the panel drew ${drawn} memories`)
    // The embedding status is read beside the list and must match Alma's own answer, read-only. It is
    // requested as the dialog opens, so it is found from the same mark as the list.
    const embeddingRead = await settled('alma.memory.embedding', memoryMark)
    assert(embeddingRead?.ok, `alma.memory.embedding failed: ${embeddingRead?.error}`)
    const live = await (await fetch(`${baseUrl}/api/memories/embedding-model`)).json()
    const expectedModel = typeof live?.model === 'string' && live.model.trim() ? live.model.trim() : null
    assert(embeddingRead.result?.model === expectedModel, `the panel read ${JSON.stringify(embeddingRead.result)} vs Alma ${JSON.stringify(live)}`)
    const statusText = expectedModel ? `语义检索由 ${expectedModel} 提供` : 'Alma 未配置嵌入模型，语义检索不可用'
    await page.waitForFunction(text => document.querySelector('#memories-embedding')?.textContent === text, statusText, { timeout: 10000 })
    assert(!(await page.locator('#memory-search').isDisabled()), 'the embedding status disabled the search box')
    if (expectedIds.length === 0) {
      assert(((await page.textContent('#memories-list')) || '').includes('还没有记忆'), 'the empty memory state is missing')
    }
    // Reading a page never searches: semantic search embeds the query and counts an access, so the
    // live smoke leaves it to the person and only checks that nothing wrote or searched.
    const requests = (await state()).requests.map(entry => entry.name)
    assert(!requests.some(name => /memor(y|ies)\.(search|add|create|delete|update|save|post|edit)/.test(name)), 'a memory write or search was sent')
    // The write form opens in the real panel; Cancel closes it without writing anything.
    await page.click('#memory-new')
    await page.waitForSelector('#memory-form:not([hidden])', { timeout: 5000 })
    await shot('08i-memory-form')
    await page.click('#memory-cancel')
    await page.waitForSelector('#memory-form', { state: 'hidden', timeout: 5000 })
    await shot('08h-memories')
    await page.click('#close-memories')
    await page.waitForFunction(() => !document.querySelector('#memories-dialog')?.open, null, { timeout: 5000 })
    return { total: read.result.total, page: expectedIds.length, embedding: expectedModel || 'none', searching: 'left to the user' }
  })

  await step('the recycle bin matches Alma and stays untouched, read-only', async () => {
    const listed = await (await fetch(`${baseUrl}/api/trash/threads`)).json()
    const expected = (Array.isArray(listed?.threads) ? listed.threads : [])
      .filter(row => row && typeof row.id === 'string' && row.id.trim())
    const ids = rows => rows.map(row => row.id).join()
    const trashMark = await mark()
    await page.fill('#draft', 'trash smoke draft')
    await page.click('#open-trash')
    const read = await settled('alma.trash.list', trashMark)
    assert(read?.ok, `alma.trash.list failed: ${read?.error}`)
    const panel = Array.isArray(read.result?.threads) ? read.result.threads : []
    assert(ids(panel) === ids(expected), `the panel lists ${panel.length} rows, Alma ${expected.length}`)
    const count = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.trunc(Number(value)) : 0
    const ms = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
    expected.forEach((row, index) => {
      const drawn = panel[index]
      assert(drawn.title === (String(row.title || '').trim() || '未命名会话'), `row ${index} title ${JSON.stringify(drawn.title)} vs Alma ${JSON.stringify(row.title)}`)
      assert(drawn.messageCount === count(row.messageCount), `row ${index} count ${drawn.messageCount} vs Alma ${row.messageCount}`)
      assert(drawn.deletedAt === ms(row.deletedAt), `row ${index} deletedAt ${drawn.deletedAt} vs Alma ${row.deletedAt}`)
      assert(drawn.expiresAt === ms(row.expiresAt), `row ${index} expiresAt ${drawn.expiresAt} vs Alma ${row.expiresAt}`)
    })
    await page.waitForFunction(total => document.querySelectorAll('#trash-list .trash-item').length === total, expected.length, { timeout: 5000 })
    const summary = expected.length ? `共 ${expected.length} 条` : '回收站是空的'
    await page.waitForFunction(text => document.querySelector('#trash-summary')?.textContent === text, summary, { timeout: 5000 })
    const rows = await page.evaluate(() => [...document.querySelectorAll('#trash-list .trash-item')].map(node => ({
      title: node.querySelector('.trash-title')?.textContent,
      count: node.querySelector('.trash-count')?.textContent,
      dates: node.querySelector('.trash-dates')?.textContent || '',
      restore: node.querySelector('.trash-restore')?.textContent,
      purge: node.querySelector('.trash-purge')?.textContent
    })))
    expected.forEach((row, index) => {
      const title = String(row.title || '').trim() || '未命名会话'
      assert(rows[index].title === title, `drawn row ${index} title ${JSON.stringify(rows[index].title)}`)
      assert(rows[index].count === `${count(row.messageCount)} 条消息`, `drawn row ${index} count ${JSON.stringify(rows[index].count)}`)
      assert(rows[index].dates.includes('删除：') && rows[index].dates.includes('到期：'), `drawn row ${index} dates ${JSON.stringify(rows[index].dates)}`)
      assert(rows[index].restore === '恢复' && rows[index].purge === '永久删除', `drawn row ${index} actions ${JSON.stringify([rows[index].restore, rows[index].purge])}`)
    })
    await shot('08m-trash')
    // A refresh is another read, never a write.
    const refreshMark = await mark()
    await page.click('#trash-refresh')
    const refreshed = await settled('alma.trash.list', refreshMark)
    assert(refreshed?.ok, `the recycle-bin refresh failed: ${refreshed?.error}`)
    assert(ids(refreshed.result.threads) === ids(expected), 'the refreshed recycle bin does not match Alma')
    await page.click('#close-trash')
    await page.waitForFunction(() => !document.querySelector('#trash-dialog')?.open, null, { timeout: 5000 })
    assert(await page.inputValue('#draft') === 'trash smoke draft', 'the draft changed across the recycle bin')
    await page.fill('#draft', '')
    const names = (await state()).requests.filter(entry => entry.id > trashMark).map(entry => entry.name)
    const writes = names.filter(name => /^alma\.(thread\.delete|trash\.restore|trash\.purge)$/.test(name))
    assert(writes.length === 0, `the recycle bin sent a write: ${writes.join(',')}`)
    // Read Alma again after closing: every row that was there is still there, unchanged.
    const after = await (await fetch(`${baseUrl}/api/trash/threads`)).json()
    const later = (Array.isArray(after?.threads) ? after.threads : []).filter(row => row && typeof row.id === 'string' && row.id.trim())
    assert(ids(later) === ids(expected), 'the recycle bin changed across the read-only step')
    assert(later.every((row, index) => row.deletedAt === expected[index].deletedAt && row.expiresAt === expected[index].expiresAt), 'a recycle-bin timestamp changed')
    return { entries: expected.length, refresh: refreshed.result.threads.length, writes: 0 }
  })

  await step('rejected first send keeps the draft and the thread; retry lands in that thread', async () => {
    await page.click('#new-chat')
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === '新对话')
    await control('fail-next-send', { count: 1 })
    const id = await mark()
    await send(prompts.retry)
    await waitText('#feedback', '发送未确认', 15000)
    assert(await page.inputValue('#draft') === prompts.retry, 'draft was not kept after the rejected send')
    const attempts = await since('alma.send', id)
    assert(attempts.length === 1 && !attempts[0].ok && attempts[0].code === 'action_failed', `send attempts ${JSON.stringify(attempts.map(a => [a.ok, a.code]))}`)
    const created = (await since('alma.thread.create', id))[0]
    assert(created?.ok, `alma.thread.create failed: ${created?.error}`)
    retryId = created.result.id
    report.threads.retry = retryId
    assert(await page.locator('#thread-actions').isVisible(), 'the new thread is not selected after the rejected send')
    assert((await text('#title')).trim() === created.result.title, 'title does not show the thread created for the retry')
    await shot('04-rejected-send')
    const second = await mark()
    await page.click('#send')
    await waitRunning()
    await waitIdle()
    await waitAssistants(1)
    await waitReply('ORCA-SMOKE-OK-3')
    await sleep(300)
    const record = await sendRecord((await since('alma.send', second))[0], retryId)
    report.replies.retry = (await lastAssistant()).trim().slice(0, 200)
    assert(report.replies.retry.includes('ORCA-SMOKE-OK-3'), `reply was ${JSON.stringify(report.replies.retry)}`)
    return { threadId: retryId, firstAttempt: attempts[0].error, ...record }
  })

  await step('older history loads before the tail and is prepended', async () => {
    await control('inject', { older: { threadId: retryId, cursor: 'smoke-cursor-1' } })
    await page.click('#refresh')
    await page.waitForSelector('#older', { state: 'visible', timeout: 15000 })
    const id = await mark()
    await page.click('#older')
    await page.waitForFunction(() => document.querySelector('#messages')?.firstElementChild?.textContent?.includes('SMOKE-OLDER-PAGE'), null, { timeout: 15000 })
    await page.waitForSelector('#older', { state: 'hidden' })
    // A four-second poll can refresh the tail while the older page loads; only the older page counts.
    const loads = (await since('alma.history', id)).filter(load => load.input.before)
    assert(loads.length === 1 && loads[0].input.before === 'smoke-cursor-1', `older load ${JSON.stringify(loads.map(load => load.input))}`)
    await control('inject', {})
    const tails = (await state()).requests.filter(entry => entry.name === 'alma.history' && !entry.input.before && entry.input.threadId === mainId)
    assert(tails.length > 0, 'no tail load seen')
    return { olderInput: loads[0].input, tailLoads: tails.length }
  })

  await step('offline follow: composer locks when Alma is unreachable and recovers', async () => {
    await page.fill('#draft', 'draft while offline')
    await control('offline', { on: true })
    await waitText('#connection', '连接中断', 20000)
    await page.waitForFunction(() => document.querySelector('#send').disabled, null, { timeout: 10000 })
    await shot('05-offline')
    await control('offline', { on: false })
    await waitOnline()
    await page.waitForFunction(() => !document.querySelector('#send').disabled, null, { timeout: 15000 })
    assert(await page.inputValue('#draft') === 'draft while offline', 'draft changed across the outage')
    const connections = (await state()).posts.filter(post => post.event === 'alma.connection').map(post => post.payload.online)
    assert(connections.join() === 'true,false,true', `connection posts ${connections.join()}`)
    await page.fill('#draft', '')
    await sleep(400)
    return connections.join(' → ')
  })

  await step('stop interrupts a running generation', async () => {
    await page.click('#new-chat')
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === '新对话')
    const id = await mark()
    await send(prompts.stop)
    await waitRunning()
    await page.waitForFunction(() => (document.querySelector('article.message.assistant')?.innerText.length || 0) > 40, null, { timeout: 120000 })
    // Streaming: the reply is already drawn from deltas while the turn runs, not only after a poll.
    const streamed = await page.evaluate(() => document.querySelector('article.message.assistant.streaming')?.innerText.length || 0)
    assert(streamed > 40, `no streaming assistant message while the turn runs (length ${streamed})`)
    await page.waitForFunction(length => (document.querySelector('article.message.assistant.streaming')?.innerText.length || 0) > length, streamed, { timeout: 15000 })
    await page.waitForSelector('#stop', { state: 'visible' })
    await shot('06-running')
    await page.click('#stop')
    await waitIdle(90000)
    const stop = (await since('alma.stop', id))[0]
    assert(stop?.ok, `alma.stop failed: ${stop?.error}`)
    const created = (await since('alma.thread.create', id))[0]
    report.threads.stop = created.result.id
    await sendRecord((await since('alma.send', id))[0], report.threads.stop)
    const statuses = await since('alma.status', id)
    const last = statuses.at(-1)?.result
    await sleep(1500)
    const after = (await since('alma.status', id)).at(-1)?.result
    report.replies.stop = { lastStateBefore: last?.state, stateAfter: after?.state, busyAfter: after?.busy, streamedFrom: streamed, replyLength: (await lastAssistant()).length }
    assert(after && !after.busy, `thread still busy after stop: ${JSON.stringify(after)}`)
    await shot('07-stopped')
    return report.replies.stop
  })

  await step('hostile HTML in a message renders as text only', async () => {
    await control('inject', { xss: mainId, xssText: hostile })
    await page.locator('#threads .nav-item', { hasText: 'ORCA-SMOKE-OK-1' }).first().click()
    await page.waitForFunction(() => document.querySelector('#messages')?.textContent?.includes('marquee'), null, { timeout: 15000 })
    await sleep(300)
    await writeFile(join(shotsDir, '08-messages.html'), await page.locator('#messages').innerHTML())
    const found = await page.evaluate(() => {
      const root = document.querySelector('#messages')
      // The panel's markdown allowlist (safeTags in chat.mjs) plus the few tags its own message chrome uses.
      const allowed = new Set('A B BLOCKQUOTE BR CODE DEL DIV EM H1 H2 H3 H4 H5 H6 HR I LI OL P PRE S STRONG TABLE TBODY TD TH THEAD TR UL ARTICLE TIME BUTTON'.split(' '))
      const allowedAttributes = new Set(['class', 'datetime', 'title', 'href', 'type'])
      const stray = element => !allowed.has(element.tagName) || [...element.attributes].some(attribute => !allowedAttributes.has(attribute.name) && !/^(aria|data)-/.test(attribute.name))
      return {
        unexpected: [...root.querySelectorAll('*')].filter(stray).map(element => element.outerHTML.slice(0, 160)),
        javascriptLinks: [...root.querySelectorAll('a')].filter(a => /^javascript:/i.test(a.getAttribute('href') || '')).length,
        httpLinks: [...root.querySelectorAll('a')].filter(a => /^https?:/i.test(a.getAttribute('href') || '')).map(a => a.getAttribute('href')),
        xss: window.__xss ?? null,
        shown: { image: root.textContent.includes('［图片'), raw: root.textContent.includes('raw'), bold: root.querySelectorAll('strong').length, code: root.querySelectorAll('code').length }
      }
    })
    assert(found.unexpected.length === 0, `elements or attributes outside the allowlist rendered: ${JSON.stringify(found.unexpected)}`)
    assert(found.javascriptLinks === 0, `javascript: links rendered: ${found.javascriptLinks}`)
    assert(found.xss === null, `script ran: ${found.xss}`)
    assert(JSON.stringify(found.httpLinks) === '["https://example.com/ok"]', `links ${JSON.stringify(found.httpLinks)}`)
    assert(found.shown.image && found.shown.raw && found.shown.bold === 1 && found.shown.code === 1, `text fallback ${JSON.stringify(found.shown)}`)
    report.toolParts = await page.locator('article.message .part').count()
    await shot('08-sanitized')
    await control('inject', {})
    return { ...found, toolParts: report.toolParts }
  })

  await step('reload restores project and unsent draft, record by record', async () => {
    await page.click('#new-chat')
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === '新对话')
    await page.fill('#draft', 'unsent smoke draft')
    await sleep(500)
    const stored = (await dump()).map(([key, value]) => [key, value?.text?.length])
    assert(stored.some(([key, length]) => key === `alma.chat.draft.v1:new:${report.projectId}` && length === 18), `stored ${JSON.stringify(stored)}`)
    await page.reload()
    await waitOnline()
    await page.waitForFunction(() => document.querySelector('#draft')?.value === 'unsent smoke draft', null, { timeout: 15000 })
    assert((await text('#project-name')).trim() === projectName, `project after reload ${(await text('#project-name'))}`)
    await page.fill('#draft', '')
    await sleep(500)
    // A chosen model keeps its draft record on purpose; what must be gone is the unsent text.
    const cleared = await dump()
    const leftover = cleared.find(([key]) => key === `alma.chat.draft.v1:new:${report.projectId}`)
    assert(!leftover?.[1]?.text, `cleared draft still stores text: ${JSON.stringify(leftover ?? null)}`)
    await shot('09-restored')
    return stored
  })

  await step('a project task reports completion after orchestration closes and opens its reply in Orca', async () => {
    const dispatchMark = await mark()
    const model = report.sends[0].requested
    const marker = 'ORCA-SMOKE-PROJECT-TASK'
    const prompt = `Without using tools, write a plain text numbered list from 1 through 120. Write ${marker} on its own line at the end.`
    await page.click('#open-orchestration')
    await page.selectOption('#project-task-project', report.projectId)
    await page.selectOption('#project-task-model', model)
    await page.fill('#project-task-title', 'Orca smoke project task')
    await page.fill('#project-task-text', prompt)
    await page.click('#project-task-submit')
    const created = await settled('alma.thread.create', dispatchMark)
    assert(created?.ok, `project task conversation failed: ${created?.error}`)
    const id = created.result.id
    report.threads.projectTask = id
    assert(created.input.workspaceId === report.projectId && created.result.workspaceId === report.projectId, 'project task used a different project')
    assert(created.input.model === model, 'project task did not create with the selected model')
    const sent = await settled('alma.send', dispatchMark)
    const record = await sendRecord(sent, id, ['projectTaskTitle'])
    assert(sent.input.projectTaskTitle === 'Orca smoke project task', 'the project dispatch lost its title')
    assert(sent.input.prompt === prompt && record.requested === model, 'project task did not send its prompt with the selected model')
    assert((await since('alma.thread.create', dispatchMark)).length === 1, 'project dispatch created more than one conversation')
    assert((await since('alma.personal.dispatch', dispatchMark)).length === 0, 'project dispatch used the personal runtime')
    await page.locator('#project-task-receipt .project-task-open').waitFor()
    const queueTile = page.locator('[data-focus-key="overview:project-threads"]')
    const queued = page.locator('.project-thread-row').filter({ has: page.locator(`[data-focus-key="project-thread:${id}"]`) })
    await page.waitForFunction(({ key, project }) => {
      const open = document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`)
      const row = open?.closest('.project-thread-row')
      return row?.querySelector('.project-thread-state')?.textContent === '运行中'
        && row.querySelector('.agent-meta')?.textContent === project
    }, { key: `project-thread:${id}`, project: report.projectName }, { timeout: 15000 })
    await queueTile.press('Enter')
    assert(await page.evaluate(() => document.activeElement?.id === 'project-threads-heading'), 'the project tile did not focus its section')
    await page.click('#close-orchestration')
    await waitText('#dispatch-unread', '1', 60000)
    assert((await since('alma.history', dispatchMark)).every(entry => entry.input.threadId !== id), 'the task was opened before it reported completion')
    await page.click('#open-orchestration')
    await queued.waitFor({ state: 'detached', timeout: 15000 })
    await waitText('.project-task-receipt-title', '已完成「Orca smoke project task」')
    const result = page.locator('.dispatch-result-row').filter({ hasText: 'Orca smoke project task' })
    assert((await result.innerText()).includes('已完成'), 'Orca did not report the final outcome')
    const openMark = await mark()
    await result.getByRole('button', { name: /在 Orca 中查看/ }).press('Enter')
    const opened = await settled('alma.history', openMark)
    assert(opened?.ok && opened.input.threadId === id, 'the result opened a different conversation')
    assert((await since('alma.thread.open', openMark)).length === 0, 'the result asked to open native Alma')
    await waitReply(marker)
    const response = await fetch(`${baseUrl}/api/threads/${encodeURIComponent(id)}`)
    assert(response.ok, `Alma conversation read-back failed with HTTP ${response.status}`)
    const thread = await response.json()
    assert(thread.workspaceId === report.projectId, 'Alma stored the task in a different project')
    assert(thread.model === record.accepted && record.accepted === model, 'Alma routed the task to a different model')
    return { requested: record.requested, accepted: record.accepted }
  })

  await step('no request was refused for carrying undefined, and nothing unsafe was posted', async () => {
    const final = await state()
    report.refusals = final.refusals.length
    report.nonJsonPosts = final.nonJsonPosts.length
    assert(report.refusals === 0, `refused: ${JSON.stringify(final.refusals.map(entry => entry.error))}`)
    assert(report.nonJsonPosts === 0, `non-JSON posts: ${JSON.stringify(final.nonJsonPosts)}`)
    assert(report.pageErrors.length === 0, `page errors: ${JSON.stringify(report.pageErrors)}`)
    return { requests: final.requests.length, posts: final.posts.length }
  })

  await step('no tool ran in the disposable project', async () => {
    assert(report.toolParts === 0, `${report.toolParts} tool parts rendered`)
    return 'none'
  }, { soft: true })
} catch (error) {
  report.aborted = error.message
  await shot('99-aborted').catch(() => {})
} finally {
  // On a signal the handler owns the cleanup and the exit; this path must not race it.
  if (!stopping) {
    await cleanupWorkspace()
    await browser.close().catch(() => {})
    await smoke.close().catch(() => {})
  }
}

if (!stopping) {
  console.log('\n' + JSON.stringify(report, null, 2))
  console.log(`\nDisposable project: ${report.projectName} (${report.projectDir}) id=${report.projectId}; threads ${JSON.stringify(report.threads)}`)
  console.log(report.cleanup?.archived
    ? `Archived in Alma: ${report.cleanup.workspaceId} at ${report.cleanup.archivedAt} (reversible; folder kept)`
    : `Not archived: ${report.cleanup?.reason || report.cleanup?.error || 'unknown'}`)
  process.exit(report.steps.some(item => !item.ok) || report.aborted || report.cleanup?.ok === false ? 1 : 0)
}
