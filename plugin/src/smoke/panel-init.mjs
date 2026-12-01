#!/usr/bin/env node
// Regression for the HTML sidebar's dead composer.
//
// Orca's isolated-frame host wraps every plugin document with the frame shell and derives the frame
// surface from the document's entry path (`je()` in the packaged main chunk): a path listed under
// `contributes.customEditors` is served as `surface: 'editor'`. Because the panel and the custom
// editor share `src/chat.html`, the sidebar frame is handed the editor document facade too, and
// `orca.document.get()` there never settles (no editor document is ever delivered to a panel).
//
// `initialize()` must therefore never let that call gate the composer. This serves the real
// `chat.html`/`chat.mjs` with a `window.orca` shim in that exact shape: settings and storage answer,
// the worker does not, and the document facade hanging. After one pushed catalog event (the way a
// panel learns it is online) the composer must come alive and a typed draft must reach plugin
// storage. The same page without the document facade is the control. No Alma is contacted.
//
// Run from the plugin directory:
//   node src/smoke/panel-init.mjs
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const deps = process.env.ALMA_SMOKE_DEPS || '/tmp/alma-orca-ui-deps/node_modules'
const chrome = process.env.ALMA_SMOKE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const srcDir = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const { chromium } = require(join(deps, 'playwright'))

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }
const assets = new Map([
  ['/chat.css', 'chat.css'],
  ['/chat.mjs', 'chat.mjs'],
  ['/json.mjs', 'json.mjs'],
  ['/stream.mjs', 'stream.mjs'],
  ['/vendor/marked.esm.js', 'vendor/marked.esm.js']
])

// The panel-side shape of `window.orca`: no worker to answer and live settings/storage. `mode` picks
// the document facade: `panel` is the sidebar's real shape (the editor facade whose document never
// arrives), `editor` resolves as in a custom editor, `none` has no facade at all (control). A fourth
// mode, `messages`, keeps that facade and answers the calls the per-message actions need (history,
// status, models, and the three message requests) so their wiring can be exercised without Alma.
const shim = mode => `(() => {
  const listeners = new Map()
  const storage = new Map()
  const calls = []
  const never = () => new Promise(() => {})
  window.__smoke = {
    calls, storage,
    pushCatalog: (threads = [], workspaces = []) => { for (const fn of listeners.get('alma.catalog.changed') || []) fn({ threads, workspaces }) },
    hadSettings: () => calls.some(([kind]) => kind === 'settings'),
    askedForDocument: () => calls.some(([kind]) => kind === 'document'),
    requests: () => calls.filter(([kind]) => kind === 'request').map(([, name, input]) => [name, input])
  }
  window.orca = {
    api: { major: 1, minor: 6 }, locale: 'zh-CN', on: () => ({ dispose() {} }),
    plugin: {
      // Only the approval and search calls answer; everything else (the catalog, models, history)
      // hangs, which keeps the test independent of the worker and of Alma.
      request: async (name, input) => {
        calls.push(['request', name, input])
        if (name === 'alma.approvals') return [{ requestId: 'tool-approval-smoke-1', threadId: 't-smoke', source: 'bash', title: 'Allow Bash Command?', message: 'Execute command: touch x', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning', tool: 'touch x' }]
        if (name === 'alma.approval.respond') return { ok: true }
        if (name === 'alma.questions') return [{ requestId: 'user-question-smoke-1', threadId: 't-smoke', source: 'tool', title: 'Color', questions: [{ header: 'Color', question: 'Which color?', multiSelect: false, allowCustom: true, secret: false, options: [{ label: 'Red' }, { label: 'Blue', description: 'cool' }] }] }]
        if (name === 'alma.question.respond') return { ok: true }
        if (name === 'alma.search') return [{ id: 't-smoke', title: 'Smoke thread', workspaceId: null, workspaceName: 'Smoke project', model: null, updatedAt: 0, busy: false, matchCount: 3, hits: [{ messageId: 'm1', role: 'assistant', snippet: 'found in a message' }] }]
        ${mode === 'messages' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        if (name === 'alma.thread.open') return { opened: true }
        if (name === 'alma.history') {
          // The branch is the copied prefix of its parent, as Alma's own branch endpoint returns it.
          const branch = input?.threadId === 't-branch'
          const id = branch ? 't-branch' : 't-msg'
          return {
            thread: { id, title: branch ? 'Branch of Message actions' : 'Message actions', workspaceId: null, busy: false, updatedAt: branch ? 6 : 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: branch ? 't-msg' : null },
            before: null,
            messages: [
              { id: id + '--u1', role: 'user', at: 1, parts: [{ kind: 'text', text: 'first question' }] },
              { id: id + '--a1', role: 'assistant', at: 2, parts: [{ kind: 'text', text: 'first answer' }], ...(branch ? {} : { versionIndex: 1, versionCount: 3 }) },
              ...(branch ? [] : [{ id: id + '--a2', role: 'assistant', at: 3, parts: [{ kind: 'text', text: 'second answer' }] }])
            ]
          }
        }
        if (name === 'alma.message.version') return { changed: true }
        if (name === 'alma.message.regenerate') return { model: null, steered: false }
        if (name === 'alma.message.branch') return { id: 't-branch', title: 'Branch of Message actions', workspaceId: null, busy: false, updatedAt: 6, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: 't-msg' }
        ` : ''}
        ${mode === 'attachments' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        if (name === 'alma.history') return {
          thread: { id: 't-attach', title: 'Attachments', workspaceId: 'w1', busy: false, updatedAt: 4, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null },
          before: null,
          messages: [
            { id: 't-attach--u1', role: 'user', at: 1, parts: [
              { kind: 'text', text: 'look at these' },
              { kind: 'attachment', text: 'shot.png', mediaType: 'image/png', image: '/api/gallery/cache/upload-smoke.png' },
              { kind: 'attachment', text: 'report.pdf', mediaType: 'application/pdf' }
            ] }
          ]
        }
        if (name === 'alma.attachment.image') return { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }
        if (name === 'alma.attachment.inspect') {
          const path = String(input?.paths?.[0] || '')
          if (/missing/.test(path)) return { attachments: [], problems: [{ path, error: '文件不存在或无法读取' }] }
          const image = /\\.(png|jpe?g|gif|webp|svg)$/i.test(path)
          return { attachments: [{ path, name: path.split('/').pop(), mediaType: image ? 'image/png' : 'application/pdf', kind: image ? 'image' : 'file', size: 2048 }], problems: [] }
        }
        ` : ''}
        return never()
      },
      on: (name, listener) => {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name).add(listener)
        return { dispose() { listeners.get(name)?.delete(listener) } }
      }
    },
    storage: {
      get: async key => { calls.push(['get', key]); return storage.has(key) ? storage.get(key) : null },
      set: async (key, value) => { calls.push(['set', key, value]); storage.set(key, value) },
      delete: async key => { calls.push(['delete', key]); storage.delete(key) },
      keys: async () => { calls.push(['keys']); return [...storage.keys()] },
      onDidChange: () => ({ dispose() {} })
    },
    settings: { get: async () => { calls.push(['settings']); return {} } },
    shell: { openExternal: async () => ({ opened: true }) },
    ${mode === 'none' ? '' : `document: {
      get: () => { calls.push(['document']); ${mode === 'editor'
        ? `return Promise.resolve({ version: 1, readOnly: false, content: { kind: 'text', text: '' } })`
        : 'return never()'} },
      onDidChange: () => ({ dispose() {} }),
      applyEdit: never,
      session: () => { throw new Error('not an editor') }
    }`}
  }
})()`

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  try {
    if (url.pathname === '/' || url.pathname === '/chat.html') {
      const mode = ['panel', 'editor', 'none', 'messages', 'attachments'].includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'panel'
      const html = await readFile(join(srcDir, 'chat.html'), 'utf8')
      // The real panel is served with the frame shell in <head>; the shim plays that role here.
      const body = html.replace('</head>', `<script>${shim(mode)}</script>\n</head>`)
      response.writeHead(200, { 'content-type': mime['.html'] })
      response.end(body)
      return
    }
    const file = assets.get(url.pathname)
    if (!file) { response.writeHead(404); response.end(); return }
    const body = await readFile(join(srcDir, file))
    response.writeHead(200, { 'content-type': mime[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' })
    response.end(body)
  } catch (error) {
    response.writeHead(500, { 'content-type': 'text/plain' })
    response.end(String(error))
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch({ executablePath: chrome, headless: true })
let failed = false
const labels = {
  panel: 'editor document facade that never settles (sidebar)',
  editor: 'editor document facade that resolves (custom editor)',
  none: 'no document facade (control)',
  messages: 'per-message actions with a history-bearing worker shim',
  attachments: 'attachments with a history-bearing worker shim'
}
async function check(mode) {
  const label = labels[mode]
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=${mode}`, { waitUntil: 'load' })
    // A panel learns it is online from a pushed catalog; that render is what disables the composer
    // when initialization never finished.
    const disabled = await page.evaluate(() => { window.__smoke.pushCatalog(); return document.querySelector('#choose-model').disabled })
    if (disabled) {
      failed = true
      console.error(`FAIL  ${label}: choose-model disabled after a catalog push`)
      return
    }
    console.log(`ok    ${label}: composer initialized`)
    const settings = await page.evaluate(() => window.__smoke.hadSettings())
    if (!settings) {
      failed = true
      console.error(`FAIL  ${label}: initialize never read settings`)
      return
    }
    if (mode !== 'none') {
      const asked = await page.evaluate(() => window.__smoke.askedForDocument())
      if (!asked) {
        failed = true
        console.error(`FAIL  ${label}: the editor subscription signal was never sent`)
        return
      }
    }
    await page.fill('#draft', 'smoke draft')
    const saved = await page.waitForFunction(() => (window.__smoke?.calls || []).some(([kind, key, value]) =>
      kind === 'set' && typeof key === 'string' && value && value.text === 'smoke draft'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!saved) {
      failed = true
      console.error(`FAIL  ${label}: the draft never reached plugin storage`)
    } else {
      console.log(`ok    ${label}: typed draft persisted to plugin storage`)
    }
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}
// A pending tool approval is fetched at startup and drawn above the composer; the deny button must
// post exactly one decision and remove the settled card.
async function checkApprovals() {
  const label = 'tool approvals'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=panel`, { waitUntil: 'load' })
    const shown = await page.waitForSelector('.approval', { timeout: 5000 }).then(() => true, () => false)
    if (!shown) {
      failed = true
      console.error(`FAIL  ${label}: a pending request did not render`)
      return
    }
    const title = await page.textContent('.approval-title')
    if (title !== 'Allow Bash Command?') {
      failed = true
      console.error(`FAIL  ${label}: unexpected title ${JSON.stringify(title)}`)
      return
    }
    await page.click('.approval-deny')
    const posted = await page.waitForFunction(() => (window.__smoke.requests() || [])
      .some(([name, input]) => name === 'alma.approval.respond' && input?.action === 'deny'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!posted) {
      failed = true
      console.error(`FAIL  ${label}: deny was not posted to the worker`)
      return
    }
    const gone = await page.waitForFunction(() => !document.querySelector('.approval'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!gone) {
      failed = true
      console.error(`FAIL  ${label}: the settled card stayed on screen`)
      return
    }
    console.log(`ok    ${label}: a pending request renders and deny posts one decision`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// The search box filters titles locally, then asks the worker for message matches; a hit opens its
// thread even when the catalog has not listed it.
async function checkSearch() {
  const label = 'message search'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=panel`, { waitUntil: 'load' })
    // At this width the sidebar is off-canvas: open it before typing into its search box.
    await page.click('#show-explorer')
    await page.fill('#thread-search', 'found')
    const shown = await page.waitForSelector('.search-hit', { timeout: 5000 }).then(() => true, () => false)
    if (!shown) {
      failed = true
      console.error(`FAIL  ${label}: a message match did not render`)
      return
    }
    const text = await page.textContent('.search-hit')
    if (!text.includes('Smoke thread') || !text.includes('found in a message')) {
      failed = true
      console.error(`FAIL  ${label}: unexpected hit text ${JSON.stringify(text)}`)
      return
    }
    const asked = await page.evaluate(() => (window.__smoke.requests() || []).some(([name, input]) => name === 'alma.search' && input?.query === 'found'))
    if (!asked) {
      failed = true
      console.error(`FAIL  ${label}: the worker was not asked to search`)
      return
    }
    await page.click('.search-hit')
    const opened = await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Smoke thread', null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!opened) {
      failed = true
      console.error(`FAIL  ${label}: the hit did not open its thread`)
      return
    }
    // Clearing the box must also drop the matches, not leave them under an empty query. Choosing a
    // thread closed the drawer at this width, so open it again first.
    await page.click('#show-explorer')
    await page.fill('#thread-search', '')
    const cleared = await page.waitForFunction(() => !document.querySelector('.search-results'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!cleared) {
      failed = true
      console.error(`FAIL  ${label}: cleared query left its results on screen`)
      return
    }
    console.log(`ok    ${label}: a hit renders, reaches the worker, opens its thread, and clears with the query`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// A pushed catalog draws the sidebar-pin and favorite sections above the projects, without
// repeating a pinned thread among the favorites.
async function checkFlags() {
  const label = 'pins and favorites'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=panel`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([
      { id: 't-pin', title: 'Pinned chat', workspaceId: null, busy: false, updatedAt: 3, model: null, favorite: true, favoritePinned: true, favoriteOrder: 1, pinSlot: 1 },
      { id: 't-fav', title: 'Favorite chat', workspaceId: null, busy: false, updatedAt: 2, model: null, favorite: true, favoritePinned: false, favoriteOrder: null, pinSlot: null }
    ]))
    const sections = await page.waitForFunction(() => {
      const found = [...document.querySelectorAll('.flag-section')].map(section => section.textContent)
      return found.length === 2 ? found : null
    }, null, { timeout: 5000 }).then(handle => handle.jsonValue(), () => null)
    if (!sections) {
      failed = true
      console.error(`FAIL  ${label}: the pinned and favorite sections did not render`)
      return
    }
    if (!sections[0].includes('已固定') || !sections[0].includes('Pinned chat')) {
      failed = true
      console.error(`FAIL  ${label}: unexpected pinned section ${JSON.stringify(sections[0])}`)
      return
    }
    if (!sections[1].includes('收藏') || !sections[1].includes('Favorite chat') || sections[1].includes('Pinned chat')) {
      failed = true
      console.error(`FAIL  ${label}: unexpected favorite section ${JSON.stringify(sections[1])}`)
      return
    }
    console.log(`ok    ${label}: pinned and favorite sections render, pinned not repeated`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// A pending `AskUserQuestion` is drawn above the composer; submit stays disabled until the question
// is answered, and the card disappears once the worker accepts the response.
async function checkQuestions() {
  const label = 'user questions'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=panel`, { waitUntil: 'load' })
    const shown = await page.waitForSelector('.question', { timeout: 5000 }).then(() => true, () => false)
    if (!shown) {
      failed = true
      console.error(`FAIL  ${label}: a pending question did not render`)
      return
    }
    const text = await page.textContent('.question')
    if (!text.includes('Color') || !text.includes('Which color?') || !text.includes('Blue')) {
      failed = true
      console.error(`FAIL  ${label}: unexpected card text ${JSON.stringify(text)}`)
      return
    }
    if (!(await page.isDisabled('.question-submit'))) {
      failed = true
      console.error(`FAIL  ${label}: submit was enabled before an answer`)
      return
    }
    await page.click('.question-option')
    const picked = await page.getAttribute('.question-option', 'aria-pressed')
    if (picked !== 'true' || (await page.isDisabled('.question-submit'))) {
      failed = true
      console.error(`FAIL  ${label}: picking an option did not enable submit`)
      return
    }
    await page.click('.question-submit')
    const posted = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.question.respond' && input?.action === 'accept' && input?.answers?.[0]?.selected?.[0] === 'Red'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!posted) {
      failed = true
      console.error(`FAIL  ${label}: the answer was not posted to the worker`)
      return
    }
    const gone = await page.waitForFunction(() => !document.querySelector('.question'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!gone) {
      failed = true
      console.error(`FAIL  ${label}: the answered card stayed on screen`)
      return
    }
    console.log(`ok    ${label}: a pending question renders, gates submit, and posts the answer`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Per-message actions: a message with alternatives draws version arrows, every user or assistant
// message offers retry/regenerate and branch, and a branch lands in the sidebar marked with its
// parent. The `messages` shim answers the calls these actions make, so the wiring is exercised here.
async function checkMessages() {
  const label = 'message actions'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  try {
    await page.goto(`${origin}/chat.html?mode=messages`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [{ id: 't-msg', title: 'Message actions', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }],
      [{ id: 'w1', name: 'Smoke project', path: '', default: true, extra: false }]
    ))
    // At this width the sidebar is off-canvas; open the project group and pick the thread.
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.click('.project-threads .nav-item')
    const drawn = await page.waitForFunction(() => document.querySelectorAll('.message').length === 3, null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!drawn) {
      failed = true
      console.error(`FAIL  ${label}: the thread's messages did not render`)
      return
    }
    const versions = await page.textContent('.message[data-message-id="t-msg--a1"] .message-versions').catch(() => null)
    if (versions !== '‹2/3›') {
      failed = true
      console.error(`FAIL  ${label}: unexpected version control ${JSON.stringify(versions)}`)
      return
    }
    await page.locator('.message[data-message-id="t-msg--a1"] .message-versions .message-action').nth(1).click()
    const switched = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.message.version' && input?.threadId === 't-msg' && input?.messageId === 't-msg--a1' && input?.direction === 'next'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!switched) {
      failed = true
      console.error(`FAIL  ${label}: the next-version arrow did not reach the worker`)
      return
    }
    await page.locator('.message[data-message-id="t-msg--a2"] .message-action').last().click()
    const branched = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.message.branch' && input?.threadId === 't-msg' && input?.messageId === 't-msg--a2'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!branched) {
      failed = true
      console.error(`FAIL  ${label}: the branch action did not reach the worker`)
      return
    }
    const marked = await page.waitForFunction(() => {
      const mark = document.querySelector('.branch-mark')
      return mark && mark.title === '分支自：Message actions'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!marked) {
      failed = true
      console.error(`FAIL  ${label}: the new branch is not marked in the sidebar`)
      return
    }
    // Branching switches to the new thread, so the regenerate is taken from the copy it holds.
    await page.locator('.message[data-message-id="t-branch--a1"] .message-action').first().click()
    const regenerated = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.message.regenerate' && input?.threadId === 't-branch' && input?.messageId === 't-branch--a1'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!regenerated) {
      failed = true
      console.error(`FAIL  ${label}: regenerate did not reach the worker`)
      return
    }
    const extra = (await asked('alma.message.regenerate')).length
    if (extra !== 1) {
      failed = true
      console.error(`FAIL  ${label}: regenerate was posted ${extra} times`)
      return
    }
    console.log(`ok    ${label}: version arrows switch, branch marks the new thread, regenerate targets its message once`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Attachments: the composer adds a local path, shows it as a chip, drops it again, and the transcript
// draws a gallery image through the worker's data: URL. The `attachments` shim answers the two
// attachment calls and a history that already holds one image and one file.
async function checkAttachments() {
  const label = 'attachments'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=attachments`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [{ id: 't-attach', title: 'Attachments', workspaceId: 'w1', busy: false, updatedAt: 4, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }],
      [{ id: 'w1', name: 'Smoke project', path: '', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.click('.project-threads .nav-item')
    // The transcript image is fetched from the worker and drawn from its data: URL.
    const drawn = await page.waitForFunction(() => {
      const image = document.querySelector('.message .attachment-image')
      return image && image.src.startsWith('data:image/png')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!drawn) {
      failed = true
      console.error(`FAIL  ${label}: the gallery image was not drawn from a data: URL`)
      return
    }
    const asked = await page.evaluate(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.attachment.image' && input?.image === '/api/gallery/cache/upload-smoke.png'))
    if (!asked) {
      failed = true
      console.error(`FAIL  ${label}: the image was not requested by its gallery path`)
      return
    }
    const file = await page.textContent('.message .part')
    if (!file || !file.includes('report.pdf')) {
      failed = true
      console.error(`FAIL  ${label}: the non-image attachment lost its label ${JSON.stringify(file)}`)
      return
    }
    // Add a path through the popover: one chip, and the send button comes alive without text.
    await page.click('#attach')
    await page.fill('#attach-path', '/tmp/shot.png')
    await page.click('#attach-add')
    const chip = await page.waitForSelector('.attachment-chip', { timeout: 5000 }).then(() => true, () => false)
    if (!chip) {
      failed = true
      console.error(`FAIL  ${label}: the added path did not become a chip`)
      return
    }
    const name = await page.textContent('.attachment-name')
    if (name !== 'shot.png') {
      failed = true
      console.error(`FAIL  ${label}: unexpected chip label ${JSON.stringify(name)}`)
      return
    }
    if (await page.isDisabled('#send')) {
      failed = true
      console.error(`FAIL  ${label}: send stayed disabled with an attachment and no text`)
      return
    }
    // A bad path reports its reason and adds nothing.
    await page.click('#attach')
    await page.fill('#attach-path', '/tmp/missing.pdf')
    await page.click('#attach-add')
    const problem = await page.waitForFunction(() => {
      const error = document.querySelector('#attach-error')
      return error && !error.hidden && error.textContent.includes('文件不存在')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!problem) {
      failed = true
      console.error(`FAIL  ${label}: a bad path did not report its reason`)
      return
    }
    if (await page.locator('.attachment-chip').count() !== 1) {
      failed = true
      console.error(`FAIL  ${label}: a bad path still added a chip`)
      return
    }
    // Close the popover before touching the chip underneath it.
    await page.press('#attach-path', 'Escape')
    await page.click('.attachment-remove')
    const cleared = await page.waitForFunction(() => document.querySelector('#attachments').hidden, null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!cleared) {
      failed = true
      console.error(`FAIL  ${label}: removing the chip did not hide the strip`)
      return
    }
    console.log(`ok    ${label}: a path becomes a chip, a bad path is explained, and a gallery image draws from data:`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

try {
  await check('panel')
  await check('editor')
  await check('none')
  await checkApprovals()
  await checkQuestions()
  await checkSearch()
  await checkFlags()
  await checkMessages()
  await checkAttachments()
} finally {
  await browser.close()
  await new Promise(resolve => server.close(resolve))
}
process.exit(failed ? 1 : 0)
