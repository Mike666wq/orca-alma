import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'


export function chunk(role, text) {
  return { sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text } }
}

export function texts(message) {
  return message.parts.filter(p => p?.type === 'text' && typeof p.text === 'string' && p.text).map(p => p.text)
}

// Keep independent WS and history cursors. Either source can lag the other.
export function render(threadId, emit, history) {
  const raw = id => typeof id === 'string' && id.startsWith(threadId + '--') ? id.slice(threadId.length + 2) : id
  const old = new Set(history.map(raw))
  const messages = new Map()
  const tools = new Map()
  function progress(part) {
    if (!part || typeof part.type !== 'string' || !(part.type.startsWith('tool-') || part.type === 'dynamic-tool')) return
    const toolCallId = part.toolCallId
    if (typeof toolCallId !== 'string' || !/^[\w.:-]{1,200}$/.test(toolCallId)) return
    const previous = tools.get(toolCallId)
    const status = ['output-error', 'output-denied'].includes(part.state) || part.output?.isError === true ? 'failed'
      : part.state === 'output-available' ? 'completed' : 'in_progress'
    if (previous && (previous === status || previous !== 'in_progress')) return
    tools.set(toolCallId, status)
    if (previous) emit({ sessionUpdate: 'tool_call_update', toolCallId, status })
    else {
      const name = part.toolName || (part.type === 'dynamic-tool' ? 'Tool' : part.type.slice(5))
      const title = typeof name === 'string' && /^[\w.-]{1,96}$/.test(name) ? name : 'Tool'
      emit({ sessionUpdate: 'tool_call', toolCallId, title, status })
    }
  }
  function publish(m, text) {
    if (text.startsWith(m.sent) && text.length > m.sent.length) {
      emit(chunk('assistant', text.slice(m.sent.length)))
      m.sent = text
    }
  }
  function snapshot(row, live = false) {
    const id = raw(row.message?.id || row.id)
    if (!id || old.has(id) || row.message?.role !== 'assistant' || !Array.isArray(row.message.parts)) return
    if (!messages.has(id)) messages.set(id, { sent: '', seq: new Map() })
    const m = messages.get(id)
    if (live && !m.parts) m.parts = row.message.parts.map(p => p?.type === 'text' ? String(p.text ?? '') : null)
    for (const part of row.message.parts) progress(part)
    publish(m, texts(row.message).join(''))
  }
  return {
    snapshot,
    event({ type, data }) {
      if (data.threadId !== threadId) return
      if (type === 'generation_error') this.error = true
      if (type === 'generation_stopped') this.stopped = true
      if (type === 'message_added' || type === 'message_updated') snapshot(data, type === 'message_added')
      if (type !== 'message_delta' || !Array.isArray(data.deltas)) return
      for (const d of data.deltas) {
        if (d?.type !== 'text_append' || typeof d.text !== 'string') continue
        const m = messages.get(raw(d.messageId || data.messageId))
        const i = d.partIndex
        if (!m?.parts || !Number.isSafeInteger(i) || i < 0 || i > m.parts.length || m.parts[i] === null ||
            !Number.isFinite(d.seq) || d.seq <= (m.seq.get(i) ?? -Infinity)) continue
        m.seq.set(i, d.seq)
        m.parts[i] = (m.parts[i] || '') + d.text
        publish(m, m.parts.join(''))
      }
    }
  }
}

// A client owns one protocol connection. Never share session state across clients.
export function createAgent({ base = 'http://127.0.0.1:23001', write, expectedWorkspace, model, beforeSend, onAccepted, replay = true }) {
  const sessions = new Map()
  const fail = (message, code = -32000) => { throw Object.assign(new Error(message), { code }) }
  const invalid = message => fail(message, -32602)
  const validId = id => typeof id === 'string' && /^[\w-]{1,200}$/.test(id)

  let initialized = false
  let closing = false

  function endpoint() {
    const value = base
    if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/.test(value)) fail('Expected a loopback Alma origin')
    return new URL(value.replace('://localhost', '://127.0.0.1')).origin
  }

  async function api(path, body) {
    const url = endpoint() + '/api/' + path
    const response = await fetch(url, {
      redirect: 'error', signal: AbortSignal.timeout(8000),
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    }).catch(() => fail('Alma unreachable, redirected or timed out'))
    if (!response.ok) fail(`Alma HTTP ${response.status}`)
    const result = await response.json().catch(() => fail('Invalid Alma JSON'))
    if (!result || result.error) fail('Alma request failed')
    return result
  }

  async function workspace(cwd) {
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) invalid('Expected absolute cwd')
    const path = await realpath(cwd).catch(() => invalid('Unknown cwd'))
    if (!(await stat(path)).isDirectory()) invalid('Expected directory')
    const rows = await api('workspaces?includeHiddenTemporary=true&includeWorktrees=true')
    if (!Array.isArray(rows)) fail('Invalid workspace list')
    const matches = []
    for (const w of rows) {
      if (!w || w.isDeleted || w.archivedAt || w.isArchived || w.deletedAt || w.remoteHostId || w.isRemote || w.remoteId ||
          w.sshHost || w.sshConnectionId || (w.hostId != null && w.hostId !== 'local')) continue
      if (typeof w.path === 'string' && isAbsolute(w.path) && await realpath(w.path).catch(() => null) === path) matches.push(w)
    }
    const id = matches[0]?.id
    if (matches.length !== 1 || !validId(id) || rows.filter(w => w?.id === id).length !== 1) invalid('Expected exactly one local Alma workspace for cwd')
    return { path, id }
  }

  function localThread(t) {
    return t && !t.isDeleted && !t.isRemote && !t.remoteHostId && !t.remoteId && !t.sshHost && !t.sshConnectionId &&
      (t.hostId == null || t.hostId === 'local') && !t.deletedAt && !t.archivedAt && !t.isArchived
  }

  async function inspect(s) {
    const thread = await api(s.route)
    if (!localThread(thread) || thread.id !== s.threadId || thread.workspaceId !== s.id || !Array.isArray(thread.messages) ||
        thread.messagesOffset > 0 || (thread.messagesTotal != null && thread.messagesTotal !== thread.messages.length) ||
        new Set(thread.messages.map(row => row?.id)).size !== thread.messages.length ||
        thread.messages.some(row => !validId(row?.id) || !Array.isArray(row.message?.parts) || row.threadId != null && row.threadId !== s.threadId)) fail('Thread binding or history invalid')
    const run = await api(s.route + '/run-status')
    if (typeof run.busy !== 'boolean' || (run.id != null && run.id !== s.threadId)) fail('Invalid run status')
    return { rows: thread.messages, busy: run.busy || !!thread.isGenerating || run.state === 'running', state: run.state, activity: run.activity }
  }

  async function create(params, load = false) {
    if (load && !validId(params.sessionId)) invalid('Invalid session id')
    if (params.mcpServers !== undefined && (!Array.isArray(params.mcpServers) || params.mcpServers.length)) invalid('External MCP servers unsupported')
    const w = await workspace(params.cwd)
    if (expectedWorkspace && w.id !== expectedWorkspace) invalid('Workspace changed')
    if (load) {
      const threadId = params.sessionId
      const prior = sessions.get(threadId)
      if (prior?.turn || prior?.loading) fail('Session busy')
      if (prior && (prior.path !== w.path || prior.id !== w.id)) invalid('Workspace changed')
      const s = { ...w, threadId, route: 'threads/' + threadId, loading: true }
      sessions.set(threadId, s)
      try {
        const { rows, busy } = await inspect(s)
        if (busy) fail('Session busy')
        if ((await workspace(params.cwd)).id !== w.id) fail('Workspace changed')
        s.history = rows.map(row => row.id)
        if (replay) for (const { message } of rows) {
          if (!['user', 'assistant'].includes(message.role)) continue
          for (const text of texts(message)) write({ method: 'session/update', params: { sessionId: threadId, update: chunk(message.role, text) } })
        }
        s.loading = false
        return {}
      } catch (error) {
        if (prior) sessions.set(threadId, prior)
        else sessions.delete(threadId)
        throw error
      }
    }
    const t = await api('threads', { title: 'Alma ACP', workspaceId: w.id })
    if (!validId(t.id) || t.workspaceId !== w.id || t.isGenerating || sessions.has(t.id)) fail('Invalid new thread')
    const s = { ...w, threadId: t.id, route: `threads/${t.id}`, history: [] }
    const { rows, busy } = await inspect(s)
    if (busy || rows.length || sessions.has(t.id)) fail('Thread already in use')
    sessions.set(t.id, s)
    return { sessionId: t.id }
  }

  async function connect(turn) {
    const socket = new WebSocket(endpoint().replace(/^http/, 'ws') + '/ws/threads')
    turn.socket = socket
    await new Promise((resolve, reject) => {
      const timer = setTimeout(done, 3000)
      function done(event) {
        clearTimeout(timer)
        if (event?.type === 'open') resolve()
        else reject(new Error('No event stream'))
      }
      for (const type of ['open', 'error', 'close']) socket.addEventListener(type, done, { once: true })
    })
    return socket
  }

  function additions(s, rows, turn) {
    const added = rows.slice(s.history.length)
    const users = added.filter(r => r.message.role === 'user')
    if (s.history.some((id, i) => rows[i]?.id !== id) || users.length > 1 ||
        (turn.userId && users[0]?.id !== turn.userId) ||
        (users.length && texts(users[0].message).join('') !== turn.text)) fail('Concurrent thread modification')
    if (users.length) turn.userId = users[0].id
    return added
  }

  async function stop(s, turn) {
    // Alma has no compare-and-stop by turn id. Never reconnect to issue a late stop.
    try {
      if ((await workspace(s.path)).id !== s.id) return
      const { rows, busy, activity } = await inspect(s)
      additions(s, rows, turn)
      if (!turn.userId || !busy || turn.finished || !turn.started || activity?.queuedSteers ||
          activity?.generating === false || activity?.sending > 1 || turn.socket?.readyState !== WebSocket.OPEN) return
      turn.socket.send(JSON.stringify({ type: 'stop_generation', data: { threadId: s.threadId } }))
    } catch { console.error('Alma stop could not be confirmed') }
  }

  const cancelled = { stopReason: 'cancelled' }
  async function prompt({ sessionId, prompt }) {
    const s = sessions.get(sessionId)
    if (s?.turn || s?.loading) fail('Session busy')
    if (!s || s.retired) invalid('Unknown or closed session')
    if (!Array.isArray(prompt) || prompt.some(p => p?.type !== 'text' || typeof p.text !== 'string')) invalid('Text blocks only')
    const text = prompt.map(p => p.text).join('\n')
    if (!text.trim()) invalid('Empty prompt')
    const turn = s.turn = { text, wake: new AbortController() }
    const emit = update => {
      if (!turn.cancel && s.turn === turn && !closing) write({ method: 'session/update', params: { sessionId, update } })
    }
    const output = render(sessionId, emit, s.history)
    try {
      const socket = await connect(turn).catch(() => null)
      socket?.addEventListener('message', event => {
        if (s.turn !== turn || !turn.sending) return
        let packet
        try { packet = JSON.parse(event.data) } catch { return }
        if (packet?.data?.threadId !== sessionId) return
        if (['generation_completed', 'generation_error', 'generation_stopped'].includes(packet.type)) turn.finished = true
        if (turn.cancel) return
        if (turn.accepted) output.event(packet)
        else turn.queue.push(packet)
      })
      if (turn.cancel) return cancelled
      if ((await workspace(s.path)).id !== s.id) fail('Workspace changed')
      const before = await inspect(s)
      if (before.busy || JSON.stringify(before.rows.map(r => r.id)) !== JSON.stringify(s.history)) fail('Thread busy or changed externally')
      if (turn.cancel || closing) return cancelled
      if (beforeSend) await beforeSend()
      if (turn.cancel || closing) return cancelled
      turn.queue = []
      turn.sending = true
      // An ambiguous POST must never be retried or stopped as if it were ours.
      s.retired = true
      const sent = await api(s.route + '/send', { text, ...(model && { model }) })
      if (sent.steered) fail('Alma steered the message into an existing turn. Check the thread before resending.')
      if (sent.ok !== true || sent.queued || sent.started !== true || sent.threadId !== sessionId) fail('Alma did not confirm an exclusive turn. Check the thread before resending.')
      turn.started = true
      turn.accepted = true
      onAccepted?.(sent)
      for (const packet of turn.queue) output.event(packet)
      turn.queue = []
      const deadline = Date.now() + 30 * 60_000
      let idleSince
      while (Date.now() < deadline) {
        if (turn.cancel || closing) {
          if (!closing || !expectedWorkspace) await stop(s, turn)
          return cancelled
        }
        if (output.error) fail('Generation failed')
        if (output.stopped) return cancelled
        const current = await inspect(s)
        if (turn.cancel) continue
        const added = additions(s, current.rows, turn)
        if (turn.userId) for (const row of added) output.snapshot(row)
        if (!current.busy) {
          if (current.state === 'error' || output.error) fail('Generation failed')
          if (current.state === 'stopped' || output.stopped) return cancelled
          if (turn.userId && current.state === 'done' && added.some(r => r.message.role === 'assistant')) {
            if ((await workspace(s.path)).id !== s.id) fail('Workspace changed')
            s.history = current.rows.map(r => r.id)
            s.retired = false
            return turn.cancel ? cancelled : { stopReason: 'end_turn' }
          }
          idleSince ??= Date.now()
          if (Date.now() - idleSince > 8000) fail('No confirmed assistant reply')
        } else idleSince = undefined
        await sleep(turn.socket?.readyState === WebSocket.OPEN ? 1600 : 600, undefined, { signal: turn.wake.signal }).catch(() => {})
      }
      fail('Turn timed out')
    } finally {
      turn.socket?.close()
      s.turn = null
    }
  }

  async function dispatch(method, params) {
    if (closing) fail('Connection closed')
    if (method === 'initialize') {
      if (initialized) fail('Already initialized')
      if (!Number.isInteger(params.protocolVersion) || params.protocolVersion < 1) invalid('Expected ACP protocol version')
      endpoint()
      initialized = true
      return { protocolVersion: 1, agentInfo: { name: 'alma', version: '0.80.0' },
        agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: false } }, authMethods: [] }
    }
    if (!initialized) fail('Initialize first', -32002)
    if (method === 'session/load') return create(params, true)
    if (method === 'session/new') return create(params)
    if (method === 'session/prompt') return prompt(params)
    if (method === 'session/cancel') {
      cancel(sessions.get(params.sessionId)?.turn)
      return {}
    }
    fail('Method not found', -32601)
  }

  function cancel(turn) {
    if (!turn) return
    turn.cancel = true
    turn.wake.abort()
  }
  return {
    dispatch,
    close() {
      closing = true
      for (const s of sessions.values()) cancel(s.turn)
    }
  }
}
