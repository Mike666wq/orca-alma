import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AlmaRequests, AlmaReview, AlmaReviewFile } from './protocol'
import { changes, checkBranch, checked, cleanSource, regular, relativeFile } from './reviewGit.ts'

type Get = AlmaRequests['alma.review.get']['input']
type Open = AlmaRequests['alma.review.open']['input']
type Host = Pick<OrcaWorkerApi['host'], 'call'>

function id(value: unknown) {
  const key = checked(value, 256)
  if (!/^[\w][\w.:-]*$/.test(key)) throw new Error('无效的会话、项目或消息 ID')
  return key
}

// Review crosses from an HTTP service to local files. Never follow a redirect or accept a remote service.
class HistoryLimit extends Error {}
async function read(base: string, path: string, maxBytes = 2 * 1024 * 1024) {
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:\/[\w.-]+)*$/.test(base)) {
    throw new Error('仅支持本机 Alma 服务审查')
  }
  const response = await fetch(base + path, { redirect: 'error', signal: AbortSignal.timeout(6000) })
  if (!response.ok || !response.body) throw new Error('无法验证 Alma 会话或项目')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > maxBytes) {
      await reader.cancel()
      throw new HistoryLimit('Alma 返回数据过长')
    }
    chunks.push(value)
  }
  const row = JSON.parse(Buffer.concat(chunks).toString())
  if (!row || row.deletedAt || row.archivedAt || row.isDeleted || row.isArchived || row.isRemote ||
      row.sshHost || row.sshConnectionId || row.remoteId || row.remoteHostId || (row.hostId != null && row.hostId !== 'local')) {
    throw new Error('会话或项目不可用')
  }
  return row
}

function canonical(path: string) {
  if (!checked(path, 4096).startsWith('/') || path === '/' || resolve(path) !== path || path.includes('\\')) {
    throw new Error('项目目录无效')
  }
  return realpath(path)
}

async function context(host: Host, base: string, threadId: string, history: boolean) {
  const endpoint = `/api/threads/${encodeURIComponent(id(threadId))}`
  // A large tool transcript can exceed the history budget. Fall back to a validated
  // metadata row, never a path provided by the panel, even if the latest reply is huge.
  const thread = await read(base, `${endpoint}?tail=${history ? 35 : 1}`, 6 * 1024 * 1024).catch(async error => {
    if (!(error instanceof HistoryLimit)) throw error
    const list = await read(base, '/api/threads')
    const rows = Array.isArray(list) ? list.filter(row => row?.id === threadId) : []
    const row = rows[0]
    if (rows.length !== 1 || row.isArchived || row.archivedAt || row.deletedAt || row.isDeleted || row.isRemote ||
        row.remoteHostId || row.remoteId || row.sshHost || row.sshConnectionId || (row.hostId != null && row.hostId !== 'local')) throw error
    return { id: row.id, workspaceId: row.workspaceId, messages: [] }
  })
  if (thread.id !== threadId) throw new Error('会话已失效')
  const project = await read(base, `/api/workspaces/${encodeURIComponent(id(thread.workspaceId))}`)
  if (project.id !== thread.workspaceId) throw new Error('项目已失效')
  const { workspaces, truncated } = await host.call('workspace.list', {})
  if (truncated || workspaces.length > 4096) throw new Error('无法核实完整工作区列表')
  const root = await canonical(project.path)
  const local = workspaces.filter(w => w.kind === 'worktree' && w.hostId === 'local')
  const matches = []
  for (const w of local) {
    try {
      if (await canonical(w.path) === root) matches.push(w)
    } catch { /* A stale entry cannot authorize a local path. */ }
  }
  const w = matches[0]
  if (matches.length !== 1 || w.path !== root || project.path !== root ||
      workspaces.some(row => row !== w && (row.id === w.id || row.path === root))) {
    throw new Error('未找到唯一匹配的本机 Orca 工作树')
  }
  const marker = await lstat(join(root, '.git'))
  if (!marker.isDirectory() && !marker.isFile()) throw new Error('工作树已失效')
  const branch = checked(w.branch, 256).replace(/^refs\/heads\//, '')
  const workspaceId = checked(w.id, 8192)
  await checkBranch(root, branch)
  return { root, workspaceId, branch, messages: thread.messages }
}

// A filename, prose or cumulative file-writes counter cannot identify this turn's hunks.
// Require matching before/after text for every hunk in the file. The starting line, when
// present on the tool receipt, also guards against repeated text elsewhere in the file.
async function evidenced(files: AlmaReviewFile[], messages: unknown, messageId: string, root: string, base: string, threadId: string) {
  const rows = Array.isArray(messages) ? messages.filter(row => row?.id === messageId) : []
  const message = rows[0]?.message
  if (rows.length > 1 || (message && message.role !== 'assistant')) return []
  const edits = new Map<string, { before: string; after: string; line?: number }[]>()
  function add(path: unknown, before: unknown, after: unknown, line?: number) {
    if (typeof path !== 'string' || typeof before !== 'string' || !before || typeof after !== 'string' || !after) return
    const name = path.startsWith(root + '/') ? path.slice(root.length + 1) : path
    if (!edits.has(name)) edits.set(name, [])
    const lhs = before.replace(/\n$/, '').split('\n'), rhs = after.replace(/\n$/, '').split('\n')
    let start = 0
    while (start < lhs.length && start < rhs.length && lhs[start] === rhs[start]) start++
    while (lhs.length > start && rhs.length > start && lhs.at(-1) === rhs.at(-1)) { lhs.pop(); rhs.pop() }
    edits.get(name)!.push({ before: lhs.slice(start).join('\n'), after: rhs.slice(start).join('\n'),
      ...(line && { line: Math.max(1, line + start - (rhs.length === start ? 1 : 0)) }) })
  }
  if (Array.isArray(message?.parts)) {
    for (const part of message.parts) {
      const input = part?.input
      const receipt = part?.output
      if (part?.type !== 'tool-Edit' || part.state !== 'output-available' || input?.replace_all ||
          !receipt || receipt.isError || receipt.success === false || receipt.changed === false) continue
      const confirmed = receipt.changed === true && receipt.replacements === 1 && receipt.file_path === input?.file_path &&
        Number.isSafeInteger(receipt.start_line) && receipt.start_line > 0
      if (confirmed || receipt.success === true) {
        add(input?.file_path, input?.old_string, input?.new_string, confirmed ? receipt.start_line : undefined)
      }
    }
  }
  if (!edits.size) {
    const data = await read(base, `/api/threads/${encodeURIComponent(threadId)}/file-writes`).catch(() => null)
    if (Array.isArray(data?.fileWrites)) {
      for (const row of data.fileWrites) {
        if (row?.messageId === messageId && (!row.threadId || row.threadId === threadId) && row.type === 'edit' &&
            !row.error && row.success !== false) add(row.filePath, row.oldString, row.newString)
      }
    }
  }
  return files.filter(file => {
    const records = edits.get(file.path)
    if (!records || file.staged || !file.hunks.length || !file.canOpen) return false
    return file.hunks.every(hunk => {
      const body = hunk.patch.split('\n').slice(1, -1)
      if (!body.length || body.some(line => !/^[-+]/.test(line))) return false
      const content = (prefix: string) => body.filter(line => line.startsWith(prefix)).map(line => line.slice(1)).join('\n')
      const old = content('-'), current = content('+')
      if (!old && !current) return false
      return records.some(({ before, after, line }) => (line ? line === hunk.line : file.hunks.length === 1 && !!old && !!current) &&
        before === old && after === current)
    })
  })
}

function launch(args: string[]): Promise<string> {
  const cli = process.env.ORCA_CLI_COMMAND || (process.env.ORCA_DEV_REPO_ROOT ? 'orca-dev' : process.platform === 'linux' ? 'orca-ide' : 'orca')
  return new Promise((resolve, reject) => {
    execFile(cli, args, { shell: false, timeout: 8000, maxBuffer: 65536 }, (error, stdout) => {
      if (error) reject(new Error('Orca 文件命令执行失败'))
      else resolve(stdout)
    })
  })
}

export function createReview(host: Host, baseUrl: () => Promise<string>, run = launch) {
  return {
    async get(input: Get): Promise<AlmaReview> {
      const messageId = input.messageId === undefined ? undefined : id(input.messageId)
      const base = await baseUrl()
      const { root, branch, workspaceId, messages } = await context(host, base, input.threadId, !!messageId)
      const raw = input.path === undefined ? undefined : checked(input.path, 4096)
      const path = raw === undefined ? undefined : relativeFile(raw.startsWith(root + '/') ? raw.slice(root.length + 1) : raw)
      if (path) await regular(root, path)
      const { files, omitted } = await changes(root, path)
      if (path && !files.length && !omitted) {
        const clean = await cleanSource(root, path)
        if (clean) {
          await checkBranch(root, branch)
          return { scope: 'workspace', root, branch, workspaceId, files: [clean], notice: '该文件当前无改动，只能打开所示分支的现有源码。历史版本的行号可能已变化。' }
        }
      }
      await checkBranch(root, branch)
      const turn = messageId && files.length ? await evidenced(files, messages, messageId, root, base, input.threadId) : []
      const notice = [turn.length ? '仅显示与消息记录吻合的变更，原生 Diff 会打开整个文件。' : '当前项目可能已移动或切换分支，以下是工作区现状，可能包含其他修改。',
        omitted ? '部分变更超出限制或无法安全展示。' : ''].join('')
      return { scope: turn.length ? 'turn' : 'workspace', root, branch, workspaceId, files: turn.length ? turn : files,
        ...(notice && { notice }) }
    },
    async open(input: Open) {
      const { kind, line, staged } = input
      if (!['workspace', 'source', 'diff'].includes(kind) || (line !== undefined && (!Number.isSafeInteger(line) || line < 1 || line > 10000000)) ||
          (staged !== undefined && typeof staged !== 'boolean')) throw new Error('打开参数无效')
      const path = kind === 'workspace' && input.path === '' ? '' : relativeFile(input.path)
      const { root, workspaceId, branch } = await context(host, await baseUrl(), input.threadId, false)
      if (workspaceId !== checked(input.workspaceId, 8192) || branch !== checked(input.branch, 256)) throw new Error('工作区或分支已变化，请刷新')
      if (path) await regular(root, path)
      if (kind === 'workspace') {
        const result = await host.call('workspace.open', { workspaceId })
        if (result?.opened !== true) throw new Error('工作区打开失败')
        return { opened: true }
      }
      const { files } = await changes(root, path)
      const file = files.find(f => f.path === path && (kind === 'source' && staged === undefined || f.staged === !!staged)) ??
        (kind === 'source' && !staged && !files.length && input.revision ? await cleanSource(root, path) : undefined)
      if (input.revision !== undefined && input.revision !== file?.revision) throw new Error('文件内容已变化，请刷新后重新定位。')
      if (!file || !(kind === 'diff' ? file.canDiff : file.canOpen)) throw new Error('变更已失效，请刷新')
      await checkBranch(root, branch)
      if (!await regular(root, path) && kind === 'source') throw new Error('文件已删除')
      const action = kind === 'diff' ? ['diff', path, ...(staged ? ['--staged'] : [])] : ['open', path, '--line', String(line ?? file.hunks[0]?.line ?? 1)]
      const reply = JSON.parse(await run(['file', ...action, '--worktree', `path:${root}`, '--focus', '--json', '--environment', 'local']))
      if (reply?.ok !== true || !reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result) ||
          reply.error || reply.result.error || reply.result.opened === false || reply.result.ok === false) {
        throw new Error('Orca 未能打开文件')
      }
      return { opened: true }
    }
  }
}
