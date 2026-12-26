import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReview } from './review.ts'

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'review test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: {
    PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })
  const write = (name: string, body: string) => writeFile(join(root, name), body)
  git('init', '-q', '-b', 'main')
  await write('a file', 'first\nold\nthird\n')
  await write('gone', 'bye\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
  git('config', 'diff.external', '/nonexistent/never-run')
  await write('a file', 'first\nnew\nthird\n')
  const row = { id: 'orca1', kind: 'worktree', path: root, branch: 'main', hostId: 'local' }
  const list = { workspaces: [row], truncated: false }
  const project = { id: 'p', path: root, isRemote: false }
  const fileWrites: unknown[] = []
  const parts: unknown[] = [{ type: 'text', text: 'a file' }]
  const thread = { id: 't', workspaceId: 'p', messages: [{ id: 'm', message: { role: 'assistant', parts } }] }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    if (url.endsWith('/api/threads')) return Response.json([{ id: thread.id, workspaceId: thread.workspaceId }])
    if (url.endsWith('/api/threads/t/file-writes')) return Response.json({ fileWrites })
    if (url.startsWith('http://127.0.0.1:23001/api/threads/t?tail=')) return Response.json(thread)
    assert.equal(url, 'http://127.0.0.1:23001/api/workspaces/p')
    return Response.json(project)
  })
  const commands: string[][] = []
  const opens: unknown[] = []
  const host = { call: async (method: string, args: unknown) => {
    if (method === 'workspace.list') return list
    assert.equal(method, 'workspace.open')
    opens.push(args)
    return { opened: true }
  } } as Parameters<typeof createReview>[0]
  const config = { base: 'http://127.0.0.1:23001', result: '{"ok":true,"result":{"opened":true}}' }
  const review = createReview(host, async () => config.base, async args => { commands.push(args); return config.result })
  const open = { threadId: 't', branch: 'main', workspaceId: row.id, path: 'a file', kind: 'source' as const }
  return { root, git, write, row, list, project, thread, fileWrites, parts, commands, opens, config, review, open }
}

const get = { threadId: 't', messageId: 'm' }

test('Git separates index and working tree, locates hunks and handles new/deleted files', async t => {
  const { root, git, write, review } = await fixture(t)
  git('add', 'a file')
  await write('a file', 'one\nnew\nthree\nfour\n')
  await write('新增.txt', 'x\ny')
  await unlink(join(root, 'gone'))
  const { files, notice, scope } = await review.get(get)
  assert.equal(scope, 'workspace')
  assert.ok(notice)
  assert.deepEqual(files.map(f => [f.path, f.staged, f.additions, f.deletions, f.canOpen, f.canDiff]), [
    ['a file', true, 1, 1, false, true], ['a file', false, 3, 2, true, true],
    ['gone', false, 0, 1, false, true], ['新增.txt', false, 2, 0, true, true]
  ])
  assert.deepEqual(files[1].hunks.map(h => [h.line, h.endLine]), [[1, 1], [3, 4]])
  assert.match(files[0].hunks[0].patch, /-old\n\+new/)
  assert.equal(files[2].hunks[0].line, 1)
  assert.equal((await review.get({ ...get, path: '新增.txt' })).files.length, 1)
})

test('current Alma Edit receipts match multiple hunks, and revisions prevent stale source jumps', async t => {
  const { review, parts, root, write, open, commands } = await fixture(t)
  const path = join(root, 'a file')
  const edit = (old_string: string, new_string: string, start_line: number) => ({
    type: 'tool-Edit', state: 'output-available', input: { file_path: path, old_string, new_string },
    output: { file_path: path, replacements: 1, changed: true, start_line }
  })
  await write('a file', 'ONE\nold\nTHREE\n')
  await write('other', 'unrelated')
  parts.push(edit('first', 'ONE', 1), edit('third', 'THREE', 3))
  const result = await review.get({ ...get, path })
  assert.equal(result.scope, 'turn')
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0].hunks.length, 2)
  await write('a file', 'moved\nONE\nold\nTHREE\n')
  await assert.rejects(review.open({ ...open, revision: result.files[0].revision, line: 3 }), /已变化/)
  assert.equal(commands.length, 0)
  assert.equal((await review.get(get)).scope, 'workspace')
  assert.equal((await review.get({ ...get, path })).files.length, 1)
})

test('respects Git global excludes when previewing untracked files', async t => {
  const { root, review, write } = await fixture(t)
  const previous = process.env.GIT_CONFIG_GLOBAL
  const global = join(root, '.git', 'userconfig')
  await write('private-config', 'fixture')
  await write('.git/excludes', 'private-config\n')
  await write('.git/userconfig', `[core]\nexcludesFile = "${join(root, '.git', 'excludes')}"\n`)
  process.env.GIT_CONFIG_GLOBAL = global
  try { assert.deepEqual((await review.get(get)).files.map(f => f.path), ['a file']) }
  finally {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = previous
  }
})

test('only verified Edit content is attributed, excluding pre-existing changes', async t => {
  const { review, parts, write } = await fixture(t)
  await write('other', 'unrelated')
  const output = { success: false }
  parts.push({ type: 'tool-Edit', state: 'output-available', output, input: { file_path: 'a file', old_string: 'old', new_string: 'new' } })
  assert.equal((await review.get(get)).scope, 'workspace')
  output.success = true
  const turn = await review.get(get)
  assert.equal(turn.scope, 'turn')
  assert.deepEqual(turn.files.map(f => f.path), ['a file'])
  await write('a file', 'first\nnew\nthird\nunrelated\n')
  assert.equal((await review.get(get)).scope, 'workspace')
})

test('revalidates on click, sends focused local CLI args and propagates failure', async t => {
  const { review, open, root, git, commands, opens, config, write } = await fixture(t)
  assert.deepEqual(await review.open({ ...open, line: 2 }), { opened: true })
  git('add', 'a file')
  await review.open({ ...open, kind: 'diff', staged: true })
  const flags = ['--worktree', `path:${root}`, '--focus', '--json', '--environment', 'local']
  assert.deepEqual(commands, [['file', 'open', 'a file', '--line', '2', ...flags], ['file', 'diff', 'a file', '--staged', ...flags]])
  await review.open({ ...open, kind: 'workspace', path: '' })
  assert.deepEqual(opens, [{ workspaceId: 'orca1' }])
  await assert.rejects(review.open({ ...open, kind: 'diff', staged: false }))
  config.result = '{"ok":true,"result":{"opened":false}}'
  await assert.rejects(review.open(open), /打开文件/)
  git('reset', '-q')
  await write('a file', 'first\nold\nthird\n')
  await assert.rejects(review.open(open), /失效/)
  git('switch', '-qc', 'other')
  await assert.rejects(review.open(open), /分支/)
})

test('rejects unsafe paths, symlink ancestors, injected options and stale selections', async t => {
  const { root, review, open, commands } = await fixture(t)
  await symlink(root, join(root, 'alias'))
  await symlink('a file', join(root, 'link'))
  for (const path of ['alias/missing', 'link', '/etc/passwd', '../a', '.git/config', '--help', 'a\0b', ':/*', 'a'.repeat(1025)]) {
    await assert.rejects(review.get({ ...get, path }))
    await assert.rejects(review.open({ ...open, path }))
  }
  for (const patch of [{ line: -1 }, { line: 1.5 }, { line: 1e10 }, { branch: 'stale' }, { workspaceId: 'wrong' }]) {
    await assert.rejects(review.open({ ...open, ...patch }))
  }
  assert.equal(commands.length, 0)
})

test('rejects remote, ambiguous, incomplete or mismatched authority', async t => {
  const { review, list, row, thread, project, config } = await fixture(t)
  row.hostId = 'ssh:local'
  await assert.rejects(review.get(get))
  row.hostId = 'local'
  list.workspaces.push({ ...row, id: 'duplicate' })
  await assert.rejects(review.get(get))
  list.workspaces.pop()
  list.truncated = true
  await assert.rejects(review.get(get))
  list.truncated = false
  project.isRemote = true
  await assert.rejects(review.get(get))
  project.isRemote = false
  thread.id = 'wrong'
  await assert.rejects(review.get(get))
  thread.id = 't'
  config.base = 'http://localhost.example.org'
  await assert.rejects(review.get(get), /本机/)
})

test('file-write evidence must identify this message and exact changed text', async t => {
  const { review, root, fileWrites, row } = await fixture(t)
  row.branch = 'refs/heads/main'
  const record = { type: 'edit', filePath: join(root, 'a file'), messageId: 'other', oldString: 'old', newString: 'new' }
  fileWrites.push(record)
  assert.equal((await review.get(get)).scope, 'workspace')
  record.messageId = 'm'
  assert.equal((await review.get(get)).scope, 'turn')
  record.oldString = 'unrelated'
  assert.equal((await review.get(get)).scope, 'workspace')
})

test('long conversations use metadata, and clean tracked sources open only as current files', async t => {
  const { review, parts, open, commands, project, write } = await fixture(t)
  parts.push({ type: 'text', text: 'x'.repeat(6 * 1024 * 1024) })
  const result = await review.get({ ...get, path: 'gone' })
  assert.equal(result.scope, 'workspace')
  assert.equal(result.files[0].canDiff, false)
  const input = { ...open, path: 'gone', revision: result.files[0].revision }
  await review.open(input)
  await assert.rejects(review.open({ ...input, kind: 'diff' }))
  assert.equal(commands.length, 1)
  await write('gone', 'another edit')
  await assert.rejects(review.open(input), /已变化/)
  Object.assign(project, { remoteHostId: 'remote' })
  await assert.rejects(review.get(get), /不可用/)
})

test('bounded output and deletion only permits the corresponding diff', async t => {
  const { review, root, open, write, commands } = await fixture(t)
  await unlink(join(root, 'gone'))
  await assert.rejects(review.open({ ...open, path: 'gone' }))
  await review.open({ ...open, path: 'gone', kind: 'diff' })
  assert.deepEqual(commands[0].slice(0, 3), ['file', 'diff', 'gone'])
  assert.ok(!commands[0].includes('--staged'))
  await write('large', 'x'.repeat(300000))
  await write('huge', 'x'.repeat(700000))
  const result = await review.get(get)
  assert.match(result.notice!, /限制/)
  assert.ok(!result.files.some(f => f.path === 'large'))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 270000)
})
