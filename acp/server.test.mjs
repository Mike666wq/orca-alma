import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('.', import.meta.url))
const other = fileURLToPath(new URL('../', import.meta.url))
const init = { protocolVersion: 1, clientCapabilities: {} }
const sessionId = 't1'
const params = { sessionId, cwd, mcpServers: [] }
const text = text => ({ type: 'text', text })
const question = { sessionId, prompt: [text('你好')] }
const row = (id, role, ...parts) => ({ id, threadId: sessionId, message: { id, role, parts } })

async function fixture(t, origin) {
  const f = { projects: [{ id: 'w1', path: cwd }, { id: 'w2', path: other }],
    thread: { id: sessionId, workspaceId: 'w1', messages: [] }, run: { busy: false, state: 'idle' },
    calls: [], updates: [], frames: [] }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const data of req) body += data
    const route = req.url.split('?')[0]
    f.calls.push(`${req.method} ${route}`)
    const reply = (data, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    if (route === '/api/workspaces') {
      if (f.redirect) return res.writeHead(307, { location: '/forbidden' }).end()
      return reply(f.projects)
    }
    if (route === '/api/threads') {
      assert.equal(JSON.parse(body).workspaceId, 'w1')
      return reply(f.thread)
    }
    if (route === '/api/threads/t1') return reply(f.thread)
    if (route === '/api/threads/t1/run-status') return reply(f.run)
    if (route === '/api/threads/t1/send') {
      assert.deepEqual(JSON.parse(body), { text: '你好' })
      return f.send(reply)
    }
    reply({}, 404)
  })
  const sockets = new Set()
  server.on('upgrade', (req, socket) => {
    if (f.noWS) return socket.destroy()
    assert.equal(req.url, '/ws/threads')
    sockets.add(socket)
    socket.on('error', () => {}).on('close', () => sockets.delete(socket))
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    f.event = (type, data) => {
      const bytes = Buffer.from(JSON.stringify({ type, data: { threadId: sessionId, ...data } }))
      const n = bytes.length
      const header = Buffer.from(n < 126 ? [129, n] : [129, 126, n >> 8, n & 255])
      socket.write(Buffer.concat([header, bytes]))
    }
    let buf = Buffer.alloc(0)
    socket.on('data', bytes => {
      buf = Buffer.concat([buf, bytes])
      while (buf.length >= 6) {
        const n = buf[1] & 127
        if (buf.length < 6 + n) return
        if ((buf[0] & 15) === 8) return socket.end()
        f.frames.push(JSON.parse(buf.subarray(6, 6 + n).map((b, i) => b ^ buf[2 + i % 4]).toString()))
        buf = buf.subarray(6 + n)
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const child = spawn(process.execPath, ['server.mjs'], { cwd, env: { ALMA_BASE_URL: origin ?? `http://127.0.0.1:${server.address().port}` }, stdio: ['pipe', 'pipe', 'inherit'] })
  t.after(() => {
    child.kill()
    for (const socket of sockets) socket.destroy()
    server.close()
    server.closeAllConnections()
  })
  let seq = 0
  const pending = new Map()
  createInterface({ input: child.stdout }).on('line', line => {
    const packet = JSON.parse(line)
    assert.equal(packet.jsonrpc, '2.0')
    if (packet.method === 'session/update') {
      assert.equal(packet.params.sessionId, sessionId)
      f.updates.push(packet.params.update)
      f.onUpdate?.()
    } else {
      pending.get(packet.id)(packet)
      pending.delete(packet.id)
    }
  })
  f.call = (method, params, notify = false) => {
    const id = notify ? undefined : ++seq
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    if (!notify) return new Promise(resolve => pending.set(id, resolve))
  }
  f.open = async () => {
    const { result } = await f.call('initialize', init)
    assert.equal(result.agentInfo.version, '0.80.0')
    assert.equal(result.protocolVersion, 1)
    assert.equal(result.agentCapabilities.loadSession, true)
    assert.deepEqual((await f.call('session/new', { cwd, mcpServers: [] })).result, { sessionId })
  }
  return f
}

const options = { timeout: 8000 }
test('stdio stream filters foreign events, old seq, non-text parts and snapshot duplicates', options, async t => {
  const f = await fixture(t)
  await f.open()
  f.send = reply => {
    f.thread.messages.push(row('u', 'user', text('你好')))
    f.run = { busy: true, state: 'running' }
    f.event('message_added', { ...row('x', 'assistant', text('foreign')), threadId: 'other' })
    f.event('message_added', row('a', 'assistant', { type: 'reasoning', text: 'hidden' }, text('')))
    const d = { type: 'text_append', messageId: 'a', partIndex: 1, seq: 2, text: '你' }
    f.event('message_delta', { deltas: [d, d, { ...d, seq: 1 }] })
    reply({ ok: true, started: true, threadId: sessionId }, 202)
  }
  f.onUpdate = () => {
    if (f.updates.length !== 1) return
    f.thread.messages.push(row('a', 'assistant', text('你好！')))
    f.run = { busy: false, state: 'done' }
  }
  assert.deepEqual((await f.call('session/prompt', question)).result, { stopReason: 'end_turn' })
  assert.deepEqual(f.updates.map(u => u.content.text), ['你', '好！'])
})

test('reports tool progress without sending tool payloads and finishes from a snapshot if WebSocket fails', options, async t => {
  const f = await fixture(t)
  await f.open()
  f.noWS = true
  const tool = { type: 'tool-Edit', toolCallId: 'edit1', state: 'input-available', input: { private: 'do not copy' } }
  f.send = reply => {
    f.thread.messages.push(row('u', 'user', text('你好')), row('a', 'assistant', tool))
    f.run = { busy: true, state: 'running' }
    reply({ ok: true, started: true, threadId: sessionId }, 202)
  }
  f.onUpdate = () => {
    if (f.updates.length !== 1) return
    f.thread.messages[1] = row('a', 'assistant', { ...tool, state: 'output-available', output: 'private' }, text('完成'))
    f.run = { busy: false, state: 'done' }
  }
  assert.deepEqual((await f.call('session/prompt', question)).result, { stopReason: 'end_turn' })
  assert.deepEqual(f.updates, [
    { sessionUpdate: 'tool_call', toolCallId: 'edit1', title: 'Edit', status: 'in_progress' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'edit1', status: 'completed' },
    { sessionUpdate: 'agent_message_chunk', content: text('完成') }
  ])
})

test('invalid params and ambiguous receipts never retry a POST', options, async t => {
  const f = await fixture(t)
  assert.equal((await f.call('initialize', [])).error.code, -32602)
  await f.open()
  f.send = reply => reply({ ok: true })
  assert.ok((await f.call('session/prompt', question)).error)
  assert.ok((await f.call('session/prompt', question)).error)
  assert.equal(f.calls.filter(c => c.endsWith('/send')).length, 1)
})

test('load verifies cwd, binding and idle status before any replay', options, async t => {
  const f = await fixture(t)
  await f.call('initialize', init)
  f.thread.messages.push(row('u', 'user', text('Q')), row('s', 'system', text('private')), row('a', 'assistant', { type: 'tool-X', text: 'secret' }, text('A')))
  for (const cwd of ['.', other, cwdMissing()]) assert.ok((await f.call('session/load', { ...params, cwd })).error)
  f.run.busy = true
  assert.ok((await f.call('session/load', params)).error)
  f.run.busy = false
  f.thread.remoteHostId = 'remote'
  assert.ok((await f.call('session/load', params)).error)
  delete f.thread.remoteHostId
  assert.deepEqual(f.updates, [])
  assert.deepEqual((await f.call('session/load', params)).result, {})
  assert.deepEqual(f.updates.map(u => [u.sessionUpdate, u.content.text]), [['user_message_chunk', 'Q'], ['agent_message_chunk', 'A']])
  assert.ok((await f.call('session/prompt', { sessionId, prompt: [{ type: 'image' }] })).error)
  f.run.busy = true
  assert.ok((await f.call('session/prompt', question)).error)
  f.call('session/cancel', { sessionId }, true)
  assert.equal(f.calls.some(c => c.startsWith('POST')), false)
  assert.deepEqual(f.frames, [])
})
function cwdMissing() { return cwd + 'missing-acp-fixture' }

for (const takeover of [false, true]) test(`cancel serializes with send and checks ownership (takeover ${takeover})`, options, async t => {
  const f = await fixture(t)
  await f.open()
  const sent = Promise.withResolvers()
  f.send = reply => sent.resolve(reply)
  const turn = f.call('session/prompt', question)
  const reply = await sent.promise
  f.call('session/cancel', { sessionId }, true)
  assert.ok((await f.call('session/prompt', question)).error)
  assert.ok((await f.call('session/load', params)).error)
  f.thread.messages.push(row('u', 'user', text(takeover ? 'other' : '你好')))
  f.run = { busy: true, state: 'running' }
  reply({ ok: true, threadId: sessionId, started: true }, 202)
  assert.deepEqual((await turn).result, { stopReason: 'cancelled' })
  assert.ok((await f.call('session/prompt', question)).error)
  assert.deepEqual(f.frames, takeover ? [] : [{ type: 'stop_generation', data: { threadId: sessionId } }])
  assert.equal(f.calls.filter(c => c.endsWith('/send')).length, 1)
})

test('reject non-loopback origins, redirects, ambiguous and remote projects', options, async t => {
  const remote = await fixture(t, 'http://127.0.0.1@example.invalid')
  assert.ok((await remote.call('initialize', init)).error)
  const f = await fixture(t)
  await f.call('initialize', init)
  f.redirect = true
  assert.ok((await f.call('session/new', { cwd })).error)
  f.redirect = false
  f.projects[1].path = cwd + '.'
  assert.ok((await f.call('session/new', { cwd })).error)
  f.projects = [{ id: 'w1', path: cwd, isRemote: true }]
  assert.ok((await f.call('session/new', { cwd })).error)
  assert.deepEqual(f.calls, Array(3).fill('GET /api/workspaces'))
})
