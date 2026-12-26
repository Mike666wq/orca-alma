import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { AlmaReviewFile } from './protocol'

export function checked(value: unknown, max = 1024): string {
  if (typeof value !== 'string' || !value || value.length > max || value.trim() !== value ||
      /[\x00-\x1f\x7f\ufffd]/.test(value) || Buffer.from(value).toString() !== value) throw new Error('无效或过长的审查参数')
  return value
}

export function relativeFile(value: unknown): string {
  const path = checked(value)
  if (/^[-~]|[\\:]/.test(path) || path.split('/').some(s => !s || s === '.' || s === '..' || /^\.git$/i.test(s))) {
    throw new Error('无效的工作区相对路径')
  }
  return path
}

// Check every existing ancestor even when Git reports a deletion.
export async function regular(root: string, path: string): Promise<boolean> {
  let current = root
  for (const part of relativeFile(path).split('/')) {
    current = join(current, part)
    const info = await lstat(current).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!info) return false
    if (current === join(root, path) ? !info.isFile() : !info.isDirectory()) throw new Error('拒绝符号链接或特殊文件')
  }
  if (await realpath(current) !== current) throw new Error('文件路径已变化')
  return true
}

class PatchLimit extends Error {}

function git(root: string, args: string[], noIndex = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-pager', '--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
      '-c', 'core.untrackedCache=false', '-c', 'core.quotePath=false', ...args], {
      cwd: root, timeout: 4000, maxBuffer: 512 * 1024, encoding: 'utf8', shell: false,
      // Preserve global excludes, but never inherit a caller's GIT_DIR, index or external diff.
      env: { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, LC_ALL: 'C',
        GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
    }, (error, stdout) => {
      if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && args[0] === 'diff') {
        reject(new PatchLimit())
      } else if (error && !(noIndex && error.code === 1 && stdout.startsWith('diff --git '))) {
        reject(new Error('读取 Git 失败，仓库已失效或变更超过限制'))
      } else resolve(stdout)
    })
  })
}

// A path reference can outlive its patch. Offer the current tracked source only,
// never a reconstruction of the historical revision or an arbitrary untracked file.
export async function cleanSource(root: string, path: string): Promise<AlmaReviewFile | undefined> {
  if (!await regular(root, path)) return
  const entry = await git(root, ['ls-files', '--stage', '-z', '--', path])
  if (!/^100(?:644|755) [0-9a-f]+ 0\t/.test(entry) || entry.split('\t')[1] !== path + '\0') return
  if (await git(root, ['status', '--porcelain=v1', '-z', '--', path])) return
  return { path, staged: false, canOpen: true, canDiff: false, hunks: [], additions: 0, deletions: 0,
    revision: createHash('sha256').update(entry).digest('hex') }
}

export async function checkBranch(root: string, branch: string) {
  if (await realpath(root) !== root) throw new Error('工作树路径已变化')
  const state = await git(root, ['rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD']).catch(async () => {
    // A new repository has a symbolic branch before its first commit.
    return await git(root, ['rev-parse', '--show-toplevel']) + await git(root, ['symbolic-ref', '--short', 'HEAD'])
  })
  if (state !== `${root}\n${branch}\n` || branch === 'HEAD') throw new Error('工作树或分支已变化，请刷新')
}

function parsePatch(patch: string, file: AlmaReviewFile) {
  // -U0 makes the new range start at the edit itself. A pure removal anchors to the preceding line.
  const headers = [...patch.matchAll(/^@@ -\d+(?:,([0-9]+))? \+(\d+)(?:,([0-9]+))? @@.*$/gm)]
  if (headers.length > 256) return false
  for (const [i, match] of headers.entries()) {
    const count = Number(match[3] ?? 1)
    const line = Math.max(1, Number(match[2]))
    file.additions += count
    file.deletions += Number(match[1] ?? 1)
    file.hunks.push({ line, endLine: line + Math.max(0, count - 1), patch: patch.slice(match.index, headers[i + 1]?.index) })
  }
  return true
}

export async function changes(root: string, filter?: string) {
  const raw = await git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
    '--ignore-submodules=all', '--', ...(filter ? [filter] : [])])
  const files: AlmaReviewFile[] = []
  let omitted = false
  let budget = 256 * 1024
  let scanned = 0
  for (const row of raw.split('\0')) {
    if (!row) continue
    const path = row.slice(3)
    if (filter && filter !== path) continue
    if (++scanned > 100 || files.length >= 60 || budget <= 0) { omitted = true; break }
    const status = row.slice(0, 2)
    if (!/^(?:[ MAD][ MAD]|\?\?)$/.test(status) || ['AA', 'DD'].includes(status)) { omitted = true; continue }
    let exists: boolean
    try { exists = await regular(root, path) } catch { omitted = true; continue }
    for (const staged of [true, false]) {
      const code = status[staged ? 0 : 1]
      if (code === ' ' || (staged && code === '?')) continue
      if (!exists && code !== 'D' && status[1] !== 'D') { omitted = true; continue }
      const fresh = code === '?'
      const patch = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
        '--no-relative', '--no-prefix', '--unified=0', '--inter-hunk-context=0', '--ignore-submodules=all',
        ...(fresh ? ['--no-index', '--', '/dev/null', path] : [...(staged ? ['--cached'] : []), '--', path])], fresh).catch(error => {
          if (error instanceof PatchLimit) return ''
          throw error
        })
      if (!patch || /^(?:new file mode|deleted file mode|old mode|new mode) 120000$/m.test(patch)) { omitted = true; continue }
      // An index line is not necessarily the corresponding line of a partially staged file.
      const canOpen = exists && code !== 'D' && (!staged || status[1] === ' ')
      const revision = createHash('sha256').update(patch).digest('hex')
      const file: AlmaReviewFile = { path, staged, revision, additions: 0, deletions: 0, hunks: [], canOpen, canDiff: true }
      if (!parsePatch(patch, file)) { omitted = true; continue }
      const bytes = Buffer.byteLength(JSON.stringify(file))
      if (bytes > budget || files.length >= 60) { omitted = true; continue }
      budget -= bytes
      files.push(file)
    }
  }
  return { files, omitted }
}
