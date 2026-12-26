import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { listTrees, useTree, requireLocalAlma, type Tree } from './worktrees'

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'alma-trees-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  function tree(branch: string) {
    const path = join(root, branch)
    execFileSync('git', ['init', '-q', '-b', branch, path])
    return { id: `tree-${branch}`, name: 'repo', projectId: 'repo', kind: 'worktree', branch, path, hostId: 'local' }
  }
  const original = tree('main'), workspaces = [original]
  const calls: unknown[] = []
  const host = { call: async (method: string, input: { name: string }) => {
    if (method === 'workspace.list') return { workspaces, truncated: false }
    assert.equal(method, 'workspace.create')
    calls.push(input)
    const created = tree(input.name)
    workspaces.push(created)
    return { workspaceId: created.id }
  } } as unknown as Parameters<typeof listTrees>[0]
  const project = { id: 'alma', name: 'repo', path: original.path, default: false, extra: false }
  const register = async (name: string, path: string) => ({ ...project, name, path, id: 'added' })
  const use = (input: Tree) => useTree(host, input, async () => [project], register)
  return { host, calls, original, workspaces, project, use, register }
}

test('workspace binding rejects remote, moved, stale or ambiguous projects', async t => {
  const { host, calls, original, workspaces, project, use, register } = await setup(t)
  workspaces.push({ ...original, id: 'ssh', hostId: 'ssh:server' })
  assert.deepEqual((await listTrees(host)).trees.map(row => row.id), [original.id])
  assert.deepEqual(await use(original), { ...project, tree: { id: original.id, path: original.path, branch: original.branch } })
  await assert.rejects(use({ ...original, id: 'ssh' }))
  await assert.rejects(use({ ...original, path: `${original.path}/elsewhere` }))
  await assert.rejects(useTree(host, original, async () => [project, { ...project, id: 'duplicate' }], register))
  execFileSync('git', ['-C', original.path, 'symbolic-ref', 'HEAD', 'refs/heads/other'])
  await assert.rejects(use(original), /分支/)
  assert.deepEqual(calls, [])
})

test('creating a tree uses the selected project and branch, disables setup and registers only its new path', async t => {
  const { host, calls, original, workspaces, register } = await setup(t)
  const create = (name: string) => useTree(host, { ...original, createName: name }, async () => [], register)
  for (const bad of ['--help', 'a/b', '../bad', 'a b', '']) await assert.rejects(create(bad))
  const result = await create('fix-login')
  assert.deepEqual(calls, [{ hostId: 'local', projectId: 'repo', name: 'fix-login', baseBranch: 'main', setup: 'skip', open: false }])
  assert.equal(result.path, workspaces[1].path)
  assert.notEqual(result.path, original.path)
})

test('a registration failure preserves the created tree and identifies the recovery path', async t => {
  const { host, original, workspaces, calls } = await setup(t)
  await assert.rejects(useTree(host, { ...original, createName: 'feature' }, async () => [], async () => { throw new Error('offline') }), /feature.*已有工作树/)
  assert.equal(workspaces.length, 2)
  assert.equal(calls.length, 1)
  requireLocalAlma('http://127.0.0.1:23001')
  for (const url of ['https://other.invalid', 'http://localhost@other.invalid', 'https://localhost/proxy']) assert.throws(() => requireLocalAlma(url))
})
