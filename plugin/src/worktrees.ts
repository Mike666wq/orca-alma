import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AlmaWorkspace } from './protocol'
import { checkBranch } from './reviewGit'

export type Tree = { id: string; projectId: string; name: string; branch: string; path: string }
export type Selection = Pick<Tree, 'id' | 'branch' | 'path'>
export type BoundProject = AlmaWorkspace & { tree: Selection }
export type TreeMatchResult = {
  currentTree: Tree | null
  matchedProject: AlmaWorkspace | null
  ambiguous: boolean
  reason: string
}
export const localProject = (row: any) => !!row && !row.archivedAt && !row.isArchived && !row.deletedAt &&
  !row.remoteHostId && !row.isRemote && !row.remoteId &&
  !row.sshHost && !row.sshConnectionId && (row.hostId == null || row.hostId === 'local')
export type TreeRequests = {
  'alma.trees.list': { input: Record<string, never>; output: { trees: Tree[]; current: string; truncated: boolean } }
  'alma.trees.match': { input: Record<string, never>; output: TreeMatchResult }
  'alma.trees.use': { input: Selection & { createName?: string }; output: BoundProject }
  'alma.trees.terminals': { input: Selection; output: { terminals: { id: string; title?: string }[]; truncated: boolean } }
  'alma.trees.focus': { input: Selection & { terminalId: string }; output: { focused: boolean } }
}

type Host = OrcaWorkerApi['host']
export function requireLocalAlma(base: string) {
  const url = new URL(base)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('本地工作树需要本机 Alma 服务，未向远端传送路径。')
  }
}

export async function listTrees(host: Host) {
  const { workspaces, truncated } = await host.call('workspace.list', {})
  const trees: Tree[] = []
  for (const row of workspaces) {
    if (row.kind !== 'worktree' || row.hostId !== 'local' || !isAbsolute(row.path)) continue
    trees.push({ id: row.id, projectId: row.projectId || '', name: row.project || row.name,
      branch: (row.branch || '').replace(/^refs\/heads\//, ''), path: row.path })
  }
  return { trees, truncated }
}

async function checkTree(tree: Tree) {
  const path = await realpath(tree.path).catch(() => '')
  const marker = path && await lstat(join(path, '.git')).catch(() => null)
  if (!marker || !(marker.isFile() || marker.isDirectory())) throw new Error('Git 工作树已失效，请检查 Orca 中的仓库路径。')
  if (path !== tree.path || !tree.branch) throw new Error('请选择具有明确本地路径和分支的工作树。')
  await checkBranch(path, tree.branch)
  return path
}

export async function resolveTree(host: Host, selected: Selection) {
  const matches = (await listTrees(host)).trees.filter(row => row.id === selected.id)
  const tree = matches[0]
  if (matches.length !== 1 || tree.path !== selected.path || tree.branch !== selected.branch) {
    throw new Error('工作树或分支已变动，请重新选择。')
  }
  await checkTree(tree)
  return tree
}

export async function useTree(host: Host, input: Selection & { createName?: string },
  projects: () => Promise<AlmaWorkspace[]>, register: (name: string, path: string) => Promise<AlmaWorkspace>) {
  let tree = await resolveTree(host, input)
  let created = ''
  if (input.createName !== undefined) {
    if (!tree.projectId || !tree.branch) throw new Error('该工作树缺少项目或基础分支，无法新建。')
    if (typeof input.createName !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(input.createName)) {
      throw new Error('名称限 1–64 个字母、数字、连字符或下划线，须以字母或数字开头。')
    }
    const before = (await listTrees(host)).trees
    const result = await host.call('workspace.create', { hostId: 'local', projectId: tree.projectId,
      name: input.createName, baseBranch: tree.branch, setup: 'skip', open: false })
    created = result.workspaceId
    const added = (await listTrees(host)).trees.find(row => row.id === created && row.projectId === tree.projectId)
    if (!added || before.some(row => row.id === created || row.path === added.path)) {
      throw new Error(`Orca 已返回工作树 ${created}，尚未确认新目录。请刷新并选择已有工作树，避免重复创建。`)
    }
    tree = added
  }
  try {
    const path = await checkTree(tree)
    const candidates = await Promise.all((await projects()).map(async project =>
      project.path && isAbsolute(project.path) && await realpath(project.path).catch(() => '') === path ? project : null))
    const found = candidates.filter((row): row is AlmaWorkspace => !!row)
    if (found.length > 1) throw new Error('多个 Alma 项目指向同一个工作树，请从项目列表选择。')
    const project = found[0] || await register(`${tree.name} · ${tree.branch || 'HEAD'}`, path)
    if (!project.id || !isAbsolute(project.path) || await realpath(project.path) !== path) throw new Error('Alma 返回的项目目录不匹配。')
    return { ...project, tree: { id: tree.id, path, branch: tree.branch } }
  } catch (error) {
    if (created) throw new Error(`工作树已创建在 ${tree.path}，请通过已有工作树重试关联。${error instanceof Error ? error.message : ''}`)
    throw error
  }
}

export async function matchCurrentTree(host: Host, projects: () => Promise<AlmaWorkspace[]>): Promise<TreeMatchResult> {
  const context = await host.call('workspace.readContext', {}).catch(() => null)
  const { trees, truncated } = await listTrees(host)
  if (truncated) {
    return { currentTree: null, matchedProject: null, ambiguous: true, reason: 'Orca 工作区列表已截断，请手动选择工作树' }
  }
  const id = typeof context?.workspaceId === 'string' ? context.workspaceId : ''
  const treeMatches = id ? trees.filter(row => row.id === id) : []
  if (!treeMatches.length) {
    return { currentTree: null, matchedProject: null, ambiguous: false, reason: '当前 Orca 未聚焦本地 Git 工作树' }
  }
  if (treeMatches.length > 1) {
    return { currentTree: null, matchedProject: null, ambiguous: true, reason: 'Orca 工作树列表存在重复项，请手动选择' }
  }
  const currentTree = treeMatches[0]
  let real = ''
  try {
    real = await checkTree(currentTree)
  } catch (error) {
    return {
      currentTree: null,
      matchedProject: null,
      ambiguous: false,
      reason: error instanceof Error ? error.message : '当前工作树无效，请手动选择'
    }
  }
  const matches: AlmaWorkspace[] = []
  for (const project of await projects()) {
    if (!localProject(project) || !project.path || !isAbsolute(project.path)) continue
    const projectReal = await realpath(project.path).catch(() => '')
    if (projectReal && projectReal === real) matches.push(project)
  }
  if (matches.length > 1) {
    return { currentTree: null, matchedProject: null, ambiguous: true, reason: '多个 Alma 项目指向同一本地目录，请手动选择' }
  }
  return {
    currentTree: { ...currentTree, path: real },
    matchedProject: matches[0] || null,
    ambiguous: false,
    reason: matches[0] ? '' : '当前 Orca 目录尚未关联 Alma 项目'
  }
}

export function registerTreeHandlers(orca: OrcaWorkerApi, service: () => Promise<{
  projects: () => Promise<AlmaWorkspace[]>; register: (name: string, path: string) => Promise<AlmaWorkspace>
}>) {
  const host = orca.host
  let using = false
  orca.panels.handle('alma.trees.list', async () => {
    await service()
    const context = await host.call('workspace.readContext', {})
    return { ...await listTrees(host), current: context?.workspaceId || '' }
  })
  orca.panels.handle('alma.trees.match', async () => {
    const { projects } = await service()
    return matchCurrentTree(host, projects)
  })
  orca.panels.handle('alma.trees.use', async input => {
    if (using) throw new Error('正在关联另一个工作树，请稍后再试。')
    using = true
    try {
      const { projects, register } = await service()
      return await useTree(host, input, projects, register)
    } finally { using = false }
  })
  const terminals = async (selected: Selection) => {
    const tree = await resolveTree(host, selected)
    return host.call('terminal.list', { workspaceId: tree.id })
  }
  orca.panels.handle('alma.trees.terminals', terminals)
  orca.panels.handle('alma.trees.focus', async input => {
    const list = await terminals(input)
    if (!list.terminals.some(row => row.id === input.terminalId)) throw new Error('该终端已关闭或移动。')
    return host.call('terminal.focus', { terminalId: input.terminalId })
  })
}
