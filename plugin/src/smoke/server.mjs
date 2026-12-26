// Local host for the Alma chat panel smoke run: serves the panel's real files with a `window.orca`
// shim whose `plugin.request` reaches the real `src/worker.ts` over HTTP, once activated against a real
// Alma at `baseUrl`. Used only by `run.mjs`, from source; it is not part of the install bundle and
// nothing here ships with the plugin.
//
// Because it routes into a real Alma, it is closed to everything but the one page it serves: it
// listens on 127.0.0.1 only, answers only its own host and origin, takes POST + application/json on
// every control route, and serves an allowlist of the workbench's files. The shim enforces what
// Orca's host enforces (an input or posted payload carrying `undefined` is refused with
// `invalid_params`), and fault injection happens at the RPC layer, so Alma itself only ever receives
// the smoke's own harmless prompts.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.md': 'text/plain; charset=utf-8' }
const assets = new Map([
  ['/', 'chat.html'], ['/chat.html', 'chat.html'], ['/chat.css', 'chat.css'], ['/chat.mjs', 'chat.mjs'], ['/json.mjs', 'json.mjs'], ['/stream.mjs', 'stream.mjs'],
  ['/review-ui.mjs', 'review-ui.mjs'],
  ['/vendor/marked.esm.js', 'vendor/marked.esm.js'], ['/vendor/marked.LICENSE.md', 'vendor/marked.LICENSE.md']
])
const controls = new Set([
  '/__smoke/rpc', '/__smoke/state', '/__smoke/storage-dump', '/__smoke/storage/get', '/__smoke/storage/set', '/__smoke/storage/delete',
  '/__smoke/storage/keys', '/__smoke/settings', '/__smoke/external', '/__smoke/fail-next-send', '/__smoke/offline', '/__smoke/inject',
  '/__smoke/event'
])

// The first path at which a value holds `undefined`, or '' when it is pure JSON.
export function undefinedMember(value, path = 'input') {
  if (value === undefined) return path
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = undefinedMember(value[index], `${path}[${index}]`)
      if (found) return found
    }
    return ''
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) return `${path}.${key}`
      const found = undefinedMember(item, `${path}.${key}`)
      if (found) return found
    }
  }
  return ''
}

const refuse = (code, message) => Object.assign(new Error(message), { code })

const shim = `(() => {
  const listeners = new Map()
  const storageListeners = new Set()
  const post = async (url, body) => {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const data = await response.json()
    if (data.error) throw Object.assign(new Error(data.error.message), { code: data.error.code })
    return data.value
  }
  const events = new EventSource('/__smoke/events')
  events.addEventListener('post', event => {
    const { event: name, payload } = JSON.parse(event.data)
    for (const listener of listeners.get(name) || []) { try { listener(payload) } catch (error) { console.error(error) } }
  })
  events.addEventListener('storage', event => { for (const listener of storageListeners) listener(JSON.parse(event.data)) })
  window.orca = {
    api: 'smoke', locale: 'zh-CN', host: {}, on: () => ({ dispose() {} }),
    plugin: {
      request: (name, input = {}) => post('/__smoke/rpc', { name, input }),
      on: (name, listener) => {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name).add(listener)
        return { dispose() { listeners.get(name)?.delete(listener) } }
      }
    },
    storage: {
      get: key => post('/__smoke/storage/get', { key }),
      set: (key, value) => post('/__smoke/storage/set', { key, value }),
      delete: key => post('/__smoke/storage/delete', { key }),
      keys: () => post('/__smoke/storage/keys', {}),
      onDidChange: listener => { storageListeners.add(listener); return { dispose() { storageListeners.delete(listener) } } }
    },
    settings: { get: async key => { const all = await post('/__smoke/settings', {}); return key === undefined ? all : all[key] } },
    shell: { openExternal: async url => { await post('/__smoke/external', { url }); return { opened: true } } }
  }
})()`

export async function startSmokeServer({ pluginDir, baseUrl, port = 0 }) {
  const srcDir = join(pluginDir, 'src')
  const state = {
    requests: [], posts: [], hostCalls: [], external: [],
    storage: new Map(), settings: { baseUrl, pollSeconds: 3, defaultProject: '', defaultModel: '', notifyOnDone: false },
    failNextSend: 0, inject: {}, refusals: [], nonJsonPosts: []
  }
  const clients = new Set()
  let counter = 0
  const broadcast = (type, data) => {
    for (const client of clients) client.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  // The real worker, activated once with the part of OrcaWorkerApi it uses.
  const handlers = new Map()
  const commands = new Map()
  const worker = await import(pathToFileURL(join(srcDir, 'worker.ts')).href)
  worker.default({
    settings: { get: async key => state.settings[key] },
    panels: {
      handle: (name, handler) => handlers.set(name, handler),
      post: (event, payload) => {
        const bad = undefinedMember(payload, 'payload')
        if (bad) state.nonJsonPosts.push({ event, member: bad })
        state.posts.push({ event, payload, t: Date.now() })
        broadcast('post', { event, payload })
      }
    },
    host: {
      call: async (method, params) => {
        state.hostCalls.push({ method, params, t: Date.now() })
        return method === 'notifications.show' ? { delivered: true } : { ok: true }
      }
    },
    commands: { register: (id, handler) => commands.set(id, handler) },
    storage: {
      get: async key => state.storage.get(key) ?? null,
      set: async (key, value) => { state.storage.set(key, value); broadcast('storage', { key }) }
    },
    log: (...parts) => console.error('[worker]', ...parts)
  })

  // Fault injection around what the real handler does, never sent to Alma: `inject.older` makes the
  // tail of one thread report a cursor (so the panel offers "加载更早消息") and answers the older
  // request for that cursor with one synthetic page, since the cursor exists nowhere but here.
  const injected = (name, input, page) => {
    if (name !== 'alma.history' || !page) return page
    if (state.inject.xss === input.threadId && !input.before) {
      return { ...page, messages: [...page.messages, { id: 'smoke-xss', role: 'assistant', at: Date.now(), parts: [{ kind: 'text', text: state.inject.xssText }] }] }
    }
    if (state.inject.older?.threadId === input.threadId && !input.before) return { ...page, before: state.inject.older.cursor }
    return page
  }
  const olderPage = (name, input) => {
    if (name !== 'alma.history' || !state.inject.older || input?.before !== state.inject.older.cursor) return null
    const thread = state.requests.findLast(entry => entry.name === 'alma.history' && entry.ok && entry.result?.thread?.id === input.threadId)?.result.thread
      ?? state.requests.findLast(entry => entry.name === 'alma.catalog' && entry.ok)?.result?.threads?.find(item => item.id === input.threadId)
      ?? { id: input.threadId }
    return { thread, messages: [{ id: 'smoke-older', role: 'user', at: Date.now(), parts: [{ kind: 'text', text: 'SMOKE-OLDER-PAGE' }] }], before: null }
  }

  const rpc = async (name, input) => {
    const entry = { id: ++counter, name, input, t: Date.now() }
    state.requests.push(entry)
    const started = performance.now()
    try {
      const bad = undefinedMember(input)
      if (bad) {
        state.refusals.push(entry)
        throw refuse('invalid_params', `${name}: ${bad} is undefined; Orca refuses this request`)
      }
      if (name === 'alma.send' && state.failNextSend > 0) {
        state.failNextSend--
        entry.injected = true
        throw refuse('action_failed', 'Alma HTTP 503：smoke injected failure')
      }
      const synthetic = olderPage(name, input)
      if (synthetic) {
        entry.ok = true
        entry.injected = true
        entry.result = synthetic
        return synthetic
      }
      const handler = handlers.get(name)
      if (!handler) throw refuse('unknown_method', `no panel handler named ${name}`)
      const result = await handler(input ?? {}, { panel: { contributionId: 'alma' }, signal: new AbortController().signal })
      entry.ok = true
      const shown = injected(name, input ?? {}, result)
      if (shown !== result) entry.injected = true
      entry.result = result
      return shown
    } catch (error) {
      entry.ok = false
      entry.error = error.message
      entry.code = error.code
      throw error
    } finally {
      entry.ms = Math.round(performance.now() - started)
    }
  }

  const json = (response, status, value) => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify(value))
  }
  const body = async request => {
    let text = ''
    for await (const chunk of request) text += chunk
    return text ? JSON.parse(text) : {}
  }
  const server = createServer(async (request, response) => {
    try {
      const own = `127.0.0.1:${server.address().port}`
      // Only the page this host serves may talk to it: anything else on the machine could otherwise send to Alma.
      if (request.headers.host !== own) return json(response, 403, { error: 'unknown host' })
      if ((request.headers.origin && request.headers.origin !== `http://${own}`) || request.headers['sec-fetch-site'] === 'cross-site') {
        return json(response, 403, { error: 'cross-origin requests are refused' })
      }
      const url = new URL(request.url, `http://${own}`)
      if (controls.has(url.pathname)) {
        if (request.method !== 'POST' || !/^application\/json\b/.test(request.headers['content-type'] || '')) {
          return json(response, 415, { error: 'POST with application/json required' })
        }
        const data = await body(request)
        if (url.pathname === '/__smoke/rpc') {
          try { json(response, 200, { value: await rpc(data.name, data.input) }) } catch (error) { json(response, 200, { error: { code: error.code || 'action_failed', message: error.message } }) }
        } else if (url.pathname === '/__smoke/state') json(response, 200, { ...state, storage: [...state.storage.keys()] })
        else if (url.pathname === '/__smoke/storage-dump') json(response, 200, [...state.storage])
        else if (url.pathname === '/__smoke/storage/get') json(response, 200, { value: state.storage.get(data.key) ?? null })
        else if (url.pathname === '/__smoke/storage/set') {
          state.storage.set(data.key, data.value)
          broadcast('storage', { key: data.key })
          json(response, 200, { value: { ok: true } })
        } else if (url.pathname === '/__smoke/storage/delete') {
          state.storage.delete(data.key)
          broadcast('storage', { key: data.key })
          json(response, 200, { value: { ok: true } })
        } else if (url.pathname === '/__smoke/storage/keys') json(response, 200, { value: [...state.storage.keys()] })
        else if (url.pathname === '/__smoke/settings') json(response, 200, { value: state.settings })
        else if (url.pathname === '/__smoke/external') { state.external.push(data.url); json(response, 200, { value: { opened: true } }) }
        else if (url.pathname === '/__smoke/fail-next-send') { state.failNextSend = data.count ?? 1; json(response, 200, { value: state.failNextSend }) }
        else if (url.pathname === '/__smoke/offline') {
          state.settings.baseUrl = data.on ? 'http://127.0.0.1:9' : baseUrl
          json(response, 200, { value: state.settings.baseUrl })
        } else if (url.pathname === '/__smoke/inject') { state.inject = data; json(response, 200, { value: true }) }
        else if (url.pathname === '/__smoke/event') {
          // Push one panel event into the page, exactly as a worker post would. Used for synthetic
          // approvals so a smoke step can check the card without touching any real pending request.
          if (typeof data.event !== 'string' || !data.event.startsWith('alma.')) {
            return json(response, 400, { error: 'alma.* event name required' })
          }
          broadcast('post', { event: data.event, payload: data.payload })
          json(response, 200, { value: true })
        }
        return
      }
      if (request.method !== 'GET') return json(response, 405, { error: 'GET required' })
      if (url.pathname === '/__smoke/events') {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
        response.write(': connected\n\n')
        clients.add(response)
        request.on('close', () => clients.delete(response))
        return
      }
      if (url.pathname === '/__smoke/shim.js') {
        response.writeHead(200, { 'content-type': mime['.js'], 'cache-control': 'no-store' })
        return response.end(shim)
      }
      // The panel's own files, by name only, with the shim installed before its module runs.
      const asset = assets.get(url.pathname)
      if (!asset) return json(response, 404, { error: 'not found' })
      let content = await readFile(join(srcDir, asset))
      if (extname(asset) === '.html') content = Buffer.from(content.toString().replace('<script type="module"', '<script src="/__smoke/shim.js"></script>\n<script type="module"'))
      response.writeHead(200, { 'content-type': mime[extname(asset)] || 'application/octet-stream', 'cache-control': 'no-store' })
      response.end(content)
    } catch (error) {
      json(response, 500, { error: error.message })
    }
  })
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const close = () => new Promise(resolve => { for (const client of clients) client.end(); server.close(() => resolve()) })
  return { origin, state, rpc, close, commands, deactivate: worker.deactivate }
}
