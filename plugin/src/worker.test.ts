// Worker contract tests against a recorded stand-in for Alma's HTTP API and a fake WebSocket:
// nothing here reaches a running Alma. Run with `orca plugin test .`
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const base = 'http://alma.test'
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

type Route = { status?: number; body: unknown; contentType?: string; empty?: boolean }
// `body` is the JSON body for a JSON request and the raw bytes for an upload, so a test can check both.
type Call = { url: string; path: string; method: string; body: unknown; headers: Record<string, string>; bytes?: Buffer }

// A frame can still send null or a number where the kit's overloads promise a string; the cast keeps
// such an input checkable, and the tests prove the worker refuses it before anything reaches Alma.
const bad = <T>(value: unknown) => value as T

// Enough of WebSocket for the worker: opens on the next tick, or fails; records what is sent.
class FakeSocket extends EventTarget {
  static readonly OPEN = 1
  static instances: FakeSocket[] = []
  static fail = false
  readonly sent: string[] = []
  readyState = 0
  constructor(readonly url: string) {
    super()
    FakeSocket.instances.push(this)
    setTimeout(() => {
      if (FakeSocket.fail) {
        this.readyState = 3
        this.dispatchEvent(new Event('error'))
        this.dispatchEvent(new Event('close'))
      } else {
        this.readyState = 1
        this.dispatchEvent(new Event('open'))
      }
    }, 0)
  }
  send(data: string) { this.sent.push(data) }
  close() { this.readyState = 3; setTimeout(() => this.dispatchEvent(new Event('close')), 0) }
  emit(type: string, data: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type, data }) })) }
  // Approval sockets carry their payload at the top level (`{type:"show", request}`), not under `data`.
  emitFrame(frame: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) })) }
}

type Handler = (body: any, url: URL) => Route | Promise<Route>
type Mounted = { worker: Awaited<ReturnType<typeof mountWorker>>; host: ReturnType<typeof mockHost>; calls: Call[] }
const mounted: Mounted[] = []
const realFetch = globalThis.fetch
const realSocket = globalThis.WebSocket
const realHome = process.env.HOME

afterEach(async () => {
  for (const { worker } of mounted.splice(0)) await worker.deactivate()
  globalThis.fetch = realFetch
  globalThis.WebSocket = realSocket
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

const workspaces = [
  { id: 'w1', name: 'Orca Smoke', path: '/tmp/orca-smoke', isDefault: true },
  { id: 'w2', name: 'Archived', path: '/tmp/archived', archivedAt: '2026-01-01T00:00:00.000Z' }
]
const threads = [
  { id: 't1', title: 'First', workspaceId: 'w1', isGenerating: true, updatedAt: '2026-02-02T00:00:00.000Z', model: 'p:m1' },
  { id: 't2', title: '', workspaceId: null, updatedAt: '2026-03-03T00:00:00.000Z' }
]
const ok = (body: unknown, status = 200): Route => ({ status, body })

// `online: false` for the tests about Alma being unreachable; otherwise a failed load at activation is a bug in the test's routes.
async function mount(routes: [RegExp, Handler][], settings: Record<string, unknown> = {}, options: { failSocket?: boolean; online?: boolean; storage?: Record<string, any> } = {}): Promise<Mounted> {
  const calls: Call[] = []
  FakeSocket.instances = []
  FakeSocket.fail = !!options.failSocket
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method || 'GET'
    const raw = init?.body
    const bytes = raw instanceof Uint8Array ? Buffer.from(raw) : undefined
    const body = typeof raw === 'string' ? JSON.parse(raw) : undefined
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries((init?.headers as Record<string, string>) || {})) headers[key.toLowerCase()] = value
    calls.push({ url: url.href, path: url.pathname + url.search, method, body, headers, ...(bytes && { bytes }) })
    const route = routes.find(([matcher]) => matcher.test(`${method} ${url.pathname}`))
    const result = route ? await route[1](body, url) : { status: 404, body: { error: `no route for ${method} ${url.pathname}` } }
    // A string body is sent verbatim: Alma's approval list can carry raw newlines, which is invalid
    // JSON, and the test that covers that repair needs the bytes on the wire to stay as they are.
    // A byte body (an image from the gallery) is passed through untouched.
    const payload = typeof result.body === 'string' ? result.body : result.body instanceof Uint8Array ? result.body : JSON.stringify(result.body)
    const contentType = (result as { contentType?: string }).contentType || 'application/json'
    // A 204 carries no body at all; Response refuses one even when it is empty.
    const responseBody = (result as { empty?: boolean }).empty ? null : payload as BodyInit
    return new Response(responseBody, { status: result.status ?? 200, headers: { 'content-type': contentType } })
  }) as typeof fetch
  const host = mockHost({ settings: { baseUrl: base, ...settings }, ...(options.storage && { storage: options.storage }) })
  const worker = await mountWorker(main, { host })
  const entry = { worker, host, calls }
  mounted.push(entry)
  // The worker fetches the catalog as it activates: let that land before a test reads the call log.
  const failure = await worker.request('alma.catalog').then(() => null, (error: Error) => error.message)
  if (options.online !== false && failure) throw new Error(`the catalog did not load at activation: ${failure}`)
  await sleep(5)
  return entry
}

// The catalog the worker fetches as it activates.
const catalogRoutes = (): [RegExp, Handler][] => [
  [/^GET \/api\/workspaces$/, () => ok(workspaces)],
  [/^GET \/api\/threads$/, () => ok(threads)]
]
// The newest thread-events socket: a reconnect makes a new one.
const threadSocket = () => FakeSocket.instances.filter(item => item.url === 'ws://alma.test/ws/threads').at(-1)!
const approvalSocket = () => FakeSocket.instances.filter(item => item.url === 'ws://alma.test/ws/handoff/tool-approvals').at(-1)!
const questionSocket = () => FakeSocket.instances.filter(item => item.url === 'ws://alma.test/ws/handoff/user-questions').at(-1)!
const posts = (entry: Mounted, event: string) => entry.worker.posts.filter(post => post.event === event).map(post => JSON.stringify(post.payload))

test('alma.catalog maps workspaces and threads, and everything posted is JSON', async () => {
  const entry = await mount(catalogRoutes())
  const { worker, host, calls } = entry
  const catalog = await worker.request('alma.catalog', {})
  // The archived workspace in the fixture never reaches the directory: it is not a project Alma
  // would show, and its threads are dropped with it.
  assert.deepEqual(catalog.workspaces, [
    { id: 'w1', name: 'Orca Smoke', path: '/tmp/orca-smoke', default: true, extra: false }
  ])
  const { threads: listed } = catalog as { threads: { id: string; busy: boolean; title: string; favorite: boolean }[] }
  assert.deepEqual(listed.map(t => [t.id, t.busy, t.title, t.favorite]), [['t2', false, '未命名会话', false], ['t1', true, 'First', false]])
  assert.match(calls[0].url, /^http:\/\/alma\.test\/api\/workspaces\?/)
  assert.ok(calls[0].url.includes('includeHiddenTemporary=true') && calls[0].url.includes('includeWorktrees=true'))
  assert.ok(!calls[0].url.includes('includeArchived'))
  assert.ok(posts(entry, 'alma.connection').includes('{"online":true}'))
  assert.equal(posts(entry, 'alma.catalog.changed').length, 1)
  assert.deepEqual(worker.refusals, [])
  assert.ok(host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 1'))
})

test('alma.catalog drops archived and deleted-project threads but keeps unclassified ones', async () => {
  const entry = await mount([
    [/^GET \/api\/workspaces$/, () => ok([
      { id: 'w-live', name: 'Live', path: '/tmp/live', isDefault: true },
      { id: 'w-gone', name: 'Gone', path: '/tmp/gone', archivedAt: '2026-01-01T00:00:00.000Z' }
    ])],
    [/^GET \/api\/threads$/, () => ok([
      { id: 't-live', title: 'Live chat', workspaceId: 'w-live', updatedAt: '2026-03-04T00:00:00.000Z' },
      { id: 't-gone', title: 'Under archived', workspaceId: 'w-gone', updatedAt: '2026-03-05T00:00:00.000Z' },
      { id: 't-deleted', title: 'Under deleted', workspaceId: 'w-deleted', updatedAt: '2026-03-06T00:00:00.000Z' },
      { id: 't-loose', title: 'No project', workspaceId: null, updatedAt: '2026-03-03T00:00:00.000Z' },
      { id: 't-missing', title: 'Field missing', updatedAt: '2026-03-02T00:00:00.000Z' }
    ])]
  ])
  const catalog = await entry.worker.request('alma.catalog', {}) as { workspaces: { id: string }[]; threads: { id: string }[] }
  assert.deepEqual(catalog.workspaces.map(w => w.id), ['w-live'])
  // Archived and deleted projects lose their threads; a thread without a workspace stays under
  // "未分类" rather than disappearing.
  assert.deepEqual(catalog.threads.map(t => t.id), ['t-live', 't-loose', 't-missing'])
  assert.ok(!entry.calls[0].url.includes('includeArchived'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.catalog marks hidden, session and temporary workspaces extra but keeps their threads', async () => {
  const entry = await mount([
    [/^GET \/api\/workspaces$/, () => ok([
      { id: 'w-live', name: 'Live', path: '/tmp/live', isDefault: true },
      { id: 'w-hidden', name: 'Hidden', path: '/tmp/hidden', showInList: false },
      { id: 'w-session', name: 'Session shell', path: '/tmp/session', showInList: true, isSession: true },
      { id: 'w-temp', name: 'Temporary', path: '/tmp/temp', isTemporary: true }
    ])],
    [/^GET \/api\/threads$/, () => ok([
      { id: 't-session', title: 'Session chat', workspaceId: 'w-session', updatedAt: '2026-03-04T00:00:00.000Z' },
      { id: 't-temp', title: 'Temporary chat', workspaceId: 'w-temp', updatedAt: '2026-03-03T00:00:00.000Z' }
    ])]
  ])
  const catalog = await entry.worker.request('alma.catalog', {}) as { workspaces: { id: string; extra: boolean }[]; threads: { id: string }[] }
  assert.deepEqual(catalog.workspaces.map(w => [w.id, w.extra]), [
    ['w-live', false],
    ['w-hidden', true],
    ['w-session', true],
    ['w-temp', true]
  ])
  // Session and temporary workspaces stay in the catalog so their threads keep a home; the panel
  // draws them under "其他项目".
  assert.deepEqual(catalog.threads.map(t => t.id), ['t-session', 't-temp'])
  assert.deepEqual(entry.worker.refusals, [])
})

test('offline: Alma unreachable reports why, and a later success reconnects', async () => {
  let reachable = false
  const entry = await mount([
    [/^GET \/api\/workspaces$/, () => {
      if (!reachable) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      return ok(workspaces)
    }],
    [/^GET \/api\/threads$/, () => ok(threads)]
  ], {}, { online: false })
  const refused = '无法连接 Alma（http://alma.test），请确认 Alma 正在运行'
  assert.equal(await entry.worker.request('alma.catalog').catch((error: Error) => error.message), refused)
  assert.deepEqual(posts(entry, 'alma.connection'), [`{"online":false,"error":"${refused}"}`])
  assert.ok(entry.host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 离线'))
  reachable = true
  assert.equal((await entry.worker.request('alma.catalog') as { threads: unknown[] }).threads.length, 2)
  assert.deepEqual(posts(entry, 'alma.connection'), [`{"online":false,"error":"${refused}"}`, '{"online":true}'])
  assert.deepEqual(entry.worker.refusals, [])
  // Three catalog loads in all: at activation, the refused one, the recovered one (two requests each).
  assert.equal(entry.calls.length, 6)
})

test("alma.catalog surfaces Alma's own error text for a failed response", async () => {
  const { worker } = await mount([
    [/^GET \/api\/workspaces$/, () => ({ status: 500, body: { error: 'database locked' } })],
    [/^GET \/api\/threads$/, () => ok(threads)]
  ], {}, { online: false })
  assert.equal(await worker.request('alma.catalog').catch((error: Error) => error.message), 'database locked')
})

test('alma.models keeps chat models only, keyed provider:id', async () => {
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/models$/, () => ok({ data: [
      { id: 'm1', name: 'Model One', providerId: 'p', providerName: 'Provider', capabilities: { chat: true } },
      { id: 'img', name: 'Image Maker', providerId: 'p', capabilities: { imageOutput: true } },
      { id: 'm2', providerId: 'q' },
      { name: 'No id' }
    ] })]
  ])
  assert.deepEqual(await worker.request('alma.models', {}), [
    { key: 'p:m1', name: 'Model One', provider: 'Provider' },
    { key: 'q:m2', name: 'm2', provider: 'q' }
  ])
  assert.equal(calls.at(-1)?.url, `${base}/api/models`)
})

const rows = [
  { id: 'm9', createdAt: '2026-02-02T00:00:00.000Z', message: { role: 'user', parts: [{ type: 'text', text: '  list the files  ' }, { type: 'reasoning', text: 'hidden' }] } },
  { id: 'm8', createdAt: '2026-02-02T00:00:05.000Z', message: { role: 'assistant', parts: [
    { type: 'step-start' },
    { type: 'tool-Read', state: 'output-available', toolName: 'Read' },
    { type: 'file', filename: 'notes.txt' },
    { type: 'text', text: '   ' }
  ] } },
  { id: 'm7', createdAt: '2026-02-02T00:00:06.000Z', message: { role: 'assistant', parts: [{ type: 'text', text: 'done' }] }, metadata: { endResources: [{ filename: 'report.md' }] } },
  { id: 'm6', message: { role: 'system', parts: [{ type: 'step-start' }] } }
]

test('alma.history reads the active path, maps parts, and hands back the older cursor', async () => {
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/threads\/t1$/, () => ok({ ...threads[0], messages: rows, messagesOffset: 3, messagesTotal: 6 })]
  ])
  const page = await worker.request('alma.history', { threadId: 't1' })
  assert.equal(calls.at(-1)?.path, '/api/threads/t1?tail=35')
  assert.equal((page as { thread: { id: string } }).thread.id, 't1')
  assert.equal((page as { before: string | null }).before, 'm9')
  assert.deepEqual((page as { messages: unknown[] }).messages, [
    { id: 'm9', role: 'user', at: Date.parse('2026-02-02T00:00:00.000Z'), parts: [{ kind: 'text', text: '  list the files  ' }] },
    { id: 'm8', role: 'assistant', at: Date.parse('2026-02-02T00:00:05.000Z'), parts: [
      { kind: 'tool', text: 'Read', state: 'output-available' }, { kind: 'attachment', text: 'notes.txt' }
    ] },
    { id: 'm7', role: 'assistant', at: Date.parse('2026-02-02T00:00:06.000Z'), parts: [{ kind: 'text', text: 'done' }, { kind: 'attachment', text: 'report.md' }] }
  ])
  await worker.request('alma.history', { threadId: 't1', before: 'm9' })
  assert.equal(calls.at(-1)?.path, '/api/threads/t1?before=m9&limit=35')
  await worker.request('alma.history', { threadId: 't1', before: bad<string>(null) })
  assert.equal(calls.at(-1)?.path, '/api/threads/t1?tail=35')
  assert.deepEqual(worker.refusals, [])
})

test('alma.history ends the paging cursor and names a thread Alma no longer has', async () => {
  const { worker } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/threads\/t1$/, () => ok({ ...threads[0], messages: [rows[0]], messagesOffset: 0, messagesTotal: 1 })],
    [/^GET \/api\/threads\/gone$/, () => ({ status: 404, body: { error: 'Thread not found' } })]
  ])
  assert.equal((await worker.request('alma.history', { threadId: 't1' }) as { before: string | null }).before, null)
  assert.equal(await worker.request('alma.history', { threadId: 'gone' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  assert.equal(await worker.request('alma.history', { threadId: ' ' }).catch((error: Error) => error.message), '会话 不能为空')
})

test("alma.search asks Alma's index for metadata and snippets, and maps only usable rows", async () => {
  const found = [
    { id: 't1', title: 'First', workspaceId: 'w1', workspaceName: 'Orca Smoke', model: 'p:m1', isGenerating: true, updatedAt: '2026-02-02T00:00:00.000Z', matchCount: 4, hits: [
      { messageId: 'm1', role: 'user', snippet: 'hello there' },
      { messageId: 'm2', role: 'assistant', snippet: 'hi' },
      { messageId: 3, snippet: 'no message id' }
    ] },
    { id: 't2', title: '', workspaceId: null, updatedAt: '2026-03-03T00:00:00.000Z', hits: 'not a list' },
    { title: 'no id' }
  ]
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/search\/threads$/, () => ok(found)]
  ])
  assert.deepEqual(await worker.request('alma.search', { query: '  hello  ' }), [
    {
      id: 't1', title: 'First', workspaceId: 'w1', workspaceName: 'Orca Smoke', model: 'p:m1',
      updatedAt: Date.parse('2026-02-02T00:00:00.000Z'), busy: true, matchCount: 4,
      hits: [{ messageId: 'm1', role: 'user', snippet: 'hello there' }, { messageId: 'm2', role: 'assistant', snippet: 'hi' }]
    },
    {
      id: 't2', title: '未命名会话', workspaceId: null, workspaceName: null, model: null,
      updatedAt: Date.parse('2026-03-03T00:00:00.000Z'), busy: false, matchCount: 1, hits: []
    }
  ])
  assert.equal(calls.at(-1)!.path, '/api/search/threads?q=hello&limit=20&hits=2&metadataOnly=1')
  await worker.request('alma.search', { query: 'hello', limit: 5, workspaceId: 'w1' })
  assert.equal(calls.at(-1)!.path, '/api/search/threads?q=hello&limit=5&hits=2&metadataOnly=1&workspaceId=w1')
  await worker.request('alma.search', bad<{ query: string; limit?: number }>({ query: 'hello', limit: 999 }))
  assert.match(calls.at(-1)!.path, /limit=50/)
  assert.equal(await worker.request('alma.search', { query: '   ' }).catch((error: Error) => error.message), '搜索词不能为空')
  assert.equal(await worker.request('alma.search', { query: 'x'.repeat(201) }).catch((error: Error) => error.message), '搜索词过长（最多 200 个字符）')
  assert.deepEqual(worker.refusals, [])
})

test('alma.search names an Alma too old for the endpoint', async () => {
  const { worker } = await mount(catalogRoutes())
  assert.equal(await worker.request('alma.search', { query: 'hello' }).catch((error: Error) => error.message), '这个 Alma 版本不支持会话搜索')
})

test('alma.status and alma.stop need a live socket, and stop sends one frame for that thread', async () => {
  const entry = await mount([...catalogRoutes(), [/^GET \/api\/threads\/t1\/run-status$/, () => ok({ busy: true, state: 'running' })]])
  assert.deepEqual(await entry.worker.request('alma.status', { threadId: 't1' }), { busy: true, state: 'running' })
  await sleep(10)
  const socket = threadSocket()
  assert.ok(socket, 'the thread events socket connects once the catalog loads')
  assert.deepEqual(await entry.worker.request('alma.stop', { threadId: 't1' }), { accepted: true })
  assert.deepEqual(socket.sent, [JSON.stringify({ type: 'stop_generation', data: { threadId: 't1' } })])
  await sleep(250)
  assert.ok(posts(entry, 'alma.thread.changed').includes('{"threadId":"t1"}'))
})

test('alma.stop refuses when the socket cannot be established, instead of dropping the stop silently', async () => {
  const { worker } = await mount(catalogRoutes(), {}, { failSocket: true })
  assert.equal(await worker.request('alma.stop', { threadId: 't1' }).catch((error: Error) => error.message), 'Alma 实时连接未建立，请稍后重试')
  assert.deepEqual(worker.refusals, [])
})

test('alma.thread.create refuses a project Alma does not know before creating anything', async () => {
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w9$/, () => ({ status: 404, body: { error: 'Workspace not found' } })],
    [/^POST \/api\/threads$/, body => ok({ ...threads[1], ...body }, 201)]
  ])
  const refused = '项目不存在或已被删除，请刷新项目列表后重试'
  assert.equal(await worker.request('alma.thread.create', { title: 'Hi', workspaceId: 'w9' }).catch((error: Error) => error.message), refused)
  assert.equal(await worker.request('alma.thread.create', { title: 'Hi', workspaceId: 'w9', model: 'p:m1' }).catch((error: Error) => error.message), refused)
  assert.ok(!calls.some(call => call.method === 'POST'))
  assert.equal(await worker.request('alma.thread.create', { title: '  ', workspaceId: 'w1' }).catch((error: Error) => error.message), '标题不能为空')
})

test('alma.thread.create sends only the given scope and model, and verifies the thread landed in the project', async () => {
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok(workspaces[0])],
    [/^POST \/api\/threads$/, body => ok({ id: 't9', title: body.title, workspaceId: body.workspaceId ?? null, updatedAt: '2026-04-04T00:00:00.000Z', model: body.model ?? null }, 201)]
  ])
  const thread = await worker.request('alma.thread.create', { title: 'Hi', workspaceId: 'w1', model: 'p:m1' })
  assert.deepEqual(calls.filter(call => call.method !== 'GET' || call.path.startsWith('/api/workspaces/w1')).map(call => [call.method, call.path, call.body]), [
    ['GET', '/api/workspaces/w1', undefined],
    ['POST', '/api/threads', { title: 'Hi', workspaceId: 'w1', model: 'p:m1' }]
  ])
  assert.deepEqual(thread, { id: 't9', title: 'Hi', workspaceId: 'w1', busy: false, updatedAt: Date.parse('2026-04-04T00:00:00.000Z'), model: 'p:m1', favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null })
  // No scope, no model: exactly the title, so Alma's own defaults apply (no undefined, no null).
  calls.length = 0
  await worker.request('alma.thread.create', bad<{ title: string; workspaceId?: string; model?: string }>({ title: 'Loose', workspaceId: null, model: null }))
  assert.deepEqual(calls.map(call => [call.method, call.path, call.body]), [['POST', '/api/threads', { title: 'Loose' }]])
  await worker.deactivate()

  // Alma dropped the scope anyway: move it rather than leave a stray chat behind.
  const stray = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok(workspaces[0])],
    [/^POST \/api\/threads$/, body => ok({ ...threads[1], ...body, workspaceId: null }, 201)],
    [/^PUT \/api\/threads\/t2$/, body => ok({ ...threads[1], ...body })]
  ])
  assert.equal((await stray.worker.request('alma.thread.create', { title: 'Stray', workspaceId: 'w1' }) as { workspaceId: string }).workspaceId, 'w1')
  assert.deepEqual(stray.calls.filter(call => call.method === 'PUT').map(call => [call.path, call.body]), [['/api/threads/t2', { workspaceId: 'w1' }]])
})

test('alma.send with a bound tree validates the worktree and sends over native HTTP/WS without internal ACP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'alma-http-tree-'))
  try {
    const { realpath } = await import('node:fs/promises')
    const { execFileSync } = await import('node:child_process')
    const path = await realpath(root)
    execFileSync('git', ['init', '-q', '-b', 'main', path])
    const tree = { id: 'wt', branch: 'main', path }
    const project = { id: 'w1', name: 'LocalTree', path }
    const { host, worker, calls } = await mount([
      [/^GET \/api\/workspaces$/, () => ok([project])],
      [/^GET \/api\/workspaces\/w1$/, () => ok(project)],
      [/^GET \/api\/threads\/t1$/, () => ok({ id: 't1', workspaceId: 'w1', messages: [] })],
      [/^POST \/api\/threads\/t1\/send$/, () => ok({ ok: true, model: 'p:actual', steered: false }, 202)],
      ...catalogRoutes()
    ], { baseUrl: 'http://127.0.0.1:23001' })
    host.respond('workspace.list', { workspaces: [{ ...tree, name: 'LocalTree', projectId: 'repo', hostId: 'local', kind: 'worktree' }], truncated: false })
    await assert.rejects(worker.request('alma.send', { threadId: 't1', prompt: 'hello', model: 'p:m1', tree: { ...tree, branch: 'gone' } }))
    assert.deepEqual(
      await worker.request('alma.send', { threadId: 't1', prompt: 'hello', model: 'p:m1', tree }),
      { model: 'p:actual', steered: false }
    )
    assert.ok(calls.some(c => {
      const u = new URL(c.url)
      return c.method === 'GET' && u.pathname === '/api/threads/t1' && u.searchParams.get('tail') === '1'
    }))
    assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => [c.path, c.body]), [
      ['/api/threads/t1/send', { text: 'hello', model: 'p:m1' }]
    ])
    await worker.request('alma.stop', { threadId: 't1' })
    assert.deepEqual(
      FakeSocket.instances.flatMap(s => s.sent.map(x => JSON.parse(x))).filter(event => event.type === 'stop_generation'),
      [{ type: 'stop_generation', data: { threadId: 't1' } }]
    )
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('alma.send posts exactly {text[, model]} and reports the model Alma will really use', async () => {
  // `fallback`: what Alma answers when a project's model restrictions make it substitute; otherwise it echoes the request.
  let answer: { status: number; fallback?: string | null; steered?: boolean; ok?: boolean; error?: string } = { status: 202, ok: true }
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t1\/send$/, body => {
      if (answer.error) return { status: answer.status, body: { error: answer.error } }
      return ok({ ok: answer.ok, threadId: 't1', ...(answer.steered && { steered: true }), model: answer.fallback === undefined ? body.model ?? 'p:default' : answer.fallback }, answer.status)
    }]
  ])
  const sent = () => calls.filter(call => call.path === '/api/threads/t1/send').map(call => call.body)
  // A project may restrict models: Alma's answer names the model it actually took, and that is what returns.
  answer = { status: 202, ok: true, fallback: 'p:m1' }
  assert.deepEqual(await worker.request('alma.send', { threadId: 't1', prompt: 'hello', model: 'p:restricted' }), { model: 'p:m1', steered: false })
  answer = { status: 202, ok: true }
  assert.deepEqual(await worker.request('alma.send', { threadId: 't1', prompt: 'hello', model: 'p:m1' }), { model: 'p:m1', steered: false })
  assert.deepEqual(await worker.request('alma.send', bad<{ threadId: string; prompt: string; model?: string }>({ threadId: 't1', prompt: 'again', model: null })), { model: 'p:default', steered: false })
  assert.deepEqual(await worker.request('alma.send', { threadId: 't1', prompt: 'again' }), { model: 'p:default', steered: false })
  assert.deepEqual(sent(), [{ text: 'hello', model: 'p:restricted' }, { text: 'hello', model: 'p:m1' }, { text: 'again' }, { text: 'again' }])
  // Folded into a running turn; no model named.
  answer = { status: 200, ok: true, steered: true, fallback: null }
  assert.deepEqual(await worker.request('alma.send', { threadId: 't1', prompt: 'more', model: '' }), { model: null, steered: true })
  assert.deepEqual(sent().at(-1), { text: 'more' })
  // Not acknowledged: an error, never a success the panel would clear a draft on.
  answer = { status: 503, error: 'provider unavailable' }
  assert.equal(await worker.request('alma.send', { threadId: 't1', prompt: 'x' }).catch((error: Error) => error.message), 'provider unavailable')
  answer = { status: 202, ok: false }
  assert.equal(await worker.request('alma.send', { threadId: 't1', prompt: 'x' }).catch((error: Error) => error.message), 'Alma 未确认接收消息')
  const before = sent().length
  assert.equal(await worker.request('alma.send', { threadId: 't1', prompt: '  ' }).catch((error: Error) => error.message), '消息不能为空')
  assert.equal(sent().length, before)
  assert.deepEqual(worker.refusals, [])
})

test('alma.send marks the thread to watch; generation end notifies once with its title', async () => {
  const { worker, host } = await mount([
    [/^GET \/api\/workspaces$/, () => ok(workspaces)],
    // `?ids=` is how the worker reads one thread for the notification.
    [/^GET \/api\/threads$/, (_body, url) => ok(url.searchParams.has('ids') ? [{ ...threads[1], title: 'Smoke reply' }] : threads)],
    [/^POST \/api\/threads\/t2\/send$/, () => ({ status: 202, body: { ok: true, threadId: 't2', started: true, model: 'p:m1' } })]
  ])
  assert.deepEqual(await worker.request('alma.send', { threadId: 't2', prompt: 'hello' }), { model: 'p:m1', steered: false })
  await sleep(10)
  threadSocket().emit('generation_completed', { threadId: 't2' })
  await sleep(50)
  assert.deepEqual(host.callsOf('notifications.show'), [{ title: 'Alma 会话完成', body: 'Smoke reply' }])
  threadSocket().emit('generation_completed', { threadId: 't2' })
  await sleep(50)
  assert.equal(host.callsOf('notifications.show').length, 1)
})

// Catalog requests start reconciliation in the background. The fake HTTP and storage promises
// settle before the next event-loop turn.
async function refreshDispatches({ worker }: Mounted) {
  await worker.request('alma.catalog')
  await setImmediate()
  return worker.request('alma.dispatch.results')
}

test('project dispatch needs two consecutive terminal reads after idle or a transient error', async () => {
  const endedAt = '2026-12-02T11:00:00Z'
  const terminal = ok({ busy: false, state: 'done', endedAt })
  let status = terminal
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t2\/send$/, body => {
      assert.deepEqual(body, { text: 'Build the docs' })
      return ok({ ok: true, model: 'p:m1' }, 202)
    }],
    [/^GET \/api\/threads\/t2\/run-status$/, () => status]
  ], { pollSeconds: 60 })
  const { worker, host, calls } = entry
  // Keep the send-triggered debounce from racing the explicit catalog refreshes.
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await worker.request('alma.send', { threadId: 't2', prompt: 'Build the docs', projectTaskTitle: 'Docs' })
    threadSocket().emit('generation_completed', { threadId: 't2' })

    for (const response of [terminal, ok({ busy: false, state: 'idle' }), terminal, ok({ error: 'busy database' }, 503), terminal]) {
      status = response
      assert.deepEqual(await refreshDispatches(entry), [])
      assert.deepEqual(posts(entry, 'alma.dispatch.results'), [])
      assert.deepEqual(host.callsOf('notifications.show'), [])
    }

    const result = [{ kind: 'project', id: 't2', threadId: 't2', title: 'Docs', status: 'done', error: '', completedAt: Date.parse(endedAt) }]
    assert.deepEqual(await refreshDispatches(entry), result)
    assert.deepEqual(await refreshDispatches(entry), result)
    assert.equal(calls.filter(call => call.path === '/api/threads/t2/run-status').length, 6)
    assert.deepEqual(posts(entry, 'alma.dispatch.results').map(payload => JSON.parse(payload)), [result])
    assert.deepEqual(host.callsOf('notifications.show'), [{ title: 'Alma 任务完成', body: 'Docs' }])
  } finally {
    await worker.deactivate()
    mock.timers.reset()
  }
})

test('dispatch outcomes follow the configured service even when its catalog is unavailable', async () => {
  const other = 'http://other.test'
  const otherRun = { kind: 'personal', id: 'other-run', threadId: 'other-thread', title: 'Other task', status: 'pending' }
  const key = (service: string) => `dispatches:v1:${encodeURIComponent(service)}`
  const endedAt = '2026-12-02T11:00:00Z'
  let releaseStatus!: (value: Route) => void
  const delayedStatus = new Promise<Route>(resolve => { releaseStatus = resolve })
  let statusReads = 0
  const done = ok({ busy: false, state: 'done', endedAt })
  const entry = await mount([
    [/^GET \/api\/workspaces$/, (_body, url) => url.origin === other ? ok({ error: 'Catalog unavailable' }, 503) : ok(workspaces)],
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t2\/send$/, () => ok({ ok: true }, 202)],
    [/^GET \/api\/threads\/t2\/run-status$/, () => ++statusReads === 1 ? done : delayedStatus],
    [/^GET \/api\/personal\/runs\/other-run$/, () => ok({ id: otherRun.id, status: 'done', completedAt: endedAt })]
  ], { pollSeconds: 60 }, { storage: { [key(other)]: [otherRun] } })
  const { worker, host } = entry
  await worker.request('alma.send', { threadId: 't2', prompt: 'Old task', projectTaskTitle: 'Old task' })
  assert.deepEqual(await refreshDispatches(entry), [])
  await worker.request('alma.catalog')
  assert.equal(statusReads, 2)

  host.respond('settings.get', { settings: { baseUrl: other } })
  releaseStatus(done)
  await setImmediate()
  assert.deepEqual(posts(entry, 'alma.dispatch.results'), [])
  assert.deepEqual(host.callsOf('notifications.show'), [])

  await assert.rejects(worker.request('alma.catalog'), /Catalog unavailable/)
  await setImmediate()
  const result = { ...otherRun, status: 'done', error: '', completedAt: Date.parse(endedAt) }
  assert.deepEqual(await worker.request('alma.dispatch.results'), [result])
  assert.deepEqual(posts(entry, 'alma.dispatch.results').map(payload => JSON.parse(payload)), [[], [result]])
  assert.deepEqual(host.callsOf('notifications.show'), [{ title: 'Alma 任务完成', body: 'Other task' }])
})

test('a result committed but not announced is announced once the service is reachable again', async () => {
  const endedAt = '2026-12-02T11:00:00Z'
  const terminal = ok({ busy: false, state: 'done', endedAt })
  const result = { kind: 'project', id: 't2', threadId: 't2', title: 'Docs', status: 'done', error: '', completedAt: Date.parse(endedAt) }
  let status = terminal
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t2\/send$/, () => ok({ ok: true }, 202)],
    [/^GET \/api\/threads\/t2\/run-status$/, () => status]
  ], { pollSeconds: 60 })
  const { worker, host } = entry
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await worker.request('alma.send', { threadId: 't2', prompt: 'Build the docs', projectTaskTitle: 'Docs' })
    // The second read settles the result and the worker commits it.
    assert.deepEqual(await refreshDispatches(entry), [])
    await worker.request('alma.catalog')
    await setImmediate()
    assert.deepEqual(await worker.request('alma.dispatch.results'), [result])
    assert.deepEqual(posts(entry, 'alma.dispatch.results').map(payload => JSON.parse(payload)), [[result]])
    assert.deepEqual(host.callsOf('notifications.show'), [{ title: 'Alma 任务完成', body: 'Docs' }])

    // A further reconciliation must not announce it again: the flag was persisted with the row.
    await worker.request('alma.catalog')
    await setImmediate()
    assert.equal(posts(entry, 'alma.dispatch.results').length, 1)
    assert.equal(host.callsOf('notifications.show').length, 1)
    const stored = Object.values(host.data().storage).flat().find(row => (row as any).id === 't2') as any
    assert.equal(stored.announced, true)
  } finally {
    await worker.deactivate()
    mock.timers.reset()
  }
})

test('a completion announced while the address is elsewhere is delivered when it is switched back', async () => {
  const other = 'http://other.test'
  const endedAt = '2026-12-02T11:00:00Z'
  const terminal = ok({ busy: false, state: 'done', endedAt })
  const result = { kind: 'project', id: 't2', threadId: 't2', title: 'Docs', status: 'done', error: '', completedAt: Date.parse(endedAt) }
  let release!: (value: Route) => void
  const delayed = new Promise<Route>(resolve => { release = resolve })
  let reads = 0
  const entry = await mount([
    [/^GET \/api\/workspaces$/, (_body, url) => url.origin === other ? ok({ error: 'Catalog unavailable' }, 503) : ok(workspaces)],
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t2\/send$/, () => ok({ ok: true }, 202)],
    [/^GET \/api\/threads\/t2\/run-status$/, () => ++reads === 1 ? terminal : delayed]
  ], { pollSeconds: 60 })
  const { worker, host } = entry
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await worker.request('alma.send', { threadId: 't2', prompt: 'Build the docs', projectTaskTitle: 'Docs' })
    await worker.request('alma.catalog')
    await setImmediate()
    // The settling read is still in flight when the address moves to another Alma.
    host.respond('settings.get', { settings: { baseUrl: other } })
    release(terminal)
    await setImmediate()
    // Committed, but nothing was announced: it belongs to a service that is no longer current.
    // No catalog refresh has run yet, so no empty list has been posted either.
    assert.deepEqual(posts(entry, 'alma.dispatch.results').map(payload => JSON.parse(payload)), [])
    assert.deepEqual(host.callsOf('notifications.show'), [])

    // Switching back must still report it, exactly once.
    host.respond('settings.get', { settings: { baseUrl: base } })
    await worker.request('alma.catalog')
    await setImmediate()
    assert.deepEqual(await worker.request('alma.dispatch.results'), [result])
    const announced = posts(entry, 'alma.dispatch.results').map(payload => JSON.parse(payload))
    assert.deepEqual(announced.at(-1), [result])
    assert.deepEqual(host.callsOf('notifications.show'), [{ title: 'Alma 任务完成', body: 'Docs' }])

    await worker.request('alma.catalog')
    await setImmediate()
    assert.equal(posts(entry, 'alma.dispatch.results').length, announced.length)
    assert.equal(host.callsOf('notifications.show').length, 1)
  } finally {
    await worker.deactivate()
    mock.timers.reset()
  }
})

test('one unsettleable dispatch does not hold another dispatch behind it', async () => {
  const endedAt = '2026-12-02T11:00:00Z'
  let releaseSlow!: () => void
  const slow = new Promise<Route>(resolve => { releaseSlow = () => resolve(ok({ busy: true, state: 'running' })) })
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t1\/send$/, () => ok({ ok: true }, 202)],
    [/^POST \/api\/threads\/t2\/send$/, () => ok({ ok: true }, 202)],
    [/^GET \/api\/threads\/t1\/run-status$/, () => slow],
    [/^GET \/api\/threads\/t2\/run-status$/, () => ok({ busy: false, state: 'done', endedAt })]
  ], { pollSeconds: 60 })
  const { worker, host } = entry
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await worker.request('alma.send', { threadId: 't1', prompt: 'Slow task', projectTaskTitle: 'Slow' })
    await worker.request('alma.send', { threadId: 't2', prompt: 'Fast task', projectTaskTitle: 'Fast' })
    // t2's read settles and is confirmed while t1's read is still outstanding.
    const first = refreshDispatches(entry)
    await setImmediate()
    assert.deepEqual(await first, [])
    await worker.request('alma.catalog')
    await setImmediate()
    const settled = [{ kind: 'project', id: 't2', threadId: 't2', title: 'Fast', status: 'done', error: '', completedAt: Date.parse(endedAt) }]
    assert.deepEqual(await worker.request('alma.dispatch.results'), settled)
    assert.deepEqual(host.callsOf('notifications.show'), [{ title: 'Alma 任务完成', body: 'Fast' }])

    releaseSlow()
    await worker.request('alma.catalog')
    await setImmediate()
    assert.deepEqual(await worker.request('alma.dispatch.results'), settled)
  } finally {
    await worker.deactivate()
    mock.timers.reset()
  }
})

test('pending dispatches are bounded so an unsettleable one cannot grow the store', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/.*\/send$/, () => ok({ ok: true }, 202)],
    [/^GET \/api\/threads\/.*\/run-status$/, () => ok({ busy: true, state: 'running' })]
  ], { pollSeconds: 60 })
  const { worker, host } = entry
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    for (let index = 0; index < 45; index++) {
      await worker.request('alma.send', { threadId: `pending-${index}`, prompt: 'Never settles', projectTaskTitle: `Task ${index}` })
    }
    const stored = Object.values(host.data().storage).flat() as any[]
    const pending = stored.filter(row => row.status === 'pending')
    assert.equal(pending.length, 40)
    // The oldest are dropped, the newest kept.
    assert.ok(!pending.some(row => row.id === 'pending-0'))
    assert.ok(pending.some(row => row.id === 'pending-44'))
    assert.equal(host.callsOf('notifications.show').length, 0)
  } finally {
    await worker.deactivate()
    mock.timers.reset()
  }
})

test('socket events refresh the named thread and the catalog; unrelated or malformed events do nothing', async () => {
  const entry = await mount(catalogRoutes())
  const { worker, calls } = entry
  await sleep(10)
  const socket = threadSocket()
  const providers = FakeSocket.instances.find(item => item.url === 'ws://alma.test/ws/providers')!
  socket.emit('message_updated', { threadId: 't1' })
  socket.emit('provider_updated', { providerId: 'p' })
  socket.emit('thread_updated', { id: 't2' })
  socket.emit('thread_deleted', { id: 't9' })
  socket.dispatchEvent(new MessageEvent('message', { data: '{not json' }))
  socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ data: { threadId: 't1' } }) }))
  await sleep(1000)
  assert.deepEqual(posts(entry, 'alma.thread.changed'), ['{"threadId":"t1"}', '{"threadId":"t2"}', '{"threadId":"t9"}'])
  assert.equal(calls.filter(call => call.path.startsWith('/api/threads?fields')).length, 2)
  providers.emit('provider_updated', {})
  providers.emit('provider_updated', {})
  await sleep(1000)
  assert.equal(worker.posts.filter(post => post.event === 'alma.model.changed').length, 1)
  assert.deepEqual(worker.refusals, [])
})

test('streamed deltas and added messages reach the panel as JSON, without a refresh per chunk', async () => {
  const entry = await mount(catalogRoutes())
  const { worker, calls } = entry
  await sleep(10)
  const socket = threadSocket()
  const before = calls.length
  socket.emit('message_delta', {
    messageId: 't1--m1',
    threadId: 't1',
    deltas: [
      { type: 'text_append', messageId: 'm1', threadId: 't1', seq: 1, partIndex: 0, partType: 'text', text: 'Hel' },
      // A chunk may leave its message id out: the event's own prefixed id names the message.
      { type: 'text_append', seq: 2, partIndex: 0, partType: 'text', text: 'lo' },
      { type: 'text_append', messageId: 'm1', seq: 3, partIndex: 1, partType: 'text', text: ' ' },
      // Not text, not a number, not an index, or nothing to append: never forwarded.
      { type: 'reasoning', messageId: 'm1', seq: 4, partIndex: 0, text: 'hidden' },
      { type: 'text_append', messageId: 'm1', seq: 'later', partIndex: 0, text: 'no' },
      { type: 'text_append', messageId: 'm1', seq: 5, partIndex: -1, text: 'no' },
      { type: 'text_append', messageId: 'm1', seq: 6, partIndex: 0, text: '' }
    ]
  })
  socket.emit('message_delta', { deltas: [] })
  await sleep(300)
  assert.deepEqual(posts(entry, 'alma.stream.delta'), [
    '{"threadId":"t1","messageId":"m1","seq":1,"partIndex":0,"text":"Hel"}',
    '{"threadId":"t1","messageId":"m1","seq":2,"partIndex":0,"text":"lo"}',
    '{"threadId":"t1","messageId":"m1","seq":3,"partIndex":1,"text":" "}'
  ])
  assert.equal(calls.length, before, 'a delta chunk must not cause an HTTP refresh')
  assert.deepEqual(posts(entry, 'alma.thread.changed'), [], 'a delta chunk is not a thread change')

  socket.emit('message_added', {
    id: 't1--m1', threadId: 't1', parentId: null, slotId: 'slot', depth: 1, parentToolCallId: null,
    message: { id: 'm1', role: 'assistant', parts: [
      { type: 'step-start' },
      { type: 'tool-Read', state: 'output-available', toolName: 'Read' },
      { type: 'text', text: 'done' }
    ] }
  })
  await sleep(300)
  // Parts keep their raw index so the panel can put later chunks on the part they belong to.
  assert.deepEqual(posts(entry, 'alma.stream.added').map(post => JSON.parse(post)), [{
    threadId: 't1',
    message: {
      id: 'm1', role: 'assistant', at: 0,
      parts: [
        { kind: 'tool', text: 'Read', state: 'output-available', index: 1 },
        { kind: 'text', text: 'done', index: 2 }
      ]
    }
  }])
  assert.deepEqual(posts(entry, 'alma.thread.changed'), ['{"threadId":"t1"}'])
  assert.deepEqual(worker.refusals, [])
})

test('alma.thread.update sends only what changed', async () => {
  const { worker, calls } = await mount([...catalogRoutes(), [/^PUT \/api\/threads\/t1$/, body => ok({ ...threads[0], ...body })]])
  assert.equal((await worker.request('alma.thread.update', { threadId: 't1', title: 'Renamed' }) as { title: string }).title, 'Renamed')
  assert.deepEqual(calls.at(-1)!.body, { title: 'Renamed' })
  await worker.request('alma.thread.update', bad<{ threadId: string; workspaceId?: string; title?: string }>({ threadId: 't1', workspaceId: 'w2', title: null }))
  assert.deepEqual(calls.at(-1)!.body, { workspaceId: 'w2' })
  assert.equal(await worker.request('alma.thread.update', { threadId: 't1' }).catch((error: Error) => error.message), '没有要保存的更改')
})

test('alma.thread.retitle asks Alma for a new title, trims and bounds it, and maps its refusals', async () => {
  const { worker, calls } = await mount([...catalogRoutes(), [/^POST \/api\/threads\/t1\/regenerate-title$/, () => ok({ title: '  A better title  ' })]])
  assert.deepEqual(await worker.request('alma.thread.retitle', { threadId: 't1' }), { title: 'A better title' })
  assert.equal(calls.at(-1)!.method, 'POST')
  assert.equal(calls.at(-1)!.path, '/api/threads/t1/regenerate-title')
  assert.equal(calls.at(-1)!.body, undefined)
  // An empty id is refused before any request is sent.
  const before = calls.length
  assert.equal(await worker.request('alma.thread.retitle', { threadId: '  ' }).catch((error: Error) => error.message), '会话 不能为空')
  assert.equal(calls.length, before)

  const long = await mount([...catalogRoutes(), [/^POST \/api\/threads\/t1\/regenerate-title$/, () => ok({ title: 'x'.repeat(240) })]])
  assert.equal(((await long.worker.request('alma.thread.retitle', { threadId: 't1' })) as { title: string }).title.length, 200)

  const missingTitle = await mount([...catalogRoutes(), [/^POST \/api\/threads\/t1\/regenerate-title$/, () => ok({})]])
  assert.equal(await missingTitle.worker.request('alma.thread.retitle', { threadId: 't1' }).catch((error: Error) => error.message), 'Alma 没有返回标题')

  const notFound = await mount([...catalogRoutes(), [/^POST \/api\/threads\/t1\/regenerate-title$/, () => ({ status: 404, body: { error: 'Thread not found' } })]])
  assert.equal(await notFound.worker.request('alma.thread.retitle', { threadId: 't1' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  const conflict = await mount([...catalogRoutes(), [/^POST \/api\/threads\/t1\/regenerate-title$/, () => ({ status: 409, body: { error: 'A title is already being generated' } })]])
  assert.equal(await conflict.worker.request('alma.thread.retitle', { threadId: 't1' }).catch((error: Error) => error.message), 'Alma 正在为这个会话生成标题，请稍后再试')
  const empty = await mount([...catalogRoutes(), [/^POST \/api\/threads\/t1\/regenerate-title$/, () => ({ status: 400, body: { error: 'The thread has no messages yet' } })]])
  assert.equal(await empty.worker.request('alma.thread.retitle', { threadId: 't1' }).catch((error: Error) => error.message), 'Alma 无法生成标题：The thread has no messages yet')
  const noModel = await mount([...catalogRoutes(), [/^POST \/api\/threads\/t1\/regenerate-title$/, () => ({ status: 502, body: { error: 'No title came back; check the tool model in Settings' } })]])
  assert.equal(await noModel.worker.request('alma.thread.retitle', { threadId: 't1' }).catch((error: Error) => error.message), 'Alma 没有返回标题；请检查设置里的工具模型')
  assert.deepEqual(worker.refusals, [])
})

test('thread flags: favorite, favorite pin and sidebar pin write the fields Alma uses', async () => {
  const listed = { id: 't1', title: 'First', workspaceId: 'w1', updatedAt: '2026-02-02T00:00:00.000Z', model: 'p:m1' }
  const mapped = { id: 't1', title: 'First', workspaceId: 'w1', busy: false, updatedAt: Date.parse('2026-02-02T00:00:00.000Z'), model: 'p:m1', favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^PUT \/api\/threads\/t1$/, body => ok({ ...listed, ...body })],
    [/^PUT \/api\/threads\/t1\/sidebar-pin$/, body => ok({ thread: { ...listed, sidebarPinSlot: body.slot }, ...(body.slot === 2 ? { replacedThreadId: 't2' } : {}) })]
  ])
  assert.deepEqual(await worker.request('alma.thread.favorite', { threadId: 't1', favorite: true }), { ...mapped, favorite: true })
  assert.deepEqual(calls.at(-1)!.body, { isFavorited: true, skipUpdatedAt: true })
  // Unfavoriting also clears the favorite pin, as Alma's own sidebar does.
  await worker.request('alma.thread.favorite', { threadId: 't1', favorite: false })
  assert.deepEqual(calls.at(-1)!.body, { isFavorited: false, isFavoritePinned: false, favoritePinnedOrder: null, skipUpdatedAt: true })
  assert.deepEqual(await worker.request('alma.thread.favoritePin', { threadId: 't1', pinned: true, order: 4 }), { ...mapped, favoritePinned: true, favoriteOrder: 4 })
  assert.deepEqual(calls.at(-1)!.body, { isFavoritePinned: true, favoritePinnedOrder: 4, skipUpdatedAt: true })
  await worker.request('alma.thread.favoritePin', { threadId: 't1', pinned: false, order: null })
  assert.deepEqual(calls.at(-1)!.body, { isFavoritePinned: false, favoritePinnedOrder: null, skipUpdatedAt: true })
  assert.deepEqual(await worker.request('alma.thread.sidebarPin', { threadId: 't1', slot: 2 }), { ...mapped, pinSlot: 2 })
  assert.deepEqual(calls.at(-1)!.body, { slot: 2 })
  await worker.request('alma.thread.sidebarPin', { threadId: 't1', slot: null })
  assert.deepEqual(calls.at(-1)!.body, { slot: null })
  // Invalid shapes never reach Alma.
  const before = calls.length
  assert.equal(await worker.request('alma.thread.favorite', bad<{ threadId: string; favorite: boolean }>({ threadId: 't1', favorite: 'yes' })).catch((error: Error) => error.message), '收藏状态无效')
  assert.equal(await worker.request('alma.thread.favoritePin', { threadId: 't1', pinned: true, order: 0 }).catch((error: Error) => error.message), '置顶顺序无效')
  assert.equal(await worker.request('alma.thread.sidebarPin', { threadId: 't1', slot: 4 }).catch((error: Error) => error.message), '固定位置无效')
  assert.equal(calls.length, before)
  assert.deepEqual(worker.refusals, [])
})

test('alma.thread.open validates the id and is macOS only', async () => {
  const { worker, calls } = await mount(catalogRoutes())
  const before = calls.length
  assert.equal(await worker.request('alma.thread.open', { threadId: '../x' }).catch((error: Error) => error.message), process.platform === 'darwin' ? '会话 ID 无效' : '在 Alma 桌面应用中打开仅支持 macOS')
  assert.equal(calls.length, before)
})

test('alma.thread.delete moves a thread to the recycle bin and refreshes the directory', async () => {
  let listed = threads
  const entry = await mount([
    [/^GET \/api\/workspaces$/, () => ok(workspaces)],
    [/^GET \/api\/threads$/, () => ok(listed)],
    [/^DELETE \/api\/threads\/t1$/, () => {
      listed = threads.filter(thread => thread.id !== 't1')
      return { status: 204, body: null, empty: true }
    }],
    [/^DELETE \/api\/threads\/t-missing$/, () => ({ status: 404, body: { error: 'Thread not found' } })]
  ])
  const { worker, calls } = entry
  const before = calls.length
  assert.equal(await worker.request('alma.thread.delete', { threadId: ' ' }).catch((error: Error) => error.message), '会话 不能为空')
  assert.equal(await worker.request('alma.thread.delete', { threadId: '../t1' }).catch((error: Error) => error.message), '会话 ID 无效')
  assert.equal(calls.length, before)
  assert.deepEqual(await worker.request('alma.thread.delete', { threadId: 't1' }), { threadId: 't1' })
  const call = calls.at(-1)!
  assert.equal(call.method, 'DELETE')
  assert.equal(call.path, '/api/threads/t1')
  assert.equal(call.body, undefined)
  await sleep(500)
  assert.ok(posts(entry, 'alma.thread.changed').includes('{"threadId":"t1"}'))
  const catalogs = posts(entry, 'alma.catalog.changed')
  assert.ok(catalogs.length >= 2)
  assert.ok(!JSON.parse(catalogs.at(-1)!).threads.some((thread: { id: string }) => thread.id === 't1'))
  assert.equal(await worker.request('alma.thread.delete', { threadId: 't-missing' }).catch((error: Error) => error.message), '会话不存在或已被删除，无法移到回收站')
  assert.deepEqual(worker.refusals, [])
})

test('alma.trash.list maps Alma\'s recycle bin and refuses an unreadable list', async () => {
  const fixture = [
    { id: 't9', title: 'Second', messageCount: 4, deletedAt: '2026-05-05T00:00:00.000Z', expiresAt: '2026-06-04T00:00:00.000Z' },
    { id: 't8', title: '', messageCount: '2', deletedAt: 'not a date', expiresAt: null },
    { id: '../bad', title: 'Bad id', messageCount: 1, deletedAt: null, expiresAt: null },
    { title: 'No id', messageCount: 1, deletedAt: null, expiresAt: null }
  ]
  let body: unknown = { threads: fixture }
  let status = 200
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/trash\/threads$/, () => ({ status, body })]
  ])
  assert.deepEqual(await worker.request('alma.trash.list'), {
    threads: [
      { id: 't9', title: 'Second', messageCount: 4, deletedAt: Date.parse('2026-05-05T00:00:00.000Z'), expiresAt: Date.parse('2026-06-04T00:00:00.000Z') },
      { id: 't8', title: '未命名会话', messageCount: 2, deletedAt: null, expiresAt: null }
    ]
  })
  const call = calls.at(-1)!
  assert.equal(call.method, 'GET')
  assert.equal(call.path, '/api/trash/threads')
  assert.equal(call.body, undefined)
  body = { items: [] }
  assert.equal(await worker.request('alma.trash.list').catch((error: Error) => error.message), 'Alma 返回的回收站列表无法读取')
  body = []
  assert.equal(await worker.request('alma.trash.list').catch((error: Error) => error.message), 'Alma 返回的回收站列表无法读取')
  status = 404
  body = { error: 'Not found' }
  assert.equal(await worker.request('alma.trash.list').catch((error: Error) => error.message), '这个 Alma 版本不支持回收站')
  assert.deepEqual(worker.refusals, [])
})

test('alma.trash.restore posts to the trash route, maps the thread and refreshes the directory', async () => {
  let listed = [threads[0]]
  const entry = await mount([
    [/^GET \/api\/workspaces$/, () => ok(workspaces)],
    [/^GET \/api\/threads$/, () => ok(listed)],
    [/^POST \/api\/trash\/threads\/t2\/restore$/, () => {
      listed = threads
      return ok({ thread: threads[1] })
    }],
    [/^POST \/api\/trash\/threads\/t-gone\/restore$/, () => ({ status: 404, body: { error: 'Deleted thread not found' } })],
    [/^POST \/api\/trash\/threads\/t-taken\/restore$/, () => ({ status: 409, body: { error: 'A thread with this id already exists' } })],
    [/^POST \/api\/trash\/threads\/t-bad\/restore$/, () => ok({ thread: null })]
  ])
  const { worker, calls } = entry
  const before = calls.length
  assert.equal(await worker.request('alma.trash.restore', { threadId: '' }).catch((error: Error) => error.message), '会话 不能为空')
  assert.equal(await worker.request('alma.trash.restore', { threadId: 'bad id' }).catch((error: Error) => error.message), '会话 ID 无效')
  assert.equal(calls.length, before)
  assert.deepEqual(await worker.request('alma.trash.restore', { threadId: 't2' }), {
    threadId: 't2',
    thread: {
      id: 't2', title: '未命名会话', workspaceId: null, busy: false,
      updatedAt: Date.parse('2026-03-03T00:00:00.000Z'), model: null, favorite: false,
      favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null
    }
  })
  const call = calls.at(-1)!
  assert.equal(call.method, 'POST')
  assert.equal(call.path, '/api/trash/threads/t2/restore')
  assert.equal(call.body, undefined)
  await sleep(500)
  assert.ok(posts(entry, 'alma.thread.changed').includes('{"threadId":"t2"}'))
  const catalogs = posts(entry, 'alma.catalog.changed')
  assert.ok(catalogs.length >= 2)
  assert.ok(JSON.parse(catalogs.at(-1)!).threads.some((thread: { id: string }) => thread.id === 't2'))
  assert.equal(await worker.request('alma.trash.restore', { threadId: 't-gone' }).catch((error: Error) => error.message), '回收站中没有这个会话，可能已被恢复或永久删除')
  assert.equal(await worker.request('alma.trash.restore', { threadId: 't-taken' }).catch((error: Error) => error.message), 'Alma 中已存在同 ID 的会话，无法恢复')
  assert.equal(await worker.request('alma.trash.restore', { threadId: 't-bad' }).catch((error: Error) => error.message), 'Alma 返回的恢复结果无法读取')
  assert.deepEqual(worker.refusals, [])
})

test('alma.trash.purge permanently deletes a recycled thread and refreshes the directory', async () => {
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^DELETE \/api\/trash\/threads\/t9$/, () => ({ status: 204, body: null, empty: true })],
    [/^DELETE \/api\/trash\/threads\/t-gone$/, () => ({ status: 404, body: { error: 'Deleted thread not found' } })]
  ])
  const before = calls.length
  assert.equal(await worker.request('alma.trash.purge', { threadId: ' ' }).catch((error: Error) => error.message), '会话 不能为空')
  assert.equal(await worker.request('alma.trash.purge', { threadId: '../t9' }).catch((error: Error) => error.message), '会话 ID 无效')
  assert.equal(calls.length, before)
  assert.deepEqual(await worker.request('alma.trash.purge', { threadId: 't9' }), { threadId: 't9' })
  const call = calls.at(-1)!
  assert.equal(call.method, 'DELETE')
  assert.equal(call.path, '/api/trash/threads/t9')
  assert.equal(call.body, undefined)
  await sleep(500)
  assert.ok(calls.filter(item => item.method === 'GET' && item.path === '/api/threads?fields=list&showExternal=true').length >= 2)
  assert.equal(await worker.request('alma.trash.purge', { threadId: 't-gone' }).catch((error: Error) => error.message), '回收站中没有这个会话，可能已被恢复或永久删除')
  assert.deepEqual(worker.refusals, [])
})

test('alma.project.create creates the folder and posts {name, path}, defaulting to ~/AlmaProjects/<slug>', async () => {
  const home = await mkdtemp(join(tmpdir(), 'alma-home-'))
  process.env.HOME = home
  try {
    const { worker, calls } = await mount([...catalogRoutes(), [/^POST \/api\/workspaces$/, body => ok({ ...workspaces[0], ...body, isDefault: false }, 201)]])
    const created = await worker.request('alma.project.create', bad<{ name: string; path?: string }>({ name: 'Orca Smoke 测试', path: null }))
    assert.deepEqual(created, { id: 'w1', name: 'Orca Smoke 测试', path: `${home}/AlmaProjects/orca-smoke`, default: false, extra: false })
    assert.deepEqual(calls.at(-1)!.body, { name: 'Orca Smoke 测试', path: `${home}/AlmaProjects/orca-smoke` })
    assert.ok((await stat(`${home}/AlmaProjects/orca-smoke`)).isDirectory())
    // An explicit folder is taken as given; a relative one sits under ~/AlmaProjects like the CLI.
    await worker.request('alma.project.create', { name: 'Explicit', path: '~/Elsewhere/explicit' })
    assert.deepEqual(calls.at(-1)!.body, { name: 'Explicit', path: `${home}/Elsewhere/explicit` })
    assert.ok((await stat(`${home}/Elsewhere/explicit`)).isDirectory())
    await worker.request('alma.project.create', { name: 'Relative', path: 'rel/one' })
    assert.equal((calls.at(-1)!.body as { path: string }).path, `${home}/AlmaProjects/rel/one`)
    // A name with nothing sluggable still gets a folder.
    await worker.request('alma.project.create', { name: '项目' })
    assert.equal((calls.at(-1)!.body as { path: string }).path, `${home}/AlmaProjects/project`)
    assert.equal(await worker.request('alma.project.create', { name: '  ' }).catch((error: Error) => error.message), '项目名不能为空')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('alma.project.create takes the next free default folder on a conflict, but reports one for an explicit path', async () => {
  const home = await mkdtemp(join(tmpdir(), 'alma-home-'))
  process.env.HOME = home
  try {
    const taken = new Set([`${home}/AlmaProjects/orca-smoke`, `${home}/AlmaProjects/orca-smoke-2`, `${home}/taken`])
    const { worker, calls } = await mount([
      ...catalogRoutes(),
      [/^POST \/api\/workspaces$/, body => taken.has(body.path)
        ? { status: 409, body: { error: `A project already exists at ${body.path}` } }
        : ok({ ...workspaces[0], ...body, isDefault: false }, 201)]
    ])
    const created = await worker.request('alma.project.create', { name: 'Orca Smoke' })
    assert.equal((created as { path: string }).path, `${home}/AlmaProjects/orca-smoke-3`)
    assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => (call.body as { path: string }).path), [
      `${home}/AlmaProjects/orca-smoke`, `${home}/AlmaProjects/orca-smoke-2`, `${home}/AlmaProjects/orca-smoke-3`
    ])
    assert.ok((await stat(`${home}/AlmaProjects/orca-smoke-3`)).isDirectory())
    assert.equal(await worker.request('alma.project.create', { name: 'Explicit', path: `${home}/taken` }).catch((error: Error) => error.message), `A project already exists at ${home}/taken`)
    assert.equal(await worker.request('alma.project.create', bad<{ name: string; path?: string }>({ name: 'Bad', path: 42 })).catch((error: Error) => error.message), '项目路径必须是文本')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("an `undefined` optional reaches the handler only through the kit; the worker still sends pure JSON", async () => {
  // Orca's host validates `plugin.request` input as `z.json()` and refuses an `undefined` member outright
  // (the panel strips them first: see chat.test.ts). The kit's `worker.request` skips that check, which
  // lets this prove the worker itself never forwards one to Alma either.
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t1\/send$/, body => ({ status: 202, body: { ok: true, model: body.model ?? 'p:m1' } })],
    [/^POST \/api\/threads$/, body => ok({ ...threads[1], ...body }, 201)]
  ])
  assert.deepEqual(await worker.request('alma.send', { threadId: 't1', prompt: 'x', model: undefined }), { model: 'p:m1', steered: false })
  assert.deepEqual(await worker.request('alma.send', bad<{ threadId: string; prompt: string; model?: string }>({ threadId: 't1', prompt: 'x', model: null })), { model: 'p:m1', steered: false })
  assert.deepEqual(await worker.request('alma.send', { threadId: 't1', prompt: 'x', model: '' }), { model: 'p:m1', steered: false })
  assert.deepEqual(calls.filter(call => call.path === '/api/threads/t1/send').map(call => call.body), [{ text: 'x' }, { text: 'x' }, { text: 'x' }])
  assert.deepEqual(await worker.request('alma.thread.create', { title: 'Hi', workspaceId: undefined, model: undefined }), await worker.request('alma.thread.create', { title: 'Hi' }))
  assert.deepEqual(calls.filter(call => call.method === 'POST' && call.path === '/api/threads').map(call => call.body), [{ title: 'Hi' }, { title: 'Hi' }])
  assert.deepEqual(worker.refusals, [])
})

test('a dropped socket comes back on its own, and a stop waiting on it reports why when it cannot', async () => {
  const entry = await mount([...catalogRoutes(), [/^GET \/api\/threads\/t1\/run-status$/, () => ok({ busy: false, state: 'done' })]])
  await sleep(10)
  const first = threadSocket()
  assert.equal(first.readyState, 1)
  first.close()
  await sleep(2300)
  const second = threadSocket()
  assert.notEqual(second, first)
  assert.equal(second.readyState, 1, 'a replacement connected after the backoff')
  assert.deepEqual(await entry.worker.request('alma.stop', { threadId: 't1' }), { accepted: true })
  assert.deepEqual(second.sent, [JSON.stringify({ type: 'stop_generation', data: { threadId: 't1' } })])
  // From here on every socket fails: a routine refresh must not leak an unhandled rejection, and
  // `alma.stop` must say the connection did not come up rather than pretend the stop was sent.
  FakeSocket.fail = true
  second.close()
  await sleep(10)
  await entry.worker.command('alma.refresh')
  assert.equal(await entry.worker.request('alma.stop', { threadId: 't1' }).catch((error: Error) => error.message), 'Alma 实时连接未建立，请稍后重试')
  assert.deepEqual(second.sent.length, 1)
  assert.deepEqual(entry.worker.refusals, [])
})

test('settings: baseUrl is validated, pollSeconds has a 1 s floor, and deactivate stops the poll', async () => {
  const broken = await mount(catalogRoutes(), { baseUrl: 'ftp://nope' }, { online: false })
  assert.equal(await broken.worker.request('alma.models').catch((error: Error) => error.message), 'Alma API 地址无效：ftp://nope')
  await broken.worker.deactivate()
  const { worker, calls } = await mount(catalogRoutes(), { baseUrl: `${base}/`, pollSeconds: 1 })
  const polls = () => calls.filter(call => call.path.startsWith('/api/workspaces')).length
  assert.equal(polls(), 1, 'only the load at activation so far')
  await sleep(1200)
  assert.equal(polls(), 2)
  await worker.deactivate()
  await sleep(1100)
  assert.equal(polls(), 2)
})

test('alma.approvals maps pending tool requests, skipping ones whose id could not be echoed back', async () => {
  const pending = [
    { requestId: 'tool-approval-1-abc', source: 'bash', title: 'Allow Bash Command?', message: 'Execute command: touch x\nCommand:\ntouch x', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning', threadId: 't1', metadata: { toolCallId: 'c1', command: 'touch x' } },
    { requestId: 'bad id!', source: 'acp', title: 'Ignored' },
    { requestId: 'tool-approval-2-def', source: 'acp', title: 'Allow ACP Tool Permission?', message: 'run', threadId: 't2', metadata: { toolName: 'Read' }, type: 'danger' }
  ]
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/handoff\/tool-approvals$/, () => ok(pending)]
  ])
  assert.deepEqual(await worker.request('alma.approvals', {}), [
    { requestId: 'tool-approval-1-abc', threadId: 't1', source: 'bash', title: 'Allow Bash Command?', message: 'Execute command: touch x\nCommand:\ntouch x', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning', tool: 'touch x', rememberCommand: null },
    { requestId: 'tool-approval-2-def', threadId: 't2', source: 'acp', title: 'Allow ACP Tool Permission?', message: 'run', confirmLabel: '允许', cancelLabel: '拒绝', type: 'danger', tool: 'Read', rememberCommand: null }
  ])
  assert.equal(calls.filter(call => call.path === '/api/handoff/tool-approvals').length >= 1, true)
  assert.deepEqual(worker.refusals, [])
})

test('a raw newline inside an approval message does not hide the rest of the list', async () => {
  // Alma writes `message` verbatim into its JSON: literal newlines make the document invalid JSON.
  const raw = '[{"requestId":"tool-approval-3-ghi","source":"bash","title":"Allow Bash Command?","message":"line one\nline two","threadId":"t1","metadata":{"command":"touch y"}}]'
  const { worker } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/handoff\/tool-approvals$/, () => ({ status: 200, body: raw })]
  ])
  assert.deepEqual(await worker.request('alma.approvals', {}), [
    { requestId: 'tool-approval-3-ghi', threadId: 't1', source: 'bash', title: 'Allow Bash Command?', message: 'line one\nline two', confirmLabel: '允许', cancelLabel: '拒绝', type: 'warning', tool: 'touch y', rememberCommand: null }
  ])
  assert.deepEqual(worker.refusals, [])
})

test('the approval socket forwards requests and decisions, and the status item counts the wait', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/handoff\/tool-approvals$/, () => ok([{ requestId: 'tool-approval-0-old', source: 'bash', title: 'Old', message: 'waiting', threadId: 't1' }])]
  ])
  await sleep(20)
  const socket = approvalSocket()
  assert.ok(socket, 'the approval socket connects with the catalog')
  assert.ok(posts(entry, 'alma.approval.list').some(raw => raw.includes('tool-approval-0-old')))
  assert.ok(entry.host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 待批准 1'))

  socket.emitFrame({ type: 'show', request: { requestId: 'tool-approval-1-abc', source: 'bash', title: 'Allow Bash Command?', message: 'touch x', threadId: 't1', type: 'danger', metadata: { command: 'touch x' } } })
  await sleep(20)
  assert.deepEqual(posts(entry, 'alma.approval.show'), [
    '{"requestId":"tool-approval-1-abc","threadId":"t1","source":"bash","title":"Allow Bash Command?","message":"touch x","confirmLabel":"允许","cancelLabel":"拒绝","type":"danger","tool":"touch x","rememberCommand":null}'
  ])
  assert.deepEqual(entry.host.callsOf('notifications.show'), [{ title: 'Alma 等待批准', body: 'Allow Bash Command? · touch x' }])
  assert.ok(entry.host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 待批准 2'))

  socket.emitFrame({ type: 'resolved', decision: { requestId: 'tool-approval-1-abc', approved: false, reason: 'rejected', action: 'deny' } })
  socket.emitFrame({ type: 'resolved', decision: { requestId: 'bad id', approved: true } })
  socket.emitFrame({ type: 'show', request: { title: 'No id' } })
  socket.dispatchEvent(new MessageEvent('message', { data: '{not json' }))
  await sleep(20)
  assert.deepEqual(posts(entry, 'alma.approval.resolved'), ['{"requestId":"tool-approval-1-abc","approved":false,"action":"deny","reason":"rejected"}'])
  assert.ok(entry.host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 待批准 1'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.approval.respond posts the action Alma reads, and a settled request says so', async () => {
  let settled = false
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/handoff\/tool-approvals$/, () => settled ? { status: 409, body: { ok: false } } : ok({ ok: true })]
  ])
  assert.deepEqual(await entry.worker.request('alma.approval.respond', { requestId: 'tool-approval-1-abc', action: 'allow_once' }), { ok: true })
  assert.deepEqual(await entry.worker.request('alma.approval.respond', { requestId: 'tool-approval-1-abc', action: 'deny_with_reason', reason: 'not now' }), { ok: true })
  assert.deepEqual(entry.calls.filter(call => call.method === 'POST').map(call => [call.path, call.body]), [
    ['/api/handoff/tool-approvals', { requestId: 'tool-approval-1-abc', response: { action: 'allow_once' } }],
    ['/api/handoff/tool-approvals', { requestId: 'tool-approval-1-abc', response: { action: 'deny_with_reason', reason: 'not now' } }]
  ])
  settled = true
  assert.equal(await entry.worker.request('alma.approval.respond', { requestId: 'tool-approval-1-abc', action: 'deny' }).catch((error: Error) => error.message), '该审批已处理或已过期')
  const before = entry.calls.length
  assert.equal(await entry.worker.request('alma.approval.respond', { requestId: 'bad id', action: 'deny' }).catch((error: Error) => error.message), '审批 ID 无效')
  assert.equal(await entry.worker.request('alma.approval.respond', bad<{ requestId: string; action: 'deny' }>({ requestId: 'tool-approval-1-abc', action: 'maybe' })).catch((error: Error) => error.message), '审批动作无效')
  assert.equal(await entry.worker.request('alma.approval.respond', { requestId: ' ', action: 'deny' }).catch((error: Error) => error.message), '审批 不能为空')
  assert.equal(entry.calls.length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

// Project approval rules: the plugin's own closed catalog of fixed absolute-path reads, scoped to the
// Alma service *and* project *and* the project directory Alma reported, matched against the request's
// thread and exact command. None of these tests touch a running Alma.
const approvalService = 'http://alma.test'
const approvalPath = '/tmp/orca-smoke'
const approvalOtherPath = '/tmp/archived'
// The exact strings the worker renders for a project path; these are what the person copies into a
// thread and what the approval's `metadata.command` must equal byte for byte.
const approvalLs = (path = approvalPath) => `/bin/ls -la '${path.replace(/'/g, "'\\''")}'`
const approvalPwdLs = (path = approvalPath) => `/bin/pwd && /bin/ls -la '${path.replace(/'/g, "'\\''")}'`
const approvalRuleThreads = [
  ...threads,
  { id: 't3', title: 'Same project', workspaceId: 'w1', updatedAt: '2026-04-04T00:00:00.000Z' },
  { id: 't4', title: 'Subagent', workspaceId: 'w1', updatedAt: '2026-04-04T00:00:00.000Z' },
  { id: 't5', title: 'Other project', workspaceId: 'w2', updatedAt: '2026-04-04T00:00:00.000Z' }
]
// The pending list is mutable: every emitted `show` frame is also waiting in Alma, and a POST removes
// it, as the real service does. The worker re-reads this list before doing anything. Workspace paths
// are read from this mutable map so a test can move a project between reads.
const approvalRuleRoutes = (
  pending: any[] = [],
  workspacePaths: Record<string, string | undefined> = { w1: approvalPath, w2: approvalOtherPath }
): [RegExp, Handler][] => [
  // `/api/threads?ids=` shares a pathname with the catalog list; branch on the query here, first.
  [/^GET \/api\/threads$/, (body, url) => {
    const ids = url.searchParams.get('ids')
    return ok(ids ? approvalRuleThreads.filter(row => ids.split(',').includes(row.id)) : approvalRuleThreads)
  }],
  ...catalogRoutes(),
  [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Orca Smoke', path: workspacePaths.w1 })],
  [/^GET \/api\/workspaces\/w2$/, () => ok({ id: 'w2', name: 'Archived', path: workspacePaths.w2 })],
  [/^GET \/api\/handoff\/tool-approvals$/, () => ok(pending)],
  [/^POST \/api\/handoff\/tool-approvals$/, body => {
    const index = pending.findIndex(row => row?.requestId === body?.requestId)
    if (index >= 0) pending.splice(index, 1)
    return ok({ ok: true })
  }]
]
type ApprovalStoredRule = string | { operation: string; path?: string } | { command: string; path?: string }
// v3 stores the service, project and the absolute path each rule was created for. A project id alone
// is never the key, and a rule without its own path cannot authorize anything. A command rule stores
// the exact text; its path is display-only. `scope` and the receipt fields are optional here so tests
// that predate the broader scope keep testing the default `rules` shape.
const approvalStorage = (
  projects: Record<string, {
    enabled: boolean
    rules: ApprovalStoredRule[]
    scope?: 'rules' | 'readonly'
    autoCount?: number
    recentAuto?: { at: number; operation: string; command: string }[]
  }>,
  service = approvalService
) => ({
  'alma.approval.rules.v3': {
    version: 3,
    services: {
      [service]: {
        projects: Object.fromEntries(Object.entries(projects).map(([id, project]) => [id, {
          enabled: project.enabled,
          ...(project.scope ? { scope: project.scope } : {}),
          ...(project.autoCount !== undefined ? { autoCount: project.autoCount } : {}),
          ...(project.recentAuto ? { recentAuto: project.recentAuto } : {}),
          rules: project.rules.map((rule, index) => ({
            id: `rule-${id}-${index}`,
            ...(typeof rule === 'string'
              ? { kind: 'operation', operation: rule, path: approvalPath, createdAt: 1 }
              : 'command' in rule
                ? { kind: 'command', command: rule.command, path: rule.path ?? approvalPath, createdAt: 1 }
                : { kind: 'operation', operation: rule.operation, path: rule.path ?? approvalPath, createdAt: 1 })
          })),
          updatedAt: 1
        }]))
      }
    }
  }
})
// Real local bash approvals carry no `metadata.source`; top-level `source` is the tool, and Alma's
// analysis branch records `medium` plus an explicit non-write flag for absolute-path reads.
const bashApproval = (requestId: string, threadId: string, command: string, metadata: Record<string, unknown> = {}) => ({
  requestId, source: 'bash', title: 'Allow Bash Command?', message: `Execute command: ${command}`,
  threadId, type: 'warning', metadata: { command, riskLevel: 'medium', mightModifyFiles: false, ...metadata }
})
// A frame is only a hint; the request must also be waiting in Alma's own list.
const showApproval = (socket: FakeSocket, pending: any[], request: any) => {
  pending.push(request)
  socket.emitFrame({ type: 'show', request })
}
const approvalPosts = (entry: Mounted) => entry.calls
  .filter(call => call.method === 'POST' && call.path === '/api/handoff/tool-approvals')
  .map(call => call.body)

test('project approval rules default off, offer only fixed absolute-path reads, and stay per project', async () => {
  const entry = await mount(approvalRuleRoutes())
  const initial = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(initial.enabled, false)
  assert.equal(initial.service, approvalService)
  assert.equal(initial.workspacePath, approvalPath)
  assert.deepEqual(initial.rules, [])
  // The catalog is exactly two fixed read-only commands. Both embed the project's verified absolute
  // path; neither depends on cwd, and nothing takes a glob, a suffix, a script or a write.
  assert.deepEqual(initial.operations.map(operation => [operation.id, operation.command, operation.needsCwd]), [
    ['project-ls', `/bin/ls -la '${approvalPath}'`, false],
    ['project-pwd-ls', `/bin/pwd && /bin/ls -la '${approvalPath}'`, false]
  ])
  assert.equal(await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'rm-rf' }).catch((error: Error) => error.message), '不支持的操作；只能添加固定的只读项目命令')
  assert.equal(await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'pwd' }).catch((error: Error) => error.message), '不支持的操作；只能添加固定的只读项目命令')
  const added = await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'project-ls' })
  assert.equal(added.enabled, false)
  assert.deepEqual(added.rules.map(rule => [rule.operation, rule.command, rule.path, rule.pathMatches]), [
    ['project-ls', `/bin/ls -la '${approvalPath}'`, approvalPath, true]
  ])
  // Adding the same catalog operation twice is a no-op, not a second rule.
  const again = await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'project-ls' })
  assert.equal(again.rules.length, 1)
  // Another project starts empty and renders its own path: rules never leak across projects.
  const other = await entry.worker.request('alma.approval.rules', { workspaceId: 'w2' })
  assert.deepEqual(other.rules, [])
  assert.equal(other.workspacePath, approvalOtherPath)
  assert.equal(other.operations[0].command, `/bin/ls -la '${approvalOtherPath}'`)
  const enabled = await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: true })
  assert.equal(enabled.enabled, true)
  const removed = await entry.worker.request('alma.approval.rule.remove', { workspaceId: 'w1', ruleId: added.rules[0].id })
  assert.deepEqual(removed.rules, [])
  assert.equal(removed.enabled, true)
  await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'project-ls' })
  const cleared = await entry.worker.request('alma.approval.rules.clear', { workspaceId: 'w1' })
  assert.deepEqual(cleared.rules, [])
  assert.equal(cleared.enabled, false)
  assert.equal(await entry.worker.request('alma.approval.rules', { workspaceId: 'w9' }).catch((error: Error) => error.message), '项目不存在或已被删除')
  // Every write broadcasts the new state for other frames.
  assert.equal(posts(entry, 'alma.approval.rules.changed').length, 6)
  assert.deepEqual(entry.worker.refusals, [])
})

test('a project without a verified absolute path cannot use rules', async () => {
  const entry = await mount(approvalRuleRoutes([], { w1: undefined, w2: approvalOtherPath }))
  assert.equal(
    await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' }).catch((error: Error) => error.message),
    '项目没有可验证的绝对路径，不能使用固定路径规则'
  )
  assert.equal(
    await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'project-ls' }).catch((error: Error) => error.message),
    '项目没有可验证的绝对路径，不能使用固定路径规则'
  )
  assert.deepEqual(approvalPosts(entry), [])
})

test('a project rule auto-approves the exact command in two in-project dev threads, including thread-send', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  const socket = approvalSocket()
  // `alma thread send` / `alma thread spawn` mark the turn's metadata source as `thread-send`; two
  // development threads in the same project are the case this feature exists for. The metadata below
  // is the shape captured from a real installed Alma: no cwd, `medium`, `mightModifyFiles: false`,
  // `isSubagent: false` and `basis: 'unchecked'` from the analysis fallback.
  const real = { source: 'thread-send', isSubagent: false, basis: 'unchecked' }
  showApproval(socket, pending, bashApproval('tool-approval-10-a', 't3', approvalLs(), real))
  showApproval(socket, pending, bashApproval('tool-approval-10-b', 't4', approvalLs(), real))
  // A local interactive turn (no metadata origin) is covered too.
  showApproval(socket, pending, bashApproval('tool-approval-10-c', 't1', approvalLs()))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [
    { requestId: 'tool-approval-10-a', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-10-b', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-10-c', response: { action: 'allow_once' } }
  ])
  assert.equal(posts(entry, 'alma.approval.auto').length, 3)
  assert.equal(posts(entry, 'alma.approval.resolved').length, 3)
  // The plugin answers only this one request; it never writes an Alma "always allow" grant.
  assert.equal(entry.calls.some(call => JSON.stringify(call.body || '').includes('allow_always')), false)
})

test('panel save to one decision receipt: two real-format thread-send approvals in the same project', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending))
  // The panel saves the rule and turns the project's switch on. No test storage is pre-seeded.
  const saved = await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'project-ls', service: approvalService })
  assert.deepEqual(saved.rules.map(rule => [rule.operation, rule.path, rule.pathMatches]), [['project-ls', approvalPath, true]])
  await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: true, service: approvalService })
  // This is the exact metadata shape observed from the installed Alma's real analysis branch for
  // `/bin/ls -la '<project path>'` started by `alma thread spawn`: no cwd, medium, non-write,
  // not a subagent, thread-send origin, analysis basis `unchecked`.
  const metadata = {
    isSubagent: false, source: 'thread-send', riskLevel: 'medium',
    description: `Execute command: ${approvalLs()}`, mightModifyFiles: false, basis: 'unchecked'
  }
  const socket = approvalSocket()
  showApproval(socket, pending, bashApproval('tool-approval-22-a', 't3', approvalLs(), metadata))
  showApproval(socket, pending, bashApproval('tool-approval-22-b', 't4', approvalLs(), metadata))
  await sleep(15)
  // Exactly one allow_once per request, nothing else, and one receipt per request.
  assert.deepEqual(approvalPosts(entry), [
    { requestId: 'tool-approval-22-a', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-22-b', response: { action: 'allow_once' } }
  ])
  assert.equal(posts(entry, 'alma.approval.auto').length, 2)
  assert.equal(posts(entry, 'alma.approval.resolved').length, 2)
  assert.equal(entry.calls.some(call => JSON.stringify(call.body || '').includes('allow_always')), false)
  // A duplicate frame for an already-answered request posts nothing again.
  socket.emitFrame({ type: 'show', request: bashApproval('tool-approval-22-a', 't3', approvalLs(), metadata) })
  await sleep(10)
  assert.equal(approvalPosts(entry).length, 2)
})

test('rules do not cross projects, do not use prefixes, and an off project stays manual', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] }, w2: { enabled: true, rules: [] } })
  })
  const socket = approvalSocket()
  // w2 is enabled but owns no rule: w1's rule must not leak into w2.
  showApproval(socket, pending, bashApproval('tool-approval-11-a', 't5', approvalLs()))
  // A prefixed/suffixed shell string is not the exact catalog command.
  showApproval(socket, pending, bashApproval('tool-approval-11-c', 't1', `${approvalLs()} && rm -rf /`))
  // The thread has no workspace, so no project can be proven.
  showApproval(socket, pending, bashApproval('tool-approval-11-d', 't2', approvalLs()))
  // `ls` and git are not in the catalog at all, even when a pending request asks for them.
  showApproval(socket, pending, bashApproval('tool-approval-11-f', 't1', 'ls -la'))
  showApproval(socket, pending, bashApproval('tool-approval-11-g', 't1', 'git status'))
  // The same tool against another directory is a different command.
  showApproval(socket, pending, bashApproval('tool-approval-11-h', 't1', approvalLs('/tmp/elsewhere')))
  // Unquoted path spelling is not the catalog command either.
  showApproval(socket, pending, bashApproval('tool-approval-11-i', 't1', `/bin/ls -la ${approvalPath}`))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  assert.deepEqual(posts(entry, 'alma.approval.auto'), [])
  assert.equal(posts(entry, 'alma.approval.show').length, 7)
  // The same command in the project that does own the rule is still answered.
  showApproval(socket, pending, bashApproval('tool-approval-11-e', 't1', approvalLs()))
  await sleep(10)
  assert.deepEqual(approvalPosts(entry), [{ requestId: 'tool-approval-11-e', response: { action: 'allow_once' } }])
})

test('a project whose switch is off keeps manual approval even with a matching rule', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: false, rules: ['project-ls'] } })
  })
  showApproval(approvalSocket(), pending, bashApproval('tool-approval-11-off', 't1', approvalLs()))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  assert.equal(posts(entry, 'alma.approval.show').length, 1)
})

test('disabling, removing and clearing a rule each stop auto-approval', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  const socket = approvalSocket()
  await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: false })
  showApproval(socket, pending, bashApproval('tool-approval-12-a', 't1', approvalLs()))
  await sleep(10)
  await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: true })
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  await entry.worker.request('alma.approval.rule.remove', { workspaceId: 'w1', ruleId: state.rules[0].id })
  showApproval(socket, pending, bashApproval('tool-approval-12-b', 't1', approvalLs()))
  await sleep(10)
  await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'project-ls' })
  await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: true })
  await entry.worker.request('alma.approval.rules.clear', { workspaceId: 'w1' })
  showApproval(socket, pending, bashApproval('tool-approval-12-c', 't1', approvalLs()))
  await sleep(10)
  assert.deepEqual(approvalPosts(entry), [])
  assert.deepEqual(posts(entry, 'alma.approval.auto'), [])
})

test('a pending request found on connect is auto-approved once, and a duplicate frame is ignored', async () => {
  const pending = [bashApproval('tool-approval-13-a', 't1', approvalLs())]
  const entry = await mount(approvalRuleRoutes(pending), {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  await sleep(15)
  // The reconnect snapshot posts the list, then answers the pending request.
  assert.equal(posts(entry, 'alma.approval.list').length, 1)
  assert.deepEqual(approvalPosts(entry), [{ requestId: 'tool-approval-13-a', response: { action: 'allow_once' } }])
  approvalSocket().emitFrame({ type: 'show', request: pending[0] ?? bashApproval('tool-approval-13-a', 't1', approvalLs()) })
  await sleep(10)
  assert.deepEqual(approvalPosts(entry), [{ requestId: 'tool-approval-13-a', response: { action: 'allow_once' } }])
  assert.deepEqual(posts(entry, 'alma.approval.show'), [])
})

test('requests the plugin cannot prove are left to Alma manual approval', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  const socket = approvalSocket()
  const base = bashApproval('tool-approval-14-a', 't1', approvalLs())
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-a', threadId: '' })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-b', metadata: {} })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-c', source: 'acp' })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-d', type: 'danger' })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-e', metadata: { command: approvalLs(), riskLevel: 'high', mightModifyFiles: false } })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-f', metadata: { command: approvalLs(), riskLevel: 'medium', mightModifyFiles: false, source: 'cron' } })
  // An origin this plugin does not positively know as local is not trusted, even if it smells local.
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-h', metadata: { command: approvalLs(), riskLevel: 'medium', mightModifyFiles: false, source: 'window' } })
  // A missing risk, a missing non-write flag, or an explicit write classification is not evidence of
  // a read-only request.
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-i', metadata: { command: approvalLs(), mightModifyFiles: false } })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-k', metadata: { command: approvalLs(), riskLevel: 'medium' } })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-l', metadata: { command: approvalLs(), riskLevel: 'medium', mightModifyFiles: true } })
  // `safe`/`low` would not have produced this prompt in Alma's analysis branch.
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-m', metadata: { command: approvalLs(), riskLevel: 'safe', mightModifyFiles: false } })
  // The command must be byte-for-byte the rendered catalog entry, not a whitespace variant.
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-j', metadata: { command: `${approvalLs()} `, riskLevel: 'medium', mightModifyFiles: false } })
  showApproval(socket, pending, { ...base, requestId: 'tool-approval-14-g', threadId: 't9' })
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  assert.deepEqual(posts(entry, 'alma.approval.auto'), [])
  assert.equal(posts(entry, 'alma.approval.show').length, 13)
})

test('a forged show frame is ignored: the request is re-read from Alma', async () => {
  // Alma's pending row says an arbitrary ls; the frame pretends its metadata says the catalog command.
  // Only the authoritative row may decide, so nothing is approved.
  const authoritative = bashApproval('tool-approval-16-a', 't1', 'ls -la /')
  const pending = [authoritative]
  const entry = await mount(approvalRuleRoutes(pending), {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  approvalSocket().emitFrame({ type: 'show', request: { ...authoritative, metadata: { command: approvalLs(), riskLevel: 'medium', mightModifyFiles: false } } })
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  assert.deepEqual(posts(entry, 'alma.approval.auto'), [])
})

test('a tampered rule store keeps only known operations with canonical paths and derives the command', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: {
      'alma.approval.rules.v3': {
        version: 3,
        services: {
          [approvalService]: {
            projects: {
              w1: {
                enabled: true,
                rules: [
                  { id: 'rule-fake-0', operation: 'rm-rf', path: approvalPath, createdAt: 1 },
                  // The command in storage is never read; the catalog renders it from `path`.
                  { id: 'rule-fake-1', operation: 'project-ls', path: approvalPath, createdAt: 1, command: 'rm -rf /' },
                  // A non-canonical or relative path is dropped rather than repaired from the project.
                  { id: 'rule-fake-2', operation: 'project-pwd-ls', path: '/tmp/../etc', createdAt: 1 },
                  { id: 'rule-fake-3', operation: 'project-pwd-ls', path: 'tmp/relative', createdAt: 1 }
                ],
                updatedAt: 1
              }
            }
          }
        }
      }
    }
  })
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.deepEqual(state.rules.map(rule => [rule.operation, rule.command, rule.path, rule.pathMatches]), [
    ['project-ls', approvalLs(), approvalPath, true]
  ])
  const socket = approvalSocket()
  showApproval(socket, pending, bashApproval('tool-approval-15-a', 't1', 'rm -rf /'))
  showApproval(socket, pending, bashApproval('tool-approval-15-b', 't1', approvalLs()))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [{ requestId: 'tool-approval-15-b', response: { action: 'allow_once' } }])
})

test('a legacy v1 or v2 rule store is not read and never auto-enables', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: {
      'alma.approval.rules.v1': {
        version: 1,
        projects: { w1: { enabled: true, rules: [{ id: 'rule-old-0', operation: 'pwd', createdAt: 1 }], updatedAt: 1 } }
      },
      // v2 had no path, so it cannot say which directory its rule was for.
      'alma.approval.rules.v2': {
        version: 2,
        services: {
          [approvalService]: {
            projects: { w1: { enabled: true, rules: [{ id: 'rule-old-1', operation: 'pwd', createdAt: 1 }], updatedAt: 1 } }
          }
        }
      }
    }
  })
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(state.enabled, false)
  assert.deepEqual(state.rules, [])
  showApproval(approvalSocket(), pending, bashApproval('tool-approval-17-a', 't1', 'pwd'))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
})

test('moving the project path invalidates its rules until the operation is re-added', async () => {
  const pending: any[] = []
  const paths: Record<string, string | undefined> = { w1: approvalPath, w2: approvalOtherPath }
  const entry = await mount(approvalRuleRoutes(pending, paths), {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  const socket = approvalSocket()
  showApproval(socket, pending, bashApproval('tool-approval-18-a', 't1', approvalLs()))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 1)

  // Alma now reports a different directory for the same project id.
  paths.w1 = '/tmp/orca-moved'
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(state.workspacePath, '/tmp/orca-moved')
  assert.equal(state.rules[0].path, approvalPath)
  assert.equal(state.rules[0].pathMatches, false)
  // Neither the old command nor the new directory's command is answered by the old rule.
  showApproval(socket, pending, bashApproval('tool-approval-18-b', 't1', approvalLs()))
  showApproval(socket, pending, bashApproval('tool-approval-18-c', 't1', approvalLs('/tmp/orca-moved')))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 1)

  // Re-adding the operation refreshes the rule to the path Alma reports now.
  const refreshed = await entry.worker.request('alma.approval.rule.add', { workspaceId: 'w1', operation: 'project-ls' })
  assert.equal(refreshed.rules[0].path, '/tmp/orca-moved')
  assert.equal(refreshed.rules[0].pathMatches, true)
  showApproval(socket, pending, bashApproval('tool-approval-18-d', 't1', approvalLs('/tmp/orca-moved')))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 2)
})

test('a project path with shell metacharacters is quoted as one operand', async () => {
  const special = "/tmp/orca's $HOME; `id` & (x)"
  const quoted = `'/tmp/orca'\\''s $HOME; \`id\` & (x)'`
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending, { w1: special, w2: approvalOtherPath }), {}, {
    storage: approvalStorage({ w1: { enabled: true, rules: [{ operation: 'project-ls', path: special }] } })
  })
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(state.workspacePath, special)
  assert.equal(state.rules[0].command, `/bin/ls -la ${quoted}`)
  assert.equal(state.operations[0].command, `/bin/ls -la ${quoted}`)
  const socket = approvalSocket()
  // The unquoted spelling and a command that only shares the prefix are not the catalog command.
  showApproval(socket, pending, bashApproval('tool-approval-19-a', 't1', `/bin/ls -la ${special}`))
  showApproval(socket, pending, bashApproval('tool-approval-19-b', 't1', `/bin/ls -la ${quoted} && id`))
  showApproval(socket, pending, bashApproval('tool-approval-19-c', 't1', `/bin/ls -la ${quoted}`))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [{ requestId: 'tool-approval-19-c', response: { action: 'allow_once' } }])
})

test('a path with a trailing space is preserved, while a control character is refused', async () => {
  const spaced = '/tmp/orca-smoke '
  const entry = await mount(approvalRuleRoutes([], { w1: spaced, w2: approvalOtherPath }))
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(state.workspacePath, spaced)
  assert.equal(state.operations[0].command, `/bin/ls -la '${spaced}'`)
  const bad = await mount(approvalRuleRoutes([], { w1: '/tmp/bad\npath', w2: approvalOtherPath }))
  assert.equal(
    await bad.worker.request('alma.approval.rules', { workspaceId: 'w1' }).catch((error: Error) => error.message),
    '项目没有可验证的绝对路径，不能使用固定路径规则'
  )
})

test('two Alma services with the same project id never share rules, approvals or callbacks', async () => {
  const serviceB = 'http://other.test'
  const pendingA: any[] = []
  const pendingB: any[] = []
  const settle = (list: any[], body: any) => {
    const index = list.findIndex(row => row?.requestId === body?.requestId)
    if (index >= 0) list.splice(index, 1)
  }
  const routes: [RegExp, Handler][] = [
    [/^GET \/api\/threads$/, (body, url) => {
      const ids = url.searchParams.get('ids')
      return ok(ids ? approvalRuleThreads.filter(row => ids.split(',').includes(row.id)) : approvalRuleThreads)
    }],
    [/^GET \/api\/workspaces$/, () => ok(workspaces)],
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Orca Smoke', path: approvalPath })],
    [/^GET \/api\/handoff\/tool-approvals$/, (body, url) => ok(url.host === 'other.test' ? pendingB : pendingA)],
    [/^POST \/api\/handoff\/tool-approvals$/, (body, url) => {
      settle(url.host === 'other.test' ? pendingB : pendingA, body)
      return ok({ ok: true })
    }]
  ]
  // Only service A has the project's rule. B is a different Alma with the same `w1` id.
  const entry = await mount(routes, {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  const socketA = FakeSocket.instances.filter(item => item.url === 'ws://alma.test/ws/handoff/tool-approvals').at(-1)!
  showApproval(socketA, pendingA, bashApproval('tool-approval-20-a', 't1', approvalLs()))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 1)

  // Switch the configured address. The same project id on B must show no inherited rule.
  entry.host.respond('settings.get', { settings: { baseUrl: serviceB } })
  await entry.worker.request('alma.catalog')
  await sleep(10)
  const stateB = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(stateB.service, serviceB)
  assert.equal(stateB.enabled, false)
  assert.deepEqual(stateB.rules, [])
  // A write still naming the old service is refused, so a late panel cannot seed or enable B's rules.
  assert.equal(
    await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: true, service: approvalService })
      .catch((error: Error) => error.message),
    'Alma 服务地址已更改，请重新打开项目后再修改规则'
  )
  // The old service's callback is not sent anywhere after the switch, and B has no rule to match.
  const answered = approvalPosts(entry).length
  socketA.emitFrame({ type: 'show', request: bashApproval('tool-approval-20-b', 't1', approvalLs()) })
  const socketB = FakeSocket.instances.filter(item => item.url === 'ws://other.test/ws/handoff/tool-approvals').at(-1)!
  showApproval(socketB, pendingB, bashApproval('tool-approval-20-c', 't1', approvalLs()))
  await sleep(20)
  assert.equal(approvalPosts(entry).length, answered)
  // The switched socket is the new service's, not the closed original one.
  assert.notEqual(socketA, socketB)
})

test('the old service is not answered once the address setting changes, even before a refresh', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, { storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls'] } }) })
  const socketA = approvalSocket()
  // The setting moves to another Alma, but no catalog refresh has torn the old socket down yet.
  entry.host.respond('settings.get', { settings: { baseUrl: 'http://other.test' } })
  showApproval(socketA, pending, bashApproval('tool-approval-21-a', 't1', approvalLs()))
  await sleep(20)
  assert.deepEqual(approvalPosts(entry), [])
  // The panel is told the rule could not be applied, so the request stays with the person.
  const auto = posts(entry, 'alma.approval.auto').map(line => JSON.parse(line))
  assert.equal(auto.length, 1)
  assert.equal(auto[0].ok, false)
})

// Remembered command rules: one exact bash command saved from a real pending request. These tests use
// only the recorded stand-in Alma; nothing here is approved for real.
const storedProject = (entry: Mounted) =>
  (entry.host.data().storage['alma.approval.rules.v3'] as any)?.services?.[approvalService]?.projects?.w1

test('a pending request is remembered as an exact stored command without approving it', async () => {
  const pending: any[] = []
  const command = '/usr/bin/git status --short'
  const entry = await mount(approvalRuleRoutes(pending))
  const socket = approvalSocket()
  showApproval(socket, pending, bashApproval('tool-approval-30-a', 't3', command, { source: 'thread-send' }))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  // The panel is told this command is eligible to remember; the worker checks it again on creation.
  assert.equal((await entry.worker.request('alma.approvals', {}) as any)[0].rememberCommand, command)
  const result = await entry.worker.request('alma.approval.rule.remember', { requestId: 'tool-approval-30-a' })
  assert.equal(result.approved, false)
  assert.equal(result.rules.enabled, true)
  assert.deepEqual(result.rules.rules.map(rule => [rule.kind, rule.operation, rule.command, rule.path, rule.pathMatches]), [
    ['command', null, command, approvalPath, true]
  ])
  // Creating the rule answers nothing: the request is still waiting and no decision was posted.
  assert.deepEqual(approvalPosts(entry), [])
  assert.equal(pending.length, 1)
  // The saved text is the request's command, byte for byte, with the project path and service.
  assert.deepEqual(storedProject(entry).rules.map((rule: any) => [rule.kind, rule.command, rule.path]), [
    ['command', command, approvalPath]
  ])
  assert.equal(posts(entry, 'alma.approval.rules.changed').length, 1)
})

test('remember and allow once saves the rule and posts exactly one allow_once', async () => {
  const pending: any[] = []
  const command = '/usr/bin/git log -1 --oneline'
  const entry = await mount(approvalRuleRoutes(pending))
  showApproval(approvalSocket(), pending, bashApproval('tool-approval-31-a', 't1', command))
  await sleep(15)
  const result = await entry.worker.request('alma.approval.rule.remember', { requestId: 'tool-approval-31-a', approveRequest: true })
  assert.equal(result.approved, true)
  assert.deepEqual(approvalPosts(entry), [
    { requestId: 'tool-approval-31-a', response: { action: 'allow_once' } }
  ])
  // The only decision body is allow_once; an Alma grant is never written.
  assert.equal(entry.calls.some(call => JSON.stringify(call.body || '').includes('allow_always')), false)
  assert.equal(pending.length, 0)
  assert.equal(storedProject(entry).rules[0].command, command)
  assert.ok(posts(entry, 'alma.approval.resolved').some(raw => raw.includes('tool-approval-31-a')))
})

test('remember refuses a forged, unknown or malformed request id and writes nothing', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending))
  // A well-formed id that is not in Alma's pending list cannot be remembered.
  assert.equal(
    await entry.worker.request('alma.approval.rule.remember', { requestId: 'tool-approval-39-fake' }).catch((error: Error) => error.message),
    '该审批已处理或已过期，无法记住'
  )
  assert.equal(
    await entry.worker.request('alma.approval.rule.remember', { requestId: 'not a request id' }).catch((error: Error) => error.message),
    '审批 ID 无效'
  )
  assert.equal(
    await entry.worker.request('alma.approval.rule.remember', {
      requestId: 'tool-approval-39-fake', approveRequest: 'yes' as unknown as boolean
    }).catch((error: Error) => error.message),
    '允许一次标志必须是布尔值'
  )
  assert.equal(storedProject(entry), undefined)
  assert.deepEqual(approvalPosts(entry), [])
  assert.deepEqual(posts(entry, 'alma.approval.rules.changed'), [])
})

test('remember refuses high risk, writes, external origins and non-bash requests', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending))
  const command = '/usr/bin/git status'
  const rows: [string, any][] = [
    ['high', bashApproval('tool-approval-32-a', 't1', command, { riskLevel: 'high' })],
    ['write', bashApproval('tool-approval-32-b', 't1', command, { mightModifyFiles: true })],
    ['missing risk', bashApproval('tool-approval-32-c', 't1', command, { riskLevel: undefined })],
    ['cron', bashApproval('tool-approval-32-d', 't1', command, { source: 'cron' })],
    ['window', bashApproval('tool-approval-32-e', 't1', command, { source: 'window' })],
    ['danger type', { ...bashApproval('tool-approval-32-f', 't1', command), type: 'danger' }],
    ['acp source', { ...bashApproval('tool-approval-32-g', 't1', command), source: 'acp' }]
  ]
  for (const [label, row] of rows) {
    pending.push(row)
    assert.equal(
      await entry.worker.request('alma.approval.rule.remember', { requestId: row.requestId }).catch((error: Error) => error.message),
      '这条请求不能记住：只支持本机来源、bash、medium 风险且非写入的请求',
      label
    )
  }
  assert.equal(storedProject(entry), undefined)
  assert.deepEqual(approvalPosts(entry), [])
})

test('remember refuses empty, multi-line, control-character and over-long commands', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending))
  const commands = ['', '   ', 'echo one\necho two', 'echo one\recho two', 'echo a\tb', 'echo a\u0000b', 'x'.repeat(2001)]
  for (const [index, command] of commands.entries()) {
    const row = bashApproval(`tool-approval-33-${index}`, 't1', command)
    pending.push(row)
    const message = await entry.worker.request('alma.approval.rule.remember', { requestId: row.requestId })
      .catch((error: Error) => error.message)
    assert.equal(
      message,
      index === 0
        ? '这条请求不能记住：只支持本机来源、bash、medium 风险且非写入的请求'
        : '命令为空、含换行或控制字符、或超过 2000 字符，不能记住',
      JSON.stringify(command.slice(0, 20))
    )
  }
  assert.equal(storedProject(entry), undefined)
  assert.deepEqual(approvalPosts(entry), [])
})

test('a remembered command auto-approves the same text in every thread of its project', async () => {
  const pending: any[] = []
  const command = '/usr/bin/git status --short'
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: true, rules: [{ command }] } })
  })
  const socket = approvalSocket()
  // Local interactive, `alma thread send` and `alma thread spawn` (thread-send) are all covered.
  showApproval(socket, pending, bashApproval('tool-approval-34-a', 't1', command))
  showApproval(socket, pending, bashApproval('tool-approval-34-b', 't3', command, { source: 'thread-send', isSubagent: false }))
  showApproval(socket, pending, bashApproval('tool-approval-34-c', 't4', command, { source: 'thread-send' }))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [
    { requestId: 'tool-approval-34-a', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-34-b', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-34-c', response: { action: 'allow_once' } }
  ])
  assert.equal(posts(entry, 'alma.approval.auto').length, 3)
})

test('a remembered command does not match another project or another Alma service', async () => {
  const command = '/usr/bin/git status --short'
  const serviceB = 'http://other.test'
  const pendingA: any[] = []
  const pendingB: any[] = []
  const settle = (list: any[], body: any) => {
    const index = list.findIndex(row => row?.requestId === body?.requestId)
    if (index >= 0) list.splice(index, 1)
  }
  const routes: [RegExp, Handler][] = [
    [/^GET \/api\/threads$/, (body, url) => {
      const ids = url.searchParams.get('ids')
      return ok(ids ? approvalRuleThreads.filter(row => ids.split(',').includes(row.id)) : approvalRuleThreads)
    }],
    [/^GET \/api\/workspaces$/, () => ok(workspaces)],
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Orca Smoke', path: approvalPath })],
    [/^GET \/api\/workspaces\/w2$/, () => ok({ id: 'w2', name: 'Archived', path: approvalOtherPath })],
    [/^GET \/api\/handoff\/tool-approvals$/, (body, url) => ok(url.host === 'other.test' ? pendingB : pendingA)],
    [/^POST \/api\/handoff\/tool-approvals$/, (body, url) => {
      settle(url.host === 'other.test' ? pendingB : pendingA, body)
      return ok({ ok: true })
    }]
  ]
  const entry = await mount(routes, {}, { storage: approvalStorage({ w1: { enabled: true, rules: [{ command }] } }) })
  const socketA = FakeSocket.instances.filter(item => item.url === 'ws://alma.test/ws/handoff/tool-approvals').at(-1)!
  // The same text in another project is a different rule set.
  showApproval(socketA, pendingA, bashApproval('tool-approval-35-a', 't5', command))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  // It still matches in the project it was remembered for.
  showApproval(socketA, pendingA, bashApproval('tool-approval-35-b', 't1', command))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 1)
  // Switch Alma. The same project id on the new service inherits nothing.
  entry.host.respond('settings.get', { settings: { baseUrl: serviceB } })
  await entry.worker.request('alma.catalog')
  await sleep(10)
  const stateB = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(stateB.service, serviceB)
  assert.equal(stateB.enabled, false)
  assert.deepEqual(stateB.rules, [])
  const socketB = FakeSocket.instances.filter(item => item.url === 'ws://other.test/ws/handoff/tool-approvals').at(-1)!
  showApproval(socketB, pendingB, bashApproval('tool-approval-35-c', 't1', command))
  await sleep(20)
  assert.equal(approvalPosts(entry).length, 1)
})

test('revoking a remembered command returns that exact text to manual approval', async () => {
  const command = '/usr/bin/git status'
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: true, rules: [{ command }] } })
  })
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.deepEqual(state.rules.map(rule => [rule.kind, rule.command]), [['command', command]])
  await entry.worker.request('alma.approval.rule.remove', { workspaceId: 'w1', ruleId: state.rules[0].id })
  showApproval(approvalSocket(), pending, bashApproval('tool-approval-36-a', 't1', command))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  assert.equal(posts(entry, 'alma.approval.show').length, 1)
  assert.deepEqual(posts(entry, 'alma.approval.auto'), [])
})

test('a moved project invalidates directory rules but not a remembered command', async () => {
  const command = '/usr/bin/git status --short'
  const paths: Record<string, string | undefined> = { w1: approvalPath, w2: approvalOtherPath }
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending, paths), {}, {
    storage: approvalStorage({ w1: { enabled: true, rules: ['project-ls', { command }] } })
  })
  paths.w1 = '/tmp/orca-moved'
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.deepEqual(state.rules.map(rule => [rule.kind, rule.pathMatches]), [['operation', false], ['command', false]])
  const socket = approvalSocket()
  // Neither the old directory's catalog command nor the new one matches the stale catalog rule.
  showApproval(socket, pending, bashApproval('tool-approval-37-a', 't1', approvalLs()))
  showApproval(socket, pending, bashApproval('tool-approval-37-b', 't1', approvalLs('/tmp/orca-moved')))
  // The remembered text is unaffected by the directory change.
  showApproval(socket, pending, bashApproval('tool-approval-37-c', 't1', command))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [
    { requestId: 'tool-approval-37-c', response: { action: 'allow_once' } }
  ])
})

test('a tampered store keeps only well-formed command rows and never derives commands', async () => {
  const valid = '/usr/bin/true'
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: {
      'alma.approval.rules.v3': {
        version: 3,
        services: {
          [approvalService]: {
            projects: {
              w1: {
                enabled: true,
                rules: [
                  { kind: 'command', id: 'rule-cmd-ok', command: valid, path: approvalPath, createdAt: 1 },
                  { kind: 'command', id: 'rule-cmd-newline', command: 'true\nfalse', path: approvalPath, createdAt: 1 },
                  { kind: 'command', id: 'rule-cmd-empty', command: '', path: approvalPath, createdAt: 1 },
                  { kind: 'command', id: 'rule-cmd-long', command: 'x'.repeat(2001), path: approvalPath, createdAt: 1 },
                  { kind: 'command', id: 'rule-cmd-dup', command: valid, path: approvalPath, createdAt: 1 },
                  // A command row still needs a canonical project path; its text is never rebuilt.
                  { kind: 'command', id: 'rule-cmd-badpath', command: '/bin/false', path: '/tmp/../etc', createdAt: 1 },
                  { kind: 'operation', id: 'rule-op-bad', operation: 'rm-rf', path: approvalPath, createdAt: 1 },
                  // A row written before `kind` existed is still an operation rule.
                  { id: 'rule-op-legacy', operation: 'project-ls', path: approvalPath, createdAt: 1 }
                ],
                updatedAt: 1
              }
            }
          }
        }
      }
    }
  })
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.deepEqual(state.rules.map(rule => [rule.kind, rule.command]), [
    ['command', valid],
    ['operation', approvalLs()]
  ])
  const socket = approvalSocket()
  showApproval(socket, pending, bashApproval('tool-approval-38-a', 't1', valid))
  showApproval(socket, pending, bashApproval('tool-approval-38-b', 't1', 'true\nfalse'))
  showApproval(socket, pending, bashApproval('tool-approval-38-c', 't1', 'x'.repeat(2001)))
  showApproval(socket, pending, bashApproval('tool-approval-38-d', 't1', '/bin/false'))
  showApproval(socket, pending, bashApproval('tool-approval-38-e', 't1', approvalLs()))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [
    { requestId: 'tool-approval-38-a', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-38-e', response: { action: 'allow_once' } }
  ])
})

// The expanded scope: instead of requiring the exact text of a stored rule, `readonly` answers any
// request that still passes every safety gate (authoritative row, local origin, bash, warning, medium,
// non-write) in a project with a verified path. Nothing here skips the gates; these tests prove that.
test('the approval scope defaults to stored rules and read-only needs an explicit confirmation', async () => {
  const entry = await mount(approvalRuleRoutes())
  const initial = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(initial.scope, 'rules')
  assert.equal(initial.autoCount, 0)
  assert.deepEqual(initial.recentAuto, [])
  const broadcasts = posts(entry, 'alma.approval.rules.changed').length
  // One click alone must never widen the scope, and a truthy string is not a confirmation.
  assert.equal(
    await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w1', scope: 'readonly' })
      .catch((error: Error) => error.message),
    '开启只读命令自动批准需要先确认风险'
  )
  assert.equal(
    await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w1', scope: 'readonly', confirmReadOnly: bad<boolean>('yes') })
      .catch((error: Error) => error.message),
    '开启只读命令自动批准需要先确认风险'
  )
  assert.equal(
    await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w1', scope: bad<'rules'>('everything') })
      .catch((error: Error) => error.message),
    '自动批准范围无效'
  )
  assert.equal(posts(entry, 'alma.approval.rules.changed').length, broadcasts)
  const confirmed = await entry.worker.request('alma.approval.rules.scope', {
    workspaceId: 'w1', scope: 'readonly', confirmReadOnly: true
  })
  assert.equal(confirmed.scope, 'readonly')
  // A scope with the master switch off would cover nothing, so confirming also turns it on.
  assert.equal(confirmed.enabled, true)
  assert.equal(posts(entry, 'alma.approval.rules.changed').length, broadcasts + 1)
  assert.equal(storedProject(entry).scope, 'readonly')
  assert.equal(storedProject(entry).enabled, true)
  // Narrowing is immediate and needs no confirmation; it leaves the switch as it is.
  const narrowed = await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w1', scope: 'rules' })
  assert.equal(narrowed.scope, 'rules')
  assert.equal(narrowed.enabled, true)
  assert.equal(storedProject(entry).scope, 'rules')
  // Writes still refuse a stale service and an unknown project.
  assert.equal(
    await entry.worker.request('alma.approval.rules.scope', {
      workspaceId: 'w1', scope: 'rules', service: 'http://other.test'
    }).catch((error: Error) => error.message),
    'Alma 服务地址已更改，请重新打开项目后再修改规则'
  )
  assert.equal(
    await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w9', scope: 'rules' })
      .catch((error: Error) => error.message),
    '项目不存在或已被删除'
  )
  // Revoking everything returns the project to the narrow default, so re-enabling later cannot
  // silently restore a broad scope the person has forgotten about.
  await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w1', scope: 'readonly', confirmReadOnly: true })
  const cleared = await entry.worker.request('alma.approval.rules.clear', { workspaceId: 'w1' })
  assert.equal(cleared.enabled, false)
  assert.equal(cleared.scope, 'rules')
  assert.equal(storedProject(entry).scope, 'rules')
  assert.deepEqual(entry.worker.refusals, [])
})

test('the read-only scope answers any safe local bash request with one allow_once and one receipt', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: true, scope: 'readonly', rules: [] } })
  })
  const socket = approvalSocket()
  // None of these appears in a stored rule: the exact-text requirement is what this scope removes.
  const commands = [
    '/usr/bin/git status --short',
    '/bin/cat /etc/hosts',
    `/bin/ls -la ${approvalOtherPath}`
  ]
  showApproval(socket, pending, bashApproval('tool-approval-40-a', 't1', commands[0]))
  showApproval(socket, pending, bashApproval('tool-approval-40-b', 't3', commands[1], { source: 'thread-send', isSubagent: false }))
  showApproval(socket, pending, bashApproval('tool-approval-40-c', 't4', commands[2]))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [
    { requestId: 'tool-approval-40-a', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-40-b', response: { action: 'allow_once' } },
    { requestId: 'tool-approval-40-c', response: { action: 'allow_once' } }
  ])
  const auto = posts(entry, 'alma.approval.auto').map(raw => JSON.parse(raw))
  assert.deepEqual(auto.map(row => [row.requestId, row.ruleId, row.operation, row.ok]), [
    ['tool-approval-40-a', null, 'safe-readonly', true],
    ['tool-approval-40-b', null, 'safe-readonly', true],
    ['tool-approval-40-c', null, 'safe-readonly', true]
  ])
  assert.equal(entry.calls.some(call => JSON.stringify(call.body || '').includes('allow_always')), false)
  // The receipts are durable in the project state, newest first, and hold no message or title.
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(state.autoCount, 3)
  assert.deepEqual(state.recentAuto.map(record => record.operation), ['safe-readonly', 'safe-readonly', 'safe-readonly'])
  assert.deepEqual(state.recentAuto.map(record => record.command), [commands[2], commands[1], commands[0]])
  assert.deepEqual(Object.keys(state.recentAuto[0]).sort(), ['at', 'command', 'operation'])
})

test('the read-only scope still leaves high risk, writes, ACP and external origins to a person', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: true, scope: 'readonly', rules: [] } })
  })
  const socket = approvalSocket()
  const command = '/usr/bin/git status'
  showApproval(socket, pending, bashApproval('tool-approval-41-a', 't1', command, { riskLevel: 'high' }))
  showApproval(socket, pending, bashApproval('tool-approval-41-b', 't1', command, { mightModifyFiles: true }))
  showApproval(socket, pending, bashApproval('tool-approval-41-c', 't1', command, { riskLevel: undefined }))
  showApproval(socket, pending, bashApproval('tool-approval-41-d', 't1', command, { source: 'cron' }))
  showApproval(socket, pending, bashApproval('tool-approval-41-e', 't1', command, { source: 'dispatch' }))
  showApproval(socket, pending, bashApproval('tool-approval-41-f', 't1', command, { source: 'routed' }))
  showApproval(socket, pending, bashApproval('tool-approval-41-g', 't1', command, { source: 'window' }))
  showApproval(socket, pending, { ...bashApproval('tool-approval-41-h', 't1', command), source: 'acp' })
  showApproval(socket, pending, { ...bashApproval('tool-approval-41-i', 't1', command), type: 'danger' })
  // A thread with no project proves no project scope.
  showApproval(socket, pending, bashApproval('tool-approval-41-j', 't2', command))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  assert.deepEqual(posts(entry, 'alma.approval.auto'), [])
  assert.equal(posts(entry, 'alma.approval.show').length, 10)
  // A frame may claim anything; the authoritative pending row still decides.
  const forged = bashApproval('tool-approval-41-k', 't1', command, { riskLevel: 'high' })
  pending.push(forged)
  socket.emitFrame({ type: 'show', request: { ...forged, metadata: { ...forged.metadata, riskLevel: 'medium' } } })
  await sleep(15)
  assert.deepEqual(approvalPosts(entry), [])
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(state.autoCount, 0)
  assert.deepEqual(state.recentAuto, [])
})

test('switching back to stored rules or turning the switch off stops read-only auto-approval', async () => {
  const pending: any[] = []
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: true, scope: 'readonly', rules: [] } })
  })
  const socket = approvalSocket()
  const command = '/usr/bin/git status'
  showApproval(socket, pending, bashApproval('tool-approval-42-a', 't1', command))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 1)
  // Narrowing the scope wins for the next request.
  await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w1', scope: 'rules' })
  showApproval(socket, pending, bashApproval('tool-approval-42-b', 't1', command))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 1)
  // Turning the master switch off does the same even in the broader scope.
  await entry.worker.request('alma.approval.rules.scope', { workspaceId: 'w1', scope: 'readonly', confirmReadOnly: true })
  await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: false })
  showApproval(socket, pending, bashApproval('tool-approval-42-c', 't1', command))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 1)
  assert.equal(posts(entry, 'alma.approval.auto').length, 1)
  // Turning it back on resumes the stored scope.
  await entry.worker.request('alma.approval.rules.enable', { workspaceId: 'w1', enabled: true })
  showApproval(socket, pending, bashApproval('tool-approval-42-d', 't1', command))
  await sleep(15)
  assert.deepEqual(approvalPosts(entry).map((post: any) => post.requestId), ['tool-approval-42-a', 'tool-approval-42-d'])
})

test('automatic approval receipts are one line, bounded, capped and sanitized on read', async () => {
  const pending: any[] = []
  const long = 'echo ' + 'x'.repeat(400)
  const multi = 'echo first\nrm -rf /tmp/nothing'
  const entry = await mount(approvalRuleRoutes(pending), {}, {
    storage: approvalStorage({ w1: { enabled: true, scope: 'readonly', rules: [] } })
  })
  const socket = approvalSocket()
  showApproval(socket, pending, bashApproval('tool-approval-43-a', 't1', long))
  showApproval(socket, pending, bashApproval('tool-approval-43-b', 't1', multi))
  await sleep(15)
  assert.equal(approvalPosts(entry).length, 2)
  const state = await entry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(state.autoCount, 2)
  const [newest, oldest] = state.recentAuto
  assert.equal(newest.command, 'echo first rm -rf /tmp/nothing')
  assert.equal(oldest.command.length, 160)
  assert.ok(oldest.command.endsWith('…'))
  assert.equal(oldest.command.includes('\n'), false)
  // The live event still carries the full command; only the stored receipt is shortened.
  const auto = posts(entry, 'alma.approval.auto').map(raw => JSON.parse(raw))
  assert.equal(auto[0].command, long)

  // A store written by something else is data, not instruction: bad rows are dropped, the log is
  // capped, control characters are flattened again, and an unknown scope is never broadened.
  const tampered = [
    { at: 5, operation: 'safe-readonly', command: 'line one\nline two' },
    { at: -1, operation: 'safe-readonly', command: 'bad time' },
    { at: 5, operation: 'not an operation!', command: 'bad operation' },
    { at: 5, operation: 'safe-readonly', command: '   ' },
    { at: 5, operation: 'safe-readonly', command: 'control\u0000char' },
    'not a row',
    ...Array.from({ length: 25 }, (_, index) => ({ at: 100 + index, operation: 'stored-command', command: `cmd-${index}` }))
  ]
  const tamperedEntry = await mount(approvalRuleRoutes(), {}, {
    storage: {
      'alma.approval.rules.v3': {
        version: 3,
        services: {
          [approvalService]: {
            projects: {
              w1: {
                enabled: true,
                scope: 'everything',
                autoCount: bad<number>('12'),
                recentAuto: tampered,
                rules: [],
                updatedAt: 1
              }
            }
          }
        }
      }
    }
  })
  const read = await tamperedEntry.worker.request('alma.approval.rules', { workspaceId: 'w1' })
  assert.equal(read.scope, 'rules')
  assert.equal(read.autoCount, 12)
  assert.equal(read.recentAuto.length, 20)
  assert.equal(read.recentAuto[0].command, 'line one line two')
  assert.equal(read.recentAuto[1].command, 'control char')
  // The first 18 well-formed generated rows fill the rest of the 20-row cap.
  assert.equal(read.recentAuto.at(-1)?.command, 'cmd-17')
  assert.deepEqual(read.recentAuto.map(record => record.command).includes('bad time'), false)
  assert.deepEqual(tamperedEntry.worker.refusals, [])
})

test('alma.questions maps pending user questions, skipping ones that cannot be answered', async () => {
  const pending = [
    {
      requestId: 'user-question-1-abc', source: 'ask_user_question', threadId: 't1',
      questions: [
        { header: 'Color', question: 'Which color?', multiSelect: false, allowCustomAnswer: true, isSecret: false, options: [{ label: 'Red' }, { label: 'Blue', description: 'cool' }, { nope: true }] },
        { header: 'Notes', question: 'Anything else?', multiSelect: true, allowCustomAnswer: false, isSecret: true, options: [] }
      ]
    },
    { requestId: 'bad id', questions: [{ question: 'x' }] },
    { requestId: 'user-question-2-def', threadId: null, questions: [{ header: '', question: 'Pick', options: [] }] }
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/handoff\/user-questions$/, () => ok(pending)]
  ])
  assert.deepEqual(await entry.worker.request('alma.questions', {}), [
    {
      requestId: 'user-question-1-abc', threadId: 't1', source: 'ask_user_question', title: 'Color',
      questions: [
        { header: 'Color', question: 'Which color?', multiSelect: false, allowCustom: true, secret: false, options: [{ label: 'Red' }, { label: 'Blue', description: 'cool' }] },
        { header: 'Notes', question: 'Anything else?', multiSelect: true, allowCustom: false, secret: true, options: [] }
      ]
    },
    {
      requestId: 'user-question-2-def', threadId: null, source: '', title: 'Alma 需要你的回答',
      questions: [{ header: '', question: 'Pick', multiSelect: false, allowCustom: false, secret: false, options: [] }]
    }
  ])
  assert.ok(entry.calls.some(call => call.path === '/api/handoff/user-questions'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('the question socket forwards requests and decisions, and the status item counts the wait', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/handoff\/user-questions$/, () => ok([{ requestId: 'user-question-0-old', threadId: 't1', questions: [{ header: 'Old', question: 'Still there?' }] }])]
  ])
  await sleep(20)
  const socket = questionSocket()
  assert.ok(socket, 'the question socket connects with the catalog')
  assert.ok(posts(entry, 'alma.question.list').some(raw => raw.includes('user-question-0-old')))
  assert.ok(entry.host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 待回答 1'))

  socket.emitFrame({ type: 'show', request: { requestId: 'user-question-1-abc', threadId: 't1', source: 'ask_user_question', questions: [{ header: 'Color', question: 'Which color?', allowCustomAnswer: true, options: [{ label: 'Red' }] }] } })
  await sleep(20)
  assert.deepEqual(posts(entry, 'alma.question.show'), [
    '{"requestId":"user-question-1-abc","threadId":"t1","source":"ask_user_question","title":"Color","questions":[{"header":"Color","question":"Which color?","multiSelect":false,"allowCustom":true,"secret":false,"options":[{"label":"Red"}]}]}'
  ])
  assert.deepEqual(entry.host.callsOf('notifications.show'), [{ title: 'Alma 等待回答', body: 'Color · Which color?' }])
  assert.ok(entry.host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 待回答 2'))

  socket.emitFrame({ type: 'resolved', decision: { requestId: 'user-question-1-abc', action: 'accept', reason: 'answered' } })
  socket.emitFrame({ type: 'resolved', decision: { requestId: 'bad id', action: 'accept' } })
  socket.emitFrame({ type: 'show', request: { requestId: 'user-question-3-ghi', questions: [] } })
  socket.dispatchEvent(new MessageEvent('message', { data: '{not json' }))
  await sleep(20)
  assert.deepEqual(posts(entry, 'alma.question.resolved'), ['{"requestId":"user-question-1-abc","action":"accept","reason":"answered"}'])
  assert.ok(entry.host.callsOf('statusBar.update').some(params => (params as { text: string }).text === 'Alma · 待回答 1'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.question.respond posts answers by question index and names a settled request', async () => {
  let settled = false
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/handoff\/user-questions$/, () => settled ? { status: 409, body: { ok: false } } : ok({ ok: true })]
  ])
  assert.deepEqual(await entry.worker.request('alma.question.respond', {
    requestId: 'user-question-1-abc', action: 'accept',
    answers: [{ selected: ['Red'] }, { selected: [], custom: '  blue  ' }]
  }), { ok: true })
  assert.deepEqual(await entry.worker.request('alma.question.respond', { requestId: 'user-question-1-abc', action: 'decline' }), { ok: true })
  assert.deepEqual(entry.calls.filter(call => call.method === 'POST').map(call => [call.path, call.body]), [
    ['/api/handoff/user-questions', {
      requestId: 'user-question-1-abc',
      response: { action: 'accept', answers: [{ selected: ['Red'] }, { selected: [], custom: 'blue' }] }
    }],
    ['/api/handoff/user-questions', { requestId: 'user-question-1-abc', response: { action: 'decline' } }]
  ])
  settled = true
  assert.equal(await entry.worker.request('alma.question.respond', { requestId: 'user-question-1-abc', action: 'decline' }).catch((error: Error) => error.message), '该问题已处理或已过期')
  const before = entry.calls.length
  assert.equal(await entry.worker.request('alma.question.respond', { requestId: 'bad id', action: 'decline' }).catch((error: Error) => error.message), '问题 ID 无效')
  assert.equal(await entry.worker.request('alma.question.respond', bad<{ requestId: string; action: 'accept' }>({ requestId: 'user-question-1-abc', action: 'maybe' })).catch((error: Error) => error.message), '回答动作无效')
  assert.equal(await entry.worker.request('alma.question.respond', { requestId: 'user-question-1-abc', action: 'accept' }).catch((error: Error) => error.message), '请先回答每个问题')
  assert.equal(await entry.worker.request('alma.question.respond', { requestId: 'user-question-1-abc', action: 'accept', answers: [{ selected: [] }] }).catch((error: Error) => error.message), '请先回答每个问题')
  assert.equal(await entry.worker.request('alma.question.respond', { requestId: ' ', action: 'decline' }).catch((error: Error) => error.message), '问题 不能为空')
  assert.equal(entry.calls.length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.message.branch posts the target message and returns the new thread Alma created', async () => {
  const branch = {
    id: 'b1', title: 'Branch of First - list', workspaceId: 'w1', parentThreadId: 't1', updatedAt: '2026-05-05T00:00:00.000Z', model: 'p:m1'
  }
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t1\/branch$/, body => ok({ ...branch, title: `${branch.title} ${body.targetMessageId}` }, 201)]
  ])
  assert.deepEqual(await worker.request('alma.message.branch', { threadId: 't1', messageId: 't1--m7' }), {
    id: 'b1', title: 'Branch of First - list t1--m7', workspaceId: 'w1', busy: false,
    updatedAt: Date.parse('2026-05-05T00:00:00.000Z'), model: 'p:m1',
    favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: 't1'
  })
  assert.deepEqual(calls.at(-1)!.body, { targetMessageId: 't1--m7' })
  // Nothing reaches Alma for an invalid shape, and a missing thread or message reads as such.
  const before = calls.length
  assert.equal(await worker.request('alma.message.branch', { threadId: 't1', messageId: ' ' }).catch((error: Error) => error.message), '消息 不能为空')
  assert.equal(await worker.request('alma.message.branch', { threadId: 't1', messageId: '../m7' }).catch((error: Error) => error.message), '消息 ID 无效')
  assert.equal(calls.length, before)
  assert.deepEqual(worker.refusals, [])
})

test('alma.message.branch names a thread or message Alma no longer has', async () => {
  const { worker } = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t1\/branch$/, () => ({ status: 404, body: { error: 'Target message not found in source thread' } })],
    [/^POST \/api\/threads\/t2\/branch$/, () => ({ status: 404, body: { error: 'Source thread not found' } })],
    [/^POST \/api\/threads\/t3\/branch$/, () => ({ status: 500, body: { error: 'Failed to branch thread: disk full' } })]
  ])
  assert.equal(await worker.request('alma.message.branch', { threadId: 't1', messageId: 't1--gone' }).catch((error: Error) => error.message), '这段会话或其消息已不存在，无法创建分支')
  assert.equal(await worker.request('alma.message.branch', { threadId: 't2', messageId: 't2--m1' }).catch((error: Error) => error.message), '这段会话或其消息已不存在，无法创建分支')
  // Anything else keeps Alma's own wording.
  assert.equal(await worker.request('alma.message.branch', { threadId: 't3', messageId: 't3--m1' }).catch((error: Error) => error.message), 'Failed to branch thread: disk full')
})

test('alma.message.version moves along a message slot and refreshes the thread it names', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/messages\/t1--m7\/switch-version$/, body => ok({ activePath: ['t1--m6', body.direction === 'prev' ? 't1--m7a' : 't1--m7'] })]
  ])
  assert.deepEqual(await entry.worker.request('alma.message.version', { threadId: 't1', messageId: 't1--m7', direction: 'prev' }), { changed: true })
  assert.deepEqual(entry.calls.at(-1)!.body, { direction: 'prev' })
  assert.deepEqual(await entry.worker.request('alma.message.version', { threadId: 't1', messageId: 't1--m7', direction: 'next' }), { changed: true })
  assert.deepEqual(entry.calls.at(-1)!.body, { direction: 'next' })
  await sleep(250)
  assert.ok(posts(entry, 'alma.thread.changed').includes('{"threadId":"t1"}'))
  const before = entry.calls.length
  assert.equal(await entry.worker.request('alma.message.version', { threadId: 't1', messageId: 't1--m7', direction: bad<'prev'>('sideways') }).catch((error: Error) => error.message), '切换方向无效')
  assert.equal(await entry.worker.request('alma.message.version', { threadId: 't1', messageId: 'bad id', direction: 'prev' }).catch((error: Error) => error.message), '消息 ID 无效')
  assert.equal(entry.calls.length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.message.version names a message Alma no longer has', async () => {
  const { worker } = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/messages\/t1--gone\/switch-version$/, () => ({ status: 404, body: { error: 'Message not found' } })]
  ])
  assert.equal(await worker.request('alma.message.version', { threadId: 't1', messageId: 't1--gone', direction: 'prev' }).catch((error: Error) => error.message), '这条消息已不存在，请刷新会话')
})

test('alma.message.regenerate sends one generate_response frame that keeps automatic tool selection', async () => {
  const entry = await mount(catalogRoutes())
  await sleep(10)
  const socket = threadSocket()
  // The last reply: regenerate it in place.
  assert.deepEqual(await entry.worker.request('alma.message.regenerate', { threadId: 't1' }), { model: null, steered: false })
  assert.deepEqual(JSON.parse(socket.sent.at(-1)!), {
    type: 'generate_response',
    data: { threadId: 't1', userMessage: null, regenerate: true, tools: ['__auto__'] }
  })
  // An older reply: target it, so Alma replaces that reply rather than appending another answer.
  await entry.worker.request('alma.message.regenerate', { threadId: 't1', messageId: 't1--a2' })
  assert.deepEqual(JSON.parse(socket.sent.at(-1)!), {
    type: 'generate_response',
    data: { threadId: 't1', userMessage: null, retryOfMessageId: 't1--a2', tools: ['__auto__'] }
  })
  // A user message: retry from there, with a model when one was chosen.
  await entry.worker.request('alma.message.regenerate', { threadId: 't1', messageId: 't1--m9', model: 'p:m1' })
  assert.deepEqual(JSON.parse(socket.sent.at(-1)!), {
    type: 'generate_response',
    data: { threadId: 't1', userMessage: null, retryOfMessageId: 't1--m9', tools: ['__auto__'], model: 'p:m1' }
  })
  // `tools` is not optional: without it Alma runs the turn with no tools at all.
  assert.deepEqual(JSON.parse(socket.sent.at(-1)!).data.tools, ['__auto__'])
  const before = socket.sent.length
  assert.equal(await entry.worker.request('alma.message.regenerate', { threadId: 't1', messageId: '../m9' }).catch((error: Error) => error.message), '消息 ID 无效')
  assert.equal(await entry.worker.request('alma.message.regenerate', { threadId: ' ' }).catch((error: Error) => error.message), '会话 不能为空')
  assert.equal(socket.sent.length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.message.regenerate refuses when the thread socket cannot be established', async () => {
  const { worker } = await mount(catalogRoutes(), {}, { failSocket: true })
  assert.equal(await worker.request('alma.message.regenerate', { threadId: 't1' }).catch((error: Error) => error.message), 'Alma 实时连接未建立，请稍后重试')
  assert.deepEqual(worker.refusals, [])
})

// A real file the composer may attach: the worker reads it from disk, so the test writes one.
async function tempFile(name: string, bytes: string | Uint8Array): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'alma-attach-'))
  const path = join(dir, name)
  await writeFile(path, bytes)
  return { dir, path }
}
const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('alma.attachment.inspect classifies files, and reports each bad path beside the good ones', async () => {
  const image = await tempFile('shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const doc = await tempFile('notes.md', '# hi')
  tempDirs.push(image.dir, doc.dir)
  const { worker } = await mount(catalogRoutes())
  const result = await worker.request('alma.attachment.inspect', { paths: [image.path, doc.path, join(doc.dir, 'missing.txt'), 'relative.txt', '~'] })
  assert.deepEqual(result.attachments, [
    { path: image.path, name: 'shot.png', mediaType: 'image/png', kind: 'image', size: 4 },
    { path: doc.path, name: 'notes.md', mediaType: 'text/markdown', kind: 'file', size: 4 }
  ])
  assert.deepEqual(result.problems.map(problem => problem.error), ['文件不存在或无法读取', '请使用绝对路径或 ~ 开头的路径', '不是普通文件'])
  // A directory is not a file, and an oversized file is refused before its bytes are read.
  assert.deepEqual(await worker.request('alma.attachment.inspect', { paths: [image.dir] }), {
    attachments: [], problems: [{ path: image.dir, error: '不是普通文件' }]
  })
  assert.equal(await worker.request('alma.attachment.inspect', bad<{ paths: string[] }>({ paths: 'x' })).catch((error: Error) => error.message), '附件列表无效')
  assert.deepEqual(worker.refusals, [])
})

test('alma.send with attachments uploads each file and sends one generate_response with Alma\'s own parts', async () => {
  const image = await tempFile('shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const doc = await tempFile('report.pdf', '%PDF-1.4')
  tempDirs.push(image.dir, doc.dir)
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/attachments\/image$/, () => ok({ url: 'http://localhost:23001/api/gallery/cache/upload-abc.png', filename: 'shot.png', mediaType: 'image/png' })],
    [/^POST \/api\/attachments\/file$/, () => ok({ filePath: '/Users/x/Library/Application Support/Alma/attachments/attachment-def.pdf', filename: 'report.pdf', size: 8 })]
  ])
  const result = await worker.request('alma.send', { threadId: 't1', prompt: '看看这个', attachments: [image.path, doc.path], model: 'p:m1' })
  assert.deepEqual(result, { model: 'p:m1', steered: false })
  // The image went as its bytes with the image endpoint; the document went as its bytes with its name
  // in the header, which is the only thing Alma reads the name from.
  const imageCall = calls.find(call => call.path === '/api/attachments/image')!
  assert.deepEqual([...imageCall.bytes!], [0x89, 0x50, 0x4e, 0x47])
  assert.equal(imageCall.headers['content-type'], 'image/png')
  const fileCall = calls.find(call => call.path === '/api/attachments/file')!
  assert.equal(fileCall.headers['x-alma-filename'], encodeURIComponent('report.pdf'))
  assert.equal(fileCall.headers['content-type'], 'application/pdf')
  // No HTTP text send happened; the turn is one socket frame, and the parts are the renderer's own.
  assert.equal(calls.filter(call => call.path === '/api/threads/t1/send').length, 0)
  const socket = threadSocket()
  await sleep(5)
  const frame = JSON.parse(socket.sent.at(-1)!)
  assert.equal(frame.type, 'generate_response')
  assert.deepEqual(frame.data.userMessage, { role: 'user', parts: [
    { type: 'text', text: '看看这个' },
    { type: 'file', mediaType: 'image/png', url: 'http://localhost:23001/api/gallery/cache/upload-abc.png', filename: 'shot.png' },
    { type: 'text', text: '/Users/x/Library/Application Support/Alma/attachments/attachment-def.pdf' }
  ] })
  assert.deepEqual(frame.data.tools, ['__auto__'])
  assert.equal(frame.data.model, 'p:m1')
  assert.equal(typeof frame.data.userMessageMetadata.sentAtTimeZone, 'string')
  // A file that vanished between inspect and send is named, and nothing is sent.
  const before = socket.sent.length
  await rm(doc.path)
  assert.match(String(await worker.request('alma.send', { threadId: 't1', prompt: '', attachments: [doc.path] }).catch((error: Error) => error.message)), /文件不存在或无法读取/)
  assert.equal(socket.sent.length, before)
  assert.equal(await worker.request('alma.send', bad<{ threadId: string; prompt: string; attachments?: string[] }>({ threadId: 't1', prompt: '', attachments: [] })).catch((error: Error) => error.message), '消息不能为空')
  assert.deepEqual(worker.refusals, [])
})

test('alma.attachment.image returns a data URL only for a bounded gallery-cache image', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/gallery\/cache\/small\.png$/, () => ({ body: png, contentType: 'image/png' })],
    [/^GET \/api\/gallery\/cache\/huge\.png$/, () => ({ body: Buffer.alloc(700 * 1024, 120), contentType: 'image/png' })],
    [/^GET \/api\/gallery\/cache\/page\.html$/, () => ({ body: '<html></html>', contentType: 'text/html' })]
  ])
  assert.deepEqual(await worker.request('alma.attachment.image', { image: '/api/gallery/cache/small.png' }), {
    dataUrl: `data:image/png;base64,${png.toString('base64')}`
  })
  assert.equal(calls.at(-1)?.path, '/api/gallery/cache/small.png')
  // A full URL is accepted when it points at the gallery; anything else is refused, never fetched.
  assert.deepEqual(await worker.request('alma.attachment.image', { image: 'http://localhost:23001/api/gallery/cache/small.png' }), {
    dataUrl: `data:image/png;base64,${png.toString('base64')}`
  })
  const before = calls.length
  assert.equal(await worker.request('alma.attachment.image', { image: 'https://example.com/a.png' }).catch((error: Error) => error.message), '图片地址无效')
  assert.equal(await worker.request('alma.attachment.image', { image: '/api/gallery/cache/../secret' }).catch((error: Error) => error.message), '图片地址无效')
  assert.equal(calls.length, before)
  // Too large for the bridge, or not an image: nothing to draw, not an error.
  assert.deepEqual(await worker.request('alma.attachment.image', { image: '/api/gallery/cache/huge.png' }), { dataUrl: null })
  assert.deepEqual(await worker.request('alma.attachment.image', { image: '/api/gallery/cache/page.html' }), { dataUrl: null })
  assert.deepEqual(worker.refusals, [])
})

// The project's card and run configuration: Alma keeps both on the workspace row as JSON strings, and
// its own card/config endpoints take the whole object back.
const projectRow = (over: Record<string, unknown> = {}) => ({
  id: 'w1', name: 'Orca Smoke', path: '/tmp/orca-smoke', isDefault: true,
  projectCard: JSON.stringify({
    brief: '一个测试项目', focus: '把项目卡片搬进 Orca',
    resume: [{ uri: 'alma://skill/dev', label: 'dev', note: '先读文档' }, { uri: 'https://example.com/x', label: 'bad' }],
    updatedAt: '2026-04-04T00:00:00.000Z'
  }),
  projectConfig: JSON.stringify({
    preferredAgents: ['Claude Code'], preferredSkills: ['dev'], defaultModel: 'p:m1', defaultReasoningEffort: 'high',
    restricted: { tools: ['Bash'], models: [], agents: ['reviewer'], mcpServers: ['alma'] },
    completionTemplates: [{ name: '收尾', condition: '测试通过' }],
    updatedAt: '2026-04-05T00:00:00.000Z'
  }),
  ...over
})

test('alma.project.info reads the card and run configuration from the workspace row', async () => {
  const { worker, calls } = await mount([...catalogRoutes(), [/^GET \/api\/workspaces\/w1$/, () => ok(projectRow())]])
  assert.deepEqual(await worker.request('alma.project.info', { workspaceId: 'w1' }), {
    id: 'w1', name: 'Orca Smoke', path: '/tmp/orca-smoke',
    card: {
      brief: '一个测试项目', focus: '把项目卡片搬进 Orca',
      // Only `alma://kind/id` links survive: a resume entry has to be something Alma can open.
      resume: [{ uri: 'alma://skill/dev', label: 'dev', note: '先读文档' }],
      updatedAt: Date.parse('2026-04-04T00:00:00.000Z')
    },
    config: {
      preferredAgents: ['Claude Code'], preferredSkills: ['dev'], defaultModel: 'p:m1', defaultReasoningEffort: 'high',
      restricted: { tools: ['Bash'], models: [], agents: ['reviewer'], mcpServers: ['alma'] },
      completionTemplates: ['收尾'], updatedAt: Date.parse('2026-04-05T00:00:00.000Z')
    }
  })
  assert.equal(calls.at(-1)!.path, '/api/workspaces/w1')
  // A project without a card or config is not an error: both halves are null.
  const empty = await mount([...catalogRoutes(), [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Bare', path: '/tmp/bare', projectCard: null, projectConfig: null })]])
  assert.deepEqual(await empty.worker.request('alma.project.info', { workspaceId: 'w1' }), { id: 'w1', name: 'Bare', path: '/tmp/bare', card: null, config: null })
  assert.equal(await worker.request('alma.project.info', { workspaceId: '  ' }).catch((error: Error) => error.message), '项目 不能为空')
  assert.deepEqual(worker.refusals, [])
})

test('alma.project.info reports a deleted project, and a broken card JSON as absent rather than failing', async () => {
  const { worker } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/gone$/, () => ({ status: 404, body: { error: 'Workspace not found' } })],
    [/^GET \/api\/workspaces\/w1$/, () => ok(projectRow({ projectCard: '{not json', projectConfig: '[]' }))]
  ])
  assert.equal(await worker.request('alma.project.info', { workspaceId: 'gone' }).catch((error: Error) => error.message), '项目不存在或已被删除')
  assert.deepEqual(await worker.request('alma.project.info', { workspaceId: 'w1' }), { id: 'w1', name: 'Orca Smoke', path: '/tmp/orca-smoke', card: null, config: null })
})

test('alma.plan reads the workspace path, maps the graph, and never exposes feedback notes', async () => {
  const path = '/tmp/orca smoke/计划'
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Smoke', path })],
    [/^GET \/api\/plan$/, () => ok({
      exists: true,
      workspacePath: path,
      title: '迁移计划',
      goal: '把项目卡片搬进 Orca',
      tasks: [
        {
          id: 'T1', title: '读代码', status: 'done', deps: [], blocks: [
            { ref: 'T1:B1', id: 'B1', type: 'implementation', title: '读 worker', status: 'done', runs: '2', cycles: -1, maxReviewCycles: '3', outcome: 'ok', blockedReason: null },
            { id: 'B2', type: 'review', title: '评审', status: '', runs: 0, cycles: 2, maxReviewCycles: null, outcome: null, blockedReason: '还有意见' },
            // A block without a ref and id, and one without a title, are dropped.
            { type: 'implementation', title: '没有引用' },
            { ref: 'T1:B3' }
          ]
        },
        // A task without an id is dropped, as is a row that is not an object.
        { id: '', title: '没有 id', blocks: [] },
        { id: 'T2', title: '实现', status: 'in_progress', deps: ['T1', '', 7, ' T0 '], blocks: [] },
        null
      ],
      current: 'T2:B1',
      openFeedback: { status: 'open', notes: '这段评审文本不该离开 worker' },
      progress: { done: 9, total: 4 },
      updatedAt: '2026-12-02T00:00:00.000Z'
    })]
  ])
  const plan = await worker.request('alma.plan', { workspaceId: 'w1' })
  assert.equal(calls.at(-2)?.path, '/api/workspaces/w1')
  assert.equal(calls.at(-1)?.path, `/api/plan?dir=${encodeURIComponent(path)}`)
  assert.equal(plan.exists, true)
  assert.equal(plan.title, '迁移计划')
  assert.equal(plan.goal, '把项目卡片搬进 Orca')
  assert.equal(plan.current, 'T2:B1')
  assert.equal(plan.hasFeedback, true)
  // Done is clamped to the total, and both are non-negative integers.
  assert.deepEqual(plan.progress, { done: 4, total: 4 })
  assert.equal(plan.updatedAt, '2026-12-02T00:00:00.000Z')
  assert.deepEqual(plan.tasks.map(task => [task.id, task.title, task.status, task.deps]), [
    ['T1', '读代码', 'done', []],
    ['T2', '实现', 'in_progress', ['T1', 'T0']]
  ])
  assert.deepEqual(plan.tasks[0].blocks, [
    { ref: 'T1:B1', type: 'implementation', title: '读 worker', status: 'done', runs: 2, cycles: 0, maxReviewCycles: 3, outcome: 'ok', blockedReason: null },
    // The ref falls back to `<taskId>:<id>`, a missing status reads as pending, and counters coerce.
    { ref: 'T1:B2', type: 'review', title: '评审', status: 'pending', runs: 0, cycles: 2, maxReviewCycles: null, outcome: null, blockedReason: '还有意见' }
  ])
  // Only the presence of feedback is exposed; its notes never reach the panel.
  assert.ok(!JSON.stringify(plan).includes('notes'))
  assert.ok(!JSON.stringify(plan).includes('这段评审文本'))
  assert.deepEqual(worker.refusals, [])
})

test('alma.plan maps a missing plan and a workspace without a path to an empty plan', async () => {
  const path = '/tmp/no-plan'
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Bare', path })],
    [/^GET \/api\/workspaces\/bare$/, () => ok({ id: 'bare', name: 'No path' })],
    [/^GET \/api\/plan$/, () => ok({ exists: false, workspacePath: path, tasks: [], current: null, openFeedback: null, progress: { done: 0, total: 0 } })]
  ])
  const empty = { exists: false, title: '', goal: '', tasks: [], current: null, hasFeedback: false, progress: { done: 0, total: 0 }, updatedAt: null }
  assert.deepEqual(await entry.worker.request('alma.plan', { workspaceId: 'w1' }), empty)
  // Without a directory there is nothing to ask about, so no plan request is made.
  const before = entry.calls.length
  assert.deepEqual(await entry.worker.request('alma.plan', { workspaceId: 'bare' }), empty)
  assert.deepEqual(entry.calls.slice(before).map(call => call.path), ['/api/workspaces/bare'])
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.plan names a deleted project and a plan route refusal, and refuses an empty id', async () => {
  const routes: [RegExp, Handler][] = [
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/gone$/, () => ({ status: 404, body: { error: 'Workspace not found' } })],
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Smoke', path: '/tmp/smoke' })]
  ]
  const bad400 = await mount([...routes, [/^GET \/api\/plan$/, () => ({ status: 400, body: { error: 'dir is required' } })]])
  assert.equal(await bad400.worker.request('alma.plan', { workspaceId: 'gone' }).catch((error: Error) => error.message), '项目不存在或已被删除')
  assert.equal(await bad400.worker.request('alma.plan', { workspaceId: 'w1' }).catch((error: Error) => error.message), '读取任务计划失败')
  const bad404 = await mount([...routes, [/^GET \/api\/plan$/, () => ({ status: 404, body: { error: 'unknown dir' } })]])
  assert.equal(await bad404.worker.request('alma.plan', { workspaceId: 'w1' }).catch((error: Error) => error.message), '读取任务计划失败')
  // An empty id is refused before any read reaches Alma.
  const before = bad400.calls.length
  assert.equal(await bad400.worker.request('alma.plan', bad<{ workspaceId: string }>({ workspaceId: '  ' })).catch((error: Error) => error.message), '项目 不能为空')
  assert.equal(bad400.calls.length, before)
  assert.deepEqual(bad400.worker.refusals, [])
})

test('alma.plan.claim POSTs the workspace directory and narrows block, feedback and idle answers', async () => {
  const path = '/tmp/orca smoke/计划'
  let count = 0
  const answers = [
    { kind: 'block', ref: 'T1:B1', blockType: 'implementation', agent: 'claude', packet: '读代码\n再写测试', alreadyClaimed: false, reportPath: '/tmp/secret/report.md' },
    { kind: 'feedback', feedbackId: 'FB-1', packet: '按评审意见返工', alreadyClaimed: true, agent: 'claude' },
    { kind: 'none', reason: 'No claimable work — remaining blocks are waiting on dependencies.' }
  ]
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Smoke', path })],
    [/^POST \/api\/plan\/claim$/, () => ok(answers[count++])]
  ])
  const before = calls.filter(call => call.path.startsWith('/api/workspaces?')).length
  assert.deepEqual(await worker.request('alma.plan.claim', { workspaceId: 'w1' }), {
    kind: 'block', ref: 'T1:B1', blockType: 'implementation', feedbackId: '', alreadyClaimed: false, packet: '读代码\n再写测试', reason: ''
  })
  assert.deepEqual(await worker.request('alma.plan.claim', { workspaceId: 'w1' }), {
    kind: 'feedback', ref: '', blockType: '', feedbackId: 'FB-1', alreadyClaimed: true, packet: '按评审意见返工', reason: ''
  })
  assert.deepEqual(await worker.request('alma.plan.claim', { workspaceId: 'w1' }), {
    kind: 'none', ref: '', blockType: '', feedbackId: '', alreadyClaimed: false, packet: '', reason: 'No claimable work — remaining blocks are waiting on dependencies.'
  })
  const posts = calls.filter(call => call.path === '/api/plan/claim')
  assert.deepEqual(posts.map(call => [call.method, call.body]), [
    ['POST', { dir: path }], ['POST', { dir: path }], ['POST', { dir: path }]
  ])
  // The deep-equality above is the narrow shape: no agent, no reportPath, no result path.
  assert.ok(!calls.some(call => call.path.includes('secret')))
  // A successful claim schedules the catalog refresh.
  await sleep(400)
  assert.ok(calls.filter(call => call.path.startsWith('/api/workspaces?')).length > before)
  assert.deepEqual(worker.refusals, [])
})

test('alma.plan.submit and review POST the exact ref, report and verdict, and validate before sending', async () => {
  const path = '/tmp/smoke'
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Smoke', path })],
    [/^POST \/api\/plan\/submit$/, () => ok({ ref: 'T1:B1', runId: 2, status: 'done', reportPath: '/tmp/secret/run-2.md', next: 'alma plan claim' })],
    [/^POST \/api\/plan\/review$/, body => body.verdict === 'passed'
      ? ok({ ref: 'T1:B2', verdict: 'passed', cycles: 1, status: 'done', outcome: 'passed', resultPath: '/tmp/secret/review-1.md', next: 'alma plan claim' })
      : ok({ ref: 'T1:B2', verdict: 'needs_changes', cycles: 2, status: 'ready', feedbackId: 'FB-1', resultPath: '/tmp/secret/review-2.md', next: 'alma plan claim' })]
  ])
  assert.deepEqual(await worker.request('alma.plan.submit', { workspaceId: 'w1', ref: 'T1:B1', report: '  改好了\n' }), {
    ref: 'T1:B1', runId: '2', status: 'done', next: 'alma plan claim'
  })
  assert.deepEqual(await worker.request('alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'passed', notes: '  可以\n' }), {
    ref: 'T1:B2', verdict: 'passed', cycles: 1, status: 'done', outcome: 'passed', feedbackId: '', next: 'alma plan claim'
  })
  assert.deepEqual(await worker.request('alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'needs_changes', notes: '补测试' }), {
    ref: 'T1:B2', verdict: 'needs_changes', cycles: 2, status: 'ready', outcome: null, feedbackId: 'FB-1', next: 'alma plan claim'
  })
  assert.deepEqual(calls.filter(call => call.path === '/api/plan/submit').map(call => [call.method, call.body]), [
    ['POST', { dir: path, ref: 'T1:B1', report: '改好了' }]
  ])
  assert.deepEqual(calls.filter(call => call.path === '/api/plan/review').map(call => [call.method, call.body]), [
    ['POST', { dir: path, ref: 'T1:B2', verdict: 'passed', notes: '可以' }],
    ['POST', { dir: path, ref: 'T1:B2', verdict: 'needs_changes', notes: '补测试' }]
  ])
  const before = calls.length
  assert.equal(await worker.request('alma.plan.submit', { workspaceId: 'w1', ref: 'T1:B1', report: '   ' }).catch((error: Error) => error.message), '报告内容不能为空')
  assert.equal(await worker.request('alma.plan.submit', { workspaceId: 'w1', ref: 'T1 B1', report: 'x' }).catch((error: Error) => error.message), '任务块标识无效')
  assert.equal(await worker.request('alma.plan.submit', { workspaceId: 'w1', ref: 'T1:B1', report: 'x'.repeat(20001) }).catch((error: Error) => error.message), '报告内容不能超过 20000 个字符')
  assert.equal(await worker.request('alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'maybe' as 'passed', notes: '' }).catch((error: Error) => error.message), '评审结论无效')
  assert.equal(await worker.request('alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'needs_changes', notes: '  ' }).catch((error: Error) => error.message), '评审意见不能为空')
  assert.equal(calls.length, before)
  assert.deepEqual(worker.refusals, [])
})

test('alma.plan.blocked, reset and archive write the plan and return the re-read graph or a pathless result', async () => {
  const path = '/tmp/smoke'
  const plan = {
    exists: true, workspacePath: path, title: '计划', goal: '', tasks: [{ id: 'T1', title: '实现', status: 'ready', blocks: [{ ref: 'T1:B1', id: 'B1', type: 'implementation', title: '写代码', status: 'blocked', blockedReason: '等接口' }] }],
    current: null, openFeedback: null, progress: { done: 0, total: 1 }, updatedAt: '2026-12-02T00:00:00.000Z'
  }
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Smoke', path })],
    [/^POST \/api\/plan\/blocked$/, () => ok(plan)],
    [/^POST \/api\/plan\/reset$/, () => ok(plan)],
    [/^GET \/api\/plan$/, () => ok(plan)],
    [/^POST \/api\/plan\/archive$/, () => ok({ archivedTo: '/machine/only/archive/计划-2026' })]
  ])
  const blocked = await worker.request('alma.plan.blocked', { workspaceId: 'w1', ref: 'T1:B1', blocked: true, reason: '  等接口  ' })
  assert.equal(blocked.title, '计划')
  assert.equal(blocked.exists, true)
  const afterBlock = calls.length
  // The write is followed by a plain plan read, not by trusting the route's body.
  assert.deepEqual(calls.slice(afterBlock - 3).map(call => call.path), [
    '/api/workspaces/w1', '/api/plan/blocked', `/api/plan?dir=${encodeURIComponent(path)}`
  ])
  const unblocked = await worker.request('alma.plan.blocked', { workspaceId: 'w1', ref: 'T1:B1', blocked: false })
  assert.equal(unblocked.tasks[0].blocks[0].blockedReason, '等接口')
  assert.deepEqual(calls.filter(call => call.path === '/api/plan/blocked').map(call => call.body), [
    { dir: path, ref: 'T1:B1', blocked: true, reason: '等接口' },
    { dir: path, ref: 'T1:B1', blocked: false }
  ])
  const reset = await worker.request('alma.plan.reset', { workspaceId: 'w1' })
  assert.equal(reset.progress.done, 0)
  assert.deepEqual(calls.filter(call => call.path === '/api/plan/reset').map(call => [call.method, call.body]), [['POST', { dir: path }]])
  // Archive answers with a machine path; the panel receives only "archived".
  const archived = await worker.request('alma.plan.archive', { workspaceId: 'w1' })
  assert.deepEqual(archived, { archived: true })
  assert.ok(!JSON.stringify(archived).includes('/machine/only'))
  assert.deepEqual(calls.filter(call => call.path === '/api/plan/archive').map(call => [call.method, call.body]), [['POST', { dir: path }]])
  assert.deepEqual(worker.refusals, [])
})

test('plan writes map Alma refusals to Chinese and validate blocked/resolve inputs', async () => {
  const path = '/tmp/smoke'
  const make = (route: RegExp, status: number, error: string) => mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Smoke', path })],
    [route, () => ({ status, body: { error } })]
  ])
  const submit = await make(/^POST \/api\/plan\/submit$/, 404, `No plan found in ${path}. Create one with: alma plan set --file <plan.json>`)
  assert.equal(await submit.worker.request('alma.plan.submit', { workspaceId: 'w1', ref: 'T1:B1', report: 'x' }).catch((error: Error) => error.message), '任务计划不存在')
  const review = await make(/^POST \/api\/plan\/review$/, 409, 'This plan belongs to another thread.')
  assert.equal(await review.worker.request('alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'passed', notes: '' }).catch((error: Error) => error.message), '任务计划属于另一个会话，无法在这里修改')
  const feedback = await make(/^POST \/api\/plan\/resolve$/, 404, 'No open feedback to resolve.')
  assert.equal(await feedback.worker.request('alma.plan.resolve', { workspaceId: 'w1', report: 'x' }).catch((error: Error) => error.message), '没有待处理的评审反馈')
  const badReview = await make(/^POST \/api\/plan\/review$/, 400, 'A needs_changes verdict requires notes describing the required changes.')
  assert.equal(await badReview.worker.request('alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'needs_changes', notes: 'x' }).catch((error: Error) => error.message), '要求修改时必须填写评审意见')
  const badVerdict = await make(/^POST \/api\/plan\/review$/, 400, 'Verdict must be "passed" or "needs_changes".')
  assert.equal(await badVerdict.worker.request('alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'passed', notes: '' }).catch((error: Error) => error.message), '评审结论无效')
  const done = await make(/^POST \/api\/plan\/blocked$/, 400, 'Block T1:B1 is already done.')
  assert.equal(await done.worker.request('alma.plan.blocked', { workspaceId: 'w1', ref: 'T1:B1', blocked: true, reason: 'x' }).catch((error: Error) => error.message), '任务块已经完成，无法标记受阻')
  const notBlocked = await make(/^POST \/api\/plan\/blocked$/, 400, 'Block T1:B1 is not blocked.')
  assert.equal(await notBlocked.worker.request('alma.plan.blocked', { workspaceId: 'w1', ref: 'T1:B1', blocked: false }).catch((error: Error) => error.message), '任务块当前没有受阻')

  // A reason is required to block and is never sent while unblocking; an unknown ref never reaches Alma.
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok({ id: 'w1', name: 'Smoke', path })],
    [/^POST \/api\/plan\/blocked$/, () => ok({ exists: true, tasks: [], progress: { done: 0, total: 0 } })],
    [/^GET \/api\/plan$/, () => ok({ exists: false, tasks: [], progress: { done: 0, total: 0 } })]
  ])
  const before = calls.length
  assert.equal(await worker.request('alma.plan.blocked', { workspaceId: 'w1', ref: 'T1:B1', blocked: true, reason: '  ' }).catch((error: Error) => error.message), '受阻原因不能为空')
  assert.equal(await worker.request('alma.plan.blocked', { workspaceId: 'w1', ref: 'T1:B1', blocked: true, reason: 'x'.repeat(501) }).catch((error: Error) => error.message), '受阻原因不能超过 500 个字符')
  assert.equal(await worker.request('alma.plan.blocked', { workspaceId: 'w1', ref: 'AB', blocked: false }).catch((error: Error) => error.message), '任务块标识无效')
  assert.equal(await worker.request('alma.plan.resolve', { workspaceId: 'w1', report: ' ' }).catch((error: Error) => error.message), '返工报告不能为空')
  assert.equal(calls.length, before)
  assert.deepEqual(worker.refusals, [])
})

test('alma.project.card.save PUTs the confirmed card, refuses a foreign resume link, and re-reads the project', async () => {
  let saved: unknown = null
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok(projectRow(saved === null ? {} : { projectCard: JSON.stringify(saved) }))],
    [/^PUT \/api\/workspaces\/w1\/project-card$/, body => { saved = { ...body, updatedAt: '2026-05-05T00:00:00.000Z' }; return ok({ card: saved }) }]
  ])
  const info = await worker.request('alma.project.card.save', {
    workspaceId: 'w1', brief: '  新的简介 ', focus: '新的重点',
    resume: [{ uri: 'alma://thread/t1', label: ' 上次的会话 ', note: '' }, { uri: 'alma://skill/dev', label: '', note: '备注' }]
  })
  assert.deepEqual(calls.at(-2)!.body, {
    brief: '新的简介', focus: '新的重点',
    resume: [{ uri: 'alma://thread/t1', label: '上次的会话', note: '' }, { uri: 'alma://skill/dev', label: 'alma://skill/dev', note: '备注' }]
  })
  assert.deepEqual(info.card, {
    brief: '新的简介', focus: '新的重点',
    resume: [{ uri: 'alma://thread/t1', label: '上次的会话', note: '' }, { uri: 'alma://skill/dev', label: 'alma://skill/dev', note: '备注' }],
    updatedAt: Date.parse('2026-05-05T00:00:00.000Z')
  })
  // An empty card is a valid card: it clears what was there.
  await worker.request('alma.project.card.save', { workspaceId: 'w1', brief: '', focus: '' })
  assert.deepEqual(calls.at(-2)!.body, { brief: '', focus: '', resume: [] })
  // A link Alma could not open never reaches it.
  const before = calls.length
  assert.match(String(await worker.request('alma.project.card.save', {
    workspaceId: 'w1', brief: 'b', focus: 'f', resume: [{ uri: 'https://example.com', label: 'x', note: '' }]
  }).catch((error: Error) => error.message)), /恢复链接无效/)
  assert.equal(calls.length, before)
  assert.equal(await worker.request('alma.project.card.save', bad<{ workspaceId: string; brief: string; focus: string }>({ workspaceId: 'w1', brief: 1, focus: 'f' })).catch((error: Error) => error.message), '项目卡片必须是文本')
  assert.deepEqual(worker.refusals, [])
})

test('alma.project.config.save merges the edited fields and keeps what it does not edit', async () => {
  let saved: unknown = null
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/workspaces\/w1$/, () => ok(projectRow(saved === null ? {} : { projectConfig: JSON.stringify(saved) }))],
    [/^PUT \/api\/workspaces\/w1\/project-config$/, body => { saved = { ...body, updatedAt: '2026-06-06T00:00:00.000Z' }; return ok({ config: saved }) }]
  ])
  const info = await worker.request('alma.project.config.save', {
    workspaceId: 'w1',
    preferredAgents: ['Claude Code', 'Claude Code', ' Codex '],
    preferredSkills: [],
    defaultModel: ' p:m2 ',
    defaultReasoningEffort: 'low',
    restricted: { tools: ['Bash', 'Read'], models: [] }
  })
  // The completion template is not something the panel edits, so it rides along untouched; lists are
  // deduplicated and trimmed, an empty list clears its field, and the boundary keeps `agents`/`mcpServers`.
  assert.deepEqual(calls.at(-2)!.body, {
    preferredAgents: ['Claude Code', 'Codex'],
    defaultModel: 'p:m2', defaultReasoningEffort: 'low',
    restricted: { tools: ['Bash', 'Read'], models: [], agents: ['reviewer'], mcpServers: ['alma'] },
    completionTemplates: [{ name: '收尾', condition: '测试通过' }]
  })
  assert.deepEqual(info.config, {
    preferredAgents: ['Claude Code', 'Codex'], preferredSkills: [], defaultModel: 'p:m2', defaultReasoningEffort: 'low',
    restricted: { tools: ['Bash', 'Read'], models: [], agents: ['reviewer'], mcpServers: ['alma'] },
    completionTemplates: ['收尾'], updatedAt: Date.parse('2026-06-06T00:00:00.000Z')
  })
  // Clearing the model and effort drops them; an untouched boundary and template ride back as they were.
  await worker.request('alma.project.config.save', { workspaceId: 'w1', defaultModel: '', defaultReasoningEffort: '' })
  assert.deepEqual(calls.at(-2)!.body, {
    preferredAgents: ['Claude Code', 'Codex'],
    restricted: { tools: ['Bash', 'Read'], models: [], agents: ['reviewer'], mcpServers: ['alma'] },
    completionTemplates: [{ name: '收尾', condition: '测试通过' }]
  })
  const before = calls.length
  assert.equal(await worker.request('alma.project.config.save', { workspaceId: 'w1', defaultReasoningEffort: 'extreme' }).catch((error: Error) => error.message), '思考强度无效')
  // The refusal happened before the PUT: the read of the current configuration is the only call since.
  assert.deepEqual(calls.slice(before).map(call => call.method), ['GET'])
  assert.equal(await worker.request('alma.project.config.save', bad<{ workspaceId: string; preferredAgents?: string[] }>({ workspaceId: 'w1', preferredAgents: 'Claude' })).catch((error: Error) => error.message), '常驻协作者必须是列表')
  assert.deepEqual(calls.slice(before).map(call => call.method), ['GET', 'GET'])
  assert.deepEqual(worker.refusals, [])
})

test('alma.agents maps discovered CLIs, managed profiles, running tasks and task counts', async () => {
  const { worker, calls } = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/agents$/, () => ok({
      discovered: [
        { name: 'Claude Code', bin: 'claude', type: 'coding', icon: '🤖', installed: true, path: '/opt/homebrew/bin/claude', version: '2.1.311' },
        { name: 'Pi', bin: 'pi', type: 'coding', icon: '🥧', installed: false, path: null, version: null },
        { bin: 'nameless' }
      ],
      running: [
        { id: 'task-1', description: '整理发布清单', type: 'subagent', model: 'p:m1', status: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:01:00.000Z', runMinutes: 12 },
        { description: 'no id' },
        { id: 'task-2', description: '  多行\n描述  ', type: '', model: '', status: 'completed', runMinutes: '7' }
      ],
      recent: [
        { id: 'done-1', description: '  发布\n清单 ', status: 'completed', model: 'p:m1', type: 'subagent', success: true, createdAt: '2026-01-02T00:00:00.000Z', completedAt: '2026-01-02T00:05:00.000Z', error: '' },
        { description: 'no id' },
        { id: 'done-2', description: '失败的', status: 'failed', model: 'p:m2', type: 'subagent', createdAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:02:00.000Z', error: 'boom\n第二行' }
      ],
      stats: { totalDiscovered: 2, totalRunning: 99, totalCompleted: 257, totalFailed: 29 }
    })],
    [/^GET \/api\/settings$/, () => ok({ agents: { enabled: true, profiles: [
      { id: 'reviewer', name: 'Reviewer', summary: '代码审查', focus: ['审查', '测试'], model: 'p:m1', executionMode: 'general-purpose', enabled: true, builtIn: false, prompt: 'secret prompt' },
      { id: 'researcher', name: 'Researcher', builtIn: true, enabled: false },
      { name: 'no id' }
    ] } })]
  ])
  assert.deepEqual(await worker.request('alma.agents', {}), {
    clis: [
      { name: 'Claude Code', bin: 'claude', kind: 'coding', icon: '🤖', installed: true, version: '2.1.311' },
      { name: 'Pi', bin: 'pi', kind: 'coding', icon: '🥧', installed: false, version: null }
    ],
    profiles: [
      { id: 'reviewer', name: 'Reviewer', summary: '代码审查', focus: ['审查', '测试'], model: 'p:m1', executionMode: 'general-purpose', enabled: true, builtIn: false },
      { id: 'researcher', name: 'Researcher', summary: '', focus: [], model: null, executionMode: 'general-purpose', enabled: false, builtIn: true }
    ],
    // `running` is the mapped list's own length, not Alma's stats counter.
    running: 2,
    runningTasks: [
      { id: 'task-1', description: '整理发布清单', status: 'running', model: 'p:m1', type: 'subagent', runMinutes: 12 },
      { id: 'task-2', description: '多行 描述', status: 'completed', model: '', type: '', runMinutes: 7 }
    ],
    // `recent` keeps Alma's order, drops a row without an id, and leaves a missing success as null.
    recentTasks: [
      { id: 'done-1', description: '发布 清单', status: 'completed', model: 'p:m1', type: 'subagent', success: true, createdAt: Date.parse('2026-01-02T00:00:00.000Z'), completedAt: Date.parse('2026-01-02T00:05:00.000Z'), error: '' },
      { id: 'done-2', description: '失败的', status: 'failed', model: 'p:m2', type: 'subagent', success: null, createdAt: Date.parse('2026-01-01T00:00:00.000Z'), completedAt: Date.parse('2026-01-01T00:02:00.000Z'), error: 'boom 第二行' }
    ],
    completed: 257, failed: 29
  })
  assert.ok(calls.some(call => call.path === '/api/agents'))
  // Settings without an agents block still lists the CLIs; the profiles are simply empty.
  const bare = await mount([...catalogRoutes(), [/^GET \/api\/agents$/, () => ok({ discovered: [], stats: null })], [/^GET \/api\/settings$/, () => ok({})]])
  assert.deepEqual(await bare.worker.request('alma.agents', {}), { clis: [], profiles: [], running: 0, runningTasks: [], recentTasks: [], completed: 0, failed: 0 })
  // The running list is capped at 20 rows; the count follows the cap.
  const many = Array.from({ length: 22 }, (_, index) => ({ id: `task-${index}`, description: `任务 ${index}`, type: 'subagent', model: 'p:m1', status: 'running', runMinutes: 1 }))
  const capped = await mount([...catalogRoutes(), [/^GET \/api\/agents$/, () => ok({ discovered: [], stats: null, running: many })], [/^GET \/api\/settings$/, () => ok({})]])
  const listed = await capped.worker.request('alma.agents', {}) as { running: number; runningTasks: { id: string }[] }
  assert.equal(listed.runningTasks.length, 20)
  assert.equal(listed.running, 20)
  assert.equal(listed.runningTasks[0].id, 'task-0')
  // The recent list is capped at 20 rows too, keeping Alma's newest-first order.
  const manyRecent = Array.from({ length: 22 }, (_, index) => ({ id: `done-${index}`, description: `完成 ${index}`, status: 'completed', success: index % 2 === 0, completedAt: 1700000000000 + index }))
  const cappedRecent = await mount([...catalogRoutes(), [/^GET \/api\/agents$/, () => ok({ discovered: [], stats: null, recent: manyRecent })], [/^GET \/api\/settings$/, () => ok({})]])
  const recent = await cappedRecent.worker.request('alma.agents', {}) as { recentTasks: { id: string; success: boolean | null }[] }
  assert.equal(recent.recentTasks.length, 20)
  assert.equal(recent.recentTasks[0].id, 'done-0')
  assert.equal(recent.recentTasks[1].success, false)
  assert.deepEqual(worker.refusals, [])
})

test('alma.agents.task and alma.agents.resume read one task and continue it', async () => {
  const messages = Array.from({ length: 65 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `message ${index}\nsecond line`,
    createdAt: `2026-04-04T00:${String(index % 60).padStart(2, '0')}:00.000Z`
  }))
  const task = {
    id: 'task-1',
    description: '  整理 CL\n清单  ',
    prompt: '第一行\n第二行\r\n第三行',
    type: ' subagent ',
    model: '',
    status: 'completed',
    result: 'done\nok',
    createdAt: '2026-04-04T00:00:00.000Z',
    updatedAt: '2026-04-04T00:01:00.000Z'
  }
  const mapped = {
    id: 'task-1',
    description: '整理 CL 清单',
    prompt: '第一行\n第二行\n第三行',
    type: 'subagent',
    model: '',
    status: 'completed',
    result: 'done ok',
    createdAt: Date.parse(task.createdAt),
    updatedAt: Date.parse(task.updatedAt)
  }
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/agents\/tasks\/task-1$/, () => ok({ task, messages })],
    [/^POST \/api\/agents\/tasks\/task-1\/resume$/, () => ok({ task: { ...task, status: 'running' } })],
    [/^GET \/api\/agents\/tasks\/gone$/, () => ok({ error: 'Task not found' }, 404)],
    [/^POST \/api\/agents\/tasks\/gone\/resume$/, () => ok({ error: 'Task not found' }, 404)],
    [/^GET \/api\/agents\/tasks\/boom$/, () => ok({ error: { code: 'internal', message: '磁盘读取失败' } }, 500)],
    [/^POST \/api\/agents\/tasks\/busy\/resume$/, () => ok({ error: 'Thread is currently generating. Stop it before resuming a subagent.' }, 409)]
  ])
  const { worker, calls } = entry
  const detail = await worker.request('alma.agents.task', { taskId: 'task-1' })
  assert.deepEqual(detail.task, mapped)
  // The last 60 messages in Alma's order, newlines kept, each stamp mapped.
  assert.equal(detail.messages.length, 60)
  assert.equal(detail.truncated, true)
  assert.equal(detail.messages[0].role, 'assistant')
  assert.equal(detail.messages[0].content, 'message 5\nsecond line')
  assert.equal(detail.messages[0].at, Date.parse('2026-04-04T00:05:00.000Z'))
  assert.equal(detail.messages[59].content, 'message 64\nsecond line')
  assert.ok(calls.some(call => call.method === 'GET' && call.path === '/api/agents/tasks/task-1'))
  // A resume is a POST with no body, and its reply maps the same way.
  const resumed = await worker.request('alma.agents.resume', { taskId: 'task-1' })
  assert.deepEqual(resumed, { task: { ...mapped, status: 'running' } })
  const posted = calls.find(call => call.method === 'POST' && call.path === '/api/agents/tasks/task-1/resume')
  assert.ok(posted)
  assert.equal(posted.body, undefined)
  // A missing task is a 404, for both the read and the resume.
  assert.equal(await worker.request('alma.agents.task', { taskId: 'gone' }).catch((error: Error) => error.message), '任务不存在或已被删除')
  assert.equal(await worker.request('alma.agents.resume', { taskId: 'gone' }).catch((error: Error) => error.message), '任务不存在或已被删除')
  // Any other failure keeps Alma's own message.
  assert.equal(await worker.request('alma.agents.task', { taskId: 'boom' }).catch((error: Error) => error.message), '磁盘读取失败')
  // A refused resume keeps Alma's English reason, prefixed.
  assert.equal(
    await worker.request('alma.agents.resume', { taskId: 'busy' }).catch((error: Error) => error.message),
    'Alma 无法继续任务：Thread is currently generating. Stop it before resuming a subagent.'
  )
  // A reply without a task object cannot be drawn.
  const empty = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/agents\/tasks\/empty$/, () => ok({ messages: [] })],
    [/^POST \/api\/agents\/tasks\/empty\/resume$/, () => ok({})]
  ])
  assert.equal(await empty.worker.request('alma.agents.task', { taskId: 'empty' }).catch((error: Error) => error.message), 'Alma 返回的任务无法读取')
  assert.equal(await empty.worker.request('alma.agents.resume', { taskId: 'empty' }).catch((error: Error) => error.message), 'Alma 返回的任务无法读取')
  // An empty id is refused before anything reaches Alma.
  const before = calls.length
  assert.equal(await worker.request('alma.agents.task', bad<{ taskId: string }>({ taskId: '' })).catch((error: Error) => error.message), '任务 ID 不能为空')
  assert.equal(await worker.request('alma.agents.resume', bad<{ taskId: string }>({ taskId: '   ' })).catch((error: Error) => error.message), '任务 ID 不能为空')
  assert.equal(calls.length, before)
  assert.deepEqual(worker.refusals, [])
})

test('alma.skills reads the library and the personal folder, and drops rows Alma cannot draw', async () => {
  const skill = (id: string, extra: Record<string, unknown> = {}) => ({
    id, name: `skill-${id}`, description: '  does things  ', source: 'claude-code', enabled: false,
    path: `/Users/x/.claude/skills/${id}`, updatedAt: '2026-04-04T00:00:00.000Z', alwaysInject: true,
    allowedTools: ['Bash', '', 7], content: 'secret body', fullContent: '---\nname: x\n---\nsecret body', ...extra
  })
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/skills$/, (body, url) => {
      assert.equal(url.searchParams.get('workspacePath'), '/tmp/orca-smoke')
      return ok({ skills: [skill('s1'), skill('s2', { source: '' }), { name: 'no id' }, { id: 'no-name' }, { id: 'ok-defaults', name: 'plain', enabled: undefined, allowedTools: 'nope' }] })
    }],
    [/^GET \/api\/skills-path$/, () => ok({ personalPath: '/Users/x/.alma/skills' })]
  ])
  const result = await entry.worker.request('alma.skills', { workspacePath: '/tmp/orca-smoke' })
  assert.equal(result.personalPath, '/Users/x/.alma/skills')
  assert.deepEqual(result.skills.map(item => item.id), ['s1', 's2', 'ok-defaults'])
  assert.deepEqual(result.skills[0], {
    id: 's1', name: 'skill-s1', description: 'does things', source: 'claude-code', enabled: false,
    path: '/Users/x/.claude/skills/s1', updatedAt: Date.parse('2026-04-04T00:00:00.000Z'),
    alwaysInject: true, allowedTools: ['Bash']
  })
  // A blank source falls back to "personal", an absent `enabled` reads as enabled, and list fields are
  // filtered; the list endpoint's stripped body never reaches the reply.
  assert.equal(result.skills[1].source, 'personal')
  assert.equal(result.skills[2].enabled, true)
  assert.deepEqual(result.skills[2].allowedTools, [])
  assert.equal('body' in result.skills[0], false)
  // No folder endpoint at all: the list still works and the folder reads as unknown.
  const bare = await mount([...catalogRoutes(), [/^GET \/api\/skills$/, () => ok({ skills: [] })]])
  assert.deepEqual(await bare.worker.request('alma.skills', {}), { skills: [], personalPath: null })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.skill returns the markdown body only, and names a skill Alma does not have', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/skills\/s1$/, () => ok({
      id: 's1', name: 'dev', description: 'development', source: 'personal', enabled: true, path: '/skills/dev',
      updatedAt: '2026-04-04T00:00:00.000Z', content: '# Dev\n\nread this', fullContent: '---\nname: dev\n---\n# Dev\n\nread this'
    })],
    [/^GET \/api\/skills\/gone$/, () => ok({ error: 'Skill not found' }, 404)]
  ])
  const detail = await entry.worker.request('alma.skill', { id: 's1' })
  assert.equal(detail.body, '# Dev\n\nread this')
  assert.equal('fullContent' in detail, false)
  assert.equal(detail.name, 'dev')
  assert.equal(await entry.worker.request('alma.skill', { id: 'gone' }).catch((error: Error) => error.message), '技能不存在或已被删除')
  assert.equal(await entry.worker.request('alma.skill', bad<{ id: string }>({ id: '  ' })).catch((error: Error) => error.message), '技能 ID 不能为空')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.skill.toggle PUTs the one field Alma writes, and refresh re-scans the folders', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/skills$/, () => ok({ skills: [] })],
    [/^PUT \/api\/skills\/s1$/, body => {
      assert.deepEqual(body, { enabled: false })
      return ok({ id: 's1', name: 'dev', description: '', source: 'personal', enabled: false, path: '/skills/dev', updatedAt: null })
    }],
    [/^PUT \/api\/skills\/gone$/, () => ok({ error: 'Skill not found' }, 404)],
    [/^POST \/api\/skills\/refresh$/, body => {
      assert.deepEqual(body, { workspacePath: '/tmp/orca-smoke' })
      return ok({ skills: [{ id: 'r1', name: 'rescanned', source: 'bundled', enabled: true }] })
    }]
  ])
  const before = entry.calls.length
  const updated = await entry.worker.request('alma.skill.toggle', { id: 's1', enabled: false })
  assert.equal(updated.enabled, false)
  assert.equal(updated.name, 'dev')
  assert.deepEqual(entry.calls.slice(before).map(call => `${call.method} ${call.path}`), ['PUT /api/skills/s1'])
  assert.equal(await entry.worker.request('alma.skill.toggle', bad<{ id: string; enabled: boolean }>({ id: 's1', enabled: 'no' })).catch((error: Error) => error.message), '启用状态必须是布尔值')
  assert.equal(await entry.worker.request('alma.skill.toggle', { id: 'gone', enabled: true }).catch((error: Error) => error.message), '技能不存在或已被删除')
  const rescanned = await entry.worker.request('alma.skills.refresh', { workspacePath: '/tmp/orca-smoke' })
  assert.deepEqual(rescanned.map(skill => skill.id), ['r1'])
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.prompts lists the library, and save/delete write only the fields Alma writes', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/prompts$/, () => ok([
      { id: 'p1', name: '  Review  ', content: 'Review this diff', sortOrder: 2, updatedAt: '2026-12-01T00:00:00.000Z' },
      { id: 'p2', name: 'Explain', content: '', sortOrder: 0, updatedAt: null },
      { name: 'no id' },
      { id: 'no-name', name: '   ' }
    ])],
    [/^POST \/api\/prompts$/, body => {
      if (body.name === 'Review') return { status: 400, body: { error: 'A prompt with this name already exists' } }
      assert.deepEqual(body, { name: 'New one', content: 'Do the thing\nplease' })
      return ok({ id: 'p9', name: 'New one', content: 'Do the thing\nplease', sortOrder: 5, updatedAt: '2026-12-02T00:00:00.000Z' }, 201)
    }],
    [/^PUT \/api\/prompts\/p9$/, body => ok({ id: 'p9', ...body, sortOrder: 5, updatedAt: '2026-12-02T01:00:00.000Z' })],
    [/^PUT \/api\/prompts\/gone$/, () => ({ status: 404, body: { error: 'Prompt not found' } })],
    [/^DELETE \/api\/prompts\/p9$/, () => ({ status: 204, body: null, empty: true })],
    [/^DELETE \/api\/prompts\/gone$/, () => ({ status: 404, body: { error: 'Prompt not found' } })]
  ])
  const listed = await entry.worker.request('alma.prompts', {})
  // A row without an id or a name cannot be drawn; the rest keep Alma's order and whitespace-trimmed names.
  assert.deepEqual(listed.prompts.map(prompt => prompt.id), ['p1', 'p2'])
  assert.deepEqual(listed.prompts[0], {
    id: 'p1', name: 'Review', content: 'Review this diff', sortOrder: 2, updatedAt: Date.parse('2026-12-01T00:00:00.000Z')
  })
  assert.equal(listed.prompts[1].content, '')
  assert.equal(listed.prompts[1].updatedAt, null)
  // Create posts the two fields Alma's own prompt screen posts; update sends the id in the path, not the body.
  const created = await entry.worker.request('alma.prompt.save', { name: ' New one ', content: 'Do the thing\nplease' })
  assert.equal(created.id, 'p9')
  assert.equal(created.name, 'New one')
  const updated = await entry.worker.request('alma.prompt.save', { id: 'p9', name: 'Renamed', content: 'second' })
  assert.equal(updated.name, 'Renamed')
  assert.equal(updated.content, 'second')
  // Alma's duplicate-name answer is surfaced as it sent it.
  assert.equal(await entry.worker.request('alma.prompt.save', { name: 'Review', content: 'x' }).catch((error: Error) => error.message), 'A prompt with this name already exists')
  assert.equal(await entry.worker.request('alma.prompt.save', { id: 'gone', name: 'x', content: 'y' }).catch((error: Error) => error.message), '提示词不存在或已被删除')
  // Validation happens before anything reaches Alma.
  assert.equal(await entry.worker.request('alma.prompt.save', bad<{ name: string; content: string }>({ name: '  ', content: 'x' })).catch((error: Error) => error.message), '提示词名称不能为空')
  assert.equal(await entry.worker.request('alma.prompt.save', bad<{ name: string; content: string }>({ name: 'ok', content: ' \n ' })).catch((error: Error) => error.message), '提示词内容不能为空')
  assert.equal(await entry.worker.request('alma.prompt.delete', bad<{ id: string }>({ id: ' ' })).catch((error: Error) => error.message), '提示词 ID 不能为空')
  // A 204 from DELETE is success, not an unreadable reply.
  assert.deepEqual(await entry.worker.request('alma.prompt.delete', { id: 'p9' }), { deleted: true })
  assert.equal(await entry.worker.request('alma.prompt.delete', { id: 'gone' }).catch((error: Error) => error.message), '提示词不存在或已被删除')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.gallery reads one bounded page of drawable images, and drops rows it cannot key or draw', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/gallery\/images$/, (body, url) => {
      assert.equal(url.searchParams.get('limit'), '40')
      assert.equal(url.searchParams.get('offset'), '0')
      return ok({
        images: [
          {
            id: 'g1', messageId: 'm1', threadId: 't1', threadTitle: '  第一行\n第二行  ', partIndex: 2,
            mediaType: 'image/png', filename: 'shot.png', width: 1280, height: '720',
            aspectRatio: 1.777, filePath: '/Users/someone/Pictures/shot.png',
            createdAt: '2026-12-01T00:00:00.000Z', url: 'http://127.0.0.1:23001/api/gallery/cache/abc123.png'
          },
          // No id, no drawable url, or a foreign url: none of them can be drawn.
          { threadId: 't1', url: 'http://127.0.0.1:23001/api/gallery/cache/no-id.png' },
          { id: 'g2', url: '' },
          { id: 'g3', url: 'https://example.com/elsewhere.png' },
          { id: 'g4', threadId: 't2', threadTitle: 'Second', mediaType: 'image/jpeg', filename: 'b.jpg', width: -3, height: null, createdAt: 1700000000000, url: '/api/gallery/cache/b.jpg' }
        ],
        total: 5,
        hasMore: true
      })
    }]
  ])
  const page = await entry.worker.request('alma.gallery', {})
  assert.equal(page.offset, 0)
  assert.equal(page.total, 5)
  assert.equal(page.hasMore, true)
  assert.deepEqual(page.images.map(image => image.id), ['g1', 'g4'])
  // Only the drawable path and bounded text cross; no absolute path, message id or part index does.
  assert.deepEqual(page.images[0], {
    id: 'g1', threadId: 't1', threadTitle: '第一行 第二行', mediaType: 'image/png', filename: 'shot.png',
    width: 1280, height: 720, createdAt: Date.parse('2026-12-01T00:00:00.000Z'), image: '/api/gallery/cache/abc123.png'
  })
  assert.equal(JSON.stringify(page).includes('/Users/someone'), false)
  assert.equal(JSON.stringify(page).includes('messageId'), false)
  assert.equal(JSON.stringify(page).includes('partIndex'), false)
  assert.equal(JSON.stringify(page).includes('filePath'), false)
  // A missing or unreadable number reads as zero, never as undefined.
  assert.equal(page.images[1].width, 0)
  assert.equal(page.images[1].height, 0)
  assert.equal(page.images[1].createdAt, 1700000000000)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.gallery clamps its page, pages an older Alma without hasMore, and accepts a bare array', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/gallery\/images$/, (body, url) => {
      const limit = Number(url.searchParams.get('limit'))
      const offset = Number(url.searchParams.get('offset'))
      if (limit === 60 && offset === 0) {
        // An older Alma: no hasMore at all, and a total larger than the page.
        return ok({ images: Array.from({ length: 60 }, (_, index) => ({ id: `c${index}`, url: `/api/gallery/cache/c${index}.png` })), total: 90 })
      }
      if (limit === 60 && offset === 60) {
        return ok({ images: Array.from({ length: 30 }, (_, index) => ({ id: `c${60 + index}`, url: `/api/gallery/cache/c${60 + index}.png` })), total: 90 })
      }
      if (limit === 40 && offset === 0) return ok([{ id: 'a1', url: '/api/gallery/cache/a.png' }])
      if (limit === 40 && offset === 7) return ok(42)
      return { status: 500, body: { error: 'unexpected page' } }
    }]
  ])
  // A limit over the cap reads as 60, and a negative offset as 0.
  const full = await entry.worker.request('alma.gallery', { limit: 999, offset: -5 })
  assert.equal(full.offset, 0)
  assert.equal(full.images.length, 60)
  assert.equal(full.hasMore, true)
  const rest = await entry.worker.request('alma.gallery', { limit: 60, offset: 60 })
  assert.equal(rest.images.length, 30)
  assert.equal(rest.hasMore, false)
  // A bare array is the whole reply: the rows still map, and the total is what arrived.
  const bare = await entry.worker.request('alma.gallery', {})
  assert.deepEqual(bare.images.map(image => image.id), ['a1'])
  assert.equal(bare.total, 1)
  assert.equal(bare.hasMore, false)
  // Anything else is an empty page, not a crash.
  const unreadable = await entry.worker.request('alma.gallery', { offset: 7 })
  assert.deepEqual(unreadable, { images: [], total: 0, hasMore: false, offset: 7 })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.orchestration reads the overview, recent runs and approvals into one timeline', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/personal$/, () => ok({
      threadId: ' personal ',
      today: { spentUsd: '0.42', budgetUsd: 5, over: false },
      // Zero is an answer: the lists below must not replace these counters.
      running: 0,
      pendingApprovals: 0
    })],
    [/^GET \/api\/personal\/approvals$/, () => ok({
      approvals: [
        { id: 'a2', runId: 'r2', threadId: 't2', category: 'files', action: 'write', summary: 'Write report.md', createdAt: '2026-12-02T10:02:00Z' },
        { threadId: 't2', category: 'files' }
      ]
    })],
    [/^GET \/api\/personal\/runs$/, (body, url) => {
      assert.equal(url.searchParams.get('limit'), '20')
      return ok({
        runs: [
          { id: 'r2', kind: 'routine', status: 'done', title: '  ', startedAt: '2026-12-02T09:00:00Z', completedAt: '2026-12-02T09:05:00Z', costUsd: null, steps: -1, summary: 'All good' },
          { id: 'r1', kind: 'Dispatch', status: 'Running', title: ' Build the docs ', startedAt: '2026-12-02T10:00:00Z', threadId: 't1', costUsd: '0.12', steps: '3', lastStep: 'writing' },
          { id: '', title: 'no id' },
          'nonsense'
        ],
        approvals: [
          { id: 'a1', runId: 'r1', threadId: 't1', category: 'web', action: 'fetch', summary: 'Open example.com', createdAt: '2026-12-02T10:01:00Z' },
          { threadId: 't1', category: 'web' }
        ]
      })
    }]
  ])
  const data = await entry.worker.request('alma.orchestration', {})
  assert.equal(data.threadId, 'personal')
  assert.deepEqual(data.budget, { spentUsd: 0.42, budgetUsd: 5, over: false })
  // Alma's own counters win, including a real zero; the lists only stand in when they are absent.
  assert.equal(data.running, 0)
  assert.equal(data.pendingApprovals, 0)
  // Newest first, with unreadable rows dropped and every field coerced for the frame.
  assert.deepEqual(data.runs.map(run => run.id), ['r1', 'r2'])
  assert.deepEqual(data.runs[0], {
    id: 'r1', kind: 'dispatch', status: 'running', title: 'Build the docs',
    startedAt: Date.parse('2026-12-02T10:00:00Z'), completedAt: null, threadId: 't1',
    costUsd: 0.12, steps: 3, error: '', lastStep: 'writing', summary: ''
  })
  assert.deepEqual(data.runs[1], {
    id: 'r2', kind: 'routine', status: 'done', title: '后台任务',
    startedAt: Date.parse('2026-12-02T09:00:00Z'), completedAt: Date.parse('2026-12-02T09:05:00Z'), threadId: '',
    costUsd: 0, steps: 0, error: '', lastStep: '', summary: 'All good'
  })
  // The dedicated approvals read wins over the copy embedded in the runs answer.
  assert.deepEqual(data.approvals.map(approval => approval.id), ['a2'])
  assert.deepEqual(data.approvals[0], {
    id: 'a2', runId: 'r2', threadId: 't2', category: 'files', action: 'write',
    summary: 'Write report.md', createdAt: Date.parse('2026-12-02T10:02:00Z')
  })
  assert.deepEqual(entry.worker.refusals, [])
})

test("alma.orchestration carries Alma's own day, bounded and best-effort", async () => {
  const many = Array.from({ length: 60 }, (_, index) => ({
    id: `item-${index}`, kind: 'routine', title: ` Item ${index} `, status: 'Done',
    at: '2026-12-03T08:00:00Z', threadId: `th-${index}`, summary: 'finished'
  }))
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/personal$/, () => ok({ threadId: 'personal' })],
    [/^GET \/api\/personal\/runs$/, () => ok({
      runs: [{ id: 'r1', kind: 'routine', status: 'done', title: 'Run', startedAt: '2026-12-02T10:00:00Z' }]
    })],
    [/^GET \/api\/personal\/approvals$/, () => ok({ approvals: [] })],
    [/^GET \/api\/personal\/today$/, (body, url) => {
      // The worker asks for a week and caps the lists itself.
      assert.equal(url.searchParams.get('days'), '7')
      return ok({
        date: '2026-12-03',
        days: 7,
        running: 2,
        attention: [
          {
            id: 'a1', kind: 'Routine', title: ' 夜间摘要 ', status: 'Failed', at: '2026-12-03T08:00:00Z',
            threadId: 'th-a1', failure: 'overloaded', retries: 3, summary: 'Alma\nwas busy',
            messageId: 'SECRET-message', jobId: 'SECRET-job', startedAt: '2026-12-03T07:00:00Z'
          },
          { kind: 'routine', title: 'no id' },
          {
            id: 'a2', kind: 'K'.repeat(60), title: 't'.repeat(200), status: 'S'.repeat(60),
            at: 1764740000000, runThreadId: 'run-th-a2', failure: 'f'.repeat(100), retries: -1, summary: 's'.repeat(500)
          }
        ],
        items: many,
        quiet: [{ id: 'q1', kind: 'routine', title: 'Quiet', status: 'done', at: '2026-12-03T06:00:00Z', threadId: 'th-q1', summary: 'Nothing to report' }]
      })
    }]
  ])
  const data = await entry.worker.request('alma.orchestration', {})
  // The runs stay the spine; today rides along with them.
  assert.deepEqual(data.runs.map(run => run.id), ['r1'])
  assert.equal(data.today.date, '2026-12-03')
  assert.equal(data.today.days, 7)
  assert.equal(data.today.running, 2)
  // Bounds, defaults and the runThreadId fallback; the row without an id is dropped, and neither
  // messageId nor jobId nor startedAt crosses.
  assert.deepEqual(data.today.attention, [
    {
      id: 'a1', kind: 'routine', title: '夜间摘要', status: 'failed',
      at: Date.parse('2026-12-03T08:00:00Z'), threadId: 'th-a1',
      failure: 'overloaded', retries: 3, summary: 'Alma was busy'
    },
    {
      id: 'a2', kind: 'k'.repeat(40), title: 't'.repeat(120), status: 's'.repeat(40),
      at: 1764740000000, threadId: 'run-th-a2',
      failure: 'f'.repeat(60), retries: 0, summary: 's'.repeat(400)
    }
  ])
  assert.deepEqual(data.today.quiet, [{
    id: 'q1', kind: 'routine', title: 'Quiet', status: 'done',
    at: Date.parse('2026-12-03T06:00:00Z'), threadId: 'th-q1',
    failure: '', retries: 0, summary: 'Nothing to report'
  }])
  // Each list keeps Alma's newest-first order and stops at 50.
  assert.equal(data.today.items.length, 50)
  assert.deepEqual(data.today.items.map(row => row.id), many.slice(0, 50).map(row => row.id))
  assert.ok(!JSON.stringify(data).includes('SECRET'))
  assert.deepEqual(entry.worker.refusals, [])

  // A failed today read never fails the dialog: runs and approvals still answer, today is empty.
  const failed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/personal$/, () => ok({ threadId: 'personal', running: 0, pendingApprovals: 0 })],
    [/^GET \/api\/personal\/runs$/, () => ok({
      runs: [{ id: 'r1', kind: 'routine', status: 'done', title: 'Run', startedAt: '2026-12-02T10:00:00Z' }]
    })],
    [/^GET \/api\/personal\/approvals$/, () => ok({
      approvals: [{ id: 'a1', threadId: 't1', category: 'files', action: 'write', summary: 'Write report.md' }]
    })],
    [/^GET \/api\/personal\/today$/, () => ({ status: 500, body: { error: 'boom' } })]
  ])
  const fallback = await failed.worker.request('alma.orchestration', {})
  assert.deepEqual(fallback.today, { date: '', days: 0, running: 0, attention: [], items: [], quiet: [] })
  assert.deepEqual(fallback.runs.map(run => run.id), ['r1'])
  assert.deepEqual(fallback.approvals.map(approval => approval.id), ['a1'])
  assert.deepEqual(failed.worker.refusals, [])
})

test('dispatch, stop and approval decisions write only the fields Alma reads', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/personal$/, () => ok({})],
    [/^GET \/api\/personal\/runs$/, () => ok({})],
    [/^POST \/api\/personal\/dispatch$/, body => {
      if (body.task === 'over budget') return { status: 402, body: { error: 'Daily budget reached' } }
      return ok({ id: 'r9', kind: 'dispatch', status: 'running', title: body.title || body.task, startedAt: '2026-12-02T11:00:00Z', threadId: 'personal' }, 202)
    }],
    [/^POST \/api\/personal\/stop$/, body => {
      if (body.runId === 'gone') return { status: 404, body: { error: 'Run not found' } }
      return ok({ stopped: body.runId !== 'late' })
    }],
    [/^POST \/api\/personal\/approvals\/a1$/, body => {
      assert.deepEqual(body, { decision: 'approve' })
      return ok({ ok: true })
    }],
    [/^POST \/api\/personal\/approvals\/a2$/, body => {
      assert.deepEqual(body, { decision: 'deny' })
      return ok({ ok: true })
    }],
    [/^POST \/api\/personal\/approvals\/gone$/, () => ({ status: 404, body: { error: 'Approval not found' } })]
  ])
  // An overview with nothing in it still reads as a usable (empty) orchestration.
  assert.deepEqual(await entry.worker.request('alma.orchestration', {}), {
    threadId: '', budget: { spentUsd: 0, budgetUsd: 0, over: false },
    running: 0, pendingApprovals: 0, approvals: [], runs: [],
    today: { date: '', days: 0, running: 0, attention: [], items: [], quiet: [] }
  })
  const dispatched = await entry.worker.request('alma.personal.dispatch', { task: ' Ship it ', title: ' Docs ', model: 'p:m1' })
  assert.equal(dispatched.id, 'r9')
  assert.equal(dispatched.title, 'Docs')
  const bare = await entry.worker.request('alma.personal.dispatch', { task: 'Ship it' })
  assert.equal(bare.title, 'Ship it')
  const bodies = entry.calls.filter(call => call.path === '/api/personal/dispatch').map(call => call.body)
  assert.deepEqual(bodies, [{ task: 'Ship it', title: 'Docs', model: 'p:m1' }, { task: 'Ship it' }])
  // Alma's budget refusal is surfaced with its own words.
  assert.equal(await entry.worker.request('alma.personal.dispatch', { task: 'over budget' }).catch((error: Error) => error.message), 'Daily budget reached')
  assert.equal(await entry.worker.request('alma.personal.dispatch', bad<{ task: string }>({ task: '  ' })).catch((error: Error) => error.message), '任务不能为空')
  assert.equal(await entry.worker.request('alma.personal.dispatch', bad<{ task: string; title?: string }>({ task: 'x', title: 3 })).catch((error: Error) => error.message), '任务名称必须是文本')
  // Stop needs the run id, maps a missing run to a plain message, and reports Alma's own `stopped`.
  assert.deepEqual(await entry.worker.request('alma.personal.stop', { runId: 'r9' }), { stopped: true })
  assert.deepEqual(await entry.worker.request('alma.personal.stop', { runId: 'late' }), { stopped: false })
  assert.equal(await entry.worker.request('alma.personal.stop', { runId: 'gone' }).catch((error: Error) => error.message), '这次运行不存在或已经结束')
  assert.equal(await entry.worker.request('alma.personal.stop', bad<{ runId: string }>({ runId: ' ' })).catch((error: Error) => error.message), '运行 ID 不能为空')
  // A decision is one boolean; Alma's answer is acknowledged, not re-read.
  assert.deepEqual(await entry.worker.request('alma.personal.decide', { id: 'a1', approve: true }), { ok: true })
  assert.deepEqual(await entry.worker.request('alma.personal.decide', { id: 'a2', approve: false }), { ok: true })
  assert.equal(await entry.worker.request('alma.personal.decide', { id: 'gone', approve: true }).catch((error: Error) => error.message), '这条批准请求不存在或已经处理')
  assert.equal(await entry.worker.request('alma.personal.decide', bad<{ id: string; approve: boolean }>({ id: 'a1', approve: 'yes' })).catch((error: Error) => error.message), '决定必须是布尔值')
  assert.equal(await entry.worker.request('alma.personal.decide', bad<{ id: string; approve: boolean }>({ id: ' ', approve: true })).catch((error: Error) => error.message), '批准 ID 不能为空')
  assert.deepEqual(entry.worker.refusals, [])
})

test('personal dispatch matches the exact run and restores its outcome with desktop notifications disabled', async () => {
  const id = 'run/9'
  const completedAt = '2026-12-02T11:00:00Z'
  const terminal = { id, threadId: 'personal', status: 'failed', error: 'Budget reached', completedAt }
  let run = { ...terminal, id: 'run/8' }
  const settings = { notifyOnDone: false, pollSeconds: 60 }
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/personal\/dispatch$/, () => ok({ id, threadId: 'personal', title: 'Docs', status: 'running' }, 202)],
    [/^GET \/api\/personal\/runs(?:\/.*)?$/, () => ok(run)]
  ], settings)
  const { worker, host, calls } = entry
  const result = [{ kind: 'personal', id, threadId: 'personal', title: 'Docs', status: 'failed', error: 'Budget reached', completedAt: Date.parse(completedAt) }]
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    assert.equal((await worker.request('alma.personal.dispatch', { title: 'Docs', task: 'Build the docs' })).id, id)
    assert.deepEqual(await refreshDispatches(entry), [])
    assert.deepEqual(posts(entry, 'alma.dispatch.results'), [])

    run = terminal
    assert.deepEqual(await refreshDispatches(entry), result)
    assert.deepEqual(calls.filter(call => call.path.startsWith('/api/personal/runs')).map(call => call.path), Array(2).fill('/api/personal/runs/run%2F9'))
    assert.deepEqual(posts(entry, 'alma.dispatch.results').map(payload => JSON.parse(payload)), [result])
    assert.deepEqual(host.callsOf('notifications.show'), [])
  } finally {
    await worker.deactivate()
    mock.timers.reset()
  }

  const restored = await mount(catalogRoutes(), settings, { storage: host.data().storage })
  assert.deepEqual(await refreshDispatches(restored), result)
  assert.deepEqual(restored.calls.filter(call => call.path.startsWith('/api/personal/runs')), [])
  assert.deepEqual(restored.host.callsOf('notifications.show'), [])
})

test('steer sends trimmed guidance into the named run', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/personal\/send$/, body => {
      if (body.runId === 'gone') return { status: 404, body: { error: 'Run not found' } }
      if (body.runId === 'reject') return ok({ ok: false })
      return ok({ ok: true })
    }]
  ])
  // The body Alma reads is exactly the run and its guidance, with the text trimmed.
  assert.deepEqual(await entry.worker.request('alma.personal.steer', { runId: 'r1', text: '  先写测试  ' }), { ok: true })
  const sent = entry.calls.filter(call => call.path === '/api/personal/send').map(call => call.body)
  assert.deepEqual(sent, [{ runId: 'r1', text: '先写测试' }])
  // Alma's own `ok:false` is echoed, and a missing run gets the plain message.
  assert.deepEqual(await entry.worker.request('alma.personal.steer', { runId: 'reject', text: 'x' }), { ok: false })
  assert.equal(await entry.worker.request('alma.personal.steer', { runId: 'gone', text: 'x' }).catch((error: Error) => error.message), '这次运行不存在或已经结束')
  // Both fields are required, an empty message never reaches Alma, and 4000 characters is the cap.
  assert.equal(await entry.worker.request('alma.personal.steer', bad<{ runId: string; text: string }>({ runId: ' ', text: 'x' })).catch((error: Error) => error.message), '运行 ID 不能为空')
  assert.equal(await entry.worker.request('alma.personal.steer', bad<{ runId: string; text: string }>({ runId: 'r1', text: '   ' })).catch((error: Error) => error.message), '跟进内容 不能为空')
  assert.equal(await entry.worker.request('alma.personal.steer', { runId: 'r1', text: 'x'.repeat(4001) }).catch((error: Error) => error.message), '跟进内容太长了')
  assert.deepEqual(await entry.worker.request('alma.personal.steer', { runId: 'r1', text: 'x'.repeat(4000) }), { ok: true })
  assert.equal(entry.calls.filter(call => call.path === '/api/personal/send').length, 4)
  assert.deepEqual(entry.worker.refusals, [])
})

test("alma.routines lists Alma's cron jobs enabled-first, with only an isolated job's prompt", async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/cron\/jobs$/, () => ok([
      // A main-mode job's payload holds the check-in's thread and system event: none of it leaves.
      { id: 'beta', name: ' Beta ', scheduleType: 'cron', schedule: '0 18 * * 5', executionMode: 'main', payload: { systemEvent: 'personal-check-in', threadId: 'private-thread' }, enabled: false, lastRunAt: '2026-12-01T10:00:00Z', lastRunResult: ' [Failed after 3 retries] timeout ', runCount: '4', nextRunAt: null },
      { id: 'gamma', name: 'Gamma', schedule: '*/5 * * * *', enabled: true, runCount: -2, nextRunAt: '2026-12-03T09:00:00Z' },
      { id: 'alpha', name: 'Alpha', scheduleType: 'cron', schedule: '0 9 * * *', executionMode: 'agent', enabled: true, lastRunAt: '2026-12-02T09:00:00Z', lastRunResult: '[Delivery Success]', runCount: 5, nextRunAt: null },
      { id: 'delta', name: 'Delta', scheduleType: 'every', schedule: '2h', executionMode: 'isolated', payload: { agentTurn: ' 总结今天的消息 ', timezone: 'Asia/Shanghai', timeoutSeconds: 300 }, enabled: true, runCount: 1, nextRunAt: null },
      { id: '', name: 'no id' },
      { id: 'nameless', name: '  ' },
      'nonsense'
    ])]
  ])
  const data = await entry.worker.request('alma.routines', {})
  // Enabled jobs first, then by name; a row without an id or a name is dropped.
  assert.deepEqual(data.jobs.map(job => job.id), ['alpha', 'delta', 'gamma', 'beta'])
  assert.deepEqual(data.jobs[0], {
    id: 'alpha', name: 'Alpha', schedule: '0 9 * * *', scheduleType: 'cron', executionMode: 'agent',
    enabled: true, nextRunAt: null, lastRunAt: Date.parse('2026-12-02T09:00:00Z'),
    lastResult: '[Delivery Success]', runCount: 5, prompt: ''
  })
  // Only an isolated job's prompt is drawn; the rest of its payload (timezone, timeout) stays behind.
  assert.deepEqual(data.jobs[1], {
    id: 'delta', name: 'Delta', schedule: '2h', scheduleType: 'every', executionMode: 'isolated',
    enabled: true, nextRunAt: null, lastRunAt: null, lastResult: '', runCount: 1, prompt: '总结今天的消息'
  })
  // A missing `enabled` is a job Alma runs; a missing schedule field is empty text, not undefined.
  assert.deepEqual(data.jobs[2], {
    id: 'gamma', name: 'Gamma', schedule: '*/5 * * * *', scheduleType: '', executionMode: '',
    enabled: true, nextRunAt: Date.parse('2026-12-03T09:00:00Z'), lastRunAt: null, lastResult: '', runCount: 0, prompt: ''
  })
  assert.equal(data.jobs[3].enabled, false)
  assert.equal(data.jobs[3].lastResult, '[Failed after 3 retries] timeout')
  assert.equal(data.jobs[3].runCount, 4)
  // A main-mode payload never reaches the frame, and no job carries a payload object at all.
  assert.equal(data.jobs[3].prompt, '')
  assert.ok(data.jobs.every(job => !('payload' in job)))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.routine.toggle posts one boolean and names a missing job or a stopped cron service', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/cron\/jobs\/alpha\/toggle$/, body => {
      assert.deepEqual(body, { enabled: false })
      return ok({ id: 'alpha', name: 'Alpha', schedule: '0 9 * * *', scheduleType: 'cron', executionMode: 'agent', enabled: false, runCount: 5 })
    }],
    [/^POST \/api\/cron\/jobs\/gone\/toggle$/, () => ({ status: 404, body: { error: 'Job not found' } })],
    [/^POST \/api\/cron\/jobs\/down\/toggle$/, () => ({ status: 503, body: { error: 'cron service not started' } })]
  ])
  const updated = await entry.worker.request('alma.routine.toggle', { id: 'alpha', enabled: false })
  assert.equal(updated.id, 'alpha')
  assert.equal(updated.enabled, false)
  assert.deepEqual(entry.calls.filter(call => call.path === '/api/cron/jobs/alpha/toggle').map(call => call.body), [{ enabled: false }])
  assert.equal(await entry.worker.request('alma.routine.toggle', { id: 'gone', enabled: true }).catch((error: Error) => error.message), '例行任务不存在或已被删除')
  assert.equal(await entry.worker.request('alma.routine.toggle', { id: 'down', enabled: true }).catch((error: Error) => error.message), 'Alma 的例行任务服务没有启动')
  assert.equal(await entry.worker.request('alma.routine.toggle', bad<{ id: string; enabled: boolean }>({ id: ' ', enabled: true })).catch((error: Error) => error.message), '例行任务 ID 不能为空')
  assert.equal(await entry.worker.request('alma.routine.toggle', bad<{ id: string; enabled: boolean }>({ id: 'alpha', enabled: 'no' })).catch((error: Error) => error.message), '启用状态必须是布尔值')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.routine.run checks the job, then answers without waiting for the run itself', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/cron\/jobs\/alpha$/, () => ok({ id: 'alpha', name: 'Alpha', enabled: true })],
    // Alma holds this reply open for the whole run; the worker must not wait for it.
    [/^POST \/api\/cron\/jobs\/alpha\/run$/, () => new Promise<Route>(() => {})],
    [/^GET \/api\/cron\/jobs\/gone$/, () => ({ status: 404, body: { error: 'Job not found' } })],
    [/^GET \/api\/cron\/jobs\/down$/, () => ({ status: 503, body: { error: 'cron service not started' } })]
  ])
  assert.deepEqual(await entry.worker.request('alma.routine.run', { id: 'alpha' }), { ok: true })
  await sleep(5)
  assert.ok(entry.calls.some(call => call.method === 'POST' && call.path === '/api/cron/jobs/alpha/run'))
  assert.equal(await entry.worker.request('alma.routine.run', { id: 'gone' }).catch((error: Error) => error.message), '例行任务不存在或已被删除')
  assert.equal(await entry.worker.request('alma.routine.run', { id: 'down' }).catch((error: Error) => error.message), 'Alma 的例行任务服务没有启动')
  assert.equal(await entry.worker.request('alma.routine.run', bad<{ id: string }>({ id: '' })).catch((error: Error) => error.message), '例行任务 ID 不能为空')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.routine.runs maps history, clamps the limit and names a missing job', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/cron\/jobs\/alpha\/runs$/, () => ok([
      { id: 'run2', jobId: 'alpha', startedAt: '2026-12-02T09:00:00Z', completedAt: '2026-12-02T09:05:00Z', result: '', error: ' [Delivery Success] ', threadId: ' t2 ' },
      { id: '', jobId: 'alpha' },
      { id: 'run1', startedAt: null, completedAt: null, result: 'done', error: '', threadId: '' },
      'nonsense'
    ])],
    [/^GET \/api\/cron\/jobs\/gone\/runs$/, () => ({ status: 404, body: { error: 'Job not found' } })]
  ])
  const runs = await entry.worker.request('alma.routine.runs', { id: 'alpha' })
  assert.deepEqual(runs, [
    { id: 'run2', startedAt: Date.parse('2026-12-02T09:00:00Z'), completedAt: Date.parse('2026-12-02T09:05:00Z'), result: '', error: '[Delivery Success]', threadId: 't2' },
    { id: 'run1', startedAt: null, completedAt: null, result: 'done', error: '', threadId: '' }
  ])
  const limits = async (limit?: unknown) => {
    await entry.worker.request('alma.routine.runs', { id: 'alpha', ...(limit === undefined ? {} : { limit: limit as number }) })
    return new URL(entry.calls.filter(call => call.path.startsWith('/api/cron/jobs/alpha/runs')).at(-1)!.url).searchParams.get('limit')
  }
  assert.equal(await limits(), '10')
  assert.equal(await limits(999), '50')
  assert.equal(await limits(0), '1')
  assert.equal(await limits('nonsense'), '10')
  assert.equal(await entry.worker.request('alma.routine.runs', { id: 'gone' }).catch((error: Error) => error.message), '例行任务不存在或已被删除')
  assert.equal(await entry.worker.request('alma.routine.runs', bad<{ id: string }>({ id: ' ' })).catch((error: Error) => error.message), '例行任务 ID 不能为空')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.routine.create posts one isolated job with only its prompt, and rejects a malformed one before Alma', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/cron\/jobs$/, body => ok({
      id: 'made', name: body.name, scheduleType: body.scheduleType, schedule: body.schedule, executionMode: body.executionMode,
      payload: body.payload, enabled: body.enabled, runCount: 0
    })]
  ])
  const created = await entry.worker.request('alma.routine.create', { name: ' 每日摘要 ', scheduleType: 'cron', schedule: '0 9 * * *', prompt: ' 总结今天的消息 ', enabled: false })
  assert.deepEqual(entry.calls.filter(call => call.method === 'POST' && call.path === '/api/cron/jobs').map(call => call.body), [{
    name: '每日摘要', scheduleType: 'cron', schedule: '0 9 * * *', executionMode: 'isolated', payload: { agentTurn: '总结今天的消息' }, enabled: false
  }])
  // The prompt comes back for the edit form; a main-mode payload never does.
  assert.equal(created.prompt, '总结今天的消息')
  assert.equal(created.executionMode, 'isolated')
  // Without `enabled` the field is left to Alma, which runs a job with no flag.
  await entry.worker.request('alma.routine.create', { name: 'x', scheduleType: 'every', schedule: '15m', prompt: 'p' })
  const bare = entry.calls.filter(call => call.method === 'POST' && call.path === '/api/cron/jobs').at(-1)!.body as Record<string, unknown>
  assert.ok(!('enabled' in bare))
  const before = entry.calls.filter(call => call.method === 'POST' && call.path === '/api/cron/jobs').length
  const refusal = (input: Record<string, unknown>) => entry.worker.request('alma.routine.create', bad<{ name: string; scheduleType: string; schedule: string; prompt: string; enabled?: boolean }>(input)).catch((error: Error) => error.message)
  assert.equal(await refusal({ name: '  ', scheduleType: 'cron', schedule: '0 9 * * *', prompt: 'p' }), '例程名称不能为空')
  assert.equal(await refusal({ name: 'x'.repeat(121), scheduleType: 'cron', schedule: '0 9 * * *', prompt: 'p' }), '例程名称太长了（最多 120 个字符）')
  assert.equal(await refusal({ name: 'x', scheduleType: 'cron', schedule: '0 9 * * *', prompt: ' ' }), '例程提示词不能为空')
  assert.equal(await refusal({ name: 'x', scheduleType: 'cron', schedule: '0 9 * * *', prompt: 'p'.repeat(8001) }), '例程提示词太长了（最多 8000 个字符）')
  assert.equal(await refusal({ name: 'x', scheduleType: 'monthly', schedule: '0 9 * * *', prompt: 'p' }), '例程类型只能是 cron、every 或 at')
  assert.equal(await refusal({ name: 'x', scheduleType: 'cron', schedule: '0 9 * *', prompt: 'p' }), 'cron 时间至少要有 5 段，例如 0 9 * * *')
  assert.equal(await refusal({ name: 'x', scheduleType: 'every', schedule: '15 minutes', prompt: 'p' }), 'every 时间要写成 15m、2h 这样的间隔')
  assert.equal(await refusal({ name: 'x', scheduleType: 'at', schedule: 'tomorrow', prompt: 'p' }), 'at 时间要写成 30m、2h 这样的间隔或可读的时间')
  assert.equal(await refusal({ name: 'x', scheduleType: 'cron', schedule: '0 9 * * *', prompt: 'p', enabled: 'yes' }), '启用状态必须是布尔值')
  // None of those reached Alma.
  assert.equal(entry.calls.filter(call => call.method === 'POST' && call.path === '/api/cron/jobs').length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test("alma.routine.create passes Alma's own 400 text through", async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/cron\/jobs$/, () => ({ status: 400, body: { error: 'Invalid interval: 15 minutes' } })]
  ])
  assert.equal(
    await entry.worker.request('alma.routine.create', { name: 'x', scheduleType: 'every', schedule: '15m', prompt: 'p' }).catch((error: Error) => error.message),
    'Invalid interval: 15 minutes'
  )
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.routine.update sends only the changed fields and never writes a main-mode payload', async () => {
  const mainJob = { id: 'checkin', name: 'Check in', scheduleType: 'cron', schedule: '30 9,13,17,21 * * *', executionMode: 'main', enabled: true, payload: { systemEvent: 'personalCheckIn', threadId: 'secret-thread' } }
  const isolated = { id: 'digest', name: '摘要', scheduleType: 'cron', schedule: '0 9 * * *', executionMode: 'isolated', enabled: true, payload: { agentTurn: 'old prompt', timezone: 'Asia/Shanghai', timeoutSeconds: 600 } }
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/cron\/jobs\/checkin$/, () => ok(mainJob)],
    [/^PUT \/api\/cron\/jobs\/checkin$/, body => {
      assert.deepEqual(body, { name: 'Check in 2' })
      return ok({ ...mainJob, ...body })
    }],
    [/^GET \/api\/cron\/jobs\/digest$/, () => ok(isolated)],
    [/^PUT \/api\/cron\/jobs\/digest$/, body => {
      assert.deepEqual(body, { schedule: '0 10 * * *', payload: { agentTurn: 'new prompt' } })
      // Alma deep-merges payload: the untouched fields survive, which is why a prompt alone is safe.
      return ok({ ...isolated, ...body, payload: { ...isolated.payload, ...body.payload } })
    }]
  ])
  const renamed = await entry.worker.request('alma.routine.update', { id: 'checkin', name: 'Check in 2' })
  assert.equal(renamed.name, 'Check in 2')
  assert.equal(renamed.prompt, '')
  const updated = await entry.worker.request('alma.routine.update', { id: 'digest', schedule: '0 10 * * *', prompt: ' new prompt ' })
  assert.equal(updated.schedule, '0 10 * * *')
  assert.equal(updated.prompt, 'new prompt')
  // A main job's prompt is refused before any PUT; its other fields still save.
  const puts = () => entry.calls.filter(call => call.method === 'PUT').length
  const count = puts()
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'checkin', prompt: 'hijack' }).catch((error: Error) => error.message), 'Alma 自己管理的例程不能改提示词')
  assert.equal(puts(), count)
  // Nothing changed is a refusal, and a bad id is refused before any read.
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'digest' }).catch((error: Error) => error.message), '没有要保存的更改')
  assert.equal(await entry.worker.request('alma.routine.update', bad<{ id: string }>({ id: ' ' })).catch((error: Error) => error.message), '例行任务 ID 不能为空')
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'digest', name: '' }).catch((error: Error) => error.message), '例程名称不能为空')
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'digest', scheduleType: 'hourly' }).catch((error: Error) => error.message), '例程类型只能是 cron、every 或 at')
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'digest', schedule: '0 9 * *' }).catch((error: Error) => error.message), 'cron 时间至少要有 5 段，例如 0 9 * * *')
  assert.equal(await entry.worker.request('alma.routine.update', bad<{ id: string; enabled?: boolean }>({ id: 'digest', enabled: 'no' })).catch((error: Error) => error.message), '启用状态必须是布尔值')
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'digest', scheduleType: 'every', schedule: '15 minutes' }).catch((error: Error) => error.message), 'every 时间要写成 15m、2h 这样的间隔')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.routine.update names a missing job, a stopped service and a 400', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/cron\/jobs\/gone$/, () => ({ status: 404, body: { error: 'Job not found' } })],
    [/^GET \/api\/cron\/jobs\/down$/, () => ({ status: 503, body: { error: 'cron service not started' } })],
    [/^GET \/api\/cron\/jobs\/picky$/, () => ok({ id: 'picky', name: 'Picky', scheduleType: 'cron', schedule: '0 9 * * *', executionMode: 'isolated', payload: {} })],
    [/^PUT \/api\/cron\/jobs\/picky$/, () => ({ status: 400, body: { error: 'Invalid schedule' } })]
  ])
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'gone', name: 'x' }).catch((error: Error) => error.message), '例行任务不存在或已被删除')
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'down', name: 'x' }).catch((error: Error) => error.message), 'Alma 的例行任务服务没有启动')
  assert.equal(await entry.worker.request('alma.routine.update', { id: 'picky', schedule: '0 9 * * *' }).catch((error: Error) => error.message), 'Invalid schedule')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.routine.delete removes one job and treats Alma\'s removed:false as a missing job', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^DELETE \/api\/cron\/jobs\/digest$/, () => ok({ removed: true })],
    // Alma answers a missing job with 200 and removed:false, not a 404.
    [/^DELETE \/api\/cron\/jobs\/gone$/, () => ok({ removed: false })],
    [/^DELETE \/api\/cron\/jobs\/down$/, () => ({ status: 503, body: { error: 'cron service not started' } })]
  ])
  assert.deepEqual(await entry.worker.request('alma.routine.delete', { id: 'digest' }), { id: 'digest' })
  assert.equal(await entry.worker.request('alma.routine.delete', { id: 'gone' }).catch((error: Error) => error.message), '例行任务不存在或已被删除')
  assert.equal(await entry.worker.request('alma.routine.delete', { id: 'down' }).catch((error: Error) => error.message), 'Alma 的例行任务服务没有启动')
  assert.equal(await entry.worker.request('alma.routine.delete', bad<{ id: string }>({ id: '' })).catch((error: Error) => error.message), '例行任务 ID 不能为空')
  assert.deepEqual(entry.calls.filter(call => call.method === 'DELETE').map(call => call.path), ['/api/cron/jobs/digest', '/api/cron/jobs/gone', '/api/cron/jobs/down'])
  assert.deepEqual(entry.worker.refusals, [])
})

test('a routine write refreshes the catalog', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/cron\/jobs$/, () => ok([])],
    [/^POST \/api\/cron\/jobs$/, body => ok({ id: 'made', name: body.name, scheduleType: body.scheduleType, schedule: body.schedule, executionMode: 'isolated', payload: body.payload, enabled: true })],
    [/^GET \/api\/cron\/jobs\/made$/, () => ok({ id: 'made', name: 'Old', scheduleType: 'cron', schedule: '0 9 * * *', executionMode: 'isolated', payload: { agentTurn: 'p' }, enabled: true })],
    [/^PUT \/api\/cron\/jobs\/made$/, body => ok({ id: 'made', name: 'New', scheduleType: 'cron', schedule: '0 9 * * *', executionMode: 'isolated', payload: { agentTurn: 'p' }, enabled: true, ...body })],
    [/^DELETE \/api\/cron\/jobs\/made$/, () => ok({ removed: true })]
  ])
  const catalogReads = () => entry.calls.filter(call => call.method === 'GET' && call.path.startsWith('/api/workspaces?')).length
  const created = await entry.worker.request('alma.routine.create', { name: 'x', scheduleType: 'cron', schedule: '0 9 * * *', prompt: 'p' })
  await sleep(400)
  const afterCreate = catalogReads()
  assert.ok(afterCreate > 1, 'the create did not refresh the catalog')
  await entry.worker.request('alma.routine.update', { id: created.id, name: 'New' })
  await sleep(400)
  const afterUpdate = catalogReads()
  assert.ok(afterUpdate > afterCreate, 'the update did not refresh the catalog')
  await entry.worker.request('alma.routine.delete', { id: created.id })
  await sleep(400)
  assert.ok(catalogReads() > afterUpdate, 'the delete did not refresh the catalog')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.heartbeat reads the status, mapping exact booleans and every counter', async () => {
  let reply: unknown = {
    running: true,
    lastHeartbeat: 1796268011128,
    config: {
      enabled: false,
      intervalMinutes: 30,
      activeHoursStart: 8,
      activeHoursEnd: 23,
      groupPatrol: { enabled: true, cooldownMinutes: 30, quietMinutes: 5, maxGroupsPerTick: 3 }
    }
  }
  const entry = await mount([...catalogRoutes(), [/^GET \/api\/heartbeat\/status$/, () => ok(reply)]])
  assert.deepEqual(await entry.worker.request('alma.heartbeat', {}), {
    running: true, lastAt: 1796268011128, enabled: false,
    intervalMinutes: 30, activeHoursStart: 8, activeHoursEnd: 23,
    patrol: { enabled: true, cooldownMinutes: 30, quietMinutes: 5, maxGroupsPerTick: 3 }
  })
  assert.equal(entry.calls.filter(call => call.method === 'GET' && call.path === '/api/heartbeat/status').length, 1)
  // Only an exact `true` is a live service or an enabled heartbeat; a numeric string still counts.
  reply = {
    running: 'true',
    lastHeartbeat: null,
    config: { enabled: 1, intervalMinutes: '45', activeHoursStart: 9, activeHoursEnd: 21, groupPatrol: { enabled: false, cooldownMinutes: 10, quietMinutes: 2, maxGroupsPerTick: 4 } }
  }
  assert.deepEqual(await entry.worker.request('alma.heartbeat', {}), {
    running: false, lastAt: null, enabled: false,
    intervalMinutes: 45, activeHoursStart: 9, activeHoursEnd: 21,
    patrol: { enabled: false, cooldownMinutes: 10, quietMinutes: 2, maxGroupsPerTick: 4 }
  })
  // A missing config cannot be drawn; a missing groupPatrol reads as an off patrol with zero counters.
  reply = { running: true, config: { enabled: true, intervalMinutes: 30, activeHoursStart: 8, activeHoursEnd: 23 } }
  assert.deepEqual((await entry.worker.request('alma.heartbeat', {})).patrol, { enabled: false, cooldownMinutes: 0, quietMinutes: 0, maxGroupsPerTick: 0 })
  reply = { running: true }
  assert.equal(await entry.worker.request('alma.heartbeat', {}).catch((error: Error) => error.message), 'Alma 返回的心跳配置无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.heartbeat.set validates locally and sends only the supplied fields', async () => {
  const config = {
    enabled: false,
    intervalMinutes: 30,
    activeHoursStart: 8,
    activeHoursEnd: 23,
    groupPatrol: { enabled: true, cooldownMinutes: 30, quietMinutes: 5, maxGroupsPerTick: 3 }
  }
  const entry = await mount([
    ...catalogRoutes(),
    [/^PUT \/api\/heartbeat\/config$/, body => {
      Object.assign(config, body)
      return ok({ running: true, lastHeartbeat: 1796268011128, config: { ...config } })
    }]
  ])
  const saved = await entry.worker.request('alma.heartbeat.set', { intervalMinutes: 45 })
  const writes = () => entry.calls.filter(call => call.method === 'PUT' && call.path === '/api/heartbeat/config')
  assert.deepEqual(writes().map(call => call.body), [{ intervalMinutes: 45 }])
  assert.equal(saved.intervalMinutes, 45)
  assert.equal(saved.lastAt, 1796268011128)
  // Only the changed switch is sent, and groupPatrol never crosses even when it is in the read.
  const toggled = await entry.worker.request('alma.heartbeat.set', { enabled: true })
  assert.deepEqual(writes().at(-1)!.body, { enabled: true })
  assert.equal(toggled.enabled, true)
  assert.ok(!('groupPatrol' in (writes().at(-1)!.body as object)))
  const before = writes().length
  const refusal = (input: Record<string, unknown>) => entry.worker.request('alma.heartbeat.set', bad<{ enabled?: boolean; intervalMinutes?: number; activeHoursStart?: number; activeHoursEnd?: number }>(input)).catch((error: Error) => error.message)
  assert.equal(await refusal({ enabled: 'yes' }), '心跳开关必须是布尔值')
  assert.equal(await refusal({ intervalMinutes: 0 }), '心跳间隔需要在 1 到 1440 分钟之间')
  assert.equal(await refusal({ intervalMinutes: 1441 }), '心跳间隔需要在 1 到 1440 分钟之间')
  assert.equal(await refusal({ intervalMinutes: 1.5 }), '心跳间隔必须是整分钟')
  assert.equal(await refusal({ activeHoursStart: -1 }), '生效小时需要在 0 到 23 之间')
  assert.equal(await refusal({ activeHoursEnd: 24 }), '生效小时需要在 0 到 23 之间')
  assert.equal(await refusal({}), '没有要保存的心跳设置')
  // None of those reached Alma.
  assert.equal(writes().length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.connections maps all nine integrations in order and keeps paths, ids and secrets out', async () => {
  const reply: Record<string, unknown> = {
    github: { isInstalled: true, isAuthenticated: true, username: 'u'.repeat(200), token: 'SECRET_github_token' },
    feishu: { running: true, startedAt: '2026-12-03T00:00:00.000Z', lastEventTime: '2026-12-03T00:01:00.000Z', logFile: '/tmp/SECRET_feishu.log', bridgeLogFile: '/tmp/SECRET_bridge.log' },
    telegram: { channels: [{ id: 'SECRET_channel_id', title: 'SECRET_channel' }] },
    discord: { servers: [{ id: 'SECRET_server_id', name: 'SECRET_server' }] },
    email: [{ id: 'SECRET_account_id', address: 'SECRET@example.com' }],
    cloudSync: { enabled: true, syncDir: '/tmp/SECRET_sync', lastSnapshotAt: '2026-12-03T00:00:00.000Z' },
    claude: { authenticated: true, tokenValid: true, token: 'SECRET_claude_token' },
    copilot: { authenticated: true, accounts: [{ id: 'SECRET_copilot_account', login: 'SECRET_login' }] },
    computers: { computers: [{ id: 'SECRET_computer_id', name: 'SECRET_computer' }] }
  }
  let refuseGithub = false
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/github\/status$/, () => {
      if (refuseGithub) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      return ok(reply.github)
    }],
    [/^GET \/api\/feishu\/status$/, () => ok(reply.feishu)],
    [/^GET \/api\/channels\/telegram$/, () => ok(reply.telegram)],
    [/^GET \/api\/discord\/servers$/, () => ok(reply.discord)],
    [/^GET \/api\/email\/accounts$/, () => ok(reply.email)],
    [/^GET \/api\/cloud-sync\/state$/, () => ok(reply.cloudSync)],
    [/^GET \/api\/claude-subscription\/status$/, () => ok(reply.claude)],
    [/^GET \/api\/copilot\/accounts$/, () => ok(reply.copilot)],
    [/^GET \/api\/herdr\/computers$/, () => ok(reply.computers)]
  ])
  const first = await entry.worker.request('alma.connections', {})
  assert.deepEqual(first.items, [
    { key: 'github', label: 'GitHub', available: true, ok: true, state: '已连接', detail: 'u'.repeat(120), count: null },
    { key: 'feishu', label: '飞书', available: true, ok: true, state: '运行中', detail: '已启动', count: null },
    { key: 'telegram', label: 'Telegram', available: true, ok: true, state: '已配置', detail: '1 个频道', count: 1 },
    { key: 'discord', label: 'Discord', available: true, ok: true, state: '已连接', detail: '1 个服务器', count: 1 },
    { key: 'email', label: '邮件', available: true, ok: true, state: '已配置', detail: '1 个账号', count: 1 },
    { key: 'cloudSync', label: '云同步', available: true, ok: true, state: '已启用', detail: '最近快照', count: null },
    { key: 'claude', label: 'Claude 订阅', available: true, ok: true, state: '已登录', detail: '令牌有效', count: null },
    { key: 'copilot', label: 'Copilot', available: true, ok: true, state: '已登录', detail: '1 个账号', count: 1 },
    { key: 'computers', label: '远程电脑', available: true, ok: true, state: '已配对', detail: '1 台', count: 1 }
  ])
  // Every surface is read exactly once, in one fan-out.
  for (const path of [
    '/api/github/status', '/api/feishu/status', '/api/channels/telegram', '/api/discord/servers',
    '/api/email/accounts', '/api/cloud-sync/state', '/api/claude-subscription/status',
    '/api/copilot/accounts', '/api/herdr/computers'
  ]) assert.equal(entry.calls.filter(call => call.method === 'GET' && call.path === path).length, 1)
  // An empty list is still an available row with a zero count, never a failure.
  reply.telegram = { channels: [] }
  reply.discord = { servers: [] }
  reply.email = []
  reply.copilot = { authenticated: false, accounts: [] }
  reply.computers = { computers: [] }
  const empty = await entry.worker.request('alma.connections', {})
  const emptyByKey = Object.fromEntries(empty.items.map(item => [item.key, item]))
  for (const key of ['telegram', 'discord', 'email', 'copilot', 'computers']) {
    assert.equal(emptyByKey[key].available, true)
    assert.equal(emptyByKey[key].ok, false)
    assert.equal(emptyByKey[key].count, 0)
  }
  assert.equal(emptyByKey.telegram.state, '未配置')
  assert.equal(emptyByKey.telegram.detail, '0 个频道')
  assert.equal(emptyByKey.discord.state, '未连接')
  assert.equal(emptyByKey.discord.detail, '0 个服务器')
  assert.equal(emptyByKey.email.state, '未配置')
  assert.equal(emptyByKey.email.detail, '0 个账号')
  assert.equal(emptyByKey.copilot.state, '未登录')
  assert.equal(emptyByKey.computers.state, '未配对')
  assert.equal(emptyByKey.computers.detail, '0 台')
  // A failed endpoint keeps its row and Alma's own message; the other eight still answer.
  refuseGithub = true
  const failed = await entry.worker.request('alma.connections', {})
  assert.equal(failed.items.length, 9)
  assert.deepEqual(failed.items[0], {
    key: 'github', label: 'GitHub', available: false, ok: null, state: '不可用',
    detail: '无法连接 Alma（http://alma.test），请确认 Alma 正在运行', count: null
  })
  assert.equal(failed.items[1].available, true)
  // No path, token, account id or e-mail address crossed in any of the three reads.
  const wire = JSON.stringify([first, empty, failed])
  for (const forbidden of ['SECRET', 'syncDir', 'logFile', 'bridgeLogFile', '@example.com', 'tokenValid', 'token']) {
    assert.ok(!wire.includes(forbidden), `the panel read leaked ${forbidden}`)
  }
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.connections answers nine unavailable rows when every service refuses', async () => {
  const refused = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }
  const entry = await mount([...catalogRoutes(), [/^GET \/api\//, refused]])
  const result = await entry.worker.request('alma.connections', {})
  assert.equal(result.items.length, 9)
  assert.deepEqual(result.items.map(item => [item.key, item.available, item.ok, item.state]), [
    ['github', false, null, '不可用'],
    ['feishu', false, null, '不可用'],
    ['telegram', false, null, '不可用'],
    ['discord', false, null, '不可用'],
    ['email', false, null, '不可用'],
    ['cloudSync', false, null, '不可用'],
    ['claude', false, null, '不可用'],
    ['copilot', false, null, '不可用'],
    ['computers', false, null, '不可用']
  ])
  assert.ok(result.items.every(item => item.detail === '无法连接 Alma（http://alma.test），请确认 Alma 正在运行'))
  assert.ok(result.items.every(item => item.count === null))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.extensions projects plugins and prompt apps and keeps bodies, paths, settings and config out', async () => {
  // The live shape GET /api/plugins answers: one row per loaded plugin, including everything the
  // panel must not draw (manifest, source path, install URL, settings and permissions).
  const plugins = [
    {
      id: 'plugin-a', name: 'Orca Bridge', version: '1.2.3', description: 'Bridges Orca and Alma',
      author: { name: 'SECRET_author', url: 'https://SECRET_author.example' },
      icon: 'https://SECRET_icon.example/i.png', type: 'ui', source: 'local',
      sourcePath: '/Users/SECRET/plugins/bridge', installUrl: 'https://SECRET_install.example',
      manifest: { main: 'index.js', secret: 'SECRET_manifest' }, status: 'enabled', enabled: true,
      permissions: [{ pluginId: 'plugin-a', permission: 'fs:read', status: 'granted', grantedAt: '2026-12-03T00:00:00Z' }],
      settings: { token: 'SECRET_SETTING' }, installedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z'
    },
    // Only `status` names the state; an empty description and version stay empty.
    { id: 'plugin-b', name: '主题', status: 'disabled', enabled: false, settings: { secret: 'SECRET_SETTING_2' } },
    // Only a name: it becomes the id too. A row with no id and no name, and a non-object, are dropped.
    { name: '只有名字', version: '0.1.0', enabled: true },
    // An explicit boolean wins over the status word beside it.
    { id: 'plugin-c', name: '显式关闭', status: 'enabled', enabled: false },
    { description: 'no name at all' },
    'not an object',
    null
  ]
  // The live shape GET /api/prompt-apps answers: the whole drizzle row, template and placeholders included.
  const promptApps = [
    {
      id: 'pa-1', name: '周报', description: '生成周报', icon: 'https://SECRET_pa_icon.example/i.png',
      promptTemplate: 'SECRET_TEMPLATE', placeholders: [{ name: 'topic', default: 'SECRET_DEFAULT' }],
      model: 'SECRET_MODEL', tools: ['SECRET_TOOL'], reasoningEffort: 'high', expectsImageResult: false,
      isIncognito: false, enabled: true, shortcut: 'SECRET_SHORTCUT', windowWidth: 800, windowHeight: 600,
      fontSize: 14, sortOrder: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z'
    },
    { id: 'pa-2', name: '禁用应用', enabled: false, promptTemplate: 'SECRET_TEMPLATE_2' },
    { id: '  ', name: '   ' }
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/plugins$/, () => ok(plugins)],
    [/^GET \/api\/prompt-apps$/, () => ok(promptApps)]
  ])
  const result = await entry.worker.request('alma.extensions', {}) as any
  assert.deepEqual(entry.calls.filter(call => call.method === 'GET' && (call.path === '/api/plugins' || call.path === '/api/prompt-apps')).map(call => call.path), ['/api/plugins', '/api/prompt-apps'])
  assert.deepEqual(result, {
    plugins: {
      available: true, error: '', items: [
        { id: 'plugin-a', name: 'Orca Bridge', description: 'Bridges Orca and Alma', version: '1.2.3', enabled: true },
        { id: 'plugin-b', name: '主题', description: '', version: '', enabled: false },
        { id: '只有名字', name: '只有名字', description: '', version: '0.1.0', enabled: true },
        { id: 'plugin-c', name: '显式关闭', description: '', version: '', enabled: false }
      ]
    },
    promptApps: {
      available: true, error: '', items: [
        { id: 'pa-1', name: '周报', description: '生成周报', enabled: true },
        { id: 'pa-2', name: '禁用应用', description: '', enabled: false }
      ]
    }
  })
  // No prompt body, placeholder/default, path, setting, permission, URL, manifest or model config crossed.
  const wire = JSON.stringify(result)
  for (const forbidden of ['SECRET', 'promptTemplate', 'placeholders', 'manifest', 'sourcePath', 'settings', 'permissions', 'installUrl', 'https://']) {
    assert.ok(!wire.includes(forbidden), `the panel read leaked ${forbidden}`)
  }
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.extensions keeps a failing source unavailable while the other answers, bounds rows, and treats a non-array as unreadable', async () => {
  let pluginReply: Route | (() => Route) = () => ok([])
  let promptReply: Route | (() => Route) = () => ok([])
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/plugins$/, () => typeof pluginReply === 'function' ? pluginReply() : pluginReply],
    [/^GET \/api\/prompt-apps$/, () => typeof promptReply === 'function' ? promptReply() : promptReply]
  ])
  // Empty arrays are both sources available and empty, never a failure.
  assert.deepEqual(await entry.worker.request('alma.extensions', {}), {
    plugins: { available: true, error: '', items: [] },
    promptApps: { available: true, error: '', items: [] }
  })
  // A refused plugins read leaves prompt apps usable and names only the failed source, with a short
  // generic message rather than the connection or URL Alma's error carried.
  pluginReply = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }
  promptReply = () => ok([{ id: 'pa-1', name: '周报', description: '', enabled: true }])
  const partial = await entry.worker.request('alma.extensions', {}) as any
  assert.equal(partial.plugins.available, false)
  assert.equal(partial.plugins.error, '无法读取插件列表')
  assert.ok(!JSON.stringify(partial.plugins).includes('http://alma.test'))
  assert.deepEqual(partial.plugins.items, [])
  assert.equal(partial.promptApps.available, true)
  assert.deepEqual(partial.promptApps.items, [{ id: 'pa-1', name: '周报', description: '', enabled: true }])
  // The other direction: a raw Alma error (here with a path) does not reach the panel or hide plugins.
  pluginReply = () => ok([{ id: 'plugin-a', name: 'Bridge', version: '1.0.0', enabled: true }])
  promptReply = () => ({ status: 500, body: { error: 'SECRET-PATH /tmp/secret prompt store is unavailable' } })
  const partialOther = await entry.worker.request('alma.extensions', {}) as any
  assert.equal(partialOther.plugins.available, true)
  assert.equal(partialOther.promptApps.available, false)
  assert.equal(partialOther.promptApps.error, '无法读取提示词应用列表')
  assert.ok(!JSON.stringify(partialOther).includes('SECRET'))
  // A reply that is not a bare array is unreadable for its own source, not an empty list.
  pluginReply = () => ok({ plugins: [] })
  promptReply = () => ok({ promptApps: [] })
  const malformed = await entry.worker.request('alma.extensions', {}) as any
  assert.equal(malformed.plugins.available, false)
  assert.equal(malformed.plugins.error, 'Alma 返回的插件列表无法读取')
  assert.equal(malformed.promptApps.available, false)
  assert.equal(malformed.promptApps.error, 'Alma 返回的提示词应用列表无法读取')
  // Both rows and every field are bounded.
  pluginReply = () => ok(Array.from({ length: 150 }, (_, index) => ({
    id: `p${index}`.padEnd(200, 'i'), name: 'n'.repeat(300), description: 'd'.repeat(600), version: 'v'.repeat(100), enabled: true
  })))
  promptReply = () => ok(Array.from({ length: 150 }, (_, index) => ({ id: `a${index}`, name: 'n'.repeat(300), description: 'd'.repeat(600), enabled: true })))
  const bounded = await entry.worker.request('alma.extensions', {}) as any
  assert.equal(bounded.plugins.items.length, 100)
  assert.equal(bounded.promptApps.items.length, 100)
  assert.equal(bounded.plugins.items[0].id.length, 120)
  assert.equal(bounded.plugins.items[0].name.length, 200)
  assert.equal(bounded.plugins.items[0].description.length, 400)
  assert.equal(bounded.plugins.items[0].version.length, 40)
  assert.equal(bounded.promptApps.items[0].name.length, 200)
  assert.equal(bounded.promptApps.items[0].description.length, 400)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.boards maps counts, drops nameless rows and sorts by name then id', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/boards$/, () => ok({
      boards: [
        { id: 'b2', name: 'Beta', parallel: '3', follow: 1, agent: 'claude', workspace: 'w1', updatedAt: '2026-12-02T09:00:00Z', counts: { todo: '2', doing: -1, review: 1.9, done: null, needsYou: 'x' } },
        { id: 'b1', name: 'Alpha', parallel: -2, follow: true, counts: { todo: 0, doing: 4, review: 0, done: 3, needsYou: 1 } },
        { id: 'b3', name: 'Alpha' },
        { id: '', name: 'No id' },
        { id: 'b4', name: '   ' },
        'nonsense'
      ]
    })]
  ])
  const data = await entry.worker.request('alma.boards', {})
  // By name, then by id; a row without an id or a name is dropped.
  assert.deepEqual(data.boards.map(board => board.id), ['b1', 'b3', 'b2'])
  assert.deepEqual(data.boards[2], {
    id: 'b2', name: 'Beta', parallel: 3, follow: false, agent: 'claude', workspace: 'w1',
    updatedAt: '2026-12-02T09:00:00Z', counts: { todo: 2, doing: 0, review: 1, done: 0, needsYou: 0 }
  })
  // Missing fields are explicit null/zero/false: nothing reaches the frame as undefined.
  assert.deepEqual(data.boards[1], {
    id: 'b3', name: 'Alpha', parallel: 0, follow: false, agent: null, workspace: null, updatedAt: null,
    counts: { todo: 0, doing: 0, review: 0, done: 0, needsYou: 0 }
  })
  assert.equal(data.boards[0].follow, true)
  for (const board of data.boards) assert.ok(Object.values(board).every(value => value !== undefined))
  assert.ok(!JSON.stringify(data).includes('undefined'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.cards maps columns, chat and needs-you, dropping malformed cards', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/boards\/b1$/, () => ok({
      board: { id: 'b1', name: 'Alpha', counts: { todo: 1, doing: 1, review: 1, done: 1, needsYou: 1 } },
      cards: [
        { id: 'c1', title: ' 修复登录 ', body: '第一行\n第二行', column: 'review', order: '2', agent: 'claude', needsYou: true, error: ' 打包失败 ', chat: { paneId: 'p1', workspaceId: 'w1', workspace: 'Smoke', agent: 'claude', status: 'blocked', title: '修复登录' } },
        { id: 'c2', title: '无会话', column: 'weird', order: -3 },
        { id: 'c3', title: '完成中', column: 'done', chat: { paneId: 'p3', agent: 'claude', status: ' ' } },
        { id: 'c4', title: '空会话', column: 'doing', chat: { paneId: '  ', status: 'blocked' } },
        { id: '', title: '没有 id' },
        { id: 'c5', title: '   ' },
        'nonsense'
      ]
    })]
  ])
  const cards = await entry.worker.request('alma.board.cards', { boardId: 'b1' })
  assert.deepEqual(cards.map(card => card.id), ['c1', 'c2', 'c3', 'c4'])
  assert.deepEqual(cards[0], {
    id: 'c1', title: '修复登录', body: '第一行\n第二行', column: 'review', order: 2, agent: 'claude',
    needsYou: true, error: '打包失败', chat: { paneId: 'p1', agent: 'claude', status: 'blocked', title: '修复登录' }
  })
  // An unknown column falls back to the first, and a card without chat or needs-you reads as neither.
  assert.deepEqual(cards[1], {
    id: 'c2', title: '无会话', body: '', column: 'todo', order: 0, agent: null,
    needsYou: false, error: null, chat: null
  })
  // A missing status is `unknown`; a chat without a pane is no chat at all.
  assert.equal(cards[2].chat?.status, 'unknown')
  assert.equal(cards[2].chat?.title, null)
  assert.equal(cards[2].needsYou, false)
  assert.equal(cards[3].chat, null)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.cards names a missing board and refuses an empty id', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/boards\/gone$/, () => ({ status: 404, body: { error: 'Board not found' } })]
  ])
  assert.equal(await entry.worker.request('alma.board.cards', { boardId: 'gone' }).catch((error: Error) => error.message), '看板不存在或已被删除')
  assert.equal(await entry.worker.request('alma.board.cards', bad<{ boardId: string }>({ boardId: '' })).catch((error: Error) => error.message), '看板 ID 不能为空')
  assert.equal(await entry.worker.request('alma.board.cards', bad<{ boardId: string }>({ boardId: '  ' })).catch((error: Error) => error.message), '看板 ID 不能为空')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.move changes only the column and maps the card Alma returns', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^PATCH \/api\/boards\/cards\/c1$/, body => {
      seen = body
      return ok({ card: { id: 'c1', title: '修复登录', body: '复现并修复', column: 'review', order: 0, agent: 'claude', needsYou: false, error: null, chat: { paneId: 'p1', agent: 'claude', status: 'done', title: '修复登录' } } })
    }]
  ])
  const moved = await entry.worker.request('alma.board.move', { cardId: '  c1 ', column: 'review' })
  assert.deepEqual(seen, { column: 'review' })
  assert.equal(moved.column, 'review')
  assert.deepEqual(moved.chat, { paneId: 'p1', agent: 'claude', status: 'done', title: '修复登录' })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.move names a missing card or column, an unknown column and an unreadable card', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.move', { cardId: ' ', column: 'todo' }).catch((error: Error) => error.message), '卡片 ID 不能为空')
  assert.equal(await entry.worker.request('alma.board.move', { cardId: 'c1', column: ' ' }).catch((error: Error) => error.message), '看板列 不能为空')
  assert.equal(await entry.worker.request('alma.board.move', { cardId: 'c1', column: 'later' }).catch((error: Error) => error.message), '看板列只能是 todo、doing、review 或 done')

  const gone = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/cards\/gone$/, () => ({ status: 404, body: { error: 'Card not found' } })]])
  assert.equal(await gone.worker.request('alma.board.move', { cardId: 'gone', column: 'todo' }).catch((error: Error) => error.message), '卡片不存在或已被删除')

  const silent = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/cards\/c1$/, () => ok({ card: { id: 'c1' } })]])
  assert.equal(await silent.worker.request('alma.board.move', { cardId: 'c1', column: 'todo' }).catch((error: Error) => error.message), 'Alma 返回的看板卡片无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.run starts a card and keeps both the card and Alma\'s start error', async () => {
  let calls = 0
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/boards\/cards\/c1\/run$/, () => {
      calls += 1
      return ok({
        card: { id: 'c1', title: '修复登录', column: 'doing', order: 0, agent: 'claude', needsYou: false, chat: { paneId: 'p1', agent: 'claude', status: 'starting', title: '修复登录' } }
      })
    }]
  ])
  const started = await entry.worker.request('alma.board.run', { cardId: 'c1' })
  assert.equal(calls, 1)
  assert.equal(started.card.column, 'doing')
  assert.equal(started.error, null)
  assert.equal(started.card.chat?.status, 'starting')

  // Alma answers with the card and the reason its chat could not start.
  const refused = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/boards\/cards\/c2\/run$/, () => ok({ card: { id: 'c2', title: '写文档', column: 'todo' }, error: ' 没有可用的终端工作区 ' })]
  ])
  const answer = await refused.worker.request('alma.board.run', { cardId: 'c2' })
  assert.equal(answer.error, '没有可用的终端工作区')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.run names a missing card, an unknown one, a top-level error and an unreadable answer', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.run', { cardId: '  ' }).catch((error: Error) => error.message), '卡片 ID 不能为空')

  const gone = await mount([...catalogRoutes(), [/^POST \/api\/boards\/cards\/gone\/run$/, () => ({ status: 404, body: { error: 'Card not found' } })]])
  assert.equal(await gone.worker.request('alma.board.run', { cardId: 'gone' }).catch((error: Error) => error.message), '卡片不存在或已被删除')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/boards\/cards\/c1\/run$/, () => ok({ error: { code: 'herdr_unavailable', message: 'herdr is not running' } })]])
  assert.equal(await offline.worker.request('alma.board.run', { cardId: 'c1' }).catch((error: Error) => error.message), 'herdr is not running')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/boards\/cards\/c1\/run$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.run', { cardId: 'c1' }).catch((error: Error) => error.message), 'Alma 返回的看板卡片无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.add puts a trimmed card in To do and maps what Alma returns', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/boards\/b1\/cards$/, body => {
      seen = body
      return ok({ card: { id: 'c9', title: '补测试', body: '覆盖边界', column: 'todo', order: 4, agent: null, needsYou: false, error: null, chat: null } })
    }]
  ])
  const card = await entry.worker.request('alma.board.add', { boardId: ' b1 ', title: '  补测试 ', body: '  覆盖边界  ' })
  assert.deepEqual(seen, { title: '补测试', body: '覆盖边界', column: 'todo' })
  assert.deepEqual(card, { id: 'c9', title: '补测试', body: '覆盖边界', column: 'todo', order: 4, agent: null, needsYou: false, error: null, chat: null })

  // An empty body is dropped rather than sent, and the card still lands in To do.
  const bare = await mount([...catalogRoutes(), [/^POST \/api\/boards\/b1\/cards$/, body => { seen = body; return ok({ card: { id: 'c10', title: '只写标题', column: 'todo' } }) }]])
  await bare.worker.request('alma.board.add', { boardId: 'b1', title: '只写标题', body: '   ' })
  assert.deepEqual(seen, { title: '只写标题', column: 'todo' })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.add names a missing board or title, long fields, a deleted board and an unreadable card', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.add', { boardId: ' ', title: 'x' }).catch((error: Error) => error.message), '看板 ID 不能为空')
  assert.equal(await entry.worker.request('alma.board.add', { boardId: 'b1', title: '  ' }).catch((error: Error) => error.message), '卡片标题 不能为空')
  assert.equal(await entry.worker.request('alma.board.add', { boardId: 'b1', title: 'x'.repeat(201) }).catch((error: Error) => error.message), '卡片标题太长了')
  assert.equal(await entry.worker.request('alma.board.add', { boardId: 'b1', title: 'x', body: 'y'.repeat(20001) }).catch((error: Error) => error.message), '卡片内容太长了')

  const gone = await mount([...catalogRoutes(), [/^POST \/api\/boards\/gone\/cards$/, () => ({ status: 404, body: { error: 'Board not found' } })]])
  assert.equal(await gone.worker.request('alma.board.add', { boardId: 'gone', title: 'x' }).catch((error: Error) => error.message), '看板不存在或已被删除')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/boards\/b1\/cards$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.add', { boardId: 'b1', title: 'x' }).catch((error: Error) => error.message), 'Alma 返回的看板卡片无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.send hands trimmed work to a card and keeps the card and Alma\'s start error', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/boards\/cards\/c1\/send$/, body => {
      seen = body
      return ok({ card: { id: 'c1', title: '修复登录', body: '复现并修复', column: 'doing', order: 0, agent: 'claude', needsYou: false, error: null, chat: { paneId: 'p1', agent: 'claude', status: 'working', title: '修复登录' } } })
    }]
  ])
  const sent = await entry.worker.request('alma.board.send', { cardId: '  c1 ', text: '  补一个回归测试  ' })
  assert.deepEqual(seen, { text: '补一个回归测试' })
  assert.equal(sent.card.column, 'doing')
  assert.equal(sent.error, null)
  assert.deepEqual(sent.card.chat, { paneId: 'p1', agent: 'claude', status: 'working', title: '修复登录' })

  // A card whose chat is gone is appended to and started; Alma's start failure comes back as `error`.
  const refused = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/boards\/cards\/c2\/send$/, () => ok({ card: { id: 'c2', title: '写文档', column: 'todo' }, error: ' 没有可用的终端工作区 ' })]
  ])
  const answer = await refused.worker.request('alma.board.send', { cardId: 'c2', text: '继续' })
  assert.equal(answer.error, '没有可用的终端工作区')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.send names a missing card or text, long work, a deleted card, offline herdr and an unreadable answer', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.send', { cardId: '  ', text: 'x' }).catch((error: Error) => error.message), '卡片 ID 不能为空')
  assert.equal(await entry.worker.request('alma.board.send', { cardId: 'c1', text: '   ' }).catch((error: Error) => error.message), '要发送的内容 不能为空')
  assert.equal(await entry.worker.request('alma.board.send', { cardId: 'c1', text: 'x'.repeat(20001) }).catch((error: Error) => error.message), '要发送的内容太长了')

  const gone = await mount([...catalogRoutes(), [/^POST \/api\/boards\/cards\/gone\/send$/, () => ({ status: 404, body: { error: 'Card not found' } })]])
  assert.equal(await gone.worker.request('alma.board.send', { cardId: 'gone', text: 'x' }).catch((error: Error) => error.message), '卡片不存在或已被删除')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/boards\/cards\/c1\/send$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.board.send', { cardId: 'c1', text: 'x' }).catch((error: Error) => error.message), 'Herdr 离线，无法把任务交给这张卡片')

  const refused = await mount([...catalogRoutes(), [/^POST \/api\/boards\/cards\/c1\/send$/, () => ok({ error: { code: 'bad_request', message: 'no live chat' } })]])
  assert.equal(await refused.worker.request('alma.board.send', { cardId: 'c1', text: 'x' }).catch((error: Error) => error.message), 'no live chat')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/boards\/cards\/c1\/send$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.send', { cardId: 'c1', text: 'x' }).catch((error: Error) => error.message), 'Alma 返回的看板卡片无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.remove deletes a trimmed card id and reports what it removed', async () => {
  let seen = ''
  const entry = await mount([
    ...catalogRoutes(),
    [/^DELETE \/api\/boards\/cards\/c1$/, () => { seen = 'c1'; return ok({ ok: true }) }]
  ])
  assert.deepEqual(await entry.worker.request('alma.board.remove', { cardId: '  c1 ' }), { cardId: 'c1' })
  assert.equal(seen, 'c1')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.remove names a missing card, a deleted one, Alma\'s refusal and an unreadable answer', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.remove', { cardId: '  ' }).catch((error: Error) => error.message), '卡片 ID 不能为空')

  const gone = await mount([...catalogRoutes(), [/^DELETE \/api\/boards\/cards\/gone$/, () => ({ status: 404, body: { error: 'Card not found' } })]])
  assert.equal(await gone.worker.request('alma.board.remove', { cardId: 'gone' }).catch((error: Error) => error.message), '卡片不存在或已被删除')

  const refused = await mount([...catalogRoutes(), [/^DELETE \/api\/boards\/cards\/c1$/, () => ok({ error: { code: 'bad_request', message: 'the card is running' } })]])
  assert.equal(await refused.worker.request('alma.board.remove', { cardId: 'c1' }).catch((error: Error) => error.message), 'the card is running')

  const silent = await mount([...catalogRoutes(), [/^DELETE \/api\/boards\/cards\/c1$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.remove', { cardId: 'c1' }).catch((error: Error) => error.message), 'Alma 返回的删除结果无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.edit sends only the changed fields and maps the card Alma returns', async () => {
  const bodies: any[] = []
  const entry = await mount([
    ...catalogRoutes(),
    [/^PATCH \/api\/boards\/cards\/c1$/, body => {
      bodies.push(body)
      return ok({
        card: {
          id: 'c1',
          title: body.title ?? '修复登录',
          body: body.body ?? '复现并修复',
          column: 'review',
          order: 2,
          agent: 'claude',
          needsYou: true,
          error: null,
          chat: { paneId: 'p1', agent: 'claude', status: 'blocked', title: body.title ?? '修复登录' }
        }
      })
    }]
  ])
  const titleOnly = await entry.worker.request('alma.board.edit', { cardId: '  c1 ', title: '  新的标题  ' })
  // Only the title is on the wire: no column, index, workspace, cwd, agent or attach field.
  assert.deepEqual(bodies[0], { title: '新的标题' })
  assert.deepEqual(Object.keys(bodies[0]), ['title'])
  assert.deepEqual(titleOnly, {
    id: 'c1', title: '新的标题', body: '复现并修复', column: 'review', order: 2, agent: 'claude',
    needsYou: true, error: null, chat: { paneId: 'p1', agent: 'claude', status: 'blocked', title: '新的标题' }
  })

  const bodyOnly = await entry.worker.request('alma.board.edit', { cardId: 'c1', body: '  新的内容  ' })
  assert.deepEqual(bodies[1], { body: '新的内容' })
  assert.equal(bodyOnly.title, '修复登录')
  assert.equal(bodyOnly.body, '新的内容')

  await entry.worker.request('alma.board.edit', { cardId: 'c1', title: ' 两处 ', body: ' 都改 ' })
  assert.deepEqual(bodies[2], { title: '两处', body: '都改' })
  assert.ok(!('column' in bodies[2]))
  assert.ok(!('agent' in bodies[2]))

  // An empty body is a real change: it clears the card's body.
  const cleared = await entry.worker.request('alma.board.edit', { cardId: 'c1', body: '   ' })
  assert.deepEqual(bodies[3], { body: '' })
  assert.equal(cleared.body, '')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.edit refuses an empty or long edit and names a missing card, Alma\'s 400, a refusal and an unreadable answer', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.edit', { cardId: '  ', title: 'x' }).catch((error: Error) => error.message), '卡片 ID 不能为空')
  assert.equal(await entry.worker.request('alma.board.edit', { cardId: 'c1' }).catch((error: Error) => error.message), '没有要保存的更改')
  assert.equal(await entry.worker.request('alma.board.edit', { cardId: 'c1', title: '   ' }).catch((error: Error) => error.message), '卡片标题不能为空')
  assert.equal(await entry.worker.request('alma.board.edit', { cardId: 'c1', title: 'x'.repeat(201) }).catch((error: Error) => error.message), '卡片标题太长了')
  assert.equal(await entry.worker.request('alma.board.edit', { cardId: 'c1', body: 'y'.repeat(20001) }).catch((error: Error) => error.message), '卡片内容太长了')
  assert.equal(await entry.worker.request('alma.board.edit', bad<{ cardId: string; title?: string }>({ cardId: 'c1', title: 7 })).catch((error: Error) => error.message), '卡片标题必须是文本')
  assert.equal(await entry.worker.request('alma.board.edit', bad<{ cardId: string; body?: string }>({ cardId: 'c1', body: 7 })).catch((error: Error) => error.message), '卡片内容必须是文本')

  const gone = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/cards\/gone$/, () => ({ status: 404, body: { error: 'Card not found' } })]])
  assert.equal(await gone.worker.request('alma.board.edit', { cardId: 'gone', title: 'x' }).catch((error: Error) => error.message), '卡片不存在或已被删除')

  // Alma's 400 keeps its own explanation; a bare 400 gets a Chinese one.
  const invalid = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/cards\/c1$/, () => ({ status: 400, body: { error: 'title too long' } })]])
  assert.equal(await invalid.worker.request('alma.board.edit', { cardId: 'c1', title: 'x' }).catch((error: Error) => error.message), 'title too long')
  const bare = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/cards\/c1$/, () => ({ status: 400, body: {} })]])
  assert.equal(await bare.worker.request('alma.board.edit', { cardId: 'c1', title: 'x' }).catch((error: Error) => error.message), 'Alma 认为这个更改无效')

  // A 200 with an error object is Alma refusing the edit; one without a card cannot be shown.
  const refused = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/cards\/c1$/, () => ok({ error: { code: 'bad_request', message: ' the card is running ' } })]])
  assert.equal(await refused.worker.request('alma.board.edit', { cardId: 'c1', title: 'x' }).catch((error: Error) => error.message), 'the card is running')

  const silent = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/cards\/c1$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.edit', { cardId: 'c1', title: 'x' }).catch((error: Error) => error.message), 'Alma 返回的看板卡片无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.create sends a trimmed name with the project folder and parallel 0', async () => {
  const bodies: any[] = []
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/boards$/, body => {
      bodies.push(body)
      return ok({ board: { id: 'b9', name: '新看板', parallel: 0, follow: false, agent: 'claude', workspace: 'w1', updatedAt: '2026-12-03T00:00:00Z', counts: { todo: 0, doing: 0, review: 0, done: 0, needsYou: 0 } } }, 201)
    }]
  ])
  const board = await entry.worker.request('alma.board.create', { name: '  新看板  ', cwd: '  /tmp/project  ' })
  assert.deepEqual(bodies, [{ name: '新看板', parallel: 0, cwd: '/tmp/project' }])
  assert.deepEqual(board, {
    id: 'b9', name: '新看板', parallel: 0, follow: false, agent: 'claude', workspace: 'w1', updatedAt: '2026-12-03T00:00:00Z',
    counts: { todo: 0, doing: 0, review: 0, done: 0, needsYou: 0 }
  })

  // Without a folder the body carries no cwd at all, and Alma still gets parallel 0.
  const bare = await mount([...catalogRoutes(), [/^POST \/api\/boards$/, body => { bodies.push(body); return ok({ board: { id: 'b10', name: '无目录' } }) }]])
  const noFolder = await bare.worker.request('alma.board.create', { name: '无目录' })
  assert.deepEqual(bodies[1], { name: '无目录', parallel: 0 })
  assert.equal(noFolder.parallel, 0)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.create names a bad name, a duplicate, Alma\'s 400 and an unreadable board', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.create', { name: '  ' }).catch((error: Error) => error.message), '看板名称不能为空')
  assert.equal(await entry.worker.request('alma.board.create', { name: 'x'.repeat(201) }).catch((error: Error) => error.message), '看板名称太长了')
  assert.equal(await entry.worker.request('alma.board.create', bad<{ name: string }>({ name: 7 })).catch((error: Error) => error.message), '看板名称必须是文本')
  assert.equal(await entry.worker.request('alma.board.create', bad<{ name: string; cwd: string }>({ name: '看板', cwd: 7 })).catch((error: Error) => error.message), '项目目录 必须是文本')

  const duplicate = await mount([...catalogRoutes(), [/^POST \/api\/boards$/, () => ({ status: 400, body: { error: { code: 'exists', message: 'there is already a board "发布"' } } })]])
  assert.equal(await duplicate.worker.request('alma.board.create', { name: '发布' }).catch((error: Error) => error.message), '已有同名看板「发布」')

  // Alma's own 400 explanation is kept; a bare 400 gets a Chinese one.
  const invalid = await mount([...catalogRoutes(), [/^POST \/api\/boards$/, () => ({ status: 400, body: { error: { code: 'bad_request', message: ' cwd must be a folder ' } } })]])
  assert.equal(await invalid.worker.request('alma.board.create', { name: '看板' }).catch((error: Error) => error.message), 'cwd must be a folder')
  const bare = await mount([...catalogRoutes(), [/^POST \/api\/boards$/, () => ({ status: 400, body: {} })]])
  assert.equal(await bare.worker.request('alma.board.create', { name: '看板' }).catch((error: Error) => error.message), 'Alma 认为这个看板设置无效')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/boards$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.create', { name: '看板' }).catch((error: Error) => error.message), 'Alma 返回的看板无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.rename sends only the new name and maps the board Alma returns', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^PATCH \/api\/boards\/b1$/, body => {
      seen = body
      return ok({ board: { id: 'b1', name: '新名字', parallel: 0, counts: { todo: 1 } } })
    }]
  ])
  const board = await entry.worker.request('alma.board.rename', { boardId: ' b1 ', name: '  新名字  ' })
  assert.deepEqual(seen, { name: '新名字' })
  assert.equal(board.id, 'b1')
  assert.equal(board.name, '新名字')
  assert.deepEqual(entry.calls.filter(call => call.method === 'PATCH').map(call => call.path), ['/api/boards/b1'])
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.rename names a missing board, a duplicate and an unreadable or mismatched answer', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.board.rename', { boardId: '  ', name: 'x' }).catch((error: Error) => error.message), '看板 ID 不能为空')
  assert.equal(await entry.worker.request('alma.board.rename', { boardId: 'b1', name: '  ' }).catch((error: Error) => error.message), '看板名称不能为空')
  assert.equal(await entry.worker.request('alma.board.rename', { boardId: 'b1', name: 'x'.repeat(201) }).catch((error: Error) => error.message), '看板名称太长了')

  const gone = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/gone$/, () => ({ status: 404, body: { error: 'Board not found' } })]])
  assert.equal(await gone.worker.request('alma.board.rename', { boardId: 'gone', name: '新名字' }).catch((error: Error) => error.message), '看板不存在或已被删除')

  const duplicate = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/b1$/, () => ({ status: 400, body: { error: { code: 'exists', message: 'there is already a board "发布"' } } })]])
  assert.equal(await duplicate.worker.request('alma.board.rename', { boardId: 'b1', name: '发布' }).catch((error: Error) => error.message), '已有同名看板「发布」')

  // A 200 carrying an error object is Alma refusing the rename; one without the requested board is unreadable.
  const refused = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/b1$/, () => ok({ error: { code: 'bad_request', message: ' the board is running ' } })]])
  assert.equal(await refused.worker.request('alma.board.rename', { boardId: 'b1', name: '新名字' }).catch((error: Error) => error.message), 'the board is running')

  const other = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/b1$/, () => ok({ board: { id: 'b2', name: '新名字' } })]])
  assert.equal(await other.worker.request('alma.board.rename', { boardId: 'b1', name: '新名字' }).catch((error: Error) => error.message), 'Alma 返回的看板无法读取')

  const silent = await mount([...catalogRoutes(), [/^PATCH \/api\/boards\/b1$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.rename', { boardId: 'b1', name: '新名字' }).catch((error: Error) => error.message), 'Alma 返回的看板无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.board.delete removes exactly the named board and refuses a missing or unreadable answer', async () => {
  const entry = await mount([...catalogRoutes(), [/^DELETE \/api\/boards\/b1$/, () => ok({ ok: true })]])
  assert.deepEqual(await entry.worker.request('alma.board.delete', { boardId: ' b1 ' }), { boardId: 'b1' })
  assert.deepEqual(entry.calls.filter(call => call.method === 'DELETE').map(call => call.path), ['/api/boards/b1'])

  assert.equal(await entry.worker.request('alma.board.delete', { boardId: ' ' }).catch((error: Error) => error.message), '看板 ID 不能为空')

  const gone = await mount([...catalogRoutes(), [/^DELETE \/api\/boards\/gone$/, () => ({ status: 404, body: { error: 'Board not found' } })]])
  assert.equal(await gone.worker.request('alma.board.delete', { boardId: 'gone' }).catch((error: Error) => error.message), '看板不存在或已被删除')

  const refused = await mount([...catalogRoutes(), [/^DELETE \/api\/boards\/b1$/, () => ok({ error: { code: 'bad_request', message: ' the board has running cards ' } })]])
  assert.equal(await refused.worker.request('alma.board.delete', { boardId: 'b1' }).catch((error: Error) => error.message), 'the board has running cards')

  const silent = await mount([...catalogRoutes(), [/^DELETE \/api\/boards\/b1$/, () => ok({})]])
  assert.equal(await silent.worker.request('alma.board.delete', { boardId: 'b1' }).catch((error: Error) => error.message), 'Alma 返回的删除结果无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.swarms keeps Alma order, clamps counts and reads herdr availability', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/swarms$/, () => ok({
      swarms: [
        { id: 's1', title: ' 迁移登录 ', done: false, updatedAt: '2026-12-02T09:00:00Z', counts: { members: '3', workers: 2, working: -1, waiting: 1.9, blocked: 1, starting: 0, stopped: 0, done: 2 } },
        { id: 's2', updatedAt: 7 },
        { id: '  ' },
        'nonsense'
      ]
    })],
    [/^GET \/api\/herdr\/info$/, () => ok({ online: true, host: 'dev', herdr: { methods: ['hello'] } })],
    [/^GET \/api\/herdr\/agents$/, () => ok({ installed: [' claude ', '', 'codex', 7] })]
  ])
  const data = await entry.worker.request('alma.swarms', {})
  assert.equal(data.online, true)
  assert.deepEqual(data.agents, ['claude', 'codex'])
  // Alma's newest-first order is kept; a row without an id is dropped, and a missing title falls back
  // to the id so the roster never shows a blank row.
  assert.deepEqual(data.swarms.map(swarm => swarm.id), ['s1', 's2'])
  assert.deepEqual(data.swarms[0], {
    id: 's1', title: '迁移登录', done: false, updatedAt: '2026-12-02T09:00:00Z',
    counts: { members: 3, workers: 2, working: 0, waiting: 1, blocked: 1, starting: 0, stopped: 0, done: 2 }
  })
  assert.equal(data.swarms[1].title, 's2')
  assert.equal(data.swarms[1].updatedAt, null)
  assert.ok(!JSON.stringify(data).includes('undefined'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.swarms reports herdr offline without failing, and names an unreadable roster', async () => {
  const offline = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/swarms$/, () => ok({ swarms: [] })],
    [/^GET \/api\/herdr\/info$/, () => ({ status: 502, body: { error: 'herdr_unavailable' } })],
    [/^GET \/api\/herdr\/agents$/, () => ({ status: 502, body: { error: 'herdr_unavailable' } })]
  ])
  assert.deepEqual(await offline.worker.request('alma.swarms', {}), { online: false, agents: [], swarms: [] })
  assert.deepEqual(offline.worker.refusals, [])

  const broken = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/swarms$/, () => ok({ swarms: null })]
  ])
  assert.equal(await broken.worker.request('alma.swarms', {}).catch((error: Error) => error.message), 'Alma 返回的蜂群列表无法读取')
  assert.deepEqual(broken.worker.refusals, [])
})

test('alma.swarm.detail is one GET: member order, newest 50 posts sorted by seq, bad rows dropped', async () => {
  const posts: any[] = []
  for (let seq = 1; seq <= 55; seq++) {
    posts.push({ seq, agent: seq % 2 ? 'lead' : 'worker', text: ` post ${seq} `, time: `2026-12-02T09:${String(seq).padStart(2, '0')}:00Z`, kind: 'chat', channel: seq % 2 ? 'main' : '', to: seq % 3 === 0 ? 'worker' : undefined })
  }
  // Alma's board sequence, not the array order, decides what "recent" means.
  posts.reverse()
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/swarm$/, (_body, url) => {
      assert.equal(url.searchParams.get('id'), 'swarm-1')
      return ok({
        swarm: {
          id: 'swarm-1', title: ' 迁移登录 ', createdAt: '2026-12-02T08:00:00Z', updatedAt: '2026-12-02T09:00:00Z',
          workspaceId: 'w1', done: { seq: 3, at: '2026-12-02T09:05:00Z', summary: '完成' },
          counts: { members: 2, workers: 1, working: 1, waiting: -1, blocked: 0, starting: 0, stopped: 0, done: 0 },
          stalls: 2,
          members: [
            { name: ' lead ', role: 'coordinator', pane: 'p1', tab: 'Lead', agent: 'claude', model: 'opus', parent: null, group: 'core', state: 'working', done: false, posts: 9, lastPostAt: '2026-12-02T09:00:00Z', activity: ' 写计划 ', unread: 3, brief: ' 负责协调 ', channels: ['main', '', 7], workdir: '/tmp/w', joinedAt: '2026-12-02T08:00:00Z' },
            { name: '', role: 'orphan' },
            'nonsense',
            { name: 'worker', role: 7, state: '' }
          ],
          posts: [
            { seq: 2, agent: 'worker', text: ' 第二条 ', time: '2026-12-02T09:02:00Z', kind: 'chat', channel: 'main', to: 'lead' },
            ...posts,
            { seq: 3, agent: '', text: 'no agent' },
            { seq: 4, agent: 'lead', text: '   ' },
            null,
            { seq: 1, agent: 'lead', text: '第一条' }
          ],
          total: 60, edges: [], channels: ['main', ' ops ', ''], plan: null
        },
        me: 'lead', etag: 'abc'
      })
    }]
  ])
  const result = await entry.worker.request('alma.swarm.detail', { swarmId: 'swarm-1' })
  // Only reads left the worker: the detail is never a write.
  assert.ok(entry.calls.every(call => call.method === 'GET'), `a non-GET request was sent: ${entry.calls.map(call => `${call.method} ${call.path}`).join(', ')}`)
  assert.equal(entry.calls.filter(call => call.path.startsWith('/api/herdr/swarm?id=')).length, 1)
  const swarm = result.swarm!
  assert.deepEqual(swarm, {
    id: 'swarm-1', title: '迁移登录', createdAt: '2026-12-02T08:00:00Z', updatedAt: '2026-12-02T09:00:00Z',
    workspaceId: 'w1', done: true,
    counts: { members: 2, workers: 1, working: 1, waiting: 0, blocked: 0, starting: 0, stopped: 0, done: 0 },
    stalls: 2,
    members: [
      { name: 'lead', role: 'coordinator', pane: 'p1', tab: 'Lead', agent: 'claude', model: 'opus', parent: null, group: 'core', state: 'working', done: false, posts: 9, lastPostAt: '2026-12-02T09:00:00Z', activity: '写计划', unread: 3, brief: '负责协调', channels: ['main'], workdir: '/tmp/w', joinedAt: '2026-12-02T08:00:00Z' },
      { name: 'worker', role: '', pane: null, tab: null, agent: null, model: null, parent: null, group: null, state: 'unknown', done: false, posts: 0, lastPostAt: null, activity: '', unread: 0, brief: '', channels: [], workdir: null, joinedAt: null }
    ],
    // 57 sound rows, the newest 50 kept: seq 6 through 55, in board order.
    posts: [...Array(50)].map((_, index) => {
      const seq = index + 6
      return { seq, agent: seq % 2 ? 'lead' : 'worker', text: `post ${seq}`, time: `2026-12-02T09:${String(seq).padStart(2, '0')}:00Z`, kind: 'chat', channel: seq % 2 ? 'main' : null, to: seq % 3 === 0 ? 'worker' : null }
    }),
    total: 60,
    channels: ['main', 'ops']
  })
  assert.equal(swarm.posts.length, 50)
  assert.equal(swarm.posts[0].seq, 6)
  assert.equal(swarm.posts.at(-1)!.seq, 55)
  assert.deepEqual(swarm.posts.map(post => post.seq), [...Array(50)].map((_, index) => index + 6))
  assert.deepEqual(swarm.posts[0], { seq: 6, agent: 'worker', text: 'post 6', time: '2026-12-02T09:06:00Z', kind: 'chat', channel: null, to: 'worker' })
  assert.ok(!JSON.stringify(result).includes('undefined'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.swarm.detail treats swarm:null as empty and maps 404, 502 and unreadable bodies', async () => {
  const empty = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/swarm$/, () => ok({ swarm: null })]])
  assert.deepEqual(await empty.worker.request('alma.swarm.detail', { swarmId: 'swarm-1' }), { swarm: null })

  const gone = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/swarm$/, () => ({ status: 404, body: { error: 'Swarm not found' } })]])
  assert.equal(await gone.worker.request('alma.swarm.detail', { swarmId: 'swarm-1' }).catch((error: Error) => error.message), '蜂群不存在或已被结束')

  const offline = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/swarm$/, () => ({ status: 502, body: { error: 'herdr_unavailable' } })]])
  assert.equal(await offline.worker.request('alma.swarm.detail', { swarmId: 'swarm-1' }).catch((error: Error) => error.message), 'Herdr 离线，无法读取蜂群详情')

  // A 200 without a swarm member, a non-object swarm and a swarm without an id cannot be shown.
  for (const swarm of ['missing', 'string', 'empty'] as const) {
    const body = swarm === 'missing' ? {} : swarm === 'string' ? { swarm: 'nope' } : { swarm: { title: 'no id' } }
    const broken = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/swarm$/, () => ok(body)]])
    assert.equal(await broken.worker.request('alma.swarm.detail', { swarmId: 'swarm-1' }).catch((error: Error) => error.message), 'Alma 返回的蜂群详情无法读取')
    assert.deepEqual(broken.worker.refusals, [])
  }
})

test('alma.swarm.detail refuses an invalid id before asking Alma', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.swarm.detail', { swarmId: 'bad/id' }).catch((error: Error) => error.message), '蜂群 ID 格式无效')
  assert.equal(await entry.worker.request('alma.swarm.detail', { swarmId: 'has space' }).catch((error: Error) => error.message), '蜂群 ID 格式无效')
  assert.equal(await entry.worker.request('alma.swarm.detail', { swarmId: 'x'.repeat(201) }).catch((error: Error) => error.message), '蜂群 ID 格式无效')
  assert.equal(await entry.worker.request('alma.swarm.detail', { swarmId: '   ' }).catch((error: Error) => error.message), '蜂群 ID 不能为空')
  assert.equal(await entry.worker.request('alma.swarm.detail', { swarmId: bad<string>(undefined) }).catch((error: Error) => error.message), '蜂群 ID 不能为空')
  assert.equal(entry.calls.filter(call => call.path.startsWith('/api/herdr/swarm')).length, 0)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.swarm.post sends only as/id/text/channel, strips the # and maps the returned post', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/swarm\/post$/, () => ok({
      post: { seq: 7, agent: 'you', text: ' 大家好， 请看 @lead ', time: '2026-12-02T10:00:00Z', channel: 'ops', to: 'lead', all: false, kind: 'post' }
    })]
  ])
  const result = await entry.worker.request('alma.swarm.post', { swarmId: ' swarm-1 ', text: '  大家好， 请看 @lead  ', channel: ' #ops ' })
  const posts = entry.calls.filter(call => call.path === '/api/herdr/swarm/post')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].method, 'POST')
  // Exactly the contract fields: `as:"you"` speaks as the person, the id and text are trimmed at
  // their edges only, and the channel loses its leading `#`. No add/kill/end/model/title/plan or
  // channel route is ever built.
  assert.deepEqual(posts[0].body, { as: 'you', id: 'swarm-1', text: '大家好， 请看 @lead', channel: 'ops' })
  assert.deepEqual(entry.calls.filter(call => call.path.startsWith('/api/herdr/swarm')).map(call => `${call.method} ${call.path}`), ['POST /api/herdr/swarm/post'])
  assert.deepEqual(result, { post: { seq: 7, agent: 'you', text: '大家好， 请看 @lead', time: '2026-12-02T10:00:00Z', kind: 'post', channel: 'ops', to: 'lead' } })
  assert.ok(!JSON.stringify(result).includes('undefined'))

  // Without a channel the field is left out entirely rather than sent blank.
  await entry.worker.request('alma.swarm.post', { swarmId: 'swarm-1', text: '只发看板', channel: '  ' })
  const plain = entry.calls.filter(call => call.path === '/api/herdr/swarm/post').at(-1)!
  assert.deepEqual(plain.body, { as: 'you', id: 'swarm-1', text: '只发看板' })
  // 4000 characters is the boundary and is accepted; 4001 is refused above.
  await entry.worker.request('alma.swarm.post', { swarmId: 'swarm-1', text: ` ${'y'.repeat(4000)} ` })
  const long = entry.calls.filter(call => call.path === '/api/herdr/swarm/post').at(-1)!
  assert.equal((long.body as { text: string }).text.length, 4000)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.swarm.post refuses empty, too long, invalid id and invalid channel before any request', async () => {
  const entry = await mount([...catalogRoutes()])
  const refuse = async (input: unknown) => entry.worker.request('alma.swarm.post', input as any).catch((error: Error) => error.message)
  assert.equal(await refuse({ swarmId: 'swarm-1', text: '   ' }), '发言内容不能为空')
  assert.equal(await refuse({ swarmId: 'swarm-1', text: bad(7) }), '发言内容不能为空')
  assert.equal(await refuse({ swarmId: 'swarm-1', text: 'x'.repeat(4001) }), '发言内容太长了')
  assert.equal(await refuse({ swarmId: 'bad/id', text: '你好' }), '蜂群 ID 格式无效')
  assert.equal(await refuse({ swarmId: '   ', text: '你好' }), '蜂群 ID 不能为空')
  assert.equal(await refuse({ swarmId: bad(undefined), text: '你好' }), '蜂群 ID 不能为空')
  assert.equal(await refuse({ swarmId: 'swarm-1', text: '你好', channel: bad(7) }), '频道格式无效')
  assert.equal(await refuse({ swarmId: 'swarm-1', text: '你好', channel: ' # ' }), '频道格式无效')
  assert.equal(await refuse({ swarmId: 'swarm-1', text: '你好', channel: `#${'x'.repeat(65)}` }), '频道太长了')
  // The limit counts the trimmed message: surrounding whitespace does not buy room.
  assert.equal(await refuse({ swarmId: 'swarm-1', text: `  ${'x'.repeat(4001)}  ` }), '发言内容太长了')
  assert.equal(entry.calls.filter(call => call.path.includes('/api/herdr/swarm')).length, 0)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.swarm.post maps 400, 404 no_channel/not_found, 502 and unreadable bodies', async () => {
  const failWith = async (status: number, body: unknown) => {
    const entry = await mount([
      ...catalogRoutes(),
      [/^POST \/api\/herdr\/swarm\/post$/, () => ({ status, body })]
    ])
    return entry.worker.request('alma.swarm.post', { swarmId: 'swarm-1', text: '你好' }).catch((error: Error) => error.message)
  }
  assert.equal(await failWith(400, { error: 'empty' }), '发言内容不能为空')
  assert.equal(await failWith(404, { error: 'no_channel' }), '蜂群没有这个频道')
  assert.equal(await failWith(404, { error: 'not_found' }), '蜂群不存在或已被结束')
  assert.equal(await failWith(502, { error: 'herdr_unavailable' }), 'Herdr 离线，无法在蜂群发言')

  // A 200 without a usable post is a contract failure, not a success.
  for (const body of [{}, { post: null }, { post: { agent: 'you' } }, { post: 'nope' }]) {
    const entry = await mount([
      ...catalogRoutes(),
      [/^POST \/api\/herdr\/swarm\/post$/, () => ok(body)]
    ])
    assert.equal(await entry.worker.request('alma.swarm.post', { swarmId: 'swarm-1', text: '你好' }).catch((error: Error) => error.message), 'Alma 返回的蜂群发言无法读取')
    assert.deepEqual(entry.worker.refusals, [])
  }
})

test('alma.memories pages Alma\'s store, reads metadata objects and JSON strings, and drops empty rows', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/memories$/, (_body, url) => {
      assert.equal(url.searchParams.get('limit'), '20')
      assert.equal(url.searchParams.get('offset'), '0')
      return ok({
        total: 42,
        items: [
          { id: 'm1', content: '  用户偏好深色模式  ', metadata: { source: 'conversation', durability: 'permanent', tags: ['ui', ' 偏好 ', '', 7] }, threadId: 't1', createdAt: '2026-12-01T10:00:00Z', updatedAt: 5 },
          { id: 'm2', content: '手动写入', metadata: '{"source":"manual","durability":"temporary","tags":"a,b"}', threadId: null },
          { id: 'm3', content: '未知耐久度', metadata: { durability: 'forever', tags: 'nope' } },
          { id: 'm4', content: '坏掉的 JSON', metadata: '{oops' },
          { id: ' ', content: '没有 id' },
          { id: 'm5', content: '   ' },
          'nonsense'
        ]
      })
    }]
  ])
  const data = await entry.worker.request('alma.memories', {})
  assert.equal(data.total, 42)
  assert.equal(data.limit, 20)
  assert.equal(data.offset, 0)
  // A row without an id or content is dropped; Alma's order is otherwise kept.
  assert.deepEqual(data.items.map(memory => memory.id), ['m1', 'm2', 'm3', 'm4'])
  assert.deepEqual(data.items[0], {
    id: 'm1', content: '用户偏好深色模式', source: 'conversation', durability: 'permanent', tags: ['ui', '偏好'],
    threadId: 't1', createdAt: '2026-12-01T10:00:00Z', updatedAt: null, score: null
  })
  // A JSON-string bag reads like an object; a string `tags` is not a list and is dropped.
  assert.equal(data.items[1].source, 'manual')
  assert.equal(data.items[1].durability, 'temporary')
  assert.deepEqual(data.items[1].tags, [])
  assert.deepEqual(data.items[2], {
    id: 'm3', content: '未知耐久度', source: null, durability: null, tags: [],
    threadId: null, createdAt: null, updatedAt: null, score: null
  })
  assert.equal(data.items[3].source, null)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.memories clamps the page and names an unreadable list or a starting service', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/memories$/, (_body, url) => {
      assert.equal(url.searchParams.get('limit'), '50')
      assert.equal(url.searchParams.get('offset'), '12')
      return ok({ total: '3', items: [] })
    }]
  ])
  assert.deepEqual(await entry.worker.request('alma.memories', { limit: 999, offset: 12 }), { items: [], total: 3, limit: 50, offset: 12 })

  const lower = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/memories$/, (_body, url) => {
      assert.equal(url.searchParams.get('limit'), '1')
      assert.equal(url.searchParams.get('offset'), '0')
      return ok({ total: 1, items: [] })
    }]
  ])
  assert.equal((await lower.worker.request('alma.memories', { limit: 0, offset: -4 })).limit, 1)

  const broken = await mount([...catalogRoutes(), [/^GET \/api\/memories$/, () => ok({ items: null })]])
  assert.equal(await broken.worker.request('alma.memories', {}).catch((error: Error) => error.message), 'Alma 返回的记忆列表无法读取')

  const starting = await mount([...catalogRoutes(), [/^GET \/api\/memories$/, () => ({ status: 503, body: { error: 'memory service not ready' } })]])
  assert.equal(await starting.worker.request('alma.memories', {}).catch((error: Error) => error.message), 'Alma 的记忆服务还没有就绪')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.memories.search sends the trimmed query once, keeps scores, and explains a missing embedding model', async () => {
  let seen: unknown = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/memories\/search$/, body => {
      seen = body
      return ok({
        results: [
          { id: 'm1', content: '深色模式', metadata: { source: 'conversation' }, score: 0.8123 },
          { id: 'm2', content: '旧的 JSON', metadata: '{"durability":"permanent"}', score: 0.5 },
          { id: 'm3', content: '' }
        ]
      })
    }]
  ])
  const data = await entry.worker.request('alma.memories.search', { query: '  主题设置 ', limit: 5 })
  assert.deepEqual(seen, { query: '主题设置', limit: 5 })
  assert.deepEqual(data.items.map(memory => memory.id), ['m1', 'm2'])
  assert.equal(data.items[0].score, 0.8123)
  assert.equal(data.items[0].source, 'conversation')
  assert.equal(data.items[1].durability, 'permanent')
  assert.equal(data.total, 2)
  assert.equal(data.limit, 5)

  const noEmbedding = await mount([...catalogRoutes(), [/^POST \/api\/memories\/search$/, () => ({ status: 400, body: { error: 'No embedding provider configured for semantic search' } })]])
  assert.equal(await noEmbedding.worker.request('alma.memories.search', { query: '主题' }).catch((error: Error) => error.message), 'Alma 没有配置可用的嵌入模型，无法搜索记忆')

  const starting = await mount([...catalogRoutes(), [/^POST \/api\/memories\/search$/, () => ({ status: 503, body: { error: 'memory service not ready' } })]])
  assert.equal(await starting.worker.request('alma.memories.search', { query: '主题' }).catch((error: Error) => error.message), 'Alma 的记忆服务还没有就绪')

  const broken = await mount([...catalogRoutes(), [/^POST \/api\/memories\/search$/, () => ok({ results: null })]])
  assert.equal(await broken.worker.request('alma.memories.search', { query: '主题' }).catch((error: Error) => error.message), 'Alma 返回的记忆搜索结果无法读取')

  assert.equal(await entry.worker.request('alma.memories.search', bad<{ query: string }>({ query: '  ' })).catch((error: Error) => error.message), '搜索内容 不能为空')
  assert.equal(await entry.worker.request('alma.memories.search', { query: 'x'.repeat(501) }).catch((error: Error) => error.message), '搜索内容太长了')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.memory.embedding reads the configured model, and a null or missing model is the state null', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/memories\/embedding-model$/, () => ok({ model: '  text-embedding-3-small  ' })]
  ])
  assert.deepEqual(await entry.worker.request('alma.memory.embedding', {}), { model: 'text-embedding-3-small' })
  // Only a GET: reading the status never writes or embeds anything.
  const reads = entry.calls.filter(call => call.path.startsWith('/api/memories/embedding-model'))
  assert.equal(reads.length, 1)
  assert.equal(reads[0].method, 'GET')

  const none = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ok({ model: null })]])
  assert.deepEqual(await none.worker.request('alma.memory.embedding', {}), { model: null })

  const missing = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ok({})]])
  assert.deepEqual(await missing.worker.request('alma.memory.embedding', {}), { model: null })

  const blank = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ok({ model: '   ' })]])
  assert.deepEqual(await blank.worker.request('alma.memory.embedding', {}), { model: null })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.memory.embedding names an unreadable answer, an old Alma and a starting service', async () => {
  const broken = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ok({ model: 42 })]])
  assert.equal(await broken.worker.request('alma.memory.embedding', {}).catch((error: Error) => error.message), 'Alma 返回的嵌入模型状态无法读取')

  const unreadable = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ok({ model: ['text-embedding-3-small'] })]])
  assert.equal(await unreadable.worker.request('alma.memory.embedding', {}).catch((error: Error) => error.message), 'Alma 返回的嵌入模型状态无法读取')

  const garbage = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ({ status: 200, body: 'not json', contentType: 'application/json' })]])
  assert.equal(await garbage.worker.request('alma.memory.embedding', {}).catch((error: Error) => error.message), 'Alma API 返回了无法读取的响应')

  const old = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ({ status: 404, body: { error: 'Not found' } })]])
  assert.equal(await old.worker.request('alma.memory.embedding', {}).catch((error: Error) => error.message), '这个 Alma 版本不支持读取嵌入模型状态')

  const starting = await mount([...catalogRoutes(), [/^GET \/api\/memories\/embedding-model$/, () => ({ status: 503, body: { error: 'memory service not ready' } })]])
  assert.equal(await starting.worker.request('alma.memory.embedding', {}).catch((error: Error) => error.message), 'Alma 的记忆服务还没有就绪')
  assert.deepEqual(broken.worker.refusals, [])
})

test('alma.memory.create trims the content and stamps a manual source with clean tags', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/memories$/, body => {
      seen = body
      return ok({
        id: 'm-new', content: '  发布前先跑冒烟  ', threadId: null, createdAt: '2026-12-02T10:00:00Z', updatedAt: null,
        metadata: { source: 'manual', durability: 'temporary', tags: ['发布', '冒烟'] }
      }, 201)
    }]
  ])
  const memory = await entry.worker.request('alma.memory.create', { content: '  发布前先跑冒烟  ', tags: ' 发布, #冒烟 ,发布，  ', durability: 'temporary' })
  assert.deepEqual(seen, {
    content: '发布前先跑冒烟',
    metadata: { durability: 'temporary', tags: ['发布', '冒烟'], source: 'manual' }
  })
  assert.deepEqual(memory, {
    id: 'm-new', content: '发布前先跑冒烟', source: 'manual', durability: 'temporary', tags: ['发布', '冒烟'],
    threadId: null, createdAt: '2026-12-02T10:00:00Z', updatedAt: null, score: null
  })

  // An array of tags is taken as-is, unknown durability reads as permanent, and the list stops at 20.
  const many = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/memories$/, body => {
      seen = body
      return ok({ id: 'm-many', content: '多标签', metadata: { source: 'manual', durability: 'permanent', tags: (body as any).metadata.tags } }, 201)
    }]
  ])
  const tags = Array.from({ length: 30 }, (_, index) => ` t${index} `)
  const written = await many.worker.request('alma.memory.create', { content: '多标签', tags, durability: 'forever' as any })
  assert.equal((seen as any).metadata.tags.length, 20)
  assert.deepEqual((seen as any).metadata.tags.slice(0, 2), ['t0', 't1'])
  assert.equal((seen as any).metadata.durability, 'permanent')
  assert.equal(written.tags.length, 20)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.memory.create names empty or long content, a starting service and a missing embedding model', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.memory.create', bad<{ content: string }>({ content: '  ' })).catch((error: Error) => error.message), '记忆内容不能为空')
  assert.equal(await entry.worker.request('alma.memory.create', { content: 'x'.repeat(4001) }).catch((error: Error) => error.message), '记忆内容太长了')

  const starting = await mount([...catalogRoutes(), [/^POST \/api\/memories$/, () => ({ status: 503, body: { error: 'Memory service not available' } })]])
  assert.equal(await starting.worker.request('alma.memory.create', { content: '内容' }).catch((error: Error) => error.message), 'Alma 的记忆服务还没有就绪')

  const noEmbedding = await mount([...catalogRoutes(), [/^POST \/api\/memories$/, () => ({ status: 400, body: { error: 'No embedding provider configured. Please add a provider with an API key.' } })]])
  assert.equal(await noEmbedding.worker.request('alma.memory.create', { content: '内容' }).catch((error: Error) => error.message), 'Alma 没有配置可用的嵌入模型，无法写入记忆')

  const broken = await mount([...catalogRoutes(), [/^POST \/api\/memories$/, () => ok({ nope: true }, 201)]])
  assert.equal(await broken.worker.request('alma.memory.create', { content: '内容' }).catch((error: Error) => error.message), 'Alma 返回的记忆无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.memory.update keeps Alma\'s source, and alma.memory.delete accepts a 204', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^PUT \/api\/memories\/m1$/, body => {
      seen = body
      return ok({ id: 'm1', content: '改过的内容', metadata: { source: 'sleep', durability: 'permanent', tags: ['改'] }, createdAt: '2026-12-01T09:00:00Z' })
    }],
    [/^DELETE \/api\/memories\/m1$/, () => ({ status: 204, empty: true, body: null })]
  ])
  const updated = await entry.worker.request('alma.memory.update', { id: 'm1', content: ' 改过的内容 ', tags: ['改'], durability: 'permanent' })
  assert.deepEqual(seen, { content: '改过的内容', metadata: { durability: 'permanent', tags: ['改'] } })
  assert.equal(updated.source, 'sleep')
  assert.equal(updated.content, '改过的内容')
  assert.deepEqual(await entry.worker.request('alma.memory.delete', { id: 'm1' }), { deleted: true })

  assert.equal(await entry.worker.request('alma.memory.update', bad<{ id: string; content: string }>({ id: ' ', content: 'x' })).catch((error: Error) => error.message), '记忆 ID 不能为空')
  assert.equal(await entry.worker.request('alma.memory.delete', bad<{ id: string }>({ id: '' })).catch((error: Error) => error.message), '记忆 ID 不能为空')

  const gone = await mount([...catalogRoutes(), [/^DELETE \/api\/memories\/gone$/, () => ({ status: 404, body: { error: 'Memory not found' } })]])
  assert.equal(await gone.worker.request('alma.memory.delete', { id: 'gone' }).catch((error: Error) => error.message), '记忆不存在或已被删除')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.workspaces keeps Alma order, maps panes and drops rows without ids', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/workspaces$/, () => ok({
      workspaces: [
        {
          workspace_id: 'hc:w1', label: ' Alma-work ', folder: '/tmp/alma-work', chats: [
            { pane_id: 'hc:t1', tab: ' doro ', agent: ' claude ', status: 'idle', title: 'Claude Code', cwd: '/tmp/alma-work', followed: true },
            { pane_id: 'hc:t2', tab: '', agent: '', status: '', title: ' Codex ', cwd: null },
            { pane_id: ' ' },
            'nonsense'
          ]
        },
        { workspace_id: 'hc:w2', label: '', folder: '/tmp/skate', chats: 'nope' },
        { workspace_id: ' ' },
        'nonsense'
      ]
    })]
  ])
  const data = await entry.worker.request('alma.herdr.workspaces', {})
  assert.deepEqual(data.workspaces.map(workspace => workspace.id), ['hc:w1', 'hc:w2'])
  assert.equal(data.workspaces[0].label, 'Alma-work')
  assert.equal(data.workspaces[0].folder, '/tmp/alma-work')
  // A pane without a name falls back to what its agent calls itself; a missing status reads unknown.
  assert.deepEqual(data.workspaces[0].chats, [
    { paneId: 'hc:t1', tab: 'doro', agent: 'claude', status: 'idle', title: 'Claude Code', cwd: '/tmp/alma-work', followed: true },
    { paneId: 'hc:t2', tab: 'Codex', agent: null, status: 'unknown', title: 'Codex', cwd: null, followed: false }
  ])
  // A workspace without a label names itself after its folder; a broken chat list reads as empty.
  assert.equal(data.workspaces[1].label, '/tmp/skate')
  assert.deepEqual(data.workspaces[1].chats, [])
  assert.ok(!JSON.stringify(data).includes('undefined'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.workspaces accepts an empty herdr and names an unreadable list', async () => {
  const empty = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/workspaces$/, () => ok({ workspaces: [] })]])
  assert.deepEqual(await empty.worker.request('alma.herdr.workspaces', {}), { workspaces: [] })

  const broken = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/workspaces$/, () => ok({ workspaces: null })]])
  assert.equal(await broken.worker.request('alma.herdr.workspaces', {}).catch((error: Error) => error.message), 'Alma 返回的终端工作区无法读取')
  assert.deepEqual(broken.worker.refusals, [])
})

test('alma.herdr.sleeping maps sleeping panes, bounds them and never carries the session', async () => {
  const many = Array.from({ length: 60 }, (_, index) => ({
    pane_id: `hc:t${index}`, tab_id: 'tab', workspace_id: 'hc:w1', agent: 'claude',
    agent_session: { agent: 'claude', kind: 'id', value: `session-${index}` }, args: ['--secret'], cwd: '/tmp/alma-work',
    terminal_title: `pane ${index}`, slept_at: 1796018391482 + index, asleep: true
  }))
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/sleeping$/, () => ok({
      panes: [
        { pane_id: 'hc:t1', agent: ' Claude ', agent_session: { agent: 'claude', kind: 'id', value: 's1' }, args: ['--x'], cwd: ' /tmp/alma-work ', terminal_title: ' Claude\nCode ', slept_at: 1796018391482, asleep: true },
        { pane_id: 'hc:t2', agent: '', cwd: null, terminal_title: '', slept_at: 'nonsense', asleep: false },
        { pane_id: ' ' },
        'nonsense',
        ...many
      ]
    })]
  ])
  const data = await entry.worker.request('alma.herdr.sleeping', {})
  assert.equal(data.panes.length, 50)
  // Alma's order is kept, and the first row is mapped field by field.
  assert.deepEqual(data.panes[0], { paneId: 'hc:t1', agent: 'claude', title: 'Claude Code', cwd: '/tmp/alma-work', sleptAt: 1796018391482 })
  // A bare pane reads as a shell with a generic title and no sleep stamp.
  assert.deepEqual(data.panes[1], { paneId: 'hc:t2', agent: 'shell', title: '终端', cwd: '', sleptAt: null })
  assert.equal(data.panes[2].paneId, 'hc:t0')
  // `agent_session`, `args` and `asleep` never cross the bridge.
  const wire = JSON.stringify(data)
  for (const hidden of ['agent_session', 'session-1', '--secret', 'asleep', 'terminal_title']) assert.ok(!wire.includes(hidden), `${hidden} crossed`)
  assert.deepEqual(entry.worker.refusals, [])

  // Bounds: the agent is lowercase and short, the title one line and short, the cwd capped.
  const long = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/sleeping$/, () => ok({
    panes: [{ pane_id: 'hc:t9', agent: 'A'.repeat(80), terminal_title: `${'标题'.repeat(100)}\nsecond`, cwd: `/tmp/${'x'.repeat(600)}`, slept_at: 1796018391482 }]
  })]])
  const [pane] = (await long.worker.request('alma.herdr.sleeping', {})).panes
  assert.equal(pane.agent.length, 40)
  assert.equal(pane.agent, pane.agent.toLowerCase())
  assert.equal(pane.title.length, 120)
  assert.ok(!pane.title.includes('\n'))
  assert.equal(pane.cwd.length, 400)

  // An empty list and a broken `panes` member are both a real empty answer.
  const empty = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/sleeping$/, () => ok({ panes: [] })]])
  assert.deepEqual(await empty.worker.request('alma.herdr.sleeping', {}), { panes: [] })
  const odd = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/sleeping$/, () => ok({ panes: null })]])
  assert.deepEqual(await odd.worker.request('alma.herdr.sleeping', {}), { panes: [] })

  const broken = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/sleeping$/, () => ok(7)]])
  assert.equal(await broken.worker.request('alma.herdr.sleeping', {}).catch((error: Error) => error.message), 'Alma 返回的休眠终端无法读取')
  // A list that is not an object at all is the same unreadable answer, never a crash.
  const list = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/sleeping$/, () => ok([1, 2])]])
  assert.equal(await list.worker.request('alma.herdr.sleeping', {}).catch((error: Error) => error.message), 'Alma 返回的休眠终端无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.wake sends one pane and keeps Alma\'s own refusal', async () => {
  let count = 0
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/wake$/, body => {
      count += 1
      seen = body
      return ok({ ok: true })
    }]
  ])
  assert.deepEqual(await entry.worker.request('alma.herdr.wake', { paneId: '  hc:t1  ' }), { woken: true })
  assert.deepEqual(seen, { pane: 'hc:t1' })
  assert.equal(entry.calls.filter(call => call.path === '/api/herdr/wake').at(-1)!.method, 'POST')

  // An empty or blank pane never reaches Alma.
  const before = count
  assert.equal(await entry.worker.request('alma.herdr.wake', bad<{ paneId: string }>({ paneId: '' })).catch((error: Error) => error.message), '终端 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.wake', bad<{ paneId: string }>({ paneId: '   ' })).catch((error: Error) => error.message), '终端 不能为空')
  assert.equal(count, before)

  const refused = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/wake$/, () => ok({ ok: false })]])
  assert.deepEqual(await refused.worker.request('alma.herdr.wake', { paneId: 'hc:t1' }), { woken: false })

  // A bad_request is Alma's message, and the worker asks once only.
  const broken = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/wake$/, () => ({ status: 400, body: { error: { code: 'bad_request', message: 'expected {pane}' } } })]])
  assert.equal(await broken.worker.request('alma.herdr.wake', { paneId: 'hc:t1' }).catch((error: Error) => error.message), 'expected {pane}')
  assert.equal(broken.calls.filter(call => call.path === '/api/herdr/wake').length, 1)
  assert.deepEqual(entry.worker.refusals, [])
  assert.deepEqual(broken.worker.refusals, [])
})

test('alma.herdr.followTargets offers the personal thread and only eligible personal runs', async () => {
  const rows = [
    { id: 'personal', title: '个人助手' },
    { id: 'run-ok', title: '写文档', metadata: { personalRun: { runId: 'r1', parentThreadId: 'personal' } } },
    { id: 'run-default', title: '每日摘要', metadata: { personalRun: { runId: 'r2' } } },
    { id: 'run-other', title: '别人的', metadata: { personalRun: { runId: 'r3', parentThreadId: 'other' } } },
    { id: 'run-bare', title: '没有元数据' }
  ]
  const entry = await mount([
    // The catalog and this read share the same path; only the target read carries `ids`.
    [/^GET \/api\/threads$/, (body, url) => ok(url.searchParams.has('ids') ? rows : threads)],
    ...catalogRoutes(),
    [/^GET \/api\/personal$/, () => ok({ threadId: 'personal' })],
    [/^GET \/api\/personal\/runs$/, () => ok({ runs: [
      { threadId: 'run-other', title: '别人的' },
      { threadId: 'run-ok', title: '写文档' },
      { threadId: 'missing', title: '已删除' },
      { threadId: 'run-default', title: '' },
      { threadId: 'run-bare', title: '' },
      { threadId: 'run-ok', title: '重复' }
    ] })]
  ])
  assert.deepEqual(await entry.worker.request('alma.herdr.followTargets', {}), {
    threads: [
      { threadId: 'personal', title: '个人助手', kind: 'main' },
      { threadId: 'run-ok', title: '写文档', kind: 'run' },
      { threadId: 'run-default', title: '每日摘要', kind: 'run' }
    ]
  })
  const idsCall = entry.calls.find(call => call.method === 'GET' && call.path.startsWith('/api/threads?ids='))
  assert.ok(idsCall)
  assert.deepEqual(new URL(`http://alma.test${idsCall!.path}`).searchParams.get('ids')?.split(','), [
    'personal', 'run-other', 'run-ok', 'missing', 'run-default', 'run-bare'
  ])
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.followTargets keeps the main thread when runs or rows cannot be read, and names a missing personal agent', async () => {
  const empty = await mount([...catalogRoutes(), [/^GET \/api\/personal$/, () => ok({ threadId: null })]])
  assert.deepEqual(await empty.worker.request('alma.herdr.followTargets', {}), { threads: [] })

  const notReady = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/personal$/, () => ({ status: 503, body: { error: { code: 'personal_unavailable', message: 'Personal agent is not ready' } } })]
  ])
  assert.equal(
    await notReady.worker.request('alma.herdr.followTargets', {}).catch((error: Error) => error.message),
    'Alma 的个人助手还没有就绪，暂时无法跟随终端会话'
  )

  const bare = await mount([
    [/^GET \/api\/threads$/, (body, url) => url.searchParams.has('ids') ? { status: 500, body: { error: 'boom' } } : ok(threads)],
    ...catalogRoutes(),
    [/^GET \/api\/personal$/, () => ok({ threadId: 'personal' })],
    [/^GET \/api\/personal\/runs$/, () => ({ status: 500, body: { error: 'boom' } })]
  ])
  assert.deepEqual(await bare.worker.request('alma.herdr.followTargets', {}), {
    threads: [{ threadId: 'personal', title: 'Alma 个人助手', kind: 'main' }]
  })

  // A personal thread id that cannot be a thread id is not offered back to Alma.
  const odd = await mount([...catalogRoutes(), [/^GET \/api\/personal$/, () => ok({ threadId: 'bad id' })]])
  assert.deepEqual(await odd.worker.request('alma.herdr.followTargets', {}), { threads: [] })
  assert.deepEqual(empty.worker.refusals, [])
})

test('alma.herdr.new sends the task once and maps the pane Alma opened or reused', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/task$/, body => {
      seen = body
      return ok({
        result: { pane_id: 'hc:t9', workspace_id: 'hc:w1', workspace: 'Alma-work', agent: 'claude', reused: false },
        line: 'opened hc:t9'
      })
    }]
  ])
  const opened = await entry.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: '  跑冒烟  ', agent: 'claude', title: ' 发布 ' })
  assert.deepEqual(seen, { workspace: 'hc:w1', agent: 'claude', title: '发布', text: '跑冒烟' })
  assert.deepEqual(opened, {
    paneId: 'hc:t9', workspaceId: 'hc:w1', workspace: 'Alma-work', agent: 'claude', reused: false,
    followed: false, notFollowed: null
  })

  // Defaults are omitted rather than sent empty, and a reused free pane is reported.
  const defaults = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/task$/, body => {
      seen = body
      return ok({ result: { pane_id: 'hc:t2', workspace_id: 'hc:w1', reused: true } })
    }]
  ])
  const reused = await defaults.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: '继续', agent: '', title: '   ' })
  assert.deepEqual(seen, { workspace: 'hc:w1', text: '继续' })
  assert.equal(reused.paneId, 'hc:t2')
  assert.equal(reused.reused, true)
  assert.equal(reused.agent, null)
  assert.equal(reused.workspace, null)
  assert.equal(reused.followed, false)
  assert.equal(reused.notFollowed, null)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.new offers a chosen Alma thread as the follower and reports Alma\'s answer', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/task$/, body => {
      seen = body
      return ok({
        result: { pane_id: 'hc:t9', workspace_id: 'hc:w1', agent: 'claude' },
        line: 'opened hc:t9',
        followed: true
      })
    }]
  ])
  const launched = await entry.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: '跑冒烟', threadId: '  personal  ' })
  assert.deepEqual(seen, { workspace: 'hc:w1', text: '跑冒烟', thread_id: 'personal' })
  assert.equal(launched.followed, true)
  assert.equal(launched.notFollowed, null)

  // Alma answers `notFollowed` when it has a thread but refuses it. Both known codes become the
  // panel's own words rather than Alma's English-only message.
  const refused = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/task$/, () => ok({
      result: { pane_id: 'hc:t9' },
      followed: false,
      notFollowed: { code: 'not_followed', message: 'only the personal agent can follow' }
    })]
  ])
  const launch = await refused.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: '跑冒烟', threadId: 't1' })
  assert.equal(launch.followed, false)
  assert.equal(launch.notFollowed, '这个 Alma 会话不能跟随终端：只有个人助手的会话可以跟随')

  const missing = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/task$/, () => ok({
      result: { pane_id: 'hc:t9' },
      followed: false,
      notFollowed: { code: 'missing_thread', message: 'missing ALMA_THREAD_ID' }
    })]
  ])
  const bare = await missing.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: '跑冒烟', threadId: 'personal' })
  assert.equal(bare.notFollowed, 'Alma 没有收到可跟随的会话，请重新选择一个 Alma 会话')

  // Alma returns `missing_thread` even when this call never offered one; that is not a refusal of
  // the person's choice and must not turn every plain launch into a warning.
  const plain = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/task$/, () => ok({
      result: { pane_id: 'hc:t9' },
      notFollowed: { code: 'missing_thread', message: 'missing ALMA_THREAD_ID' }
    })]
  ])
  const started = await plain.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: '跑冒烟' })
  assert.equal(started.followed, false)
  assert.equal(started.notFollowed, null)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.new names a missing task or workspace, an offline herdr and Alma\'s own refusal', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.herdr.new', bad<{ workspace: string; text: string }>({ workspace: ' ', text: 'x' })).catch((error: Error) => error.message), '终端工作区 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.new', bad<{ workspace: string; text: string }>({ workspace: 'hc:w1', text: '  ' })).catch((error: Error) => error.message), '任务内容 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: 'x'.repeat(20001) }).catch((error: Error) => error.message), '任务内容太长了')
  assert.equal(await entry.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: 'x', agent: 'vim' as any }).catch((error: Error) => error.message), 'agent 只能是 claude、codex 或 pi')
  assert.equal(await entry.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: 'x', threadId: 'bad id' }).catch((error: Error) => error.message), 'Alma 会话 ID 无效')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: 'x' }).catch((error: Error) => error.message), 'Herdr 离线，无法启动终端会话')

  // A busy pane is an HTTP 200 with an error object; its message is what the person needs to see.
  const busy = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ok({ error: { code: 'busy', message: 'chat hc:t2 is busy' } })]])
  assert.equal(await busy.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: 'x' }).catch((error: Error) => error.message), 'chat hc:t2 is busy')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ok({ error: { code: 'busy' } })]])
  assert.equal(await silent.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: 'x' }).catch((error: Error) => error.message), 'Alma 无法启动这个终端会话')

  const broken = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ok({ result: {} })]])
  assert.equal(await broken.worker.request('alma.herdr.new', { workspace: 'hc:w1', text: 'x' }).catch((error: Error) => error.message), 'Alma 没有返回新的终端会话')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.read asks herdr for the visible screen and keeps its text verbatim', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/rpc$/, body => {
      seen = body
      return ok({ result: { read: { text: '  $ npm test\n✓ all green\n' } } })
    }]
  ])
  const screen = await entry.worker.request('alma.herdr.read', { paneId: '  hc:t9  ' })
  assert.deepEqual(seen, { method: 'pane.read', params: { pane_id: 'hc:t9', source: 'visible' } })
  assert.deepEqual(screen, { paneId: 'hc:t9', text: '  $ npm test\n✓ all green\n' })

  // An empty screen is a real answer, not an error.
  const blank = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ result: { read: {} } })]])
  assert.deepEqual(await blank.worker.request('alma.herdr.read', { paneId: 'hc:t9' }), { paneId: 'hc:t9', text: '' })

  // The bridge is capped well below Alma's own screen size.
  const huge = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ result: { read: { text: 'x'.repeat(30000) } } })]])
  const capped = await huge.worker.request('alma.herdr.read', { paneId: 'hc:t9' })
  assert.equal(capped.text.length, 20000)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.read names a missing pane, an offline herdr and Alma\'s own refusal', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.herdr.read', { paneId: '  ' }).catch((error: Error) => error.message), '终端会话 ID 不能为空')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.herdr.read', { paneId: 'hc:t9' }).catch((error: Error) => error.message), 'Herdr 离线，无法读取终端屏幕')

  const gone = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ error: { code: 'pane_not_found', message: 'no such pane' } })]])
  assert.equal(await gone.worker.request('alma.herdr.read', { paneId: 'hc:t9' }).catch((error: Error) => error.message), 'no such pane')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ error: { code: 'pane_not_found' } })]])
  assert.equal(await silent.worker.request('alma.herdr.read', { paneId: 'hc:t9' }).catch((error: Error) => error.message), 'Alma 无法读取这个终端会话')

  const broken = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ nothing: true })]])
  assert.equal(await broken.worker.request('alma.herdr.read', { paneId: 'hc:t9' }).catch((error: Error) => error.message), 'Alma 返回的终端屏幕无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.keys sends only the fixed key names, four at most, and maps herdr answers', async () => {
  let seen: any = null
  let count = 0
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/rpc$/, body => {
      seen = body
      count += 1
      return ok({ result: { ok: true } })
    }]
  ])
  // The panel may pass mixed case and surrounding spaces; herdr only ever sees lowercase names.
  assert.deepEqual(
    await entry.worker.request('alma.herdr.keys', { paneId: '  hc:t9  ', keys: ['enter', 'Ctrl+C', ' tab '] }),
    { paneId: 'hc:t9', keys: ['enter', 'ctrl+c', 'tab'] }
  )
  assert.deepEqual(seen, { method: 'pane.send_keys', params: { pane_id: 'hc:t9', keys: ['enter', 'ctrl+c', 'tab'] } })
  assert.equal(count, 1)

  // Every name on the fixed list is accepted, four at a time.
  await entry.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['up', 'down', 'left', 'right'] })
  assert.deepEqual(seen, { method: 'pane.send_keys', params: { pane_id: 'hc:t9', keys: ['up', 'down', 'left', 'right'] } })

  const before = count
  assert.equal(await entry.worker.request('alma.herdr.keys', bad<{ paneId: string; keys: string[] }>({ paneId: ' ', keys: ['enter'] })).catch((error: Error) => error.message), '终端会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.keys', bad<{ paneId: string; keys: string[] }>({ paneId: 'hc:t9', keys: [] })).catch((error: Error) => error.message), '先选择要发送的按键')
  assert.equal(await entry.worker.request('alma.herdr.keys', bad<{ paneId: string; keys: string[] }>({ paneId: 'hc:t9', keys: 'enter' })).catch((error: Error) => error.message), '先选择要发送的按键')
  assert.equal(await entry.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['enter', 'esc', 'tab', 'up', 'down'] }).catch((error: Error) => error.message), '一次最多发送 4 个按键')
  assert.equal(await entry.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['ctrl+z'] }).catch((error: Error) => error.message), '不支持的按键：ctrl+z')
  assert.equal(await entry.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: [''] }).catch((error: Error) => error.message), '不支持的按键：（空）')
  assert.equal(await entry.worker.request('alma.herdr.keys', bad<{ paneId: string; keys: string[] }>({ paneId: 'hc:t9', keys: [7] })).catch((error: Error) => error.message), '不支持的按键：（空）')
  // A refused key never reaches herdr.
  assert.equal(count, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.keys maps an offline herdr, pane_not_found, bad_request and a missing ok', async () => {
  const offline = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['enter'] }).catch((error: Error) => error.message), 'Herdr 离线，无法发送按键')

  const gone = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ error: { code: 'pane_not_found', message: 'no such pane' } })]])
  assert.equal(await gone.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['enter'] }).catch((error: Error) => error.message), '终端会话不存在，请刷新后重试')

  const badRequest = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ error: { code: 'bad_request', message: 'expected {pane_id, keys}' } })]])
  assert.equal(await badRequest.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['enter'] }).catch((error: Error) => error.message), 'expected {pane_id, keys}')
  const silentBad = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ error: { code: 'bad_request' } })]])
  assert.equal(await silentBad.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['enter'] }).catch((error: Error) => error.message), 'Alma 认为这个请求无效')

  // HTTP 200 without `result.ok:true` is a failure, not a success.
  const noOk = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({ result: {} })]])
  assert.equal(await noOk.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['enter'] }).catch((error: Error) => error.message), 'Alma 返回的按键结果无法读取')
  const empty = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/rpc$/, () => ok({})]])
  assert.equal(await empty.worker.request('alma.herdr.keys', { paneId: 'hc:t9', keys: ['enter'] }).catch((error: Error) => error.message), 'Alma 返回的按键结果无法读取')
})

test('alma.herdr.run proves a bare shell, types the command then presses Enter', async () => {
  const rpc: any[] = []
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/workspaces$/, () => ok({
      workspaces: [{
        workspace_id: 'hc:w1', label: 'Alma-work', folder: '/tmp/alma-work',
        chats: [
          { pane_id: 'hc:t1', agent: '', status: 'unknown' },
          { pane_id: 'hc:t2', agent: 'claude', status: 'idle' }
        ]
      }]
    })],
    [/^POST \/api\/herdr\/rpc$/, body => {
      rpc.push(body)
      return ok({ result: { ok: true } })
    }]
  ])
  const started = Date.now()
  const result = await entry.worker.request('alma.herdr.run', { paneId: '  hc:t1  ', text: '  npm test  ' })
  assert.deepEqual(result, { paneId: 'hc:t1', text: 'npm test' })
  // The text is typed first, then Enter after the same 150 ms pause Alma's answer route uses.
  assert.deepEqual(rpc, [
    { method: 'pane.send_text', params: { pane_id: 'hc:t1', text: 'npm test' } },
    { method: 'pane.send_keys', params: { pane_id: 'hc:t1', keys: ['enter'] } }
  ])
  assert.ok(Date.now() - started >= 140, 'the Enter key followed the text without the pause')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.run refuses an agent chat, a missing pane and bad text without sending anything', async () => {
  const rpc: any[] = []
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/workspaces$/, () => ok({
      workspaces: [{ workspace_id: 'hc:w1', chats: [{ pane_id: 'hc:t2', agent: 'claude', status: 'idle' }] }]
    })],
    [/^POST \/api\/herdr\/rpc$/, body => { rpc.push(body); return ok({ result: { ok: true } }) }]
  ])
  assert.equal(await entry.worker.request('alma.herdr.run', { paneId: 'hc:t2', text: 'echo hi' }).catch((error: Error) => error.message), '这个终端正在运行 agent，不能用「运行命令」；请用「发送任务」')
  assert.equal(await entry.worker.request('alma.herdr.run', { paneId: 'hc:t9', text: 'echo hi' }).catch((error: Error) => error.message), '终端会话不存在，请刷新后重试')
  assert.equal(await entry.worker.request('alma.herdr.run', { paneId: ' ', text: 'echo hi' }).catch((error: Error) => error.message), '终端会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.run', { paneId: 'hc:t2', text: '  ' }).catch((error: Error) => error.message), '命令 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.run', { paneId: 'hc:t2', text: 'x'.repeat(2001) }).catch((error: Error) => error.message), '命令太长了')
  // None of those refusals typed anything into a pane.
  assert.deepEqual(rpc, [])
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.run maps an offline herdr, pane_not_found, bad_request and a missing ok', async () => {
  const roster = (): Route => ok({
    workspaces: [{ workspace_id: 'hc:w1', chats: [{ pane_id: 'hc:t1', agent: null, status: 'unknown' }] }]
  })

  const offlineRoster = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/workspaces$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offlineRoster.worker.request('alma.herdr.run', { paneId: 'hc:t1', text: 'ls' }).catch((error: Error) => error.message), 'Herdr 离线，无法确认这个终端会话')

  const unreadableRoster = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/workspaces$/, () => ok({ workspaces: null })]])
  assert.equal(await unreadableRoster.worker.request('alma.herdr.run', { paneId: 'hc:t1', text: 'ls' }).catch((error: Error) => error.message), 'Alma 返回的终端工作区无法读取')

  const offlineRpc = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/workspaces$/, roster], [/^POST \/api\/herdr\/rpc$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable' } } })]])
  assert.equal(await offlineRpc.worker.request('alma.herdr.run', { paneId: 'hc:t1', text: 'ls' }).catch((error: Error) => error.message), 'Herdr 离线，无法在这台终端运行命令')

  const gone = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/workspaces$/, roster], [/^POST \/api\/herdr\/rpc$/, () => ok({ error: { code: 'pane_not_found' } })]])
  assert.equal(await gone.worker.request('alma.herdr.run', { paneId: 'hc:t1', text: 'ls' }).catch((error: Error) => error.message), '终端会话不存在，请刷新后重试')

  const badRequest = await mount([...catalogRoutes(), [/^GET \/api\/herdr\/workspaces$/, roster], [/^POST \/api\/herdr\/rpc$/, () => ok({ error: { code: 'bad_request', message: 'bad params' } })]])
  assert.equal(await badRequest.worker.request('alma.herdr.run', { paneId: 'hc:t1', text: 'ls' }).catch((error: Error) => error.message), 'bad params')

  // A send_text without ok:true must not be followed by Enter.
  const rpc: any[] = []
  const noOk = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/workspaces$/, roster],
    [/^POST \/api\/herdr\/rpc$/, body => { rpc.push(body); return ok({ result: body.method === 'pane.send_text' ? {} : { ok: true } }) }]
  ])
  assert.equal(await noOk.worker.request('alma.herdr.run', { paneId: 'hc:t1', text: 'ls' }).catch((error: Error) => error.message), 'Alma 返回的命令结果无法读取')
  assert.deepEqual(rpc.map(body => body.method), ['pane.send_text'])

  // A failed Enter is reported too, and nothing is retried.
  const rpc2: any[] = []
  const enterFails = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/herdr\/workspaces$/, roster],
    [/^POST \/api\/herdr\/rpc$/, body => {
      rpc2.push(body)
      return body.method === 'pane.send_keys' ? ok({ error: { code: 'bad_request' } }) : ok({ result: { ok: true } })
    }]
  ])
  assert.equal(await enterFails.worker.request('alma.herdr.run', { paneId: 'hc:t1', text: 'ls' }).catch((error: Error) => error.message), 'Alma 认为这个请求无效')
  assert.deepEqual(rpc2.map(body => body.method), ['pane.send_text', 'pane.send_keys'])
})


test('alma.herdr.send hands the task to the chosen pane and maps Alma\'s answer', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/task$/, body => {
      seen = body
      return ok({
        result: { pane_id: 'hc:t9', workspace_id: 'hc:w1', workspace: 'Alma-work', agent: 'claude', reused: true },
        line: 'continued hc:t9'
      })
    }]
  ])
  const sent = await entry.worker.request('alma.herdr.send', { paneId: '  hc:t9  ', text: '  继续跑测试  ' })
  assert.deepEqual(seen, { pane: 'hc:t9', text: '继续跑测试' })
  assert.deepEqual(sent, { paneId: 'hc:t9', workspaceId: 'hc:w1', workspace: 'Alma-work', agent: 'claude' })

  // A reply that names no pane still belongs to the pane that was asked; missing fields stay null.
  const silent = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ok({ result: {} })]])
  assert.deepEqual(await silent.worker.request('alma.herdr.send', { paneId: 'hc:t9', text: 'x' }), { paneId: 'hc:t9', workspaceId: null, workspace: null, agent: null })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.send names a missing pane or task, an offline herdr and Alma\'s refusal', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.herdr.send', { paneId: ' ', text: 'x' }).catch((error: Error) => error.message), '终端会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.send', { paneId: 'hc:t9', text: '  ' }).catch((error: Error) => error.message), '任务内容 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.send', { paneId: 'hc:t9', text: 'x'.repeat(20001) }).catch((error: Error) => error.message), '任务内容太长了')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.herdr.send', { paneId: 'hc:t9', text: 'x' }).catch((error: Error) => error.message), 'Herdr 离线，无法把任务交给这个会话')

  // A busy chat is Alma's HTTP 200 error object with the reason the person needs.
  const busy = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ok({ error: { code: 'busy', message: 'chat hc:t9 is busy' } })]])
  assert.equal(await busy.worker.request('alma.herdr.send', { paneId: 'hc:t9', text: 'x' }).catch((error: Error) => error.message), 'chat hc:t9 is busy')

  const blocked = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/task$/, () => ok({ error: { code: 'agent_blocked' } })]])
  assert.equal(await blocked.worker.request('alma.herdr.send', { paneId: 'hc:t9', text: 'x' }).catch((error: Error) => error.message), 'Alma 无法把任务交给这个会话')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.answer sends the chosen option, maps the answer and any next prompt', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/answer$/, body => {
      seen = body
      return ok({
        chosen: '2. No ',
        next: {
          question: ' Next? ',
          options: [
            { number: '1', label: ' A ', checked: true },
            { number: 2, label: '', checked: false },
            { number: 3, label: 'C', checked: null }
          ]
        }
      })
    }]
  ])
  const answer = await entry.worker.request('alma.herdr.answer', { paneId: ' hc:t9 ', option: 2, text: '  no thanks ', submit: false })
  assert.deepEqual(seen, { pane: 'hc:t9', option: 2, text: 'no thanks', submit: false })
  assert.deepEqual(answer, {
    chosen: '2. No',
    next: { question: 'Next?', options: [{ number: 1, label: 'A', checked: true }, { number: 3, label: 'C', checked: null }] }
  })

  // 提交 presses Enter with no option and no words.
  const submitted = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/answer$/, body => { seen = body; return ok({}) }]])
  assert.deepEqual(await submitted.worker.request('alma.herdr.answer', { paneId: 'hc:t9', submit: true }), { chosen: null, next: null })
  assert.deepEqual(seen, { pane: 'hc:t9', submit: true })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.answer names a missing pane or answer, a bad option number, an offline herdr and Alma\'s refusal', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.herdr.answer', { paneId: ' ', option: 1 }).catch((error: Error) => error.message), '终端会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.answer', { paneId: 'hc:t9' }).catch((error: Error) => error.message), '先选一个选项编号，或直接提交')
  assert.equal(await entry.worker.request('alma.herdr.answer', { paneId: 'hc:t9', option: 0 }).catch((error: Error) => error.message), '选项编号看起来不对')
  assert.equal(await entry.worker.request('alma.herdr.answer', { paneId: 'hc:t9', option: 21 }).catch((error: Error) => error.message), '选项编号看起来不对')
  assert.equal(await entry.worker.request('alma.herdr.answer', { paneId: 'hc:t9', option: 1.5 }).catch((error: Error) => error.message), '选项编号看起来不对')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/answer$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.herdr.answer', { paneId: 'hc:t9', submit: true }).catch((error: Error) => error.message), 'Herdr 离线，无法回答这个会话')

  const noPrompt = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/answer$/, () => ok({ error: { code: 'no_prompt', message: 'no choice is waiting on hc:t9' } })]])
  assert.equal(await noPrompt.worker.request('alma.herdr.answer', { paneId: 'hc:t9', submit: true }).catch((error: Error) => error.message), 'no choice is waiting on hc:t9')

  const bad = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/answer$/, () => ok({ error: { code: 'bad_answer', message: 'option 9 is not on screen' }, prompt: 'ignored' })]])
  assert.equal(await bad.worker.request('alma.herdr.answer', { paneId: 'hc:t9', option: 9 }).catch((error: Error) => error.message), 'option 9 is not on screen')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.close closes the pane and reports whether its workspace went with it', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/close$/, body => {
      seen = body
      return ok({ closed_workspace: true, workspace: 'Alma-work' })
    }]
  ])
  const closed = await entry.worker.request('alma.herdr.close', { paneId: '  hc:t9 ' })
  assert.deepEqual(seen, { pane: 'hc:t9' })
  assert.deepEqual(closed, { paneId: 'hc:t9', closedWorkspace: true, workspace: 'Alma-work', kept: null })

  // A workspace with other chats, or one Alma did not open for this chat, stays open.
  const kept = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/close$/, () => ok({ workspace: 'Alma-work', kept: 'other_chats' })]])
  assert.deepEqual(await kept.worker.request('alma.herdr.close', { paneId: 'hc:t9' }), { paneId: 'hc:t9', closedWorkspace: false, workspace: 'Alma-work', kept: 'other_chats' })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.close names a missing pane, an offline herdr and Alma\'s refusal', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.herdr.close', { paneId: '  ' }).catch((error: Error) => error.message), '终端会话 ID 不能为空')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/close$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.herdr.close', { paneId: 'hc:t9' }).catch((error: Error) => error.message), 'Herdr 离线，无法关闭这个会话')

  const gone = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/close$/, () => ok({ error: { code: 'pane_not_found', message: 'no such pane' } })]])
  assert.equal(await gone.worker.request('alma.herdr.close', { paneId: 'hc:t9' }).catch((error: Error) => error.message), 'no such pane')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/close$/, () => ok({ error: { code: 'pane_not_found' } })]])
  assert.equal(await silent.worker.request('alma.herdr.close', { paneId: 'hc:t9' }).catch((error: Error) => error.message), 'Alma 无法关闭这个会话')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.follow carries the chosen Alma thread and a trimmed task; stop sends only the pane', async () => {
  let seen: any = null
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/follow$/, body => {
      seen = body
      return ok({ ok: true, followed: true })
    }]
  ])
  const followed = await entry.worker.request('alma.herdr.follow', { paneId: '  hc:t1 ', threadId: '  personal ', task: '  等它跑完测试  ' })
  assert.deepEqual(seen, { pane: 'hc:t1', task: '等它跑完测试', thread_id: 'personal' })
  assert.deepEqual(followed, { paneId: 'hc:t1', followed: true })

  // Stopping takes the pane alone: no task, no thread, and whatever stale values a caller sends.
  const stopped = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/herdr\/follow$/, body => {
      seen = body
      return ok({ ok: true, followed: false })
    }]
  ])
  assert.deepEqual(await stopped.worker.request('alma.herdr.follow', { paneId: 'hc:t1', stop: true, task: '旧任务', threadId: 't1' }), { paneId: 'hc:t1', followed: false })
  assert.deepEqual(seen, { pane: 'hc:t1', stop: true })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.herdr.follow names a missing pane, task or thread, long words, and Alma\'s refusals', async () => {
  const entry = await mount([...catalogRoutes()])
  assert.equal(await entry.worker.request('alma.herdr.follow', { paneId: '  ', threadId: 'personal', task: 'x' }).catch((error: Error) => error.message), '终端会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.herdr.follow', { paneId: 'hc:t1', threadId: 'personal', task: '   ' }).catch((error: Error) => error.message), '先写下这个会话在做什么、什么算完成')
  assert.equal(await entry.worker.request('alma.herdr.follow', { paneId: 'hc:t1', threadId: 'personal', task: 'x'.repeat(20001) }).catch((error: Error) => error.message), '跟随说明太长了')
  assert.equal(await entry.worker.request('alma.herdr.follow', { paneId: 'hc:t1', task: 'x' }).catch((error: Error) => error.message), '先选择一个可跟随的 Alma 会话')
  assert.equal(await entry.worker.request('alma.herdr.follow', { paneId: 'hc:t1', threadId: 'bad id', task: 'x' }).catch((error: Error) => error.message), 'Alma 会话 ID 无效')

  const offline = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/follow$/, () => ({ status: 502, body: { error: { code: 'herdr_unavailable', message: 'herdr is not running' } } })]])
  assert.equal(await offline.worker.request('alma.herdr.follow', { paneId: 'hc:t1', threadId: 'personal', task: 'x' }).catch((error: Error) => error.message), 'Herdr 离线，无法跟随这个会话')

  const missingThread = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/follow$/, () => ok({ error: { code: 'missing_thread', message: 'missing ALMA_THREAD_ID' } })]])
  assert.equal(await missingThread.worker.request('alma.herdr.follow', { paneId: 'hc:t1', threadId: 'personal', task: 'x' }).catch((error: Error) => error.message), 'Alma 没有收到可跟随的会话，请重新选择一个 Alma 会话')

  const ineligible = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/follow$/, () => ok({ error: { code: 'not_followed', message: 'only the personal agent can follow' } })]])
  assert.equal(await ineligible.worker.request('alma.herdr.follow', { paneId: 'hc:t1', threadId: 't1', task: 'x' }).catch((error: Error) => error.message), '这个 Alma 会话不能跟随终端：只有个人助手的会话可以跟随')

  const refused = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/follow$/, () => ok({ error: { code: 'pane_not_found', message: 'no chat hc:t9' } })]])
  assert.equal(await refused.worker.request('alma.herdr.follow', { paneId: 'hc:t9', threadId: 'personal', task: 'x' }).catch((error: Error) => error.message), 'no chat hc:t9')

  const silent = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/follow$/, () => ok({ error: { code: 'pane_not_found' } })]])
  assert.equal(await silent.worker.request('alma.herdr.follow', { paneId: 'hc:t9', threadId: 'personal', task: 'x' }).catch((error: Error) => error.message), 'Alma 无法跟随这个会话')
  assert.equal(await silent.worker.request('alma.herdr.follow', { paneId: 'hc:t9', stop: true }).catch((error: Error) => error.message), 'Alma 无法停止跟随这个会话')

  const unreadable = await mount([...catalogRoutes(), [/^POST \/api\/herdr\/follow$/, () => ok({})]])
  assert.equal(await unreadable.worker.request('alma.herdr.follow', { paneId: 'hc:t1', threadId: 'personal', task: 'x' }).catch((error: Error) => error.message), 'Alma 返回的跟随结果无法读取')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.thread.context asks for the chosen model, falls back to the thread model, and clamps', async () => {
  const usage = { threadId: 't1', usagePercent: 12.34, totalTokens: 129000, contextWindow: 1048576, outputReserve: 32000 }
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/threads\/t1$/, () => ok({ ...threads[0], model: 'p:m1' })],
    [/^GET \/api\/threads\/t1\/context-usage$/, (body, url) => {
      assert.equal(url.searchParams.get('model'), 'p:m1')
      return ok(usage)
    }],
    [/^GET \/api\/threads\/t2\/context-usage$/, (body, url) => {
      assert.equal(url.searchParams.get('model'), 'q:m2')
      return ok({ ...usage, usagePercent: 150, totalTokens: -3, contextWindow: 0, outputReserve: null })
    }],
    [/^GET \/api\/threads\/bare\/context-usage$/, () => ok(usage)],
    [/^GET \/api\/threads\/bare$/, () => ok({ id: 'bare', model: null })],
    [/^GET \/api\/threads\/gone\/context-usage$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^GET \/api\/threads\/gone$/, () => ok({ error: 'Thread not found' }, 404)]
  ])
  // An explicit model is used as given; the thread's own model is only read when none is passed.
  const first = await entry.worker.request('alma.thread.context', { threadId: 't1' })
  assert.deepEqual(first, { usagePercent: 12.34, totalTokens: 129000, contextWindow: 1048576, outputReserve: 32000 })
  const explicit = await entry.worker.request('alma.thread.context', { threadId: 't2', model: 'q:m2' })
  assert.deepEqual(explicit, { usagePercent: 100, totalTokens: 0, contextWindow: 0, outputReserve: 0 })
  assert.equal(await entry.worker.request('alma.thread.context', { threadId: 'bare' }).catch((error: Error) => error.message), '这个会话还没有模型')
  assert.equal(await entry.worker.request('alma.thread.context', { threadId: 'gone' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  assert.equal(await entry.worker.request('alma.thread.context', bad<{ threadId: string }>({ threadId: ' ' })).catch((error: Error) => error.message), '会话 ID 不能为空')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.thread.activity reads five GETs, bounds each list, and never returns file content', async () => {
  const files = Array.from({ length: 22 }, (_, index) => ({
    // Oldest first, as Alma returns them: the mapping must reverse into newest-first.
    type: index % 3 === 0 ? 'edit' : 'write',
    filePath: `  /tmp/f${index}.txt  `,
    content: `SECRET-CONTENT-${index}`,
    previousContent: `SECRET-PREVIOUS-${index}`,
    oldString: `SECRET-OLD-${index}`,
    newString: `SECRET-NEW-${index}`,
    toolCallId: `SECRET-TOOL-${index}`,
    messageId: `SECRET-MESSAGE-${index}`,
    bytesWritten: index % 4 === 0 ? -5 : index * 10,
    timestamp: `2026-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`
  }))
  const subagents = Array.from({ length: 12 }, (_, index) => ({
    context: { taskId: `task-${index}`, threadId: 't1' },
    lastSeq: index % 3 === 0 ? 'nope' : index,
    message: { parts: [
      { type: 'text', text: `line one\t${index}\nline two\u0000` },
      { type: 'tool', text: 'ignored' },
      { type: 'text', text: 'x'.repeat(300) }
    ] }
  }))
  const missions = [
    { id: 'm-old', title: '  Old  ', status: 'failed', updatedAt: '2026-01-01T00:00:00.000Z',
      summary: { totalRuns: 2, completedRuns: 0, failedRuns: 2, activeRuns: -3 },
      runs: [{ agentName: 'A', status: 'failed', updatedAt: '2026-01-01T00:00:00.000Z' }, { agentName: 'B', status: 'done', updatedAt: '2026-01-02T00:00:00.000Z' }] },
    ...Array.from({ length: 6 }, (_, index) => ({
      id: `m-${index}`, title: `Mission ${index}`, status: 'running', updatedAt: `2026-02-0${index + 1}T00:00:00.000Z`,
      summary: { totalRuns: 3, completedRuns: 1, failedRuns: 1, activeRuns: 1 },
      runs: [{ agentName: `Agent ${index}`, status: 'running', updatedAt: `2026-02-0${index + 1}T00:00:00.000Z` }]
    }))
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/threads\/t1\/run-status$/, () => ok({
      busy: true, state: 'running',
      activity: { generating: true, sending: 2, queuedSteers: 3, pendingResumes: 1, backgroundShells: 2, backgroundTasks: 4, goalRunning: true },
      endedAt: null
    })],
    [/^GET \/api\/threads\/t1\/diff-stats$/, () => ok({ additions: 12, deletions: 3, filesChanged: 5 })],
    [/^GET \/api\/threads\/t1\/file-writes$/, () => ok({ fileWrites: files })],
    [/^GET \/api\/threads\/t1\/subagents\/live$/, () => ok(subagents)],
    [/^GET \/api\/threads\/t1\/agent-crew$/, () => ok({ missions })],
    [/^GET \/api\/threads\/t1\/goal$/, () => ok({
      active: true,
      goal: {
        condition: '  ship the release  ',
        setAt: '2026-02-01T00:00:00.000Z',
        turnsEvaluated: 4,
        tokensSpent: 1200,
        lastReason: 'need\nthe changelog',
        achievedAt: null,
        pausedAt: null,
        internal: 'SECRET-GOAL'
      }
    })],
    [/^GET \/api\/threads\/t1\/loop$/, () => ok({
      active: true,
      loop: {
        prompt: '  re-check the build  ',
        intervalMs: 1_800_000,
        startedAt: '2026-02-01T01:00:00.000Z',
        lastFiredAt: '2026-02-01T02:00:00.000Z',
        iterations: 3,
        stoppedAt: null,
        stoppedReason: null,
        internal: 'SECRET-LOOP'
      }
    })],
    [/^GET \/api\/threads\/old\/run-status$/, () => ok({ busy: false, state: 'done', activity: {}, endedAt: '2026-01-01T00:00:00.000Z' })],
    [/^GET \/api\/threads\/old\/diff-stats$/, () => ok({ additions: 0, deletions: 0, filesChanged: 0 })],
    [/^GET \/api\/threads\/old\/file-writes$/, () => ok({ error: 'Not found' }, 404)],
    [/^GET \/api\/threads\/old\/subagents\/live$/, () => ok({ error: 'Not found' }, 404)],
    [/^GET \/api\/threads\/old\/agent-crew$/, () => ok({ error: 'Not found' }, 404)],
    [/^GET \/api\/threads\/old\/goal$/, () => ok({ error: 'Not found' }, 404)],
    [/^GET \/api\/threads\/old\/loop$/, () => ok({ error: 'Not found' }, 404)],
    // A newer Alma that has neither a goal nor a loop answers with the null member, not a 404.
    [/^GET \/api\/threads\/empty\/run-status$/, () => ok({ busy: false, state: 'done', activity: {} })],
    [/^GET \/api\/threads\/empty\/diff-stats$/, () => ok({ additions: 0, deletions: 0, filesChanged: 0 })],
    [/^GET \/api\/threads\/empty\/goal$/, () => ok({ goal: null, active: false })],
    [/^GET \/api\/threads\/empty\/loop$/, () => ok({ loop: null, active: false })],
    // The three interval shapes the panel labels.
    [/^GET \/api\/threads\/hours\/run-status$/, () => ok({ busy: false, state: 'done', activity: {} })],
    [/^GET \/api\/threads\/hours\/diff-stats$/, () => ok({ additions: 0, deletions: 0, filesChanged: 0 })],
    [/^GET \/api\/threads\/hours\/loop$/, () => ok({ active: true, loop: { prompt: 'hourly', intervalMs: 7_200_000, iterations: 1 } })],
    [/^GET \/api\/threads\/days\/run-status$/, () => ok({ busy: false, state: 'done', activity: {} })],
    [/^GET \/api\/threads\/days\/diff-stats$/, () => ok({ additions: 0, deletions: 0, filesChanged: 0 })],
    [/^GET \/api\/threads\/days\/loop$/, () => ok({ active: false, loop: { prompt: 'daily', intervalMs: 86_400_000, iterations: 2, stoppedAt: '2026-02-02T00:00:00.000Z', stoppedReason: '  done  ' } })],
    // A paused goal still reports active in Alma's own reply; the mapping reads pausedAt instead.
    [/^GET \/api\/threads\/paused\/run-status$/, () => ok({ busy: false, state: 'done', activity: {} })],
    [/^GET \/api\/threads\/paused\/diff-stats$/, () => ok({ additions: 0, deletions: 0, filesChanged: 0 })],
    [/^GET \/api\/threads\/paused\/goal$/, () => ok({ active: true, goal: { condition: 'wait', pausedAt: '2026-02-03T00:00:00.000Z', achievedAt: null, turnsEvaluated: -2, tokensSpent: 'nope' } })],
    [/^GET \/api\/threads\/gone\/run-status$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^GET \/api\/threads\/gone\/diff-stats$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^GET \/api\/threads\/nodiff\/run-status$/, () => ok({ busy: false, state: 'done', activity: {} })],
    [/^GET \/api\/threads\/nodiff\/diff-stats$/, () => ok({ error: 'Thread not found' }, 404)]
  ])
  const activity = await entry.worker.request('alma.thread.activity', { threadId: 't1' }) as any
  // Every request is a GET on its exact path, and only the seven reads happen.
  const paths = entry.calls.filter(call => call.path.startsWith('/api/threads/t1/')).map(call => `${call.method} ${call.path}`)
  assert.deepEqual(paths, [
    'GET /api/threads/t1/run-status',
    'GET /api/threads/t1/diff-stats',
    'GET /api/threads/t1/file-writes',
    'GET /api/threads/t1/subagents/live',
    'GET /api/threads/t1/agent-crew',
    'GET /api/threads/t1/goal',
    'GET /api/threads/t1/loop'
  ])
  assert.ok(entry.calls.every(call => call.method === 'GET'))
  // Run-status, activity counters and diff numbers map through.
  assert.equal(activity.busy, true)
  assert.equal(activity.state, 'running')
  assert.equal(activity.generating, true)
  assert.equal(activity.backgroundShells, 2)
  assert.equal(activity.backgroundTasks, 4)
  assert.equal(activity.queuedSteers, 3)
  assert.equal(activity.pendingResumes, 1)
  assert.equal(activity.goalRunning, true)
  assert.equal(activity.endedAt, null)
  assert.deepEqual(activity.diff, { additions: 12, deletions: 3, filesChanged: 5 })
  // Files: newest first, capped at 20, truncated, and no tool text ever reaches the result.
  assert.equal(activity.files.length, 20)
  assert.equal(activity.truncated.files, true)
  assert.equal(activity.files[0].filePath, '/tmp/f21.txt')
  assert.equal(activity.files.at(-1).filePath, '/tmp/f2.txt')
  assert.equal(activity.files[0].bytes, 210)
  assert.equal(activity.files[0].at, Date.parse('2026-01-22T00:00:00.000Z'))
  assert.equal(activity.files.find((file: any) => file.filePath === '/tmp/f4.txt').bytes, null)
  assert.ok(activity.files.every((file: any) => file.type === 'write' || file.type === 'edit'))
  assert.ok(!JSON.stringify(activity).includes('SECRET'))
  // Subagents: capped at 10, text parts joined, control characters flattened, truncated.
  assert.equal(activity.subagents.length, 10)
  assert.equal(activity.truncated.subagents, true)
  assert.equal(activity.subagents[0].taskId, 'task-0')
  assert.equal(activity.subagents[0].lastSeq, null)
  assert.ok(activity.subagents[0].preview.startsWith('line one 0 line two'))
  assert.ok(!/[\u0000-\u001f]/.test(activity.subagents[0].preview))
  assert.ok(activity.subagents[0].preview.length <= 200)
  assert.equal(activity.subagents[1].lastSeq, 1)
  // Missions: newest by updatedAt, capped at 5, counts clamped, latest run chosen by its own time.
  assert.equal(activity.missions.length, 5)
  assert.equal(activity.truncated.missions, true)
  assert.equal(activity.missions[0].id, 'm-5')
  assert.equal(activity.missions[0].latestAgent, 'Agent 5')
  assert.equal(activity.missions[0].latestStatus, 'running')
  // Goal: text trimmed and bounded, state from Alma's own stamps, counters clamped, one-line reason.
  assert.deepEqual(activity.goal, {
    condition: 'ship the release',
    active: true,
    paused: false,
    achieved: false,
    setAt: Date.parse('2026-02-01T00:00:00.000Z'),
    turnsEvaluated: 4,
    tokensSpent: 1200,
    lastReason: 'need the changelog',
    achievedAt: null,
    pausedAt: null
  })
  // Loop: prompt trimmed, interval labelled from its milliseconds, timestamps as milliseconds.
  assert.deepEqual(activity.loop, {
    prompt: 're-check the build',
    active: true,
    intervalMs: 1_800_000,
    interval: '30m',
    startedAt: Date.parse('2026-02-01T01:00:00.000Z'),
    lastFiredAt: Date.parse('2026-02-01T02:00:00.000Z'),
    iterations: 3,
    stoppedAt: null,
    stopReason: ''
  })
  const old = (await entry.worker.request('alma.thread.activity', { threadId: 'gone' }).catch((error: Error) => error.message))
  assert.equal(old, '会话不存在或已被删除')
  // An older Alma without the extras still returns run status and diff, and has no goal or loop.
  const older = await entry.worker.request('alma.thread.activity', { threadId: 'old' }) as any
  assert.deepEqual(older.files, [])
  assert.deepEqual(older.subagents, [])
  assert.deepEqual(older.missions, [])
  assert.equal(older.goal, null)
  assert.equal(older.loop, null)
  assert.deepEqual(older.truncated, { files: false, subagents: false, missions: false })
  assert.equal(older.endedAt, '2026-01-01T00:00:00.000Z')
  // A null goal/loop reply is the normal empty state, not a failure.
  const empty = await entry.worker.request('alma.thread.activity', { threadId: 'empty' }) as any
  assert.equal(empty.goal, null)
  assert.equal(empty.loop, null)
  // Interval labels: whole hours and whole days win over minutes.
  const hours = await entry.worker.request('alma.thread.activity', { threadId: 'hours' }) as any
  assert.equal(hours.loop.interval, '2h')
  const days = await entry.worker.request('alma.thread.activity', { threadId: 'days' }) as any
  assert.equal(days.loop.interval, '1d')
  assert.equal(days.loop.active, false)
  assert.equal(days.loop.stopReason, 'done')
  assert.equal(days.loop.stoppedAt, Date.parse('2026-02-02T00:00:00.000Z'))
  // A paused goal keeps Alma's active:true but maps paused from pausedAt; counters clamp.
  const paused = await entry.worker.request('alma.thread.activity', { threadId: 'paused' }) as any
  assert.equal(paused.goal.active, true)
  assert.equal(paused.goal.paused, true)
  assert.equal(paused.goal.achieved, false)
  assert.equal(paused.goal.turnsEvaluated, 0)
  assert.equal(paused.goal.tokensSpent, 0)
  // A missing diff-stats fails the whole read.
  assert.equal(await entry.worker.request('alma.thread.activity', { threadId: 'nodiff' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  // An invalid id makes zero requests.
  const before = entry.calls.length
  assert.equal(await entry.worker.request('alma.thread.activity', bad<{ threadId: string }>({ threadId: ' ' })).catch((error: Error) => error.message), '会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.thread.activity', bad<{ threadId: string }>({ threadId: 42 })).catch((error: Error) => error.message), '会话 ID 不能为空')
  assert.equal(entry.calls.length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.thread.goal.paused re-reads then PUTs the condition; clear and loop.stop DELETE', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/threads\/t1\/goal$/, () => ok({ active: true, goal: { condition: ' ship it ', pausedAt: null, achievedAt: null, turnsEvaluated: 2, tokensSpent: 10 } })],
    [/^PUT \/api\/threads\/t1\/goal$/, body => {
      assert.deepEqual(body, { condition: 'ship it', paused: true })
      return ok({ goal: { condition: 'ship it', pausedAt: '2026-02-04T00:00:00.000Z', achievedAt: null, turnsEvaluated: 2, tokensSpent: 10, lastReason: ' paused by hand ' }, started: false })
    }],
    [/^GET \/api\/threads\/t1\/goal$/, () => ok({ active: true, goal: { condition: 'ship it', pausedAt: '2026-02-04T00:00:00.000Z', achievedAt: null, turnsEvaluated: 2, tokensSpent: 10, lastReason: ' paused by hand ' } })],
    [/^DELETE \/api\/threads\/t1\/goal$/, () => ok({ cleared: ' ship it ' })],
    [/^DELETE \/api\/threads\/t1\/loop$/, () => ok({ stopped: ' re-check ' })],
    // A thread with no goal: the GET answers null and no PUT may follow.
    [/^GET \/api\/threads\/nogoal\/goal$/, () => ok({ goal: null, active: false })],
    [/^PUT \/api\/threads\/nogoal\/goal$/, () => { throw new Error('no PUT should reach a thread without a goal') }],
    // An empty condition is treated the same as no goal.
    [/^GET \/api\/threads\/blank\/goal$/, () => ok({ active: false, goal: { condition: '   ', pausedAt: null, achievedAt: null } })],
    [/^PUT \/api\/threads\/blank\/goal$/, () => { throw new Error('no PUT should reach a goal with no condition') }],
    // A cleared goal with nothing to clear, and a loop that was already stopped, both answer null.
    [/^DELETE \/api\/threads\/none\/goal$/, () => ok({ cleared: null })],
    [/^DELETE \/api\/threads\/none\/loop$/, () => ok({ stopped: null })],
    [/^GET \/api\/threads\/gone\/goal$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^DELETE \/api\/threads\/gone\/goal$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^DELETE \/api\/threads\/gone\/loop$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^GET \/api\/threads\/bad\/goal$/, () => ok({ active: true, goal: { condition: 'x', pausedAt: null } })],
    [/^PUT \/api\/threads\/bad\/goal$/, () => ok({ error: { code: 'bad_request', message: 'goal is achieved' } }, 400)]
  ])
  // Pause: the GET comes first, then the PUT carrying the server's own condition.
  const paused = await entry.worker.request('alma.thread.goal.paused', { threadId: 't1', paused: true })
  assert.deepEqual(paused, {
    goal: {
      condition: 'ship it', active: true, paused: true, achieved: false, setAt: null,
      turnsEvaluated: 2, tokensSpent: 10, lastReason: 'paused by hand',
      achievedAt: null, pausedAt: Date.parse('2026-02-04T00:00:00.000Z')
    }
  })
  assert.deepEqual(
    entry.calls.filter(call => call.path.startsWith('/api/threads/t1/')).map(call => `${call.method} ${call.path}`),
    ['GET /api/threads/t1/goal', 'PUT /api/threads/t1/goal', 'GET /api/threads/t1/goal']
  )
  // Clear and stop: one DELETE each, and the string Alma answered is kept as the confirmation.
  assert.deepEqual(await entry.worker.request('alma.thread.goal.clear', { threadId: 't1' }), { cleared: 'ship it' })
  assert.deepEqual(await entry.worker.request('alma.thread.loop.stop', { threadId: 't1' }), { stopped: 're-check' })
  assert.deepEqual(await entry.worker.request('alma.thread.goal.clear', { threadId: 'none' }), { cleared: null })
  assert.deepEqual(await entry.worker.request('alma.thread.loop.stop', { threadId: 'none' }), { stopped: null })
  assert.deepEqual(entry.calls.filter(call => call.path.startsWith('/api/threads/t1/')).slice(-2).map(call => `${call.method} ${call.path}`), [
    'DELETE /api/threads/t1/goal', 'DELETE /api/threads/t1/loop'
  ])
  // A thread with no goal is refused before anything is written.
  const before = entry.calls.length
  assert.equal(await entry.worker.request('alma.thread.goal.paused', { threadId: 'nogoal', paused: true }).catch((error: Error) => error.message), '还没有目标')
  assert.equal(await entry.worker.request('alma.thread.goal.paused', { threadId: 'blank', paused: false }).catch((error: Error) => error.message), '还没有目标')
  assert.deepEqual(entry.calls.slice(before).map(call => `${call.method} ${call.path}`), [
    'GET /api/threads/nogoal/goal', 'GET /api/threads/blank/goal'
  ])
  // A 404 is the conversation being gone, for the read and for both deletes.
  assert.equal(await entry.worker.request('alma.thread.goal.paused', { threadId: 'gone', paused: true }).catch((error: Error) => error.message), '会话不存在或已被删除')
  assert.equal(await entry.worker.request('alma.thread.goal.clear', { threadId: 'gone' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  assert.equal(await entry.worker.request('alma.thread.loop.stop', { threadId: 'gone' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  // A 400 keeps Alma's own reason after a Chinese lead-in.
  assert.equal(
    await entry.worker.request('alma.thread.goal.paused', { threadId: 'bad', paused: true }).catch((error: Error) => error.message),
    'Alma 无法修改目标：goal is achieved'
  )
  // An invalid id makes zero requests for all three.
  const none = entry.calls.length
  for (const name of ['alma.thread.goal.paused', 'alma.thread.goal.clear', 'alma.thread.loop.stop'] as const) {
    const input = name === 'alma.thread.goal.paused' ? bad<{ threadId: string; paused: boolean }>({ threadId: ' ', paused: true }) : bad<{ threadId: string }>({ threadId: 42 })
    assert.equal(await entry.worker.request(name, input).catch((error: Error) => error.message), '会话 ID 不能为空')
  }
  assert.equal(entry.calls.length, none)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.thread.goal.set PUTs the condition, reads active back, and keeps Alma errors', async () => {
  let puts = 0
  const goal = {
    condition: 'ship it', setAt: '2026-02-01T00:00:00.000Z', turnsEvaluated: 0, tokensSpent: 0,
    lastReason: ' started by hand ', achievedAt: null, pausedAt: null
  }
  const entry = await mount([
    ...catalogRoutes(),
    [/^PUT \/api\/threads\/t1\/goal$/, body => {
      puts += 1
      assert.deepEqual(body, puts === 1 ? { condition: 'ship it' } : { condition: 'ship it twice', edit: true })
      return ok({ goal: puts === 1 ? goal : { ...goal, condition: 'ship it twice' }, started: puts === 1 })
    }],
    [/^GET \/api\/threads\/t1\/goal$/, () => ok({ active: true, goal })],
    [/^PUT \/api\/threads\/gone\/goal$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^PUT \/api\/threads\/bad\/goal$/, () => ok({ error: { code: 'bad_request', message: 'goal is achieved' } }, 400)],
    // An empty condition and an invalid id must not reach Alma at all.
    [/^PUT \/api\/threads\/empty\/goal$/, () => { throw new Error('no PUT should reach an empty condition') }],
    [/^PUT \/api\/threads\/\s\/goal$/, () => { throw new Error('no PUT should reach a blank thread id') }]
  ])
  // A creation PUT carries only the trimmed condition; the PUT answer has no `active`, so a GET
  // follows for that flag, and Alma's own `started` passes through.
  const created = await entry.worker.request('alma.thread.goal.set', { threadId: 't1', condition: '  ship it  ' }) as any
  assert.deepEqual(created, {
    goal: {
      condition: 'ship it', active: true, paused: false, achieved: false,
      setAt: Date.parse('2026-02-01T00:00:00.000Z'), turnsEvaluated: 0, tokensSpent: 0,
      lastReason: 'started by hand', achievedAt: null, pausedAt: null
    },
    started: true
  })
  assert.deepEqual(
    entry.calls.filter(call => call.path.startsWith('/api/threads/t1/')).map(call => `${call.method} ${call.path}`),
    ['PUT /api/threads/t1/goal', 'GET /api/threads/t1/goal']
  )
  // Editing sends the flag and starts no turn.
  const edited = await entry.worker.request('alma.thread.goal.set', { threadId: 't1', condition: ' ship it twice ', edit: true }) as any
  assert.equal(edited.goal.condition, 'ship it twice')
  assert.equal(edited.goal.active, true)
  assert.equal(edited.started, false)
  assert.deepEqual(
    entry.calls.filter(call => call.path.startsWith('/api/threads/t1/')).slice(-2).map(call => `${call.method} ${call.path}`),
    ['PUT /api/threads/t1/goal', 'GET /api/threads/t1/goal']
  )
  // An empty condition is refused before any request; so is a blank id.
  const before = entry.calls.length
  assert.equal(
    await entry.worker.request('alma.thread.goal.set', { threadId: 'empty', condition: '   ' }).catch((error: Error) => error.message),
    '目标条件不能为空'
  )
  assert.equal(
    await entry.worker.request('alma.thread.goal.set', bad<{ threadId: string; condition: string }>({ threadId: ' ', condition: 'x' })).catch((error: Error) => error.message),
    '会话 ID 不能为空'
  )
  assert.equal(entry.calls.length, before)
  // A 404 is the conversation being gone; a 400 keeps Alma's own reason.
  assert.equal(
    await entry.worker.request('alma.thread.goal.set', { threadId: 'gone', condition: 'x' }).catch((error: Error) => error.message),
    '会话不存在或已被删除'
  )
  assert.equal(
    await entry.worker.request('alma.thread.goal.set', { threadId: 'bad', condition: 'x' }).catch((error: Error) => error.message),
    'Alma 无法设定目标：goal is achieved'
  )
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.thread.loop.start clamps to whole minutes; todos are bounded and counted', async () => {
  const loopReply = (prompt: string, intervalMs: number) => ({
    prompt, intervalMs, startedAt: '2026-02-01T01:00:00.000Z', lastFiredAt: null,
    iterations: 0, stoppedAt: null, stoppedReason: null
  })
  const todoRows = [
    { content: '  first\nline  ', status: 'completed' },
    { content: 'second', status: 'in_progress' },
    { content: 'third', status: 'weird' },
    { content: 'x'.repeat(500), status: 'pending' },
    ...Array.from({ length: 101 }, (_, index) => ({ content: `row ${index}`, status: 'pending' }))
  ]
  const entry = await mount([
    ...catalogRoutes(),
    // 90 s rounds to two minutes; 100 000 000 ms clamps to one day; NaN falls back to ten minutes.
    [/^PUT \/api\/threads\/t1\/loop$/, body => {
      assert.deepEqual(body, { prompt: 'check the build', intervalMs: 120000 })
      return ok({ loop: loopReply('check the build', 120000), interval: '2m' })
    }],
    [/^PUT \/api\/threads\/t2\/loop$/, body => {
      assert.deepEqual(body, { prompt: 'check the build', intervalMs: 86400000 })
      return ok({ loop: loopReply('check the build', 86400000), interval: '1d' })
    }],
    [/^PUT \/api\/threads\/t3\/loop$/, body => {
      assert.deepEqual(body, { prompt: 'check the build', intervalMs: 600000 })
      // Alma sending no label makes the worker draw the clamped value itself.
      return ok({ loop: loopReply('check the build', 600000), interval: '' })
    }],
    [/^PUT \/api\/threads\/none\/loop$/, body => {
      assert.deepEqual(body, { prompt: 'nothing', intervalMs: 900000 })
      return ok({ loop: loopReply('nothing', 900000) })
    }],
    [/^PUT \/api\/threads\/gone\/loop$/, () => ok({ error: 'Thread not found' }, 404)],
    [/^PUT \/api\/threads\/bad\/loop$/, () => ok({ error: { code: 'bad_request', message: 'interval is invalid' } }, 400)],
    [/^GET \/api\/todos$/, (_body, url) => {
      const id = url.searchParams.get('threadId')
      if (id === 'gone') return ok({ error: 'Thread not found' }, 404)
      if (id === 'missing') return ok({})
      return ok({ todos: todoRows })
    }]
  ])
  const started = await entry.worker.request('alma.thread.loop.start', { threadId: 't1', prompt: '  check the build  ', intervalMs: 90000 }) as any
  assert.equal(started.loop.active, true)
  assert.equal(started.loop.prompt, 'check the build')
  assert.equal(started.loop.intervalMs, 120000)
  assert.equal(started.interval, '2m')
  assert.deepEqual(
    entry.calls.filter(call => call.path.startsWith('/api/threads/t1/')).map(call => `${call.method} ${call.path}`),
    ['PUT /api/threads/t1/loop']
  )
  assert.equal((await entry.worker.request('alma.thread.loop.start', { threadId: 't2', prompt: 'check the build', intervalMs: 100_000_000 }) as any).loop.intervalMs, 86400000)
  // No label from Alma: the clamped value is drawn (`600000` is ten whole minutes).
  const fallback = await entry.worker.request('alma.thread.loop.start', { threadId: 't3', prompt: 'check the build', intervalMs: NaN }) as any
  assert.equal(fallback.interval, '10m')
  assert.equal(fallback.loop.intervalMs, 600000)
  assert.equal((await entry.worker.request('alma.thread.loop.start', { threadId: 'none', prompt: 'nothing', intervalMs: 900000 }) as any).interval, '15m')
  // The todos GET is encoded, capped at 100 rows, flattened, and counted by status.
  const todos = await entry.worker.request('alma.thread.todos', { threadId: 't 1' }) as any
  assert.equal(entry.calls.filter(call => call.path.startsWith('/api/todos')).at(-1)?.path, '/api/todos?threadId=t%201')
  assert.equal(todos.todos.length, 100)
  assert.equal(todos.total, 100)
  assert.equal(todos.completed, 1)
  assert.equal(todos.active, 1)
  assert.equal(todos.todos[0].content, 'first line')
  assert.equal(todos.todos[2].status, 'other')
  assert.equal(todos.todos[3].content.length, 400)
  // A 404 and a reply without a `todos` array are both an empty list, not an error.
  assert.deepEqual(await entry.worker.request('alma.thread.todos', { threadId: 'gone' }), { todos: [], total: 0, completed: 0, active: 0 })
  assert.deepEqual(await entry.worker.request('alma.thread.todos', { threadId: 'missing' }), { todos: [], total: 0, completed: 0, active: 0 })
  // An empty prompt and Alma's own errors map like the other writes.
  const before = entry.calls.length
  assert.equal(
    await entry.worker.request('alma.thread.loop.start', { threadId: 't1', prompt: '  ', intervalMs: 90000 }).catch((error: Error) => error.message),
    '循环提示词不能为空'
  )
  assert.equal(entry.calls.length, before)
  assert.equal(
    await entry.worker.request('alma.thread.loop.start', { threadId: 'gone', prompt: 'x', intervalMs: 90000 }).catch((error: Error) => error.message),
    '会话不存在或已被删除'
  )
  assert.equal(
    await entry.worker.request('alma.thread.loop.start', { threadId: 'bad', prompt: 'x', intervalMs: 90000 }).catch((error: Error) => error.message),
    'Alma 无法启动循环：interval is invalid'
  )
  // An invalid id makes zero requests for all three new requests.
  const none = entry.calls.length
  assert.equal(await entry.worker.request('alma.thread.goal.set', bad<{ threadId: string; condition: string }>({ threadId: 42, condition: 'x' })).catch((error: Error) => error.message), '会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.thread.loop.start', bad<{ threadId: string; prompt: string; intervalMs: number }>({ threadId: ' ', prompt: 'x', intervalMs: 60000 })).catch((error: Error) => error.message), '会话 ID 不能为空')
  assert.equal(await entry.worker.request('alma.thread.todos', bad<{ threadId: string }>({ threadId: null })).catch((error: Error) => error.message), '会话 ID 不能为空')
  assert.equal(entry.calls.length, none)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.loops maps Alma\'s running loops, drops unusable rows, caps at 50 and lets a 500 through', async () => {
  const rows = [
    {
      threadId: '  t-loop-1  ', title: '  发布检查  ', prompt: '  检查构建\n并汇报  ',
      intervalMs: 1_800_000, startedAt: 1_700_000_000_000, iterations: 3,
      lastFiredAt: 1_700_001_800_000, nextAt: 1_700_003_600_000,
      stoppedAt: null, stoppedReason: null, internal: 'SECRET-LOOP'
    },
    // No thread id and no prompt: both rows are unusable and dropped before the cap counts them.
    { threadId: '   ', title: 'no id', prompt: 'still here', intervalMs: 60_000, iterations: 1 },
    { threadId: 't-empty', title: 'empty prompt', prompt: ' \n\t ', intervalMs: 60_000, iterations: 1 },
    // Negative counters clamp to zero, a numeric title is flattened, and absent stamps stay null.
    {
      threadId: 't-loop-2', title: `  ${'x'.repeat(300)}\tsecond  `, prompt: 'second prompt',
      intervalMs: -60_000, iterations: -4, startedAt: null, lastFiredAt: null, nextAt: null
    },
    ...Array.from({ length: 60 }, (_, index) => ({
      threadId: `t-${index}`, title: `Loop ${index}`, prompt: `prompt ${index}`,
      intervalMs: 3_600_000, iterations: index
    }))
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/loops$/, () => ok({ loops: rows })]
  ])
  const { loops } = await entry.worker.request('alma.loops', {}) as { loops: any[] }
  // Exactly one GET on Alma's own route, with no query string.
  assert.deepEqual(entry.calls.filter(call => call.path.startsWith('/api/loops')).map(call => `${call.method} ${call.path}`), ['GET /api/loops'])
  // The two unusable rows are gone, and the 62 usable rows are capped at 50 in Alma's order.
  assert.equal(loops.length, 50)
  assert.equal(loops[0].threadId, 't-loop-1')
  assert.equal(loops[1].threadId, 't-loop-2')
  assert.equal(loops.at(-1).threadId, 't-47')
  // The full row: trimmed title and prompt with its newline kept, interval label, counters and stamps.
  assert.deepEqual(loops[0], {
    threadId: 't-loop-1',
    title: '发布检查',
    prompt: '检查构建\n并汇报',
    intervalMs: 1_800_000,
    interval: '30m',
    iterations: 3,
    startedAt: 1_700_000_000_000,
    lastFiredAt: 1_700_001_800_000,
    nextAt: 1_700_003_600_000
  })
  // A negative interval clamps to zero, a negative count to zero, a tab in the title flattens, and
  // a 300-character title is capped at 200.
  assert.equal(loops[1].intervalMs, 0)
  assert.equal(loops[1].interval, '0m')
  assert.equal(loops[1].iterations, 0)
  assert.equal(loops[1].title.length, 200)
  assert.ok(!loops[1].title.includes('\t'))
  assert.deepEqual([loops[1].startedAt, loops[1].lastFiredAt, loops[1].nextAt], [null, null, null])
  // No field Alma sent beyond the mapped ones reaches the panel.
  assert.ok(!JSON.stringify(loops).includes('SECRET'))
  assert.deepEqual(entry.worker.refusals, [])

  const empty = await mount([...catalogRoutes(), [/^GET \/api\/loops$/, () => ok({ loops: [] })]])
  assert.deepEqual(await empty.worker.request('alma.loops', {}), { loops: [] })

  // A 500 keeps Alma's own message: the route is not rewritten into Chinese.
  const down = await mount([...catalogRoutes(), [/^GET \/api\/loops$/, () => ({ status: 500, body: { error: 'loop store is unavailable' } })]])
  assert.equal(await down.worker.request('alma.loops', {}).catch((error: Error) => error.message), 'loop store is unavailable')
})

test('alma.overview reads its four lightweight routes independently and leaves each failed source unknown', async () => {
  const agents = {
    discovered: [{ name: 'Claude Code' }],
    stats: { totalCompleted: 3, totalFailed: 1 },
    running: [
      { id: '  task-1  ', description: '  整理发布\n清单  ', status: 'running', model: 'p:m1', type: 'subagent', runMinutes: 12, prompt: 'SECRET-PROMPT' },
      { id: '   ', description: 'no id' }
    ],
    recent: [{ id: 'done-1', description: 'SECRET-RECENT' }]
  }
  const servers = [
    { id: 'computer-use', name: 'computer-use', config: { command: 'SECRET-COMMAND', args: ['SECRET-ARG'], env: { TOKEN: 'SECRET-ENV' } }, status: 'connected' },
    { id: 'remote', name: 'remote', config: { url: 'https://SECRET-URL.example' }, status: 'disconnected' },
    // Neither id nor name: unusable and never counted as configured.
    { config: { command: 'SECRET-ORPHAN' } }
  ]
  const routes: [RegExp, Handler][] = [
    [/^GET \/api\/loops$/, () => ok({ loops: [
      { threadId: ' t-loop-1 ', title: 'SECRET-TITLE', prompt: 'SECRET-LOOP-PROMPT', intervalMs: 60_000, iterations: 1 },
      { threadId: '', prompt: 'dropped' },
      { threadId: 't-empty', prompt: ' \n\t ' }
    ] })],
    [/^GET \/api\/agents$/, () => ok(agents)],
    [/^GET \/api\/mcp-servers$/, () => ok(servers)],
    // `ghost` is initialized but not configured, so it never inflates the connected count.
    [/^GET \/api\/mcp-client\/status$/, () => ok({ servers: [
      { name: 'computer-use', initialized: true, toolCount: 23, resourceCount: 4 },
      { name: 'remote', initialized: 'true' },
      { name: 'ghost', initialized: true }
    ] })]
  ]
  const entry = await mount([...catalogRoutes(), ...routes])
  assert.deepEqual(await entry.worker.request('alma.overview', {}), {
    // Loops use the same usability rule as alma.loops: a thread id and a prompt are both required.
    loops: { known: true, count: 1 },
    // The running list is the shared bounded mapper's answer, not Alma's stats counter.
    subagents: {
      known: true,
      running: 1,
      tasks: [{ id: 'task-1', description: '整理发布 清单', status: 'running', model: 'p:m1', type: 'subagent', runMinutes: 12 }]
    },
    mcp: { known: true, connected: 1, configured: 2 }
  })
  // Exactly the four lightweight reads plus the catalog and approval polling every panel mount runs;
  // no settings, tools, resources or agent detail, and nothing beyond the mapped counters crosses.
  // The background routes are dropped by path alone because their polls may land mid-request.
  assert.deepEqual(
    entry.calls.filter(call => {
      const path = call.path.split('?')[0]
      return path.startsWith('/api/') && !['/api/workspaces', '/api/threads', '/api/handoff/tool-approvals', '/api/handoff/user-questions'].includes(path)
    }).map(call => `${call.method} ${call.path}`).sort(),
    ['GET /api/agents', 'GET /api/loops', 'GET /api/mcp-client/status', 'GET /api/mcp-servers']
  )
  assert.ok(!JSON.stringify(await entry.worker.request('alma.overview', {})).includes('SECRET'))
  assert.deepEqual(entry.worker.refusals, [])

  // A failed store leaves only its own source unknown; the other reads still populate.
  const partial = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/loops$/, () => ({ status: 500, body: { error: 'loop store is unavailable' } })],
    [/^GET \/api\/agents$/, () => ok(agents)],
    [/^GET \/api\/mcp-servers$/, () => ({ status: 500, body: { error: 'mcp store is unavailable' } })],
    [/^GET \/api\/mcp-client\/status$/, () => ok({ servers: [] })]
  ])
  const partialResult = await partial.worker.request('alma.overview', {}) as { loops: any; subagents: any; mcp: any }
  assert.deepEqual(partialResult.loops, { known: false })
  assert.equal(partialResult.subagents.known, true)
  assert.equal(partialResult.subagents.running, 1)
  assert.deepEqual(partialResult.mcp, { known: false })

  agents.running.push(...Array.from({ length: 25 }, (_, index) => ({ id: `extra-${index}`, description: 'More work' })))
  const crowded = await entry.worker.request('alma.overview', {}) as { subagents: { running: number; tasks: unknown[] } }
  assert.equal(crowded.subagents.running, 26)
  assert.equal(crowded.subagents.tasks.length, 20)

  // A malformed shape is unknown too: a bare number is never drawn as a zero.
  const malformed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/loops$/, () => ok({ loops: 'nope' })],
    [/^GET \/api\/agents$/, () => ok({ running: {} })],
    [/^GET \/api\/mcp-servers$/, () => ok({ nope: true })],
    [/^GET \/api\/mcp-client\/status$/, () => ok({ servers: [] })]
  ])
  assert.deepEqual(await malformed.worker.request('alma.overview', {}), {
    loops: { known: false },
    subagents: { known: false },
    mcp: { known: false }
  })
})

test('alma.mcp.servers reads four paths, maps stdio and http servers, joins status and never carries config', async () => {
  const servers = [
    {
      id: 'computer-use', name: 'computer-use', description: 'screen tools',
      config: { command: 'SECRET-COMMAND', args: ['SECRET-ARG'], env: { TOKEN: 'SECRET-ENV' } },
      enabled: true, status: 'connected', lastError: null, updatedAt: '2026-01-02T00:00:00.000Z', internal: 'SECRET-ROW'
    },
    {
      id: 'remote', name: 'remote', description: 'remote tools',
      config: { url: 'https://SECRET-HOST.example/mcp?token=SECRET-URL-TOKEN', headers: { Authorization: 'SECRET-HEADER' } },
      enabled: true, status: 'disconnected', lastError: null, updatedAt: 1_700_000_000_000
    },
    // Neither id nor name: unusable and dropped.
    { config: { command: 'whatever' }, status: 'connected' },
    // Only a name: it becomes the id, and the row keeps its name.
    { name: 'by-name', config: {}, status: 'connecting', lastError: '  row\nboom  ', updatedAt: 'not a date' },
    // Only an id: it becomes the name.
    { id: 'by-id', config: { url: 'https://SECRET-HOST-2.example' }, status: '' }
  ]
  const tools = [
    { id: 'SECRET-TOOL-ID', serverName: 'computer-use', name: 'screenshot', description: '  Capture\nthe screen  ', inputSchema: { secret: 'SECRET-SCHEMA' } },
    { serverName: 'computer-use', name: '', description: 'no name' },
    { serverName: '   ', name: 'orphan', description: 'no server' },
    { serverName: 'remote', name: 'search', description: 'search things' }
  ]
  const resources = [
    {
      id: 'SECRET-RESOURCE-ID', serverName: 'computer-use', uri: 'alma://screen/notes', name: 'notes', title: 'Screen notes',
      description: '  A\nnote  ', mimeType: 'text/plain', size: 42, annotations: { secret: 'SECRET-ANNOTATION' }
    },
    { serverName: 'remote', uri: 'alma://remote/logo', name: 'logo', title: '', description: '', mimeType: 'image/png', size: '85' },
    // A server and a uri are both required: each row missing one is dropped.
    { serverName: '', uri: 'alma://orphan', name: 'orphan' },
    { serverName: 'remote', name: 'no-uri' }
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/mcp-servers$/, () => ok(servers)],
    [/^GET \/api\/mcp-client\/status$/, () => ok({
      servers: [
        { name: 'computer-use', initialized: true, toolCount: 23, resourceCount: 3, lastError: '' },
        { name: 'remote', initialized: 'true', toolCount: -5, resourceCount: '7', lastError: 'runtime boom' },
        { name: 'by-name', initialized: true, toolCount: '4', resourceCount: null }
      ]
    })],
    [/^GET \/api\/mcp-client\/tools$/, () => ok({ tools })],
    [/^GET \/api\/mcp-client\/resources$/, () => ok({ resources })]
  ])
  const result = await entry.worker.request('alma.mcp.servers', {}) as { servers: any[]; tools: any[]; resources: any[] }
  // Exactly four reads, in the order the worker makes them; the resources read comes last.
  assert.deepEqual(entry.calls.filter(call => call.path.startsWith('/api/mcp')).map(call => `${call.method} ${call.path}`), [
    'GET /api/mcp-servers', 'GET /api/mcp-client/status', 'GET /api/mcp-client/tools', 'GET /api/mcp-client/resources'
  ])
  // Alma's order, the transport word only, the status row joined by name, and the counters mapped:
  // a negative count clamps to zero and a numeric string counts.
  assert.deepEqual(result.servers, [
    { id: 'computer-use', name: 'computer-use', transport: 'stdio', connected: true, status: 'connected', tools: 23, resources: 3, error: '', updatedAt: Date.parse('2026-01-02T00:00:00.000Z') },
    { id: 'remote', name: 'remote', transport: 'http', connected: false, status: 'disconnected', tools: 0, resources: 7, error: 'runtime boom', updatedAt: 1_700_000_000_000 },
    { id: 'by-name', name: 'by-name', transport: '', connected: true, status: 'connecting', tools: 4, resources: 0, error: 'row boom', updatedAt: null },
    { id: 'by-id', name: 'by-id', transport: 'http', connected: false, status: '', tools: 0, resources: 0, error: '', updatedAt: null }
  ])
  // The two named tools, flattened; the orphan and unnamed rows are dropped.
  assert.deepEqual(result.tools, [
    { server: 'computer-use', name: 'screenshot', description: 'Capture the screen' },
    { server: 'remote', name: 'search', description: 'search things' }
  ])
  // The usable resources in Alma's order; the description is flattened and the numeric size counts.
  assert.deepEqual(result.resources, [
    { server: 'computer-use', uri: 'alma://screen/notes', name: 'notes', title: 'Screen notes', description: 'A note', mimeType: 'text/plain', size: 42 },
    { server: 'remote', uri: 'alma://remote/logo', name: 'logo', title: '', description: '', mimeType: 'image/png', size: 85 }
  ])
  // Nothing from command, args, env, url, headers, inputSchema, annotations or an unknown row field
  // reaches the panel.
  const serialized = JSON.stringify(result)
  assert.ok(!serialized.includes('SECRET'), `a config field reached the panel: ${serialized}`)
  // A resource carries its listed fields only: no id and no annotations.
  for (const resource of result.resources) {
    assert.deepEqual(Object.keys(resource).sort(), ['description', 'mimeType', 'name', 'server', 'size', 'title', 'uri'])
  }
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.mcp.servers bounds every field and keeps at most 50 servers, 300 tools and 200 resources', async () => {
  const servers = [
    {
      id: `  ${'i'.repeat(120)}\t`, name: `  ${'n'.repeat(300)}\n`, config: { command: 'cmd' },
      status: ` ${'s'.repeat(60)}\t`, lastError: ` ${'e'.repeat(500)}\n`, updatedAt: null
    },
    ...Array.from({ length: 60 }, (_, index) => ({ id: `s-${index}`, name: `S ${index}`, config: {}, status: 'connected' }))
  ]
  const tools = [
    { serverName: ` ${'n'.repeat(120)}\t`, name: ` ${'t'.repeat(120)}\n`, description: ` ${'d'.repeat(300)}\t` },
    ...Array.from({ length: 320 }, (_, index) => ({ serverName: 's', name: `tool-${index}`, description: 'd' }))
  ]
  const resources = [
    {
      serverName: ` ${'n'.repeat(120)}\t`, uri: ` ${'u'.repeat(500)}\n`, name: ` ${'m'.repeat(120)}\t`,
      title: ` ${'t'.repeat(200)}\n`, description: ` ${'d'.repeat(300)}\t`, mimeType: ` ${'x'.repeat(120)}\n`, size: -5
    },
    ...Array.from({ length: 210 }, (_, index) => ({ serverName: 's', uri: `alma://r/${index}`, name: `r-${index}`, title: '', description: '', mimeType: 'text/plain', size: index }))
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/mcp-servers$/, () => ok(servers)],
    [/^GET \/api\/mcp-client\/status$/, () => ok({ servers: [] })],
    [/^GET \/api\/mcp-client\/tools$/, () => ok({ tools })],
    [/^GET \/api\/mcp-client\/resources$/, () => ok({ resources })]
  ])
  const { servers: mapped, tools: mappedTools, resources: mappedResources } = await entry.worker.request('alma.mcp.servers', {}) as { servers: any[]; tools: any[]; resources: any[] }
  // 61 usable rows cap at 50; the first keeps its id and name caps, status cap and error cap.
  assert.equal(mapped.length, 50)
  assert.equal(mapped[0].id.length, 80)
  assert.equal(mapped[0].name.length, 120)
  assert.equal(mapped[0].status.length, 40)
  assert.equal(mapped[0].error.length, 400)
  assert.equal(mapped[0].transport, 'stdio')
  assert.equal(mapped[0].connected, false)
  assert.equal(mapped[0].tools, 0)
  assert.equal(mapped.at(-1).id, 's-48')
  // 321 usable tools cap at 300, with 80/80/160 bounds.
  assert.equal(mappedTools.length, 300)
  assert.equal(mappedTools[0].server.length, 80)
  assert.equal(mappedTools[0].name.length, 80)
  assert.equal(mappedTools[0].description.length, 160)
  assert.equal(mappedTools.at(-1).name, 'tool-298')
  // 211 usable resources cap at 200; the first keeps every field bound, and a negative size is no size.
  assert.equal(mappedResources.length, 200)
  assert.equal(mappedResources[0].server.length, 80)
  assert.equal(mappedResources[0].uri.length, 400)
  assert.equal(mappedResources[0].name.length, 80)
  assert.equal(mappedResources[0].title.length, 120)
  assert.equal(mappedResources[0].description.length, 200)
  assert.equal(mappedResources[0].mimeType.length, 80)
  assert.equal(mappedResources[0].size, null)
  assert.equal(mappedResources.at(-1).uri, 'alma://r/198')
})

test('alma.mcp.servers degrades a failed status, tools or resources read and keeps Alma\'s message for the server list', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/mcp-servers$/, () => ok([
      { id: 'one', name: 'one', config: { command: 'SECRET-COMMAND' }, status: 'connected', lastError: 'row boom' }
    ])],
    [/^GET \/api\/mcp-client\/status$/, () => ({ status: 500, body: { error: 'status store is down' } })],
    [/^GET \/api\/mcp-client\/tools$/, () => ({ status: 500, body: { error: 'tool store is down' } })],
    [/^GET \/api\/mcp-client\/resources$/, () => ({ status: 500, body: { error: 'resource store is down' } })]
  ])
  // None of the extras fails the request: the server draws disconnected with zero counters and no
  // tools or resources.
  assert.deepEqual(await entry.worker.request('alma.mcp.servers', {}), {
    servers: [{ id: 'one', name: 'one', transport: 'stdio', connected: false, status: 'connected', tools: 0, resources: 0, error: 'row boom', updatedAt: null }],
    tools: [],
    resources: []
  })

  // The configured list is required: a 500 keeps Alma's own message and a non-array 200 is an error.
  const down = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/mcp-servers$/, () => ({ status: 500, body: { error: 'mcp store is unavailable' } })]
  ])
  assert.equal(await down.worker.request('alma.mcp.servers', {}).catch((error: Error) => error.message), 'mcp store is unavailable')
  const malformed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/mcp-servers$/, () => ok({ servers: [] })]
  ])
  assert.equal(await malformed.worker.request('alma.mcp.servers', {}).catch((error: Error) => error.message), 'Alma 返回的 MCP 服务器列表无法读取')
})

test('alma.mcp.resource reads one resource by server and uri, keeps text newlines and never carries a blob', async () => {
  const longText = '第一行\n第二行\n' + 'x'.repeat(5000)
  const longMime = `text/${'m'.repeat(200)}`
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/mcp-client\/resources\/read$/, body => {
      if (body.uri === 'alma://image') return ok({ content: { uri: 'alma://image', mimeType: 'image/png', blob: 'QUJDRA==' } })
      if (body.uri === 'alma://no-uri') return ok({ content: { mimeType: 'text/plain', text: 'kept' } })
      if (body.uri === 'alma://missing') return ok({})
      if (body.uri === 'alma://boom') return { status: 500, body: { error: 'Resource not found: alma://boom' } }
      return ok({ content: { uri: 'alma://notes/long', mimeType: longMime, text: longText } })
    }]
  ])

  // Text: trimmed server and uri go into the body, newlines are kept and the text is capped at 4000.
  const textResult = await entry.worker.request('alma.mcp.resource', { server: ' computer-use ', uri: ' alma://notes/long ' }) as any
  const posts = entry.calls.filter(call => call.path === '/api/mcp-client/resources/read')
  assert.deepEqual(posts.map(call => `${call.method} ${call.path}`), ['POST /api/mcp-client/resources/read'])
  assert.deepEqual(posts.at(-1)!.body, { serverName: 'computer-use', uri: 'alma://notes/long' })
  assert.deepEqual(textResult, {
    uri: 'alma://notes/long', mimeType: longMime.slice(0, 120), text: longText.slice(0, 4000), binary: false, size: longText.length
  })

  // A blob resource reports only that it is binary and how many bytes it decodes to; the blob
  // itself never crosses.
  const binaryResult = await entry.worker.request('alma.mcp.resource', { server: 'computer-use', uri: 'alma://image' }) as any
  assert.deepEqual(binaryResult, { uri: 'alma://image', mimeType: 'image/png', text: '', binary: true, size: 4 })
  assert.ok(!JSON.stringify(binaryResult).includes('QUJDRA'))

  // With no uri in the content, the requested one is reported back.
  assert.deepEqual(await entry.worker.request('alma.mcp.resource', { server: 'computer-use', uri: 'alma://no-uri' }), {
    uri: 'alma://no-uri', mimeType: 'text/plain', text: 'kept', binary: false, size: 4
  })

  // A reply with no content object is named in Chinese; a 500 keeps Alma's own message.
  assert.equal(await entry.worker.request('alma.mcp.resource', { server: 'computer-use', uri: 'alma://missing' }).catch((error: Error) => error.message), 'Alma 返回的资源内容无法读取')
  assert.equal(await entry.worker.request('alma.mcp.resource', { server: 'computer-use', uri: 'alma://boom' }).catch((error: Error) => error.message), 'Resource not found: alma://boom')

  // An empty server or uri is refused before any request is sent.
  const before = entry.calls.length
  assert.equal(await entry.worker.request('alma.mcp.resource', { server: '  ', uri: 'alma://x' }).catch((error: Error) => error.message), '服务器不能为空')
  assert.equal(await entry.worker.request('alma.mcp.resource', { server: 'computer-use', uri: ' ' }).catch((error: Error) => error.message), '资源地址不能为空')
  assert.equal(entry.calls.length, before)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.providers reads one path, marks Alma\'s enabled models and never carries a key or config', async () => {
  const providers = [
    {
      id: 'deepseek', name: 'DeepSeek', type: 'deepseek',
      // `models` is the enabled set; a blank entry is not a model.
      models: ['deepseek-flash', '  '],
      availableModels: [
        { id: 'deepseek-flash', name: 'deepseek-flash', capabilities: { contextWindow: 1048576, vision: true, functionCalling: true, reasoning: true, pricing: { input: 0.15 } } },
        { id: 'deepseek-v4-pro', name: '  DeepSeek V4 Pro  ', capabilities: { contextWindow: '65536', vision: false, functionCalling: true } }
      ],
      apiKey: 'SECRET-KEY', baseURL: 'https://api.SECRET.example', customHeaders: { Authorization: 'SECRET-HEADER' },
      acpCommand: 'SECRET-ACP', acpArgs: ['SECRET-ARG'], copilotAccountId: 'SECRET-ACCOUNT',
      enabled: true, updatedAt: '2026-01-02T00:00:00.000Z', internal: 'SECRET-ROW'
    },
    // Only a name: it becomes the id too. An enabled model missing from availableModels still
    // appears, without capabilities; `enabled` is trusted only on an exact true.
    { name: 'Local', models: ['llama', 'ghost'], availableModels: [{ id: 'llama', name: 'Llama', capabilities: {} }], enabled: 'true' },
    // Only an id, with neither list in a usable shape.
    { id: 'by-id', type: '', models: 'not an array', availableModels: 'nope' },
    // Nothing to name it, so it is dropped; a non-object row is dropped too.
    { name: '   ' },
    'not an object'
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/providers$/, () => ok(providers)]
  ])
  const result = await entry.worker.request('alma.providers', {}) as { providers: any[] }
  assert.deepEqual(entry.calls.filter(call => call.path === '/api/providers').map(call => `${call.method} ${call.path}`), ['GET /api/providers'])
  assert.deepEqual(result.providers, [
    {
      id: 'deepseek', name: 'DeepSeek', type: 'deepseek', enabled: true, keyConfigured: true,
      models: [
        { id: 'deepseek-flash', name: 'deepseek-flash', enabled: true, contextWindow: 1048576, vision: true, functionCalling: true, reasoning: true },
        { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', enabled: false, contextWindow: 65536, vision: false, functionCalling: true, reasoning: false }
      ],
      updatedAt: Date.parse('2026-01-02T00:00:00.000Z')
    },
    {
      id: 'Local', name: 'Local', type: '', enabled: false, keyConfigured: false,
      models: [
        { id: 'llama', name: 'Llama', enabled: true, contextWindow: null, vision: false, functionCalling: false, reasoning: false },
        { id: 'ghost', name: 'ghost', enabled: true, contextWindow: null, vision: false, functionCalling: false, reasoning: false }
      ],
      updatedAt: null
    },
    { id: 'by-id', name: 'by-id', type: '', enabled: false, keyConfigured: false, models: [], updatedAt: null }
  ])
  // No key, base URL, header, ACP command or account id reaches the panel.
  assert.ok(!JSON.stringify(result).includes('SECRET'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.providers bounds the list and every field and keeps Alma\'s message for a failed read', async () => {
  const many = Array.from({ length: 60 }, (_, index) => ({ id: `p${index}`, name: `Provider ${index}` }))
  const wide = [{
    id: 'w'.repeat(200), name: 'n'.repeat(200), type: 't'.repeat(100),
    availableModels: Array.from({ length: 350 }, (_, index) => ({ id: `m${index}`.padEnd(300, 'x'), name: 'N'.repeat(300) }))
  }]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/providers$/, () => ok(many)]
  ])
  const capped = await entry.worker.request('alma.providers', {}) as { providers: any[] }
  assert.equal(capped.providers.length, 50)

  const long = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/providers$/, () => ok(wide)]
  ])
  const bounded = await long.worker.request('alma.providers', {}) as { providers: any[] }
  assert.equal(bounded.providers.length, 1)
  assert.equal(bounded.providers[0].id.length, 80)
  assert.equal(bounded.providers[0].name.length, 120)
  assert.equal(bounded.providers[0].type.length, 40)
  assert.equal(bounded.providers[0].models.length, 300)
  assert.equal(bounded.providers[0].models[0].id.length, 200)
  assert.equal(bounded.providers[0].models[0].name.length, 200)

  const malformed = await mount([...catalogRoutes(), [/^GET \/api\/providers$/, () => ok({ providers: [] })]])
  assert.equal(await malformed.worker.request('alma.providers', {}).catch((error: Error) => error.message), 'Alma 返回的模型供应商列表无法读取')
  const down = await mount([...catalogRoutes(), [/^GET \/api\/providers$/, () => ({ status: 500, body: { error: 'provider store is unavailable' } })]])
  assert.equal(await down.worker.request('alma.providers', {}).catch((error: Error) => error.message), 'provider store is unavailable')
})

test('alma.rearview reads status, stats and the newest entries in that order and maps every field', async () => {
  const entries = [
    { i: 'rv_a', t: '2026-12-02T20:44Z', c: 'turn>bash>read', m: '✓', x: { threadId: 't1' }, prompt: 'SECRET-PROMPT', output: 'SECRET-OUTPUT' },
    { i: 'rv_b', t: '2026-12-02T20:43Z', c: 'turn>bash!>read?', m: '!', x: {} },
    // An empty segment is dropped, an unreadable time stays null, and a whitespace thread id is no id.
    { i: 'rv_c', t: 'not a date', c: 'turn>>tool>', m: '?', x: { threadId: '  ' } },
    // A row without an id has nothing to address, so it is dropped.
    { i: '   ', t: '2026-12-02T20:41Z', c: 'turn', m: '✓' },
    // An unknown mark and a non-string thread id both degrade: no mark word and no thread.
    { i: 'rv_d', t: '2026-12-02T20:40Z', c: '', m: 'other', x: { threadId: 42 } }
  ]
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/rearview\/status$/, () => ok({ count: 1492, lastMilestone: 1000, nextMilestone: 5000, pendingMilestoneAck: true })],
    [/^GET \/api\/rearview\/stats$/, () => ok({
      total: 1492,
      byMark: { '✓': 1200, '!': 200, '?': 92 },
      // Alma's order for ties is kept; the counts decide the descending order.
      byWaypoint: { read: 98, bash: 120, edit: 40 },
      avgChainLength: 3.256
    })],
    [/^GET \/api\/rearview\/entries$/, () => ok({ entries })]
  ])
  const result = await entry.worker.request('alma.rearview', {}) as any
  // Exactly three reads, in the order the worker makes them.
  assert.deepEqual(entry.calls.filter(call => call.path.startsWith('/api/rearview')).map(call => `${call.method} ${call.path}`), [
    'GET /api/rearview/status', 'GET /api/rearview/stats', 'GET /api/rearview/entries?limit=200'
  ])
  assert.deepEqual(result.status, { count: 1492, lastMilestone: 1000, nextMilestone: 5000, pendingAck: true })
  assert.deepEqual(result.stats, {
    total: 1492, ok: 1200, fail: 200, unknown: 92, averageChain: 3.26,
    byWaypoint: [{ key: 'bash', count: 120 }, { key: 'read', count: 98 }, { key: 'edit', count: 40 }]
  })
  // Newest first, in Alma's order; each chain keeps its waypoints and their own worst marks.
  assert.deepEqual(result.entries, [
    {
      id: 'rv_a', at: Date.parse('2026-12-02T20:44Z'), mark: 'ok',
      chain: [{ waypoint: 'turn', mark: '' }, { waypoint: 'bash', mark: '' }, { waypoint: 'read', mark: '' }],
      threadId: 't1'
    },
    {
      id: 'rv_b', at: Date.parse('2026-12-02T20:43Z'), mark: 'fail',
      chain: [{ waypoint: 'turn', mark: '' }, { waypoint: 'bash', mark: 'fail' }, { waypoint: 'read', mark: 'unknown' }],
      threadId: ''
    },
    {
      id: 'rv_c', at: null, mark: 'unknown',
      chain: [{ waypoint: 'turn', mark: '' }, { waypoint: 'tool', mark: '' }],
      threadId: ''
    },
    { id: 'rv_d', at: Date.parse('2026-12-02T20:40Z'), mark: '', chain: [], threadId: '' }
  ])
  // No prompt or output Alma carried beyond the mapped fields reaches the panel.
  assert.ok(!JSON.stringify(result).includes('SECRET'), `a turn field reached the panel: ${JSON.stringify(result)}`)
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.rearview bounds every field and keeps the newest 100 rows, 20 steps and 24 waypoints', async () => {
  const padded = {
    i: `${'i'.repeat(130)}SECRET`, t: '2026-12-02T20:44Z',
    c: Array.from({ length: 25 }, () => ` ${'w'.repeat(50)}SECRET `).join('>') + '>bash!',
    m: '✓', x: { threadId: `${'t'.repeat(140)}SECRET` }, prompt: 'SECRET-PROMPT'
  }
  const rows = [padded, ...Array.from({ length: 119 }, (_, index) => ({
    i: `rv_${index}`, t: '2026-12-02T20:00Z', c: 'turn', m: '✓'
  }))]
  // 30 ordered keys plus an empty one, a negative count and a numeric string: empty keys go, 24 stay.
  const byWaypoint: Record<string, unknown> = {
    '': 5,
    ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`k${String(index).padStart(2, '0')}`, 30 - index])),
    neg: -4,
    str: '4'
  }
  const entry = await mount([
    ...catalogRoutes(),
    // Negative and numeric-string counters coerce, and a missing nextMilestone stays null.
    [/^GET \/api\/rearview\/status$/, () => ok({ count: -5, lastMilestone: '17', pendingMilestoneAck: 'true' })],
    [/^GET \/api\/rearview\/stats$/, () => ok({ total: '17', byMark: { '✓': -2, '!': '7' }, byWaypoint, avgChainLength: 3.14159 })],
    [/^GET \/api\/rearview\/entries$/, () => ok({ entries: rows })]
  ])
  const result = await entry.worker.request('alma.rearview', {}) as any
  assert.deepEqual(result.status, { count: 0, lastMilestone: 17, nextMilestone: null, pendingAck: false })
  assert.deepEqual(result.stats, {
    total: 17, ok: 0, fail: 7, unknown: 0, averageChain: 3.14,
    byWaypoint: Array.from({ length: 24 }, (_, index) => ({ key: `k${String(index).padStart(2, '0')}`, count: 30 - index }))
  })
  // 120 rows cap at 100; the padded row keeps its own id, thread, chain and waypoint bounds.
  assert.equal(result.entries.length, 100)
  assert.equal(result.entries[0].id.length, 120)
  assert.equal(result.entries[0].threadId.length, 128)
  assert.equal(result.entries[0].chain.length, 20)
  assert.ok(result.entries[0].chain.every((step: any) => step.waypoint.length === 40))
  assert.equal(result.entries.at(-1).id, 'rv_98')
  // Neither the padding nor the extra row fields carry a SECRET into the panel.
  assert.ok(!JSON.stringify(result).includes('SECRET'), 'padding reached the panel')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.rearview degrades a failed stats read and keeps Alma\'s message for status and entries', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/rearview\/status$/, () => ok({ count: 3, lastMilestone: 0, nextMilestone: 5000, pendingMilestoneAck: false })],
    [/^GET \/api\/rearview\/stats$/, () => ({ status: 500, body: { error: 'stats store is down' } })],
    [/^GET \/api\/rearview\/entries$/, () => ok({ entries: [{ i: 'rv_1', t: '2026-12-02T20:44Z', c: 'turn>bash', m: '✓' }] })]
  ])
  // A failed stats read leaves zeroed totals and no waypoints, but the status and rows still draw.
  const result = await entry.worker.request('alma.rearview', {}) as any
  assert.deepEqual(result.status, { count: 3, lastMilestone: 0, nextMilestone: 5000, pendingAck: false })
  assert.deepEqual(result.stats, { total: 0, ok: 0, fail: 0, unknown: 0, averageChain: 0, byWaypoint: [] })
  assert.deepEqual(result.entries, [{
    id: 'rv_1', at: Date.parse('2026-12-02T20:44Z'), mark: 'ok',
    chain: [{ waypoint: 'turn', mark: '' }, { waypoint: 'bash', mark: '' }], threadId: ''
  }])

  // A 500 on either required read keeps Alma's own message; a non-object or non-array 200 is the two errors.
  const statusDown = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/rearview\/status$/, () => ({ status: 500, body: { error: 'rearview store is unavailable' } })]
  ])
  assert.equal(await statusDown.worker.request('alma.rearview', {}).catch((error: Error) => error.message), 'rearview store is unavailable')
  const entriesDown = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/rearview\/status$/, () => ok({ count: 1, lastMilestone: 0, nextMilestone: null, pendingMilestoneAck: false })],
    [/^GET \/api\/rearview\/stats$/, () => ok({ total: 1, byMark: {}, byWaypoint: {}, avgChainLength: 1 })],
    [/^GET \/api\/rearview\/entries$/, () => ({ status: 500, body: { error: 'ledger store is unavailable' } })]
  ])
  assert.equal(await entriesDown.worker.request('alma.rearview', {}).catch((error: Error) => error.message), 'ledger store is unavailable')
  const malformedStatus = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/rearview\/status$/, () => ok([])]
  ])
  assert.equal(await malformedStatus.worker.request('alma.rearview', {}).catch((error: Error) => error.message), 'Alma 返回的回顾状态无法读取')
  const malformedEntries = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/rearview\/status$/, () => ok({ count: 1, lastMilestone: 0, nextMilestone: null, pendingMilestoneAck: false })],
    [/^GET \/api\/rearview\/stats$/, () => ok({ total: 1, byMark: {}, byWaypoint: {}, avgChainLength: 1 })],
    [/^GET \/api\/rearview\/entries$/, () => ok({ rows: [] })]
  ])
  assert.equal(await malformedEntries.worker.request('alma.rearview', {}).catch((error: Error) => error.message), 'Alma 返回的回顾列表无法读取')
})

test('alma.thread.traces reads Alma\'s own turns newest first, bounds every field and keeps the newest 50', async () => {
  const rows = [
    {
      id: 'op_old', messageId: 'm-old', model: 'p:m1', status: 'completed',
      turnEndReasonNormalized: 'stop', turnEndReason: 'end_turn', stepCount: 2, durationMs: 1500,
      inputTokens: 1000, outputTokens: 200, cachedInputTokens: 300, totalTokens: 1200, contextTokens: 5000,
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.500Z', internal: 'SECRET-TRACE'
    },
    // A row without an id, and one without a message id: neither can be loaded further, so both go.
    { messageId: 'm-no-id', model: 'p:m1', status: 'completed', stepCount: 1, durationMs: 10 },
    { id: 'op-no-message', model: 'p:m1', status: 'completed', stepCount: 1, durationMs: 10 },
    {
      id: 'op_new', messageId: 'm-new', model: `  ${'x'.repeat(200)}\t`, status: ` ${'s'.repeat(60)}\t`,
      turnEndReason: ` ${'r'.repeat(100)}\n `, stepCount: -4, durationMs: -1,
      inputTokens: '42', outputTokens: null, cachedInputTokens: 0, totalTokens: 'not a number', contextTokens: 7,
      errorName: 'boom', errorMessage: ` ${'e'.repeat(500)}\n `, startedAt: null, endedAt: null
    }
  ]
  const entry = await mount([...catalogRoutes(), [/^GET \/api\/threads\/t1\/traces$/, () => ok({ traces: rows })]])
  const { traces } = await entry.worker.request('alma.thread.traces', { threadId: 't1' }) as { traces: any[] }
  // One GET on Alma's route with the default limit written out.
  assert.deepEqual(entry.calls.filter(call => call.path.includes('/traces')).map(call => `${call.method} ${call.path}`), ['GET /api/threads/t1/traces?limit=50'])
  // Alma's oldest-first order is reversed: the newest usable turn is first and the unusable rows are gone.
  assert.deepEqual(traces.map(trace => trace.id), ['op_new', 'op_old'])
  assert.deepEqual(traces[1], {
    id: 'op_old',
    messageId: 'm-old',
    model: 'p:m1',
    status: 'completed',
    endReason: 'stop',
    steps: 2,
    durationMs: 1500,
    inputTokens: 1000,
    outputTokens: 200,
    cachedTokens: 300,
    totalTokens: 1200,
    contextTokens: 5000,
    error: '',
    startedAt: Date.parse('2026-01-01T00:00:00.000Z'),
    endedAt: Date.parse('2026-01-01T00:00:01.500Z')
  })
  // Long strings are flattened and bounded: model 120, status 40, end reason 80, error 400.
  assert.equal(traces[0].model.length, 120)
  assert.ok(!traces[0].model.includes('\t'))
  assert.equal(traces[0].status.length, 40)
  assert.equal(traces[0].endReason.length, 80)
  assert.equal(traces[0].error.length, 400)
  assert.ok(!traces[0].error.includes('\n'))
  // Negative counters clamp to zero, numeric strings are read, and a non-numeric one is zero.
  assert.equal(traces[0].steps, 0)
  assert.equal(traces[0].durationMs, 0)
  assert.equal(traces[0].inputTokens, 42)
  assert.equal(traces[0].outputTokens, 0)
  assert.equal(traces[0].cachedTokens, 0)
  assert.equal(traces[0].totalTokens, 0)
  assert.equal(traces[0].contextTokens, 7)
  assert.deepEqual([traces[0].startedAt, traces[0].endedAt], [null, null])
  // No field Alma sent beyond the mapped ones reaches the panel.
  assert.ok(!JSON.stringify(traces).includes('SECRET'))
  assert.deepEqual(entry.worker.refusals, [])

  // The request limit is clamped to Alma's own bound, a bad one falls back to the default, and a
  // numeric value below the floor is clamped to 1 rather than dropped.
  await entry.worker.request('alma.thread.traces', { threadId: 't1', limit: 9999 })
  assert.equal(entry.calls.at(-1)?.path, '/api/threads/t1/traces?limit=200')
  await entry.worker.request('alma.thread.traces', { threadId: 't1', limit: NaN })
  assert.equal(entry.calls.at(-1)?.path, '/api/threads/t1/traces?limit=50')
  await entry.worker.request('alma.thread.traces', { threadId: 't1', limit: 0 })
  assert.equal(entry.calls.at(-1)?.path, '/api/threads/t1/traces?limit=1')

  // 60 usable rows: the newest 50 are kept, still reversed for the panel.
  const many = Array.from({ length: 60 }, (_, index) => ({
    id: `op_${index}`, messageId: `m_${index}`, model: 'p:m1', status: 'completed',
    stepCount: index, durationMs: index, totalTokens: index
  }))
  const capped = await mount([...catalogRoutes(), [/^GET \/api\/threads\/t2\/traces$/, () => ok({ traces: many })]])
  const kept = (await capped.worker.request('alma.thread.traces', { threadId: 't2' }) as { traces: any[] }).traces
  assert.equal(kept.length, 50)
  assert.equal(kept[0].id, 'op_59')
  assert.equal(kept.at(-1)?.id, 'op_10')

  // A gone thread is named in Chinese; a 500 keeps Alma's own message.
  const gone = await mount([...catalogRoutes(), [/^GET \/api\/threads\/gone\/traces$/, () => ok({ error: 'Thread not found' }, 404)]])
  assert.equal(await gone.worker.request('alma.thread.traces', { threadId: 'gone' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  const down = await mount([...catalogRoutes(), [/^GET \/api\/threads\/down\/traces$/, () => ({ status: 500, body: { error: 'trace store is unavailable' } })]])
  assert.equal(await down.worker.request('alma.thread.traces', { threadId: 'down' }).catch((error: Error) => error.message), 'trace store is unavailable')
  // An empty thread id is refused before any request.
  const before = entry.calls.length
  assert.equal(
    await entry.worker.request('alma.thread.traces', bad<{ threadId: string }>({ threadId: '  ' })).catch((error: Error) => error.message),
    '会话 ID 不能为空'
  )
  assert.equal(entry.calls.length, before)
})

test('alma.trace.steps maps a turn\'s steps, trims and caps tools, and treats a missing list as empty', async () => {
  const steps = Array.from({ length: 62 }, (_, index) => ({
    seq: index + 1,
    stepNumber: index + 1,
    stepType: index === 0 ? 'tool' : 'text',
    finishReason: index === 0 ? 'tool_calls' : 'stop',
    inputTokens: 100 + index,
    outputTokens: 10,
    cachedInputTokens: 5,
    reasoningTokens: 1,
    totalTokens: 110 + index,
    toolCallCount: index === 0 ? 2 : 0,
    toolNames: index === 0
      ? [' Bash ', '', 'Read', 42, ` ${'x'.repeat(120)}\t`, ...Array.from({ length: 25 }, () => 'Extra')]
      : null,
    textPreview: index === 0 ? ` ${'p'.repeat(400)}\n ` : '',
    durationMs: 250,
    internal: 'SECRET-STEP'
  }))
  const entry = await mount([...catalogRoutes(), [/^GET \/api\/messages\/op_1\/trace$/, () => ok({ op: { id: 'op_1' }, steps })]])
  const { steps: mapped } = await entry.worker.request('alma.trace.steps', { traceId: 'op_1' }) as { steps: any[] }
  assert.deepEqual(entry.calls.filter(call => call.path.includes('/trace')).map(call => `${call.method} ${call.path}`), ['GET /api/messages/op_1/trace'])
  // The 62 steps are capped at 60; the first one carries the tool detail.
  assert.equal(mapped.length, 60)
  assert.deepEqual(mapped[0], {
    seq: 1,
    type: 'tool',
    finishReason: 'tool_calls',
    durationMs: 250,
    inputTokens: 100,
    outputTokens: 10,
    cachedTokens: 5,
    totalTokens: 110,
    toolCalls: 2,
    // Non-strings are dropped, blanks are dropped, and the list is capped at 20 trimmed names.
    tools: ['Bash', 'Read', 'x'.repeat(80), ...Array.from({ length: 17 }, () => 'Extra')],
    preview: 'p'.repeat(200)
  })
  assert.equal(mapped[0].tools.length, 20)
  assert.ok(!JSON.stringify(mapped).includes('SECRET'))
  assert.deepEqual(entry.worker.refusals, [])

  // A 200 without a `steps` key is an empty list, not an error.
  const empty = await mount([...catalogRoutes(), [/^GET \/api\/messages\/m-empty\/trace$/, () => ok({})]])
  assert.deepEqual(await empty.worker.request('alma.trace.steps', { traceId: 'm-empty' }), { steps: [] })

  // A missing trace is Alma's 404, named in Chinese.
  const gone = await mount([...catalogRoutes(), [/^GET \/api\/messages\/m-gone\/trace$/, () => ok({ error: 'No trace for message' }, 404)]])
  assert.equal(await gone.worker.request('alma.trace.steps', { traceId: 'm-gone' }).catch((error: Error) => error.message), '这条消息没有追踪记录')

  // An empty trace id is refused before any request.
  const before = entry.calls.length
  assert.equal(
    await entry.worker.request('alma.trace.steps', bad<{ traceId: string }>({ traceId: ' ' })).catch((error: Error) => error.message),
    '追踪 ID 不能为空'
  )
  assert.equal(entry.calls.length, before)
})

test('alma.thread.compact posts once and maps both a compaction and nothing to compact', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/threads\/t1\/compact$/, body => {
      assert.deepEqual(body, {})
      return ok({ success: true, compactedCount: 12, savedTokens: 8400 })
    }],
    [/^POST \/api\/threads\/t2\/compact$/, () => ok({ success: false, compactedCount: 0, savedTokens: 0, code: 'nothing_to_compact', error: 'Nothing to compact' })],
    [/^POST \/api\/threads\/gone\/compact$/, () => ok({ error: 'Thread not found' }, 404)]
  ])
  assert.deepEqual(await entry.worker.request('alma.thread.compact', { threadId: 't1' }), {
    success: true, compactedCount: 12, savedTokens: 8400, code: null, error: null
  })
  assert.deepEqual(await entry.worker.request('alma.thread.compact', { threadId: 't2' }), {
    success: false, compactedCount: 0, savedTokens: 0, code: 'nothing_to_compact', error: 'Nothing to compact'
  })
  assert.equal(await entry.worker.request('alma.thread.compact', { threadId: 'gone' }).catch((error: Error) => error.message), '会话不存在或已被删除')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.usage reads one period, names each slice, and never trusts a missing field', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/usage\/stats$/, (body, url) => {
      // A malformed answer for the day period: every field must read as zero, never as `undefined`.
      if (url.searchParams.get('period') === 'day') {
        return ok({ summary: { totalTokens: -4, totalCost: null }, byProvider: 'nope', byDate: [{ date: '2026-12-02' }] })
      }
      assert.equal(url.searchParams.get('period'), 'week')
      return ok({
        summary: { totalTokens: 2151032428, totalInputTokens: 2134610494, totalOutputTokens: 16421934, totalCachedTokens: 2061156919, totalReasoningTokens: 9680608, totalCost: 345.99, messageCount: 618, unknownPricingModelCount: 3 },
        byProvider: [{ providerId: 'magpie', providerName: 'Magpie', totalTokens: 100, cost: 1.5, messageCount: 4 }],
        byModel: [
          { modelId: 'p:small', totalTokens: 10, cost: 0.1, messageCount: 1 },
          { modelId: 'p:big', totalTokens: 90, cost: 1.4, messageCount: 3 },
          { totalTokens: 5 }
        ],
        byDate: [
          { date: '2026-11-27', totalTokens: 800, cost: 1.2, messageCount: 9 },
          { date: 'nonsense', totalTokens: 1 },
          { date: '2026-11-25', totalTokens: 200, cost: 0.2, messageCount: 2 }
        ],
        pricingReady: true
      })
    }]
  ])
  const week = await entry.worker.request('alma.usage', { period: 'week' })
  assert.deepEqual(week.summary, {
    totalTokens: 2151032428, inputTokens: 2134610494, outputTokens: 16421934, cachedTokens: 2061156919,
    reasoningTokens: 9680608, cost: 345.99, messages: 618, unknownPricingModelCount: 3
  })
  // The largest slice leads; a row with no id cannot be labelled and is dropped.
  assert.deepEqual(week.models.map(model => model.id), ['p:big', 'p:small'])
  assert.deepEqual(week.days.map(day => day.date), ['2026-11-25', '2026-11-27'])
  assert.equal(week.providers[0].name, 'Magpie')
  assert.equal(week.pricingReady, true)
  // An empty or malformed answer reads as zeroes, not as `undefined` reaching the frame.
  const day = await entry.worker.request('alma.usage', { period: 'day' })
  assert.equal(day.summary.totalTokens, 0)
  assert.equal(day.summary.cost, 0)
  assert.deepEqual(day.providers, [])
  assert.deepEqual(day.days, [{ date: '2026-12-02', tokens: 0, cost: 0, messages: 0 }])
  assert.equal(day.pricingReady, false)
  // Alma ignores an unknown period and would answer all time, so the worker refuses it first.
  assert.equal(await entry.worker.request('alma.usage', bad<{ period: 'day' }>({ period: 'forever' })).catch((error: Error) => error.message), '用量周期无效：forever')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.savings reads both stats stores and maps each lifetime total', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/ptc\/stats$/, () => ok({
      available: true, totalRuns: 190, totalToolCalls: 1117,
      totalResultTokens: 100, totalStdoutTokens: 20, totalSavedTokens: 1826447,
      daily: [{ date: '2026-12-01', runs: 3, toolCalls: 4, savedTokens: 5 }], updatedAt: '2026-12-03T00:00:00.000Z'
    })],
    [/^GET \/api\/rtk\/stats$/, () => ok({
      available: true,
      summary: { totalCommands: 80, totalInputTokens: 1000, totalOutputTokens: 200, totalSavedTokens: 52933, avgSavingsPct: 27.21, totalTimeMs: 1, avgTimeMs: 1 },
      daily: []
    })]
  ])
  const savings = await entry.worker.request('alma.savings', {})
  assert.deepEqual(savings, {
    prompt: { available: true, savedTokens: 1826447, runs: 190, toolCalls: 1117 },
    // 27.21 rounds to one decimal; both stats routes are read, in order, exactly once.
    runtime: { available: true, savedTokens: 52933, commands: 80, averagePercent: 27.2 }
  })
  const paths = entry.calls.map(call => call.path)
  assert.equal(paths.filter(path => path === '/api/ptc/stats').length, 1)
  assert.equal(paths.filter(path => path === '/api/rtk/stats').length, 1)
  assert.ok(paths.indexOf('/api/ptc/stats') < paths.indexOf('/api/rtk/stats'))
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.savings coerces counters and only trusts an exact true', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/ptc\/stats$/, () => ok({
      // A truthy-but-not-true `available`, negative and numeric-string counters.
      available: 'yes', totalRuns: -5, totalToolCalls: '1117', totalSavedTokens: '1826447'
    })],
    [/^GET \/api\/rtk\/stats$/, () => ok({
      available: 1,
      summary: { totalCommands: '-80', totalSavedTokens: 'abc', avgSavingsPct: -3 }
    })]
  ])
  assert.deepEqual(await entry.worker.request('alma.savings', {}), {
    prompt: { available: false, savedTokens: 1826447, runs: 0, toolCalls: 1117 },
    runtime: { available: false, savedTokens: 0, commands: 0, averagePercent: 0 }
  })
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.savings degrades one side at a time and never fails on a bad reply', async () => {
  const prompt = { available: true, totalRuns: 3, totalToolCalls: 9, totalSavedTokens: 700 }
  const runtime = { available: true, summary: { totalCommands: 4, totalSavedTokens: 120, avgSavingsPct: 12.34 } }
  // A failed prompt read leaves the runtime side intact.
  const promptFailed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/ptc\/stats$/, () => ok({ error: 'ptc store not running' }, 500)],
    [/^GET \/api\/rtk\/stats$/, () => ok(runtime)]
  ])
  assert.deepEqual(await promptFailed.worker.request('alma.savings', {}), {
    prompt: { available: false, savedTokens: 0, runs: 0, toolCalls: 0 },
    runtime: { available: true, savedTokens: 120, commands: 4, averagePercent: 12.3 }
  })
  assert.deepEqual(promptFailed.worker.refusals, [])
  // A failed runtime read is symmetric.
  const runtimeFailed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/ptc\/stats$/, () => ok(prompt)],
    [/^GET \/api\/rtk\/stats$/, () => ok({ error: 'rtk store not running' }, 500)]
  ])
  assert.deepEqual(await runtimeFailed.worker.request('alma.savings', {}), {
    prompt: { available: true, savedTokens: 700, runs: 3, toolCalls: 9 },
    runtime: { available: false, savedTokens: 0, commands: 0, averagePercent: 0 }
  })
  assert.deepEqual(runtimeFailed.worker.refusals, [])
  // Both failing still resolves to two unavailable shapes, and an array is not an object either.
  const bothFailed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/ptc\/stats$/, () => ok([])],
    [/^GET \/api\/rtk\/stats$/, () => ok({ error: 'nope' }, 500)]
  ])
  assert.deepEqual(await bothFailed.worker.request('alma.savings', {}), {
    prompt: { available: false, savedTokens: 0, runs: 0, toolCalls: 0 },
    runtime: { available: false, savedTokens: 0, commands: 0, averagePercent: 0 }
  })
  assert.deepEqual(bothFailed.worker.refusals, [])
})

test('alma.storage reads the footprint and the sync state, and never carries the sync directory', async () => {
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/data\/storage$/, () => ok({ bytes: 254691840 })],
    [/^GET \/api\/cloud-sync\/state$/, () => ok({
      enabled: true,
      syncDir: '/Users/somebody/Alma',
      lastSnapshotAt: 1700000000000
    })]
  ])
  assert.deepEqual(await entry.worker.request('alma.storage', {}), {
    bytes: 254691840,
    // The epoch stamp stays milliseconds; the machine path never crosses.
    sync: { available: true, enabled: true, lastSnapshotAt: 1700000000000 }
  })
  const paths = entry.calls.map(call => call.path)
  assert.equal(paths.filter(path => path === '/api/data/storage').length, 1)
  assert.equal(paths.filter(path => path === '/api/cloud-sync/state').length, 1)
  for (const call of entry.calls) {
    if (call.path === '/api/data/storage' || call.path === '/api/cloud-sync/state') assert.equal(call.method, 'GET')
  }
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.storage zeroes a missing total, trusts only an exact true, and keeps bytes when sync fails', async () => {
  // No `bytes`, a truthy-but-not-true switch, and a missing snapshot: the total reads 0, sync is off.
  const partial = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/data\/storage$/, () => ok({})],
    [/^GET \/api\/cloud-sync\/state$/, () => ok({ enabled: 'yes' })]
  ])
  assert.deepEqual(await partial.worker.request('alma.storage', {}), {
    bytes: 0,
    sync: { available: true, enabled: false, lastSnapshotAt: null }
  })
  assert.deepEqual(partial.worker.refusals, [])
  // A failed sync read still answers the footprint, with the sync side marked unavailable.
  const syncFailed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/data\/storage$/, () => ok({ bytes: '2048' })],
    [/^GET \/api\/cloud-sync\/state$/, () => ok({ error: 'sync not running' }, 500)]
  ])
  assert.deepEqual(await syncFailed.worker.request('alma.storage', {}), {
    bytes: 2048,
    sync: { available: false, enabled: false, lastSnapshotAt: null }
  })
  assert.deepEqual(syncFailed.worker.refusals, [])
  // The footprint is required: its failure throws so the panel can hide the section.
  const storageFailed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/data\/storage$/, () => ok({ error: 'no data store' }, 500)],
    [/^GET \/api\/cloud-sync\/state$/, () => ok({ enabled: false })]
  ])
  assert.equal(await storageFailed.worker.request('alma.storage', {}).catch((error: Error) => error.message), 'no data store')
  assert.deepEqual(storageFailed.worker.refusals, [])
})

// ── Alma 状态 (vitals) ───────────────────────────────────────────────────────
// The endpoint's own domains: fatigue 0–100, level awake/tired/sleepy/sleeping, isNight boolean,
// energy 0–10, mood free text, updated the emotion file's ISO stamp.
test('alma.vitals reads the endpoint once and maps every supported field', async () => {
  // A portable past moment: the emotion stamp is only shown when it can be a real update time.
  const updated = new Date(Date.now() - 3600_000).toISOString()
  const entry = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/alma\/vitals$/, () => ok({
      fatigue: 42, level: 'sleepy', isNight: true, mood: 'cheerful', energy: 6, valence: 8, updated
    })]
  ])
  assert.deepEqual(await entry.worker.request('alma.vitals', {}), {
    available: true,
    fatigue: 42,
    level: 'sleepy',
    isNight: true,
    mood: 'cheerful',
    energy: 6,
    updated: Date.parse(updated)
  })
  const reads = entry.calls.filter(call => call.path === '/api/alma/vitals')
  assert.equal(reads.length, 1)
  assert.equal(reads[0].method, 'GET')
  assert.deepEqual(entry.worker.refusals, [])
})

test('alma.vitals clamps numbers to their documented bounds and drops unusable values', async () => {
  // Over-range values clamp; an unknown level, a non-boolean night flag, a blank mood and an
  // unparseable stamp all become null rather than a guess. Booleans and arrays are not numbers.
  const over = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/alma\/vitals$/, () => ok({
      fatigue: 140, level: 'napping', isNight: 'yes', mood: '   ', energy: 12.34, updated: 'not-a-date'
    })]
  ])
  assert.deepEqual(await over.worker.request('alma.vitals', {}), {
    available: true,
    fatigue: 100,
    level: null,
    isNight: null,
    mood: null,
    energy: 10,
    updated: null
  })
  assert.deepEqual(over.worker.refusals, [])
  // Under-range values clamp too; decimals are kept to one place for energy, and the level word is
  // trimmed before it is recognised.
  const under = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/alma\/vitals$/, () => ok({
      fatigue: -4, level: ' awake ', isNight: false, mood: ' tired ', energy: '3.55', updated: ''
    })]
  ])
  assert.deepEqual(await under.worker.request('alma.vitals', {}), {
    available: true,
    fatigue: 0,
    level: 'awake',
    isNight: false,
    mood: 'tired',
    energy: 3.6,
    updated: null
  })
  assert.deepEqual(under.worker.refusals, [])
  // A boolean, an array or a non-decimal string is not a number; the fields stay unavailable.
  const wrongTypes = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/alma\/vitals$/, () => ok({ fatigue: true, energy: [4], isNight: 1, updated: '2999-01-01T00:00:00.000Z' })]
  ])
  assert.deepEqual(await wrongTypes.worker.request('alma.vitals', {}), {
    available: true,
    fatigue: null,
    level: null,
    isNight: null,
    mood: null,
    energy: null,
    updated: null
  })
  assert.deepEqual(wrongTypes.worker.refusals, [])
})

test('alma.vitals marks a reply that is not a readable object unavailable', async () => {
  const empty = await mount([
    ...catalogRoutes(),
    // A JSON array is readable but is not the object this endpoint answers; every field stays null.
    [/^GET \/api\/alma\/vitals$/, () => ok([])]
  ])
  assert.deepEqual(await empty.worker.request('alma.vitals', {}), {
    available: false, fatigue: null, level: null, isNight: null, mood: null, energy: null, updated: null
  })
  assert.deepEqual(empty.worker.refusals, [])
  // An HTTP failure keeps Alma's own message, as the other reads do.
  const failed = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/alma\/vitals$/, () => ok({ error: 'vitals unavailable' }, 500)]
  ])
  assert.equal(await failed.worker.request('alma.vitals', {}).catch((error: Error) => error.message), 'vitals unavailable')
  assert.deepEqual(failed.worker.refusals, [])
})

test('alma.refs.search validates alma:// URIs, drops meta and degrades cleanly when absent', async () => {
  const okMount = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/refs\/search$/, () => ok({
      query: 'app',
      results: [
        { uri: 'alma://file/src/app.ts', kind: 'file', id: 'src/app.ts', title: 'app.ts', subtitle: 'src/app.ts', score: 1, meta: { secret: 'never-leak' } },
        { uri: 'https://bad.invalid/file', kind: 'file', id: 'bad1', title: 'bad1' },
        { uri: 'alma://file/bad(paren)', kind: 'file', id: 'bad2', title: 'bad2' },
        { uri: 'alma://file/bad space', kind: 'file', id: 'bad3', title: 'bad3' },
        { kind: 'file', id: 'missing-uri', title: 'missing' }
      ]
    })]
  ])
  const found = await okMount.worker.request('alma.refs.search', { query: 'app', workspaceId: 'w1' })
  assert.ok(okMount.calls.some(c => {
    const u = new URL(c.url)
    return c.method === 'GET' && u.pathname === '/api/refs/search' && u.searchParams.get('q') === 'app' && u.searchParams.get('workspaceId') === 'w1'
  }))
  assert.equal(found.available, true)
  assert.equal(found.items.length, 1)
  assert.deepEqual(found.items[0], {
    uri: 'alma://file/src/app.ts',
    kind: 'file',
    id: 'src/app.ts',
    label: 'app.ts',
    detail: 'src/app.ts'
  })
  assert.equal('meta' in found.items[0], false)

  const missingMount = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/refs\/search$/, () => ok({ error: 'Not Found' }, 404)]
  ])
  const missing = await missingMount.worker.request('alma.refs.search', { query: 'app' })
  assert.equal(missing.available, false)
  assert.deepEqual(missing.items, [])
})

test('alma.attachment.stage supports chunked uploads, validates magic bytes and preserves on send failure', async () => {
  const mounted = await mount([
    ...catalogRoutes(),
    [/^POST \/api\/attachments\/image$/, () => ok({ error: 'upload failed' }, 500)]
  ])
  const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const half = Math.ceil(tinyPngBase64.length / 2)
  const part1 = await mounted.worker.request('alma.attachment.stage', {
    name: 'clip.png',
    mediaType: 'image/png',
    base64: tinyPngBase64.slice(0, half),
    chunkIndex: 0,
    chunkCount: 2
  })
  assert.equal('partial' in part1 && part1.partial, true)
  const staged = await mounted.worker.request('alma.attachment.stage', {
    name: 'clip.png',
    mediaType: 'image/png',
    base64: tinyPngBase64.slice(half),
    token: part1.token,
    chunkIndex: 1,
    chunkCount: 2
  })
  assert.equal('partial' in staged, false)
  if (!('partial' in staged)) {
    assert.ok(staged.token)
    assert.equal(staged.name, 'clip.png')
    assert.equal(staged.mediaType, 'image/png')
    // A failed send must NOT discard the staged image so the user can retry or remove it.
    await assert.rejects(mounted.worker.request('alma.send', { threadId: 't1', prompt: '', stagedAttachments: [staged.token] }))
    const removed = await mounted.worker.request('alma.attachment.unstage', { token: staged.token })
    assert.equal(removed.removed, true)
  }
  // Spoofed MIME (plain text claiming to be image/png) must be rejected by magic-byte check.
  await assert.rejects(mounted.worker.request('alma.attachment.stage', {
    name: 'fake.png',
    mediaType: 'image/png',
    base64: Buffer.from('not a png').toString('base64')
  }), /不匹配/)
  // Reaching the staged image cap must reject with guidance rather than silently evicting earlier drafts' images.
  const tokens: string[] = []
  for (let i = 0; i < 5; i++) {
    const res = await mounted.worker.request('alma.attachment.stage', {
      name: `img-${i}.png`,
      mediaType: 'image/png',
      base64: tinyPngBase64
    })
    assert.equal('partial' in res, false)
    if (!('partial' in res)) tokens.push(res.token)
  }
  await assert.rejects(mounted.worker.request('alma.attachment.stage', {
    name: 'img-overflow.png',
    mediaType: 'image/png',
    base64: tinyPngBase64
  }), /上限/)
  // The oldest staged image must still exist (not silently evicted).
  const oldestRemoved = await mounted.worker.request('alma.attachment.unstage', { token: tokens[0] })
  assert.equal(oldestRemoved.removed, true)
  for (const tok of tokens.slice(1)) {
    await mounted.worker.request('alma.attachment.unstage', { token: tok })
  }
})

test('alma.compat.check is strictly read-only and reports per-endpoint availability', async () => {
  const mounted = await mount([
    ...catalogRoutes(),
    [/^GET \/api\/refs\/search$/, () => ok({ query: '', results: [] })],
    [/^GET \/api\/skills$/, () => ok([])],
    [/^GET \/api\/prompts$/, () => ok([])],
    [/^GET \/api\/search\/threads$/, () => ok({ results: [] })],
    [/^GET \/api\/todos$/, () => ok([])],
    [/^GET \/api\/usage\/stats$/, () => ok({ error: 'Not Found' }, 404)]
  ])
  const beforeCount = mounted.calls.length
  const report = await mounted.worker.request('alma.compat.check', {})
  const probeCalls = mounted.calls.slice(beforeCount)
  assert.ok(probeCalls.length >= 6)
  assert.ok(probeCalls.every(c => c.method === 'GET'))
  assert.ok(Array.isArray(report.items) && report.items.length >= 6)
  assert.ok(report.items.some((item: { key: string; status: string }) => item.key === 'usage' && item.status === 'degraded'))
  assert.ok(report.items.some((item: { key: string; status: string }) => item.key === 'workspaces' && item.status === 'ok'))
})
