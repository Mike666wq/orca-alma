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

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' }
const assets = new Map([
  ['/chat.css', 'chat.css'],
  ['/chat.mjs', 'chat.mjs'],
  ['/json.mjs', 'json.mjs'],
  ['/stream.mjs', 'stream.mjs'],
  ['/review-ui.mjs', 'review-ui.mjs'],
  ['/composer-ui.mjs', 'composer-ui.mjs'],
  ['/model-picker.mjs', 'model-picker.mjs'],
  ['/tool-groups.mjs', 'tool-groups.mjs'],
  ['/compat-check.mjs', 'compat-check.mjs'],
  ['/alma-brand.png', 'alma-brand.png'],
  ['/vendor/marked.esm.js', 'vendor/marked.esm.js']
])

// The panel-side shape of `window.orca`: no worker to answer and live settings/storage. `mode` picks
// the document facade: `panel` is the sidebar's real shape (the editor facade whose document never
// arrives), `editor` resolves as in a custom editor, `none` has no facade at all (control). A fourth
// mode, `messages`, keeps that facade and answers the calls the per-message actions need (history,
// status, models, and the three message requests) so their wiring can be exercised without Alma.
const shim = (mode, config = {}) => `(() => {
  const listeners = new Map()
  const storage = new Map()
  ${config.seed ? `for (const [key, value] of Object.entries(${JSON.stringify(config.seed)})) storage.set(key, value)` : ''}
  const calls = []
  const never = () => new Promise(() => {})
  window.__smoke = {
    calls, storage,
    pushCatalog: (threads = [], workspaces = []) => { for (const fn of listeners.get('alma.catalog.changed') || []) fn({ threads, workspaces }) },
    pushEvent: (name, payload) => { for (const fn of listeners.get(name) || []) fn(payload) },
    hadSettings: () => calls.some(([kind]) => kind === 'settings'),
    askedForDocument: () => calls.some(([kind]) => kind === 'document'),
    requests: () => calls.filter(([kind]) => kind === 'request').map(([, name, input]) => [name, input]),
    planWrites: () => calls.filter(([kind, name]) => kind === 'request' && name.startsWith('alma.plan.')).map(([, name, input]) => [name, input])
  }
  ${config.historyHold ? 'window.__smoke.historyHold = true' : ''}
  ${config.emptyOrchestration ? 'window.__smoke.orchestrationEmpty = true' : ''}
  ${mode === 'project' ? `
  // The project's approval rules as the worker stores them: one service, one project, one verified
  // absolute path. The two commands are the fixed catalog rendered for that path.
  const approvalRules = { enabled: false, scope: 'rules', autoCount: 0, recentAuto: [], rules: [] }
  const approvalService = 'http://127.0.0.1:23001'
  const approvalPath = '/tmp/smoke-project'
  const approvalCommand = \`/bin/ls -la '\${approvalPath}'\`
  const approvalPwdCommand = \`/bin/pwd && /bin/ls -la '\${approvalPath}'\`
  const rulesState = () => ({
    service: approvalService, workspaceId: 'w1', workspaceName: 'Smoke project', workspacePath: approvalPath,
    enabled: approvalRules.enabled,
    scope: approvalRules.scope,
    autoCount: approvalRules.autoCount,
    recentAuto: approvalRules.recentAuto.map(record => ({ ...record })),
    rules: approvalRules.rules.map(rule => {
      const command = rule.kind === 'command'
      return {
        id: rule.id, kind: command ? 'command' : 'operation', operation: command ? null : rule.operation,
        label: command ? '记住的命令' : rule.operation === 'project-pwd-ls' ? '确认目录并列出项目根目录' : '列出项目根目录',
        command: command ? rule.command : rule.operation === 'project-pwd-ls' ? approvalPwdCommand : approvalCommand,
        path: approvalPath, pathMatches: true, createdAt: 1
      }
    }),
    operations: [
      { id: 'project-ls', label: '列出项目根目录', command: approvalCommand, description: '固定的 /bin/ls -la，操作数是项目绝对路径。', needsCwd: false },
      { id: 'project-pwd-ls', label: '确认目录并列出项目根目录', command: approvalPwdCommand, description: '先 /bin/pwd，再固定的 /bin/ls -la；两段都只读。', needsCwd: false }
    ],
    updatedAt: 1
  })
  // What the worker broadcasts once a card saves an exact command: a command rule that is not path-bound.
  window.__smoke.addRemembered = command => {
    approvalRules.rules.push({ id: 'rule-smoke-cmd-1', kind: 'command', command })
    approvalRules.enabled = true
    for (const fn of listeners.get('alma.approval.rules.changed') || []) fn(rulesState())
  }
  // The worker persists each automatic approval before announcing it; mirror that so a later write
  // response (which carries the stored receipts) does not lose it.
  window.__smoke.recordAuto = record => {
    approvalRules.autoCount += 1
    approvalRules.recentAuto.unshift({ at: 1700000400000, operation: record.operation, command: record.command })
    for (const fn of listeners.get('alma.approval.auto') || []) fn(record)
  }
  ` : ''}
  ${mode === 'plan' ? `
  // The task graph the plan tab draws. Writes mutate it the way Alma would, so the panel's re-read
  // after every write shows the change without the test guessing a second fixture.
  let planGraph = {
    exists: true, title: '迭代计划', goal: '把任务图搬进面板',
    tasks: [
      { id: 'T1', title: '读代码', status: 'done', deps: [], blocks: [
        { ref: 'T1:B1', type: 'implementation', title: '读 worker', status: 'done', runs: 2, cycles: 0, maxReviewCycles: 3, outcome: 'ok', blockedReason: null },
        { ref: 'T1:B2', type: 'review', title: '评审', status: 'blocked', runs: 1, cycles: 1, maxReviewCycles: 3, outcome: null, blockedReason: '还有意见' }
      ] },
      { id: 'T2', title: '实现任务图', status: 'in_progress', deps: ['T1'], blocks: [
        { ref: 'T2:B1', type: 'implementation', title: '写面板', status: 'ready', runs: 0, cycles: 0, maxReviewCycles: null, outcome: null, blockedReason: null }
      ] }
    ],
    current: 'T2:B1', hasFeedback: true, progress: { done: 1, total: 3 }, updatedAt: 1700000300000
  }
  const planBlock = ref => planGraph?.tasks.flatMap(task => task.blocks).find(block => block.ref === ref)
  const planProgress = () => {
    if (!planGraph) return
    const blocks = planGraph.tasks.flatMap(task => task.blocks)
    planGraph.progress = { done: blocks.filter(block => block.status === 'done').length, total: blocks.length }
  }
  let planClaims = 0
  ` : ''}
  window.orca = {
    api: { major: 1, minor: 6 }, locale: 'zh-CN', on: () => ({ dispose() {} }),
    plugin: {
      // Only the approval and search calls answer; everything else (the catalog, models, history)
      // hangs, which keeps the test independent of the worker and of Alma.
      request: async (name, input) => {
        calls.push(['request', name, input])
        if (name === 'alma.trees.list') return ${JSON.stringify(mode)} === 'messages'
          ? { current: 'w1', trees: [{ name: 'Smoke project', id: 'w1', projectId: 'repo', path: '/tmp/smoke', branch: 'main' }] }
          : { current: 'wt', trees: [{ name: 'Demo', id: 'wt', projectId: 'repo', path: '/fixture/tree', branch: 'main' }] }
        if (name === 'alma.trees.terminals') return { terminals: [{ id: 'term', title: 'Shell' }] }
        if (name === 'alma.trees.focus') return { focused: input.terminalId === 'term' }
        if (name === 'alma.trees.use' && ${JSON.stringify(mode)} !== 'composer080') return { id: 'w-demo', name: 'Demo', path: '/fixture/tree', tree: input }
        if (name === 'alma.review.open') return { opened: true }
        if (name === 'alma.review.get') {
          if (window.__smoke.reviewError) throw new Error('review offline')
          if (window.__smoke.reviewWait) await new Promise(resolve => { window.__smoke.releaseReview = resolve })
          const turn = input.messageId && window.__smoke.reviewScope === 'turn'
          return { scope: turn ? 'turn' : 'workspace', root: '/tmp/smoke', branch: window.__smoke.reviewBranch || 'main', workspaceId: 'w1',
            files: window.__smoke.reviewEmpty ? [] : (turn ? [false] : [false, true]).map(staged => ({
              path: 'a.txt', staged, additions: 1, deletions: 1, canOpen: !staged || !window.__smoke.lockStage, canDiff: true,
              ...(staged ? { revision: 'index-v1' } : {}),
              hunks: [{ line: 7, endLine: 8, patch: window.__smoke.patch || '@@ -6,2 +7,2 @@\\n-old\\n+<img src=x>\\n kept\\n' }]
            })) }
        }
        if (name === 'alma.dispatch.results') return window.__smoke.dispatchResults || []
        if (name === 'alma.approvals') {
          if (${JSON.stringify(mode)} === 'pending-error') throw new Error('Alma 连接失败')
          if (${JSON.stringify(mode)} === 'remember') return [{
            requestId: 'tool-approval-remember-1', threadId: 't-smoke', source: 'bash', title: 'Allow Bash Command?',
            message: 'Execute command: /usr/bin/touch x', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning',
            tool: '/usr/bin/touch x', rememberCommand: '/usr/bin/touch x'
          }]
          return [{ requestId: 'tool-approval-smoke-1', threadId: 't-smoke', source: 'bash', title: 'Allow Bash Command?', message: 'Execute command: touch x', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning', tool: 'touch x', rememberCommand: null }]
        }
        if (name === 'alma.approval.respond') return { ok: true }
        if (name === 'alma.approval.rule.remember') {
          if (input?.requestId !== 'tool-approval-remember-1') throw new Error('smoke: unexpected remember request')
          const approved = input?.approveRequest === true
          return {
            rules: {
              service: 'http://127.0.0.1:23001', workspaceId: 'w1', workspaceName: 'Smoke project', workspacePath: '/tmp/smoke-project',
              enabled: true,
              rules: [{ id: 'rule-remember-1', kind: 'command', operation: null, label: '记住的命令', command: '/usr/bin/touch x', path: '/tmp/smoke-project', pathMatches: true, createdAt: 1 }],
              operations: [], updatedAt: 1
            },
            approved
          }
        }
        if (name === 'alma.questions') {
          if (${JSON.stringify(mode)} === 'pending-error') throw new Error('Alma 连接失败')
          return [{ requestId: 'user-question-smoke-1', threadId: 't-smoke', source: 'tool', title: 'Color', questions: [{ header: 'Color', question: 'Which color?', multiSelect: false, allowCustom: true, secret: false, options: [{ label: 'Red' }, { label: 'Blue', description: 'cool' }] }] }]
        }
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
              ...(branch ? [] : [{ id: id + '--a2', role: 'assistant', at: 3, parts: [{ kind: 'text', text: 'second answer a.txt:8 https://example.com/a.txt:9 ../a.txt:4' }] }])
            ]
          }
        }
        if (name === 'alma.message.version') return { changed: true }
        if (name === 'alma.message.regenerate') return { model: null, steered: false }
        if (name === 'alma.message.branch') return { id: 't-branch', title: 'Branch of Message actions', workspaceId: null, busy: false, updatedAt: 6, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: 't-msg' }
        if (name === 'alma.thread.retitle') return { title: 'AI 生成的标题' }
        ` : ''}
        ${mode === 'catalog' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        if (name === 'alma.thread.open') return { opened: true }
        if (name === 'alma.thread.context') return null
        // The two threads the selection regression can open. The catalog itself is pushed by the
        // check, so the panel controls exactly when a directory without the thread arrives; a hold
        // keeps one history read open so a catalog can land while that read is still in flight.
        const pageFor = id => {
          const thread = {
            id, title: id === 't-restored' ? 'Restored chat' : 'Opened chat', workspaceId: 'w1',
            busy: false, updatedAt: 9, model: null, favorite: false, favoritePinned: false,
            favoriteOrder: null, pinSlot: null, parentId: null
          }
          return {
            thread, before: null,
            messages: [
              { id: id + '--u1', role: 'user', at: 1, parts: [{ kind: 'text', text: 'an old question' }] },
              { id: id + '--a1', role: 'assistant', at: 2, parts: [{ kind: 'text', text: 'an old answer' }] }
            ]
          }
        }
        window.__smoke.historyRequests ||= []
        if (name === 'alma.history') {
          window.__smoke.historyRequests.push(input?.threadId)
          if (window.__smoke.historyHold) return new Promise(resolve => { window.__smoke.releaseHistory = () => resolve(pageFor(input?.threadId)) })
          return pageFor(input?.threadId)
        }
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
        ${mode === 'composer080' ? `
        if (name === 'alma.models') return [{ key: 'anthropic:claude-sonnet', name: 'Claude Sonnet', provider: 'Anthropic' }]
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        if (name === 'alma.history') {
          const isB = input?.threadId === 't-080-b'
          return {
            thread: { id: isB ? 't-080-b' : 't-080', title: isB ? 'Second 0.80' : 'Composer 0.80', workspaceId: 'w1', busy: false, updatedAt: isB ? 4 : 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null },
            before: null,
            messages: isB
              ? [{ id: 't-080-b--a1', role: 'assistant', at: 1, parts: [{ kind: 'text', text: '第二个会话' }] }]
              : [
                  { id: 't-080--a1', role: 'assistant', at: 2, parts: [
                    { kind: 'text', text: '正在检查变更' },
                    { kind: 'tool', text: 'read_file', state: 'output-available' },
                    { kind: 'tool', text: 'run_cmd', state: 'approval-requested' },
                    { kind: 'text', text: '请查看结果\\n\\n' + '\x60\x60\x60ts\\nconst answer = 42\\n\x60\x60\x60' }
                  ] }
                ]
          }
        }
        if (name === 'alma.refs.search') return {
          available: true,
          items: [{ uri: 'alma://file/src/app.ts', kind: 'file', id: 'src/app.ts', label: 'app.ts', detail: 'src/app.ts' }]
        }
        if (name === 'alma.skills') return { skills: [{ id: 's1', name: 'review', description: '代码审查技能', enabled: true, source: 'local' }] }
        if (name === 'alma.prompts') return { prompts: [{ id: 'p1', name: '总结变更', content: '请总结本次变更要点' }] }
        if (name === 'alma.trees.match') return {
          currentTree: { id: 'wt-unmatched', projectId: 'repo', name: 'Demo', branch: 'feat/ui', path: '/tmp/demo-unmatched' },
          matchedProject: null,
          ambiguous: false,
          reason: '当前 Orca 目录尚未关联 Alma 项目'
        }
        if (name === 'alma.trees.use') return {
          id: 'w-associated', name: 'Demo · feat/ui', path: '/tmp/demo-unmatched', default: false, extra: false,
          tree: { id: 'wt-unmatched', path: '/tmp/demo-unmatched', branch: 'feat/ui' }
        }
        if (name === 'alma.attachment.stage') {
          if (window.__smoke.stageHold) await new Promise(resolve => { window.__smoke.releaseStage = resolve })
          return { token: 'staged-smoke-1', name: input?.name || 'clip.png', mediaType: input?.mediaType || 'image/png', size: 68, kind: 'image' }
        }
        if (name === 'alma.attachment.unstage') return { removed: true }
        if (name === 'alma.send') {
          if (window.__smoke.sendHold) await new Promise(resolve => { window.__smoke.releaseSend = resolve })
          if (window.__smoke.sendFail) throw new Error('烟雾测试：发送失败')
          return { model: input?.model || null, steered: false }
        }
        if (name === 'alma.message.branch') {
          if (window.__smoke.branchHold) await new Promise(resolve => { window.__smoke.releaseBranch = resolve })
          return { id: 't-080-branch', title: 'Late Branch 0.80', workspaceId: 'w1', busy: false, updatedAt: 6, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: input?.threadId || 't-080-b' }
        }
        ` : ''}
        ${mode === 'project' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        if (name === 'alma.approval.rules') return rulesState()
        if (name === 'alma.approval.rule.add') {
          if (!['project-ls', 'project-pwd-ls'].includes(input?.operation) || !input?.service) throw new Error('smoke: unexpected rule add')
          if (!approvalRules.rules.some(rule => rule.operation === input.operation)) approvalRules.rules.push({ id: 'rule-smoke-1', operation: input.operation })
          return rulesState()
        }
        if (name === 'alma.approval.rule.remove') {
          if (!input?.service) throw new Error('smoke: rule remove without a service')
          approvalRules.rules = approvalRules.rules.filter(rule => rule.id !== input?.ruleId)
          return rulesState()
        }
        if (name === 'alma.approval.rules.enable') {
          if (typeof input?.enabled !== 'boolean' || !input?.service) throw new Error('smoke: unexpected rules enable')
          approvalRules.enabled = input.enabled
          return rulesState()
        }
        if (name === 'alma.approval.rules.scope') {
          if (!input?.service) throw new Error('smoke: rules scope without a service')
          if (input.scope === 'readonly' && input.confirmReadOnly !== true) throw new Error('开启只读命令自动批准需要先确认风险')
          if (input.scope !== 'rules' && input.scope !== 'readonly') throw new Error('自动批准范围无效')
          approvalRules.scope = input.scope
          if (input.scope === 'readonly') approvalRules.enabled = true
          return rulesState()
        }
        if (name === 'alma.approval.rules.clear') {
          if (!input?.service) throw new Error('smoke: rules clear without a service')
          approvalRules.enabled = false
          approvalRules.scope = 'rules'
          approvalRules.rules = []
          approvalRules.autoCount = 0
          approvalRules.recentAuto = []
          return rulesState()
        }
        if (name === 'alma.project.info') return {
          id: input?.workspaceId, name: 'Smoke project', path: '/tmp/smoke-project',
          card: { brief: '一个烟雾测试项目', focus: '验证项目卡片', resume: [{ uri: 'alma://skill/dev', label: 'dev', note: '先读文档' }], updatedAt: 1700000000000 },
          config: {
            preferredAgents: ['Claude Code'], preferredSkills: ['dev'], defaultModel: 'p:m1', defaultReasoningEffort: 'high',
            restricted: { tools: ['Bash'], models: [], agents: [], mcpServers: [] }, completionTemplates: [], updatedAt: 1700000000000
          }
        }
        if (name === 'alma.project.card.save') return {
          id: input?.workspaceId, name: 'Smoke project', path: '/tmp/smoke-project',
          card: { brief: input?.brief || '', focus: input?.focus || '', resume: input?.resume || [], updatedAt: 1700000100000 },
          // The worker answers with the whole project, so the run configuration stays filled in.
          config: {
            preferredAgents: ['Claude Code'], preferredSkills: ['dev'], defaultModel: 'p:m1', defaultReasoningEffort: 'high',
            restricted: { tools: ['Bash'], models: [], agents: [], mcpServers: [] }, completionTemplates: [], updatedAt: 1700000000000
          }
        }
        if (name === 'alma.project.config.save') return {
          id: input?.workspaceId, name: 'Smoke project', path: '/tmp/smoke-project',
          card: null,
          config: {
            preferredAgents: input?.preferredAgents || [], preferredSkills: input?.preferredSkills || [],
            defaultModel: input?.defaultModel || null, defaultReasoningEffort: input?.defaultReasoningEffort || null,
            restricted: { tools: [], models: [], agents: [], mcpServers: [], ...(input?.restricted || {}) },
            completionTemplates: [], updatedAt: 1700000200000
          }
        }
        if (name === 'alma.agents') return {
          clis: [
            { name: 'Claude Code', bin: 'claude', kind: 'coding', icon: '🤖', installed: true, version: '2.1.311' },
            { name: 'Pi', bin: 'pi', kind: 'coding', icon: '🥧', installed: false, version: null }
          ],
          profiles: [{ id: 'reviewer', name: 'Reviewer', summary: '代码审查', focus: ['审查'], model: 'p:m1', executionMode: 'general-purpose', enabled: true, builtIn: false }],
          running: 1, completed: 257, failed: 29,
          recentTasks: [
            { id: 'recent-ok', description: '整理发布清单', status: 'completed', model: 'p:m1', type: 'subagent', success: true, createdAt: 1700000000000, completedAt: 1700000600000, error: '' },
            { id: 'recent-bad', description: '发布到商店', status: 'failed', model: 'p:m2', type: 'subagent', success: false, createdAt: 1700000000000, completedAt: 1700001200000, error: '商店拒绝：缺少截图' }
          ]
        }
        if (name === 'alma.agents.task') {
          return {
            task: {
              id: input?.taskId, description: input?.taskId === 'recent-bad' ? '发布到商店' : '整理发布清单',
              prompt: '第一行\\n第二行', type: 'subagent', model: 'p:m1', status: 'completed', result: 'done ok',
              createdAt: 1700000000000, updatedAt: 1700003600000
            },
            messages: [],
            truncated: false
          }
        }
        ` : ''}
        ${mode === 'plan' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        if (name === 'alma.project.info') return {
          id: input?.workspaceId, name: 'Smoke project', path: '/tmp/smoke-project',
          card: { brief: '一个烟雾测试项目', focus: '验证任务图', resume: [], updatedAt: 1700000000000 },
          config: null
        }
        if (name === 'alma.plan') {
          if (${config.planError ? 'true' : 'false'}) throw new Error('SMOKE_PLAN_READ_FAILED')
          if (!${config.planEmpty ? 'true' : 'false'} && planGraph) return JSON.parse(JSON.stringify(planGraph))
          return { exists: false, title: '', goal: '', tasks: [], current: null, hasFeedback: false, progress: { done: 0, total: 0 }, updatedAt: null }
        }
        if (name === 'alma.plan.claim') {
          planClaims += 1
          // The second claim is an open review note, which has a feedbackId and no ref.
          if (planClaims > 1) return { kind: 'feedback', ref: '', blockType: '', feedbackId: 'FB-2', alreadyClaimed: true, packet: '按评审意见返工', reason: '' }
          return { kind: 'block', ref: 'T2:B1', blockType: 'implementation', feedbackId: '', alreadyClaimed: false, packet: 'SMOKE PACKET <b>不是标记</b>\\n第二行', reason: '' }
        }
        if (name === 'alma.plan.submit') {
          if (input?.report === 'FAIL') throw new Error('SMOKE_SUBMIT_REFUSED')
          const block = planBlock(input?.ref)
          if (block) { block.status = 'done'; block.runs += 1; planGraph.current = null; planProgress() }
          return { ref: input?.ref || '', runId: '1', status: 'done', next: 'alma plan claim' }
        }
        if (name === 'alma.plan.review') {
          const block = planBlock(input?.ref)
          if (input?.verdict === 'passed') {
            if (block) block.status = 'done'
            planGraph.hasFeedback = false
          } else {
            if (block) { block.status = 'ready'; block.cycles += 1; block.blockedReason = null }
            planGraph.hasFeedback = true
          }
          planGraph.current = null
          planProgress()
          const passed = input?.verdict === 'passed'
          return { ref: input?.ref || '', verdict: input?.verdict || '', cycles: block?.cycles || 1, status: block?.status || 'ready', outcome: passed ? 'passed' : null, feedbackId: passed ? '' : 'FB-2', next: 'alma plan claim' }
        }
        if (name === 'alma.plan.blocked') {
          const block = planBlock(input?.ref)
          if (block) {
            if (input?.blocked) { block.status = 'blocked'; block.blockedReason = input?.reason || '' }
            else { block.status = 'pending'; block.blockedReason = null }
          }
          return JSON.parse(JSON.stringify(planGraph))
        }
        if (name === 'alma.plan.resolve') {
          planGraph.hasFeedback = false
          return { feedbackId: 'FB-2', reviewRef: 'T1:B2', next: 'alma plan claim' }
        }
        if (name === 'alma.plan.reset') {
          for (const task of planGraph.tasks) for (const block of task.blocks) {
            block.status = 'pending'; block.runs = 0; block.cycles = 0; block.outcome = null; block.blockedReason = null
          }
          planGraph.current = null
          planGraph.hasFeedback = false
          planProgress()
          return JSON.parse(JSON.stringify(planGraph))
        }
        if (name === 'alma.plan.archive') {
          planGraph = null
          return { archived: true }
        }
        ` : ''}
        ${mode === 'context' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        if (name === 'alma.history') return {
          thread: { id: 't-ctx', title: 'Context thread', workspaceId: 'w1', busy: false, updatedAt: 3, model: 'p:m1', favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null },
          before: null,
          messages: [{ id: 't-ctx--u1', role: 'user', at: 1, parts: [{ kind: 'text', text: 'hello' }] }]
        }
        if (name === 'alma.thread.context') return { usagePercent: 12.34, totalTokens: 129000, contextWindow: 1048576, outputReserve: 32000 }
        if (name === 'alma.thread.compact') return { success: true, compactedCount: 6, savedTokens: 3000, code: null, error: null }
        ` : ''}
        ${mode === 'activity' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: true, state: 'running' }
        if (name === 'alma.history') return {
          thread: { id: 't-act', title: 'Activity thread', workspaceId: 'w1', busy: true, updatedAt: 3, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null },
          before: null,
          messages: [{ id: 't-act--u1', role: 'user', at: 1, parts: [{ kind: 'text', text: 'hello' }] }]
        }
        if (name === 'alma.thread.activity') {
          if (window.__smoke.goalOnly) return {
            threadId: input?.threadId, busy: false, state: 'done', generating: false,
            backgroundShells: 0, backgroundTasks: 0, queuedSteers: 0, pendingResumes: 0,
            goalRunning: false, endedAt: null,
            diff: { additions: 0, deletions: 0, filesChanged: 0 },
            files: [], subagents: [], missions: [],
            goal: {
              condition: '只靠目标也要显示', active: true, paused: true, achieved: false,
              setAt: 1700000000000, turnsEvaluated: 1, tokensSpent: 20,
              lastReason: '', achievedAt: null, pausedAt: 1700003600000
            },
            loop: null,
            truncated: { files: false, subagents: false, missions: false }
          }
          // 'blank' has neither a goal nor a loop, so both creation forms draw; 'goal' has the goal
          // the smoke just wrote but still no loop; the default has both.
          const stage = window.__smoke.activityStage || 'full'
          const goal = stage === 'blank' ? null : {
            condition: stage === 'goal' ? (window.__smoke.goalCondition || '把发布清单全部做完再交付') : '把发布清单全部做完再交付',
            active: true, paused: false, achieved: false,
            setAt: 1700000000000, turnsEvaluated: stage === 'goal' ? 0 : 6, tokensSpent: stage === 'goal' ? 0 : 2450,
            lastReason: stage === 'goal' ? '' : '还差一条变更日志', achievedAt: null, pausedAt: null
          }
          const loop = stage === 'full' ? {
            prompt: '每半小时检查一次构建', active: true, intervalMs: 1800000, interval: '30m',
            startedAt: 1700000000000, lastFiredAt: 1700001800000, iterations: 4,
            stoppedAt: null, stopReason: ''
          } : null
          return {
          threadId: input?.threadId, busy: true, state: 'running', generating: false,
          backgroundShells: 2, backgroundTasks: 0, queuedSteers: 0, pendingResumes: 0,
          goalRunning: false, endedAt: null,
          diff: { additions: 5, deletions: 2, filesChanged: 3 },
          files: [{ type: 'write', filePath: '/tmp/smoke/a.txt', bytes: 42, at: 1700000000000 }],
          subagents: [{ taskId: 'task-1', lastSeq: 3, preview: '整理发布清单' }],
          missions: [{ id: 'm1', title: '发布准备', status: 'running', totalRuns: 4, completedRuns: 2, failedRuns: 0, activeRuns: 1, latestAgent: 'claude', latestStatus: 'running', updatedAt: 1700000000000 }],
          goal,
          loop,
          truncated: { files: false, subagents: false, missions: false }
          }
        }
        if (name === 'alma.agents.task') {
          window.__smoke.taskReads = (window.__smoke.taskReads || 0) + 1
          if (window.__smoke.taskFail) throw new Error('烟雾测试：任务读取失败')
          return {
            task: {
              id: input?.taskId, description: '整理发布清单',
              prompt: '第一行\\n第二行', type: 'subagent', model: 'p:m1',
              status: window.__smoke.taskStatus || 'completed', result: 'done ok',
              createdAt: 1700000000000, updatedAt: 1700003600000
            },
            messages: [
              { role: 'user', content: '把清单整理好', at: 1700000000000 },
              { role: 'assistant', content: '已完成', at: 1700000100000 }
            ],
            truncated: false
          }
        }
        if (name === 'alma.agents.resume') {
          window.__smoke.resumes ||= []
          window.__smoke.resumes.push(input)
          // A resumed task is running, so the dialog's 继续任务 gives way to 任务正在运行.
          window.__smoke.taskStatus = 'running'
          return {
            task: {
              id: input?.taskId, description: '整理发布清单', prompt: '第一行\\n第二行',
              type: 'subagent', model: 'p:m1', status: 'running', result: '',
              createdAt: 1700000000000, updatedAt: 1700003600000
            }
          }
        }
        if (name === 'alma.thread.goal.paused') {
          window.__smoke.goalWrites ||= []
          window.__smoke.goalWrites.push(input)
          return { goal: { condition: '把发布清单全部做完再交付', active: true, paused: Boolean(input?.paused), achieved: false, setAt: 1700000000000, turnsEvaluated: 6, tokensSpent: 2450, lastReason: '还差一条变更日志', achievedAt: null, pausedAt: input?.paused ? 1700003600000 : null } }
        }
        if (name === 'alma.thread.goal.clear') {
          window.__smoke.goalClears ||= []
          window.__smoke.goalClears.push(input)
          return { cleared: '把发布清单全部做完再交付' }
        }
        if (name === 'alma.thread.loop.stop') {
          window.__smoke.loopStops ||= []
          window.__smoke.loopStops.push(input)
          return { stopped: '每半小时检查一次构建' }
        }
        if (name === 'alma.thread.goal.set') {
          window.__smoke.goalSets ||= []
          window.__smoke.goalSets.push(input)
          window.__smoke.activityStage = 'goal'
          window.__smoke.goalCondition = input?.condition
          return {
            goal: {
              condition: input?.condition, active: true, paused: false, achieved: false,
              setAt: 1700000000000, turnsEvaluated: 0, tokensSpent: 0,
              lastReason: '', achievedAt: null, pausedAt: null
            },
            started: input?.edit !== true
          }
        }
        if (name === 'alma.thread.loop.start') {
          window.__smoke.loopStarts ||= []
          window.__smoke.loopStarts.push(input)
          window.__smoke.activityStage = 'full'
          return {
            loop: {
              prompt: input?.prompt, active: true, intervalMs: input?.intervalMs, interval: '15m',
              startedAt: 1700000000000, lastFiredAt: null, iterations: 0, stoppedAt: null, stopReason: ''
            },
            interval: '15m'
          }
        }
        if (name === 'alma.thread.todos') {
          window.__smoke.todoReads = (window.__smoke.todoReads || 0) + 1
          if (window.__smoke.todosFail) throw new Error('烟雾测试：待办读取失败')
          return {
            todos: [
              { content: '写发布说明', status: 'completed' },
              { content: '跑回归测试', status: 'in_progress' },
              { content: '合并到 main', status: 'pending' }
            ],
            total: 3, completed: 1, active: 1
          }
        }
        ` : ''}
        ${mode === 'usage' ? `
        if (name === 'alma.models') return []
        // Alma's lifetime compression totals. The two numbers are deliberately distinctive so the
        // check can tell the rendered rows from any other text, and a flag makes the read fail.
        if (name === 'alma.savings') {
          window.__smoke.savingsReads = (window.__smoke.savingsReads || 0) + 1
          if (window.__smoke.savingsFails) throw new Error('烟雾测试：节省读取失败')
          return {
            prompt: { available: true, savedTokens: 1826447, runs: 190, toolCalls: 1117 },
            runtime: { available: true, savedTokens: 52933, commands: 80, averagePercent: 27.2 }
          }
        }
        // Alma's local footprint and cloud-sync state, read once per open; a flag fails the read.
        if (name === 'alma.storage') {
          window.__smoke.storageReads = (window.__smoke.storageReads || 0) + 1
          if (window.__smoke.storageFails) throw new Error('烟雾测试：存储读取失败')
          return { bytes: 268435456, sync: { available: true, enabled: true, lastSnapshotAt: 1700000000000 } }
        }
        if (name === 'alma.usage') {
          const period = input?.period
          if (period === 'year') return {
            period, pricingReady: true,
            summary: { totalTokens: 2624235470, inputTokens: 2603431259, outputTokens: 20804211, cachedTokens: 2517311298, reasoningTokens: 12576390, cost: 420.22944878955997, messages: 975, unknownPricingModelCount: 6 },
            providers: [{ id: 'magpie', name: 'Magpie', tokens: 2621532197, cost: 419.82, messages: 835 }],
            models: [
              { id: 'mint/auto/deepseek-v4.1-flash', name: 'mint/auto/deepseek-v4.1-flash', tokens: 885204845, cost: 138.79, messages: 121 },
              { id: 'mint/codex/gpt-6.2-astra', name: 'mint/codex/gpt-6.2-astra', tokens: 9091359, cost: 77.82, messages: 78 }
            ],
            days: [
              { date: '2026-11-26', tokens: 413974601, cost: 50.5, messages: 91 },
              { date: '2026-11-27', tokens: 814624546, cost: 147.01, messages: 108 },
              { date: '2026-11-28', tokens: 714260501, cost: 120, messages: 96 }
            ]
          }
          return {
            period, pricingReady: true,
            summary: { totalTokens: 2151032428, inputTokens: 2134610494, outputTokens: 16421934, cachedTokens: 2061156919, reasoningTokens: 9680608, cost: 345.99, messages: 618, unknownPricingModelCount: 3 },
            providers: [{ id: 'magpie', name: 'Magpie', tokens: 2151032428, cost: 345.99, messages: 618 }],
            models: [
              { id: 'p:big', name: 'p:big', tokens: 900, cost: 1.4, messages: 3 },
              { id: 'p:small', name: 'p:small', tokens: 100, cost: 0.1, messages: 1 }
            ],
            days: [
              { date: '2026-11-25', tokens: 200, cost: 0.2, messages: 2 },
              { date: '2026-11-27', tokens: 800, cost: 1.2, messages: 9 }
            ]
          }
        }
        ` : ''}
        ${mode === 'skills' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        const skills = [
          { id: 's1', name: 'dev', description: '开发工作流', source: 'claude-code', enabled: true, path: '/tmp/skills/dev', updatedAt: 1700000000000, alwaysInject: false, allowedTools: [] },
          { id: 's2', name: 'bees', description: '蜂群工作流', source: 'personal', enabled: false, path: '/tmp/skills/bees', updatedAt: null, alwaysInject: true, allowedTools: ['Bash'] }
        ]
        if (name === 'alma.skills') return { skills, personalPath: '/tmp/smoke-skills' }
        if (name === 'alma.skill') return {
          ...(input?.id === 's2' ? skills[1] : skills[0]),
          body: input?.id === 's2' ? '# Bees\\n\\n派出工蜂。' : '# Dev\\n\\n读这个。'
        }
        if (name === 'alma.skill.toggle') return {
          ...(input?.id === 's2' ? skills[1] : skills[0]),
          enabled: input?.enabled === true
        }
        if (name === 'alma.skills.refresh') return [
          ...skills,
          { id: 's3', name: 'rescanned', description: '重新扫描到的技能', source: 'bundled', enabled: true, path: '/tmp/skills/rescanned', updatedAt: null, alwaysInject: false, allowedTools: [] }
        ]
        ` : ''}
        ${mode === 'prompts' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.prompts ||= [
          { id: 'p1', name: '代码审查', content: '请审查这段代码，指出风险：\\n{{code}}', sortOrder: 0, updatedAt: 1700000000000 },
          { id: 'p2', name: '周报', content: '把本周工作整理成周报。', sortOrder: 1, updatedAt: null }
        ]
        if (name === 'alma.prompts') return { prompts: window.__smoke.prompts }
        if (name === 'alma.prompt.save') {
          const id = input?.id || ('p' + Date.now())
          const saved = { id, name: input?.name || '', content: input?.content || '', sortOrder: 9, updatedAt: 1700000100000 }
          const index = window.__smoke.prompts.findIndex(prompt => prompt.id === id)
          if (index >= 0) window.__smoke.prompts[index] = saved
          else window.__smoke.prompts.push(saved)
          return saved
        }
        if (name === 'alma.prompt.delete') {
          window.__smoke.prompts = window.__smoke.prompts.filter(prompt => prompt.id !== input?.id)
          return { deleted: true }
        }
        ` : ''}
        ${mode === 'swarms' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.swarms ||= {
          online: true,
          agents: ['claude', 'codex'],
          swarms: [
            { id: 's1', title: '发布 0.18.0', done: false, updatedAt: '2026-12-02T09:00:00Z', counts: { members: 3, workers: 2, working: 1, waiting: 1, blocked: 0, starting: 0, stopped: 0, done: 1 } },
            { id: 's2', title: '旧蜂群', done: true, updatedAt: null, counts: { members: 0, workers: 0, working: 0, waiting: 0, blocked: 0, starting: 0, stopped: 0, done: 0 } }
          ]
        }
        window.__smoke.swarmRequests ||= 0
        if (name === 'alma.swarms') { window.__smoke.swarmRequests += 1; return window.__smoke.swarms }
        // One detail per swarm id. The panel loads it only when a row expands; the read route is
        // the only swarm request this mode ever answers.
        window.__smoke.swarmDetails ||= {
          s1: { swarm: {
            id: 's1', title: '发布 0.18.0', createdAt: '2026-12-02T08:00:00Z', updatedAt: '2026-12-02T09:00:00Z',
            workspaceId: 'w1', done: false, counts: { members: 2, workers: 1, working: 1, waiting: 1, blocked: 0, starting: 0, stopped: 0, done: 0 }, stalls: 1,
            members: [
              { name: '协调者', role: 'coordinator', pane: 'p1', tab: '协调者', agent: 'claude', model: 'opus', parent: null, group: 'core', state: 'working', done: false, posts: 12, lastPostAt: '2026-12-02T09:00:00Z', activity: '整理发布清单', unread: 2, brief: '负责协调整个蜂群', channels: ['main'], workdir: '/tmp/w', joinedAt: '2026-12-02T08:00:00Z' },
              { name: '写手', role: 'worker', pane: 'p2', tab: '写手', agent: 'codex', model: 'gpt-5', parent: '协调者', group: 'docs', state: 'waiting', done: false, posts: 3, lastPostAt: '2026-12-02T09:03:00Z', activity: '等待审阅', unread: 0, brief: '负责文档', channels: ['docs'], workdir: '/tmp/w', joinedAt: '2026-12-02T08:01:00Z' }
            ],
            posts: [
              { seq: 1, agent: '协调者', text: '大家先看一下迁移计划。', time: '2026-12-02T09:00:00Z', kind: 'chat', channel: 'main', to: null },
              { seq: 2, agent: '写手', text: '文档骨架已经提交。', time: '2026-12-02T09:03:00Z', kind: 'chat', channel: 'docs', to: '协调者' }
            ],
            total: 2, channels: ['main', 'docs']
          } },
          s2: { swarm: {
            id: 's2', title: '旧蜂群', createdAt: '2026-12-01T08:00:00Z', updatedAt: null,
            workspaceId: 'w1', done: true, counts: { members: 1, workers: 1, working: 0, waiting: 0, blocked: 0, starting: 0, stopped: 0, done: 1 }, stalls: 0,
            members: [{ name: '旧成员', role: 'worker', pane: 'p9', tab: '旧成员', agent: 'pi', model: null, parent: null, group: null, state: 'done', done: true, posts: 1, lastPostAt: '2026-12-01T08:02:00Z', activity: '', unread: 0, brief: '旧的成员', channels: [], workdir: null, joinedAt: '2026-12-01T08:00:00Z' }],
            posts: [{ seq: 1, agent: '旧成员', text: '旧消息', time: '2026-12-01T08:02:00Z', kind: 'chat', channel: null, to: null }],
            total: 1, channels: []
          } }
        }
        window.__smoke.swarmDetailRequests ||= []
        window.__smoke.swarmDetailOffline ??= false
        if (name === 'alma.swarm.detail') {
          window.__smoke.swarmDetailRequests.push(input?.swarmId)
          if (window.__smoke.swarmDetailOffline) throw new Error('Herdr 离线，无法读取蜂群详情')
          return window.__smoke.swarmDetails[input?.swarmId] || { swarm: null }
        }
        // The one swarm write: the panel sends {swarmId, text, channel?}; the shim answers with the
        // board row Alma would return. A hold keeps the promise open so the busy state is visible;
        // a fail flag makes the two-click send keep its draft and show why.
        window.__smoke.swarmPostFail ??= false
        window.__smoke.swarmPostHold ??= false
        if (name === 'alma.swarm.post') {
          if (window.__smoke.swarmPostFail) throw new Error('Herdr 离线，无法在蜂群发言')
          const count = window.__smoke.requests().filter(([route]) => route === 'alma.swarm.post').length
          const post = { seq: 90 + count, agent: 'you', text: input?.text || '', time: '2026-12-02T10:00:00Z', kind: 'post', channel: input?.channel || null, to: null }
          if (window.__smoke.swarmPostHold) return new Promise(resolve => { window.__smoke.swarmPostRelease = () => resolve({ post }) })
          return { post }
        }
        ` : ''}
        ${mode === 'boards' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // A card's chat is followed by Alma even though the card itself carries no followed flag;
        // the roster is where the panel learns it before opening the screen.
        if (name === 'alma.herdr.workspaces') return { workspaces: [
          { id: 'hc:w1', label: 'Alma-work', folder: '/tmp/alma-work', chats: [
            { paneId: 'p1', tab: '修复登录', agent: 'claude', status: 'blocked', title: '修复登录', cwd: '/tmp/alma-work', followed: true },
            { paneId: 'p2', tab: '写文档', agent: 'claude', status: 'working', title: '写文档', cwd: '/tmp/alma-work', followed: false }
          ] }
        ] }
        if (name === 'alma.herdr.followTargets') return { threads: [{ threadId: 'personal', title: 'Smoke 助手', kind: 'main' }] }
        window.__smoke.boards ||= [
          { id: 'b1', name: '发布看板', parallel: 5, follow: false, agent: 'claude', workspace: 'w1', updatedAt: '2026-12-02T09:00:00Z', counts: { todo: 2, doing: 1, review: 0, done: 3, needsYou: 1 } },
          { id: 'b2', name: '空看板', parallel: 0, follow: true, agent: null, workspace: null, updatedAt: null, counts: { todo: 0, doing: 0, review: 0, done: 0, needsYou: 0 } }
        ]
        window.__smoke.boardCardRequests ||= 0
        window.__smoke.boardRemoves ||= []
        // Board writes answer the way the worker does: the panel sends a project folder as cwd,
        // never a herdr workspace, and a duplicate name is Alma's exists refusal. A held write keeps
        // its promise open so a check can close and reopen the dialog before it settles.
        window.__smoke.boardWriteHold ||= ''
        window.__smoke.boardWriteFail ??= false
        const holdBoardWrite = apply => {
          if (window.__smoke.boardWriteHold !== name) return apply()
          return new Promise((resolve, reject) => {
            window.__smoke.boardWriteSettled = false
            window.__smoke.boardWriteRelease = () => {
              try {
                if (window.__smoke.boardWriteFail) throw new Error('看板写入被 Alma 拒绝')
                resolve(apply())
              } catch (error) { reject(error) }
              // The panel's catch/finally run first; this timer only tells the check when it can look.
              setTimeout(() => { window.__smoke.boardWriteSettled = true }, 0)
            }
          })
        }
        window.__smoke.boardCreates ||= []
        if (name === 'alma.board.create') {
          window.__smoke.boardCreates.push(input)
          return holdBoardWrite(() => {
            if (window.__smoke.boards.some(board => board.name.toLowerCase() === String(input?.name).toLowerCase())) throw new Error('已有同名看板「' + input?.name + '」')
            window.__smoke.boardSeq = (window.__smoke.boardSeq || 2) + 1
            const board = {
              id: 'b' + window.__smoke.boardSeq, name: input?.name, parallel: 0, follow: false, agent: null, workspace: null,
              updatedAt: '2026-12-03T00:00:00Z', counts: { todo: 0, doing: 0, review: 0, done: 0, needsYou: 0 }
            }
            window.__smoke.boards.push(board)
            return board
          })
        }
        window.__smoke.boardRenames ||= []
        if (name === 'alma.board.rename') {
          window.__smoke.boardRenames.push(input)
          return holdBoardWrite(() => {
            const board = window.__smoke.boards.find(item => item.id === input?.boardId)
            if (!board) throw new Error('看板不存在或已被删除')
            if (window.__smoke.boards.some(item => item.id !== board.id && item.name.toLowerCase() === String(input?.name).toLowerCase())) throw new Error('已有同名看板「' + input?.name + '」')
            board.name = input.name
            return board
          })
        }
        window.__smoke.boardDeletes ||= []
        if (name === 'alma.board.delete') {
          window.__smoke.boardDeletes.push(input)
          return holdBoardWrite(() => {
            const index = window.__smoke.boards.findIndex(item => item.id === input?.boardId)
            if (index < 0) throw new Error('看板不存在或已被删除')
            window.__smoke.boards.splice(index, 1)
            return { boardId: input.boardId }
          })
        }
        if (name === 'alma.boards') return { boards: window.__smoke.boards }
        if (name === 'alma.board.cards') {
          window.__smoke.boardCardRequests += 1
          if (input?.boardId !== 'b1') return []
          return [
            { id: 'c1', title: '修复登录', body: '复现并修复登录失败', column: 'doing', order: 0, agent: 'claude', needsYou: true, error: null, chat: { paneId: 'p1', agent: 'claude', status: 'blocked', title: '修复登录' } },
            { id: 'c2', title: '写文档', body: '', column: 'todo', order: 1, agent: 'claude', needsYou: false, error: null, chat: null },
            { id: 'c3', title: '发布 0.18.0', body: '', column: 'done', order: 0, agent: null, needsYou: false, error: '打包失败', chat: null }
          ].filter(card => !window.__smoke.boardRemoves.some(move => move.cardId === card.id))
        }
        window.__smoke.boardMoves ||= []
        if (name === 'alma.board.move') {
          window.__smoke.boardMoves.push(input)
          const base = {
            c1: { id: 'c1', title: '修复登录', body: '复现并修复登录失败', agent: 'claude', needsYou: true, error: null, chat: { paneId: 'p1', agent: 'claude', status: 'blocked', title: '修复登录' } },
            c2: { id: 'c2', title: '写文档', body: '', agent: 'claude', needsYou: false, error: null, chat: null }
          }[input?.cardId]
          if (!base) throw new Error('卡片不存在')
          return { ...base, column: input?.column, order: 0 }
        }
        window.__smoke.boardRuns ||= []
        if (name === 'alma.board.run') {
          window.__smoke.boardRuns.push(input)
          if (input?.cardId !== 'c1') throw new Error('卡片不存在')
          return { card: { id: 'c1', title: '修复登录', body: '复现并修复登录失败', column: 'doing', order: 0, agent: 'claude', needsYou: false, error: null, chat: { paneId: 'p1', agent: 'claude', status: 'working', title: '修复登录' } }, error: null }
        }
        window.__smoke.boardAdds ||= []
        if (name === 'alma.board.add') {
          window.__smoke.boardAdds.push(input)
          if (input?.boardId !== 'b1') throw new Error('看板不存在')
          return { id: 'c4', title: input?.title, body: input?.body || '', column: 'todo', order: 2, agent: null, needsYou: false, error: null, chat: null }
        }
        window.__smoke.boardSends ||= []
        if (name === 'alma.board.send') {
          window.__smoke.boardSends.push(input)
          if (input?.cardId !== 'c2') throw new Error('卡片不存在')
          return { card: { id: 'c2', title: '写文档', body: '继续写', column: 'doing', order: 0, agent: 'claude', needsYou: false, error: null, chat: { paneId: 'p2', agent: 'claude', status: 'working', title: '写文档' } }, error: null }
        }
        window.__smoke.boardEdits ||= []
        if (name === 'alma.board.edit') {
          window.__smoke.boardEdits.push(input)
          if (input?.cardId === 'c3') throw new Error('Alma 拒绝保存这张卡片')
          // A card with an agent but no chat (c2 before 发送) is editable too; the returned card is
          // what the panel caches. The boards list changes so the reload after saving is observable.
          const base = input?.cardId === 'c2'
            ? { id: 'c2', title: '写文档', body: '继续写', column: 'doing', order: 0, agent: 'claude', needsYou: false, error: null, chat: { paneId: 'p2', agent: 'claude', status: 'working', title: '写文档' } }
            : null
          if (!base) throw new Error('卡片不存在')
          window.__smoke.boards[0].counts.todo = 9
          return {
            ...base,
            ...(input.title !== undefined && { title: input.title }),
            ...(input.body !== undefined && { body: input.body })
          }
        }
        if (name === 'alma.board.remove') {
          window.__smoke.boardRemoves.push(input)
          if (input?.cardId !== 'c3') throw new Error('卡片不存在')
          return { cardId: input.cardId }
        }
        // A board card's chat screen opens in the same read-only dialog the 终端会话 list uses.
        if (name === 'alma.herdr.read') return { paneId: input?.paneId, text: 'card screen' }
        ` : ''}
        ${mode === 'herdr' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.workspaces ||= [
          {
            id: 'hc:w1', label: 'Alma-work', folder: '/tmp/alma-work', chats: [
              { paneId: 'hc:t1', tab: '发布 0.21.0', agent: 'claude', status: 'idle', title: 'Claude Code', cwd: '/tmp/alma-work', followed: false },
              { paneId: 'hc:t2', tab: '写文档', agent: 'codex', status: 'working', title: 'Codex', cwd: '/tmp/alma-work/sub', followed: true },
              { paneId: 'hc:t3', tab: 'Shell', agent: null, status: 'unknown', title: '', cwd: null, followed: false }
            ]
          },
          { id: 'hc:w2', label: 'skate-dev', folder: '/tmp/skate-dev', chats: [] }
        ]
        window.__smoke.workspaceRequests ||= 0
        if (name === 'alma.herdr.workspaces') { window.__smoke.workspaceRequests += 1; return { workspaces: window.__smoke.workspaces } }
        // This mode is about the live roster; nothing is asleep, so the section stays hidden.
        window.__smoke.herdrSleepingReads ||= 0
        if (name === 'alma.herdr.sleeping') { window.__smoke.herdrSleepingReads += 1; return { panes: [] } }
        // Only these conversations may follow; the main assistant thread and one personal run.
        window.__smoke.herdrTargets ||= [
          { threadId: 'personal', title: 'Smoke 助手', kind: 'main' },
          { threadId: 'run-1', title: '后台写文档', kind: 'run' }
        ]
        window.__smoke.followTargetRequests ||= 0
        if (name === 'alma.herdr.followTargets') {
          window.__smoke.followTargetRequests += 1
          return { threads: window.__smoke.herdrTargets }
        }
        const followable = threadId => !threadId || window.__smoke.herdrTargets.some(target => target.threadId === threadId)
        window.__smoke.workspaceSeq ||= 0
        if (name === 'alma.herdr.new') {
          const workspace = window.__smoke.workspaces.find(item => item.id === input?.workspace)
          if (!workspace) throw new Error('终端工作区不存在')
          const followed = Boolean(input?.threadId) && followable(input.threadId)
          const pane = {
            paneId: 'hc:new' + (++window.__smoke.workspaceSeq),
            tab: input?.title || String(input?.text || '').slice(0, 20) || '新会话',
            agent: input?.agent || 'claude',
            status: 'working',
            title: 'Claude Code',
            cwd: workspace.folder,
            followed
          }
          workspace.chats.push(pane)
          return {
            paneId: pane.paneId, workspaceId: workspace.id, workspace: workspace.label, agent: pane.agent, reused: false,
            followed,
            notFollowed: input?.threadId && !followed ? '这个 Alma 会话不能跟随终端：只有个人助手的会话可以跟随' : null
          }
        }
        // A screen arrives full of terminal escapes; the panel is expected to clean it for display.
        window.__smoke.herdrReads ||= []
        if (name === 'alma.herdr.read') {
          window.__smoke.herdrReads.push(input?.paneId)
          return { paneId: input?.paneId, text: '\\x1b[32m$ npm test\\x1b[0m\\r\\n\\x1b[1m✓ all green\\x1b[0m\\r\\n' }
        }
        window.__smoke.herdrSends ||= []
        if (name === 'alma.herdr.send') {
          window.__smoke.herdrSends.push(input)
          const pane = window.__smoke.workspaces.flatMap(item => item.chats).find(chat => chat.paneId === input?.paneId)
          if (!pane) throw new Error('终端会话不存在')
          pane.status = 'working'
          return { paneId: pane.paneId, workspaceId: 'hc:w1', workspace: 'Alma-work', agent: pane.agent }
        }
        // Keys and a shell command both type into the pane; the shim only records them.
        window.__smoke.herdrKeys ||= []
        if (name === 'alma.herdr.keys') {
          window.__smoke.herdrKeys.push(input)
          const pane = window.__smoke.workspaces.flatMap(item => item.chats).find(chat => chat.paneId === input?.paneId)
          if (!pane) throw new Error('终端会话不存在')
          return { paneId: pane.paneId, keys: input?.keys || [] }
        }
        window.__smoke.herdrRuns ||= []
        if (name === 'alma.herdr.run') {
          window.__smoke.herdrRuns.push(input)
          const pane = window.__smoke.workspaces.flatMap(item => item.chats).find(chat => chat.paneId === input?.paneId)
          if (!pane) throw new Error('终端会话不存在')
          if (pane.agent) throw new Error('这个终端正在运行 agent，不能用「运行命令」；请用「发送任务」')
          return { paneId: pane.paneId, text: input?.text }
        }
        window.__smoke.herdrAnswers ||= []
        if (name === 'alma.herdr.answer') {
          window.__smoke.herdrAnswers.push(input)
          const pane = window.__smoke.workspaces.flatMap(item => item.chats).find(chat => chat.paneId === input?.paneId)
          if (!pane) throw new Error('终端会话不存在')
          if (!pane.agent) throw new Error('这个终端没有 agent')
          pane.status = 'working'
          return { chosen: '2. No', next: { question: '还要继续吗？', options: [{ number: 1, label: '是', checked: null }, { number: 2, label: '否', checked: null }] } }
        }
        window.__smoke.herdrCloses ||= []
        if (name === 'alma.herdr.close') {
          window.__smoke.herdrCloses.push(input)
          const workspace = window.__smoke.workspaces.find(item => item.chats.some(chat => chat.paneId === input?.paneId))
          if (!workspace) throw new Error('终端会话不存在')
          workspace.chats = workspace.chats.filter(chat => chat.paneId !== input.paneId)
          return { paneId: input.paneId, closedWorkspace: false, workspace: workspace.label, kept: 'other_chats' }
        }
        window.__smoke.herdrFollows ||= []
        if (name === 'alma.herdr.follow') {
          window.__smoke.herdrFollows.push(input)
          const pane = window.__smoke.workspaces.flatMap(item => item.chats).find(chat => chat.paneId === input?.paneId)
          if (!pane) throw new Error('终端会话不存在')
          if (input?.stop !== true) {
            if (!input?.threadId) throw new Error('缺少可跟随的 Alma 会话')
            if (!followable(input.threadId)) throw new Error('这个 Alma 会话不能跟随终端：只有个人助手的会话可以跟随')
          }
          pane.followed = input?.stop !== true
          return { paneId: pane.paneId, followed: pane.followed }
        }
        ` : ''}
        ${mode === 'memories' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.memories ||= Array.from({ length: 25 }, (_, index) => {
          const number = String(index + 1).padStart(2, '0')
          return index === 0
            ? { id: 'm01', content: '用户偏好深色模式，命令输出要贴原文。', source: 'conversation', durability: 'permanent', tags: ['偏好', 'ui'], threadId: 't-mem', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', score: null }
            : { id: 'm' + number, content: '记忆 ' + number + '：构建前先跑类型检查。', source: 'sleep', durability: 'temporary', tags: [], threadId: null, createdAt: '2026-12-01T09:00:00Z', updatedAt: '2026-12-01T09:00:00Z', score: null }
        })
        window.__smoke.memoryRequests ||= 0
        window.__smoke.memorySearches ||= []
        // The embedding status: null (Alma has no provider) unless a check asks for a model or a failure.
        window.__smoke.memoryEmbeddingReads ||= 0
        if (name === 'alma.memory.embedding') {
          window.__smoke.memoryEmbeddingReads += 1
          if (window.__smoke.memoryEmbeddingFails) throw new Error('嵌入模型状态读取失败')
          return { model: window.__smoke.memoryEmbedding ?? null }
        }
        if (name === 'alma.memories') {
          window.__smoke.memoryRequests += 1
          const limit = input?.limit ?? 20
          const offset = input?.offset ?? 0
          return { items: window.__smoke.memories.slice(offset, offset + limit), total: window.__smoke.memories.length, limit, offset }
        }
        if (name === 'alma.memories.search') {
          window.__smoke.memorySearches.push(input)
          const query = String(input?.query || '')
          const items = window.__smoke.memories.filter(memory => memory.content.includes(query)).slice(0, input?.limit ?? 10)
          return { items, total: items.length, limit: input?.limit ?? 10, offset: 0 }
        }
        window.__smoke.memorySeq ||= 0
        if (name === 'alma.memory.create') {
          const tags = [...new Set(String(input?.tags || '').split(/[,，]/).map(tag => tag.trim().replace(/^#+/, '')).filter(Boolean))]
          const memory = {
            id: 'm-new-' + (++window.__smoke.memorySeq),
            content: input?.content,
            source: 'manual',
            durability: input?.durability === 'temporary' ? 'temporary' : 'permanent',
            tags,
            threadId: null,
            createdAt: '2026-12-02T10:00:00Z',
            updatedAt: null,
            score: null
          }
          window.__smoke.memories.unshift(memory)
          return memory
        }
        if (name === 'alma.memory.update') {
          const memory = window.__smoke.memories.find(item => item.id === input?.id)
          if (!memory) throw new Error('记忆不存在或已被删除')
          memory.content = input?.content
          memory.tags = [...new Set(String(input?.tags || '').split(/[,，]/).map(tag => tag.trim().replace(/^#+/, '')).filter(Boolean))]
          memory.durability = input?.durability === 'temporary' ? 'temporary' : 'permanent'
          return memory
        }
        if (name === 'alma.memory.delete') {
          window.__smoke.memories = window.__smoke.memories.filter(item => item.id !== input?.id)
          return { deleted: true }
        }
        if (name === 'alma.thread.open') return { opened: true }
        ` : ''}
        ${mode === 'trash' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.trash ||= {
          catalogThreads: [{ id: 't-trash', title: 'Trash chat', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          items: [
            { id: 't-archived', title: 'Archived project chat', messageCount: 0, deletedAt: Date.parse('2026-12-01T10:00:00Z'), expiresAt: Date.parse('2026-12-31T10:00:00Z') },
            { id: 't-purge', title: 'Purge me', messageCount: 5, deletedAt: Date.parse('2026-12-02T09:00:00Z'), expiresAt: Date.parse('2027-01-01T09:00:00Z') },
            { id: 't-last', title: 'Last trashed', messageCount: 2, deletedAt: Date.parse('2026-12-02T08:00:00Z'), expiresAt: Date.parse('2027-01-01T08:00:00Z') }
          ],
          listDelay: 0, listFails: false, restoreFails: false, purgeFails: false,
          listReads: 0, deletes: [], restores: [], purges: []
        }
        const trash = window.__smoke.trash
        if (name === 'alma.catalog') return { threads: trash.catalogThreads, workspaces: trash.catalogWorkspaces }
        if (name === 'alma.history') {
          const id = input?.threadId
          const thread = trash.catalogThreads.find(item => item.id === id) || { id: id, title: 'Trash chat', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }
          return { thread: thread, before: null, messages: [{ id: id + '--u1', role: 'user', at: 1, parts: [{ kind: 'text', text: 'hello' }] }] }
        }
        if (name === 'alma.thread.delete') {
          trash.deletes.push(input)
          trash.catalogThreads = trash.catalogThreads.filter(item => item.id !== input?.threadId)
          return { threadId: input?.threadId }
        }
        if (name === 'alma.trash.list') {
          trash.listReads += 1
          if (trash.listDelay) await new Promise(resolve => setTimeout(resolve, trash.listDelay))
          if (trash.listFails) throw new Error('烟雾测试：回收站读取失败')
          return { threads: trash.items.slice() }
        }
        if (name === 'alma.trash.restore') {
          trash.restores.push(input)
          if (trash.restoreFails) throw new Error('烟雾测试：恢复失败')
          const row = trash.items.find(item => item.id === input?.threadId)
          trash.items = trash.items.filter(item => item.id !== input?.threadId)
          // The restored thread's project is archived, so the catalog never lists it; the panel must say so.
          return { threadId: input?.threadId, thread: { id: input?.threadId, title: row?.title || '未命名会话', workspaceId: 'w-archived', busy: false, updatedAt: 6, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null } }
        }
        if (name === 'alma.trash.purge') {
          trash.purges.push(input)
          if (trash.purgeFails) throw new Error('烟雾测试：永久删除失败')
          trash.items = trash.items.filter(item => item.id !== input?.threadId)
          return { threadId: input?.threadId }
        }
        ` : ''}
        ${mode === 'loops' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.loops ||= {
          catalogThreads: [],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          items: [
            { threadId: 't-loop-1', title: '发布检查', prompt: '检查构建并汇报', intervalMs: 1800000, startedAt: 1700000000000, iterations: 3, lastFiredAt: 1700001800000, nextAt: 1700003600000 },
            { threadId: 't-loop-2', title: '每日总结', prompt: '汇总今天的消息', intervalMs: 86400000, startedAt: 1700000000000, iterations: 1, lastFiredAt: null, nextAt: 1700086400000 }
          ],
          listReads: 0, listFails: false, stopFails: false, empty: false, stops: []
        }
        const loops = window.__smoke.loops
        if (name === 'alma.catalog') return { threads: loops.catalogThreads, workspaces: loops.catalogWorkspaces }
        if (name === 'alma.loops') {
          loops.listReads += 1
          if (loops.listFails) throw new Error('烟雾测试：循环读取失败')
          // The worker maps intervalMs to its label; the shim does the same so the rows draw it.
          const label = ms => ms > 0 && ms % 86400000 === 0 ? \`\${ms / 86400000}d\` : ms > 0 && ms % 3600000 === 0 ? \`\${ms / 3600000}h\` : \`\${Math.floor(ms / 60000)}m\`
          return { loops: (loops.empty ? [] : loops.items).map(item => ({ ...item, interval: label(item.intervalMs) })) }
        }
        if (name === 'alma.thread.loop.stop') {
          loops.stops.push(input)
          if (loops.stopFails) throw new Error('烟雾测试：停止循环失败')
          loops.items = loops.items.filter(item => item.threadId !== input?.threadId)
          return { stopped: '检查构建并汇报' }
        }
        ` : ''}
        ${mode === 'mcp' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // The shape the worker hands the panel: only names, the transport word and live counters.
        window.__smoke.mcp ||= {
          catalogThreads: [],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          servers: [
            { id: 'computer-use', name: 'computer-use', transport: 'stdio', connected: true, status: 'connected', tools: 2, resources: 3, error: '', updatedAt: 1700000000000 },
            { id: 'remote-search', name: 'remote-search', transport: 'http', connected: false, status: 'disconnected', tools: 0, resources: 0, error: '连接被拒绝', updatedAt: null }
          ],
          tools: [
            { server: 'computer-use', name: 'screenshot', description: '截取当前屏幕' },
            { server: 'computer-use', name: 'click', description: '' }
          ],
          resources: [
            { server: 'computer-use', uri: 'alma://screen/notes', name: 'notes', title: '屏幕笔记', description: '当前屏幕的文字', mimeType: 'text/plain', size: 21 },
            { server: 'computer-use', uri: 'alma://screen/shot', name: 'shot', title: '屏幕截图', description: '当前屏幕的图像', mimeType: 'image/png', size: 2048 }
          ],
          reads: 0, fails: false, resourceReads: [], readFails: false
        }
        const mcp = window.__smoke.mcp
        if (name === 'alma.catalog') return { threads: mcp.catalogThreads, workspaces: mcp.catalogWorkspaces }
        if (name === 'alma.mcp.servers') {
          mcp.reads += 1
          if (mcp.fails) throw new Error('烟雾测试：MCP 读取失败')
          return {
            servers: mcp.servers.map(item => ({ ...item })),
            tools: mcp.tools.map(item => ({ ...item })),
            resources: mcp.resources.map(item => ({ ...item }))
          }
        }
        if (name === 'alma.mcp.resource') {
          mcp.resourceReads.push(input)
          if (mcp.readFails) throw new Error('烟雾测试：资源读取失败')
          if (input?.uri === 'alma://screen/shot') return { uri: 'alma://screen/shot', mimeType: 'image/png', text: '', binary: true, size: 2048 }
          return { uri: 'alma://screen/notes', mimeType: 'text/plain', text: '第一行\\n第二行\\n第三行', binary: false, size: 11 }
        }
        ` : ''}
        ${mode === 'providers' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // The shape the worker hands the panel: no key, URL or headers, only whether a key exists.
        window.__smoke.providers ||= {
          catalogThreads: [],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          list: [
            { id: 'deepseek', name: 'DeepSeek', type: 'deepseek', enabled: true, keyConfigured: true, updatedAt: 1700000000000, models: [
              { id: 'deepseek-flash', name: 'deepseek-flash', enabled: true, contextWindow: 1048576, vision: true, functionCalling: true, reasoning: true },
              { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', enabled: false, contextWindow: 65536, vision: false, functionCalling: true, reasoning: false }
            ] },
            { id: 'Local', name: 'Local', type: 'custom', enabled: false, keyConfigured: false, updatedAt: null, models: [
              { id: 'llama', name: 'Llama', enabled: true, contextWindow: null, vision: false, functionCalling: false, reasoning: false }
            ] }
          ],
          reads: 0, fails: false
        }
        const providers = window.__smoke.providers
        if (name === 'alma.catalog') return { threads: providers.catalogThreads, workspaces: providers.catalogWorkspaces }
        if (name === 'alma.providers') {
          providers.reads += 1
          if (providers.fails) throw new Error('烟雾测试：模型供应商读取失败')
          return { providers: providers.list.map(item => ({ ...item, models: item.models.map(model => ({ ...model })) })) }
        }
        ` : ''}
        ${mode === 'connections' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // The shape the worker hands the panel: nine rows, no path, token, account id or address.
        window.__smoke.connections ||= {
          catalogThreads: [],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          list: [
            { key: 'github', label: 'GitHub', available: true, ok: true, state: '已连接', detail: 'smoke-user', count: null },
            { key: 'feishu', label: '飞书', available: true, ok: true, state: '运行中', detail: '已启动', count: null },
            { key: 'telegram', label: 'Telegram', available: true, ok: true, state: '已配置', detail: '1 个频道', count: 1 },
            { key: 'discord', label: 'Discord', available: true, ok: false, state: '未连接', detail: '0 个服务器', count: 0 },
            { key: 'email', label: '邮件', available: true, ok: true, state: '已配置', detail: '2 个账号', count: 2 },
            { key: 'cloudSync', label: '云同步', available: true, ok: true, state: '已启用', detail: '最近快照', count: null },
            { key: 'claude', label: 'Claude 订阅', available: true, ok: true, state: '已登录', detail: '令牌有效', count: null },
            { key: 'copilot', label: 'Copilot', available: true, ok: true, state: '已登录', detail: '1 个账号', count: 1 },
            { key: 'computers', label: '远程电脑', available: true, ok: false, state: '未配对', detail: '0 台', count: 0 }
          ],
          reads: 0, fails: false
        }
        const connections = window.__smoke.connections
        if (name === 'alma.catalog') return { threads: connections.catalogThreads, workspaces: connections.catalogWorkspaces }
        if (name === 'alma.connections') {
          connections.reads += 1
          if (connections.fails) throw new Error('烟雾测试：连接状态读取失败')
          return { items: connections.list.map(item => ({ ...item })) }
        }
        ` : ''}
        ${mode === 'extensions' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // The shape the worker hands the panel: two independent sources of display metadata only.
        window.__smoke.extensions ||= {
          catalogThreads: [],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          plugins: [
            { id: 'plugin-a', name: 'Orca Bridge', description: '把 Orca 和 Alma 连起来', version: '1.2.3', enabled: true },
            { id: 'plugin-b', name: '主题包', description: '', version: '0.4.0', enabled: false }
          ],
          promptApps: [
            { id: 'pa-1', name: '周报', description: '按本周记录生成周报', enabled: true },
            { id: 'pa-2', name: '复盘', description: '', enabled: false }
          ],
          reads: 0, pluginFails: false, promptFails: false
        }
        const extensions = window.__smoke.extensions
        if (name === 'alma.catalog') return { threads: extensions.catalogThreads, workspaces: extensions.catalogWorkspaces }
        if (name === 'alma.extensions') {
          extensions.reads += 1
          const source = (fails, items, error) => fails
            ? { available: false, error, items: [] }
            : { available: true, error: '', items: items.map(item => ({ ...item })) }
          return {
            plugins: source(extensions.pluginFails, extensions.plugins, '烟雾测试：插件读取失败'),
            promptApps: source(extensions.promptFails, extensions.promptApps, '烟雾测试：提示词应用读取失败')
          }
        }
        ` : ''}
        ${mode === 'vitals' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // The shape the worker hands the panel: one readable state, and flags for the unavailable
        // answer and the failed read the check drives.
        window.__smoke.vitals ||= {
          catalogThreads: [],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          data: { available: true, fatigue: 42, level: 'sleepy', isNight: true, mood: 'cheerful', energy: 6, updated: 1796018391482 },
          reads: 0, fails: false, delay: 0
        }
        const vitals = window.__smoke.vitals
        if (name === 'alma.catalog') return { threads: vitals.catalogThreads, workspaces: vitals.catalogWorkspaces }
        if (name === 'alma.vitals') {
          vitals.reads += 1
          // Snapshot at request time: a delayed answer carries what the endpoint answered then.
          const snapshot = { ...vitals.data }
          if (vitals.delay) await new Promise(resolve => setTimeout(resolve, vitals.delay))
          if (vitals.fails) throw new Error('烟雾测试：状态读取失败')
          return snapshot
        }
        ` : ''}
        ${mode === 'rearview' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // The shape the worker hands the panel: mapped marks, split chains and the thread id only.
        window.__smoke.rearview ||= {
          catalogThreads: [{ id: 't-rv-1', title: '回顾会话', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          status: { count: 1492, lastMilestone: 1000, nextMilestone: 5000, pendingAck: true },
          stats: { total: 1492, ok: 1200, fail: 200, unknown: 92, averageChain: 3.25, byWaypoint: [{ key: 'bash', count: 120 }, { key: 'read', count: 98 }, { key: 'edit', count: 40 }] },
          entries: [
            { id: 'rv_new', at: 1700000000000, mark: 'ok', chain: [{ waypoint: 'turn', mark: '' }, { waypoint: 'bash', mark: '' }, { waypoint: 'read', mark: '' }], threadId: 't-rv-1' },
            { id: 'rv_fail', at: 1699999000000, mark: 'fail', chain: [{ waypoint: 'turn', mark: '' }, { waypoint: 'bash', mark: 'fail' }], threadId: '' },
            { id: 'rv_unknown', at: 1699998000000, mark: 'unknown', chain: [{ waypoint: 'turn', mark: '' }, { waypoint: 'tool', mark: 'unknown' }], threadId: '' }
          ],
          reads: 0, fails: false, opens: []
        }
        const rearview = window.__smoke.rearview
        if (name === 'alma.catalog') return { threads: rearview.catalogThreads, workspaces: rearview.catalogWorkspaces }
        if (name === 'alma.rearview') {
          rearview.reads += 1
          if (rearview.fails) throw new Error('烟雾测试：回顾读取失败')
          return {
            status: { ...rearview.status },
            stats: { ...rearview.stats, byWaypoint: rearview.stats.byWaypoint.map(item => ({ ...item })) },
            entries: rearview.entries.map(item => ({ ...item, chain: item.chain.map(step => ({ ...step })) }))
          }
        }
        if (name === 'alma.thread.open') {
          rearview.opens.push(input)
          return { opened: true }
        }
        ` : ''}
        ${mode === 'gallery' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        // The shape the worker hands the panel: two pages of drawable rows and a cached data URL.
        window.__smoke.gallery ||= {
          catalogThreads: [{ id: 't-gal-1', title: '图片会话', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          pages: [
            { images: [
              { id: 'gi_1', threadId: 't-gal-1', threadTitle: '图片会话', mediaType: 'image/png', filename: 'a.png', width: 640, height: 480, createdAt: 1700000000000, image: '/api/gallery/cache/a.png' },
              { id: 'gi_2', threadId: '', threadTitle: '', mediaType: 'image/jpeg', filename: 'b.jpg', width: 1024, height: 768, createdAt: 1699999000000, image: '/api/gallery/cache/b.jpg' }
            ], total: 3, hasMore: true },
            { images: [
              { id: 'gi_3', threadId: 't-gal-1', threadTitle: '图片会话', mediaType: 'image/png', filename: 'c.png', width: 320, height: 240, createdAt: 1699998000000, image: '/api/gallery/cache/c.png' }
            ], total: 3, hasMore: false }
          ],
          reads: [], fails: false, opens: []
        }
        const gallery = window.__smoke.gallery
        if (name === 'alma.catalog') return { threads: gallery.catalogThreads, workspaces: gallery.catalogWorkspaces }
        if (name === 'alma.gallery') {
          gallery.reads.push({ ...input })
          if (gallery.fails) { gallery.fails = false; throw new Error('烟雾测试：图片库读取失败') }
          const page = Number(input?.offset) >= 2 ? gallery.pages[1] : gallery.pages[0]
          return { images: page.images.map(image => ({ ...image })), total: page.total, hasMore: page.hasMore, offset: Number(input?.offset) || 0 }
        }
        if (name === 'alma.attachment.image') return { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }
        if (name === 'alma.thread.open') {
          gallery.opens.push(input)
          return { opened: true }
        }
        ` : ''}
        ${mode === 'traces' ? `
        if (name === 'alma.models') return []
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.traces ||= {
          catalogThreads: [{ id: 't-trace-1', title: '追踪会话', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }],
          catalogWorkspaces: [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }],
          // The shape the worker hands the panel: newest first, already bounded and formatted.
          items: [
            { id: 'op_new', messageId: 'm-new', model: 'p:m1', status: 'completed', endReason: 'stop', steps: 3, durationMs: 125000, inputTokens: 12000, outputTokens: 800, cachedTokens: 3000, totalTokens: 12800, contextTokens: 64000, error: '', startedAt: 1700000000000, endedAt: 1700000125000 },
            { id: 'op_old', messageId: 'm-old', model: 'p:m1', status: 'failed', endReason: 'error', steps: 1, durationMs: 4200, inputTokens: 900, outputTokens: 100, cachedTokens: 0, totalTokens: 1000, contextTokens: 64000, error: '模型调用失败', startedAt: 1699990000000, endedAt: 1699990004200 }
          ],
          stepItems: [
            { seq: 1, type: 'tool', finishReason: 'tool_calls', durationMs: 1200, inputTokens: 1000, outputTokens: 50, cachedTokens: 0, totalTokens: 1050, toolCalls: 2, tools: ['Bash', 'Read'], preview: '' },
            { seq: 2, type: 'text', finishReason: 'stop', durationMs: 800, inputTokens: 500, outputTokens: 200, cachedTokens: 100, totalTokens: 700, toolCalls: 0, tools: [], preview: '总结完成' }
          ],
          listReads: 0, stepReads: 0, listFails: false, stepFails: false, lastSteps: []
        }
        const traces = window.__smoke.traces
        if (name === 'alma.catalog') return { threads: traces.catalogThreads, workspaces: traces.catalogWorkspaces }
        if (name === 'alma.history') {
          const id = input?.threadId
          const thread = traces.catalogThreads.find(item => item.id === id) || traces.catalogThreads[0]
          return { thread: thread, before: null, messages: [{ id: id + '--u1', role: 'user', at: 1, parts: [{ kind: 'text', text: 'hello' }] }] }
        }
        if (name === 'alma.thread.traces') {
          traces.listReads += 1
          if (traces.listFails) throw new Error('烟雾测试：追踪读取失败')
          return { traces: traces.items.slice() }
        }
        if (name === 'alma.trace.steps') {
          traces.stepReads += 1
          traces.lastSteps.push(input?.traceId)
          if (traces.stepFails) throw new Error('烟雾测试：步骤读取失败')
          return { steps: traces.stepItems.slice() }
        }
        ` : ''}
        ${mode === 'orchestration' || mode === 'routines' ? `
        if (name === 'alma.models') return [{ key: 'p:m1', name: '模型一', provider: 'p' }]
        if (name === 'alma.status') return { busy: false, state: 'idle' }
        window.__smoke.orchestration ||= {
          threadId: 'personal',
          budget: { spentUsd: 0.5, budgetUsd: 5, over: false },
          running: 1,
          pendingApprovals: 1,
          approvals: [{ id: 'a1', runId: 'r1', threadId: 't1', category: 'web', action: 'fetch', summary: '打开 example.com', createdAt: 1700000100000 }],
          runs: [
            { id: 'r1', kind: 'dispatch', status: 'running', title: '写文档', startedAt: 1700000000000, completedAt: null, threadId: 't1', costUsd: 0.02, steps: 2, error: '', lastStep: '整理章节', summary: '' },
            { id: 'r2', kind: 'routine', status: 'done', title: '每日摘要', startedAt: 1699990000000, completedAt: 1699990600000, threadId: 't2', costUsd: 0.03, steps: 4, error: '', lastStep: '', summary: '完成' }
          ],
          today: {
            date: '2026-12-03',
            days: 7,
            running: 0,
            attention: [
              { id: 'ta1', kind: 'routine', title: '夜间摘要', status: 'failed', at: 1700000200000, threadId: 'ta-t1', failure: 'overloaded', retries: 3, summary: '模型过载，稍后重试' }
            ],
            items: [
              { id: 'ti1', kind: 'dispatch', title: '整理邮件', status: 'done', at: 1700000100000, threadId: 'ti-t1', failure: '', retries: 0, summary: '完成 12 封' }
            ],
            quiet: [
              { id: 'tq1', kind: 'routine', title: '巡检', status: 'done', at: 1700000000000, threadId: 'tq-t1', failure: '', retries: 0, summary: 'Nothing to report' }
            ]
          }
        }
        // An empty orchestration read is what a first paint or a failed read looks like; the 总览
        // strip must draw every tile as — rather than claim a zero it does not know.
        if (name === 'alma.orchestration') return window.__smoke.orchestrationEmpty ? null : window.__smoke.orchestration
        // The three 总览 counters are their own read. Each source can be failed independently through
        // 'overviewFails', so the tiles can prove a failed source reads — and still navigates.
        window.__smoke.overview ||= {
          loops: { known: true, count: 2 },
          subagents: { known: true, running: 2, tasks: [
            { id: 'task-1', description: '整理发布清单', status: 'running', model: 'p:m1', type: 'subagent', runMinutes: 12 },
            { id: 'task-2', description: '审查文档', status: 'running', model: 'p:m1', type: 'subagent', runMinutes: 3 }
          ] },
          mcp: { known: true, connected: 1, configured: 2 }
        }
        window.__smoke.overviewFails ||= {}
        window.__smoke.overviewReads ||= 0
        if (name === 'alma.overview') {
          window.__smoke.overviewReads += 1
          if (window.__smoke.overviewThrows) {
            window.__smoke.overviewThrows = false
            throw new Error('烟雾测试：总览读取失败')
          }
          const overview = window.__smoke.overview
          const fails = window.__smoke.overviewFails
          return {
            loops: fails.loops ? { known: false } : { ...overview.loops },
            subagents: fails.subagents ? { known: false } : { ...overview.subagents, tasks: overview.subagents.tasks.map(task => ({ ...task })) },
            mcp: fails.mcp ? { known: false } : { ...overview.mcp }
          }
        }
        // The 循环 and MCP tiles end 编排 and open those dialogs, so this mode answers their reads too.
        if (name === 'alma.loops') return { loops: [
          { threadId: 't-loop-1', title: '发布检查', prompt: '检查构建并汇报', intervalMs: 1800000, interval: '30m', iterations: 3, startedAt: 1700000000000, lastFiredAt: 1700001800000, nextAt: 1700003600000 },
          { threadId: 't-loop-2', title: '每日总结', prompt: '汇总今天的消息', intervalMs: 86400000, interval: '1d', iterations: 1, startedAt: 1700000000000, lastFiredAt: null, nextAt: 1700086400000 }
        ] }
        if (name === 'alma.mcp.servers') return {
          servers: [
            { id: 'computer-use', name: 'computer-use', transport: 'stdio', connected: true, status: 'connected', tools: 1, resources: 0, error: '', updatedAt: 1700000000000 },
            { id: 'remote-search', name: 'remote-search', transport: 'http', connected: false, status: 'disconnected', tools: 0, resources: 0, error: '', updatedAt: null }
          ],
          tools: [{ server: 'computer-use', name: 'screenshot', description: '截取当前屏幕' }],
          resources: []
        }
        // The 查看 row opens the existing task inspector; a running task hides 继续任务.
        if (name === 'alma.agents.task') return {
          task: {
            id: input?.taskId, description: input?.taskId === 'task-2' ? '审查文档' : '整理发布清单',
            prompt: '第一行\\n第二行', type: 'subagent', model: 'p:m1', status: 'running', result: '',
            createdAt: 1700000000000, updatedAt: 1700003600000
          },
          messages: [],
          truncated: false
        }
        // The 总览 strip reads each section's own state, so this mode answers those reads too. The
        // numbers here are the ones the orchestration dialog's tests already assert.
        window.__smoke.swarms ||= {
          online: true,
          agents: ['claude'],
          swarms: [
            { id: 's1', title: '发布 0.60.0', done: false, updatedAt: '2026-12-03T09:00:00Z', counts: { members: 2, workers: 1, working: 1, waiting: 0, blocked: 2, starting: 0, stopped: 0, done: 0 } }
          ]
        }
        if (name === 'alma.swarms') return window.__smoke.swarms
        window.__smoke.boards ||= [
          { id: 'b1', name: '发布看板', parallel: 5, follow: false, agent: 'claude', workspace: 'w1', updatedAt: '2026-12-03T09:00:00Z', counts: { todo: 2, doing: 1, review: 0, done: 3, needsYou: 2 } }
        ]
        if (name === 'alma.boards') return { boards: window.__smoke.boards }
        if (name === 'alma.herdr.workspaces') return { workspaces: [
          { id: 'hc:w1', label: 'Alma-work', folder: '/tmp/alma-work', chats: [
            { paneId: 'p1', tab: '修复登录', agent: 'claude', status: 'working', title: '修复登录', cwd: '/tmp/alma-work', followed: false },
            { paneId: 'p2', tab: '写文档', agent: 'claude', status: 'idle', title: '写文档', cwd: '/tmp/alma-work', followed: false }
          ] }
        ] }
        if (name === 'alma.herdr.followTargets') return { threads: [{ threadId: 'personal', title: 'Smoke 助手', kind: 'main' }] }
        // Sleeping panes, and the one wake write: it records what was sent, removes the pane and
        // answers {woken:true}. A wakeFail flag makes the next wake fail once, with Alma's message.
        window.__smoke.herdrSleeping ||= { panes: [
          { paneId: 'p1', agent: 'claude', title: '修复登录', cwd: '/tmp/alma-work', sleptAt: 1796018391482 },
          { paneId: 'p2', agent: 'codex', title: '写文档', cwd: '/tmp/alma-work/skate', sleptAt: null }
        ] }
        window.__smoke.herdrWakes ||= []
        if (name === 'alma.herdr.sleeping') return { panes: window.__smoke.herdrSleeping.panes.slice() }
        if (name === 'alma.herdr.wake') {
          window.__smoke.herdrWakes.push(input)
          if (window.__smoke.herdrWakeFail) {
            window.__smoke.herdrWakeFail = false
            throw new Error('烟雾测试：唤醒失败')
          }
          window.__smoke.herdrSleeping.panes = window.__smoke.herdrSleeping.panes.filter(pane => pane.paneId !== input?.paneId)
          return { woken: true }
        }
        // Alma's heartbeat: the last read, and the writes the panel posts (with a fail flag that
        // throws once so the refused-save path is exercised).
        window.__smoke.heartbeat ||= {
          running: true, lastAt: 1796268011128, enabled: false,
          intervalMinutes: 30, activeHoursStart: 8, activeHoursEnd: 23,
          patrol: { enabled: true, cooldownMinutes: 30, quietMinutes: 5, maxGroupsPerTick: 3 }
        }
        window.__smoke.heartbeatWrites ||= []
        if (name === 'alma.heartbeat') return window.__smoke.heartbeat
        if (name === 'alma.heartbeat.set') {
          window.__smoke.heartbeatWrites.push(input)
          if (window.__smoke.heartbeatFail) {
            window.__smoke.heartbeatFail = false
            throw new Error('烟雾测试：保存心跳失败')
          }
          for (const key of ['enabled', 'intervalMinutes', 'activeHoursStart', 'activeHoursEnd']) {
            if (input?.[key] !== undefined) window.__smoke.heartbeat[key] = input[key]
          }
          return window.__smoke.heartbeat
        }
        window.__smoke.routines ||= [
          { id: 'j1', name: '每日摘要', schedule: '0 9 * * *', scheduleType: 'cron', executionMode: 'agent', enabled: true, nextRunAt: 1800000000000, lastRunAt: 1700000000000, lastResult: '[Delivery Success]', runCount: 5, prompt: '总结今天的消息' },
          { id: 'j2', name: '周报', schedule: '0 18 * * 5', scheduleType: 'cron', executionMode: 'main', enabled: false, nextRunAt: null, lastRunAt: null, lastResult: '', runCount: 0, prompt: '' }
        ]
        // The routine writes: what the panel sent, and a switch that makes one fail on purpose.
        window.__smoke.routineWrites ||= { creates: [], updates: [], deletes: [], fail: '', seq: 2 }
        if (name === 'alma.routines') return { jobs: window.__smoke.routines }
        if (name === 'alma.routine.toggle') {
          const job = window.__smoke.routines.find(item => item.id === input?.id)
          if (job) job.enabled = input?.enabled
          return job
        }
        if (name === 'alma.routine.run') return { ok: true }
        if (name === 'alma.routine.runs') return [
          { id: 'run2', startedAt: 1700000000000, completedAt: 1700000060000, result: '', error: '[Delivery Success]', threadId: 't2' },
          { id: 'run1', startedAt: 1699990000000, completedAt: 1699990060000, result: 'done', error: '', threadId: 't1' }
        ]
        if (name === 'alma.routine.create') {
          const write = window.__smoke.routineWrites
          write.creates.push(input)
          if (write.fail === 'create') throw new Error('烟雾测试：新建例程失败')
          const job = { id: 'j' + (write.seq += 1), name: input?.name, schedule: input?.schedule, scheduleType: input?.scheduleType, executionMode: 'isolated', enabled: input?.enabled !== false, nextRunAt: null, lastRunAt: null, lastResult: '', runCount: 0, prompt: input?.prompt || '' }
          window.__smoke.routines.push(job)
          return job
        }
        if (name === 'alma.routine.update') {
          const write = window.__smoke.routineWrites
          write.updates.push(input)
          if (write.fail === 'update') throw new Error('烟雾测试：保存例程失败')
          const job = window.__smoke.routines.find(item => item.id === input?.id)
          if (!job) throw new Error('例行任务不存在或已被删除')
          for (const key of ['name', 'scheduleType', 'schedule', 'enabled']) if (input?.[key] !== undefined) job[key] = input[key]
          if (input?.prompt !== undefined) job.prompt = input.prompt
          return job
        }
        if (name === 'alma.routine.delete') {
          const write = window.__smoke.routineWrites
          write.deletes.push(input)
          if (write.fail === 'delete') throw new Error('烟雾测试：删除例程失败')
          window.__smoke.routines = window.__smoke.routines.filter(item => item.id !== input?.id)
          return { id: input?.id }
        }
        if (name === 'alma.personal.dispatch') {
          const run = { id: 'r' + Date.now(), kind: 'dispatch', status: 'running', title: input?.title || (input?.task || '').slice(0, 60), startedAt: Date.now(), completedAt: null, threadId: 'personal', costUsd: 0, steps: 0, error: '', lastStep: '', summary: '' }
          window.__smoke.orchestration.runs.unshift(run)
          window.__smoke.orchestration.running += 1
          return run
        }
        if (name === 'alma.personal.stop') {
          const run = window.__smoke.orchestration.runs.find(item => item.id === input?.runId)
          if (run) { run.status = 'stopped'; run.completedAt = Date.now() }
          window.__smoke.orchestration.running = Math.max(0, window.__smoke.orchestration.running - 1)
          return { stopped: true }
        }
        if (name === 'alma.personal.steer') return { ok: true }
        if (name === 'alma.personal.decide') {
          window.__smoke.orchestration.approvals = window.__smoke.orchestration.approvals.filter(item => item.id !== input?.id)
          window.__smoke.orchestration.pendingApprovals = window.__smoke.orchestration.approvals.length
          return { ok: true }
        }
        // 项目任务: one create and one send per task, with fail/hold switches so the smoke can drive an
        // ambiguous create, an unknown send and a second press that must not create again. A created
        // thread comes back in the worker's mapped shape.
        window.__smoke.projectCreates ||= []
        window.__smoke.projectSends ||= []
        window.__smoke.projectThreads ||= []
        if (name === 'alma.thread.create') {
          window.__smoke.projectCreates.push(input)
          if (window.__smoke.projectCreateFail) {
            window.__smoke.projectCreateFail = false
            throw new Error('烟雾测试：创建会话失败')
          }
          const thread = {
            id: 'pt' + (window.__smoke.projectThreads.length + 1), title: input?.title || '新会话',
            // The check can force Alma to answer with a workspace other than the one it was asked for.
            workspaceId: window.__smoke.projectCreateWorkspace || input?.workspaceId || '',
            busy: false, updatedAt: Date.now(), model: input?.model || null,
            favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null
          }
          window.__smoke.projectThreads.push(thread)
          return thread
        }
        if (name === 'alma.send') {
          window.__smoke.projectSends.push(input)
          if (window.__smoke.projectSendHold) await new Promise(resolve => { window.__smoke.releaseProjectSend = resolve })
          if (window.__smoke.projectSendFail) {
            window.__smoke.projectSendFail = false
            throw new Error('烟雾测试：发送失败')
          }
          const accepted = window.__smoke.projectSendModel !== undefined ? window.__smoke.projectSendModel : (input?.model || null)
          return { model: accepted, steered: false }
        }
        // Opening a created conversation is normal navigation: the history read answers with the
        // thread so the header can settle without contacting Alma.
        if (name === 'alma.history') {
          const id = input?.threadId
          const thread = window.__smoke.projectThreads.find(item => item.id === id)
          return { thread: thread || { id, title: '新会话', workspaceId: '', busy: false, updatedAt: 0, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }, before: null, messages: [] }
        }
        if (name === 'alma.thread.open') return { opened: true }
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
      const mode = ['panel', 'editor', 'none', 'messages', 'catalog', 'attachments', 'composer080', 'remember', 'project', 'plan', 'skills', 'context', 'usage', 'activity', 'prompts', 'orchestration', 'routines', 'swarms', 'boards', 'memories', 'herdr', 'trash', 'loops', 'mcp', 'providers', 'connections', 'extensions', 'vitals', 'rearview', 'gallery', 'traces', 'pending-error'].includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'panel'
      const html = await readFile(join(srcDir, 'chat.html'), 'utf8')
      // `restore=1` seeds the stored view and draft that a restarted frame would load, without
      // hard-coding the storage keys here: they are read from the panel source like Chat itself does.
      let seed = null
      if (url.searchParams.get('restore') === '1') {
        const source = await readFile(join(srcDir, 'chat.mjs'), 'utf8')
        const viewKey = /const viewKey = '([^']+)'/.exec(source)?.[1]
        const draftPrefix = /const draftPrefix = '([^']+)'/.exec(source)?.[1]
        if (viewKey && draftPrefix) seed = {
          [viewKey]: { project: 'w1', selected: 't-restored' },
          [draftPrefix + 'thread:t-restored']: { text: 'unsent restored draft' }
        }
      }
      // `seen=<key>` seeds the dispatch results a restarted frame already read, the way a real
      // restart keeps them: the key is read from the panel source, never hard-coded here.
      const seenSeed = url.searchParams.get('seen')
      if (seenSeed) {
        const source = await readFile(join(srcDir, 'chat.mjs'), 'utf8')
        const seenKey = /const seenKey = '([^']+)'/.exec(source)?.[1]
        if (seenKey) seed = { ...(seed || {}), [seenKey]: [seenSeed] }
      }
      // The real panel is served with the frame shell in <head>; the shim plays that role here.
      const body = html.replace('</head>', `<script>${shim(mode, { seed, historyHold: url.searchParams.get('holdHistory') === '1', planEmpty: url.searchParams.get('planEmpty') === '1', planError: url.searchParams.get('planError') === '1', emptyOrchestration: url.searchParams.get('emptyOrchestration') === '1' })}</script>\n</head>`)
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
  remember: 'remembering a pending command with two-click confirmation and no implicit approval',
  attachments: 'attachments with a history-bearing worker shim',
  project: 'project card, run configuration and agent list with a worker shim',
  plan: 'task graph writes: claim, submit, review, blocked, resolve, reset and archive with a worker shim',
  skills: 'skill library with a worker shim',
  context: 'context usage meter and manual compaction with a worker shim',
  usage: 'usage totals, period switch and daily columns with a worker shim',
  prompts: 'prompt library with a worker shim',
  orchestration: 'background runs, dispatch, stop and approvals with a worker shim',
  projectTask: 'a project task creating and starting a conversation in an explicitly chosen project',
  routines: 'scheduled routines, two-click run, history and open-thread with a worker shim',
  swarms: 'herdr status and the swarm roster with a worker shim',
  swarmDetail: 'one swarm expanding to its members and recent board messages with a worker shim',
  swarmPost: 'a two-click swarm post with preview, exact body, append and a kept draft with a worker shim',
  boards: 'boards, per-column cards, a card screen, move, two-click run, 加卡片, 发送 and a two-click delete with a worker shim',
  memories: 'read-only memory list, paging and semantic search with a worker shim',
  herdr: 'herdr workspaces, chats, a pane screen, its composer, answer form, follow and two-click close with a worker shim',
  mcp: 'MCP servers: two rows with badges, transport and counters, cached 工具 and 资源 expansions, text and binary 读取, and a failed read with retry',
  rearview: 'rearview: three rows with badges, chips and a thread title, 打开 opens it once, and a failed read retries',
  gallery: 'gallery: two tiles with thumbnails, a paged 加载更多, 打开会话 and a failed page with retry',
  traces: 'per-turn traces: both turns, step expansion, a failed read with retry and a failed step read with retry'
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
// The directory mirrors Alma's own project list: a formal project is always drawn, while an
// archived workspace or an empty hidden/session shell is not. "其他项目" appears only when a hidden
// workspace actually holds a thread, and a search narrows both lists the same way.
async function checkWorktrees() {
  const page = await browser.newPage({ viewport: { width: 390, height: 730 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=panel`)
    await page.evaluate(() => window.__smoke.pushCatalog())
    await page.click('#show-explorer')
    await page.click('#choose-tree')
    await page.waitForSelector('#trees-apply:enabled')
    await page.selectOption('#trees-mode', 'create')
    if (!await page.isDisabled('#trees-apply')) throw Error('empty creation allowed')
    await page.fill('#trees-name', 'fix-example')
    if (await page.isDisabled('#trees-apply')) throw Error('unable to create')
    await page.selectOption('#trees-mode', 'terminal')
    await page.click('#trees-apply')
    await page.waitForSelector('#trees-dialog', { state: 'hidden' })
    await page.click('#choose-tree')
    await page.click('#trees-apply')
    await page.waitForFunction(() => document.querySelector('#project-name').textContent.includes('Demo · main'))
    const calls = await page.evaluate(() => window.__smoke.calls)
    const selections = calls.filter(c => c[1] === 'alma.trees.use')
    if (selections.length !== 1 || selections[0][2].createName || selections[0][2].id !== 'wt' ||
        !calls.some(c => c[1] === 'alma.trees.focus') || calls.some(c => c[1] === 'alma.send' || c[1] === 'alma.thread.create')) throw Error('unexpected tree request')
    if (errors.length) throw Error(errors.join(' | '))
    assert.equal(await page.locator('#work-acp').count(), 0)
    await page.fill('#draft', '未发送的内容')
    assert.equal(await page.textContent('#work-branch span'), 'main')
    await page.click('#work-terminal')
    await page.waitForSelector('#trees-apply:enabled')
    assert.equal(await page.inputValue('#trees-mode'), 'terminal')
    await page.click('#trees-cancel')
    assert.equal(await page.inputValue('#draft'), '未发送的内容')
    console.log('ok    worktree selector, terminal focus and empty draft isolation')
    console.log('ok    internal ACP button removed and direct terminal preserves draft')
  } catch (err) { failed = true; console.error('FAIL  worktrees', err.message) }
  finally { await page.close() }
}

async function checkNavigation() {
  const label = 'project directory'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`${origin}/chat.html?mode=panel`, { waitUntil: 'load' })
    const thread = (id, title, workspaceId, updatedAt) => ({
      id, title, workspaceId, busy: false, updatedAt, model: null,
      favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null
    })
    const threads = [
      thread('t-live', 'Live chat', 'w1', 3),
      thread('t-extra', 'Extra chat', 'w-extra', 2)
    ]
    const workspaces = [
      { id: 'w1', name: 'Live project', path: '/tmp/live', default: true, extra: false },
      { id: 'w-empty', name: 'Empty live project', path: '/tmp/empty', default: false, extra: false },
      // A session shell with no thread is an empty extra: it must not draw a project row.
      { id: 'w-session', name: 'Session shell', path: '/tmp/session', default: false, extra: true },
      // An archived workspace is not part of the directory; the worker drops it and its threads.
      { id: 'w-archived', name: 'Archived project', path: '/tmp/archived', default: false, extra: true, archivedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'w-extra', name: 'Extra project', path: '/tmp/extra', default: false, extra: true }
    ]
    await page.evaluate(([threads, workspaces]) => window.__smoke.pushCatalog(threads, workspaces), [threads, workspaces])
    const drawn = await page.waitForFunction(() => document.querySelectorAll('#threads > .project-group').length === 2, null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!drawn) {
      failed = true
      console.error(`FAIL  ${label}: the formal projects did not render`)
      return
    }
    const formal = await page.evaluate(() => [...document.querySelectorAll('#threads > .project-group')]
      .map(group => group.querySelector('.project-name')?.textContent))
    if (formal.join('|') !== 'Live project|Empty live project') {
      failed = true
      console.error(`FAIL  ${label}: unexpected formal projects ${JSON.stringify(formal)}`)
      return
    }
    const names = await page.evaluate(() => [...document.querySelectorAll('#threads .project-name')].map(node => node.textContent))
    if (names.includes('Session shell') || names.includes('Archived project')) {
      failed = true
      console.error(`FAIL  ${label}: an empty or archived workspace was drawn ${JSON.stringify(names)}`)
      return
    }
    const extra = await page.evaluate(() => {
      const box = document.querySelector('#threads > .extra-projects')
      if (!box) return null
      return {
        summary: box.querySelector('summary')?.textContent,
        groups: [...box.querySelectorAll('.project-name')].map(node => node.textContent)
      }
    })
    if (!extra || !extra.summary.includes('其他项目') || extra.groups.join('|') !== 'Extra project') {
      failed = true
      console.error(`FAIL  ${label}: unexpected 其他项目 ${JSON.stringify(extra)}`)
      return
    }
    // Search: only matching threads survive, so a query for the formal thread removes 其他项目
    // entirely, and a query for the extra thread leaves only that extra group.
    // At this width the sidebar is off-canvas: open it before typing into its search box.
    await page.click('#show-explorer')
    await page.fill('#thread-search', 'Live chat')
    const searchedLive = await page.waitForFunction(() => {
      const box = document.querySelector('#threads > .extra-projects')
      const names = [...document.querySelectorAll('#threads .project-name')].map(node => node.textContent)
      return !box && names.join('|') === 'Live project' ? names : null
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!searchedLive) {
      failed = true
      console.error(`FAIL  ${label}: search for a formal thread did not drop 其他项目`)
      return
    }
    await page.fill('#thread-search', 'Extra chat')
    const searchedExtra = await page.waitForFunction(() => {
      const box = document.querySelector('#threads > .extra-projects')
      const names = [...document.querySelectorAll('#threads .project-name')].map(node => node.textContent)
      return box && names.join('|') === 'Extra project' ? names : null
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!searchedExtra) {
      failed = true
      console.error(`FAIL  ${label}: search for an extra thread did not draw only 其他项目`)
      return
    }
    console.log(`ok    ${label}: formal projects always draw, empty session/archived shells do not, and 其他项目 follows the search`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// A selection can point at a thread Alma has archived since (a restored view is the usual case).
// When a catalog without that thread lands, the panel must forget it exactly as it forgets a
// deleted thread: new-chat view, no navigation row, the unsent draft kept, and no history re-read.
// The second page covers the startup race: the catalog arrives while the restored thread's own
// history read is still in flight, so that read must not redraw the vanished conversation.
async function checkCatalogSelection() {
  const label = 'vanished selection'
  const errors = []
  const run = async (page, body) => {
    page.on('pageerror', error => errors.push(error.message))
    try { await body() } catch (error) { failed = true; console.error(`FAIL  ${label}: ${error.message}`) }
  }
  const workspaces = [{ id: 'w1', name: 'Live project', path: '/tmp/live', default: true, extra: false }]
  const thread = (id, title) => ({
    id, title, workspaceId: 'w1', busy: false, updatedAt: 9, model: null,
    favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null
  })
  const page1 = await browser.newPage({ viewport: { width: 420, height: 760 } })
  await run(page1, async () => {
    const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
    const historyReads = (id) => page1.evaluate(needle => (window.__smoke.historyRequests || []).filter(item => item === needle).length, id)
    await page1.goto(`${origin}/chat.html?mode=catalog`, { waitUntil: 'load' })
    // Shown: a first catalog lists the thread, and opening it draws its history.
    await page1.evaluate(([threads, spaces]) => window.__smoke.pushCatalog(threads, spaces), [[thread('t-open', 'Opened chat')], workspaces])
    await page1.click('#show-explorer')
    await page1.click('.project-row')
    await page1.click('.project-threads .nav-item')
    const drawn = await page1.waitForFunction(() => document.querySelectorAll('.message').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!drawn) return fail('the selected thread did not render its history')
    await page1.fill('#draft', 'unsent dispatch')
    const persisted = await page1.waitForFunction(() => [...window.__smoke.storage.values()]
      .some(value => value && value.text === 'unsent dispatch'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!persisted) return fail('the draft never reached plugin storage')
    const before = await historyReads('t-open')
    // Gone: a catalog without that thread is the directory Alma now has.
    await page1.evaluate(spaces => window.__smoke.pushCatalog([], spaces), workspaces)
    const cleared = await page1.waitForFunction(() => document.querySelector('#title')?.textContent === '新对话'
      && document.querySelector('.empty h2')?.textContent === '开始新对话', null, { timeout: 5000 }).then(() => true, () => false)
    if (!cleared) return fail('the vanished thread did not clear the chat view')
    const kept = await page1.evaluate(() => document.querySelector('#draft')?.value)
    if (kept !== 'unsent dispatch') return fail(`the unsent draft was ${JSON.stringify(kept)}`)
    const rowGone = await page1.evaluate(() => ![...document.querySelectorAll('#threads .nav-item')]
      .some(node => node.textContent.includes('Opened chat')))
    if (!rowGone) return fail('the vanished thread stayed in the navigation')
    const feedback = await page1.evaluate(() => document.querySelector('#feedback')?.textContent || '')
    if (!feedback.includes('在 Alma 中已不可见')) return fail(`the feedback claims ${JSON.stringify(feedback)}`)
    await page1.waitForTimeout(300)
    const after = await historyReads('t-open')
    if (after !== before) return fail(`the vanished thread's history was re-read (${before} -> ${after})`)
  })
  await page1.close()

  const page2 = await browser.newPage({ viewport: { width: 420, height: 760 } })
  await run(page2, async () => {
    const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
    // Restored: initialize loads the view and sends the thread's history, held open by the shim.
    await page2.goto(`${origin}/chat.html?mode=catalog&restore=1&holdHistory=1`, { waitUntil: 'load' })
    const inFlight = await page2.waitForFunction(() => (window.__smoke.historyRequests || []).includes('t-restored'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!inFlight) return fail('the restored selection did not ask for its history at startup')
    // The directory lands first and drops the restored thread; the held read then resolves.
    await page2.evaluate(spaces => window.__smoke.pushCatalog([], spaces), workspaces)
    const cleared = await page2.waitForFunction(() => document.querySelector('#title')?.textContent === '新对话'
      && document.querySelector('.empty h2')?.textContent === '开始新对话', null, { timeout: 5000 }).then(() => true, () => false)
    if (!cleared) return fail('the startup catalog did not clear the restored thread')
    await page2.evaluate(() => window.__smoke.releaseHistory?.())
    await page2.waitForTimeout(300)
    if (await page2.locator('.message').count()) return fail('the in-flight history redrew the vanished thread')
    if ((await page2.textContent('#title')) !== '新对话') return fail('the in-flight history changed the header')
    const kept = await page2.evaluate(() => document.querySelector('#draft')?.value)
    if (kept !== 'unsent restored draft') return fail(`the restored draft was ${JSON.stringify(kept)}`)
    const reads = await page2.evaluate(() => (window.__smoke.historyRequests || []).filter(item => item === 't-restored').length)
    if (reads !== 1) return fail(`the vanished thread's history was read ${reads} times`)
    console.log(`ok    ${label}: a shown selection that leaves the catalog returns to a new chat, keeps its draft and is not re-read, even when its startup read was still in flight`)
  })
  await page2.close()

  // A message search can name a thread from a workspace Alma keeps out of the catalog (an archived
  // one). Opening it is legitimate, so the next directory push — which cannot list it — must keep
  // the conversation on screen and must not claim it became invisible.
  const page3 = await browser.newPage({ viewport: { width: 420, height: 760 } })
  await run(page3, async () => {
    const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
    await page3.goto(`${origin}/chat.html?mode=catalog`, { waitUntil: 'load' })
    // The directory holds only another thread; the search shim's hit (t-smoke) is not in it.
    await page3.evaluate(([threads, spaces]) => window.__smoke.pushCatalog(threads, spaces), [[thread('t-other', 'Listed chat')], workspaces])
    await page3.click('#show-explorer')
    await page3.fill('#thread-search', 'found')
    const hit = await page3.waitForSelector('.search-hit', { timeout: 5000 }).then(() => true, () => false)
    if (!hit) return fail('the search hit for a thread outside the directory did not render')
    await page3.click('.search-hit')
    const shown = await page3.waitForFunction(() => document.querySelector('#title')?.textContent === 'Opened chat'
      && document.querySelectorAll('.message').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!shown) return fail('the unlisted search hit did not open its history')
    // The same directory pushes again without it: the selection came from search, not the directory,
    // so it stays.
    await page3.evaluate(spaces => window.__smoke.pushCatalog([], spaces), workspaces)
    await page3.waitForTimeout(300)
    const title = await page3.textContent('#title')
    if (title !== 'Opened chat') return fail(`the unlisted search thread was cleared (title ${JSON.stringify(title)})`)
    const messages = await page3.locator('.message').count()
    if (messages !== 2) return fail(`the unlisted search thread lost its history (${messages} messages)`)
    const feedback = await page3.evaluate(() => document.querySelector('#feedback')?.textContent || '')
    if (feedback.includes('在 Alma 中已不可见')) return fail(`the catalog push claimed ${JSON.stringify(feedback)}`)
    const reads = await page3.evaluate(() => (window.__smoke.historyRequests || []).filter(item => item === 't-smoke').length)
    if (reads !== 1) return fail(`the unlisted search thread's history was read ${reads} times`)
  })
  await page3.close()
  console.log(`ok    ${label}: an unlisted search selection survives a catalog push without clearing, feedback or re-reading its history`)
  if (errors.length) {
    failed = true
    console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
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
    // Even without a rememberable command, the always button and the note must say it is session-only.
    const alwaysLabel = (await page.textContent('.approval-always')).trim()
    if (alwaysLabel !== '本会话始终允许') {
      failed = true
      console.error(`FAIL  ${label}: unexpected allow-always label ${JSON.stringify(alwaysLabel)}`)
      return
    }
    const scopeNote = (await page.textContent('.approval-scope-note')) || ''
    if (!scopeNote.includes('仅当前会话') || !scopeNote.includes('仍会再次询问')) {
      failed = true
      console.error(`FAIL  ${label}: the scope note does not state the session-only limit ${JSON.stringify(scopeNote)}`)
      return
    }
    // Denying first opens an optional reason box: opening it decides nothing, and cancel leaves the
    // request exactly as it was.
    await page.click('.approval-deny')
    const denyBox = await page.waitForSelector('.approval-deny-box', { timeout: 5000 }).then(() => true, () => false)
    if (!denyBox) {
      failed = true
      console.error(`FAIL  ${label}: the deny button did not offer a reason box`)
      return
    }
    const opened = await page.evaluate(() => (window.__smoke.requests() || []).some(([name]) => name === 'alma.approval.respond'))
    if (opened) {
      failed = true
      console.error(`FAIL  ${label}: opening the deny box posted a decision`)
      return
    }
    await page.click('.approval-deny-cancel')
    const cancelled = await page.evaluate(() => ({
      box: Boolean(document.querySelector('.approval-deny-box')),
      posts: (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.respond').length
    }))
    if (cancelled.box || cancelled.posts !== 0) {
      failed = true
      console.error(`FAIL  ${label}: cancelling the deny box changed the request ${JSON.stringify(cancelled)}`)
      return
    }
    // A reason typed into the box is sent with deny_with_reason, and the card leaves.
    await page.click('.approval-deny')
    await page.fill('.approval-deny-reason', '这个命令会改动工作区')
    await page.click('.approval-deny-confirm')
    const reasoned = await page.waitForFunction(() => (window.__smoke.requests() || [])
      .some(([name, input]) => name === 'alma.approval.respond' && input?.action === 'deny_with_reason' && input?.reason === '这个命令会改动工作区'),
    null, { timeout: 5000 }).then(() => true, () => false)
    if (!reasoned) {
      failed = true
      console.error(`FAIL  ${label}: the reason was not posted with deny_with_reason`)
      return
    }
    const gone = await page.waitForFunction(() => !document.querySelector('.approval'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!gone) {
      failed = true
      console.error(`FAIL  ${label}: the settled card stayed on screen`)
      return
    }
    // The box also offers a plain deny, which posts `deny` and no reason at all.
    await page.evaluate(() => window.__smoke.pushEvent('alma.approval.list', [{
      requestId: 'tool-approval-smoke-2', threadId: 't-smoke', source: 'bash', title: 'Allow Bash Command?',
      message: 'Execute command: touch y', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning', tool: 'touch y', rememberCommand: null
    }]))
    await page.click('.approval-deny')
    await page.click('.approval-deny-actions .approval-deny')
    const plain = await page.waitForFunction(() => {
      const calls = (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.respond')
      const last = calls[calls.length - 1]
      return calls.length === 2 && last?.[1]?.requestId === 'tool-approval-smoke-2' && last?.[1]?.action === 'deny' && !('reason' in last[1])
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!plain) {
      failed = true
      console.error(`FAIL  ${label}: the plain deny inside the box did not post a bare deny`)
      return
    }
    console.log(`ok    ${label}: a pending request renders, deny opens an optional reason box without deciding, cancel writes nothing, a reason posts deny_with_reason, the box also offers a bare deny, and the always button says it is session-only`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// A failed pending-list read is visible above the composer with a retry, rather than looking like no
// request is waiting. Both channels (approvals and questions) report their own failure.
async function checkPendingErrors() {
  const label = 'pending read failures'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=pending-error`, { waitUntil: 'load' })
    const shown = await page.waitForFunction(() => {
      const approvals = document.querySelector('#approvals')?.textContent || ''
      const questions = document.querySelector('#questions')?.textContent || ''
      return approvals.includes('审批列表读取失败') && approvals.includes('Alma 连接失败') &&
        questions.includes('提问列表读取失败') && Boolean(document.querySelector('#approvals .approval-load-retry'))
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!shown) {
      fail('a failed pending read stayed invisible or offered no retry')
      return
    }
    const before = await page.evaluate(() => (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approvals').length)
    await page.click('#approvals .approval-load-retry')
    const retried = await page.waitForFunction(count => (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approvals').length > count,
      before, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) {
      fail('the retry button did not ask the worker again')
      return
    }
    console.log(`ok    ${label}: a failed approval or question read is shown with its error and a retry that asks again`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Remembering a pending command is two clicks and never approves by itself. The first click only
// reveals the exact text; the second saves the rule. "记住并允许，以后自动通过" is a separate two-click
// action and still posts no allow decision from the panel (the worker alone answers allow_once).
// Labels and the scope note must make clear that Alma's own "本会话始终允许" is thread-scoped while a
// remembered command applies across sessions.
async function checkApprovalRemember() {
  const label = labels.remember
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const requests = () => page.evaluate(() => window.__smoke.requests() || [])
  const remembers = async () => (await requests()).filter(([name]) => name === 'alma.approval.rule.remember')
  try {
    await page.goto(`${origin}/chat.html?mode=remember`, { waitUntil: 'load' })
    const shown = await page.waitForSelector('.approval .approval-remember', { timeout: 5000 }).then(() => true, () => false)
    if (!shown) return fail('a rememberable pending request did not offer the button')
    if (await page.locator('.approval-remember-allow').count() !== 1) return fail('the remember-and-allow action was not offered')
    // The native grant is session-scoped; the labels and the one-line note must say so.
    const alwaysLabel = (await page.textContent('.approval-always')).trim()
    if (alwaysLabel !== '本会话始终允许') return fail(`unexpected allow-always label ${JSON.stringify(alwaysLabel)}`)
    const alwaysTitle = await page.getAttribute('.approval-always', 'title')
    if (!/仅当前会话/.test(alwaysTitle || '')) return fail(`the allow-always title does not state its thread scope ${JSON.stringify(alwaysTitle)}`)
    const scopeNote = (await page.textContent('.approval-scope-note')) || ''
    if (!scopeNote.includes('仅当前会话') || !scopeNote.includes('跨会话')) return fail(`the scope note does not contrast the two choices ${JSON.stringify(scopeNote)}`)
    const rememberLabel = (await page.textContent('.approval-remember')).trim()
    if (rememberLabel !== '记住此命令，以后自动通过') return fail(`unexpected remember label ${JSON.stringify(rememberLabel)}`)
    const rememberAllowLabel = (await page.textContent('.approval-remember-allow')).trim()
    if (rememberAllowLabel !== '记住并允许，以后自动通过') return fail(`unexpected remember-and-allow label ${JSON.stringify(rememberAllowLabel)}`)
    // First click: show the exact command, send nothing.
    await page.click('.approval-remember')
    const armed = await page.waitForSelector('.approval-remember-command', { timeout: 5000 }).then(() => true, () => false)
    if (!armed) return fail('the first click did not reveal the command to save')
    const command = await page.textContent('.approval-remember-command')
    if (command !== '/usr/bin/touch x') return fail(`the confirmation showed ${JSON.stringify(command)}`)
    const note = await page.textContent('.approval-remember-note')
    if (!note.includes('本次请求仍需你决定')) return fail(`the confirmation note did not keep the request pending ${JSON.stringify(note)}`)
    if ((await remembers()).length) return fail('the first click already sent the remember request')
    // Second click: exactly { requestId }, no approveRequest, and no decision from the panel.
    await page.click('.approval-remember-confirm-button')
    const saved = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name]) => name === 'alma.approval.rule.remember'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!saved) return fail('the confirmation never reached the worker')
    let calls = await remembers()
    if (calls.length !== 1) return fail(`unexpected remember calls ${JSON.stringify(calls)}`)
    const [name, input] = calls[0]
    if (name !== 'alma.approval.rule.remember' || input?.requestId !== 'tool-approval-remember-1' || 'approveRequest' in input) {
      return fail(`the remember body was ${JSON.stringify(input)}`)
    }
    const kept = await page.waitForFunction(() =>
      document.querySelector('.approval') && (document.querySelector('#feedback')?.textContent || '').includes('已记住此命令；本项目以后相同命令跨会话自动通过，本次审批仍需你决定'),
    null, { timeout: 5000 }).then(() => true, () => false)
    if (!kept) return fail('remembering alone removed the approval or hid its pending state')
    if ((await requests()).some(([callName]) => callName === 'alma.approval.respond')) {
      return fail('remembering alone posted an approval decision')
    }
    // "记住并允许这一次": arm it, then confirm; the card leaves only after the worker says approved.
    await page.click('.approval-remember-allow')
    const allows = await page.waitForFunction(() => {
      const confirm = document.querySelector('.approval-remember-confirm-button')
      return confirm && confirm.textContent === '确认记住并允许这一次'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!allows) return fail('the remember-and-allow action did not ask for confirmation')
    if ((await remembers()).length !== 1) return fail('arming remember-and-allow sent a request early')
    await page.click('.approval-remember-confirm-button')
    const combined = await page.waitForFunction(() => (window.__smoke.requests() || [])
      .some(([name, input]) => name === 'alma.approval.rule.remember' && input?.approveRequest === true), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!combined) return fail('the combined confirmation never sent approveRequest')
    calls = await remembers()
    if (calls.length !== 2) return fail(`unexpected remember calls ${JSON.stringify(calls)}`)
    if (calls[1][1]?.requestId !== 'tool-approval-remember-1') return fail(`the combined body was ${JSON.stringify(calls[1][1])}`)
    const gone = await page.waitForFunction(() => !document.querySelector('.approval'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!gone) return fail('the allowed request stayed on screen')
    const feedback = await page.evaluate(() => document.querySelector('#feedback')?.textContent || '')
    if (!feedback.includes('已记住并允许这一次；本项目以后相同命令跨会话自动通过：/usr/bin/touch x')) return fail(`unexpected feedback ${JSON.stringify(feedback)}`)
    if ((await requests()).some(([callName]) => callName === 'alma.approval.respond')) {
      return fail('the panel posted an approval decision instead of the worker answering once')
    }
    console.log(`ok    ${label}: first click only reveals the exact command, confirm sends {requestId} without approving, and the separate combined action saves and allows exactly once`)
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

import assert from 'node:assert/strict'

async function checkReview(page, asked) {
  assert.equal((await asked('alma.review.get')).length, 0)
  assert.equal(await page.locator('#work-acp').count(), 0)
  await page.evaluate(() => window.__smoke.pushCatalog(
    [{ id: 't-msg', title: 'Message actions', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }],
    [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke', default: true, extra: false }]
  ))
  assert.equal((await asked('alma.thread.create')).length, 0)
  assert.equal((await asked('alma.trees.use')).length, 0)
  console.log('PASS  console is decoupled from internal ACP and preserves native review')
  await page.click('#work-review')
  await page.waitForSelector('main > #review-dialog.docked[open]')
  assert.deepEqual((await asked('alma.review.get')).at(-1)[1], { threadId: 't-msg' })
  await page.fill('#draft', '同步编辑')
  await page.locator('#review-files summary').first().click()
  await page.getByLabel('批注第 7 行', { exact: true }).click()
  await page.fill('.review-editor textarea', '切换布局仍保留')
  await page.setViewportSize({ width: 1120, height: 760 })
  await page.waitForSelector('.workspace > #review-dialog.docked[open]')
  assert.equal(await page.inputValue('.review-editor textarea'), '切换布局仍保留')
  assert.equal(await page.inputValue('#draft'), '同步编辑')
  if (process.env.ALMA_DOCK_SCREENSHOT) await page.screenshot({ path: process.env.ALMA_DOCK_SCREENSHOT })
  assert.ok(await page.locator('main').evaluate(el => el.getBoundingClientRect().right <= document.getElementById('review-dialog').getBoundingClientRect().left))
  await page.click('#review-dock')
  assert.ok(await page.locator('#review-dialog').evaluate(el => el.matches(':modal')))
  await page.getByText('丢弃', { exact: true }).click()
  await page.click('#review-close')
  await page.fill('#draft', '')
  await page.setViewportSize({ width: 420, height: 760 })
  assert.equal((await asked('alma.send')).length, 0)
  console.log('PASS  docked review, resize, modal and draft isolation')
  assert.equal(await page.locator('.message .review-link').count(), 1)
  await page.locator('.message .review-link').press('Enter')
  assert.match(await page.textContent('#review-meta'), /main.*\/tmp\/smoke/)
  assert.equal((await asked('alma.review.open')).length, 0)
  await page.getByText('确认打开 a.txt:8').click()
  await page.waitForSelector('#review-dialog', { state: 'hidden' })
  assert.deepEqual((await asked('alma.review.get')).at(-1)[1], { threadId: 't-msg', messageId: 't-msg--a2', path: 'a.txt' })
  const base = { threadId: 't-msg', workspaceId: 'w1', branch: 'main', path: 'a.txt' }
  assert.deepEqual((await asked('alma.review.open')).at(-1)[1], { ...base, kind: 'source', line: 8, staged: false })
  await page.fill('#draft', '保留草稿 ')
  await page.setViewportSize({ width: 320, height: 640 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const trigger = page.locator('.review-trigger').first()
  await trigger.click()
  assert.equal(await page.textContent('#review-meta strong'), '当前工作区')
  assert.deepEqual(await page.locator('#review-files h3').allTextContents(), ['未暂存 · 1', '已暂存 · 1'])
  await page.locator('#review-files summary').last().click()
  await page.getByText('原生 Diff', { exact: true }).click()
  assert.deepEqual((await asked('alma.review.open')).at(-1)[1], { ...base, kind: 'diff', staged: true, revision: 'index-v1' })
  assert.match(await page.textContent('#review-files'), /原生 Diff 显示整个文件/)
  assert.equal(await page.locator('#review-files img').count(), 0)
  assert.deepEqual(await page.locator('.review-row .review-link').allTextContents(), ['7', '8'])
  await page.locator('.review-row .review-link').first().click()
  assert.deepEqual((await asked('alma.review.open')).at(-1)[1], { ...base, kind: 'source', staged: true, line: 7, revision: 'index-v1' })
  await page.getByLabel('批注第 7 行', { exact: true }).click()
  await page.fill('.review-editor textarea', '请补测试')
  if (process.env.ALMA_REVIEW_SCREENSHOT) {
    await page.setViewportSize({ width: 550, height: 760 })
    await page.evaluate(() => { window.__smoke.patch = '@@ -7 +7 @@\n-return total\n+return Math.max(0, total)\n' })
    await page.click('#review-refresh')
    await page.locator('#review-files summary').first().click()
    await page.getByLabel('批注第 7 行', { exact: true }).click()
    await page.fill('.review-editor textarea', '请补一个 total 为负数的测试。')
    await page.locator('#review-dialog').screenshot({ path: process.env.ALMA_REVIEW_SCREENSHOT })
    await page.evaluate(() => { window.__smoke.patch = null })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.click('#review-refresh')
  }
  await page.getByLabel('批注第 8 行', { exact: true }).click()
  assert.equal(await page.inputValue('.review-editor textarea'), '')
  await page.click('#review-refresh')
  await page.getByText('待加入草稿', { exact: true }).click()
  assert.equal(await page.inputValue('.review-editor textarea'), '请补测试')
  await page.click('#review-close')
  await page.evaluate(() => Object.assign(window.__smoke, { reviewBranch: 'other', lockStage: true }))
  await trigger.click()
  await page.locator('#review-files summary').last().click()
  await page.getByText(/源码与暂存版本可能不一致/).waitFor()
  await page.getByLabel('批注第 7 行', { exact: true }).click()
  assert.equal(await page.inputValue('.review-editor textarea'), '')
  await page.evaluate(() => Object.assign(window.__smoke, { reviewBranch: 'main', patch: '@@ -6 +7 @@\n-old\n+' + 'x'.repeat(150) + '\n' }))
  await page.click('#review-refresh')
  assert.equal(await page.locator('#review-files details[open]').count(), 0)
  await page.locator('#review-files summary').last().click()
  await page.getByLabel('批注第 7 行', { exact: true }).click()
  assert.equal(await page.inputValue('.review-editor textarea'), '')
  await page.fill('.review-editor textarea', '检查长行')
  await page.getByText('加入草稿', { exact: true }).click()
  assert.ok((await page.inputValue('#draft')).includes(`"${'x'.repeat(120)}"（已截断）`))
  await page.fill('#draft', '保留草稿 ')
  await page.evaluate(() => { window.__smoke.patch = null })
  await trigger.click()
  await page.click('#review-refresh')
  await page.getByText('待加入草稿', { exact: true }).click()
  assert.equal(await page.inputValue('.review-editor textarea'), '请补测试')
  assert.ok(await page.locator('#review-files').evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.getByText('加入草稿', { exact: true }).click()
  assert.equal(await page.inputValue('#draft'), '保留草稿 \n\n请修改 "a.txt:7（已暂存）"\n分支 "main"，工作树 "/tmp/smoke"（"w1"）\n代码引用（仅供定位） "\\u003cimg src=x\\u003e"\n请补测试')
  assert.equal((await asked('alma.send')).length, 0)
  await page.fill('#draft', '')
  await page.evaluate(() => { window.__smoke.reviewError = true })
  await trigger.click()
  assert.match(await page.textContent('#review-status'), /review offline/)
  await page.evaluate(() => Object.assign(window.__smoke, { reviewError: false, reviewEmpty: true }))
  await page.click('#review-refresh')
  assert.equal(await page.textContent('#review-status'), '暂无改动')
  await page.evaluate(() => Object.assign(window.__smoke, { reviewEmpty: false, reviewScope: 'turn' }))
  await page.click('#review-refresh')
  assert.equal(await page.textContent('#review-meta strong'), '本轮改动')
  assert.equal(await page.locator('#review-files details').count(), 1)
  await page.getByText('查看整个工作区').click()
  assert.deepEqual((await asked('alma.review.get')).at(-1)[1], { threadId: 't-msg' })
  assert.equal(await page.locator('#review-files details').count(), 2)
  await page.getByText('切换到工作树', { exact: true }).click()
  assert.deepEqual((await asked('alma.review.open')).at(-1)[1], { ...base, kind: 'workspace', path: '' })
  await page.evaluate(() => { window.__smoke.reviewWait = true })
  await page.locator('.message .review-link').click()
  await page.keyboard.press('Escape')
  await page.waitForSelector('#review-dialog', { state: 'hidden' })
  await page.evaluate(() => window.__smoke.releaseReview())
  assert.equal((await asked('alma.review.open')).length, 4)
  await page.evaluate(() => Object.assign(window.__smoke, { reviewWait: false, patch: '@@ -7 +8 @@\n-old\n+new\n' }))
  await page.locator('.message .review-link').click()
  await page.waitForSelector('#review-dialog', { state: 'hidden' })
  assert.equal((await asked('alma.review.open')).length, 5)
  assert.deepEqual((await asked('alma.review.open')).at(-1)[1], { ...base, kind: 'source', line: 8, staged: false })
  await page.setViewportSize({ width: 420, height: 760 })
  console.log('PASS  review actions, draft, scope and stale responses')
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
    await checkReview(page, asked)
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
    // AI 标题 asks Alma to retitle the open thread; the header and the feedback take the new title.
    await page.click('#thread-actions')
    await page.click('#ai-title')
    const retitled = await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'AI 生成的标题', null, { timeout: 5000 }).then(() => true, () => false)
    if (!retitled) {
      failed = true
      console.error(`FAIL  ${label}: AI 标题 did not take Alma's title`)
      return
    }
    const retitles = await asked('alma.thread.retitle')
    if (retitles.length !== 1 || retitles[0][1]?.threadId !== 't-branch') {
      failed = true
      console.error(`FAIL  ${label}: AI 标题 posted ${JSON.stringify(retitles)}`)
      return
    }
    if ((await page.textContent('#feedback')) !== '标题已更新：AI 生成的标题') {
      failed = true
      console.error(`FAIL  ${label}: the feedback reads ${JSON.stringify(await page.textContent('#feedback'))}`)
      return
    }
    if (await page.locator('#thread-menu').isVisible()) {
      failed = true
      console.error(`FAIL  ${label}: the thread menu stayed open after AI 标题`)
      return
    }
    // Simulate an external selection change while the modal has an outstanding read.
    await page.evaluate(() => { window.__smoke.reviewWait = true })
    await page.locator('.review-trigger').first().click()
    await page.evaluate(() => {
      document.querySelector('#new-chat-quick').click()
      window.__smoke.releaseReview()
    })
    assert.equal(await page.locator('#review-dialog').isVisible(), false)
    assert.equal(await page.locator('#review-files details').count(), 0)
    assert.equal(await page.inputValue('#draft'), '')
    console.log(`ok    ${label}: version arrows switch, branch marks the new thread, regenerate targets its message once, and AI 标题 takes Alma's title`)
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

// The project dialog: the header button opens Alma's own card, the config tab edits the run
// configuration, the agent tab lists the runtime, and saving posts the merged shape.
async function checkProject() {
  const label = 'project card and settings'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  try {
    await page.goto(`${origin}/chat.html?mode=project`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }]
    ))
    // Choosing the project is what tells the header (and its button) which project it names.
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.click('#hide-explorer')
    await page.click('#project-info')
    const opened = await page.waitForFunction(() => {
      const brief = document.querySelector('#card-brief')
      return document.querySelector('#project-dialog')?.open && brief?.value === '一个烟雾测试项目'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) {
      failed = true
      console.error(`FAIL  ${label}: the card did not load into the dialog`)
      return
    }
    const askedInfo = (await asked('alma.project.info')).at(-1)?.[1]
    if (askedInfo?.workspaceId !== 'w1') {
      failed = true
      console.error(`FAIL  ${label}: alma.project.info asked for ${JSON.stringify(askedInfo)}`)
      return
    }
    const resume = await page.textContent('#card-resume')
    if (!resume.includes('dev') || !resume.includes('alma://skill/dev')) {
      failed = true
      console.error(`FAIL  ${label}: the resume entry was not drawn ${JSON.stringify(resume)}`)
      return
    }
    // A link Alma could not open is refused in the form and adds nothing.
    await page.fill('#resume-uri', 'https://example.com/x')
    await page.click('#resume-add')
    const refused = await page.waitForFunction(() => {
      const error = document.querySelector('#resume-error')
      return error && !error.hidden && error.textContent.includes('alma://kind/id')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!refused || await page.locator('.resume-row').count() !== 1) {
      failed = true
      console.error(`FAIL  ${label}: a foreign resume link was not refused`)
      return
    }
    // Saving the card posts the edited brief and the resume list exactly once.
    await page.fill('#card-brief', '改过的简介')
    await page.click('#project-save')
    const saved = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.project.card.save' && input?.brief === '改过的简介' && input?.resume?.length === 1), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!saved) {
      failed = true
      console.error(`FAIL  ${label}: the card save did not reach the worker`)
      return
    }
    // The run configuration tab shows what Alma returned, and saving sends the lists it holds.
    await page.click('#tab-config')
    const agents = await page.inputValue('#config-agents')
    const effort = await page.inputValue('#config-effort')
    const tools = await page.inputValue('#config-tools')
    if (agents !== 'Claude Code' || effort !== 'high' || tools !== 'Bash') {
      failed = true
      console.error(`FAIL  ${label}: unexpected config fields ${JSON.stringify({ agents, effort, tools })}`)
      return
    }
    await page.fill('#config-agents', 'Claude Code, Codex')
    await page.click('#project-save')
    const configSaved = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.project.config.save' && Array.isArray(input?.preferredAgents) && input.preferredAgents.length === 2 &&
      input?.restricted?.tools?.[0] === 'Bash'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!configSaved) {
      failed = true
      console.error(`FAIL  ${label}: the config save did not reach the worker`)
      return
    }
    // The agent tab reads Alma's runtime once and draws CLIs, profiles and counts.
    await page.click('#tab-agents')
    const drawn = await page.waitForFunction(() => {
      const clis = document.querySelector('#agent-clis')?.textContent || ''
      const profiles = document.querySelector('#agent-profiles')?.textContent || ''
      return clis.includes('Claude Code') && clis.includes('未安装') && profiles.includes('Reviewer')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!drawn) {
      failed = true
      console.error(`FAIL  ${label}: the agent list did not render`)
      return
    }
    if ((await asked('alma.agents')).length !== 1) {
      failed = true
      console.error(`FAIL  ${label}: the agent list was fetched more than once`)
      return
    }
    // 最近任务 draws Alma's finished tasks with their outcome, and a row's 查看 opens the same dialog.
    const recentDrawn = await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('#agent-recent .agent-row')]
      if (rows.length !== 2) return false
      const [ok, bad] = rows.map(row => ({
        text: row.textContent || '',
        badge: row.querySelector('.agent-badge')?.textContent || '',
        view: [...row.querySelectorAll('button')].some(button => button.textContent === '查看')
      }))
      return ok.badge === '成功' && ok.view && ok.text.includes('整理发布清单') && ok.text.includes('完成于')
        && bad.badge === '失败' && bad.view && bad.text.includes('商店拒绝：缺少截图')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!recentDrawn) {
      failed = true
      console.error(`FAIL  ${label}: the recent task list did not render both rows`)
      return
    }
    await page.locator('#agent-recent .agent-row', { hasText: '发布到商店' }).locator('button', { hasText: '查看' }).click()
    const recentOpen = await page.waitForFunction(() => {
      const dialog = document.querySelector('#agent-task-dialog')
      return Boolean(dialog?.open) && document.querySelector('#agent-task-title')?.textContent === 'recent-bad'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    const recentCall = (await asked('alma.agents.task')).at(-1)?.[1]
    if (!recentOpen || recentCall?.taskId !== 'recent-bad') {
      failed = true
      console.error(`FAIL  ${label}: 查看 did not open the failed task (asked ${JSON.stringify(recentCall)})`)
      return
    }
    await page.click('#agent-task-close')
    const recentClosed = await page.waitForFunction(() => !document.querySelector('#agent-task-dialog')?.open)
      .then(() => true, () => false)
    if (!recentClosed) {
      failed = true
      console.error(`FAIL  ${label}: the recent task dialog did not close`)
      return
    }
    await page.click('#close-project')
    const closed = await page.waitForFunction(() => !document.querySelector('#project-dialog')?.open, null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!closed) {
      failed = true
      console.error(`FAIL  ${label}: the dialog did not close`)
      return
    }
    console.log(`ok    ${label}: card, config and agents load, a foreign link is refused, and saves post the edited shapes`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// The approval rules tab: the service+project+path scope is stated, only the two fixed absolute-path
// reads are offered with copyable commands, add/enable/revoke carry the service, a broadcast from
// another service is ignored, the panel separates covered from manual cases, and the auto-approval
// feedback names the exact command.
async function checkRules() {
  const label = 'approval rules'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const approvalCommand = `/bin/ls -la '/tmp/smoke-project'`
  const approvalPwdCommand = `/bin/pwd && /bin/ls -la '/tmp/smoke-project'`
  try {
    await page.goto(`${origin}/chat.html?mode=project`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.click('#hide-explorer')
    await page.click('#project-info')
    await page.click('#tab-rules')
    const loaded = await page.waitForFunction(() => {
      const scope = document.querySelector('#rules-scope')?.textContent || ''
      return document.querySelector('#project-dialog')?.open && scope.includes('127.0.0.1:23001') && scope.includes('w1') && scope.includes('/tmp/smoke-project')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) {
      fail('the scope note did not name the service, project and verified path')
      return
    }
    if (await page.isChecked('#rules-enabled')) {
      fail('rules were enabled without the person turning them on')
      return
    }
    // The default scope is the narrow one: only stored rules, and no risk confirmation is showing.
    const defaultScope = await page.evaluate(() => ({
      hidden: document.querySelector('#rules-mode')?.hidden,
      rules: document.querySelector('#rules-mode-rules')?.checked,
      readonly: document.querySelector('#rules-mode-readonly')?.checked,
      confirm: document.querySelector('#rules-readonly-confirm')?.hidden
    }))
    if (defaultScope.hidden || !defaultScope.rules || defaultScope.readonly || !defaultScope.confirm) {
      fail(`unexpected default scope ${JSON.stringify(defaultScope)}`)
      return
    }
    // With nothing stored and the switch off there is nothing to clear, so the control stays hidden.
    if (!(await page.evaluate(() => document.querySelector('#rules-clear')?.hidden))) {
      fail('the clear-all control was offered on an empty, disabled policy')
      return
    }
    // The catalog holds exactly the two fixed absolute-path reads; git and arbitrary commands are
    // never offered, and the full command is visible and copyable for use in a thread.
    const catalog = await page.textContent('#rules-catalog')
    if (!catalog.includes(approvalCommand) || !catalog.includes(approvalPwdCommand) || catalog.includes('git')) {
      fail(`unexpected catalog ${JSON.stringify(catalog)}`)
      return
    }
    if (await page.locator('.rules-add').count() !== 2 || await page.locator('.rules-copy').count() !== 2) {
      fail('the catalog did not show two operations with copyable commands')
      return
    }
    const beforeCoverage = await page.textContent('#rules-coverage')
    if (!beforeCoverage.includes('当前没有自动覆盖') || !beforeCoverage.includes('仍然需要人工处理')) {
      fail(`the panel did not separate covered from manual cases ${JSON.stringify(beforeCoverage)}`)
      return
    }
    await page.click('.rules-add')
    const added = await page.waitForFunction(command => {
      const rows = document.querySelector('#rules-list')?.textContent || ''
      return rows.includes(command) && rows.includes('已添加') && (window.__smoke.requests() || []).some(([name, input]) =>
        name === 'alma.approval.rule.add' && input?.workspaceId === 'w1' && input?.operation === 'project-ls' &&
        input?.service === 'http://127.0.0.1:23001')
    }, approvalCommand, { timeout: 5000 }).then(() => true, () => false)
    if (!added) {
      fail('adding the fixed project command did not post the service-scoped rule')
      return
    }
    await page.check('#rules-enabled')
    const enabled = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.approval.rules.enable' && input?.enabled === true && input?.service === 'http://127.0.0.1:23001')
    , null, { timeout: 5000 }).then(() => true, () => false)
    if (!enabled) {
      fail('enabling did not post the service-scoped enable')
      return
    }
    const covered = await page.waitForFunction(() => {
      const rows = document.querySelector('#rules-list')?.textContent || ''
      return rows.includes('自动覆盖')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!covered) {
      fail('the enabled rule was not marked as automatically covered')
      return
    }
    const afterCoverage = await page.textContent('#rules-coverage')
    if (!afterCoverage.includes('会被自动覆盖') || !afterCoverage.includes('thread-send') || !afterCoverage.includes('mightModifyFiles')) {
      fail(`the coverage note did not state the exact covered case ${JSON.stringify(afterCoverage)}`)
      return
    }
    // A state broadcast for another Alma service must not be drawn over this project's rules.
    await page.evaluate(() => window.__smoke.pushEvent('alma.approval.rules.changed', {
      service: 'http://other.test', workspaceId: 'w1', workspaceName: 'Foreign copy', workspacePath: '/tmp/foreign', enabled: false,
      rules: [], operations: [], updatedAt: 2
    }))
    const stillMine = await page.evaluate(command => {
      const scope = document.querySelector('#rules-scope')?.textContent || ''
      const rows = document.querySelector('#rules-list')?.textContent || ''
      return scope.includes('127.0.0.1:23001') && !scope.includes('other.test') && rows.includes(command)
    }, approvalCommand)
    if (!stillMine) {
      fail('a broadcast from another service replaced the rules shown')
      return
    }
    // Choosing the broader scope only arms an explanation; no request is made until the second,
    // explicit confirmation, and cancel puts the radio back without writing anything.
    await page.check('#rules-mode-readonly')
    const armed = await page.evaluate(() => ({
      confirm: document.querySelector('#rules-readonly-confirm')?.hidden,
      readonly: document.querySelector('#rules-mode-readonly')?.checked,
      scopes: (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.rules.scope').length
    }))
    if (armed.confirm || !armed.readonly || armed.scopes !== 0) {
      fail(`the broader scope was written or not confirmed before the second click ${JSON.stringify(armed)}`)
      return
    }
    await page.click('#rules-readonly-cancel')
    const cancelled = await page.evaluate(() => ({
      confirm: document.querySelector('#rules-readonly-confirm')?.hidden,
      rules: document.querySelector('#rules-mode-rules')?.checked,
      scopes: (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.rules.scope').length
    }))
    if (!cancelled.confirm || !cancelled.rules || cancelled.scopes !== 0) {
      fail(`cancelling the broader scope did not restore the default ${JSON.stringify(cancelled)}`)
      return
    }
    await page.check('#rules-mode-readonly')
    await page.click('#rules-readonly-confirm-button')
    const broadened = await page.waitForFunction(() => {
      const scope = (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.rules.scope')
      return scope.length === 1 && scope[0][1]?.scope === 'readonly' && scope[0][1]?.confirmReadOnly === true &&
        scope[0][1]?.service === 'http://127.0.0.1:23001' &&
        document.querySelector('#rules-readonly-confirm')?.hidden &&
        document.querySelector('#rules-mode-readonly')?.checked &&
        (document.querySelector('#rules-coverage')?.textContent || '').includes('Alma 判定的只读命令')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!broadened) {
      fail('confirming the broader scope did not post confirmReadOnly and show its coverage')
      return
    }
    // A live automatic approval shows in the receipt list, with no message or title copied in.
    await page.evaluate(() => window.__smoke.recordAuto({
      service: 'http://127.0.0.1:23001', requestId: 'tool-approval-smoke-readonly', workspaceId: 'w1',
      ruleId: null, operation: 'safe-readonly', command: '/usr/bin/git status', ok: true
    }))
    const receipt = await page.waitForFunction(() => {
      const text = document.querySelector('#rules-auto-log')?.textContent || ''
      const title = document.querySelector('#rules-auto-title')?.textContent || ''
      return text.includes('/usr/bin/git status') && text.includes('只读范围') && title.includes('累计 1 次') &&
        !document.querySelector('#rules-auto-field')?.hidden &&
        (document.querySelector('#feedback')?.textContent || '').includes('已按项目规则自动批准：/usr/bin/git status')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!receipt) {
      fail('the automatic approval was not added to the recent receipts list')
      return
    }
    // Switching back narrows immediately: the next requests need a stored rule again.
    await page.check('#rules-mode-rules')
    const narrowed = await page.waitForFunction(() => {
      const scope = (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.rules.scope')
      const coverage = document.querySelector('#rules-coverage')?.textContent || ''
      return scope.length === 2 && scope[1][1]?.scope === 'rules' && scope[1][1]?.confirmReadOnly === undefined &&
        document.querySelector('#rules-mode-rules')?.checked &&
        !coverage.includes('Alma 判定的只读命令') && coverage.includes('会被自动覆盖') &&
        (document.querySelector('#rules-auto-log')?.textContent || '').includes('/usr/bin/git status')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!narrowed) {
      fail('switching back to stored rules did not narrow the coverage while keeping the receipts')
      return
    }
    // The auto-approval feedback names the exact command that was answered.
    await page.evaluate(command => window.__smoke.pushEvent('alma.approval.auto', {
      service: 'http://127.0.0.1:23001', requestId: 'tool-approval-smoke', workspaceId: 'w1',
      ruleId: 'rule-smoke-1', operation: 'project-ls', command, ok: true
    }), approvalCommand)
    const feedback = await page.waitForFunction(command =>
      (document.querySelector('#feedback')?.textContent || '').includes(`已按项目规则自动批准：${command}`),
    approvalCommand, { timeout: 5000 }).then(() => true, () => false)
    if (!feedback) {
      fail('the auto-approval feedback did not name the exact command')
      return
    }
    await page.click('.rules-remove')
    const removed = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.approval.rule.remove' && input?.ruleId === 'rule-smoke-1' && input?.service === 'http://127.0.0.1:23001')
    , null, { timeout: 5000 }).then(() => true, () => false)
    if (!removed) {
      fail('revoking did not post the service-scoped rule id')
      return
    }
    // A remembered command lists with its full text and stays covered even though it is not path-bound,
    // and it revokes like any other row.
    const rememberedCommand = '/usr/bin/touch remembered.txt'
    await page.evaluate(command => window.__smoke.addRemembered(command), rememberedCommand)
    const listed = await page.waitForFunction(command => {
      const rows = document.querySelector('#rules-list')?.textContent || ''
      const row = [...document.querySelectorAll('#rules-list .rules-row')].find(item => item.textContent.includes(command))
      return row && row.textContent.includes('记住的命令') && row.textContent.includes('自动覆盖') &&
        row.textContent.includes('按完全相同的命令文本匹配') && !row.textContent.includes('路径已变化') &&
        (document.querySelector('#rules-coverage')?.textContent || '').includes('逐字节')
    }, rememberedCommand, { timeout: 5000 }).then(() => true, () => false)
    if (!listed) {
      fail('the remembered command was not listed as an exact-text rule')
      return
    }
    await page.click('[data-rule-id="rule-smoke-cmd-1"]')
    const revoked = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.approval.rule.remove' && input?.ruleId === 'rule-smoke-cmd-1' && input?.service === 'http://127.0.0.1:23001')
    , null, { timeout: 5000 }).then(() => true, () => false)
    if (!revoked) {
      fail('revoking a remembered command did not post its id')
      return
    }
    // Clearing everything is two clicks: the first only arms the label and writes nothing; the second
    // sends the service-scoped clear, and the panel shows the switch off and the narrow scope again.
    await page.click('.rules-add')
    const readded = await page.waitForFunction(() => (document.querySelector('#rules-list')?.textContent || '').includes('自动覆盖'),
      null, { timeout: 5000 }).then(() => true, () => false)
    if (!readded) {
      fail('the rule needed for the clear check was not re-added')
      return
    }
    const clearBefore = await page.evaluate(() => (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.rules.clear').length)
    await page.click('#rules-clear')
    const clearArmed = await page.evaluate(() => ({
      armed: document.querySelector('#rules-clear')?.classList.contains('armed'),
      label: document.querySelector('#rules-clear')?.textContent || '',
      clears: (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.rules.clear').length
    }))
    if (!clearArmed.armed || !clearArmed.label.includes('再点一次') || clearArmed.clears !== clearBefore) {
      fail(`the first clear click did not arm without writing ${JSON.stringify(clearArmed)}`)
      return
    }
    await page.click('#rules-clear')
    const cleared = await page.waitForFunction(before => {
      const clears = (window.__smoke.requests() || []).filter(([name]) => name === 'alma.approval.rules.clear')
      return clears.length === before + 1 && clears[clears.length - 1][1]?.service === 'http://127.0.0.1:23001' &&
        !document.querySelector('#rules-enabled')?.checked &&
        document.querySelector('#rules-mode-rules')?.checked &&
        !(document.querySelector('#rules-list')?.textContent || '').includes('自动覆盖') &&
        Boolean(document.querySelector('#rules-clear')?.hidden) &&
        (document.querySelector('#feedback')?.textContent || '').includes('已清除全部规则')
    }, clearBefore, { timeout: 5000 }).then(() => true, () => false)
    if (!cleared) {
      fail('the confirmed clear did not post the service-scoped clear and reset the panel')
      return
    }
    console.log(`ok    ${label}: scope is service+project+path, only fixed absolute-path reads are offered, add/enable/revoke carry the service, covered and manual cases are separated, foreign broadcasts are ignored, the broad scope needs two clicks and cancels cleanly, switching back narrows while keeping receipts, auto feedback names the command, a remembered command lists by exact text and revokes, and clearing everything takes two clicks and resets the switch and scope`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}


// The task graph tab: progress, title, tasks and blocks drawn from a shim, then every write the tab
// offers — claim included — through the panel's own inline forms. It also proves a refused write keeps
// the typed text, that reset and archive need two clicks (and reset disarms), that an empty plan and a
// failed read offer no write, and that the claim packet is plain text rather than markup.
async function checkPlan() {
  const label = 'task graph'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const notice = () => page.textContent('#plan-notice')
  const writes = () => page.evaluate(() => window.__smoke.planWrites())
  const openPlan = async (query = '') => {
    await page.goto(`${origin}/chat.html?mode=plan${query}`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.click('#hide-explorer')
    await page.click('#project-info')
    await page.waitForFunction(() => document.querySelector('#project-dialog')?.open, null, { timeout: 5000 })
    await page.click('#tab-plan')
  }
  try {
    await openPlan()
    const drawn = await page.waitForFunction(() => (document.querySelector('#plan-progress-text')?.textContent || '').includes('已完成 1 / 3'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!drawn) return fail('the plan did not load into the tab')
    if (!(await page.evaluate(() => document.querySelector('#project-save')?.hidden))) return fail('保存 was not hidden on the plan tab')
    const bar = await page.evaluate(() => { const element = document.querySelector('#plan-bar'); return { value: element?.value, max: element?.max } })
    if (bar.value !== 1 || bar.max !== 3) return fail(`unexpected progress bar ${JSON.stringify(bar)}`)
    const summary = await page.textContent('#plan-summary')
    if (!summary.includes('迭代计划') || !summary.includes('把任务图搬进面板') || !summary.includes('进行中：T2:B1')) return fail(`unexpected summary ${JSON.stringify(summary)}`)
    if (!summary.includes('有未处理的评审反馈')) return fail('the open feedback line was not drawn')
    const list = await page.textContent('#plan-list')
    for (const needle of ['T1', '读代码', '依赖：T1', '实现', '评审', '读 worker', '第 2 次', '评审 1 次', '受阻：还有意见', '写面板']) {
      if (!list.includes(needle)) return fail(`the plan list lost ${JSON.stringify(needle)}`)
    }
    const chips = await page.evaluate(() => [...document.querySelectorAll('#plan-list .plan-status')].map(chip => [chip.dataset.status, chip.textContent]))
    if (JSON.stringify(chips) !== JSON.stringify([['done', '完成'], ['done', '完成'], ['blocked', '受阻'], ['in_progress', '进行中'], ['ready', '就绪']])) return fail(`unexpected status chips ${JSON.stringify(chips)}`)
    // A blocked review block offers only 解除受阻: the panel makes the person unblock it before
    // recording a verdict rather than writing a review into a block Alma says is externally stuck.
    const reviewActions = await page.locator('.plan-block[data-ref="T1:B2"] .plan-block-actions button').allTextContents()
    if (JSON.stringify(reviewActions) !== JSON.stringify(['解除受阻'])) return fail(`a blocked review block offered ${JSON.stringify(reviewActions)}`)
    // Nothing is written until a button is pressed, and the two toolbar controls are on screen.
    if ((await writes()).length) return fail('the plan tab wrote before any button was pressed')
    if (!(await page.isVisible('#plan-claim')) || !(await page.isVisible('#plan-refresh'))) return fail('the plan toolbar is not visible')

    // Claim: the packet is inserted as text, so its angle brackets stay characters and add no element.
    await page.click('#plan-claim')
    await page.waitForFunction(() => (document.querySelector('#plan-claim-result')?.textContent || '').includes('SMOKE PACKET'), null, { timeout: 5000 })
    const claimMeta = await page.textContent('#plan-claim-result .plan-claim-meta')
    if (!claimMeta.includes('T2:B1')) return fail(`the claim hint lost the block ref: ${JSON.stringify(claimMeta)}`)
    const packet = await page.textContent('#plan-claim-result .plan-packet')
    if (!packet.includes('<b>不是标记</b>') || !packet.includes('第二行')) return fail(`the packet text is wrong: ${JSON.stringify(packet)}`)
    const packetShape = await page.evaluate(() => {
      const pre = document.querySelector('#plan-claim-result .plan-packet')
      return [pre?.children.length, pre?.querySelectorAll('b').length]
    })
    if (JSON.stringify(packetShape) !== JSON.stringify([0, 0])) return fail(`the packet was parsed as markup ${JSON.stringify(packetShape)}`)
    // A second claim is an open review note, which the panel calls a feedback rework item.
    await page.click('#plan-claim')
    await page.waitForFunction(() => (document.querySelector('#plan-claim-result')?.textContent || '').includes('这是评审反馈返工'), null, { timeout: 5000 })
    const claimWrites = (await writes()).filter(([name]) => name === 'alma.plan.claim')
    if (JSON.stringify(claimWrites) !== JSON.stringify([
      ['alma.plan.claim', { workspaceId: 'w1' }], ['alma.plan.claim', { workspaceId: 'w1' }]
    ])) return fail(`unexpected claim requests ${JSON.stringify(claimWrites)}`)

    // Block, then unblock, the ready implementation block before submitting it.
    const block = ref => page.locator(`.plan-block[data-ref="${ref}"]`)
    await block('T2:B1').getByRole('button', { name: '标记受阻' }).click()
    await block('T2:B1').locator('.plan-form input').fill('等接口')
    await block('T2:B1').locator('.plan-form-actions button', { hasText: '标记受阻' }).click()
    await page.waitForFunction(() => document.querySelector('.plan-block[data-ref="T2:B1"] .plan-status')?.dataset.status === 'blocked', null, { timeout: 5000 })
    if (!(await notice()).includes('已标记 T2:B1 受阻')) return fail(`unexpected blocked notice ${JSON.stringify(await notice())}`)
    await block('T2:B1').getByRole('button', { name: '解除受阻' }).click()
    await page.waitForFunction(() => document.querySelector('.plan-block[data-ref="T2:B1"] .plan-status')?.dataset.status === 'pending', null, { timeout: 5000 })
    if (!(await notice()).includes('已解除 T2:B1 的受阻')) return fail(`unexpected unblocked notice ${JSON.stringify(await notice())}`)

    // A refused submit leaves the textarea exactly as it was; the retry then succeeds.
    await block('T2:B1').getByRole('button', { name: '提交报告' }).click()
    await block('T2:B1').locator('.plan-form textarea').fill('FAIL')
    await block('T2:B1').locator('.plan-form-actions button', { hasText: '提交报告' }).click()
    await page.waitForFunction(() => (document.querySelector('#plan-error')?.textContent || '').includes('SMOKE_SUBMIT_REFUSED'), null, { timeout: 5000 })
    if ((await block('T2:B1').locator('.plan-form textarea').inputValue()) !== 'FAIL') return fail('a refused submit did not keep the report text')
    await block('T2:B1').locator('.plan-form textarea').fill('改好了')
    await block('T2:B1').locator('.plan-form-actions button', { hasText: '提交报告' }).click()
    await page.waitForFunction(() => document.querySelector('.plan-block[data-ref="T2:B1"] .plan-status')?.dataset.status === 'done', null, { timeout: 5000 })

    // Review: the blocked review block is unblocked first, then needs_changes without notes is
    // refused in the panel; with notes it opens feedback.
    await block('T1:B2').getByRole('button', { name: '解除受阻' }).click()
    await page.waitForFunction(() => document.querySelector('.plan-block[data-ref="T1:B2"] .plan-status')?.dataset.status === 'pending', null, { timeout: 5000 })
    await block('T1:B2').getByRole('button', { name: '评审' }).click()
    await block('T1:B2').locator('.plan-form select').selectOption('needs_changes')
    await block('T1:B2').locator('.plan-form-actions button', { hasText: '提交评审' }).click()
    await page.waitForFunction(() => (document.querySelector('#plan-error')?.textContent || '').includes('要求修改时必须填写评审意见'), null, { timeout: 5000 })
    const beforeReview = (await writes()).filter(([name]) => name === 'alma.plan.review').length
    if (beforeReview) return fail('an empty needs_changes review reached the bridge')
    await block('T1:B2').locator('.plan-form textarea').fill('补测试')
    await block('T1:B2').locator('.plan-form-actions button', { hasText: '提交评审' }).click()
    await page.waitForFunction(() => document.querySelector('.plan-block[data-ref="T1:B2"] .plan-status')?.dataset.status === 'ready', null, { timeout: 5000 })
    if ((await writes()).filter(([name]) => name === 'alma.plan.review').length !== 1) return fail('the review write did not reach the bridge once')

    // Resolve the open note with an inline rework report.
    await page.getByRole('button', { name: '处理评审反馈' }).click()
    await page.locator('#plan-actions .plan-form textarea').fill('已补测试')
    await page.locator('#plan-actions .plan-form-actions button', { hasText: '提交返工报告' }).click()
    await page.waitForFunction(() => !(document.querySelector('#plan-summary')?.textContent || '').includes('有未处理的评审反馈'), null, { timeout: 5000 })

    // Reset: the first click only arms; four seconds later it disarms without writing.
    await page.getByRole('button', { name: '重置计划' }).click()
    if (!(await page.getByRole('button', { name: '确认重置' }).isVisible())) return fail('reset did not arm on the first click')
    if (!(await notice()).includes('4 秒')) return fail('the armed reset did not explain its consequence')
    const resetsBefore = (await writes()).filter(([name]) => name === 'alma.plan.reset').length
    if (resetsBefore) return fail('the first reset click wrote')
    await page.waitForTimeout(4200)
    if (!(await page.getByRole('button', { name: '重置计划' }).isVisible())) return fail('the armed reset did not disarm after four seconds')
    await page.getByRole('button', { name: '重置计划' }).click()
    await page.getByRole('button', { name: '确认重置' }).click()
    await page.waitForFunction(() => (document.querySelector('#plan-progress-text')?.textContent || '').includes('已完成 0 / 3'), null, { timeout: 5000 })

    // Archive: two clicks too, and the notice never names the machine directory Alma moved it into.
    await page.getByRole('button', { name: '归档计划' }).click()
    if (!(await page.getByRole('button', { name: '确认归档' }).isVisible())) return fail('archive did not arm on the first click')
    if ((await writes()).filter(([name]) => name === 'alma.plan.archive').length) return fail('the first archive click wrote')
    await page.getByRole('button', { name: '确认归档' }).click()
    await page.waitForFunction(() => (document.querySelector('#plan-list')?.textContent || '').includes('这个项目还没有任务计划'), null, { timeout: 5000 })
    if (!(await notice()).includes('已归档')) return fail(`unexpected archive notice ${JSON.stringify(await notice())}`)
    if ((await notice()).includes('/tmp') || (await notice()).includes('/machine')) return fail('the archive notice leaked a machine path')

    const expected = [
      ['alma.plan.claim', { workspaceId: 'w1' }],
      ['alma.plan.claim', { workspaceId: 'w1' }],
      ['alma.plan.blocked', { workspaceId: 'w1', ref: 'T2:B1', blocked: true, reason: '等接口' }],
      ['alma.plan.blocked', { workspaceId: 'w1', ref: 'T2:B1', blocked: false }],
      // The deliberately refused report is a real request; the shim refuses it and the panel keeps the text.
      ['alma.plan.submit', { workspaceId: 'w1', ref: 'T2:B1', report: 'FAIL' }],
      ['alma.plan.submit', { workspaceId: 'w1', ref: 'T2:B1', report: '改好了' }],
      ['alma.plan.blocked', { workspaceId: 'w1', ref: 'T1:B2', blocked: false }],
      ['alma.plan.review', { workspaceId: 'w1', ref: 'T1:B2', verdict: 'needs_changes', notes: '补测试' }],
      ['alma.plan.resolve', { workspaceId: 'w1', report: '已补测试' }],
      ['alma.plan.reset', { workspaceId: 'w1' }],
      ['alma.plan.archive', { workspaceId: 'w1' }]
    ]
    const actual = await writes()
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return fail(`unexpected plan writes ${JSON.stringify(actual)}`)

    // An empty plan offers no write at all: only the read-only refresh stays.
    await openPlan('&planEmpty=1')
    await page.waitForFunction(() => (document.querySelector('#plan-list')?.textContent || '').includes('这个项目还没有任务计划'), null, { timeout: 5000 })
    if (await page.isVisible('#plan-claim')) return fail('an empty plan offered 领取下一步')
    if (await page.isVisible('#plan-actions')) return fail('an empty plan offered reset/archive')
    if (await page.locator('.plan-block-actions button').count()) return fail('an empty plan offered block actions')

    // A failed read hides the write controls too, and says why.
    await openPlan('&planError=1')
    await page.waitForFunction(() => (document.querySelector('#plan-error')?.textContent || '').includes('SMOKE_PLAN_READ_FAILED'), null, { timeout: 5000 })
    if (await page.isVisible('#plan-claim')) return fail('a failed read offered 领取下一步')
    if (await page.isVisible('#plan-actions')) return fail('a failed read offered reset/archive')
    if (await page.locator('.plan-block-actions button').count()) return fail('a failed read offered block actions')

    await page.click('#close-project')
    console.log(`ok    ${label}: claim, packet text, submit, review, blocked/unblocked, resolve, two-click reset/archive, kept input and hidden writes on empty/failed plans`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// The skills dialog: grouped rows from Alma's library, a live search, the enabled toggle, the
// read-only body from the detail read, and a rescan.
async function checkSkills() {
  const label = 'skill library'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=skills`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [{ id: 't1', title: 'Skills chat', workspaceId: 'w1', updatedAt: '2026-01-01T00:00:00.000Z' }],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    await page.click('.project-row')
    // Choosing a thread closes the narrow explorer by itself, so the header is already clear.
    await page.locator('.nav-item', { hasText: 'Skills chat' }).click()
    await page.click('#thread-actions')
    await page.click('#open-skills')
    const opened = await page.waitForFunction(() => {
      const list = document.querySelector('#skills-list')?.textContent || ''
      return document.querySelector('#skills-dialog')?.open && list.includes('dev') && list.includes('bees')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the library did not load into the dialog')
    // The active project's folder is in scope, as Alma's own screen scans it.
    const askedSkills = (await asked('alma.skills')).at(-1)?.[1]
    if (askedSkills?.workspacePath !== '/tmp/smoke-project') return fail(`alma.skills asked for ${JSON.stringify(askedSkills)}`)
    if (!(await page.textContent('#skills-list')).includes('Claude Code')) return fail('the source group label is missing')
    // Search narrows the drawn rows without another read.
    await page.fill('#skill-search', 'bees')
    if (await page.locator('.skill-row').count() !== 1) return fail('the search did not narrow the list')
    await page.fill('#skill-search', '')
    // The toggle writes the one field Alma owns.
    await page.locator('.skill-row', { hasText: 'dev' }).locator('input[type=checkbox]').evaluate(input => {
      input.checked = false
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const toggled = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.skill.toggle' && input?.id === 's1' && input?.enabled === false), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!toggled) return fail('the enabled toggle did not reach the worker')
    // A row opens its body from the detail read, drawn as markdown.
    await page.locator('.skill-row', { hasText: 'bees' }).locator('.skill-main').click()
    const body = await page.waitForFunction(() => (document.querySelector('#skill-body')?.textContent || '').includes('派出工蜂'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!body) return fail('the skill body did not render')
    if (!(await page.textContent('#skill-meta')).includes('/tmp/skills/bees')) return fail('the detail meta is missing the path')
    await page.click('#skill-close')
    // The rescan replaces the list with what Alma returns.
    await page.click('#skills-refresh')
    const rescanned = await page.waitForFunction(() => (document.querySelector('#skills-list')?.textContent || '').includes('rescanned'), null, { timeout: 5000 })
      .then(() => true, () => false)
    if (!rescanned) return fail('the rescanned skill did not appear')
    if ((await asked('alma.skills.refresh')).length !== 1) return fail('the rescan did not reach the worker once')
    await page.click('#close-skills')
    if (await page.locator('#skills-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: grouped rows, search, toggle, body and rescan all reach the worker`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// The context meter: usage for the thread's model, the panel's numbers, and a compaction that reaches
// the worker once and reports what Alma said.
async function checkContext() {
  const label = 'context meter'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=context`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [{ id: 't-ctx', title: 'Context thread', workspaceId: 'w1', updatedAt: '2026-01-01T00:00:00.000Z' }],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.locator('.nav-item', { hasText: 'Context thread' }).click()
    const meter = await page.waitForFunction(() => {
      const button = document.querySelector('#context-usage')
      return button && !button.hidden && button.textContent.includes('12%')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!meter) return fail('the context meter did not draw its percentage')
    // The request carries the thread's own model, which is what the next turn would use.
    const usage = (await asked('alma.thread.context')).at(-1)?.[1]
    if (usage?.threadId !== 't-ctx' || usage?.model !== 'p:m1') return fail(`alma.thread.context asked for ${JSON.stringify(usage)}`)
    await page.click('#context-usage')
    const panel = await page.waitForFunction(() => {
      const text = document.querySelector('#context-panel')?.textContent || ''
      return !document.querySelector('#context-panel')?.hidden && text.includes('129K') && text.includes('1.0M') && text.includes('32K')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!panel) return fail('the context panel did not show the token numbers')
    // Compaction reaches the worker once and the feedback names what it saved.
    await page.click('#compact-thread')
    const compacted = await page.waitForFunction(() => {
      const feedback = document.querySelector('#feedback')
      return feedback && !feedback.hidden && feedback.textContent.includes('已压缩 6 条消息')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!compacted) return fail('the compaction did not report its result')
    const calls = await asked('alma.thread.compact')
    if (calls.length !== 1 || calls[0][1]?.threadId !== 't-ctx') return fail(`compaction calls ${JSON.stringify(calls)}`)
    // The thread menu offers the same action.
    await page.click('#thread-actions')
    if (await page.locator('#compact-menu').count() !== 1) return fail('the thread menu has no compaction entry')
    console.log(`ok    ${label}: usage, panel numbers and one compaction reach the worker`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Supervision: the read-only chip next to the context meter. Opening it asks only for the one
// activity request, each section draws what the worker returned, and a second click closes it.
async function checkActivity() {
  const label = 'activity chip'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=activity`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [{ id: 't-act', title: 'Activity thread', workspaceId: 'w1', updatedAt: '2026-01-01T00:00:00.000Z' }],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.locator('.nav-item', { hasText: 'Activity thread' }).click()
    const chip = await page.waitForFunction(() => {
      const button = document.querySelector('#activity-usage')
      return button && !button.hidden && (button.textContent || '').includes('运行中')
        && (button.textContent || '').includes('改动 3')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!chip) return fail('the activity chip did not draw its running label and diff count')
    assert.equal((await page.textContent('#work-stats')).trim(), '会话 3 +5 −2')
    const before = await page.evaluate(() => (window.__smoke.requests() || []).length)
    await page.click('#work-stats')
    const panel = await page.waitForFunction(() => {
      const node = document.querySelector('#activity-panel')
      const text = node?.textContent || ''
      return node && !node.hidden && text.includes('running') && text.includes('后台命令 2')
        && text.includes('+5 −2，3 个文件') && text.includes('/tmp/smoke/a.txt')
        && text.includes('task-1') && text.includes('整理发布清单') && text.includes('发布准备')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!panel) return fail('the activity panel did not show every section')
    // 目标 and 循环 draw after 状态: the condition, its state, the counters, the prompt and its cadence.
    const goalLoop = await page.waitForFunction(() => {
      const text = document.querySelector('#activity-panel')?.textContent || ''
      return text.includes('把发布清单全部做完再交付') && text.includes('状态 运行中')
        && text.includes('第 6 次评估 · 2450 tokens') && text.includes('还差一条变更日志')
        && text.includes('每半小时检查一次构建') && text.includes('每 30m · 已运行 4 次')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!goalLoop) return fail('the goal and loop sections did not draw')
    // The sections sit between 状态 and 文件改动.
    const order = await page.evaluate(() => {
      const headings = [...document.querySelectorAll('#activity-panel .activity-heading')].map(node => node.textContent)
      return headings
    })
    if (JSON.stringify(order.slice(0, 4)) !== JSON.stringify(['状态', '目标', '循环', '文件改动'])) {
      return fail(`the goal and loop sections are out of order: ${JSON.stringify(order)}`)
    }
    // Opening the popover asks for the activity read and nothing else. The transcript's own 5-second
    // poll may land in the same window; history and status are its pair, not the popover's.
    const made = await page.evaluate(count => (window.__smoke.requests() || []).slice(count), before)
    const opened = made.filter(([name]) => !['alma.thread.activity', 'alma.thread.todos', 'alma.history', 'alma.status'].includes(name))
    if (opened.length) return fail(`opening the popover made other requests: ${JSON.stringify(opened)}`)
    if (!made.some(([name]) => name === 'alma.thread.activity')) return fail('opening the popover made no activity read')
    const activity = (await asked('alma.thread.activity')).at(-1)?.[1]
    if (activity?.threadId !== 't-act') return fail(`alma.thread.activity asked for ${JSON.stringify(activity)}`)
    await page.click('#activity-panel .review-link')
    await page.waitForSelector('#review-files details[open]')
    assert.deepEqual((await asked('alma.review.get')).at(-1)[1], { threadId: 't-act', path: '/tmp/smoke/a.txt' })
    await page.click('#review-close')
    await page.click('#activity-usage')
    // A subagent row's 查看 opens the task dialog and draws its prompt, result and messages.
    await page.locator('#activity-panel .activity-action', { hasText: '查看' }).click()
    const taskOpen = await page.waitForFunction(() => {
      const dialog = document.querySelector('#agent-task-dialog')
      const text = dialog?.textContent || ''
      const prompt = document.querySelector('#agent-task-prompt')?.textContent || ''
      const result = document.querySelector('#agent-task-result')
      return Boolean(dialog?.open) && document.querySelector('#agent-task-title')?.textContent === 'task-1'
        && prompt.includes('第一行') && prompt.includes('第二行')
        && result && !result.hidden && result.textContent === 'done ok'
        && document.querySelectorAll('#agent-task-messages .agent-task-message').length === 2
        && text.includes('把清单整理好') && text.includes('已完成')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!taskOpen) return fail('查看 did not open the subagent task dialog with its detail')
    const taskCall = (await asked('alma.agents.task')).at(-1)?.[1]
    if (taskCall?.taskId !== 'task-1') return fail(`alma.agents.task asked for ${JSON.stringify(taskCall)}`)
    // The first click on 继续任务 only arms it; the second sends exactly {taskId}.
    await page.click('#agent-task-resume')
    const armedResume = await page.waitForFunction(() => document.querySelector('#agent-task-resume')?.textContent === '确认继续任务')
      .then(() => true, () => false)
    if (!armedResume) return fail('the first click on 继续任务 did not arm it')
    if ((await page.evaluate(() => (window.__smoke.resumes || []).length)) !== 0) return fail('the first click on 继续任务 already resumed the task')
    await page.click('#agent-task-resume')
    const resumed = await page.waitForFunction(() => (window.__smoke.resumes || []).length === 1)
      .then(() => true, () => false)
    if (!resumed) return fail('the second click on 继续任务 did not send alma.agents.resume')
    const resumes = await page.evaluate(() => window.__smoke.resumes)
    if (JSON.stringify(resumes[0]) !== JSON.stringify({ taskId: 'task-1' })) return fail(`alma.agents.resume asked for ${JSON.stringify(resumes[0])}`)
    const resumedHint = await page.waitForFunction(() => (document.querySelector('#agent-task-hint')?.textContent || '').includes('已继续任务'))
      .then(() => true, () => false)
    if (!resumedHint) return fail('a successful resume did not show 已继续任务')
    // A failed detail read draws Alma's error with a 重试 that asks again.
    await page.evaluate(() => { window.__smoke.taskFail = true })
    await page.click('#agent-task-refresh')
    const taskError = await page.waitForFunction(() => {
      const node = document.querySelector('#agent-task-error')
      return node && !node.hidden && (node.textContent || '').includes('任务读取失败')
        && [...node.querySelectorAll('button')].some(button => button.textContent === '重试')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!taskError) return fail('a failed detail read did not draw the error with 重试')
    await page.evaluate(() => { window.__smoke.taskFail = false })
    await page.locator('#agent-task-error button', { hasText: '重试' }).click()
    const taskRetried = await page.waitForFunction(() => {
      const node = document.querySelector('#agent-task-error')
      const prompt = document.querySelector('#agent-task-prompt')?.textContent || ''
      return node?.hidden && prompt.includes('第一行')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!taskRetried) return fail('the task retry did not re-read the detail')
    await page.click('#agent-task-close')
    const taskClosed = await page.waitForFunction(() => !document.querySelector('#agent-task-dialog')?.open)
      .then(() => true, () => false)
    if (!taskClosed) return fail('the task dialog did not close')
    // A click inside the modal closes the popover, so open it again for the rest of this check.
    await page.click('#activity-usage')
    const popoverAgain = await page.waitForFunction(() => {
      const node = document.querySelector('#activity-panel')
      return node && !node.hidden
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!popoverAgain) return fail('the activity popover did not reopen after the task dialog')
    // 暂停目标 sends exactly {threadId, paused:true} and nothing else; the refresh that follows is a read.
    await page.locator('#activity-panel .activity-action', { hasText: '暂停目标' }).click()
    const paused = await page.waitForFunction(() => (window.__smoke.goalWrites || []).length === 1)
      .then(() => true, () => false)
    if (!paused) return fail('the pause action sent no alma.thread.goal.paused')
    const writes = await page.evaluate(() => window.__smoke.goalWrites || [])
    if (JSON.stringify(writes[0]) !== JSON.stringify({ threadId: 't-act', paused: true })) {
      return fail(`alma.thread.goal.paused asked for ${JSON.stringify(writes[0])}`)
    }
    // The armed actions need two clicks: one only relabels, the second writes.
    await page.locator('#activity-panel .activity-action', { hasText: '清除目标' }).click()
    const armedClear = await page.waitForFunction(() => [...document.querySelectorAll('#activity-panel .activity-action')]
      .some(node => node.textContent === '确认清除目标' && node.classList.contains('armed')))
      .then(() => true, () => false)
    if (!armedClear) return fail('the first click on 清除目标 did not arm it')
    if ((await page.evaluate(() => (window.__smoke.goalClears || []).length)) !== 0) {
      return fail('the first click on 清除目标 already cleared the goal')
    }
    await page.locator('#activity-panel .activity-action', { hasText: '确认清除目标' }).click()
    const cleared = await page.waitForFunction(() => (window.__smoke.goalClears || []).length === 1)
      .then(() => true, () => false)
    if (!cleared) return fail('the second click on 清除目标 did not clear the goal')
    if (JSON.stringify(await page.evaluate(() => window.__smoke.goalClears[0])) !== JSON.stringify({ threadId: 't-act' })) {
      return fail('alma.thread.goal.clear asked for the wrong input')
    }
    await page.locator('#activity-panel .activity-action', { hasText: '停止循环' }).click()
    const armedStop = await page.waitForFunction(() => [...document.querySelectorAll('#activity-panel .activity-action')]
      .some(node => node.textContent === '确认停止循环'))
      .then(() => true, () => false)
    if (!armedStop) return fail('the first click on 停止循环 did not arm it')
    if ((await page.evaluate(() => (window.__smoke.loopStops || []).length)) !== 0) {
      return fail('the first click on 停止循环 already stopped the loop')
    }
    await page.locator('#activity-panel .activity-action', { hasText: '确认停止循环' }).click()
    const stopped = await page.waitForFunction(() => (window.__smoke.loopStops || []).length === 1)
      .then(() => true, () => false)
    if (!stopped) return fail('the second click on 停止循环 did not stop the loop')
    // Creation forms: a thread with no goal and no loop draws both. 设定目标 sends the trimmed
    // condition, and a successful write clears the draft.
    await page.click('#activity-usage')
    await page.evaluate(() => { window.__smoke.activityStage = 'blank' })
    await page.click('#activity-usage')
    const forms = await page.waitForFunction(() => {
      const node = document.querySelector('#activity-panel')
      return node && !node.hidden
        && Boolean(node.querySelector('textarea[placeholder="描述目标达成的条件"]'))
        && Boolean(node.querySelector('textarea[placeholder="循环要做什么"]'))
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!forms) return fail('a thread without a goal or loop did not draw the creation forms')
    await page.fill('#activity-panel textarea[placeholder="描述目标达成的条件"]', '把文档写完')
    await page.locator('#activity-panel .activity-action', { hasText: '设定目标' }).click()
    const goalCreated = await page.waitForFunction(() => (window.__smoke.goalSets || []).length === 1)
      .then(() => true, () => false)
    if (!goalCreated) return fail('设定目标 sent no alma.thread.goal.set')
    const goalSets = await page.evaluate(() => window.__smoke.goalSets || [])
    if (JSON.stringify(goalSets[0]) !== JSON.stringify({ threadId: 't-act', condition: '把文档写完' })) {
      return fail(`alma.thread.goal.set asked for ${JSON.stringify(goalSets[0])}`)
    }
    const goalDrawn = await page.waitForFunction(() => {
      const node = document.querySelector('#activity-panel')
      const text = node?.textContent || ''
      return node && !node.hidden && text.includes('把文档写完')
        && !node.querySelector('textarea[placeholder="描述目标达成的条件"]')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!goalDrawn) return fail('the new goal did not replace the creation form')
    // 修改条件 opens the condition in place; 保存 sends the edit and starts no turn.
    await page.locator('#activity-panel .activity-action', { hasText: '修改条件' }).click()
    const editor = await page.waitForFunction(() => {
      const area = document.querySelector('#activity-panel textarea[placeholder="描述目标达成的条件"]')
      return area && area.value === '把文档写完'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!editor) return fail('修改条件 did not prefill the condition')
    await page.fill('#activity-panel textarea[placeholder="描述目标达成的条件"]', '更新后的条件')
    await page.locator('#activity-panel .activity-action', { hasText: '保存' }).click()
    const goalEdited = await page.waitForFunction(() => (window.__smoke.goalSets || []).length === 2)
      .then(() => true, () => false)
    if (!goalEdited) return fail('保存 sent no edit to alma.thread.goal.set')
    const edited = await page.evaluate(() => window.__smoke.goalSets[1])
    if (JSON.stringify(edited) !== JSON.stringify({ threadId: 't-act', condition: '更新后的条件', edit: true })) {
      return fail(`the goal edit asked for ${JSON.stringify(edited)}`)
    }
    // With no running loop, 启动循环 sends 15 minutes as 900000 ms.
    await page.fill('#activity-panel textarea[placeholder="循环要做什么"]', '检查构建')
    await page.fill('#activity-panel .activity-form-row input[type="number"]', '15')
    await page.locator('#activity-panel .activity-action', { hasText: '启动循环' }).click()
    const loopStarted = await page.waitForFunction(() => (window.__smoke.loopStarts || []).length === 1)
      .then(() => true, () => false)
    if (!loopStarted) return fail('启动循环 sent no alma.thread.loop.start')
    const loopStarts = await page.evaluate(() => window.__smoke.loopStarts || [])
    if (JSON.stringify(loopStarts[0]) !== JSON.stringify({ threadId: 't-act', prompt: '检查构建', intervalMs: 900000 })) {
      return fail(`alma.thread.loop.start asked for ${JSON.stringify(loopStarts[0])}`)
    }
    // 待办 is read-only: ✓ for completed, ▶ for in progress, · for the rest.
    const todoRows = await page.waitForFunction(() => {
      const text = document.querySelector('#activity-panel')?.textContent || ''
      return text.includes('待办 3 · 已完成 1') && text.includes('✓ 写发布说明')
        && text.includes('▶ 跑回归测试') && text.includes('· 合并到 main')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!todoRows) return fail('the 待办 section did not draw its rows')
    // The drafts were cleared by the successful writes: a fresh blank read draws empty forms.
    await page.click('#activity-usage')
    await page.evaluate(() => { window.__smoke.activityStage = 'blank' })
    await page.click('#activity-usage')
    const drafts = await page.waitForFunction(() => {
      const goal = document.querySelector('#activity-panel textarea[placeholder="描述目标达成的条件"]')
      const loop = document.querySelector('#activity-panel textarea[placeholder="循环要做什么"]')
      return goal && loop && goal.value === '' && loop.value === ''
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!drafts) return fail('a successful write did not clear its draft')
    // A failed todos read draws only its own row with a retry; the other sections stay.
    await page.click('#activity-usage')
    await page.evaluate(() => { window.__smoke.todosFail = true })
    await page.click('#activity-usage')
    const todoError = await page.waitForFunction(() => {
      const node = document.querySelector('#activity-panel')
      const text = node?.textContent || ''
      return node && !node.hidden && text.includes('待办读取失败')
        && [...node.querySelectorAll('.activity-action')].some(action => action.textContent === '重试')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!todoError) return fail('a failed todos read did not draw 待办读取失败 with a retry')
    await page.evaluate(() => { window.__smoke.todosFail = false })
    await page.locator('#activity-panel .activity-action', { hasText: '重试' }).click()
    const todoRetried = await page.waitForFunction(() => {
      const text = document.querySelector('#activity-panel')?.textContent || ''
      return text.includes('待办 3 · 已完成 1') && text.includes('✓ 写发布说明')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!todoRetried) return fail('the todos retry did not re-read the list')
    // The chip stays visible for a thread whose only activity is a goal, and it still reads 运行中 only
    // when the thread is running. A paused goal alone does not make it say 运行中.
    await page.click('#activity-usage')
    await page.evaluate(() => { window.__smoke.goalOnly = true })
    await page.click('#activity-usage')
    const chipGoal = await page.waitForFunction(() => {
      const button = document.querySelector('#activity-usage')
      const text = button?.textContent || ''
      return button && !button.hidden && text.includes('运行') && !text.includes('运行中')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!chipGoal) return fail('the chip did not stay visible for a goal-only thread, or it claimed 运行中 while paused')
    // The paused goal draws 已暂停 with a 继续目标 action, not 暂停目标.
    const pausedGoal = await page.waitForFunction(() => {
      const node = document.querySelector('#activity-panel')
      const text = node?.textContent || ''
      return node && !node.hidden && text.includes('只靠目标也要显示') && text.includes('状态 已暂停')
        && text.includes('继续目标') && !text.includes('暂停目标')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!pausedGoal) return fail('the paused goal did not draw 已暂停 with 继续目标')
    // A second click closes it again.
    await page.click('#activity-usage')
    const closed = await page.waitForFunction(() => {
      const node = document.querySelector('#activity-panel')
      return node && node.hidden && document.querySelector('#activity-usage').getAttribute('aria-expanded') === 'false'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!closed) return fail('the second click did not close the activity popover')
    console.log(`ok    ${label}: one read draws every section, goal and loop actions write, the second click closes it`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// The usage dialog: the footer's entry, the totals Alma returned, one column per day of the period
// (empty days included), the ranked model bars, and a period switch that asks again.
async function checkUsage() {
  const label = 'usage dialog'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=usage`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    // The footer lives in the rail, which a 420px frame keeps behind the menu button.
    await page.click('#show-explorer')
    await page.click('#open-usage')
    const opened = await page.waitForFunction(() => {
      const dialog = document.querySelector('#usage-dialog')
      return dialog?.open && document.querySelector('#usage-tokens')?.textContent === '2.2B'
        && document.querySelector('#usage-cost')?.textContent === '$345.99'
        && document.querySelector('#usage-messages')?.textContent === '618'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the totals did not load into the dialog')
    const first = (await asked('alma.usage')).at(-1)?.[1]
    if (first?.period !== 'week') return fail(`the dialog opened on ${JSON.stringify(first)}`)
    // 2026-11-25 .. 2026-11-27 is three columns, and the empty day between them is one of them.
    const bars = await page.locator('#usage-chart .usage-bar').count()
    if (bars !== 3) return fail(`the chart drew ${bars} columns for a three-day period`)
    const peak = await page.locator('#usage-chart .usage-bar[data-peak="true"]').getAttribute('title')
    if (!peak?.startsWith('2026-11-27')) return fail(`the peak column is ${peak}`)
    const empty = await page.locator('#usage-chart .usage-bar').nth(1).getAttribute('title')
    if (!empty?.startsWith('2026-11-26') || !empty.includes('0 tokens')) return fail(`the gap column is ${empty}`)
    // The busiest model leads, and the unknown-price note rides the mix line.
    const models = await page.locator('#usage-models .usage-model-name').allTextContents()
    if (models.join(',') !== 'p:big,p:small') return fail(`the model order is ${models.join(',')}`)
    if (!(await page.textContent('#usage-mix')).includes('3 个模型没有价格')) return fail('the unpriced-model note is missing')
    // Switching the period asks Alma again and redraws what it answers.
    await page.click('#usage-dialog .usage-periods button[data-period="year"]')
    const switched = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name, input]) =>
      name === 'alma.usage' && input?.period === 'year')
      && document.querySelector('#usage-tokens')?.textContent === '2.6B', null, { timeout: 5000 }).then(() => true, () => false)
    if (!switched) return fail('the period switch did not reach the worker')
    if (!(await page.textContent('#usage-summary')).includes('今年')) return fail('the summary does not name the chosen period')
    // A year is drawn by month: January through the last recorded month, not 365 daily slivers.
    const months = await page.locator('#usage-chart .usage-bar').count()
    if (months !== 11) return fail(`the year chart drew ${months} columns`)
    if ((await page.textContent('#usage-chart-heading')) !== '每月用量') return fail('the year chart still says 每天')
    const november = await page.locator('#usage-chart .usage-bar').last().getAttribute('title')
    if (!november?.startsWith('2026 年 11 月') || !november.includes('1.9B tokens')) return fail(`the last month column is ${november}`)
    // The 节省 section draws one row per available side, with its own lifetime numbers.
    const savingsDrawn = await page.waitForFunction(() => !document.querySelector('#usage-savings-section')?.hidden
      && document.querySelectorAll('#usage-savings .usage-savings-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!savingsDrawn) return fail('the savings section did not draw both rows')
    const savingsNames = await page.locator('#usage-savings .usage-savings-name').allTextContents()
    if (savingsNames.join(',') !== '提示压缩,命令压缩') return fail(`the savings rows are ${savingsNames.join(',')}`)
    const savingsValues = await page.locator('#usage-savings .usage-savings-value').allTextContents()
    if (savingsValues.join(',') !== '节省 1.8M tokens,节省 53K tokens') return fail(`the savings values are ${savingsValues.join(',')}`)
    const savingsMetas = await page.locator('#usage-savings .usage-savings-meta').allTextContents()
    if (savingsMetas.join('|') !== '190 次运行 · 1117 次工具调用|80 条命令 · 平均节省 27.2%') return fail(`the savings metas are ${savingsMetas.join('|')}`)
    // The 存储 section draws its own rows: the footprint, the switch and the snapshot moment.
    const storageDrawn = await page.waitForFunction(() => !document.querySelector('#usage-storage-section')?.hidden
      && document.querySelectorAll('#usage-storage .usage-storage-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!storageDrawn) return fail('the storage section did not draw both rows')
    const storageNames = await page.locator('#usage-storage .usage-storage-name').allTextContents()
    if (storageNames.join(',') !== '本地数据,云同步') return fail(`the storage rows are ${storageNames.join(',')}`)
    const storageValues = await page.locator('#usage-storage .usage-storage-value').allTextContents()
    if (storageValues.join(',') !== '存储占用 256 MB,已开启') return fail(`the storage values are ${storageValues.join(',')}`)
    if (!(await page.textContent('#usage-storage')).includes('最近快照')) return fail('the snapshot moment is missing')
    // Switching the period keeps the section and never re-reads the footprint.
    const storageReads = await page.evaluate(() => window.__smoke.storageReads)
    if (storageReads !== 1) return fail(`storage was read ${storageReads} times before the switch`)
    // Switching the period keeps the section and never re-reads the lifetime totals.
    const savingsReads = await page.evaluate(() => window.__smoke.savingsReads)
    if (savingsReads !== 1) return fail(`savings were read ${savingsReads} times before the switch`)
    await page.click('#close-usage')
    if (await page.locator('#usage-dialog[open]').count()) return fail('the dialog did not close')
    // A failed savings read hides the section while the usage totals still draw.
    await page.evaluate(() => { window.__smoke.savingsFails = true })
    await page.click('#open-usage')
    const totalsAgain = await page.waitForFunction(() => document.querySelector('#usage-tokens')?.textContent === '2.6B', null, { timeout: 5000 }).then(() => true, () => false)
    if (!totalsAgain) return fail('the usage totals did not draw when the savings read failed')
    if (!(await page.evaluate(() => document.querySelector('#usage-savings-section').hidden))) return fail('the savings section stayed visible after a failed read')
    await page.click('#close-usage')
    // A failed storage read hides only its own section; the rest of the dialog still draws.
    await page.evaluate(() => { window.__smoke.storageFails = true })
    await page.click('#open-usage')
    const totalsWithStorageFailed = await page.waitForFunction(() => document.querySelector('#usage-tokens')?.textContent === '2.6B', null, { timeout: 5000 }).then(() => true, () => false)
    if (!totalsWithStorageFailed) return fail('the usage totals did not draw when the storage read failed')
    const storageHidden = await page.waitForFunction(() => document.querySelector('#usage-storage-section')?.hidden === true, null, { timeout: 5000 }).then(() => true, () => false)
    if (!storageHidden) return fail('the storage section stayed visible after a failed read')
    await page.click('#close-usage')
    console.log(`ok    ${label}: totals, daily columns, model bars, the period switch, the savings and storage sections reach the worker`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkPrompts() {
  const label = 'prompt library'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const rowNames = () => page.locator('#prompts-list .prompt-name').allTextContents()
  try {
    await page.goto(`${origin}/chat.html?mode=prompts`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    await page.click('#open-prompts')
    const opened = await page.waitForFunction(() => document.querySelector('#prompts-dialog')?.open
      && document.querySelectorAll('#prompts-list .prompt-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the library did not load into the dialog')
    if ((await rowNames()).join(',') !== '代码审查,周报') return fail(`the rows are ${(await rowNames()).join(',')}`)
    // Inserting puts the template into the composer, which is what the person then edits.
    await page.locator('#prompts-list .prompt-row').first().locator('.prompt-main').click()
    const inserted = await page.waitForFunction(() => !document.querySelector('#prompts-dialog')?.open
      && document.querySelector('#draft')?.value.startsWith('请审查这段代码'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!inserted) return fail('the row did not insert its text into the composer')
    await page.fill('#draft', '')
    await page.dispatchEvent('#draft', 'input')
    // A new prompt is created through the form, then read back from the shim's library.
    await page.click('#open-prompts')
    await page.waitForFunction(() => document.querySelectorAll('#prompts-list .prompt-row').length === 2, null, { timeout: 5000 })
    await page.click('#prompt-new')
    await page.fill('#prompt-name', 'Smoke prompt')
    await page.fill('#prompt-content', 'line one\nline two')
    await page.click('#prompt-submit')
    const created = await page.waitForFunction(() => [...document.querySelectorAll('#prompts-list .prompt-name')]
      .some(node => node.textContent === 'Smoke prompt'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!created) return fail('the saved prompt is not in the list')
    const saveCall = (await asked('alma.prompt.save')).at(-1)?.[1]
    if (saveCall?.name !== 'Smoke prompt' || saveCall?.content !== 'line one\nline two') return fail(`the save sent ${JSON.stringify(saveCall)}`)
    // Editing an existing row updates it in place.
    const editRow = page.locator('#prompts-list .prompt-row', { hasText: 'Smoke prompt' })
    await editRow.locator('.prompt-edit').click()
    if ((await page.inputValue('#prompt-name')) !== 'Smoke prompt') return fail('the edit form did not fill with the row')
    await page.fill('#prompt-name', 'Smoke prompt edited')
    await page.click('#prompt-submit')
    const edited = await page.waitForFunction(() => [...document.querySelectorAll('#prompts-list .prompt-name')]
      .some(node => node.textContent === 'Smoke prompt edited'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!edited) return fail('the edit did not update the row')
    if ((await asked('alma.prompt.save')).at(-1)?.[1]?.id === undefined) return fail('the edit saved without an id')
    // Deleting is two clicks: the first only arms the button.
    const deleteRow = page.locator('#prompts-list .prompt-row', { hasText: 'Smoke prompt edited' })
    await deleteRow.locator('.prompt-delete').click()
    if (!(await deleteRow.locator('.prompt-delete').textContent())?.includes('确认删除')) return fail('the first click did not ask to confirm')
    if ((await asked('alma.prompt.delete')).length) return fail('the first click already deleted')
    await deleteRow.locator('.prompt-delete').click()
    const removed = await page.waitForFunction(() => [...document.querySelectorAll('#prompts-list .prompt-name')]
      .every(node => node.textContent !== 'Smoke prompt edited'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!removed) return fail('the row is still listed after deleting')
    if (!(await asked('alma.prompt.delete')).length) return fail('the delete never reached the worker')
    // The search box narrows the rows by name and content.
    await page.fill('#prompt-search', '周报')
    const searched = await page.waitForFunction(() => document.querySelectorAll('#prompts-list .prompt-row').length === 1
      && document.querySelector('#prompts-list .prompt-name')?.textContent === '周报', null, { timeout: 5000 }).then(() => true, () => false)
    if (!searched) return fail('the search did not narrow the rows')
    await page.click('#close-prompts')
    if (await page.locator('#prompts-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: rows, insert, create, edit, two-click delete and search reach the worker`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Alma as an agent: the dialog reads today's budget, the recent runs and the approvals waiting on
// them; a task dispatches, a stop takes two clicks, and a run opens its own conversation in Alma.
async function checkOrchestration() {
  const label = 'orchestration'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=orchestration`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    // The footer lives in the rail, which a 420px frame keeps behind the menu button.
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    const opened = await page.waitForFunction(() => document.querySelector('#orchestration-dialog')?.open
      && document.querySelectorAll('#runs-list .run-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the runs did not load into the dialog')
    // 总览 draws one tile per section or detail entry, in a fixed order, from the state each read
    // already holds.
    const overviewReady = await page.waitForFunction(() => document.querySelectorAll('#overview-strip .overview-tile').length === 12
      && document.querySelector('#overview-strip .overview-tile[data-section="loops-dialog"] .overview-count')?.textContent === '2'
      && document.querySelector('#overview-strip .overview-tile[data-section="heartbeat-block"]')?.disabled === false, null, { timeout: 5000 }).then(() => true, () => false)
    if (!overviewReady) return fail('the overview strip did not draw twelve tiles')
    const tiles = await page.$$eval('#overview-strip .overview-tile:not([data-focus-key="overview:project-threads"])', nodes => nodes.map(node => ({
      section: node.dataset.section,
      count: node.querySelector('.overview-count')?.textContent,
      label: node.querySelector('.overview-label')?.textContent,
      note: node.querySelector('.overview-note')?.textContent || ''
    })))
    const expectedTiles = [
      { section: 'runs-block', count: '1', label: '运行中', note: '' },
      { section: 'personal-approvals-block', count: '1', label: '等待批准', note: '' },
      { section: 'today-block', count: '1', label: '需处理', note: '近 7 天' },
      { section: 'loops-dialog', count: '2', label: '循环', note: '' },
      { section: 'agents-block', count: '2', label: '子代理', note: '' },
      { section: 'mcp-dialog', count: '1', label: 'MCP', note: '共 2 个' },
      { section: 'routine-block', count: '1', label: '例程', note: '共 2 条' },
      { section: 'swarm-block', count: '2', label: '蜂群', note: '在线' },
      { section: 'boards-block', count: '2', label: '看板', note: '' },
      { section: 'herdr-block', count: '2', label: '终端', note: '1 个工作区' },
      { section: 'heartbeat-block', count: '已暂停', label: '心跳', note: '服务运行中' }
    ]
    if (JSON.stringify(tiles) !== JSON.stringify(expectedTiles)) return fail(`the overview tiles are ${JSON.stringify(tiles)}`)
    // A tile scrolls to its section and leaves focus on that section's heading.
    await page.click('#overview-strip .overview-tile[data-section="runs-block"]')
    const runsFocused = await page.evaluate(() => document.activeElement === document.querySelector('#runs-block h3.usage-heading'))
    if (!runsFocused) return fail('the 运行中 tile did not focus the runs heading')
    if (!(await page.locator('#orchestration-dialog[open]').count())) return fail('the dialog closed when a tile was clicked')
    await page.click('#overview-strip .overview-tile[data-section="today-block"]')
    const todayFocused = await page.evaluate(() => {
      const heading = document.querySelector('#today-block h3.usage-heading')
      return document.activeElement === heading && document.querySelector('#today-block').contains(heading)
    })
    if (!todayFocused) return fail('the 需处理 tile did not focus the today heading')
    // A refresh that homed the focused tile must put focus back on it after the strip is rebuilt.
    await page.focus('#overview-strip .overview-tile[data-section="runs-block"]')
    await page.evaluate(() => document.getElementById('orchestration-refresh').click())
    const focusKept = await page.waitForFunction(() => document.activeElement?.dataset?.focusKey === 'overview:runs-block', null, { timeout: 5000 }).then(() => true, () => false)
    if (!focusKept) return fail('a refresh dropped focus from the overview tile')
    // 子代理 jumps inside 编排: the bounded running rows come from alma.overview, and 查看 opens the
    // same task inspector the Agents view uses.
    await page.click('#overview-strip .overview-tile[data-section="agents-block"]')
    const agentsFocused = await page.evaluate(() => document.activeElement === document.querySelector('#agents-block h3.usage-heading'))
    if (!agentsFocused) return fail('the 子代理 tile did not focus the agents heading')
    const agentRows = await page.$$eval('#agents-running .agent-row', nodes => nodes.map(node => ({
      name: node.querySelector('.agent-name')?.textContent,
      meta: node.querySelector('.agent-meta')?.textContent,
      badge: node.querySelector('.agent-badge')?.textContent,
      view: node.querySelector('.agents-overview-open')?.textContent
    })))
    if (JSON.stringify(agentRows) !== JSON.stringify([
      { name: '整理发布清单', meta: 'subagent · p:m1 · 已运行 12 分钟', badge: 'running', view: '查看' },
      { name: '审查文档', meta: 'subagent · p:m1 · 已运行 3 分钟', badge: 'running', view: '查看' }
    ])) return fail(`the subagent rows are ${JSON.stringify(agentRows)}`)
    if ((await page.textContent('#agents-status')) !== '2 个运行中') return fail('the agents status does not count the running tasks')
    const agentView = page.locator('#agents-running .agent-row', { hasText: '审查文档' }).locator('.agents-overview-open')
    await agentView.click()
    const taskOpen = await page.waitForFunction(() => document.querySelector('#agent-task-dialog')?.open
      && document.querySelector('#agent-task-title')?.textContent === 'task-2', null, { timeout: 5000 }).then(() => true, () => false)
    if (!taskOpen) return fail('the subagent 查看 did not open its task')
    await page.setViewportSize({ width: 320, height: 760 })
    const taskFits = await page.evaluate(() => {
      const box = document.querySelector('#agent-task-dialog').getBoundingClientRect()
      return document.documentElement.scrollWidth <= document.documentElement.clientWidth && box.right <= document.documentElement.clientWidth
    })
    if (!taskFits) return fail('the subagent detail dialog does not fit a 320px frame')
    await page.setViewportSize({ width: 420, height: 760 })
    await page.click('#agent-task-close')
    const agentFocusReturned = await page.evaluate(() => document.activeElement?.dataset?.focusKey === 'agents-task:task-2')
    if (!agentFocusReturned) return fail('closing the task inspector did not return focus to its 查看 button')
    // A failed 总览 source reads —, and the detail entry points stay usable: navigation is never
    // gated on a count the panel does not know.
    await page.evaluate(() => { window.__smoke.overviewFails = { loops: true, subagents: true, mcp: true } })
    await page.evaluate(() => document.getElementById('orchestration-refresh').click())
    const failedSources = await page.waitForFunction(() => {
      const count = section => document.querySelector(`#overview-strip .overview-tile[data-section="${section}"] .overview-count`)?.textContent
      return count('loops-dialog') === '—' && count('agents-block') === '—' && count('mcp-dialog') === '—'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedSources) return fail('a failed overview source did not read —')
    const entryTilesUsable = await page.$$eval(
      '#overview-strip .overview-tile[data-section="loops-dialog"], #overview-strip .overview-tile[data-section="agents-block"], #overview-strip .overview-tile[data-section="mcp-dialog"]',
      nodes => nodes.map(node => !node.disabled)
    )
    if (!entryTilesUsable.every(Boolean)) return fail('an unknown detail count disabled its entry point')
    // Restore the sources so the jump checks below read real counts.
    await page.evaluate(() => { window.__smoke.overviewFails = {} })
    await page.evaluate(() => document.getElementById('orchestration-refresh').click())
    const restored = await page.waitForFunction(() => document.querySelector('#overview-strip .overview-tile[data-section="loops-dialog"] .overview-count')?.textContent === '2', null, { timeout: 5000 }).then(() => true, () => false)
    if (!restored) return fail('the overview sources did not recover after a refresh')
    // 休眠终端 sits under the roster: both rows name their agent, cwd and sleep time, the first click
    // only arms, the second wakes exactly that pane, and the woken row goes with a fresh read.
    const sleepingReady = await page.waitForFunction(() => document.querySelectorAll('#herdr-sleeping-list .herdr-sleeping-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!sleepingReady) return fail('the sleeping panes did not draw')
    const sleepingHead = await page.textContent('#herdr-sleeping-head')
    if (!sleepingHead.includes('休眠终端 · 2 个')) return fail(`the sleeping head is ${sleepingHead}`)
    const sleepingRows = await page.$$eval('#herdr-sleeping-list .herdr-sleeping-row', nodes => nodes.map(node => ({
      agent: node.querySelector('.herdr-sleeping-agent')?.textContent,
      title: node.querySelector('.herdr-sleeping-title')?.textContent,
      cwd: node.querySelector('.herdr-sleeping-cwd')?.textContent || '',
      slept: node.querySelector('.herdr-sleeping-slept')?.textContent || '',
      wake: node.querySelector('.herdr-sleeping-wake')?.textContent
    })))
    const moment = await page.evaluate(() => {
      const date = new Date(1796018391482)
      const pad = number => String(number).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    })
    if (JSON.stringify(sleepingRows) !== JSON.stringify([
      { agent: 'claude', title: '修复登录', cwd: '/tmp/alma-work', slept: `休眠于 ${moment}`, wake: '唤醒' },
      { agent: 'codex', title: '写文档', cwd: '/tmp/alma-work/skate', slept: '', wake: '唤醒' }
    ])) return fail(`the sleeping rows are ${JSON.stringify(sleepingRows)}`)
    const wake = page.locator('#herdr-sleeping-list .herdr-sleeping-row').first().locator('.herdr-sleeping-wake')
    await wake.click()
    if (!(await wake.textContent()).includes('确认唤醒')) return fail('the first wake click did not ask to confirm')
    if ((await page.evaluate(() => window.__smoke.herdrWakes.length)) !== 0) return fail('the first wake click already woke the pane')
    await wake.click()
    const woken = await page.waitForFunction(() => document.querySelectorAll('#herdr-sleeping-list .herdr-sleeping-row').length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!woken) return fail('the woken row stayed in the list')
    const wakes = await page.evaluate(() => window.__smoke.herdrWakes)
    if (JSON.stringify(wakes) !== JSON.stringify([{ paneId: 'p1' }])) return fail(`the wake sent ${JSON.stringify(wakes)}`)
    if ((await page.textContent('#herdr-sleeping-head')).includes('2 个')) return fail('the sleeping head was not re-read after a wake')
    // A refused wake keeps its row and draws Alma's message.
    await page.evaluate(() => { window.__smoke.herdrWakeFail = true })
    const second = page.locator('#herdr-sleeping-list .herdr-sleeping-row').first().locator('.herdr-sleeping-wake')
    await second.click()
    await second.click()
    const wakeRefused = await page.waitForFunction(() => {
      const error = document.querySelector('#herdr-sleeping-error')
      return error && !error.hidden && (error.textContent || '').includes('烟雾测试：唤醒失败')
        && document.querySelectorAll('#herdr-sleeping-list .herdr-sleeping-row').length === 1
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!wakeRefused) return fail('a refused wake was not explained or lost its row')
    // The 终端 tile counts the live roster only; sleeping panes never change it.
    const herdrTile = await page.textContent('#overview-strip .overview-tile[data-section="herdr-block"] .overview-count')
    if (herdrTile !== '2') return fail(`the 终端 tile is ${herdrTile}`)
    // The row wraps at both widths instead of clipping or widening the page.
    for (const width of [420, 320]) {
      await page.setViewportSize({ width, height: 760 })
      const fits = await page.evaluate(() => {
        const strip = document.querySelector('#overview-strip')
        const stripBox = strip.getBoundingClientRect()
        const rows = new Set([...strip.querySelectorAll('.overview-tile')].map(node => Math.round(node.getBoundingClientRect().top)))
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth
          && stripBox.right <= document.documentElement.clientWidth && rows.size > 1
          && [...strip.querySelectorAll('.overview-tile')].every(node => node.getBoundingClientRect().right <= stripBox.right + 0.5)
      })
      if (!fits) return fail(`the overview strip does not wrap cleanly at ${width}px`)
    }
    await page.setViewportSize({ width: 420, height: 760 })
    // The summary states the budget, what is running, and what blocks.
    const summary = await page.textContent('#orchestration-summary')
    if (!summary.includes('今日 $0.500 / $5.00') || !summary.includes('1 个运行中') || !summary.includes('1 条等待批准')) return fail(`the summary is ${summary}`)
    const titles = await page.locator('#runs-list .run-title').allTextContents()
    if (titles.join(',') !== '写文档,每日摘要') return fail(`the run order is ${titles.join(',')}`)
    const models = await page.locator('#dispatch-model option').allTextContents()
    if (models.join(',') !== 'Alma 默认,模型一') return fail(`the model options are ${models.join(',')}`)
    // An empty task never reaches the worker.
    await page.click('#dispatch-submit')
    if (!(await page.textContent('#dispatch-error')).includes('先写下')) return fail('an empty task was accepted')
    if ((await asked('alma.personal.dispatch')).length) return fail('an empty task reached the worker')
    // A dispatched task starts a run at the top of the list and clears the form.
    await page.fill('#dispatch-task', '整理今天的邮件')
    await page.fill('#dispatch-title', '邮件整理')
    await page.selectOption('#dispatch-model', 'p:m1')
    await page.click('#dispatch-submit')
    const dispatched = await page.waitForFunction(() => document.querySelector('#runs-list .run-title')?.textContent === '邮件整理', null, { timeout: 5000 }).then(() => true, () => false)
    if (!dispatched) return fail('the dispatched run did not appear')
    const dispatchCall = (await asked('alma.personal.dispatch')).at(-1)?.[1]
    if (dispatchCall?.task !== '整理今天的邮件' || dispatchCall?.title !== '邮件整理' || dispatchCall?.model !== 'p:m1') return fail(`dispatch sent ${JSON.stringify(dispatchCall)}`)
    if ((await page.inputValue('#dispatch-task')) !== '') return fail('the task box was not cleared')
    // Guidance opens under the running row, focuses its input, refuses empty text, and sends Enter.
    await page.getByRole('button', { name: '跟进 写文档' }).click()
    const steerOpen = await page.waitForFunction(() => document.querySelector('#runs-list .run-steer input') === document.activeElement, null, { timeout: 5000 }).then(() => true, () => false)
    if (!steerOpen) return fail('the steer form did not open with the input focused')
    await page.getByRole('button', { name: '发送跟进给 写文档' }).click()
    if (!(await page.textContent('#runs-list .run-steer-error')).includes('先写下')) return fail('empty guidance was accepted')
    if ((await asked('alma.personal.steer')).length) return fail('empty guidance reached the worker')
    await page.fill('#runs-list .run-steer input', '先补一段测试说明')
    await page.press('#runs-list .run-steer input', 'Enter')
    const steerClosed = await page.waitForFunction(() => !document.querySelector('#runs-list .run-steer'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!steerClosed) return fail('the steer form stayed open after sending')
    const steerCall = (await asked('alma.personal.steer')).at(-1)?.[1]
    if (steerCall?.runId !== 'r1' || steerCall?.text !== '先补一段测试说明') return fail(`steer sent ${JSON.stringify(steerCall)}`)
    // Stopping is two clicks: the first only arms the button.
    const stop = page.getByRole('button', { name: '停止 写文档' })
    await stop.click()
    if (!(await stop.textContent()).includes('确认停止')) return fail('the first click did not ask to confirm')
    if ((await asked('alma.personal.stop')).length) return fail('the first click already stopped the run')
    await stop.click()
    const stopped = await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('#runs-list .run-row')].find(item => item.querySelector('.run-title')?.textContent === '写文档')
      return row?.querySelector('.run-status')?.textContent === '已停止'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!stopped) return fail('the row still reads running after stopping')
    if ((await asked('alma.personal.stop')).at(-1)?.[1]?.runId !== 'r1') return fail('the stop did not name the run')
    // An approval is allowed from its card, and the block goes when none remain.
    await page.click('#personal-approvals .approval-allow')
    const decided = await page.waitForFunction(() => document.querySelector('#personal-approvals-block')?.hidden === true, null, { timeout: 5000 }).then(() => true, () => false)
    if (!decided) return fail('the approval block stayed after allowing it')
    if ((await asked('alma.personal.decide')).at(-1)?.[1]?.approve !== true) return fail('the approval was not allowed')
    // A run's row opens its conversation in Alma's own window.
    await page.locator('#runs-list .run-row', { hasText: '每日摘要' }).locator('.run-main').click()
    if ((await asked('alma.thread.open')).at(-1)?.[1]?.threadId !== 't2') return fail('the run did not open its thread')
    // 今日 draws Alma's own day beside the runs: the summary, the attention row with its retries and
    // reason, and the quiet list collapsed until it is opened.
    const todaySummary = await page.textContent('#today-summary')
    if (!todaySummary.includes('2026-12-03') || !todaySummary.includes('近 7 天')
      || !todaySummary.includes('1 条需要你') || !todaySummary.includes('1 条已完成')) return fail(`the today summary is ${todaySummary}`)
    if ((await page.textContent('#today-attention .today-badge')) !== '失败') return fail('the attention badge is not 失败')
    if (!(await page.textContent('#today-attention .today-meta')).includes('失败 3 次')) return fail('the attention row does not show its retries')
    if (!(await page.textContent('#today-attention .today-summary')).includes('模型过载')) return fail('the attention row does not show its reason')
    if ((await page.textContent('#today-quiet-summary')) !== '安静完成 1 条（Nothing to report）') return fail('the quiet summary does not state its count')
    if (await page.locator('#today-quiet-block').evaluate(details => details.open)) return fail('the quiet list is not collapsed')
    await page.click('#today-quiet-summary')
    const quietOpen = await page.waitForFunction(() => document.querySelector('#today-quiet-block')?.open === true
      && document.querySelectorAll('#today-quiet .today-row').length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!quietOpen) return fail('the quiet list did not expand')
    // 打开 reuses the same request the runs use, with this row's own thread.
    await page.click('#today-attention .today-open')
    if ((await asked('alma.thread.open')).at(-1)?.[1]?.threadId !== 'ta-t1') return fail('the today row did not open its thread')
    // A read with nothing in it hides the block again.
    await page.evaluate(() => {
      window.__smoke.orchestration.today = { date: '2026-12-03', days: 7, running: 0, attention: [], items: [], quiet: [] }
    })
    await page.click('#orchestration-refresh')
    const todayHidden = await page.waitForFunction(() => document.querySelector('#today-block')?.hidden === true
      || document.querySelector('#today-empty')?.hidden === false, null, { timeout: 5000 }).then(() => true, () => false)
    if (!todayHidden) return fail('the empty today block stayed visible')
    // With nothing to report the block is hidden, so the 需处理 tile must not jump into a hidden
    // section: it reads 0 and is disabled rather than offering a dead target.
    const emptyTodayTile = await page.$eval('#overview-strip .overview-tile[data-section="today-block"]', node => ({ count: node.querySelector('.overview-count')?.textContent, disabled: node.disabled }))
    if (emptyTodayTile.count !== '0' || !emptyTodayTile.disabled) return fail(`the 需处理 tile after an empty day is ${JSON.stringify(emptyTodayTile)}`)
    // 心跳 draws Alma's service state and the read-only patrol, then saves only the field changed.
    const heartbeatState = await page.waitForFunction(() => document.querySelector('#heartbeat-state')?.textContent === '服务运行中 · 已暂停', null, { timeout: 5000 }).then(() => true, () => false)
    if (!heartbeatState) return fail(`the heartbeat state is ${await page.textContent('#heartbeat-state')}`)
    const heartbeatMeta = await page.textContent('#heartbeat-meta')
    if (!heartbeatMeta.includes('群巡逻：已启用') || !heartbeatMeta.includes('冷却 30 分')
      || !heartbeatMeta.includes('静默 5 分') || !heartbeatMeta.includes('每次最多 3 组')) return fail(`the patrol meta is ${heartbeatMeta}`)
    await page.fill('#heartbeat-interval', '45')
    await page.click('#heartbeat-save')
    const heartbeatSaved = await page.waitForFunction(() => (document.querySelector('#heartbeat-meta')?.textContent || '').includes('已保存心跳设置'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!heartbeatSaved) return fail('the heartbeat save left no notice')
    const heartbeatWrite = await page.evaluate(() => window.__smoke.heartbeatWrites.at(-1))
    if (JSON.stringify(heartbeatWrite) !== JSON.stringify({ intervalMinutes: 45 })) return fail(`heartbeat save sent ${JSON.stringify(heartbeatWrite)}`)
    if ((await page.evaluate(() => window.__smoke.heartbeat.intervalMinutes)) !== 45) return fail('the heartbeat did not update in Alma')
    if ((await page.inputValue('#heartbeat-interval')) !== '45') return fail('the saved interval did not stay in the form')
    // A refused save keeps the typed value and explains itself.
    await page.evaluate(() => { window.__smoke.heartbeatFail = true })
    await page.fill('#heartbeat-interval', '60')
    await page.click('#heartbeat-save')
    const heartbeatRefused = await page.waitForFunction(() => {
      const error = document.querySelector('#heartbeat-error')
      return error && !error.hidden && (error.textContent || '').includes('烟雾测试：保存心跳失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!heartbeatRefused) return fail('a refused heartbeat save was not explained')
    if ((await page.inputValue('#heartbeat-interval')) !== '60') return fail('a refused heartbeat save lost the typed value')
    // An out-of-range interval is refused in the form and never reaches the worker.
    const heartbeatWritesBefore = await page.evaluate(() => window.__smoke.heartbeatWrites.length)
    await page.fill('#heartbeat-interval', '0')
    await page.click('#heartbeat-save')
    const heartbeatLocal = await page.waitForFunction(() => (document.querySelector('#heartbeat-error')?.textContent || '').includes('心跳间隔需要在 1 到 1440 分钟之间'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!heartbeatLocal) return fail('an out-of-range interval was not refused locally')
    if ((await page.evaluate(() => window.__smoke.heartbeatWrites.length)) !== heartbeatWritesBefore) return fail('an out-of-range interval reached the worker')
    await page.click('#close-orchestration')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('the dialog did not close')
    // 循环 and MCP are detail handoffs: each ends 编排 first, so the detail dialog is never stacked
    // under a still-open modal.
    const reopen = async () => {
      await page.evaluate(() => document.getElementById('open-orchestration').click())
      return page.waitForFunction(() => document.querySelector('#orchestration-dialog')?.open
        && document.querySelectorAll('#overview-strip .overview-tile').length === 12
        && document.querySelector('#overview-strip .overview-tile[data-section="loops-dialog"] .overview-count')?.textContent === '2', null, { timeout: 5000 }).then(() => true, () => false)
    }
    if (!(await reopen())) return fail('编排 did not reopen for the detail jump')
    await page.click('#overview-strip .overview-tile[data-section="loops-dialog"]')
    const loopsJump = await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open
      && document.querySelector('#loops-dialog')?.open
      && document.activeElement === document.querySelector('#close-loops')
      && document.querySelectorAll('#loops-list .loops-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loopsJump) return fail('the 循环 tile did not replace 编排 with the loops dialog')
    for (const width of [420, 320]) {
      await page.setViewportSize({ width, height: 760 })
      const fits = await page.evaluate(() => {
        const box = document.querySelector('#loops-dialog').getBoundingClientRect()
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth && box.left >= 0 && box.right <= document.documentElement.clientWidth
      })
      if (!fits) return fail(`the loops detail dialog does not fit ${width}px`)
    }
    await page.click('#close-loops')
    if (await page.locator('#loops-dialog[open]').count()) return fail('the loops dialog did not close')
    await page.setViewportSize({ width: 420, height: 760 })
    if (!(await reopen())) return fail('编排 did not reopen after the loops jump')
    await page.click('#overview-strip .overview-tile[data-section="mcp-dialog"]')
    const mcpJump = await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open
      && document.querySelector('#mcp-dialog')?.open
      && document.activeElement === document.querySelector('#close-mcp')
      && document.querySelectorAll('#mcp-list .mcp-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!mcpJump) return fail('the MCP tile did not replace 编排 with the MCP dialog')
    for (const width of [420, 320]) {
      await page.setViewportSize({ width, height: 760 })
      const fits = await page.evaluate(() => {
        const box = document.querySelector('#mcp-dialog').getBoundingClientRect()
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth && box.left >= 0 && box.right <= document.documentElement.clientWidth
      })
      if (!fits) return fail(`the MCP detail dialog does not fit ${width}px`)
    }
    await page.click('#close-mcp')
    if (await page.locator('#mcp-dialog[open]').count()) return fail('the MCP dialog did not close')
    await page.setViewportSize({ width: 420, height: 760 })
    // A reload whose orchestration read is empty still draws the strip: the counts it does not know
    // read —, those tiles are disabled, and the page throws nothing.
    await page.goto(`${origin}/chat.html?mode=orchestration&emptyOrchestration=1`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    await page.evaluate(() => { window.__smoke.overviewFails = { loops: true, subagents: true, mcp: true } })
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    const emptyReady = await page.waitForFunction(() => document.querySelectorAll('#overview-strip .overview-tile').length === 12
      && document.querySelector('#overview-strip .overview-tile[data-section="heartbeat-block"]')?.disabled === false, null, { timeout: 5000 }).then(() => true, () => false)
    if (!emptyReady) return fail('the overview strip did not draw without an orchestration read')
    const emptyCounts = await page.$$eval('#overview-strip .overview-tile[data-section]', nodes => Object.fromEntries(nodes.map(node => [node.dataset.section, {
      count: node.querySelector('.overview-count')?.textContent,
      disabled: node.disabled
    }])))
    const readsUnknown = (sections, disabled) => sections.every(section => emptyCounts[section]?.count === '—' && emptyCounts[section]?.disabled === disabled)
    if (!readsUnknown(['runs-block', 'personal-approvals-block', 'today-block'], true)) return fail(`an unread tile does not read — and disable: ${JSON.stringify(emptyCounts)}`)
    // The detail entry points stay enabled even when their count is unknown, and the MCP tile still
    // opens its dialog.
    if (!readsUnknown(['loops-dialog', 'agents-block', 'mcp-dialog'], false)) return fail(`an unknown detail tile was disabled: ${JSON.stringify(emptyCounts)}`)
    await page.click('#overview-strip .overview-tile[data-section="mcp-dialog"]')
    const unknownMcpJump = await page.waitForFunction(() => !document.querySelector('#orchestration-dialog')?.open
      && document.querySelector('#mcp-dialog')?.open
      && document.querySelectorAll('#mcp-list .mcp-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!unknownMcpJump) return fail('an unknown MCP count blocked its detail dialog')
    await page.click('#close-mcp')
    console.log(`ok    ${label}: summary, dispatch, steer, two-click stop, approval and open-thread reach the worker; 总览 draws twelve tiles, keeps focus across a refresh, jumps to 子代理 and hands 循环/MCP off to their dialogs, and reads — without disabling those entry points`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// 项目任务 sits beside 后台派发: it creates a conversation in an explicitly chosen project and starts
// it there through alma.thread.create + alma.send. The personal budget must not gate it; a created
// conversation joins the directory at once and its receipt opens it through normal navigation; a
// provider-qualified answer is only folded into the request when it is unambiguous; an ambiguous
// create and an unconfirmed send each keep the draft without a duplicate on the next press.
async function checkProjectTask() {
  const label = 'projectTask'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  // At this width the open directory covers the toggle, so only press it when it is closed.
  const revealExplorer = async () => {
    if ((await page.getAttribute('#show-explorer', 'aria-expanded')) !== 'true') await page.click('#show-explorer')
  }
  try {
    await page.goto(`${origin}/chat.html?mode=orchestration`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], [
      { id: 'w1', name: '项目甲', path: '/tmp/alpha', default: true, extra: false },
      { id: 'w2', name: '项目乙', path: '/tmp/beta', default: false, extra: false },
      { id: 'wx', name: '已归档', path: '/tmp/archived', default: false, extra: true }
    ]))
    // A composer draft typed before the dialog must survive a project task.
    await page.fill('#draft', '未发送的草稿')
    await revealExplorer()
    await page.click('#open-orchestration')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#runs-list .run-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the orchestration dialog did not load')
    // The workbench is on 全部会话, so the catalog does not supply an implicit dispatch target.
    const projects = await page.$$eval('#project-task-project option', nodes => nodes.map(node => [node.value, node.textContent]))
    if (JSON.stringify(projects) !== JSON.stringify([['', '选择项目'], ['w1', '项目甲'], ['w2', '项目乙']])) return fail(`the project choices are ${JSON.stringify(projects)}`)
    if ((await page.inputValue('#project-task-project')) !== '') return fail('a project was selected from the catalog without a current project')
    await page.selectOption('#project-task-project', 'w1')
    const models = await page.locator('#project-task-model option').allTextContents()
    if (models.join(',') !== 'Alma 默认,模型一') return fail(`the project model options are ${models.join(',')}`)
    // The personal runtime's budget gates 后台派发 only: the project task stays available.
    await page.evaluate(() => { window.__smoke.orchestration.budget = { spentUsd: 6, budgetUsd: 5, over: true } })
    await page.click('#orchestration-refresh')
    const gated = await page.waitForFunction(() => document.querySelector('#dispatch-submit')?.disabled === true, null, { timeout: 5000 }).then(() => true, () => false)
    if (!gated) return fail('the budget did not disable 后台派发')
    if (await page.locator('#project-task-submit').isDisabled()) return fail('the personal budget gated the project task')
    // An empty task never reaches the worker.
    await page.click('#project-task-submit')
    if (!(await page.textContent('#project-task-error')).includes('先写下')) return fail('an empty project task was accepted')
    if ((await asked('alma.thread.create')).length) return fail('an empty project task reached the worker')
    // One task creates exactly one conversation in the chosen project, sends the task there, and
    // leaves a receipt. The send is held so a double press and a close attempt can be made while
    // it is still loading; neither may create another conversation or close the dialog.
    await page.evaluate(() => { window.__smoke.projectSendModel = 'm1'; window.__smoke.projectSendHold = true })
    await page.selectOption('#project-task-project', 'w2')
    await page.selectOption('#project-task-model', 'p:m1')
    await page.fill('#project-task-title', '登录修复')
    await page.fill('#project-task-text', '修好登录页的报错')
    await page.click('#project-task-submit')
    const held = await page.waitForFunction(() => (window.__smoke.projectSends || []).length === 1
      && document.querySelector('#project-task-submit')?.textContent === '发送中…', null, { timeout: 5000 }).then(() => true, () => false)
    if (!held) return fail('the project task did not reach its send')
    await page.evaluate(() => document.querySelector('#project-task-form').requestSubmit())
    if ((await page.evaluate(() => window.__smoke.projectCreates.length)) !== 1) return fail('a double submit created a second conversation')
    await page.click('#close-orchestration')
    if (!(await page.locator('#orchestration-dialog[open]').count())) return fail('the dialog closed while the project task was sending')
    await page.evaluate(() => window.__smoke.releaseProjectSend())
    const receipt = await page.waitForFunction(() => document.querySelector('#project-task-receipt .project-task-receipt-title')?.textContent === '已开始「登录修复」', null, { timeout: 5000 }).then(() => true, () => false)
    if (!receipt) return fail('the project task left no receipt')
    await page.evaluate(() => { window.__smoke.projectSendHold = false })
    const createCall = (await asked('alma.thread.create')).at(-1)?.[1]
    if (JSON.stringify(createCall) !== JSON.stringify({ title: '登录修复', workspaceId: 'w2', model: 'p:m1' })) return fail(`create sent ${JSON.stringify(createCall)}`)
    const sendCall = (await asked('alma.send')).at(-1)?.[1]
    if (JSON.stringify(sendCall) !== JSON.stringify({ threadId: 'pt1', prompt: '修好登录页的报错', projectTaskTitle: '登录修复', model: 'p:m1' })) return fail(`send sent ${JSON.stringify(sendCall)}`)
    if ((await page.inputValue('#project-task-text')) !== '' || (await page.inputValue('#project-task-title')) !== '') return fail('a delivered task stayed in the form')
    if ((await page.inputValue('#draft')) !== '未发送的草稿') return fail('the project task overwrote the composer draft')
    // A provider-qualified request answered with the bare key is the same model, not a fallback.
    const receiptText = await page.textContent('#project-task-receipt')
    if (receiptText.includes('实际使用')) return fail(`an equivalent model was reported as a fallback: ${receiptText}`)
    // The created conversation joins the directory immediately.
    const listed = await page.evaluate(() => [...document.querySelectorAll('nav .nav-item .label')].map(node => node.textContent))
    if (!listed.includes('登录修复')) return fail(`the created conversation is not in the directory: ${JSON.stringify(listed)}`)
    await page.click('#close-orchestration')
    await page.evaluate(() => {
      // A fixed stamp keeps the result's key stable for the restart check further down.
      const results = [{ id: 'pt1', kind: 'project', threadId: 'pt1', title: '登录修复', status: 'done', error: '', completedAt: 1 }]
      window.__smoke.dispatchResults = results
      window.__smoke.pushEvent('alma.dispatch.results', results)
    })
    await page.locator('#dispatch-unread').waitFor({ state: 'visible', timeout: 5000 })
    if (await page.textContent('#dispatch-unread') !== '1') return fail('completion did not set the unread count')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('completion reopened the dialog')
    if ((await page.inputValue('#draft')) !== '未发送的草稿') return fail('completion overwrote the composer draft')
    if ((await asked('alma.history')).some(([, input]) => input.threadId === 'pt1')) return fail('completion opened the conversation on its own')
    await revealExplorer()
    await page.click('#open-orchestration')
    if (await page.locator('#dispatch-unread').isVisible()) return fail('opening the dialog did not clear the unread count')
    if (await page.textContent('#project-task-receipt .project-task-receipt-title') !== '已完成「登录修复」') return fail('completion did not update the receipt')
    await page.locator('#dispatch-results-list').getByRole('button', { name: '在 Orca 中查看：登录修复' }).click()
    const opened = await page.waitForFunction(() => document.querySelector('#orchestration-dialog')?.open === false
      && document.querySelector('#title')?.textContent === '登录修复', null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the result did not open the conversation in the workbench')
    // The receipt keeps its own outcome: once its row has aged out of the capped recent list, a
    // finished task must not read as 已开始 again. Opening a result closes the directory at this
    // width, so the toggle must be revealed before it can be pressed.
    await revealExplorer()
    await page.click('#open-orchestration')
    await page.evaluate(() => {
      const others = Array.from({ length: 12 }, (_, index) => ({ id: `other-${index}`, kind: 'personal', threadId: `other-${index}`, title: `其他 ${index}`, status: 'done', error: '', completedAt: Date.now() + index }))
      window.__smoke.dispatchResults = others
      window.__smoke.pushEvent('alma.dispatch.results', others)
    })
    await page.waitForFunction(() => document.querySelectorAll('#dispatch-results-list .dispatch-result-row').length === 12, null, { timeout: 5000 })
    if (await page.textContent('#project-task-receipt .project-task-receipt-title') !== '已完成「登录修复」') return fail('the receipt lost its outcome when its row left the recent list')
    // Leave the dialog as the rest of this check expects to find it.
    await page.click('#close-orchestration')
    // An already-read result is not news again after a restart: the read state is persisted.
    // The harness serves a fresh shim per page load, so a restart is a new page seeded with the
    // key this frame wrote.
    const seenKeys = await page.evaluate(() => window.__smoke.storage.get('alma.dispatch.seen.v1'))
    if (!Array.isArray(seenKeys) || !seenKeys.some(key => key.startsWith('project:pt1:'))) return fail(`the read result was not persisted: ${JSON.stringify(seenKeys)}`)
    const reopened = await browser.newPage({ viewport: { width: 420, height: 760 } })
    reopened.on('pageerror', error => errors.push(error.message))
    try {
      await reopened.goto(`${origin}/chat.html?mode=orchestration&seen=${encodeURIComponent(seenKeys.find(key => key.startsWith('project:pt1:')))}`, { waitUntil: 'load' })
      await reopened.evaluate(() => {
        const results = [{ id: 'pt1', kind: 'project', threadId: 'pt1', title: '登录修复', status: 'done', error: '', completedAt: 1 }]
        window.__smoke.dispatchResults = results
        window.__smoke.pushEvent('alma.dispatch.results', results)
      })
      if (await reopened.locator('#dispatch-unread').isVisible()) return fail('an already-read result was announced again after a restart')
      // A genuinely new result on the same restarted frame is still announced.
      await reopened.evaluate(() => {
        const fresh = [{ id: 'pt2', kind: 'project', threadId: 'pt2', title: '新任务', status: 'done', error: '', completedAt: 2 }]
        window.__smoke.dispatchResults = fresh
        window.__smoke.pushEvent('alma.dispatch.results', fresh)
      })
      if (await reopened.textContent('#dispatch-unread') !== '1') return fail('a new result was not announced after a restart')
    } finally {
      await reopened.close()
    }
    // A different model Alma really used is named beside the request.
    await revealExplorer()
    await page.click('#open-orchestration')
    await page.waitForFunction(() => document.querySelectorAll('#runs-list .run-row').length === 2, null, { timeout: 5000 })
    await page.evaluate(() => { window.__smoke.projectSendModel = 'q:m9' })
    await page.selectOption('#project-task-model', 'p:m1')
    await page.fill('#project-task-text', '第二件事')
    await page.click('#project-task-submit')
    const fallback = await page.waitForFunction(() => (document.querySelector('#project-task-receipt')?.textContent || '').includes('实际使用 q:m9'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!fallback) return fail(`a real fallback was not named: ${await page.textContent('#project-task-receipt')}`)
    // Two provider-qualified keys with the same bare name are different models: `p:m1` answered with
    // `q:m1` is a fallback, not an equivalent spelling, though `m1` alone would have matched.
    await page.evaluate(() => { window.__smoke.projectSendModel = 'q:m1' })
    await page.fill('#project-task-text', '同键不同供应商')
    await page.click('#project-task-submit')
    const qualified = await page.waitForFunction(() => (document.querySelector('#project-task-receipt')?.textContent || '').includes('实际使用 q:m1'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!qualified) return fail(`two provider-qualified models sharing a bare key were treated as the same: ${await page.textContent('#project-task-receipt')}`)
    // Asking for Alma's default still names the model Alma reports it used.
    await page.evaluate(() => { window.__smoke.projectSendModel = 'p:m1' })
    await page.selectOption('#project-task-model', '')
    await page.fill('#project-task-text', '默认模型的任务')
    await page.click('#project-task-submit')
    const defaulted = await page.waitForFunction(() => (document.querySelector('#project-task-receipt')?.textContent || '').includes('Alma 使用 模型一'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!defaulted) return fail(`a default-model request did not show the model Alma reported: ${await page.textContent('#project-task-receipt')}`)
    if ((await page.textContent('#project-task-receipt')).includes('实际使用')) return fail('an answer to the default-model request was reported as a fallback')
    // An unconfirmed send keeps the thread and the task, offers opening it, and a second press does
    // not create another conversation or send again.
    await page.evaluate(() => { window.__smoke.projectSendModel = undefined; window.__smoke.projectSendFail = true })
    await page.fill('#project-task-title', '推送失败')
    await page.fill('#project-task-text', '保留这段任务文字')
    await page.click('#project-task-submit')
    // The receipt belongs to the failed task, not to the previous success: its new conversation is
    // what the box names and opens.
    const pending = await page.waitForFunction(() => {
      const title = document.querySelector('#project-task-receipt .project-task-receipt-title')?.textContent || ''
      return title.includes('会话「推送失败」') && title.includes('任务发送未确认')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!pending) return fail(`an unconfirmed send did not expose its new conversation: ${await page.textContent('#project-task-receipt')}`)
    if ((await page.inputValue('#project-task-text')) !== '保留这段任务文字') return fail('an unconfirmed send lost the task text')
    if (!(await page.textContent('#project-task-form .dispatch-hint')).includes('不会自动重试')) return fail('the hint does not explain the unconfirmed send')
    const beforeRetry = await page.evaluate(() => ({ creates: window.__smoke.projectCreates.length, sends: window.__smoke.projectSends.length }))
    await page.evaluate(() => document.querySelector('#project-task-form').requestSubmit())
    const afterRetry = await page.evaluate(() => ({ creates: window.__smoke.projectCreates.length, sends: window.__smoke.projectSends.length }))
    if (afterRetry.creates !== beforeRetry.creates || afterRetry.sends !== beforeRetry.sends) return fail('a second press after an unconfirmed send created or sent again')
    if (!(await page.textContent('#project-task-error')).includes('先打开它确认')) return fail('a second press after an unconfirmed send was not explained')
    // Closing and reopening keeps the draft and the unresolved receipt.
    await page.click('#close-orchestration')
    await revealExplorer()
    await page.click('#open-orchestration')
    await page.waitForFunction(() => document.querySelectorAll('#runs-list .run-row').length === 2, null, { timeout: 5000 })
    if ((await page.inputValue('#project-task-text')) !== '保留这段任务文字') return fail('reopening lost the unconfirmed draft')
    if (!(await page.locator('#project-task-receipt .project-task-new').count())) return fail('reopening lost the unresolved receipt')
    // 开始新任务 is the explicit reset: the receipt goes, the task stays, and the next press creates.
    await page.click('#project-task-receipt .project-task-new')
    if (await page.locator('#project-task-receipt .project-task-receipt-title').count()) return fail('开始新任务 did not clear the receipt')
    await page.click('#project-task-submit')
    const restarted = await page.waitForFunction(() => (document.querySelector('#project-task-receipt .project-task-receipt-title')?.textContent || '').startsWith('已开始'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!restarted) return fail('a genuinely new task did not start after 开始新任务')
    // A failed create is ambiguous: the draft stays, the error points at the project/catalog, and
    // the button asks for a deliberate second press. A retry creates exactly one conversation.
    await page.evaluate(() => { window.__smoke.projectCreateFail = true })
    await page.fill('#project-task-text', '创建失败的任务')
    const beforeCreate = await page.evaluate(() => ({ creates: window.__smoke.projectCreates.length, threads: window.__smoke.projectThreads.length, sends: window.__smoke.projectSends.length }))
    await page.click('#project-task-submit')
    const ambiguous = await page.waitForFunction(() => (document.querySelector('#project-task-error')?.textContent || '').includes('创建会话未确认'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!ambiguous) return fail('an ambiguous create was not explained')
    if ((await page.inputValue('#project-task-text')) !== '创建失败的任务') return fail('an ambiguous create lost the draft')
    if ((await page.textContent('#project-task-submit')) !== '确认再建一次') return fail('an ambiguous create did not ask for a deliberate retry')
    const failedCreate = await page.evaluate(() => ({ creates: window.__smoke.projectCreates.length, threads: window.__smoke.projectThreads.length, sends: window.__smoke.projectSends.length }))
    if (failedCreate.creates !== beforeCreate.creates + 1 || failedCreate.threads !== beforeCreate.threads || failedCreate.sends !== beforeCreate.sends) return fail(`an ambiguous create left ${JSON.stringify(failedCreate)}`)
    await page.click('#project-task-submit')
    const recovered = await page.waitForFunction(() => (document.querySelector('#project-task-receipt .project-task-receipt-title')?.textContent || '').startsWith('已开始'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!recovered) return fail('a deliberate retry after an ambiguous create did not start')
    const afterCreate = await page.evaluate(() => ({ threads: window.__smoke.projectThreads.length, sends: window.__smoke.projectSends.length }))
    if (afterCreate.threads !== beforeCreate.threads + 1 || afterCreate.sends !== beforeCreate.sends + 1) return fail(`the deliberate retry left ${JSON.stringify(afterCreate)}`)
    // A conversation Alma created outside the chosen project is kept and openable, but the task is
    // not sent there: the error names the mismatch and the receipt says nothing was sent.
    await page.evaluate(() => {
      window.__smoke.projectCreateWorkspace = 'wx'
      window.__smoke.projectSendModel = undefined
    })
    const beforeMismatch = await page.evaluate(() => ({ creates: window.__smoke.projectCreates.length, threads: window.__smoke.projectThreads.length, sends: window.__smoke.projectSends.length }))
    await page.fill('#project-task-title', '走错项目')
    await page.fill('#project-task-text', '不要发到别的项目')
    await page.click('#project-task-submit')
    const mismatch = await page.waitForFunction(() => (document.querySelector('#project-task-error')?.textContent || '').includes('另一个项目'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!mismatch) return fail('a conversation created outside the chosen project was not explained')
    const afterMismatch = await page.evaluate(() => ({ creates: window.__smoke.projectCreates.length, threads: window.__smoke.projectThreads.length, sends: window.__smoke.projectSends.length }))
    if (afterMismatch.creates !== beforeMismatch.creates + 1 || afterMismatch.threads !== beforeMismatch.threads + 1) return fail(`a mismatched create left ${JSON.stringify(afterMismatch)}`)
    if (afterMismatch.sends !== beforeMismatch.sends) return fail('a conversation created outside the chosen project still received the task')
    if ((await page.inputValue('#project-task-text')) !== '不要发到别的项目') return fail('a mismatched create lost the draft')
    if (!(await page.textContent('#project-task-receipt')).includes('任务未发送')) return fail(`a mismatched create did not say nothing was sent: ${await page.textContent('#project-task-receipt')}`)
    if (!(await page.locator('#project-task-receipt .project-task-open').count())) return fail('a mismatched create kept no conversation reference')
    const mismatchedNav = await page.evaluate(() => [...document.querySelectorAll('nav .nav-item .label')].map(node => node.textContent))
    if (!mismatchedNav.includes('走错项目')) return fail('a mismatched conversation was not added to the directory')
    await page.click('#project-task-receipt .project-task-new')
    await page.selectOption('#project-task-project', 'w2')
    await page.evaluate(() => window.__smoke.pushCatalog([], [
      { id: 'w1', name: '项目甲', path: '/tmp/alpha', default: true, extra: false }
    ]))
    await page.waitForFunction(() => document.querySelector('#project-task-project').value === '')
    await page.click('#project-task-submit')
    if (!(await page.textContent('#project-task-error')).includes('请选择一个可用的项目')) return fail('the removed project did not require a new selection')
    if ((await asked('alma.thread.create')).length !== afterMismatch.creates) return fail('the task was silently rerouted to another project')
    if ((await page.inputValue('#project-task-text')) !== '不要发到别的项目') return fail('refreshing the project choices lost the draft')
    await page.click('#close-orchestration')
    console.log(`ok    ${label}: project/model routing, budget independence, receipt navigation, model reporting, and recovery without duplicate or misrouted tasks`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// 编排 follows the catalog and pending requests across projects without a manual refresh.
async function checkProjectThreads() {
  const label = 'projectThreads'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const list = page.locator('#project-threads-list')
  const rows = list.locator('.project-thread-row')
  const status = page.locator('#project-threads-status')
  const tile = page.locator('#overview-strip [data-focus-key="overview:project-threads"]')
  const headingFocused = () => page.evaluate(() => document.activeElement?.id === 'project-threads-heading')
  const plainTile = () => tile.evaluate(node => node.querySelector('.overview-count')?.textContent === '0'
    && (node.matches(':disabled') || (node.tabIndex < 0 && !node.matches('button, a, [role="button"]'))))
  const push = (name, payload) => page.evaluate(([event, data]) => window.__smoke.pushEvent(event, data), [name, payload])
  const pushCatalog = (threads, projects) => page.evaluate(([catalogThreads, workspaces]) => {
    // The same orchestration shim that reads a dispatched project task's history serves these rows.
    window.__smoke.projectThreads = catalogThreads
    window.__smoke.pushCatalog(catalogThreads, workspaces)
  }, [threads, projects])
  const expectRows = async (...expected) => {
    const actual = await rows.allTextContents()
    if (actual.length === expected.length && expected.every(([title, project, ...badges], index) => {
      const text = actual[index]
      const shownBadges = (text.match(/等待审批|等待回答|运行中/g) || []).sort()
      return text.includes(title) && text.includes(project) && JSON.stringify(shownBadges) === JSON.stringify(badges.sort())
    })) return true
    fail(`expected queue rows ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    return false
  }
  const projects = [
    { id: 'w1', name: '项目甲', path: '/tmp/alpha', default: true, extra: false },
    { id: 'w2', name: '项目乙', path: '/tmp/beta', default: false, extra: false }
  ]
  const thread = (id, title, workspaceId, busy, updatedAt = 1700000000000) => ({
    id, title, workspaceId, busy, updatedAt, model: null,
    favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null
  })
  const running = thread('queue-running', `发布检查 ${'long-component-name'.repeat(8)}`, 'w1', true, 1700000000010)
  const waiting = thread('queue-waiting', '选择发布范围', 'w2', false)
  const idle = thread('queue-idle', '尚未开始的会话', 'w2', false)
  const threads = [running, waiting, idle,
    thread('queue-unfiled', '未分组的会话', null, true),
    thread('queue-unassigned', '无项目的会话', '', true),
    thread('queue-unknown', '未知项目的会话', 'missing', true)
  ]
  const approval = {
    requestId: 'queue-approval', threadId: waiting.id, source: 'bash', title: '批准项目检查',
    message: '检查项目', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning', tool: 'ls', rememberCommand: null
  }
  const secondApproval = { ...approval, requestId: 'queue-approval-2' }
  const question = {
    requestId: 'queue-question', threadId: waiting.id, source: 'tool', title: '发布范围',
    questions: [{ header: '范围', question: '选择范围？', multiSelect: false, allowCustom: true, secret: false, options: [{ label: '测试环境' }] }]
  }
  const runningRow = [running.title, '项目甲', '运行中']
  const waitingOpen = rows.filter({ hasText: waiting.title }).locator('.project-thread-open')
    .and(page.getByRole('button', { name: /^在 Orca 中打开/ }))
  try {
    await page.goto(`${origin}/chat.html?mode=orchestration`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    if (!(await page.getByRole('heading').and(page.locator('#project-threads-heading')).isVisible())) return fail('the queue heading did not appear')
    if (!/正在|连接/.test(await status.textContent())) return fail('the queue did not report that its catalog was loading')
    await pushCatalog([], projects)
    if (!(await expectRows())) return
    if (!/暂无|没有/.test(await status.textContent()) || !(await plainTile())) return fail('the empty queue did not show an empty status and a plain tile')
    await pushCatalog(threads, projects)
    if (!(await expectRows(runningRow))) return
    const renamedProjects = [projects[0], { ...projects[1], name: '项目乙改名' }]
    await push('alma.approval.show', approval)
    if (!(await expectRows([waiting.title, '项目乙', '等待审批'], runningRow))) return
    await pushCatalog(threads, renamedProjects)
    await push('alma.approval.show', secondApproval)
    await push('alma.question.show', question)
    if (!(await expectRows([waiting.title, '项目乙改名', '等待审批', '等待回答'], runningRow))) return
    if (!/2\s*[个条]/.test(await status.textContent()) || (await tile.locator('.overview-count').textContent()) !== '2') return fail('the list status and overview tile did not count two unique conversations')
    for (const width of [420, 320]) {
      await page.setViewportSize({ width, height: 760 })
      const fits = await list.evaluate(node => {
        const { left, right } = node.getBoundingClientRect()
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth
          && left >= 0 && right <= document.documentElement.clientWidth && node.scrollWidth <= node.clientWidth + 1
          && [...node.querySelectorAll('.project-thread-row, .project-thread-open')].every(element => {
            const box = element.getBoundingClientRect()
            return box.width > 0 && box.left >= left - 1 && box.right <= right + 1 && element.scrollWidth <= element.clientWidth + 1
          })
      })
      if (!fits) return fail(`the conversation queue overflowed at ${width}px`)
    }
    await page.setViewportSize({ width: 420, height: 760 })
    await tile.press('Enter')
    if (!(await headingFocused())) return fail('Enter on the queue tile did not focus the heading')
    await page.keyboard.press('Tab')
    if (!(await waitingOpen.evaluate(node => node === document.activeElement))) return fail('Tab from the queue heading did not reach the waiting conversation')
    await push('alma.approval.resolved', { requestId: approval.requestId, approved: true, action: 'allow_once' })
    if (!(await expectRows([waiting.title, '项目乙改名', '等待审批', '等待回答'], runningRow))) return
    await push('alma.approval.resolved', { requestId: secondApproval.requestId, approved: true, action: 'allow_once' })
    if (!(await expectRows([waiting.title, '项目乙改名', '等待回答'], runningRow))) return
    if (!(await waitingOpen.evaluate(node => node === document.activeElement))) return fail('resolving approvals moved focus away from the waiting conversation')
    const bothBusy = threads.map(item => item.id === waiting.id ? { ...item, busy: true } : item)
    await pushCatalog(bothBusy, renamedProjects)
    if (!(await expectRows([waiting.title, '项目乙改名', '等待回答'], runningRow))) return
    await push('alma.question.resolved', { requestId: question.requestId, action: 'accept' })
    if (!(await expectRows(runningRow, [waiting.title, '项目乙改名', '运行中']))) return
    if (!(await waitingOpen.evaluate(node => node === document.activeElement))) return fail('moving the resumed conversation down the queue dropped its focus')
    await pushCatalog(threads, renamedProjects)
    if (!(await expectRows(runningRow))) return
    if (!(await headingFocused())) return fail('removing the focused conversation did not return focus to the queue heading')
    // A snapshot can introduce a new blocker and clear it. A request with no catalog thread adds no row.
    await push('alma.approval.list', [{ ...approval, threadId: idle.id }, { ...secondApproval, threadId: 'not-in-catalog' }])
    if (!(await expectRows([idle.title, '项目乙改名', '等待审批'], runningRow))) return
    await push('alma.approval.list', [])
    if (!(await expectRows(runningRow))) return
    await push('alma.question.list', [{ ...question, threadId: idle.id }])
    if (!(await expectRows([idle.title, '项目乙改名', '等待回答'], runningRow))) return
    await push('alma.question.resolved', { requestId: question.requestId, action: 'accept' })
    if (!(await expectRows(runningRow))) return
    await push('alma.question.list', [{ ...question, threadId: idle.id }])
    if (!(await expectRows([idle.title, '项目乙改名', '等待回答'], runningRow))) return
    await pushCatalog(threads, [projects[0]])
    if (!(await expectRows(runningRow))) return
    // The worker publishes a fresh catalog with busy=false after generation completes.
    const completed = threads.map(item => item.id === running.id ? { ...item, busy: false } : item)
    await tile.focus()
    await pushCatalog(completed, [projects[0]])
    if (!(await expectRows())) return
    if (!(await plainTile()) || !(await headingFocused())) return fail('completion did not turn the focused tile plain and move focus to the queue heading')
    await push('alma.connection', { online: false, error: '烟雾测试：连接中断' })
    if (!/离线|连接中断|无法连接/.test(await status.textContent())) return fail('the queue did not report a lost connection')
    // Reconnect with the second project and use Space to open a waiting thread from that project.
    await pushCatalog(completed, renamedProjects)
    await push('alma.question.list', [question])
    if (!(await expectRows([waiting.title, '项目乙改名', '等待回答']))) return
    await waitingOpen.press('Space')
    const opened = await page.waitForFunction(threadId => !document.querySelector('#orchestration-dialog').open
      && document.activeElement?.id === 'draft'
      && window.__smoke.requests().some(([name, input]) => name === 'alma.history' && input?.threadId === threadId), waiting.id, { timeout: 5000 }).then(() => true, () => false)
    if (!opened || (await page.textContent('#title')) !== waiting.title) return fail('Space on the queue row did not load the conversation in Orca and focus its composer')
    if (await page.evaluate(() => window.__smoke.requests().some(([name]) => name === 'alma.thread.open'))) return fail('a queue row opened Alma’s native window')
    console.log(`ok    ${label}: catalog filtering and removal, waiting requests and snapshots, completion, keyboard navigation and focus, and layout at 320px and 420px`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Alma's scheduled agents sit in the same dialog: switch one off, start it with two clicks, read its
// history in place, and open a run's own conversation from a history row.
async function checkRoutines() {
  const label = 'routines'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const asked = name => page.evaluate(needle => (window.__smoke.requests() || []).filter(([request]) => request === needle), name)
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=routines`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#routines-list .routine-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the routines did not load into the dialog')
    // The heading counts them, enabled first and then by name.
    const heading = await page.textContent('#routines-heading')
    if (heading !== '例行 · 2') return fail(`the heading is ${heading}`)
    const names = await page.locator('#routines-list .routine-name').allTextContents()
    if (names.join(',') !== '每日摘要,周报') return fail(`the routine order is ${names.join(',')}`)
    const row = page.locator('#routines-list .routine-item', { hasText: '每日摘要' })
    // Toggling sends the one boolean Alma reads, and the reload flips the chip.
    await row.locator('.routine-actions .run-action').nth(4).click()
    const toggled = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#routines-list .routine-item')].find(node => node.querySelector('.routine-name')?.textContent === '每日摘要')
      return item?.querySelector('.routine-status')?.textContent === '停用'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!toggled) return fail('the routine did not switch off')
    const toggleCall = (await asked('alma.routine.toggle')).at(-1)?.[1]
    if (JSON.stringify(toggleCall) !== JSON.stringify({ id: 'j1', enabled: false })) return fail(`toggle sent ${JSON.stringify(toggleCall)}`)
    // Starting a routine is two clicks: the first only arms the button.
    const start = row.locator('.routine-actions .run-action').nth(1)
    await start.click()
    if ((await start.textContent()) !== '确认运行') return fail('the first click did not ask to confirm')
    if ((await asked('alma.routine.run')).length) return fail('the first click already started the routine')
    await start.click()
    const ran = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name]) => name === 'alma.routine.run'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!ran) return fail('the second click did not start the routine')
    if ((await asked('alma.routine.run')).at(-1)?.[1]?.id !== 'j1') return fail('the run did not name the routine')
    // History expands inline under the row and shows Alma's result label.
    await row.locator('.routine-actions .run-action').nth(0).click()
    const expanded = await page.waitForFunction(() => document.querySelectorAll('#routines-list .routine-history .routine-run').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('the history did not expand')
    if ((await asked('alma.routine.runs')).at(-1)?.[1]?.limit !== 10) return fail('the history was not asked for ten runs')
    const first = page.locator('#routines-list .routine-history .routine-run').first()
    if (!(await first.textContent()).includes('[Delivery Success]')) return fail("the history row lost Alma's result label")
    // A history row opens the conversation that run used.
    await first.click()
    if ((await asked('alma.thread.open')).at(-1)?.[1]?.threadId !== 't2') return fail('the history row did not open its thread')
    // 新建例程 opens an inline form above the list and sends exactly what was typed.
    await page.click('#routine-new')
    const formOpen = await page.waitForFunction(() => !!document.querySelector('#routines-list .routine-form-box'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!formOpen) return fail('the new-routine form did not open')
    if ((await page.textContent('#routine-new')) !== '填写中…') return fail('the new button did not show the form is open')
    await page.fill('#routines-list .routine-form-name', '新例程')
    await page.fill('#routines-list .routine-form-prompt', '写一份简报')
    await page.fill('#routines-list .routine-form-schedule', '0 10 * * *')
    await page.uncheck('#routine-form-enabled')
    await page.click('#routines-list .routine-form-submit')
    const created = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name]) => name === 'alma.routine.create'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!created) return fail('the form did not create the routine')
    const createCall = (await asked('alma.routine.create')).at(-1)?.[1]
    if (JSON.stringify(createCall) !== JSON.stringify({ name: '新例程', scheduleType: 'cron', schedule: '0 10 * * *', prompt: '写一份简报', enabled: false })) {
      return fail(`create sent ${JSON.stringify(createCall)}`)
    }
    const listed = await page.waitForFunction(() => document.querySelectorAll('#routines-list .routine-row').length === 3, null, { timeout: 5000 }).then(() => true, () => false)
    if (!listed) return fail('the new routine did not join the list')
    if (!(await page.textContent('#routines-heading')).includes('3')) return fail('the heading did not count the new routine')
    // A refused save keeps the form and everything typed in it.
    await page.evaluate(() => { window.__smoke.routineWrites.fail = 'create' })
    await page.click('#routine-new')
    await page.fill('#routines-list .routine-form-name', '失败例程')
    await page.fill('#routines-list .routine-form-prompt', '不要丢掉这段')
    await page.fill('#routines-list .routine-form-schedule', '0 11 * * *')
    await page.click('#routines-list .routine-form-submit')
    const refused = await page.waitForFunction(() => document.querySelector('#routines-list .routine-form-box .dialog-error')?.textContent?.includes('新建例程失败'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!refused) return fail('the failed save did not explain itself')
    if ((await page.inputValue('#routines-list .routine-form-name')) !== '失败例程') return fail('the failed save lost the name')
    if ((await page.inputValue('#routines-list .routine-form-prompt')) !== '不要丢掉这段') return fail('the failed save lost the prompt')
    if ((await page.inputValue('#routines-list .routine-form-schedule')) !== '0 11 * * *') return fail('the failed save lost the schedule')
    await page.evaluate(() => { window.__smoke.routineWrites.fail = '' })
    await page.locator('#routines-list .routine-form-box').getByText('取消').click()
    // 编辑 prefills Alma's values and sends only what changed.
    await row.locator('.routine-actions .routine-edit').click()
    const prefilled = await page.waitForFunction(() => document.querySelector('#routines-list .routine-form-name')?.value === '每日摘要', null, { timeout: 5000 }).then(() => true, () => false)
    if (!prefilled) return fail('the edit form did not prefill the name')
    if ((await page.inputValue('#routines-list .routine-form-prompt')) !== '总结今天的消息') return fail('the edit form did not prefill the prompt')
    if ((await page.inputValue('#routines-list .routine-form-schedule')) !== '0 9 * * *') return fail('the edit form did not prefill the schedule')
    await page.fill('#routines-list .routine-form-name', '每日摘要2')
    await page.fill('#routines-list .routine-form-schedule', '0 8 * * *')
    await page.click('#routines-list .routine-form-submit')
    const saved = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name]) => name === 'alma.routine.update'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!saved) return fail('the edit form did not save')
    const updateCall = (await asked('alma.routine.update')).at(-1)?.[1]
    if (JSON.stringify(updateCall) !== JSON.stringify({ id: 'j1', name: '每日摘要2', schedule: '0 8 * * *' })) {
      return fail(`update sent ${JSON.stringify(updateCall)}`)
    }
    const renamed = await page.waitForFunction(() => [...document.querySelectorAll('#routines-list .routine-name')].some(node => node.textContent === '每日摘要2'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!renamed) return fail('the saved name did not reach the list')
    // A main-mode routine's prompt is Alma's own: shown, but read-only and never sent.
    const mainRow = page.locator('#routines-list .routine-item', { hasText: '周报' })
    await mainRow.locator('.routine-actions .routine-edit').click()
    const mainOpen = await page.waitForFunction(() => {
      const box = document.querySelector('#routines-list .routine-form-box')
      return !!box && box.querySelector('.routine-form-prompt')?.readOnly === true
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!mainOpen) return fail("a main-mode routine's prompt was editable")
    if (!(await page.textContent('#routines-list .routine-form-box')).includes('由 Alma 自己管理')) return fail('the main-mode form did not explain the read-only prompt')
    await page.locator('#routines-list .routine-form-box').getByText('取消').click()
    // Deleting takes two clicks: the first arms the row and says what it costs.
    const newRow = page.locator('#routines-list .routine-item', { hasText: '新例程' })
    await newRow.locator('.routine-actions .routine-delete').click()
    if ((await asked('alma.routine.delete')).length) return fail('the first delete click already deleted the routine')
    if (!(await newRow.textContent()).includes('删除后不再运行')) return fail('the first delete click did not warn')
    await newRow.locator('.routine-actions .routine-delete').click()
    const deleted = await page.waitForFunction(() => (window.__smoke.requests() || []).some(([name]) => name === 'alma.routine.delete'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!deleted) return fail('the second delete click did not delete the routine')
    if ((await asked('alma.routine.delete')).at(-1)?.[1]?.id !== 'j3') return fail('the delete did not name the routine')
    const gone = await page.waitForFunction(() => document.querySelectorAll('#routines-list .routine-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!gone) return fail('the deleted routine stayed in the list')
    await page.click('#close-orchestration')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: list, toggle, two-click run, history, open-thread and the create/edit/delete form reach the worker`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Herdr's availability and Alma's swarm roster sit above the boards, read-only: the badge says
// whether herdr is reachable, each row shows its member counts, and nothing adds, posts, ends or
// kills a member.
async function checkSwarms() {
  const label = 'swarms'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=swarms`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#swarms-list .swarm-item').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the swarms did not load into the dialog')
    if ((await page.textContent('#swarms-heading')) !== '蜂群 · 2') return fail('the heading does not count the swarms')
    const badge = page.locator('#herdr-status .herdr-badge')
    if ((await badge.textContent()) !== 'Herdr 在线') return fail(`the herdr badge reads ${await badge.textContent()}`)
    if ((await badge.getAttribute('data-state')) !== 'online') return fail('the herdr badge is not marked online')
    const agents = (await page.textContent('#herdr-status .herdr-agents')) || ''
    if (agents !== '可启动：claude、codex') return fail(`the agent line reads ${JSON.stringify(agents)}`)
    const titles = await page.locator('#swarms-list .swarm-title').allTextContents()
    if (titles.join(',') !== '发布 0.18.0,旧蜂群') return fail(`the swarm order is ${titles.join(',')}`)
    const row = page.locator('#swarms-list .swarm-item', { hasText: '发布 0.18.0' })
    const counts = await row.locator('.swarm-count').allTextContents()
    if (counts.join(',') !== '成员 3,工作中 1,等待 1,完成 1') return fail(`the swarm counts are ${counts.join(',')}`)
    const doneRow = page.locator('#swarms-list .swarm-item', { hasText: '旧蜂群' })
    if ((await doneRow.locator('.swarm-done').textContent()) !== '已结束') return fail('the finished swarm is not marked')
    // An offline herdr is a normal state, not an error, and the roster still draws.
    await page.evaluate(() => { window.__smoke.swarms.online = false })
    await page.click('#orchestration-refresh')
    const offline = await page.waitForFunction(() => document.querySelector('#herdr-status .herdr-badge')?.textContent === 'Herdr 离线', null, { timeout: 5000 }).then(() => true, () => false)
    if (!offline) return fail('the offline herdr badge did not render')
    // An empty roster explains itself.
    await page.evaluate(() => { window.__smoke.swarms.swarms.length = 0 })
    await page.click('#orchestration-refresh')
    const empty = await page.waitForFunction(() => document.querySelector('#swarms-list')?.textContent.includes('还没有蜂群'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!empty) return fail('an empty swarm roster did not explain itself')
    if ((await page.evaluate(() => window.__smoke.swarmRequests)) < 2) return fail('the refresh did not re-read the roster')
    // Read-only: no swarm mutation went out.
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const mutating = requests.filter(name => /\.dispatch$|steer|decide|\.stop$|\.toggle$|\.run$|\.save$|\.delete$|\.create$|\.send$|\.move$|\.update$|swarm\.(add|post|kill|end|model|title|plan|channel)/.test(name))
    if (mutating.length) return fail(`a mutating route was sent: ${mutating.join(',')}`)
    await page.click('#close-orchestration')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: herdr online/offline, agent list, counts and the empty roster all read only`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// One swarm expands in place, read-only: its members and newest board messages come from the detail
// request keyed by that swarm's id. Switching rows must never show the other row's data, a refresh
// re-reads exactly that swarm, and nothing but the roster and the detail read is ever requested.
async function checkSwarmDetail() {
  const label = 'swarm detail'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const textOf = async locator => (await locator.textContent()) || ''
  try {
    await page.goto(`${origin}/chat.html?mode=swarms`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#swarms-list .swarm-item').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the roster did not load')
    const s1 = page.locator('#swarms-list .swarm-item', { hasText: '发布 0.18.0' })
    const s2 = page.locator('#swarms-list .swarm-item', { hasText: '旧蜂群' })

    await s1.locator('.swarm-row').click()
    const expanded = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      return item?.querySelector('.swarm-member-name')?.textContent === '协调者'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('expanding did not read the members')
    if ((await s1.locator('.swarm-row').getAttribute('aria-expanded')) !== 'true') return fail('the row is not marked expanded')
    if ((await s1.locator('.swarm-member-name').allTextContents()).join(',') !== '协调者,写手') return fail('the member order is wrong')
    const lead = s1.locator('.swarm-member', { hasText: '协调者' })
    for (const [selector, expected] of [
      ['.swarm-member-role', 'coordinator'],
      ['.swarm-member-state', '工作中'],
      ['.swarm-member-agent', 'claude · opus'],
      ['.swarm-member-unread', '未读 2']
    ]) {
      const actual = await textOf(lead.locator(selector))
      if (actual !== expected) return fail(`the lead's ${selector} is ${JSON.stringify(actual)}`)
    }
    for (const word of ['整理发布清单', '负责协调整个蜂群']) {
      if (!(await textOf(lead)).includes(word)) return fail(`the lead is missing ${word}`)
    }
    if ((await s1.locator('.swarm-post-agent').allTextContents()).join(',') !== '@协调者,@写手') return fail('the posts are not attributed')
    const firstPost = s1.locator('.swarm-post').first()
    if ((await textOf(firstPost.locator('.swarm-post-channel'))) !== '#main') return fail('the first post has no channel')
    if ((await textOf(firstPost.locator('.swarm-post-text'))) !== '大家先看一下迁移计划。') return fail('the first post text is wrong')
    if (!(await firstPost.locator('.swarm-post-time').count())) return fail('the first post has no time')

    // Refresh re-reads exactly this swarm and draws what changed.
    await page.evaluate(() => { window.__smoke.swarmDetails.s1.swarm.members[0].activity = '正在发布' })
    await s1.locator('.swarm-detail-refresh').click()
    const refreshed = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      return item?.textContent.includes('正在发布')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!refreshed) return fail('the detail refresh did not show the new activity')

    // Switching to another swarm draws its own detail and leaves the first row intact.
    await s2.locator('.swarm-row').click()
    const switched = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('旧蜂群'))
      return item?.querySelector('.swarm-member-name')?.textContent === '旧成员'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!switched) return fail('the second swarm did not load its own members')
    if ((await textOf(s1)).includes('旧成员')) return fail('the first row showed the second swarm')
    if ((await textOf(s2)).includes('协调者')) return fail('the second row showed the first swarm')
    if (!(await textOf(s1)).includes('写手')) return fail('the first row lost its own detail')

    // An empty detail explains itself.
    await page.evaluate(() => {
      window.__smoke.swarmDetails.s1.swarm.members = []
      window.__smoke.swarmDetails.s1.swarm.posts = []
      window.__smoke.swarmDetails.s1.swarm.total = 0
    })
    await s1.locator('.swarm-detail-refresh').click()
    const empty = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      return item?.textContent.includes('这个蜂群还没有成员。') && item?.textContent.includes('这个蜂群还没有看板消息。')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!empty) return fail('an empty detail did not explain itself')

    // A failed detail read is visible, and retrying after herdr comes back draws it.
    await page.evaluate(() => { window.__smoke.swarmDetailOffline = true })
    await s1.locator('.swarm-detail-refresh').click()
    const failedRead = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      return item?.querySelector('.swarm-detail > .dialog-error')?.textContent.includes('Herdr 离线')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed detail read was not visible')
    if (!(await s1.locator('.swarm-detail-retry').count())) return fail('a failed detail read offers no retry')
    await page.evaluate(() => { window.__smoke.swarmDetailOffline = false })
    await s1.locator('.swarm-detail-retry').click()
    const retried = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      // The posting form carries its own (hidden) error slot, so only the detail's own line counts.
      return item?.textContent.includes('这个蜂群还没有成员。') && !item.querySelector('.swarm-detail > .dialog-error')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not clear the error')

    // Herdr offline is a normal list state; the rows and their details stay where they were.
    await page.evaluate(() => { window.__smoke.swarms.online = false })
    await page.click('#orchestration-refresh')
    const offline = await page.waitForFunction(() => document.querySelector('#herdr-status .herdr-badge')?.textContent === 'Herdr 离线', null, { timeout: 5000 }).then(() => true, () => false)
    if (!offline) return fail('the offline herdr badge did not render')

    // Read-only in the strongest form: only the roster and the one detail read were ever requested.
    const names = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const unexpected = names.filter(name => name.startsWith('alma.swarm') && name !== 'alma.swarms' && name !== 'alma.swarm.detail')
    if (unexpected.length) return fail(`a route other than the detail read was sent: ${unexpected.join(',')}`)
    const ids = await page.evaluate(() => window.__smoke.swarmDetailRequests)
    if (!ids.includes('s1') || !ids.includes('s2')) return fail(`the detail reads were ${ids.join(',')}`)
    if (ids.some(id => id !== 's1' && id !== 's2')) return fail(`an unexpected swarm id was requested: ${ids.join(',')}`)
    await page.click('#close-orchestration')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: expand, members, posts, refresh, switching, empty, offline and retry, detail reads only`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Posting to a swarm is the one write in this dialog: it speaks as the person, takes two clicks,
// previews the trimmed text, sends only {swarmId, text, channel}, appends Alma's returned row and
// clears the draft on success, and keeps the draft with the reason on failure. A detail refresh
// redraws the form but never empties the draft.
async function checkSwarmPost() {
  const label = 'swarm posting'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const swarmItem = () => page.locator('#swarms-list .swarm-item', { hasText: '发布 0.18.0' })
  try {
    await page.goto(`${origin}/chat.html?mode=swarms`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#swarms-list .swarm-item').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the roster did not load')
    await swarmItem().locator('.swarm-row').click()
    const expanded = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      return item?.querySelector('.swarm-member-name')?.textContent === '协调者'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('the detail did not load')
    const form = swarmItem().locator('.swarm-post-form')
    if (await form.isHidden()) return fail('the posting form is missing from the expanded detail')
    const hint = (await form.locator('.project-hint').textContent()) || ''
    if (!hint.includes('@成员名 会唤醒该成员')) return fail('the form does not explain that @name wakes a member')
    if (!hint.includes('所有成员都能看到')) return fail('the form does not say the message is visible to the swarm')
    const postCalls = () => page.evaluate(() => window.__smoke.requests().filter(([name]) => name === 'alma.swarm.post'))

    // Empty text is refused locally and nothing is sent.
    await swarmItem().locator('.swarm-post-submit').click()
    if (!((await swarmItem().locator('.swarm-post-form .dialog-error').textContent()) || '').includes('先写下要发言的内容')) return fail('an empty post was accepted')
    if ((await postCalls()).length) return fail('an empty post reached the worker')

    // The first click arms and previews the trimmed text; it does not send.
    await swarmItem().locator('.swarm-post-input').fill('  大家好， @协调者 看一下  ')
    await swarmItem().locator('.swarm-post-channel-input').fill(' #Ops ')
    await swarmItem().locator('.swarm-post-submit').click()
    if ((await swarmItem().locator('.swarm-post-submit').textContent()) !== '确认发言') return fail('the first click did not ask to confirm')
    if ((await swarmItem().locator('.swarm-post-preview').isHidden())) return fail('the confirmation preview is hidden')
    if ((await swarmItem().locator('.swarm-post-preview-text').textContent()) !== '大家好， @协调者 看一下') return fail('the preview is not the trimmed message')
    if (!((await swarmItem().locator('.swarm-post-preview-label').textContent()) || '').includes('#Ops')) return fail('the preview does not name the channel')
    if ((await postCalls()).length) return fail('the first click sent the post')

    // While the send is in flight every input and the button are disabled.
    await page.evaluate(() => { window.__smoke.swarmPostHold = true })
    await swarmItem().locator('.swarm-post-submit').click()
    await page.waitForFunction(() => window.__smoke.requests().some(([name]) => name === 'alma.swarm.post'), null, { timeout: 5000 })
    if (!(await swarmItem().locator('.swarm-post-input').isDisabled())) return fail('the draft box is enabled while sending')
    if (!(await swarmItem().locator('.swarm-post-channel-input').isDisabled())) return fail('the channel box is enabled while sending')
    if (!(await swarmItem().locator('.swarm-post-submit').isDisabled())) return fail('the send button is enabled while sending')
    if ((await swarmItem().locator('.swarm-post-submit').textContent()) !== '发送中…') return fail('the button does not say 发送中…')
    await page.evaluate(() => { window.__smoke.swarmPostHold = false; window.__smoke.swarmPostRelease?.() })
    const sent = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      if (!item || item.querySelector('.swarm-post-input')?.value !== '') return false
      return [...item.querySelectorAll('.swarm-post-text')].some(node => node.textContent === '大家好， @协调者 看一下')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!sent) return fail('the post was not appended or the draft was not cleared')
    const firstCall = (await postCalls())[0]
    const firstKeys = Object.keys(firstCall?.[1] || {}).sort().join(',')
    if (firstKeys !== 'channel,swarmId,text') return fail(`the post sent extra fields: ${firstKeys}`)
    if (firstCall?.[1]?.swarmId !== 's1' || firstCall?.[1]?.text !== '大家好， @协调者 看一下' || firstCall?.[1]?.channel !== 'Ops') return fail(`the post body is ${JSON.stringify(firstCall?.[1])}`)

    // A failure keeps the draft and the chosen channel and shows Alma's reason.
    await page.evaluate(() => { window.__smoke.swarmPostFail = true })
    await swarmItem().locator('.swarm-post-input').fill('这条会失败')
    await swarmItem().locator('.swarm-post-channel-input').fill('ops')
    await swarmItem().locator('.swarm-post-submit').click()
    if ((await swarmItem().locator('.swarm-post-submit').textContent()) !== '确认发言') return fail('the first click did not arm the failing post')
    await swarmItem().locator('.swarm-post-submit').click()
    const failedSeen = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      return (item?.querySelector('.swarm-post-form .dialog-error')?.textContent || '').includes('Herdr 离线')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedSeen) return fail('the failed post did not show its reason')
    if ((await swarmItem().locator('.swarm-post-input').inputValue()) !== '这条会失败') return fail('the failed post lost its draft')
    if ((await swarmItem().locator('.swarm-post-channel-input').inputValue()) !== 'ops') return fail('the failed post lost its channel')
    if ((await swarmItem().locator('.swarm-post-submit').textContent()) !== '发言') return fail('the failed post stayed armed')

    // A read-only detail refresh redraws the form but must not clear the draft.
    await page.evaluate(() => { window.__smoke.swarmPostFail = false })
    await swarmItem().locator('.swarm-detail-refresh').click()
    const kept = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#swarms-list .swarm-item')].find(node => node.textContent.includes('发布 0.18.0'))
      return item?.querySelector('.swarm-post-input')?.value === '这条会失败'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!kept) return fail('the detail refresh cleared the draft')

    // Only the roster, the detail read and the two posts were ever requested; no other swarm write
    // (add, kill, end, model, title, plan, channel) left the panel.
    const names = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const unexpected = names.filter(name => name.startsWith('alma.swarm') && !['alma.swarms', 'alma.swarm.detail', 'alma.swarm.post'].includes(name))
    if (unexpected.length) return fail(`an unexpected swarm route was sent: ${unexpected.join(',')}`)
    if (names.filter(name => name === 'alma.swarm.post').length !== 2) return fail(`the posts sent were ${names.filter(name => name === 'alma.swarm.post').length}`)
    const otherWrites = names.filter(name => /swarm\.(add|kill|end|model|title|plan|channel)/.test(name))
    if (otherWrites.length) return fail(`a non-post swarm write was sent: ${otherWrites.join(',')}`)
    await page.click('#close-orchestration')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: hint, local empty check, two-click preview, busy disable, exact body, append+clear, failure draft, refresh keeps it`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Alma's boards sit above the routines, read-only: a row shows its counts and needs-you mark,
// opening it draws its cards under the four column labels, and collapsing keeps them cached so
// reopening asks Alma for nothing.
async function checkBoards() {
  const label = 'boards'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=boards`, { waitUntil: 'load' })
    // A board is created for the current project, so this frame needs one selected. A second project
    // is in the catalog to prove a form opened for one cannot submit after a switch to the other.
    await page.evaluate(() => window.__smoke.pushCatalog([], [
      { id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false },
      { id: 'w2', name: 'Other project', path: '/tmp/other-project', default: false, extra: false }
    ]))
    await page.click('#show-explorer')
    await page.locator('.project-row', { hasText: 'Smoke project' }).click()
    await page.click('#open-orchestration')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#boards-list .board-row').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the boards did not load into the dialog')
    if ((await page.textContent('#boards-heading')) !== '看板 · 2') return fail('the heading does not count the boards')
    const names = await page.locator('#boards-list .board-name').allTextContents()
    if (names.join(',') !== '发布看板,空看板') return fail(`the board order is ${names.join(',')}`)
    const row = page.locator('#boards-list .board-item', { hasText: '发布看板' })
    const counts = await row.locator('.board-count').allTextContents()
    if (counts.join(',') !== '待办 2,进行 1,评审 0,完成 3') return fail(`the counts are ${counts.join(',')}`)
    if ((await row.locator('.board-needs').textContent()) !== '需要你 1') return fail('the needs-you count did not render')
    if ((await row.locator('.board-parallel').textContent()) !== '并发 5') return fail('the parallel count did not render')
    const openRow = row.locator('.board-row')
    if ((await openRow.getAttribute('aria-expanded')) !== 'false') return fail('the board started expanded')
    await openRow.click()
    const expanded = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelector('.board-row')?.getAttribute('aria-expanded') === 'true' && item.querySelectorAll('.board-card').length === 3
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('the board cards did not expand')
    const headings = await page.locator('#boards-list .board-column-head').allTextContents()
    if (headings.join(',') !== '待办 · 1,进行 · 1,评审 · 0,完成 · 1') return fail(`the columns are ${headings.join(',')}`)
    const doing = row.locator('.board-column[data-column="doing"]')
    const doingText = (await doing.textContent()) || ''
    if (!doingText.includes('修复登录') || !doingText.includes('需要你') || !doingText.includes('等待你')) return fail(`the doing card reads ${JSON.stringify(doingText)}`)
    const done = row.locator('.board-column[data-column="done"]')
    if (!((await done.textContent()) || '').includes('打包失败')) return fail('the card error did not render')
    // A card's chat opens in the same read-only screen dialog; its composer is offered to the agent.
    await doing.locator('.board-card-view').click()
    await page.waitForFunction(() => document.querySelector('#herdr-screen-dialog')?.open === true, null, { timeout: 5000 })
    if ((await page.textContent('#herdr-screen-text')) !== 'card screen') return fail('the card chat screen did not render')
    if (await page.locator('#herdr-send-form').isHidden()) return fail('the composer is hidden for a board card chat with an agent')
    // The card carries no followed flag, but its pane is in the roster; the dialog must open in the
    // already-followed state instead of offering to follow it again.
    if (await page.locator('#herdr-follow-form').isVisible()) return fail('a followed board card still offers the follow form')
    if (await page.locator('#herdr-unfollow').isHidden()) return fail('a followed board card does not offer 取消跟随')
    await page.click('#herdr-screen-close')
    if (await page.locator('#herdr-screen-dialog[open]').count()) return fail('the card chat screen did not close')
    // Moving a card sends only its new column and redraws it there.
    const todo = row.locator('.board-column[data-column="todo"]')
    await todo.locator('.board-card', { hasText: '写文档' }).locator('.board-card-move').selectOption('review')
    const movedSeen = await page.waitForFunction(() => (window.__smoke.boardMoves || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!movedSeen) return fail('the move did not reach the worker')
    const movedCall = (await page.evaluate(() => window.__smoke.boardMoves || []))[0]
    if (movedCall?.cardId !== 'c2' || movedCall?.column !== 'review') return fail(`move sent ${JSON.stringify(movedCall)}`)
    const reviewText = (await row.locator('.board-column[data-column="review"]').textContent()) || ''
    if (!reviewText.includes('写文档')) return fail('the moved card did not redraw in its new column')
    // A card with an agent but no live chat is still editable: its form opens and prefills.
    await row.locator('.board-card', { hasText: '写文档' }).locator('.board-card-edit').click()
    await page.waitForSelector('.board-edit-form', { state: 'visible', timeout: 5000 })
    if ((await page.inputValue('.board-edit-title')) !== '写文档') return fail('the no-chat card did not prefill its edit form')
    await page.click('.board-edit-cancel')
    if (await page.locator('.board-edit-form').count()) return fail('the no-chat edit form did not close')
    if ((await page.evaluate(() => (window.__smoke.boardEdits || []).length)) !== 0) return fail('cancelling the no-chat edit sent a request')
    // Running a card takes two clicks: the first only arms it, the second asks Alma to start it.
    await page.waitForFunction(() => !document.querySelector('#boards-list .board-card.busy'), null, { timeout: 5000 })
    const runButton = doing.locator('.board-card-run')
    await runButton.click()
    if ((await doing.locator('.board-card-run').textContent()) !== '确认运行') return fail('the first click did not arm the card')
    if ((await page.evaluate(() => (window.__smoke.boardRuns || []).length)) !== 0) return fail('the first click started the card')
    await doing.locator('.board-card-run').click()
    const ranSeen = await page.waitForFunction(() => (window.__smoke.boardRuns || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!ranSeen) return fail('the second click did not start the card')
    const ranCall = (await page.evaluate(() => window.__smoke.boardRuns || []))[0]
    if (ranCall?.cardId !== 'c1') return fail(`run sent ${JSON.stringify(ranCall)}`)
    const working = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelector('.board-column[data-column="doing"]')?.textContent.includes('工作中')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!working) return fail('the started card did not redraw as working')
    // 加卡片 refuses an empty title locally, then adds the card to To do exactly as typed.
    await row.locator('.board-add-open').click()
    await page.waitForSelector('.board-add-form', { state: 'visible', timeout: 5000 })
    await page.click('.board-add-submit')
    if (!((await page.textContent('.board-add-form .dialog-error')) || '').includes('先写下卡片标题')) return fail('an empty card title was accepted')
    if ((await page.evaluate(() => (window.__smoke.boardAdds || []).length)) !== 0) return fail('an empty card title reached the worker')
    await page.fill('.board-add-title', '补测试')
    await page.fill('.board-add-body', '覆盖边界')
    await page.click('.board-add-submit')
    const added = await page.waitForFunction(() => (window.__smoke.boardAdds || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!added) return fail('the new card did not reach the worker')
    const addCall = (await page.evaluate(() => window.__smoke.boardAdds || []))[0]
    if (addCall?.boardId !== 'b1' || addCall?.title !== '补测试' || addCall?.body !== '覆盖边界') return fail(`add sent ${JSON.stringify(addCall)}`)
    const addedText = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelector('.board-column[data-column="todo"]')?.textContent.includes('补测试')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!addedText) return fail('the new card did not redraw in To do')
    if (await page.locator('.board-add-form').count()) return fail('the add form did not close')
    // 发送 refuses empty work locally, then hands the trimmed text to the card and it returns to 进行.
    const c2Card = row.locator('.board-card', { hasText: '写文档' })
    await c2Card.locator('.board-card-send').click()
    await page.waitForSelector('.board-send-form', { state: 'visible', timeout: 5000 })
    await page.click('.board-send-submit')
    if (!((await page.textContent('.board-send-form .dialog-error')) || '').includes('先写下要发送的内容')) return fail('empty work was accepted')
    if ((await page.evaluate(() => (window.__smoke.boardSends || []).length)) !== 0) return fail('empty work reached the worker')
    await page.fill('.board-send-text', '  继续写  ')
    await page.click('.board-send-submit')
    const sentSeen = await page.waitForFunction(() => (window.__smoke.boardSends || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!sentSeen) return fail('the work did not reach the worker')
    const sendCall = (await page.evaluate(() => window.__smoke.boardSends || []))[0]
    if (sendCall?.cardId !== 'c2' || sendCall?.text !== '继续写') return fail(`send read ${JSON.stringify(sendCall)}`)
    const returned = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelector('.board-column[data-column="doing"]')?.textContent.includes('写文档')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!returned) return fail('the sent card did not return to 进行')
    if (await page.locator('.board-send-form').count()) return fail('the send form did not close')
    // 编辑 opens an inline form prefilled from the card; a card with an agent but no chat still
    // edits. Only one edit form is open at a time, and 取消 discards its draft without a request.
    await c2Card.locator('.board-card-edit').click()
    await page.waitForSelector('.board-edit-form', { state: 'visible', timeout: 5000 })
    const prefill = await page.evaluate(() => {
      const form = document.querySelector('.board-edit-form')
      return [form?.querySelector('.board-edit-title')?.value, form?.querySelector('.board-edit-body')?.value]
    })
    if (prefill.join('\u0000') !== '写文档\u0000继续写') return fail(`the edit form prefilled ${JSON.stringify(prefill)}`)
    await row.locator('.board-card', { hasText: '修复登录' }).locator('.board-card-edit').click()
    if ((await page.locator('.board-edit-form').count()) !== 1) return fail('more than one edit form opened')
    if ((await page.inputValue('.board-edit-title')) !== '修复登录') return fail('the second edit form did not prefill its own card')
    await page.fill('.board-edit-title', '不会保存')
    await page.click('.board-edit-cancel')
    if (await page.locator('.board-edit-form').count()) return fail('the edit form did not close on 取消')
    if ((await page.evaluate(() => (window.__smoke.boardEdits || []).length)) !== 0) return fail('取消 sent an edit')
    await c2Card.locator('.board-card-edit').click()
    await page.waitForSelector('.board-edit-form', { state: 'visible', timeout: 5000 })
    if ((await page.inputValue('.board-edit-title')) !== '写文档') return fail('取消 kept the abandoned draft')
    // An unchanged save is refused locally; only the changed title then reaches the worker.
    await page.click('.board-edit-submit')
    if (!((await page.textContent('.board-edit-form .dialog-error')) || '').includes('没有要保存的更改')) return fail('an unchanged save was accepted')
    if ((await page.evaluate(() => (window.__smoke.boardEdits || []).length)) !== 0) return fail('an unchanged save reached the worker')
    await page.fill('.board-edit-title', '  写文档（修订）  ')
    await page.click('.board-edit-submit')
    const editedSeen = await page.waitForFunction(() => (window.__smoke.boardEdits || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!editedSeen) return fail('the edit did not reach the worker')
    const editCall = (await page.evaluate(() => window.__smoke.boardEdits || []))[0]
    if (editCall?.cardId !== 'c2' || editCall?.title !== '写文档（修订）' || 'body' in editCall) return fail(`edit sent ${JSON.stringify(editCall)}`)
    const editedCardSeen = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelector('.board-column[data-column="doing"]')?.textContent.includes('写文档（修订）')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!editedCardSeen) return fail('the edited title did not redraw')
    if (await page.locator('.board-edit-form').count()) return fail('the edit form did not close after saving')
    // Saving reloads the boards: a count that changed in Alma lands without another card read.
    const countsUpdated = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelector('.board-count[data-kind="todo"]')?.textContent.trim() === '待办 9'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!countsUpdated) return fail('saving did not reload the board counts')
    // A refused save keeps the form and the typed title and shows Alma's reason.
    const c3Card = row.locator('.board-card', { hasText: '发布 0.18.0' })
    await c3Card.locator('.board-card-edit').click()
    await page.fill('.board-edit-title', '改不动')
    await page.click('.board-edit-submit')
    const refused = await page.waitForFunction(() => {
      const error = document.querySelector('.board-edit-form .dialog-error')
      return !error?.hidden && error.textContent.includes('Alma 拒绝保存这张卡片')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!refused) return fail('a refused save did not show its reason')
    if ((await page.inputValue('.board-edit-title')) !== '改不动') return fail('a refused save dropped the typed title')
    if ((await page.locator('.board-edit-form').count()) !== 1) return fail('a refused save closed the form')
    await page.click('.board-edit-cancel')
    if ((await page.evaluate(() => (window.__smoke.boardEdits || []).length)) !== 2) return fail('the refused save was not sent exactly once')
    const editedCard = row.locator('.board-card', { hasText: '写文档（修订）' })
    // Collapsing keeps an unsaved edit draft; reopening the cached cards draws it again.
    await editedCard.locator('.board-card-edit').click()
    await page.waitForSelector('.board-edit-form', { state: 'visible', timeout: 5000 })
    await page.fill('.board-edit-title', '折叠中的草稿')
    const first = await page.evaluate(() => window.__smoke.boardCardRequests)
    if (first !== 1) return fail(`opening asked for the cards ${first} times`)
    // Collapsing keeps the loaded cards; reopening them asks Alma for nothing.
    await openRow.click()
    const collapsed = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelector('.board-row')?.getAttribute('aria-expanded') === 'false' && !item.querySelector('.board-cards')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!collapsed) return fail('the board did not collapse')
    await openRow.click()
    const reopened = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return item?.querySelectorAll('.board-card').length === 4
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!reopened) return fail('the cached cards did not reopen')
    if ((await page.inputValue('.board-edit-title')) !== '折叠中的草稿') return fail('collapsing dropped the edit draft')
    await page.click('.board-edit-cancel')
    if (await page.locator('.board-edit-form').count()) return fail('the preserved edit form did not close')
    if ((await page.evaluate(() => window.__smoke.boardCardRequests)) !== first) return fail('reopening asked Alma for the cards again')
    // 删除 takes two clicks: the first arms the card, the second removes it from its column.
    const doneCard = row.locator('.board-card', { hasText: '发布 0.18.0' })
    await doneCard.locator('.board-card-remove').click()
    if ((await doneCard.locator('.board-card-remove').textContent()) !== '确认删除') return fail('the first click did not arm the delete')
    if ((await page.evaluate(() => (window.__smoke.boardRemoves || []).length)) !== 0) return fail('the first click deleted the card')
    await doneCard.locator('.board-card-remove').click()
    const removeSeen = await page.waitForFunction(() => (window.__smoke.boardRemoves || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!removeSeen) return fail('the second click did not delete the card')
    const removeCall = (await page.evaluate(() => window.__smoke.boardRemoves || []))[0]
    if (removeCall?.cardId !== 'c3') return fail(`delete sent ${JSON.stringify(removeCall)}`)
    const removed = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#boards-list .board-item')]
        .find(node => node.querySelector('.board-name')?.textContent === '发布看板')
      return !item?.textContent.includes('发布 0.18.0')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!removed) return fail('the deleted card stayed on the board')
    // 新建看板 is scoped to the selected project: its form names the folder the board will run in,
    // refuses an empty or duplicate name, and only a save Alma accepted closes it.
    await page.waitForSelector('.board-create-open', { state: 'visible', timeout: 5000 })
    const target = (await page.textContent('.board-target')) || ''
    if (!target.includes('Smoke project') || !target.includes('/tmp/smoke-project')) return fail(`the create target reads ${JSON.stringify(target)}`)
    await page.click('.board-create-open')
    await page.waitForSelector('.board-create-form', { state: 'visible', timeout: 5000 })
    await page.click('.board-create-submit')
    if (!((await page.textContent('.board-create-form .dialog-error')) || '').includes('先写下看板名称')) return fail('an empty board name was accepted')
    if ((await page.evaluate(() => (window.__smoke.boardCreates || []).length)) !== 0) return fail('an empty board name reached the worker')
    // The form is pinned to the project that opened it. Both projects stay in the catalog, so the
    // old folder still exists after a switch; submitting must still refuse to create it there.
    await page.evaluate(() => {
      [...document.querySelectorAll('.project-row')].find(node => node.textContent.includes('Other project'))?.click()
    })
    const switched = await page.waitForFunction(() => (document.querySelector('#project-name')?.textContent || '').includes('Other project'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!switched) return fail('the project did not switch while the create form was open')
    await page.fill('.board-create-name', '切项目看板')
    const switchMark = await page.evaluate(() => window.__smoke.requests().length)
    await page.click('.board-create-submit')
    const refusedSwitch = await page.waitForFunction(() => {
      const error = document.querySelector('.board-create-form .dialog-error')
      return !error?.hidden && error.textContent.includes('项目已切换')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!refusedSwitch) return fail('a create after switching projects was accepted')
    const switchCreates = await page.evaluate(mark => window.__smoke.requests().slice(mark).filter(([name]) => name === 'alma.board.create').length, switchMark)
    if (switchCreates !== 0) return fail('a create was sent to the project that opened the form')
    if ((await page.inputValue('.board-create-name')) !== '切项目看板') return fail('a refused switch dropped the typed name')
    // Back to the project the form was opened for: the same form may now submit.
    await page.evaluate(() => {
      [...document.querySelectorAll('.project-row')].find(node => node.textContent.includes('Smoke project'))?.click()
    })
    const switchedBack = await page.waitForFunction(() => (document.querySelector('#project-name')?.textContent || '').includes('Smoke project'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!switchedBack) return fail('the project did not switch back')
    await page.fill('.board-create-name', '发布看板')
    await page.click('.board-create-submit')
    const duplicateCreate = await page.waitForFunction(() => {
      const error = document.querySelector('.board-create-form .dialog-error')
      return !error?.hidden && error.textContent.includes('已有同名看板')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!duplicateCreate) return fail('a duplicate board name did not show the refusal')
    if ((await page.inputValue('.board-create-name')) !== '发布看板') return fail('a refused create dropped the typed name')
    if ((await page.evaluate(() => (window.__smoke.boardCreates || []).length)) !== 1) return fail('a duplicate create was not sent exactly once')
    if ((await page.locator('#boards-list .board-item').count()) !== 2) return fail('a refused create added a board')
    await page.fill('.board-create-name', '  新看板  ')
    await page.click('.board-create-submit')
    const createdSeen = await page.waitForFunction(() => (window.__smoke.boardCreates || []).length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!createdSeen) return fail('the new board did not reach the worker')
    const createCall = (await page.evaluate(() => window.__smoke.boardCreates || []))[1]
    if (createCall?.name !== '新看板' || createCall?.cwd !== '/tmp/smoke-project' || 'workspace' in createCall) return fail(`create sent ${JSON.stringify(createCall)}`)
    const createdRow = page.locator('#boards-list .board-item', { hasText: '新看板' })
    await createdRow.waitFor({ state: 'visible', timeout: 5000 })
    if (await page.locator('.board-create-form').count()) return fail('the create form stayed open after saving')
    if ((await page.textContent('#boards-heading')) !== '看板 · 3') return fail('the created board was not counted')
    // 改名 prefills the current name and warns that Alma can auto-start To-do cards on boards that
    // run them. Only one form is open at a time; opening another board's form retargets it.
    const b1Row = page.locator('#boards-list .board-item', { hasText: '发布看板' })
    const b2Row = page.locator('#boards-list .board-item', { hasText: '空看板' })
    await b1Row.locator('.board-rename-open').click()
    await page.waitForSelector('.board-rename-form', { state: 'visible', timeout: 5000 })
    if ((await page.inputValue('.board-rename-name')) !== '发布看板') return fail('the rename form did not prefill the board name')
    if (!((await page.textContent('.board-rename-form .project-hint')) || '').includes('可能立刻启动')) return fail('the rename warning does not mention Alma auto-start')
    await b2Row.locator('.board-rename-open').click()
    if ((await page.locator('.board-rename-form').count()) !== 1) return fail('more than one rename form opened')
    if ((await page.inputValue('.board-rename-name')) !== '空看板') return fail('the second rename form did not target its own board')
    await page.click('.board-rename-cancel')
    if ((await page.evaluate(() => (window.__smoke.boardRenames || []).length)) !== 0) return fail('取消 sent a rename')
    await createdRow.locator('.board-rename-open').click()
    await page.waitForSelector('.board-rename-form', { state: 'visible', timeout: 5000 })
    if (!((await page.textContent('.board-rename-form .project-hint')) || '').includes('不会自动启动')) return fail('a parallel-0 board still warns about auto-start')
    await page.click('.board-rename-submit')
    if (!((await page.textContent('.board-rename-form .dialog-error')) || '').includes('名称没有变化')) return fail('an unchanged rename was accepted')
    if ((await page.evaluate(() => (window.__smoke.boardRenames || []).length)) !== 0) return fail('an unchanged rename reached the worker')
    await page.fill('.board-rename-name', '发布看板')
    await page.click('.board-rename-submit')
    const duplicateRename = await page.waitForFunction(() => {
      const error = document.querySelector('.board-rename-form .dialog-error')
      return !error?.hidden && error.textContent.includes('已有同名看板')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!duplicateRename) return fail('a duplicate rename did not show the refusal')
    if ((await page.inputValue('.board-rename-name')) !== '发布看板') return fail('a refused rename dropped the typed name')
    if ((await page.evaluate(() => (window.__smoke.boardRenames || []).length)) !== 1) return fail('a duplicate rename was not sent exactly once')
    await page.fill('.board-rename-name', '改名的看板')
    await page.click('.board-rename-submit')
    const renamedSeen = await page.waitForFunction(() => (window.__smoke.boardRenames || []).length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!renamedSeen) return fail('the rename did not reach the worker')
    const renameCall = (await page.evaluate(() => window.__smoke.boardRenames || []))[1]
    if (renameCall?.boardId !== 'b3' || renameCall?.name !== '改名的看板') return fail(`rename sent ${JSON.stringify(renameCall)}`)
    if (await page.locator('.board-rename-form').count()) return fail('the rename form stayed open after saving')
    const renamedRow = page.locator('#boards-list .board-item', { hasText: '改名的看板' })
    await renamedRow.waitFor({ state: 'visible', timeout: 5000 })
    // Arming another board disarms the first; only the armed board draws a confirmation.
    await b1Row.locator('.board-delete-open').click()
    if ((await b1Row.locator('.board-delete-confirm').count()) !== 1) return fail('the first click did not arm the board')
    if ((await page.evaluate(() => (window.__smoke.boardDeletes || []).length)) !== 0) return fail('the first click deleted the board')
    await b2Row.locator('.board-delete-open').click()
    if ((await page.locator('.board-delete-confirm').count()) !== 1) return fail('two boards were armed at once')
    if (!((await page.textContent('.board-delete-confirm .board-delete-text')) || '').includes('空看板')) return fail('the confirmation belongs to another board')
    if (await b1Row.locator('.board-delete-confirm').count()) return fail('the first armed board kept its confirmation')
    if ((await b1Row.locator('.board-delete-open').textContent()) !== '删除') return fail('the first board stayed armed')
    await page.click('.board-delete-cancel')
    if (await page.locator('.board-delete-confirm').count()) return fail('取消 kept the confirmation')
    await renamedRow.locator('.board-delete-open').click()
    const warning = (await renamedRow.locator('.board-delete-text').textContent()) || ''
    for (const part of ['改名的看板', '0 张卡片', '附件', '运行中的聊天', '不能撤销']) {
      if (!warning.includes(part)) return fail(`the delete warning misses ${part}: ${warning}`)
    }
    if ((await page.evaluate(() => (window.__smoke.boardDeletes || []).length)) !== 0) return fail('the first click deleted the board')
    await page.click('.board-delete-submit')
    const deletedSeen = await page.waitForFunction(() => (window.__smoke.boardDeletes || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!deletedSeen) return fail('the second click did not delete the board')
    const deleteCall = (await page.evaluate(() => window.__smoke.boardDeletes || []))[0]
    if (deleteCall?.boardId !== 'b3') return fail(`delete sent ${JSON.stringify(deleteCall)}`)
    const boardGone = await page.waitForFunction(() => !document.querySelector('#boards-list')?.textContent.includes('改名的看板'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!boardGone) return fail('the deleted board stayed in the list')
    if ((await page.textContent('#boards-heading')) !== '看板 · 2') return fail('the deleted board was still counted')
    // Closing and reopening the dialog retires a board write still in flight: its late failure must
    // not clear the draft, re-enable/disable the wrong control or show its error in the new form.
    await page.evaluate(() => { window.__smoke.boardWriteHold = 'alma.board.create'; window.__smoke.boardWriteFail = true })
    await page.click('.board-create-open')
    await page.waitForSelector('.board-create-form', { state: 'visible', timeout: 5000 })
    await page.fill('.board-create-name', '慢看板')
    await page.click('.board-create-submit')
    const heldCreate = await page.waitForFunction(() => (window.__smoke.boardCreates || []).length === 3, null, { timeout: 5000 }).then(() => true, () => false)
    if (!heldCreate) return fail('the delayed create did not reach the worker')
    await page.click('#close-orchestration')
    await page.click('#open-orchestration')
    await page.waitForSelector('.board-create-open', { state: 'visible', timeout: 5000 })
    await page.click('.board-create-open')
    await page.waitForSelector('.board-create-form', { state: 'visible', timeout: 5000 })
    await page.fill('.board-create-name', '新草稿')
    await page.evaluate(() => window.__smoke.boardWriteRelease())
    const createSettled = await page.waitForFunction(() => window.__smoke.boardWriteSettled === true, null, { timeout: 5000 }).then(() => true, () => false)
    if (!createSettled) return fail('the delayed create never settled')
    if ((await page.locator('.board-create-form').count()) !== 1) return fail('the delayed create closed or duplicated the reopened form')
    if ((await page.inputValue('.board-create-name')) !== '新草稿') return fail('the delayed create cleared the new draft')
    if (await page.locator('.board-create-form .dialog-error').isVisible()) return fail('the delayed create showed its error in the new form')
    if (await page.locator('.board-create-submit').isDisabled()) return fail('the delayed create left the new form busy')
    await page.click('.board-create-cancel')
    if (await page.locator('.board-create-form').count()) return fail('取消 kept the reopened create form')
    await page.evaluate(() => { window.__smoke.boardWriteHold = ''; window.__smoke.boardWriteFail = false })
    // A delayed rename that does succeed must likewise leave the form opened after the reopen alone;
    // only the board list is refreshed, and the new form keeps its own target and draft.
    await page.evaluate(() => { window.__smoke.boardWriteHold = 'alma.board.rename'; window.__smoke.boardWriteFail = false })
    await b1Row.locator('.board-rename-open').click()
    await page.waitForSelector('.board-rename-form', { state: 'visible', timeout: 5000 })
    await page.fill('.board-rename-name', '延迟改名')
    await page.click('.board-rename-submit')
    const heldRename = await page.waitForFunction(() => (window.__smoke.boardRenames || []).length === 3, null, { timeout: 5000 }).then(() => true, () => false)
    if (!heldRename) return fail('the delayed rename did not reach the worker')
    await page.click('#close-orchestration')
    await page.click('#open-orchestration')
    await page.waitForSelector('.board-create-open', { state: 'visible', timeout: 5000 })
    await b2Row.locator('.board-rename-open').click()
    await page.waitForSelector('.board-rename-form', { state: 'visible', timeout: 5000 })
    await page.fill('.board-rename-name', '第二块草稿')
    await page.evaluate(() => window.__smoke.boardWriteRelease())
    const renameSettled = await page.waitForFunction(() => window.__smoke.boardWriteSettled === true, null, { timeout: 5000 }).then(() => true, () => false)
    if (!renameSettled) return fail('the delayed rename never settled')
    if ((await page.locator('.board-rename-form').count()) !== 1) return fail('the delayed rename closed or duplicated the reopened form')
    if ((await page.inputValue('.board-rename-name')) !== '第二块草稿') return fail('the delayed rename cleared the new draft')
    if (await page.locator('.board-rename-form .dialog-error').isVisible()) return fail('the delayed rename showed an error in the new form')
    if (await page.locator('.board-rename-submit').isDisabled()) return fail('the delayed rename left the new form busy')
    await page.click('.board-rename-cancel')
    if (await page.locator('.board-rename-form').count()) return fail('取消 kept the reopened rename form')
    const delayedRenameSeen = await page.waitForFunction(() => document.querySelector('#boards-list')?.textContent.includes('延迟改名'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!delayedRenameSeen) return fail('the delayed rename did not refresh the list')
    await page.evaluate(() => { window.__smoke.boardWriteHold = ''; window.__smoke.boardWriteFail = false })
    // A delayed delete failure must not disarm or error the board armed in the reopened dialog.
    await page.evaluate(() => { window.__smoke.boardWriteHold = 'alma.board.delete'; window.__smoke.boardWriteFail = true })
    await page.locator('#boards-list .board-item', { hasText: '延迟改名' }).locator('.board-delete-open').click()
    await page.click('.board-delete-submit')
    const heldDelete = await page.waitForFunction(() => (window.__smoke.boardDeletes || []).length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!heldDelete) return fail('the delayed delete did not reach the worker')
    await page.click('#close-orchestration')
    await page.click('#open-orchestration')
    await page.waitForSelector('.board-create-open', { state: 'visible', timeout: 5000 })
    await b2Row.locator('.board-delete-open').click()
    if ((await page.locator('.board-delete-confirm').count()) !== 1) return fail('the reopened dialog did not arm the board again')
    await page.evaluate(() => window.__smoke.boardWriteRelease())
    const deleteSettled = await page.waitForFunction(() => window.__smoke.boardWriteSettled === true, null, { timeout: 5000 }).then(() => true, () => false)
    if (!deleteSettled) return fail('the delayed delete never settled')
    if ((await page.locator('.board-delete-confirm').count()) !== 1) return fail('the delayed delete disarmed or duplicated the reopened confirmation')
    if (!((await page.textContent('.board-delete-confirm .board-delete-text')) || '').includes('空看板')) return fail('the delayed delete retargeted the reopened confirmation')
    if (await page.locator('.board-delete-confirm .dialog-error').isVisible()) return fail('the delayed delete showed its error in the new confirmation')
    if (await page.locator('.board-delete-submit').isDisabled()) return fail('the delayed delete left the new confirmation busy')
    await page.click('.board-delete-cancel')
    if (await page.locator('.board-delete-confirm').count()) return fail('取消 kept the reopened confirmation')
    await page.evaluate(() => { window.__smoke.boardWriteHold = ''; window.__smoke.boardWriteFail = false })
    // An empty list explains itself.
    await page.evaluate(() => { window.__smoke.boards.length = 0 })
    await page.click('#orchestration-refresh')
    const empty = await page.waitForFunction(() => document.querySelector('#boards-list')?.textContent.includes('Alma 里还没有看板'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!empty) return fail('an empty board list did not explain itself')
    // Only the board reads, the three writes and the one card screen went out; nothing else moved.
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const boardRoutes = [...new Set(requests.filter(name => name.startsWith('alma.board')))]
    if (boardRoutes.sort().join(',') !== 'alma.board.add,alma.board.cards,alma.board.create,alma.board.delete,alma.board.edit,alma.board.move,alma.board.remove,alma.board.rename,alma.board.run,alma.board.send,alma.boards') return fail(`unexpected board requests ${boardRoutes.join(',')}`)
    if (requests.filter(name => name === 'alma.board.move').length !== 1) return fail('the card was not moved exactly once')
    if (requests.filter(name => name === 'alma.board.run').length !== 1) return fail('the card was not started exactly once')
    if (requests.filter(name => name === 'alma.board.add').length !== 1) return fail('the card was not added exactly once')
    if (requests.filter(name => name === 'alma.board.send').length !== 1) return fail('the card was not sent work exactly once')
    if (requests.filter(name => name === 'alma.board.edit').length !== 2) return fail('the card was not edited exactly twice')
    if (requests.filter(name => name === 'alma.board.remove').length !== 1) return fail('the card was not deleted exactly once')
    if (requests.filter(name => name === 'alma.board.create').length !== 3) return fail('the refused, saved and delayed creates did not each go out once')
    if (requests.filter(name => name === 'alma.board.rename').length !== 3) return fail('the refused, saved and delayed renames did not each go out once')
    if (requests.filter(name => name === 'alma.board.delete').length !== 2) return fail('the saved and delayed deletes did not each go out once')
    if (requests.filter(name => name === 'alma.herdr.read').length !== 1) return fail('the card screen was not read exactly once')
    // The board writes are the only writes this check expects; the filter would otherwise catch
    // their `create`/`delete` names as unrelated mutations.
    const mutating = requests.filter(name => !name.startsWith('alma.board.') && /\.dispatch$|steer|decide|\.stop$|\.toggle$|\.delete$|\.create$|\.update$|herdr\.send$|herdr\.new$/.test(name))
    if (mutating.length) return fail(`an unexpected write was sent: ${mutating.join(',')}`)
    await page.click('#close-orchestration')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: counts, needs-you, columns, a card's screen, one move, a two-click run, one added card, one send, one edit and one refused save with the draft kept across collapse, one two-click delete, a project-scoped create with a duplicate refusal, a rename that retargets between boards and a two-click delete with its consequences, and cached collapse`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Alma's memory store sits in the thread menu, read-only: a page of memories, a `加载更多` that
// asks for the next offset, and a search box that reaches semantic search only on Enter.
async function checkMemories() {
  const label = 'memories'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=memories`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [{ id: 't-mem', title: 'Memory chat', workspaceId: 'w1', updatedAt: '2026-01-01T00:00:00.000Z' }],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.locator('.nav-item', { hasText: 'Memory chat' }).click()
    await page.click('#thread-actions')
    await page.click('#open-memories')
    const opened = await page.waitForFunction(() => document.querySelector('#memories-dialog')?.open
      && document.querySelectorAll('#memories-list .memory-item').length === 20, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the first page of memories did not load')
    // The status line is a separate read: Alma has no embedding provider in this fixture, so the
    // panel says semantic search is unavailable without disabling the box or touching the list.
    const embedding = page.locator('#memories-embedding')
    if (!(await embedding.isVisible())) return fail('the embedding status line is not visible')
    const emptyStatus = await page.waitForFunction(() => document.querySelector('#memories-embedding')?.textContent === 'Alma 未配置嵌入模型，语义检索不可用', null, { timeout: 5000 }).then(() => true, () => false)
    if (!emptyStatus) return fail(`the empty status reads ${JSON.stringify(await page.textContent('#memories-embedding'))}`)
    if (await page.locator('#memory-search').isDisabled()) return fail('the empty status disabled the search box')
    if ((await page.textContent('#memories-summary')) !== '共 25 条 · 已显示 20 条') return fail(`the summary reads ${await page.textContent('#memories-summary')}`)
    const first = page.locator('#memories-list .memory-item').first()
    const content = (await first.locator('.memory-content').textContent()) || ''
    if (!content.includes('用户偏好深色模式')) return fail(`the first memory reads ${JSON.stringify(content)}`)
    const chips = await first.locator('.memory-chip').allTextContents()
    if (chips.join(',') !== '会话,长期,#偏好,#ui') return fail(`the chips read ${chips.join(',')}`)
    // A memory that names its thread can open it in Alma.
    await first.locator('.memory-thread').click()
    const openedThread = await page.evaluate(() => window.__smoke.requests()
      .some(([name, input]) => name === 'alma.thread.open' && input?.threadId === 't-mem'))
    if (!openedThread) return fail('the thread button did not open its conversation')
    // The second page asks for the next offset and appends to the list.
    await page.click('#memories-more')
    const appended = await page.waitForFunction(() => document.querySelectorAll('#memories-list .memory-item').length === 25, null, { timeout: 5000 }).then(() => true, () => false)
    if (!appended) return fail('加载更多 did not append the second page')
    if (await page.locator('#memories-more').isVisible()) return fail('加载更多 stayed visible past the last page')
    const offsets = await page.evaluate(() => window.__smoke.requests()
      .filter(([name]) => name === 'alma.memories').map(([, input]) => input?.offset))
    if (offsets.join(',') !== '0,20') return fail(`the page offsets are ${offsets.join(',')}`)
    // Enter in the search box runs Alma's semantic search once, with the trimmed query.
    await page.fill('#memory-search', '  深色  ')
    await page.press('#memory-search', 'Enter')
    const searched = await page.waitForFunction(() => document.querySelectorAll('#memories-list .memory-item').length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!searched) return fail('the search did not narrow the list')
    if ((await page.textContent('#memories-summary')) !== '搜索到 1 条') return fail(`the search summary reads ${await page.textContent('#memories-summary')}`)
    const searches = await page.evaluate(() => window.__smoke.memorySearches)
    if (searches.length !== 1 || searches[0]?.query !== '深色' || searches[0]?.limit !== 20) return fail(`the search sent ${JSON.stringify(searches)}`)
    // A search with no hits says so rather than showing an empty box.
    await page.fill('#memory-search', '不存在的记忆')
    await page.press('#memory-search', 'Enter')
    const emptySearch = await page.waitForFunction(() => document.querySelector('#memories-list')?.textContent.includes('没有匹配的记忆'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!emptySearch) return fail('an empty search did not explain itself')
    // Clearing the box and pressing Enter goes back to the first page.
    await page.fill('#memory-search', '')
    await page.press('#memory-search', 'Enter')
    const cleared = await page.waitForFunction(() => document.querySelectorAll('#memories-list .memory-item').length === 20, null, { timeout: 5000 }).then(() => true, () => false)
    if (!cleared) return fail('clearing the search did not return to the list')
    // Read-only while browsing: nothing created, changed or deleted a memory.
    const reads = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const mutating = reads.filter(name => /memor(y|ies)\.(add|create|delete|update|save|post|edit)/.test(name))
    if (mutating.length) return fail(`a memory mutation was sent while browsing: ${mutating.join(',')}`)
    // A new memory: the form refuses an empty one, then writes once and lands at the top.
    await page.click('#memory-new')
    if (!(await page.locator('#memory-form').isVisible())) return fail('the new-memory form did not open')
    await page.click('#memory-save')
    if (!((await page.textContent('#memory-form-error')) || '').includes('先写下')) return fail('an empty memory was accepted')
    // The status read is `alma.memory.embedding`; the write checks below must not count it.
    const writes = () => page.evaluate(() => window.__smoke.requests().filter(([name]) => /^alma\.memory\./.test(name) && name !== 'alma.memory.embedding'))
    if ((await writes()).length) return fail('an empty memory reached the worker')
    await page.fill('#memory-content', '发布前先跑冒烟')
    await page.fill('#memory-tags', '发布, #冒烟, 发布')
    await page.selectOption('#memory-durability', 'temporary')
    await page.click('#memory-save')
    const created = await page.waitForFunction(() => document.querySelector('#memories-list .memory-item .memory-content')?.textContent === '发布前先跑冒烟', null, { timeout: 5000 }).then(() => true, () => false)
    if (!created) return fail('the new memory did not appear at the top')
    if ((await page.textContent('#memories-summary')) !== '共 26 条 · 已显示 20 条') return fail(`the created summary reads ${await page.textContent('#memories-summary')}`)
    const firstRow = page.locator('#memories-list .memory-item').first()
    const createdChips = await firstRow.locator('.memory-chip').allTextContents()
    if (createdChips.join(',') !== '手动,临时,#发布,#冒烟') return fail(`the created chips read ${createdChips.join(',')}`)
    const createCall = (await writes()).find(([name]) => name === 'alma.memory.create')?.[1]
    if (createCall?.content !== '发布前先跑冒烟' || createCall?.tags !== '发布, #冒烟, 发布' || createCall?.durability !== 'temporary') return fail(`create sent ${JSON.stringify(createCall)}`)
    // Editing prefills the form and writes the changed content back to the same memory.
    await firstRow.locator('.memory-edit').click()
    if ((await page.inputValue('#memory-content')) !== '发布前先跑冒烟') return fail('the edit form is not prefilled')
    await page.fill('#memory-content', '发布前先跑冒烟并看截图')
    await page.click('#memory-save')
    const edited = await page.waitForFunction(() => document.querySelector('#memories-list .memory-item .memory-content')?.textContent === '发布前先跑冒烟并看截图', null, { timeout: 5000 }).then(() => true, () => false)
    if (!edited) return fail('the edited memory did not redraw')
    const updateCall = (await writes()).find(([name]) => name === 'alma.memory.update')?.[1]
    if (!updateCall?.id.startsWith('m-new-') || updateCall?.content !== '发布前先跑冒烟并看截图') return fail(`update sent ${JSON.stringify(updateCall)}`)
    // Deleting takes two clicks: the first only arms the button.
    const remove = page.locator('#memories-list .memory-item').first().locator('.memory-delete')
    await remove.click()
    if ((await remove.textContent()) !== '确认删除') return fail('the first delete click did not ask for confirmation')
    if ((await writes()).some(([name]) => name === 'alma.memory.delete')) return fail('one click deleted a memory')
    await remove.click()
    const deleted = await page.waitForFunction(() => document.querySelector('#memories-summary')?.textContent === '共 25 条 · 已显示 20 条', null, { timeout: 5000 }).then(() => true, () => false)
    if (!deleted) return fail(`the deleted memory did not leave the list: ${await page.textContent('#memories-summary')} / ${JSON.stringify(await writes())}`)
    const deleteCall = (await writes()).find(([name]) => name === 'alma.memory.delete')?.[1]
    if (!deleteCall?.id.startsWith('m-new-')) return fail(`delete sent ${JSON.stringify(deleteCall)}`)
    const unexpected = (await writes()).map(([name]) => name).filter(name => !['alma.memory.create', 'alma.memory.update', 'alma.memory.delete'].includes(name))
    if (unexpected.length) return fail(`an unexpected memory write was sent: ${unexpected.join(',')}`)
    // The status follows Alma: a configured model is named, a failed read says so and offers 重试,
    // and neither changes what the search box sends.
    await page.evaluate(() => { window.__smoke.memoryEmbedding = 'text-embedding-3-small' })
    await page.click('#memories-refresh')
    const named = await page.waitForFunction(() => document.querySelector('#memories-embedding')?.textContent === '语义检索由 text-embedding-3-small 提供', null, { timeout: 5000 }).then(() => true, () => false)
    if (!named) return fail(`the model status reads ${JSON.stringify(await page.textContent('#memories-embedding'))}`)
    await page.evaluate(() => { window.__smoke.memoryEmbeddingFails = true })
    await page.click('#memories-refresh')
    const failedStatus = await page.waitForFunction(() => (document.querySelector('#memories-embedding')?.textContent || '').startsWith('无法读取嵌入模型状态：'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedStatus) return fail(`the failed status reads ${JSON.stringify(await page.textContent('#memories-embedding'))}`)
    if (!(await page.locator('.memory-embedding-retry').isVisible())) return fail('a failed status offered no retry')
    await page.evaluate(() => { window.__smoke.memoryEmbeddingFails = false; window.__smoke.memoryEmbedding = 'bge-m3' })
    await page.click('.memory-embedding-retry')
    const retried = await page.waitForFunction(() => document.querySelector('#memories-embedding')?.textContent === '语义检索由 bge-m3 提供', null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail(`the retried status reads ${JSON.stringify(await page.textContent('#memories-embedding'))}`)
    // Search still sends exactly the trimmed query and limit; the status read never joins it.
    const searchCount = await page.evaluate(() => window.__smoke.memorySearches.length)
    await page.fill('#memory-search', '  构建  ')
    await page.press('#memory-search', 'Enter')
    await page.waitForFunction(count => window.__smoke.memorySearches.length > count, searchCount, { timeout: 5000 }).catch(() => {})
    const lastSearch = await page.evaluate(() => window.__smoke.memorySearches.at(-1))
    if (lastSearch?.query !== '构建' || lastSearch?.limit !== 20) return fail(`the search after the status read sent ${JSON.stringify(lastSearch)}`)
    if (await page.locator('#memory-search').isDisabled()) return fail('the status line disabled the search box')
    await page.click('#close-memories')
    if (await page.locator('#memories-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: paging, search on Enter, create, edit, two-click delete, the empty states and the embedding status (none, a model, a failed read with retry) all reach the worker`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

// Herdr's workspaces sit under the swarm roster, read-only: a workspace row counts its chats and
// free panes, expanding it draws each pane's name, agent and status, and collapsing keeps them
// cached, so reopening a workspace asks Alma for nothing.
async function checkHerdr() {
  const label = 'herdr workspaces'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=herdr`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog([], []))
    await page.click('#show-explorer')
    await page.click('#open-orchestration')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#herdr-workspaces .herdr-workspace').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the herdr workspaces did not load')
    if ((await page.textContent('#herdr-heading')) !== '终端会话 · 2') return fail(`the heading reads ${await page.textContent('#herdr-heading')}`)
    const names = await page.locator('#herdr-workspaces .herdr-workspace-name').allTextContents()
    if (names.join(',') !== 'Alma-work,skate-dev') return fail(`the workspace order is ${names.join(',')}`)
    const firstRow = page.locator('#herdr-workspaces .herdr-workspace').first()
    const row = firstRow.locator('.herdr-workspace-row')
    if ((await row.getAttribute('aria-expanded')) !== 'false') return fail('the workspace started expanded')
    if ((await firstRow.locator('.herdr-workspace-count').textContent()) !== '3 个会话 · 1 空闲') return fail(`the workspace count reads ${await firstRow.locator('.herdr-workspace-count').textContent()}`)
    if ((await firstRow.locator('.herdr-workspace-folder').textContent()) !== 'alma-work') return fail('the folder name did not render')
    await row.click()
    const expanded = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#herdr-workspaces .herdr-workspace')]
        .find(node => node.querySelector('.herdr-workspace-name')?.textContent === 'Alma-work')
      return item?.querySelector('.herdr-workspace-row')?.getAttribute('aria-expanded') === 'true' && item.querySelectorAll('.herdr-chat').length === 3
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('the chats did not expand')
    const tabs = await firstRow.locator('.herdr-chat-tab').allTextContents()
    if (tabs.join(',') !== '发布 0.21.0,写文档,Shell') return fail(`the chat order is ${tabs.join(',')}`)
    const chats = firstRow.locator('.herdr-chat')
    const statuses = await chats.locator('.herdr-chat-status').allTextContents()
    if (statuses.join(',') !== '空闲,工作中,状态未知') return fail(`the statuses read ${statuses.join(',')}`)
    if ((await chats.nth(1).locator('.herdr-chat-follow').textContent()) !== '跟随中') return fail('the followed chat is not marked')
    if ((await chats.nth(2).locator('.herdr-chat-agent').textContent()) !== '无 agent') return fail('a bare shell did not read as no agent')
    const panes = await chats.locator('.herdr-chat-pane').allTextContents()
    if (panes.join(',') !== 'hc:t1,hc:t2,hc:t3') return fail(`the pane ids read ${panes.join(',')}`)
    // Collapsing keeps the chats cached; reopening them asks Alma for nothing.
    await row.click()
    const collapsed = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#herdr-workspaces .herdr-workspace')]
        .find(node => node.querySelector('.herdr-workspace-name')?.textContent === 'Alma-work')
      return item?.querySelector('.herdr-workspace-row')?.getAttribute('aria-expanded') === 'false' && !item.querySelector('.herdr-chats')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!collapsed) return fail('the workspace did not collapse')
    await row.click()
    const reopened = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#herdr-workspaces .herdr-workspace')]
        .find(node => node.querySelector('.herdr-workspace-name')?.textContent === 'Alma-work')
      return item?.querySelectorAll('.herdr-chat').length === 3
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!reopened) return fail('the cached chats did not reopen')
    const reads = await page.evaluate(() => window.__smoke.workspaceRequests)
    if (reads !== 1) return fail(`expanding asked for the workspaces ${reads} times`)
    // A workspace with no chats explains itself.
    const emptyRow = page.locator('#herdr-workspaces .herdr-workspace', { hasText: 'skate-dev' })
    await emptyRow.locator('.herdr-workspace-row').click()
    const empty = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#herdr-workspaces .herdr-workspace')]
        .find(node => node.querySelector('.herdr-workspace-name')?.textContent === 'skate-dev')
      return item?.textContent.includes('这个工作区还没有会话')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!empty) return fail('an empty workspace did not explain itself')
    // Launching a chat: an empty task never reaches the worker, then one task sends and its pane
    // appears in the expanded workspace.
    await page.click('#herdr-new')
    if (!(await page.locator('#herdr-form').isVisible())) return fail('the launch form did not open')
    const workspaceOptions = await page.locator('#herdr-workspace option').allTextContents()
    if (workspaceOptions.join(',') !== 'Alma-work · alma-work,skate-dev') return fail(`the workspace options read ${workspaceOptions.join(',')}`)
    const agentOptions = await page.locator('#herdr-agent option').allTextContents()
    if (agentOptions.join(',') !== 'Alma 默认 agent,claude,codex,pi') return fail(`the agent options read ${agentOptions.join(',')}`)
    const launchThreadOptions = await page.locator('#herdr-new-thread option').allTextContents()
    if (launchThreadOptions.join(',') !== '不跟随,个人助手 · Smoke 助手,后台运行 · 后台写文档') return fail(`the launch thread options read ${launchThreadOptions.join(',')}`)
    await page.click('#herdr-start')
    if (!((await page.textContent('#herdr-form-error')) || '').includes('先写下')) return fail('an empty task was accepted')
    const launchRequests = () => page.evaluate(() => window.__smoke.requests().filter(([name]) => name === 'alma.herdr.new'))
    if ((await launchRequests()).length) return fail('an empty task reached the worker')
    await page.selectOption('#herdr-workspace', 'hc:w1')
    await page.selectOption('#herdr-agent', 'codex')
    await page.selectOption('#herdr-new-thread', 'personal')
    await page.fill('#herdr-title', '新终端')
    await page.fill('#herdr-task', '跑冒烟')
    await page.click('#herdr-start')
    const launched = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#herdr-workspaces .herdr-workspace')]
        .find(node => node.querySelector('.herdr-workspace-name')?.textContent === 'Alma-work')
      return document.querySelector('#herdr-form')?.hidden === true
        && item?.querySelectorAll('.herdr-chat').length === 4
        && item?.textContent.includes('hc:new1')
        && item?.textContent.includes('工作中')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!launched) return fail('the launched chat did not appear')
    const launchCall = (await launchRequests())[0]?.[1]
    if (launchCall?.workspace !== 'hc:w1' || launchCall?.text !== '跑冒烟' || launchCall?.agent !== 'codex' || launchCall?.title !== '新终端' || launchCall?.threadId !== 'personal') return fail(`launch sent ${JSON.stringify(launchCall)}`)
    // 查看 reads the pane's visible screen, shows it without terminal escapes, and refreshes on demand.
    await page.locator('#herdr-workspaces .herdr-chat-view').first().click()
    const screenShown = await page.waitForFunction(() => {
      const text = document.querySelector('#herdr-screen-text')?.textContent || ''
      return document.querySelector('#herdr-screen-dialog')?.open === true
        && text.includes('$ npm test') && text.includes('✓ all green') && !text.includes('\x1b')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!screenShown) return fail('the pane screen did not render clean text')
    if ((await page.textContent('#herdr-screen-title')) !== '发布 0.21.0') return fail('the screen dialog does not name the chat')
    const screenReads = () => page.evaluate(() => window.__smoke.herdrReads || [])
    if (JSON.stringify(await screenReads()) !== '["hc:t1"]') return fail(`the screen read sent ${JSON.stringify(await screenReads())}`)
    await page.click('#herdr-screen-refresh')
    const refreshed = await page.waitForFunction(() => (window.__smoke.herdrReads || []).length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!refreshed) return fail('the screen did not refresh')
    // Keys are real terminal input: every button is there, arms on the first click and sends only
    // on the second. A chat with an agent has no free-form command entry.
    if (await page.locator('#herdr-keys').isHidden()) return fail('the key row is missing on a chat screen')
    const keyLabels = await page.locator('#herdr-keys [data-key]').allTextContents()
    if (keyLabels.join(',') !== 'Enter,Esc,Tab,↑,↓,←,→,Ctrl-C') return fail(`the key buttons read ${keyLabels.join(',')}`)
    if (await page.locator('#herdr-run-form').isVisible()) return fail('the run form is shown for a chat with an agent')
    const keyCalls = () => page.evaluate(() => window.__smoke.herdrKeys || [])
    await page.click('#herdr-keys [data-key="ctrl+c"]')
    if ((await page.textContent('#herdr-keys [data-key="ctrl+c"]')) !== '确认 Ctrl-C') return fail('the first click did not arm Ctrl-C')
    if ((await keyCalls()).length) return fail('the first click sent a key')
    await page.click('#herdr-keys [data-key="ctrl+c"]')
    const keySeen = await page.waitForFunction(() => (window.__smoke.herdrKeys || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!keySeen) return fail('the second click did not send the key')
    const keyCall = (await keyCalls())[0]
    if (keyCall?.paneId !== 'hc:t1' || JSON.stringify(keyCall?.keys) !== '["ctrl+c"]') return fail(`keys sent ${JSON.stringify(keyCall)}`)
    if ((await page.textContent('#herdr-keys [data-key="ctrl+c"]')) !== 'Ctrl-C') return fail('the key stayed armed after sending')
    const keyReread = await page.waitForFunction(() => (window.__smoke.herdrReads || []).length === 3, null, { timeout: 5000 }).then(() => true, () => false)
    if (!keyReread) return fail('the screen did not refresh after a key')
    // The composer hands the next task to this chat, trims it, and re-reads the screen afterwards.
    if (await page.locator('#herdr-send-form').isHidden()) return fail('the composer is hidden for a chat with an agent')
    await page.fill('#herdr-send-text', '  继续跑测试 ')
    await page.click('#herdr-send')
    const sendSeen = await page.waitForFunction(() => (window.__smoke.herdrSends || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!sendSeen) return fail('the task did not reach the worker')
    const sent = (await page.evaluate(() => window.__smoke.herdrSends || []))[0]
    if (sent?.paneId !== 'hc:t1' || sent?.text !== '继续跑测试') return fail(`send read ${JSON.stringify(sent)}`)
    if ((await page.inputValue('#herdr-send-text')) !== '') return fail('the sent task was not cleared')
    const reread = await page.waitForFunction(() => (window.__smoke.herdrReads || []).length === 4, null, { timeout: 5000 }).then(() => true, () => false)
    if (!reread) return fail('the screen did not refresh after sending')
    // Answering the choice on the screen sends the option and any words; 提交 presses Enter alone.
    if (await page.locator('#herdr-answer-form').isHidden()) return fail('the answer form is hidden for a chat with an agent')
    await page.fill('#herdr-answer-option', '1')
    await page.fill('#herdr-answer-text', '没问题')
    await page.click('#herdr-answer')
    const answered = await page.waitForFunction(() => (window.__smoke.herdrAnswers || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!answered) return fail('the answer did not reach the worker')
    const answerCall = (await page.evaluate(() => window.__smoke.herdrAnswers || []))[0]
    if (answerCall?.paneId !== 'hc:t1' || answerCall?.option !== 1 || answerCall?.text !== '没问题' || answerCall?.submit !== false) return fail(`answer sent ${JSON.stringify(answerCall)}`)
    if ((await page.inputValue('#herdr-answer-option')) !== '' || (await page.inputValue('#herdr-answer-text')) !== '') return fail('the answered choice was not cleared')
    const nextShown = await page.waitForFunction(() => {
      const node = document.querySelector('#herdr-answer-next')
      return node && !node.hidden && node.textContent.includes('还要继续吗？') && node.textContent.includes('1. 是')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!nextShown) return fail('the next choice was not shown')
    const answerReread = await page.waitForFunction(() => (window.__smoke.herdrReads || []).length === 5, null, { timeout: 5000 }).then(() => true, () => false)
    if (!answerReread) return fail('the screen did not refresh after answering')
    await page.click('#herdr-answer-submit')
    const submitted = await page.waitForFunction(() => (window.__smoke.herdrAnswers || []).length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!submitted) return fail('提交 did not reach the worker')
    const submitCall = (await page.evaluate(() => window.__smoke.herdrAnswers || []))[1]
    if (submitCall?.paneId !== 'hc:t1' || submitCall?.submit !== true || submitCall?.option !== undefined) return fail(`提交 sent ${JSON.stringify(submitCall)}`)
    const submitReread = await page.waitForFunction(() => (window.__smoke.herdrReads || []).length === 6, null, { timeout: 5000 }).then(() => true, () => false)
    if (!submitReread) return fail('the screen did not refresh after 提交')
    // Following hands the chat to Alma's personal agent; 取消跟随 takes it back.
    if (await page.locator('#herdr-follow-form').isHidden()) return fail('the follow form is hidden for an agent chat')
    const followThreadOptions = await page.locator('#herdr-follow-thread option').allTextContents()
    if (followThreadOptions.join(',') !== '选择一个可跟随的 Alma 会话,个人助手 · Smoke 助手,后台运行 · 后台写文档') return fail(`the follow thread options read ${followThreadOptions.join(',')}`)
    if ((await page.locator('#herdr-follow-thread').inputValue()) !== '') return fail('a follow thread was preselected')
    await page.click('#herdr-follow')
    if (!((await page.textContent('#herdr-follow-error')) || '').includes('先写下')) return fail('an empty follow task was accepted')
    if ((await page.evaluate(() => (window.__smoke.herdrFollows || []).length)) !== 0) return fail('an empty follow task reached the worker')
    await page.fill('#herdr-follow-task', '等它跑完测试')
    await page.click('#herdr-follow')
    if (!((await page.textContent('#herdr-follow-error')) || '').includes('先选择一个')) return fail('a follow without a chosen Alma thread was accepted')
    if ((await page.evaluate(() => (window.__smoke.herdrFollows || []).length)) !== 0) return fail('a follow without a chosen Alma thread reached the worker')
    await page.selectOption('#herdr-follow-thread', 'run-1')
    await page.fill('#herdr-follow-task', '  等它跑完测试  ')
    await page.click('#herdr-follow')
    const followedSeen = await page.waitForFunction(() => (window.__smoke.herdrFollows || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!followedSeen) return fail('the follow did not reach the worker')
    const followCall = (await page.evaluate(() => window.__smoke.herdrFollows || []))[0]
    if (followCall?.paneId !== 'hc:t1' || followCall?.threadId !== 'run-1' || followCall?.task !== '等它跑完测试' || followCall?.stop !== undefined) return fail(`follow sent ${JSON.stringify(followCall)}`)
    await page.waitForSelector('#herdr-unfollow', { state: 'visible', timeout: 5000 })
    if (await page.locator('#herdr-follow-form').isVisible()) return fail('the follow form stayed after following')
    await page.click('#herdr-unfollow')
    const unfollowed = await page.waitForFunction(() => (window.__smoke.herdrFollows || []).length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!unfollowed) return fail('取消跟随 did not reach the worker')
    const unfollowCall = (await page.evaluate(() => window.__smoke.herdrFollows || []))[1]
    if (unfollowCall?.paneId !== 'hc:t1' || unfollowCall?.stop !== true || unfollowCall?.task !== undefined || unfollowCall?.threadId !== undefined) return fail(`unfollow sent ${JSON.stringify(unfollowCall)}`)
    await page.waitForSelector('#herdr-follow-form', { state: 'visible', timeout: 5000 })
    await page.click('#herdr-screen-close')
    if (await page.locator('#herdr-screen-dialog[open]').count()) return fail('the screen dialog did not close')
    // A bare shell has no agent to hand work to, so it stays read-only for tasks and following —
    // but it is the one pane that accepts a free-form command. That command is typed for real,
    // so the first click only arms it and the second runs it.
    await page.locator('#herdr-workspaces .herdr-chat-view').nth(2).click()
    await page.waitForFunction(() => document.querySelector('#herdr-screen-dialog')?.open === true, null, { timeout: 5000 })
    if (await page.locator('#herdr-send-form').isVisible()) return fail('the composer is shown for a bare shell')
    if (await page.locator('#herdr-follow-form').isVisible()) return fail('the follow form is shown for a bare shell')
    if (await page.locator('#herdr-keys').isHidden()) return fail('the key row is missing for a bare shell')
    if (await page.locator('#herdr-run-form').isHidden()) return fail('the run form is hidden for a bare shell')
    const runCalls = () => page.evaluate(() => window.__smoke.herdrRuns || [])
    await page.click('#herdr-run')
    if (!((await page.textContent('#herdr-run-error')) || '').includes('先写下')) return fail('an empty command was accepted')
    if ((await runCalls()).length) return fail('an empty command reached the worker')
    await page.fill('#herdr-run-text', '  echo hi  ')
    await page.click('#herdr-run')
    if ((await page.textContent('#herdr-run')) !== '确认运行') return fail('the first click did not arm the command')
    if ((await runCalls()).length) return fail('the first click ran the command')
    await page.click('#herdr-run')
    const runSeen = await page.waitForFunction(() => (window.__smoke.herdrRuns || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!runSeen) return fail('the second click did not run the command')
    const runCall = (await runCalls())[0]
    if (runCall?.paneId !== 'hc:t3' || runCall?.text !== 'echo hi') return fail(`run sent ${JSON.stringify(runCall)}`)
    const runReread = await page.waitForFunction(() => (window.__smoke.herdrReads || []).length === 8, null, { timeout: 5000 }).then(() => true, () => false)
    if (!runReread) return fail('the screen did not refresh after running a command')
    // Closing a chat takes two clicks, then the chat leaves the roster.
    await page.click('#herdr-close-chat')
    if ((await page.textContent('#herdr-close-chat')) !== '确认关闭') return fail('the first click did not arm the close')
    if ((await page.evaluate(() => (window.__smoke.herdrCloses || []).length)) !== 0) return fail('the first click closed the chat')
    await page.click('#herdr-close-chat')
    const closeSeen = await page.waitForFunction(() => (window.__smoke.herdrCloses || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!closeSeen) return fail('the second click did not close the chat')
    if ((await page.evaluate(() => window.__smoke.herdrCloses[0]?.paneId)) !== 'hc:t3') return fail('the wrong pane was closed')
    await page.waitForFunction(() => !document.querySelector('#herdr-screen-dialog')?.open, null, { timeout: 5000 })
    const gone = await page.waitForFunction(() => {
      const item = [...document.querySelectorAll('#herdr-workspaces .herdr-workspace')]
        .find(node => node.querySelector('.herdr-workspace-name')?.textContent === 'Alma-work')
      return item?.querySelectorAll('.herdr-chat').length === 3 && !item.textContent.includes('hc:t3')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!gone) return fail('the closed chat did not leave the roster')
    if ((await page.evaluate(() => window.__smoke.workspaces[0].chats.length)) !== 3) return fail('the shim still holds the closed chat')
    // An empty herdr explains itself too.
    await page.evaluate(() => { window.__smoke.workspaces.length = 0 })
    await page.click('#orchestration-refresh')
    const emptyAll = await page.waitForFunction(() => document.querySelector('#herdr-workspaces')?.textContent.includes('还没有终端会话'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!emptyAll) return fail('an empty herdr did not explain itself')
    // Only the workspace read and the one launch were sent; nothing else touched herdr. The sleeping
    // read rides the same refresh but never writes: no wake was sent for an empty list.
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const herdrRoutes = requests.filter(name => /^alma\.herdr\./.test(name))
    const unexpectedHerdr = herdrRoutes.filter(name => name !== 'alma.herdr.workspaces' && name !== 'alma.herdr.sleeping' && name !== 'alma.herdr.followTargets' && name !== 'alma.herdr.new' && name !== 'alma.herdr.read' && name !== 'alma.herdr.keys' && name !== 'alma.herdr.run' && name !== 'alma.herdr.send' && name !== 'alma.herdr.answer' && name !== 'alma.herdr.close' && name !== 'alma.herdr.follow')
    if (unexpectedHerdr.length) return fail(`an unexpected herdr route was sent: ${unexpectedHerdr.join(',')}`)
    if (herdrRoutes.filter(name => name === 'alma.herdr.followTargets').length !== 1) return fail('the follow targets were not read exactly once')
    if (herdrRoutes.filter(name => name === 'alma.herdr.new').length !== 1) return fail('the launch was not sent exactly once')
    if (herdrRoutes.filter(name => name === 'alma.herdr.read').length !== 8) return fail('the screens were not read at each step')
    if (herdrRoutes.filter(name => name === 'alma.herdr.keys').length !== 1) return fail('the key was not sent exactly once')
    if (herdrRoutes.filter(name => name === 'alma.herdr.run').length !== 1) return fail('the command was not run exactly once')
    if (herdrRoutes.filter(name => name === 'alma.herdr.send').length !== 1) return fail('the task was not sent exactly once')
    if (herdrRoutes.filter(name => name === 'alma.herdr.answer').length !== 2) return fail('the choice was not answered twice')
    if (herdrRoutes.filter(name => name === 'alma.herdr.close').length !== 1) return fail('the chat was not closed exactly once')
    if (herdrRoutes.filter(name => name === 'alma.herdr.follow').length !== 2) return fail('the chat was not followed and unfollowed exactly once each')
    // Nothing is asleep in this mode, so the section stays hidden and no wake is ever sent.
    if (await page.locator('#herdr-sleeping').isVisible()) return fail('the sleeping section drew with nothing asleep')
    if (herdrRoutes.includes('alma.herdr.wake')) return fail('a wake was sent with nothing asleep')
    await page.click('#close-orchestration')
    if (await page.locator('#orchestration-dialog[open]').count()) return fail('the dialog did not close')
    console.log(`ok    ${label}: workspace counts, expandable panes, statuses, cached collapse, one launch, clean screens, one continued task, one armed key, one armed bare-shell command, two answers, one follow and unfollow, a two-click close and the empty states`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkTrash() {
  const label = 'trash'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const thread = (id, title, workspaceId) => ({
    id, title, workspaceId, busy: false, updatedAt: 5, model: null,
    favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null
  })
  try {
    await page.goto(`${origin}/chat.html?mode=trash`, { waitUntil: 'load' })
    const workspace = { id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }
    await page.evaluate(([threads, workspaces]) => window.__smoke.pushCatalog(threads, workspaces), [[thread('t-trash', 'Trash chat', 'w1')], [workspace]])
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.locator('.nav-item', { hasText: 'Trash chat' }).click()
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Trash chat', null, { timeout: 5000 })
    await page.fill('#draft', 'unsent trash draft')
    // Deleting takes two clicks: the first only arms the menu item and explains the recycle bin.
    await page.click('#thread-actions')
    await page.click('#delete-thread')
    if ((await page.textContent('#delete-thread')) !== '确认删除') return fail('the first delete click did not arm the item')
    if (!(await page.locator('#thread-delete-note').isVisible())) return fail('the recycle-bin note did not appear')
    const deleteNote = (await page.textContent('#thread-delete-note')) || ''
    if (!deleteNote.includes('回收站') || !deleteNote.includes('恢复')) return fail(`the delete note reads ${JSON.stringify(deleteNote)}`)
    if ((await page.evaluate(() => window.__smoke.trash.deletes.length)) !== 0) return fail('one click already deleted the thread')
    await page.click('#delete-thread')
    const deleted = await page.waitForFunction(() => (window.__smoke.trash?.deletes || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!deleted) return fail('the second click did not delete the thread')
    const deleteCall = await page.evaluate(() => window.__smoke.trash.deletes[0])
    if (deleteCall?.threadId !== 't-trash') return fail(`delete sent ${JSON.stringify(deleteCall)}`)
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === '新对话', null, { timeout: 5000 })
    if ((await page.inputValue('#draft')) !== 'unsent trash draft') return fail('the unsent draft was not kept')
    if (!((await page.textContent('#feedback')) || '').includes('已移到回收站，可在回收站恢复')) return fail(`the feedback reads ${JSON.stringify(await page.textContent('#feedback'))}`)
    if (await page.locator('#thread-menu').isVisible()) return fail('the thread menu stayed open after deleting')
    // The dialog draws its loading state, then the rows with the tools each one offers.
    await page.evaluate(() => { window.__smoke.trash.listDelay = 250 })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    await page.click('#open-trash')
    const loadingSeen = await page.waitForFunction(() => (document.querySelector('#trash-list')?.textContent || '').includes('正在读取回收站'), null, { timeout: 2000 }).then(() => true, () => false)
    if (!loadingSeen) return fail('the loading state was not drawn')
    const loaded = await page.waitForFunction(() => document.querySelectorAll('#trash-list .trash-item').length === 3, null, { timeout: 5000 }).then(() => true, () => false)
    if (!loaded) return fail('the recycle bin did not load its rows')
    if ((await page.textContent('#trash-summary')) !== '共 3 条') return fail(`the summary reads ${await page.textContent('#trash-summary')}`)
    const archivedRow = page.locator('#trash-list .trash-item', { hasText: 'Archived project chat' })
    const archivedText = await archivedRow.innerText()
    if (!archivedText.includes('0 条消息') || !archivedText.includes('删除：') || !archivedText.includes('到期：')) return fail(`the row reads ${JSON.stringify(archivedText)}`)
    // Restoring is one click; the row leaves the list and the catalog refresh reports an archived project.
    await page.evaluate(() => { window.__smoke.trash.listDelay = 0 })
    await archivedRow.locator('.trash-restore').click()
    const restored = await page.waitForFunction(() => (window.__smoke.trash?.restores || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!restored) return fail('one restore click did not reach the worker')
    const restoreCall = await page.evaluate(() => window.__smoke.trash.restores[0])
    if (restoreCall?.threadId !== 't-archived') return fail(`restore sent ${JSON.stringify(restoreCall)}`)
    await page.waitForFunction(() => document.querySelectorAll('#trash-list .trash-item').length === 2, null, { timeout: 5000 })
    const restoredNotice = (await page.textContent('#trash-notice')) || ''
    if (!restoredNotice.includes('已恢复') || !restoredNotice.includes('项目已归档') || !restoredNotice.includes('目录中仍不可见')) return fail(`the restore notice reads ${JSON.stringify(restoredNotice)}`)
    // Purging takes two clicks and says what the second one does.
    const purgeRow = page.locator('#trash-list .trash-item', { hasText: 'Purge me' })
    await purgeRow.locator('.trash-purge').click()
    if ((await purgeRow.locator('.trash-purge').textContent()) !== '确认永久删除') return fail('the first purge click did not arm the button')
    if (!(await purgeRow.locator('.trash-purge-note').isVisible())) return fail('the permanent-delete warning did not appear')
    if (!((await purgeRow.locator('.trash-purge-note').textContent()) || '').includes('无法恢复')) return fail('the permanent-delete warning does not say it cannot be undone')
    if ((await page.evaluate(() => window.__smoke.trash.purges.length)) !== 0) return fail('one click already purged the thread')
    await purgeRow.locator('.trash-purge').click()
    const purged = await page.waitForFunction(() => (window.__smoke.trash?.purges || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!purged) return fail('the second purge click did not reach the worker')
    const purgeCall = await page.evaluate(() => window.__smoke.trash.purges[0])
    if (purgeCall?.threadId !== 't-purge') return fail(`purge sent ${JSON.stringify(purgeCall)}`)
    await page.waitForFunction(() => document.querySelectorAll('#trash-list .trash-item').length === 1, null, { timeout: 5000 })
    if (!((await page.textContent('#trash-notice')) || '').includes('已永久删除')) return fail('the purge receipt is missing')
    // A failed read explains itself and offers 重试; the retry loads the remaining row.
    await page.evaluate(() => { window.__smoke.trash.listFails = true })
    await page.click('#trash-refresh')
    const failedRead = await page.waitForFunction(() => {
      const error = document.querySelector('#trash-error')
      return error && !error.hidden && (error.textContent || '').includes('读取回收站失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed recycle-bin read was not explained')
    if (!(await page.locator('.trash-retry').isVisible())) return fail('a failed read offered no retry')
    await page.evaluate(() => { window.__smoke.trash.listFails = false })
    await page.click('.trash-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#trash-list .trash-item').length === 1 && document.querySelector('#trash-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the remaining row')
    // The last row leaves the list through the same two-click purge, and the empty state shows.
    const lastRow = page.locator('#trash-list .trash-item').first()
    await lastRow.locator('.trash-purge').click()
    await lastRow.locator('.trash-purge').click()
    const emptied = await page.waitForFunction(() => document.querySelectorAll('#trash-list .trash-item').length === 0 && (document.querySelector('#trash-list')?.textContent || '').includes('回收站是空的'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!emptied) return fail('the empty recycle bin did not explain itself')
    if ((await page.textContent('#trash-summary')) !== '回收站是空的') return fail(`the empty summary reads ${await page.textContent('#trash-summary')}`)
    // Opening and closing the dialog never touches the composer's draft.
    if ((await page.inputValue('#draft')) !== 'unsent trash draft') return fail('the draft changed while the dialog was open')
    await page.click('#close-trash')
    await page.waitForFunction(() => !document.querySelector('#trash-dialog')?.open, null, { timeout: 5000 })
    if ((await page.inputValue('#draft')) !== 'unsent trash draft') return fail('the draft changed when the dialog closed')
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    if (requests.filter(name => name === 'alma.thread.delete').length !== 1) return fail('the thread was not deleted exactly once')
    if (requests.filter(name => name === 'alma.trash.restore').length !== 1) return fail('the restore was not sent exactly once')
    if (requests.filter(name => name === 'alma.trash.purge').length !== 2) return fail('the purges were not sent exactly twice')
    if (requests.filter(name => name === 'alma.trash.list').length !== 3) return fail('the recycle bin was not read on open, refresh and retry')
    if (requests.some(name => /^alma\.thread\.(create|update|favorite|favoritePin|sidebarPin)$/.test(name))) return fail('an unexpected thread write was sent')
    console.log(`ok    ${label}: two-click delete keeps the draft, the dialog lists, restores once, purges twice with its warning, retries a failed read and shows the empty state`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkLoops() {
  const label = 'loops'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=loops`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    await page.click('#open-loops')
    const opened = await page.waitForFunction(() => document.querySelector('#loops-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#loops-list .loops-row').length === 2, null, { timeout: 5000 })
    if ((await page.textContent('#loops-summary')) !== '2 个循环正在运行') return fail(`the summary reads ${await page.textContent('#loops-summary')}`)
    const first = page.locator('#loops-list .loops-row', { hasText: '发布检查' })
    const firstText = await first.innerText()
    const nextOne = await page.evaluate(() => new Date(1700003600000).toLocaleString())
    if (!firstText.includes('每 30m') || !firstText.includes('已运行 3 次') || !firstText.includes(`下次 ${nextOne}`)) return fail(`the first row reads ${JSON.stringify(firstText)}`)
    if (!firstText.includes('检查构建并汇报')) return fail('the first row does not show its prompt')
    const second = page.locator('#loops-list .loops-row', { hasText: '每日总结' })
    const secondText = await second.innerText()
    if (!secondText.includes('每 1d') || !secondText.includes('已运行 1 次')) return fail(`the second row reads ${JSON.stringify(secondText)}`)
    // The first click only arms the stop; nothing is sent.
    await first.locator('.loops-stop').click()
    if ((await first.locator('.loops-stop').textContent()) !== '确认停止') return fail('the first stop click did not arm the button')
    if ((await page.evaluate(() => window.__smoke.loops.stops.length)) !== 0) return fail('one click already stopped the loop')
    // The second click sends exactly one stop for that thread, and the list re-reads.
    await first.locator('.loops-stop').click()
    const stopped = await page.waitForFunction(() => (window.__smoke.loops?.stops || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!stopped) return fail('the second click did not stop the loop')
    const stopCall = await page.evaluate(() => window.__smoke.loops.stops[0])
    if (stopCall?.threadId !== 't-loop-1') return fail(`stop sent ${JSON.stringify(stopCall)}`)
    await page.waitForFunction(() => document.querySelectorAll('#loops-list .loops-row').length === 1, null, { timeout: 5000 })
    if (!((await page.textContent('#loops-notice')) || '').includes('已停止「发布检查」的循环')) return fail('the stop receipt is missing')
    if ((await page.evaluate(() => window.__smoke.loops.listReads)) !== 2) return fail('the list was not re-read after the stop')
    // An empty read explains itself in the list and the summary.
    await page.evaluate(() => { window.__smoke.loops.empty = true })
    await page.click('#loops-refresh')
    const emptied = await page.waitForFunction(() => (document.querySelector('#loops-list')?.textContent || '').includes('没有正在运行的循环'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!emptied) return fail('the empty state did not draw')
    if ((await page.textContent('#loops-summary')) !== '没有正在运行的循环') return fail(`the empty summary reads ${await page.textContent('#loops-summary')}`)
    // A failed read explains itself and offers 重试; the retry loads the rows again.
    await page.evaluate(() => { window.__smoke.loops.empty = false; window.__smoke.loops.listFails = true })
    await page.click('#loops-refresh')
    const failedRead = await page.waitForFunction(() => {
      const error = document.querySelector('#loops-error')
      return error && !error.hidden && (error.textContent || '').includes('读取循环失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed loop read was not explained')
    if (!(await page.locator('.loops-retry').isVisible())) return fail('a failed read offered no retry')
    await page.evaluate(() => { window.__smoke.loops.listFails = false })
    await page.click('.loops-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#loops-list .loops-row').length === 1 && document.querySelector('#loops-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the rows')
    // Closing returns focus to the footer button.
    await page.click('#close-loops')
    await page.waitForFunction(() => !document.querySelector('#loops-dialog')?.open, null, { timeout: 5000 })
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    if (requests.filter(name => name === 'alma.thread.loop.stop').length !== 1) return fail('the stop was not sent exactly once')
    const reads = requests.filter(name => name === 'alma.loops').length
    if (reads !== 5) return fail(`the list was read ${reads} times, not on open, stop, refresh, a failed refresh and retry`)
    console.log(`ok    ${label}: the footer opens the dialog, both rows map, the two-click stop sends once and re-reads, the empty state draws and a failed read retries`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkMcp() {
  const label = 'mcp'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=mcp`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    await page.click('#open-mcp')
    const opened = await page.waitForFunction(() => document.querySelector('#mcp-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#mcp-list .mcp-row').length === 2, null, { timeout: 5000 })
    if ((await page.textContent('#mcp-summary')) !== '2 个服务器 · 2 个工具') return fail(`the summary reads ${await page.textContent('#mcp-summary')}`)
    // The first row carries its badge, transport and counters; the second is disconnected with an error.
    const first = page.locator('#mcp-list .mcp-row', { hasText: 'computer-use' })
    const firstText = await first.innerText()
    if (!firstText.includes('已连接') || !firstText.includes('stdio · 2 个工具 · 3 个资源')) return fail(`the first row reads ${JSON.stringify(firstText)}`)
    const second = page.locator('#mcp-list .mcp-row', { hasText: 'remote-search' })
    const secondText = await second.innerText()
    if (!secondText.includes('未连接') || !secondText.includes('http · 0 个工具 · 0 个资源')) return fail(`the second row reads ${JSON.stringify(secondText)}`)
    if (!secondText.includes('连接被拒绝')) return fail('the second row does not show Alma\'s error')
    // 工具 expands the first row's cached tools; a second click collapses it without another read.
    await first.locator('.mcp-toggle').click()
    const expanded = await page.waitForFunction(() => document.querySelectorAll('#mcp-list .mcp-row:nth-child(1) .mcp-tool').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('工具 did not expand the row\'s tools')
    const toolsText = await first.locator('.mcp-tools').innerText()
    if (!toolsText.includes('screenshot') || !toolsText.includes('截取当前屏幕') || !toolsText.includes('click')) return fail(`the tools read ${JSON.stringify(toolsText)}`)
    // The empty description stays empty: only the one tool with a description draws that line.
    if ((await first.locator('.mcp-tool').count()) !== 2 || (await first.locator('.mcp-tool-description').count()) !== 1) return fail('the tool rows or their descriptions are wrong')
    if ((await page.evaluate(() => window.__smoke.mcp.reads)) !== 1) return fail('expanding sent another read')
    await first.locator('.mcp-toggle').click()
    const collapsed = await page.waitForFunction(() => document.querySelectorAll('#mcp-list .mcp-tools').length === 0, null, { timeout: 5000 }).then(() => true, () => false)
    if (!collapsed) return fail('a second click did not collapse the tools')
    // 资源 expands the connected server's resources with their uris and metas; it asks Alma for
    // nothing until 读取.
    await first.locator('.mcp-resource-toggle').click()
    const resourcesShown = await page.waitForFunction(() => document.querySelectorAll('#mcp-list .mcp-row:nth-child(1) .mcp-resource').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!resourcesShown) return fail('资源 did not expand the row\'s resources')
    const resourcesText = await first.locator('.mcp-resources').innerText()
    if (!resourcesText.includes('alma://screen/notes') || !resourcesText.includes('alma://screen/shot')) return fail(`the resources read ${JSON.stringify(resourcesText)}`)
    if (!resourcesText.includes('text/plain · 21 字节') || !resourcesText.includes('image/png · 2048 字节')) return fail('the resource metas are wrong')
    if ((await page.evaluate(() => window.__smoke.mcp.resourceReads.length)) !== 0) return fail('expanding 资源 sent a read')
    // 读取 draws the text resource with its newlines.
    const notes = first.locator('.mcp-resource', { hasText: 'alma://screen/notes' })
    await notes.locator('.mcp-resource-read').click()
    const textShown = await page.waitForFunction(() => document.querySelector('.mcp-resource[data-uri="alma://screen/notes"] .mcp-resource-content')?.textContent.includes('第二行'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!textShown) return fail('读取 did not draw the text resource')
    if ((await notes.locator('.mcp-resource-content').textContent()) !== '第一行\n第二行\n第三行') return fail('the text resource lost its newlines')
    if ((await page.evaluate(() => window.__smoke.mcp.resourceReads.length)) !== 1) return fail('读取 did not send exactly one read')
    // A second click collapses from the cache: the content stays and no second read is sent.
    await notes.locator('.mcp-resource-read').click()
    const hidden = await page.waitForFunction(() => !document.querySelector('.mcp-resource[data-uri="alma://screen/notes"] .mcp-resource-content'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!hidden) return fail('a second click did not collapse the resource')
    if ((await page.evaluate(() => window.__smoke.mcp.resourceReads.length)) !== 1) return fail('collapsing the resource sent another read')
    // A failed read explains itself and offers 重试; the retry reads again and draws the binary note.
    await page.evaluate(() => { window.__smoke.mcp.readFails = true })
    const shot = first.locator('.mcp-resource', { hasText: 'alma://screen/shot' })
    await shot.locator('.mcp-resource-read').click()
    const readFailed = await page.waitForFunction(() => {
      const error = document.querySelector('.mcp-resource[data-uri="alma://screen/shot"] .mcp-resource-error')
      return error && (error.textContent || '').includes('资源读取失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!readFailed) return fail('a failed resource read was not explained')
    if (!(await shot.locator('.mcp-resource-retry').isVisible())) return fail('a failed resource read offered no retry')
    await page.evaluate(() => { window.__smoke.mcp.readFails = false })
    await shot.locator('.mcp-resource-retry').click()
    const binaryShown = await page.waitForFunction(() => document.querySelector('.mcp-resource[data-uri="alma://screen/shot"] .mcp-resource-content')?.textContent === '二进制内容（2048 字节），不显示', null, { timeout: 5000 }).then(() => true, () => false)
    if (!binaryShown) return fail('the binary resource did not draw its size note')
    // A failed read explains itself and offers 重试; the retry reads both lists again.
    await page.evaluate(() => { window.__smoke.mcp.fails = true })
    await page.click('#mcp-refresh')
    const failedRead = await page.waitForFunction(() => {
      const error = document.querySelector('#mcp-error')
      return error && !error.hidden && (error.textContent || '').includes('读取 MCP 服务器失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed MCP read was not explained')
    if (!(await page.locator('.mcp-retry').isVisible())) return fail('a failed read offered no retry')
    await page.evaluate(() => { window.__smoke.mcp.fails = false })
    await page.click('.mcp-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#mcp-list .mcp-row').length === 2 && document.querySelector('#mcp-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the rows')
    await page.click('#close-mcp')
    await page.waitForFunction(() => !document.querySelector('#mcp-dialog')?.open, null, { timeout: 5000 })
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    if (requests.filter(name => name === 'alma.mcp.servers').length !== 3) return fail('the read was not sent on open, a failed refresh and retry')
    const writes = requests.filter(name => !/^alma\.(mcp\.servers|mcp\.resource|catalog|history|status|models|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (writes.length) return fail(`unexpected requests were sent: ${JSON.stringify(writes)}`)
    console.log(`ok    ${label}: the footer opens the dialog, both rows carry badges, transport and counters, 工具 and 资源 expand and collapse with no second read, 读取 draws text and a binary size, and a failed read retries`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkProviders() {
  const label = 'providers'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=providers`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    // The folded footer button must stay clickable at the narrowest panel width.
    if (!(await page.locator('#open-providers').isVisible())) return fail('the footer button is not visible at the narrow width')
    const box = await page.locator('#open-providers').boundingBox()
    if (!box || box.x < 0 || box.x + box.width > 421) return fail(`the footer button sits outside the panel: ${JSON.stringify(box)}`)
    await page.click('#open-providers')
    const opened = await page.waitForFunction(() => document.querySelector('#providers-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#providers-list .provider-row').length === 2, null, { timeout: 5000 })
    if ((await page.textContent('#providers-summary')) !== '2 个供应商 · 2 个已启用模型') return fail(`the summary reads ${await page.textContent('#providers-summary')}`)
    // Each row carries its enabled badge, type, model counts and whether a key is present, but no
    // key, URL or header ever reached the panel.
    const first = page.locator('#providers-list .provider-row', { hasText: 'DeepSeek' })
    const firstText = await first.innerText()
    if (!firstText.includes('已启用') || !firstText.includes('deepseek · 1/2 个模型 · 已配置密钥')) return fail(`the first row reads ${JSON.stringify(firstText)}`)
    const second = page.locator('#providers-list .provider-row', { hasText: 'Local' })
    const secondText = await second.innerText()
    if (!secondText.includes('未启用') || !secondText.includes('custom · 1/1 个模型 · 未配置密钥')) return fail(`the second row reads ${JSON.stringify(secondText)}`)
    // 模型 expands the cached list: each model's name, id, enabled badge, context window and
    // capabilities; a second click collapses it without another read.
    await first.locator('.provider-toggle').click()
    const expanded = await page.waitForFunction(() => document.querySelectorAll('#providers-list .provider-row:nth-child(1) .provider-model').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('模型 did not expand the row\'s models')
    const modelsText = await first.locator('.provider-models').innerText()
    if (!modelsText.includes('deepseek-v4-pro') || !modelsText.includes('DeepSeek V4 Pro')) return fail(`the models read ${JSON.stringify(modelsText)}`)
    if (!modelsText.includes('上下文 1.0M · 视觉 · 工具 · 推理') || !modelsText.includes('上下文 66K · 工具')) return fail('the model facts are wrong')
    if ((await first.locator('.provider-model').count()) !== 2 || (await first.locator('.provider-model-badge').count()) !== 2 || (await first.locator('.provider-model-badge.on').count()) !== 1) return fail('the model badges are wrong')
    if ((await page.evaluate(() => window.__smoke.providers.reads)) !== 1) return fail('expanding sent another read')
    await first.locator('.provider-toggle').click()
    const collapsed = await page.waitForFunction(() => document.querySelectorAll('#providers-list .provider-models').length === 0, null, { timeout: 5000 }).then(() => true, () => false)
    if (!collapsed) return fail('a second click did not collapse the models')
    // A failed read explains itself and offers 重试; the retry loads the rows and hides the error.
    await page.evaluate(() => { window.__smoke.providers.fails = true })
    await page.click('#providers-refresh')
    const failedRead = await page.waitForFunction(() => {
      const error = document.querySelector('#providers-error')
      return error && !error.hidden && (error.textContent || '').includes('读取模型供应商失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed provider read was not explained')
    if (!(await page.locator('.provider-retry').isVisible())) return fail('a failed read offered no retry')
    await page.evaluate(() => { window.__smoke.providers.fails = false })
    await page.click('.provider-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#providers-list .provider-row').length === 2 && document.querySelector('#providers-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the rows')
    await page.click('#close-providers')
    await page.waitForFunction(() => !document.querySelector('#providers-dialog')?.open, null, { timeout: 5000 })
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    if (requests.filter(name => name === 'alma.providers').length !== 3) return fail('the read was not sent on open, a failed refresh and retry')
    const writes = requests.filter(name => !/^alma\.(providers|catalog|history|status|models|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (writes.length) return fail(`unexpected requests were sent: ${JSON.stringify(writes)}`)
    console.log(`ok    ${label}: the seventh footer button opens the dialog, both rows carry badges, counts and key state, 模型 expands the cached models with their facts and badges, and a failed read retries`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkConnections() {
  const label = 'connections'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=connections`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    // The folded footer button must stay clickable at the narrowest panel width.
    if (!(await page.locator('#open-connections').isVisible())) return fail('the footer button is not visible at the narrow width')
    const box = await page.locator('#open-connections').boundingBox()
    if (!box || box.x < 0 || box.x + box.width > 421) return fail(`the footer button sits outside the panel: ${JSON.stringify(box)}`)
    await page.click('#open-connections')
    const opened = await page.waitForFunction(() => document.querySelector('#connections-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#connections-list .connection-row').length === 9, null, { timeout: 5000 })
    const keys = await page.evaluate(() => [...document.querySelectorAll('#connections-list .connection-row')].map(row => row.dataset.connectionKey))
    if (keys.join(',') !== 'github,feishu,telegram,discord,email,cloudSync,claude,copilot,computers') return fail(`the rows are out of order: ${keys.join(',')}`)
    // GitHub's badge comes from `state`, its detail is the username; no token or address is drawn.
    const github = page.locator('#connections-list .connection-row', { hasText: 'GitHub' })
    const githubText = await github.innerText()
    if (!githubText.includes('已连接') || !githubText.includes('smoke-user')) return fail(`the GitHub row reads ${JSON.stringify(githubText)}`)
    // The email row carries both its Chinese detail and its raw count.
    const email = page.locator('#connections-list .connection-row[data-connection-key="email"]')
    const emailText = await email.innerText()
    if (!emailText.includes('2 个账号')) return fail(`the email row reads ${JSON.stringify(emailText)}`)
    if ((await email.locator('.connection-count').textContent()) !== '2') return fail(`the email count reads ${await email.locator('.connection-count').textContent()}`)
    const discord = page.locator('#connections-list .connection-row[data-connection-key="discord"]')
    const discordText = await discord.innerText()
    if (!discordText.includes('未连接') || !discordText.includes('0 个服务器')) return fail(`the Discord row reads ${JSON.stringify(discordText)}`)
    // A failed refresh keeps the dialog open and offers a 重试 that re-reads.
    await page.evaluate(() => { window.__smoke.connections.fails = true })
    await page.click('#connections-refresh')
    const errored = await page.waitForFunction(() => {
      const error = document.querySelector('#connections-error')
      return !!error && !error.hidden && error.textContent.includes('烟雾测试：连接状态读取失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!errored) return fail('the failed refresh did not show the error')
    await page.evaluate(() => { window.__smoke.connections.fails = false })
    await page.click('.connection-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#connections-list .connection-row').length === 9 && document.querySelector('#connections-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the rows')
    await page.click('#close-connections')
    await page.waitForFunction(() => !document.querySelector('#connections-dialog')?.open, null, { timeout: 5000 })
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    if (requests.filter(name => name === 'alma.connections').length !== 3) return fail('the read was not sent on open, a failed refresh and retry')
    const writes = requests.filter(name => !/^alma\.(connections|catalog|history|status|models|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (writes.length) return fail(`unexpected requests were sent: ${JSON.stringify(writes)}`)
    console.log(`ok    ${label}: the eighth footer button opens the dialog, all nine rows draw in order with badges, details and counts, and a failed read retries`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkExtensions() {
  const label = 'extensions'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const pluginRows = () => page.locator('#extensions-plugins-list .extension-row')
  const promptRows = () => page.locator('#extensions-prompt-apps-list .extension-row')
  try {
    await page.goto(`${origin}/chat.html?mode=extensions`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    // The folded footer button must stay clickable at the narrowest panel width.
    if (!(await page.locator('#open-extensions').isVisible())) return fail('the footer button is not visible at the narrow width')
    const box = await page.locator('#open-extensions').boundingBox()
    if (!box || box.x < 0 || box.x + box.width > 421) return fail(`the footer button sits outside the panel: ${JSON.stringify(box)}`)
    await page.click('#open-extensions')
    const opened = await page.waitForFunction(() => document.querySelector('#extensions-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#extensions-plugins-list .extension-row').length === 2 && document.querySelectorAll('#extensions-prompt-apps-list .extension-row').length === 2, null, { timeout: 5000 })
    // Two named sections, each with its own heading, summary and rows.
    const headings = await page.evaluate(() => [...document.querySelectorAll('#extensions-dialog .extension-section-head h3')].map(heading => heading.textContent))
    if (headings.join(',') !== '插件,提示词应用') return fail(`the sections read ${JSON.stringify(headings)}`)
    if ((await page.textContent('#extensions-summary')) !== '2 个插件 · 2 个提示词应用') return fail(`the summary reads ${await page.textContent('#extensions-summary')}`)
    if ((await page.textContent('#extensions-plugins-summary')) !== '2 个插件') return fail(`the plugin summary reads ${await page.textContent('#extensions-plugins-summary')}`)
    if ((await page.textContent('#extensions-prompt-apps-summary')) !== '2 个提示词应用') return fail(`the prompt-app summary reads ${await page.textContent('#extensions-prompt-apps-summary')}`)
    // A plugin row draws name, description, version and its enabled badge.
    const bridge = pluginRows().first()
    const bridgeText = await bridge.innerText()
    if (!bridgeText.includes('Orca Bridge') || !bridgeText.includes('把 Orca 和 Alma 连起来') || !bridgeText.includes('v1.2.3') || !bridgeText.includes('已启用')) return fail(`the first plugin row reads ${JSON.stringify(bridgeText)}`)
    const theme = pluginRows().nth(1)
    const themeText = await theme.innerText()
    if (!themeText.includes('主题包') || !themeText.includes('v0.4.0') || !themeText.includes('未启用')) return fail(`the second plugin row reads ${JSON.stringify(themeText)}`)
    if ((await theme.locator('.extension-meta').count()) !== 0) return fail('an empty description was still drawn')
    // A prompt app row draws its name, description and badge, and has no version line.
    const weekly = promptRows().first()
    const weeklyText = await weekly.innerText()
    if (!weeklyText.includes('周报') || !weeklyText.includes('按本周记录生成周报') || !weeklyText.includes('已启用')) return fail(`the first prompt-app row reads ${JSON.stringify(weeklyText)}`)
    if (!(await promptRows().nth(1).innerText()).includes('未启用')) return fail('the second prompt-app row lost its disabled badge')
    if ((await page.locator('#extensions-prompt-apps-list .extension-version').count()) !== 0) return fail('a prompt app drew a version')
    if ((await page.evaluate(() => window.__smoke.extensions.reads)) !== 1) return fail('opening did not send exactly one read')
    // One source failing leaves the other section intact and names only the failed section.
    await page.evaluate(() => { window.__smoke.extensions.pluginFails = true })
    await page.click('#extensions-refresh')
    const partial = await page.waitForFunction(() => {
      const error = document.querySelector('#extensions-plugins-error')
      return error && !error.hidden && (error.textContent || '').includes('烟雾测试：插件读取失败') && document.querySelectorAll('#extensions-prompt-apps-list .extension-row').length === 2
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!partial) return fail('a failed plugin source did not leave prompt apps usable')
    if ((await page.textContent('#extensions-summary')) !== '部分不可用') return fail(`the partial summary reads ${await page.textContent('#extensions-summary')}`)
    if ((await page.textContent('#extensions-plugins-summary')) !== '不可用') return fail(`the failed section summary reads ${await page.textContent('#extensions-plugins-summary')}`)
    if ((await page.locator('#extensions-prompt-apps-error').isVisible())) return fail('the working section showed an error')
    // The section's retry re-reads both sources and restores the rows.
    await page.evaluate(() => { window.__smoke.extensions.pluginFails = false })
    await page.click('#extensions-plugins-error .extension-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#extensions-plugins-list .extension-row').length === 2 && document.querySelector('#extensions-plugins-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the plugins again')
    if ((await page.textContent('#extensions-summary')) !== '2 个插件 · 2 个提示词应用') return fail('the summary did not recover after a retry')
    // Both empty lists say so in their own section.
    await page.evaluate(() => { window.__smoke.extensions.plugins = []; window.__smoke.extensions.promptApps = [] })
    await page.click('#extensions-refresh')
    const empty = await page.waitForFunction(() => {
      const plugin = document.querySelector('#extensions-plugins-list .nav-empty')
      const prompt = document.querySelector('#extensions-prompt-apps-list .nav-empty')
      return plugin?.textContent === 'Alma 还没有安装插件' && prompt?.textContent === 'Alma 还没有提示词应用'
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!empty) return fail('empty lists were not explained in both sections')
    if ((await page.textContent('#extensions-plugins-summary')) !== 'Alma 还没有安装插件') return fail('the empty plugin summary is wrong')
    // Both sources unavailable: each section explains itself and the summary says the read failed.
    await page.evaluate(() => { window.__smoke.extensions.pluginFails = true; window.__smoke.extensions.promptFails = true })
    await page.click('#extensions-refresh')
    const bothFailed = await page.waitForFunction(() => {
      const plugin = document.querySelector('#extensions-plugins-error')
      const prompt = document.querySelector('#extensions-prompt-apps-error')
      return plugin && !plugin.hidden && prompt && !prompt.hidden &&
        (plugin.textContent || '').includes('烟雾测试：插件读取失败') &&
        (prompt.textContent || '').includes('烟雾测试：提示词应用读取失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!bothFailed) return fail('both unavailable sections were not explained')
    if ((await page.textContent('#extensions-summary')) !== '读取失败') return fail(`the failed summary reads ${await page.textContent('#extensions-summary')}`)
    await page.click('#close-extensions')
    await page.waitForFunction(() => !document.querySelector('#extensions-dialog')?.open, null, { timeout: 5000 })
    const reads = await page.evaluate(() => window.__smoke.extensions.reads)
    if (reads !== 5) return fail(`the request was not sent once per open, refresh and retry (${reads})`)
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const unexpected = requests.filter(name => !/^alma\.(extensions|catalog|history|status|models|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (unexpected.length) return fail(`unexpected requests were sent: ${JSON.stringify(unexpected)}`)
    console.log(`ok    ${label}: the footer opens two named sections, each row draws name, description, version and badge, one failing source keeps the other usable, empty and unavailable states are explained, and retry recovers`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkVitals() {
  const label = 'vitals'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=vitals`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    // The folded footer button must stay clickable at the narrowest panel width.
    if (!(await page.locator('#open-vitals').isVisible())) return fail('the footer button is not visible at the narrow width')
    const box = await page.locator('#open-vitals').boundingBox()
    if (!box || box.x < 0 || box.x + box.width > 421) return fail(`the footer button sits outside the panel: ${JSON.stringify(box)}`)
    await page.click('#open-vitals')
    const opened = await page.waitForFunction(() => document.querySelector('#vitals-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    // A valid answer: four text rows plus the update moment, each drawn from what Alma reported.
    await page.waitForFunction(() => document.querySelectorAll('#vitals-list .vitals-row').length === 5, null, { timeout: 5000 })
    const rows = await page.evaluate(() => [...document.querySelectorAll('#vitals-list .vitals-row')].map(row => [row.querySelector('.vitals-label')?.textContent, row.querySelector('.vitals-value')?.textContent]))
    const expected = [['心情', 'cheerful'], ['精力', '6 / 10'], ['疲劳', '42 / 100 · 困倦'], ['昼夜', '夜间']]
    for (const [index, pair] of expected.entries()) {
      if (rows[index]?.[0] !== pair[0] || rows[index]?.[1] !== pair[1]) return fail(`row ${index} reads ${JSON.stringify(rows[index])}`)
    }
    if (rows[4]?.[0] !== '心情更新' || !rows[4]?.[1]) return fail(`the update row reads ${JSON.stringify(rows[4])}`)
    // An unavailable answer is one honest empty state, not four invented values.
    await page.evaluate(() => {
      window.__smoke.vitals.data = { available: false, fatigue: null, level: null, isNight: null, mood: null, energy: null, updated: null }
    })
    await page.click('#vitals-refresh')
    const unavailable = await page.waitForFunction(() => (document.querySelector('#vitals-list')?.textContent || '').includes('Alma 暂未提供状态'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!unavailable) return fail('an unavailable answer was not drawn as an empty state')
    // A failed refresh keeps the dialog open and its 重试 re-reads.
    await page.evaluate(() => { window.__smoke.vitals.fails = true })
    await page.click('#vitals-refresh')
    const errored = await page.waitForFunction(() => {
      const error = document.querySelector('#vitals-error')
      return !!error && !error.hidden && error.textContent.includes('烟雾测试：状态读取失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!errored) return fail('the failed refresh did not show the error')
    await page.evaluate(() => {
      window.__smoke.vitals.fails = false
      window.__smoke.vitals.data = { available: true, fatigue: 8, level: 'awake', isNight: false, mood: null, energy: 7, updated: null }
    })
    await page.click('.vitals-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#vitals-list .vitals-row').length === 4 && document.querySelector('#vitals-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the state')
    const missing = await page.evaluate(() => [...document.querySelectorAll('#vitals-list .vitals-row')].map(row => row.querySelector('.vitals-value')?.textContent))
    // Missing mood and stamp are drawn honestly: 未提供 for the mood, no separate update row at all.
    if (missing[0] !== '未提供' || missing[2] !== '8 / 100 · 清醒' || missing[3] !== '白天') return fail(`the retried rows read ${JSON.stringify(missing)}`)
    // A second refresh click while the first read is still in flight does not start another read.
    await page.evaluate(() => { window.__smoke.vitals.delay = 250; window.__smoke.vitals.reads = 0 })
    await page.click('#vitals-refresh')
    await page.click('#vitals-refresh')
    await page.evaluate(() => { window.__smoke.vitals.delay = 0 })
    const duplicate = await page.evaluate(() => window.__smoke.vitals.reads)
    if (duplicate !== 1) return fail(`a second refresh click started another read (${duplicate})`)
    await page.waitForFunction(() => !(document.querySelector('#vitals-list')?.textContent || '').includes('正在读取状态'), null, { timeout: 5000 })
    // A slow answer that started before a close cannot replace what a later open loaded.
    await page.evaluate(() => {
      window.__smoke.vitals.delay = 300
      window.__smoke.vitals.data = { available: true, fatigue: 42, level: 'sleepy', isNight: true, mood: 'cheerful', energy: 6, updated: null }
    })
    await page.click('#vitals-refresh')
    await page.click('#close-vitals')
    await page.waitForFunction(() => !document.querySelector('#vitals-dialog')?.open, null, { timeout: 5000 })
    await page.evaluate(() => {
      window.__smoke.vitals.data = { available: true, fatigue: 55, level: 'tired', isNight: false, mood: 'calm', energy: 5, updated: null }
    })
    await page.click('#more-tools > summary')
    await page.click('#open-vitals')
    const fresh = await page.waitForFunction(() => (document.querySelector('#vitals-list')?.textContent || '').includes('55 / 100'), null, { timeout: 5000 }).then(() => true, () => false)
    if (!fresh) return fail('the reopened dialog did not draw its own read')
    await page.evaluate(() => { window.__smoke.vitals.delay = 0 })
    // Give the stale answer time to land, then prove it was ignored.
    await page.waitForTimeout(400)
    const reopened = await page.evaluate(() => document.querySelector('#vitals-list')?.textContent || '')
    if (reopened.includes('42 / 100')) return fail('the stale answer replaced the reopened state')
    await page.click('#close-vitals')
    await page.waitForFunction(() => !document.querySelector('#vitals-dialog')?.open, null, { timeout: 5000 })
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    if (requests.filter(name => name === 'alma.vitals').length !== 7) return fail('the read was not sent on open, the unavailable refresh, the failed refresh, the retry, the single loading refresh, the stale read and its reopen')
    const writes = requests.filter(name => !/^alma\.(vitals|catalog|history|status|models|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (writes.length) return fail(`unexpected requests were sent: ${JSON.stringify(writes)}`)
    console.log(`ok    ${label}: the rail opens a read-only state dialog, a valid answer draws four text rows and the mood stamp, an unavailable answer is one empty state, a failed read retries, a load ignores a second refresh click, and a closed dialog keeps a slow answer from landing`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkRearview() {
  const label = 'rearview'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const chainText = index => page.evaluate(i => document.querySelectorAll('#rearview-list .rearview-row')[i]?.querySelector('.rearview-chain')?.textContent || '', index)
  try {
    await page.goto(`${origin}/chat.html?mode=rearview`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    // The folded footer button must stay clickable at the narrowest panel width.
    if (!(await page.locator('#open-rearview').isVisible())) return fail('the footer button is not visible at the narrow width')
    const box = await page.locator('#open-rearview').boundingBox()
    if (!box || box.x < 0 || box.x + box.width > 421) return fail(`the footer button sits outside the panel: ${JSON.stringify(box)}`)
    await page.click('#open-rearview')
    const opened = await page.waitForFunction(() => document.querySelector('#rearview-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#rearview-list .rearview-row').length === 3, null, { timeout: 5000 })
    if ((await page.textContent('#rearview-summary')) !== '共 1492 次 · 已完成 1200 · 失败 200 · 未完成 92') return fail(`the summary reads ${await page.textContent('#rearview-summary')}`)
    if ((await page.textContent('#rearview-stats')) !== '平均 3.3 个环节 · 命令 120 · 读取 98 · 修改 40') return fail(`the stats line reads ${await page.textContent('#rearview-stats')}`)
    const rows = page.locator('#rearview-list .rearview-row')
    // The newest row: 成功, its local time, the catalog's title, 打开, and an unmarked clean chain.
    const first = rows.nth(0)
    const firstBadge = await first.locator('.rearview-badge').textContent()
    if (firstBadge !== '成功') return fail(`the first badge reads ${JSON.stringify(firstBadge)}`)
    const expectedTime = await page.evaluate(() => {
      const date = new Date(1700000000000)
      return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    })
    if ((await first.locator('.rearview-time').textContent()) !== expectedTime) return fail(`the first time reads ${await first.locator('.rearview-time').textContent()}`)
    if ((await first.locator('.rearview-thread').textContent()) !== '回顾会话') return fail('the first row lost its thread title')
    if ((await first.locator('.rearview-open').count()) !== 1) return fail('the first row has no 打开 button')
    if ((await chainText(0)) !== '回合›命令›读取') return fail(`the first chain reads ${JSON.stringify(await chainText(0))}`)
    // The failed row carries a muted ! after its own bad step; the unknown row a ?.
    if ((await rows.nth(1).locator('.rearview-badge').textContent()) !== '失败') return fail('the second badge is not 失败')
    if ((await rows.nth(1).locator('.rearview-thread').textContent()) !== '无标题会话') return fail('the untitled row does not say 无标题会话')
    if ((await rows.nth(1).locator('.rearview-open').count()) !== 0) return fail('a row without a thread offered 打开')
    if ((await chainText(1)) !== '回合›命令!') return fail(`the failed chain reads ${JSON.stringify(await chainText(1))}`)
    if ((await rows.nth(2).locator('.rearview-badge').textContent()) !== '未完成') return fail('the third badge is not 未完成')
    if ((await chainText(2)) !== '回合›工具?') return fail(`the unknown chain reads ${JSON.stringify(await chainText(2))}`)
    // 打开 asks Alma to focus exactly that thread, once.
    await first.locator('.rearview-open').click()
    const focusSent = await page.waitForFunction(() => (window.__smoke.rearview?.opens || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!focusSent) return fail('打开 did not call alma.thread.open')
    const openCall = await page.evaluate(() => window.__smoke.rearview.opens[0])
    if (JSON.stringify(openCall) !== JSON.stringify({ threadId: 't-rv-1' })) return fail(`alma.thread.open was sent ${JSON.stringify(openCall)}`)
    // A failed read explains itself, clears the rows and offers 重试; the retry draws them again.
    await page.evaluate(() => { window.__smoke.rearview.fails = true })
    await page.click('#rearview-refresh')
    const failedRead = await page.waitForFunction(() => {
      const error = document.querySelector('#rearview-error')
      return error && !error.hidden && (error.textContent || '').includes('读取回顾失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed rearview read was not explained')
    if ((await page.locator('#rearview-list .rearview-row').count()) !== 0) return fail('the rows survived a failed read')
    if (!(await page.locator('.rearview-retry').isVisible())) return fail('a failed read offered no retry')
    await page.evaluate(() => { window.__smoke.rearview.fails = false })
    await page.click('.rearview-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#rearview-list .rearview-row').length === 3 && document.querySelector('#rearview-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the rows')
    await page.click('#rearview-close')
    await page.waitForFunction(() => !document.querySelector('#rearview-dialog')?.open, null, { timeout: 5000 })
    const focusReturned = await page.evaluate(() => {
      const summary = document.querySelector('#more-tools > summary')
      if (!summary || document.activeElement !== summary) return false
      const rect = summary.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && getComputedStyle(summary).visibility !== 'hidden'
    })
    if (!focusReturned) return fail('closing did not return visible focus to the 更多 summary button')
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    if (requests.filter(name => name === 'alma.rearview').length !== 3) return fail('the ledger was not read on open, a failed refresh and retry')
    if (requests.filter(name => name === 'alma.thread.open').length !== 1) return fail('alma.thread.open was not sent exactly once')
    const writes = requests.filter(name => !/^alma\.(rearview|thread\.open|catalog|history|status|models|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (writes.length) return fail(`unexpected requests were sent: ${JSON.stringify(writes)}`)
    console.log(`ok    ${label}: the footer opens at the narrow width, the summary and stats lines map, all three rows carry badges, chips and titles, 打开 focuses once and a failed read retries`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkGallery() {
  const label = 'gallery'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const tiles = () => page.locator('#gallery-grid .gallery-tile')
  try {
    await page.goto(`${origin}/chat.html?mode=gallery`, { waitUntil: 'load' })
    await page.click('#show-explorer')
    await page.click('#more-tools > summary')
    // The folded footer button must stay clickable at the narrowest panel width.
    if (!(await page.locator('#open-gallery').isVisible())) return fail('the footer button is not visible at the narrow width')
    const box = await page.locator('#open-gallery').boundingBox()
    if (!box || box.x < 0 || box.x + box.width > 421) return fail(`the footer button sits outside the panel: ${JSON.stringify(box)}`)
    if ((await page.textContent('#open-gallery')) !== '图片') return fail('the footer button is not labelled 图片')
    await page.click('#open-gallery')
    const opened = await page.waitForFunction(() => document.querySelector('#gallery-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('the footer button did not open the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#gallery-grid .gallery-tile').length === 2, null, { timeout: 5000 })
    if ((await page.textContent('#gallery-summary')) !== '共 3 张 · 已载入 2 张') return fail(`the summary reads ${await page.textContent('#gallery-summary')}`)
    const first = tiles().nth(0)
    const second = tiles().nth(1)
    const firstText = await first.innerText()
    for (const expected of ['a.png', '640×480']) if (!firstText.includes(expected)) return fail(`the first tile is missing ${JSON.stringify(expected)}: ${JSON.stringify(firstText)}`)
    const secondText = await second.innerText()
    for (const expected of ['b.jpg', '1024×768']) if (!secondText.includes(expected)) return fail(`the second tile is missing ${JSON.stringify(expected)}: ${JSON.stringify(secondText)}`)
    // Both thumbnails are data URLs drawn from the cache, never a gallery URL the CSP would refuse.
    await page.waitForFunction(() => document.querySelectorAll('#gallery-grid .gallery-tile img').length === 2, null, { timeout: 5000 })
    const sources = await page.evaluate(() => Array.from(document.querySelectorAll('#gallery-grid .gallery-tile img'), image => image.src.slice(0, 22)))
    if (!sources.every(source => source === 'data:image/png;base64,')) return fail(`a thumbnail is not a data URL: ${JSON.stringify(sources)}`)
    // Only the row with a thread offers 打开会话, and it asks Alma to focus exactly that thread.
    if ((await first.locator('.gallery-open').count()) !== 1) return fail('the first tile has no 打开会话')
    if ((await second.locator('.gallery-open').count()) !== 0) return fail('a tile without a thread offered 打开会话')
    await first.locator('.gallery-open').click()
    const focusSent = await page.waitForFunction(() => (window.__smoke.gallery?.opens || []).length === 1, null, { timeout: 5000 }).then(() => true, () => false)
    if (!focusSent) return fail('打开会话 did not call alma.thread.open')
    const openCall = await page.evaluate(() => window.__smoke.gallery.opens[0])
    if (JSON.stringify(openCall) !== JSON.stringify({ threadId: 't-gal-1' })) return fail(`alma.thread.open was sent ${JSON.stringify(openCall)}`)
    // 加载更多 appends the third tile, then the dialog says it reached the end.
    if (!(await page.locator('#gallery-more').isVisible())) return fail('a page with hasMore offered no 加载更多')
    await page.click('#gallery-more')
    await page.waitForFunction(() => document.querySelectorAll('#gallery-grid .gallery-tile').length === 3, null, { timeout: 5000 })
    if ((await page.textContent('#gallery-summary')) !== '共 3 张 · 已载入 3 张') return fail(`the summary after paging reads ${await page.textContent('#gallery-summary')}`)
    if (await page.locator('#gallery-more').isVisible()) return fail('加载更多 survived the last page')
    if ((await page.textContent('#gallery-hint')) !== '已经到底了') return fail(`the end hint reads ${await page.textContent('#gallery-hint')}`)
    // The grid fits both panel widths without widening the page or the dialog.
    for (const width of [420, 320]) {
      await page.setViewportSize({ width, height: 760 })
      const fits = await page.evaluate(() => {
        const grid = document.querySelector('#gallery-grid')
        const box = grid.getBoundingClientRect()
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth
          && box.right <= document.documentElement.clientWidth
          && [...grid.querySelectorAll('.gallery-tile')].every(tile => tile.getBoundingClientRect().right <= box.right + 0.5)
      })
      if (!fits) return fail(`the gallery grid does not fit cleanly at ${width}px`)
    }
    await page.setViewportSize({ width: 420, height: 760 })
    const offsets = await page.evaluate(() => window.__smoke.gallery.reads.map(read => Number(read.offset) || 0))
    if (JSON.stringify(offsets) !== JSON.stringify([0, 2])) return fail(`the pages were read at ${JSON.stringify(offsets)}`)
    // A failed page explains itself and offers 重试; the retry re-reads the same offset.
    await page.evaluate(() => { window.__smoke.gallery.fails = true })
    await page.click('#gallery-refresh')
    const failedRead = await page.waitForFunction(() => {
      const error = document.querySelector('#gallery-error')
      return error && !error.hidden && (error.textContent || '').includes('读取图片库失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed gallery read was not explained')
    if (!(await page.locator('.gallery-retry').isVisible())) return fail('a failed read offered no retry')
    await page.click('.gallery-retry')
    const retried = await page.waitForFunction(() => document.querySelectorAll('#gallery-grid .gallery-tile').length === 2 && document.querySelector('#gallery-error')?.hidden, null, { timeout: 5000 }).then(() => true, () => false)
    if (!retried) return fail('the retry did not load the first page again')
    await page.click('#gallery-close')
    await page.waitForFunction(() => !document.querySelector('#gallery-dialog')?.open, null, { timeout: 5000 })
    const focusReturned = await page.evaluate(() => {
      const summary = document.querySelector('#more-tools > summary')
      if (!summary || document.activeElement !== summary) return false
      const rect = summary.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && getComputedStyle(summary).visibility !== 'hidden'
    })
    if (!focusReturned) return fail('closing did not return visible focus to the 更多 summary button')
    const requests = await page.evaluate(() => window.__smoke.requests().map(([name]) => name))
    const writes = requests.filter(name => !/^alma\.(gallery|attachment\.image|thread\.open|catalog|history|status|models|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (writes.length) return fail(`unexpected requests were sent: ${JSON.stringify(writes)}`)
    console.log(`ok    ${label}: the footer opens at the narrow width, two tiles draw data-URL thumbnails with names and sizes, 打开会话 focuses once, 加载更多 appends to the end, and a failed page retries`)
  } finally {
    if (errors.length) {
      failed = true
      console.error(`FAIL  ${label}: page errors: ${errors.join(' | ')}`)
    }
    await page.close()
  }
}

async function checkTraces() {
  const label = 'traces'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  const thread = {
    id: 't-trace-1', title: '追踪会话', workspaceId: 'w1', busy: false, updatedAt: 5, model: null,
    favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null
  }
  try {
    await page.goto(`${origin}/chat.html?mode=traces`, { waitUntil: 'load' })
    const workspace = { id: 'w1', name: 'Smoke project', path: '/tmp/smoke-project', default: true, extra: false }
    await page.evaluate(([threads, workspaces]) => window.__smoke.pushCatalog(threads, workspaces), [[thread], [workspace]])
    await page.click('#show-explorer')
    await page.click('.project-row')
    await page.locator('.nav-item', { hasText: '追踪会话' }).click()
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === '追踪会话', null, { timeout: 5000 })
    // The menu item opens the dialog and closes the menu behind it.
    await page.click('#thread-actions')
    await page.click('#open-traces')
    const opened = await page.waitForFunction(() => document.querySelector('#traces-dialog')?.open, null, { timeout: 5000 }).then(() => true, () => false)
    if (!opened) return fail('逐轮追踪 did not open the dialog')
    if (await page.locator('#thread-menu').isVisible()) return fail('the thread menu stayed open behind the dialog')
    await page.waitForFunction(() => document.querySelectorAll('#traces-list .trace-row').length === 2, null, { timeout: 5000 })
    if ((await page.textContent('#traces-title')) !== '追踪会话') return fail(`the dialog title reads ${await page.textContent('#traces-title')}`)
    if (!((await page.textContent('#traces-hint')) || '').includes('每一轮是 Alma 的一次模型循环')) return fail('the hint is missing')
    // Newest first: #1 is the completed turn, its duration and tokens drawn from Alma's numbers.
    const first = page.locator('#traces-list .trace-row').nth(0)
    const second = page.locator('#traces-list .trace-row').nth(1)
    const firstText = await first.innerText()
    for (const expected of ['#1', 'p:m1', '已完成', '3 步', '2 分 5 秒', '12.8k tokens', '输入 12k（缓存 3k）· 输出 800 · 上下文 64k', 'stop']) {
      if (!firstText.includes(expected)) return fail(`the first row is missing ${JSON.stringify(expected)}: ${JSON.stringify(firstText)}`)
    }
    const secondText = await second.innerText()
    for (const expected of ['#2', '失败', '1 步', '4.2 秒', '1k tokens', '错误：模型调用失败']) {
      if (!secondText.includes(expected)) return fail(`the second row is missing ${JSON.stringify(expected)}: ${JSON.stringify(secondText)}`)
    }
    // 步骤 expands the turn in place: two steps, the tools line, and the preview.
    await first.locator('.trace-steps-toggle').click()
    const expanded = await page.waitForFunction(() => document.querySelectorAll('#traces-list .trace-row:nth-child(1) .trace-step').length === 2, null, { timeout: 5000 }).then(() => true, () => false)
    if (!expanded) return fail('步骤 did not draw the two steps')
    const stepsText = await first.locator('.trace-steps').innerText()
    if (!stepsText.includes('#1 · tool · 1.2 秒 · 输入 1k / 输出 50')) return fail(`the first step reads ${JSON.stringify(stepsText)}`)
    if (!stepsText.includes('工具：Bash, Read')) return fail(`the steps do not show their tools: ${JSON.stringify(stepsText)}`)
    if (!stepsText.includes('总结完成')) return fail('the step preview is missing')
    // A second click collapses, and the fetched steps are not asked for again.
    await first.locator('.trace-steps-toggle').click()
    await page.waitForFunction(() => document.querySelectorAll('#traces-list .trace-row:nth-child(1) .trace-steps').length === 0, null, { timeout: 5000 })
    if ((await page.evaluate(() => window.__smoke.traces.stepReads)) !== 1) return fail('collapsing asked Alma for the steps again')
    // A failed list read explains itself and offers 重试; the retry reads the turns again.
    await page.evaluate(() => { window.__smoke.traces.listFails = true })
    const readsBefore = await page.evaluate(() => window.__smoke.traces.listReads)
    await page.click('#traces-refresh')
    const failedRead = await page.waitForFunction(() => {
      const error = document.querySelector('#traces-error')
      return error && !error.hidden && (error.textContent || '').includes('烟雾测试：追踪读取失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!failedRead) return fail('a failed trace read was not explained')
    if (!(await page.locator('.traces-retry').isVisible())) return fail('a failed read offered no retry')
    await page.evaluate(() => { window.__smoke.traces.listFails = false })
    await page.click('.traces-retry')
    await page.waitForFunction(() => document.querySelectorAll('#traces-list .trace-row').length === 2 && document.querySelector('#traces-error')?.hidden, null, { timeout: 5000 })
    const readsAfter = await page.evaluate(() => window.__smoke.traces.listReads)
    if (readsAfter !== readsBefore + 2) return fail(`the retry did not re-read (${readsBefore} -> ${readsAfter})`)
    // A failed step read stays inside its row with a 重试 that loads it again.
    await page.evaluate(() => { window.__smoke.traces.stepFails = true })
    await first.locator('.trace-steps-toggle').click()
    const stepFailed = await page.waitForFunction(() => {
      const error = document.querySelector('#traces-list .trace-step-error')
      return error && (error.textContent || '').includes('烟雾测试：步骤读取失败')
    }, null, { timeout: 5000 }).then(() => true, () => false)
    if (!stepFailed) return fail('a failed step read was not shown in its row')
    if (!(await first.locator('.trace-retry').isVisible())) return fail('a failed step read offered no retry')
    await page.evaluate(() => { window.__smoke.traces.stepFails = false })
    await first.locator('.trace-retry').click()
    await page.waitForFunction(() => document.querySelectorAll('#traces-list .trace-row:nth-child(1) .trace-step').length === 2, null, { timeout: 5000 })
    // Closing the dialog works and sends no writes.
    await page.click('#traces-close')
    await page.waitForFunction(() => !document.querySelector('#traces-dialog')?.open, null, { timeout: 5000 })
    const writes = (await page.evaluate(() => window.__smoke.requests().map(([name]) => name))).filter(name => !/^alma\.(thread\.traces|trace\.steps|catalog|history|status|models|thread\.context|thread\.activity|loops|approvals|questions|dispatch\.results|trees\.match)$/.test(name))
    if (writes.length) return fail(`unexpected requests were sent: ${JSON.stringify(writes)}`)
    console.log(`ok    ${label}: both turns draw newest first, 步骤 expands and collapses without a second read, a failed list read retries and a failed step read retries in its row`)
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
  await checkPendingErrors()
  await checkApprovalRemember()
  await checkQuestions()
  await checkSearch()
  await checkFlags()
  await checkNavigation()
  await checkWorktrees()
  await checkCatalogSelection()
  await checkMessages()
  await checkAttachments()
  await checkProject()
  await checkRules()
  await checkPlan()
  await checkSkills()
  await checkContext()
  await checkActivity()
  await checkUsage()
  await checkPrompts()
  await checkOrchestration()
  await checkProjectTask()
  await checkProjectThreads()
  await checkRoutines()
  await checkSwarms()
  await checkSwarmDetail()
  await checkSwarmPost()
  await checkBoards()
  await checkMemories()
  await checkHerdr()
  await checkTrash()
  await checkLoops()
  await checkMcp()
  await checkProviders()
  await checkConnections()
  await checkExtensions()
  await checkVitals()
  await checkRearview()
  await checkGallery()
  await checkTraces()
  await checkComposer080()
} finally {
  await browser.close()
  await new Promise(resolve => server.close(resolve))
}
process.exit(failed ? 1 : 0)

async function checkComposer080() {
  const label = '0.80.0 composer, tool groups, @/, attachment & worktree associate'
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const fail = message => { failed = true; console.error(`FAIL  ${label}: ${message}`) }
  try {
    await page.goto(`${origin}/chat.html?mode=composer080`, { waitUntil: 'load' })
    await page.evaluate(() => window.__smoke.pushCatalog(
      [
        { id: 't-080', title: 'Composer 0.80', workspaceId: 'w1', busy: false, updatedAt: 5, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null },
        { id: 't-080-b', title: 'Second 0.80', workspaceId: 'w1', busy: false, updatedAt: 4, model: null, favorite: false, favoritePinned: false, favoriteOrder: null, pinSlot: null, parentId: null }
      ],
      [{ id: 'w1', name: 'Smoke project', path: '/tmp/smoke', default: true, extra: false }]
    ))
    await page.click('#show-explorer')
    const threadItem = page.locator('#threads .nav-item', { hasText: 'Composer 0.80' })
    if (!(await threadItem.isVisible())) {
      await page.click('.project-row')
    }
    await threadItem.click()
    await page.waitForSelector('.tool-group', { timeout: 5000 })
    // 1. Consecutive tools collapse into a tool-group with prominent approval badge and .tool-step rows,
    // while surrounding message body text remains clearly visible in order.
    if ((await page.locator('.tool-group.has-approval .tool-step').count()) !== 2) return fail('tool group steps did not render')
    if (!(await page.textContent('.tool-group .tool-badge-approval'))?.includes('待审批')) return fail('approval badge missing')
    const bodyBeforeVisible = await page.locator('.message', { hasText: '正在检查变更' }).isVisible()
    const bodyAfterVisible = await page.locator('.message', { hasText: '请查看结果' }).isVisible()
    if (!bodyBeforeVisible || !bodyAfterVisible) return fail('message body text around tool group is not visible')
    // 2. @ reference menu inserts @[label](alma://kind/id) on explicit selection.
    await page.fill('#draft', 'check @app')
    await page.waitForSelector('#composer-menu:not([hidden]) .composer-menu-item', { timeout: 3000 })
    await page.press('#draft', 'Enter')
    const afterAt = await page.inputValue('#draft')
    if (!afterAt.includes('@[app.ts](alma://file/src/app.ts)')) return fail(`unexpected @ insert: ${afterAt}`)
    // 3. / slash menu inserts skill without accidentally sending.
    await page.fill('#draft', '/rev')
    await page.waitForSelector('#composer-menu:not([hidden]) .composer-menu-item', { timeout: 3000 })
    await page.press('#draft', 'Enter')
    if ((await page.inputValue('#draft')).trim() !== '/review') return fail('slash skill did not insert')
    // 4. Unmatched currentTree shows #work-associate and clicking it reuses alma.trees.use without losing draft.
    await page.fill('#draft', '保留草稿')
    await page.waitForSelector('#work-associate:not([hidden])', { timeout: 3000 })
    await page.click('#work-associate')
    await page.locator('#work-associate').waitFor({ state: 'hidden', timeout: 3000 })
    if ((await page.inputValue('#draft')) !== '保留草稿') return fail('draft lost after work-associate')
    const usedTree = await page.evaluate(() => window.__smoke.requests().some(([name, input]) => name === 'alma.trees.use' && input?.id === 'wt-unmatched'))
    if (!usedTree) return fail('#work-associate did not call alma.trees.use with the unmatched tree')
    // 5. At 320px width with a selected thread, other-session approvals/questions collapse into expandable count buttons
    // while current-session alerts stay fully expanded, and light mode without Orca vars uses light fallback colors.
    await page.setViewportSize({ width: 320, height: 640 })
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark')
      document.documentElement.classList.add('light')
      window.__smoke.pushEvent('alma.approval.list', [
        { requestId: 'appr-cur', threadId: 't-080', source: 'bash', title: 'Current Approval', message: 'echo cur', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning' },
        { requestId: 'appr-other-1', threadId: 't-other', source: 'bash', title: 'Other Approval 1', message: 'echo other1', confirmLabel: 'Allow', cancelLabel: 'Deny', type: 'warning' }
      ])
      window.__smoke.pushEvent('alma.question.list', [
        { requestId: 'q-cur', threadId: 't-080', source: 'tool', title: 'Current Q', questions: [{ header: 'Cur', question: 'Cur question?', multiSelect: false, allowCustom: true, secret: false, options: [{ label: 'Yes' }] }] },
        { requestId: 'q-other-1', threadId: 't-other', source: 'tool', title: 'Other Q 1', questions: [{ header: 'Other', question: 'Other question?', multiSelect: false, allowCustom: true, secret: false, options: [{ label: 'No' }] }] }
      ])
    })
    const bgLight = await page.evaluate(() => {
      const m = getComputedStyle(document.body).backgroundColor.match(/\d+/g)?.map(Number) || [0, 0, 0]
      return m[0] > 200 && m[1] > 200 && m[2] > 200
    })
    if (!bgLight) return fail(':root.light without Orca theme vars did not fall back to a light background')
    if ((await page.locator('#approvals .approval').count()) !== 1) return fail('other-session approvals did not collapse when a thread is selected')
    if ((await page.locator('#questions .question').count()) !== 1) return fail('other-session questions did not collapse when a thread is selected')
    const apprToggle = page.locator('#approvals .pending-other-toggle[data-kind="approvals"]')
    const qToggle = page.locator('#questions .pending-other-toggle[data-kind="questions"]')
    if (!(await apprToggle.isVisible()) || !(await apprToggle.textContent())?.includes('(1)')) return fail('other-session approval toggle button missing count')
    if (!(await qToggle.isVisible()) || !(await qToggle.textContent())?.includes('(1)')) return fail('other-session question toggle button missing count')
    await apprToggle.click()
    if ((await page.locator('#approvals .approval').count()) !== 2) return fail('clicking other-session approval toggle did not expand cards')
    await qToggle.click()
    if ((await page.locator('#questions .question').count()) !== 2) return fail('clicking other-session question toggle did not expand cards')
    // 6. Alma Console plugin icon loads cleanly with transparent bg and degrades cleanly to A fallback on error.
    const brandLoaded = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll('.brand-mark .brand-img')]
      if (!imgs.length) return false
      return imgs.every(img => {
        const mark = img.closest('.brand-mark')
        return img.complete && img.naturalWidth > 0 && !mark?.classList.contains('is-fallback') && getComputedStyle(mark).backgroundColor === 'rgba(0, 0, 0, 0)'
      })
    })
    if (!brandLoaded) return fail('plugin console icon did not load cleanly with transparent background')
    const brandFallbackOk = await page.evaluate(() => {
      const img = document.querySelector('.brand-mark-narrow .brand-img') || document.querySelector('.brand-img')
      const mark = img?.closest('.brand-mark')
      const letter = mark?.querySelector('.brand-letter')
      if (!img || !mark || !letter) return false
      img.dispatchEvent(new Event('error'))
      const ok = img.hidden === true && mark.classList.contains('is-fallback') && letter.hidden === false
      img.hidden = false
      letter.hidden = true
      mark.classList.remove('is-fallback')
      return ok
    })
    if (!brandFallbackOk) return fail('brand icon did not degrade cleanly to fallback letter on error')
    // 7. Code block copy copies exact text (including trailing newline from marked.parse) and falls back to selection when clipboard permission is denied.
    await page.evaluate(() => {
      window.__copied = []
      window.__denyClipboard = false
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async text => {
            if (window.__denyClipboard) throw new Error('NotAllowedError')
            window.__copied.push(text)
          }
        }
      })
    })
    const rawCode = await page.evaluate(() => document.querySelector('.code-block pre code')?.textContent ?? '')
    if (rawCode !== 'const answer = 42\n') return fail(`unexpected rendered code text: ${JSON.stringify(rawCode)}`)
    await page.click('.code-block .code-copy')
    await page.waitForFunction(() => (window.__copied || []).length === 1, null, { timeout: 3000 })
    const copiedText = await page.evaluate(() => window.__copied[0])
    if (copiedText !== rawCode) return fail(`unexpected copied code text: ${JSON.stringify(copiedText)} vs ${JSON.stringify(rawCode)}`)
    await page.evaluate(() => { window.__denyClipboard = true })
    await page.click('.code-block .code-copy')
    const fallbackSelected = await page.waitForFunction(() => {
      const sel = window.getSelection()?.toString()?.trim() || ''
      const fb = document.querySelector('#feedback')?.textContent || ''
      return sel.includes('const answer = 42') && fb.includes('已选中代码块')
    }, null, { timeout: 3000 }).then(() => true, () => false)
    if (!fallbackSelected) return fail('code copy permission-denied fallback did not select code with feedback')
    // 8. Wide viewport (910px): sidebar footer links stay on one line and composer Send button has >=60px right clearance.
    await page.setViewportSize({ width: 910, height: 760 })
    const wideLayoutOk = await page.evaluate(() => {
      const box = document.querySelector('.connection-links')
      const items = box ? [...box.querySelectorAll(':scope > button, :scope > details > summary')] : []
      if (items.length !== 3) return false
      const rects = items.map(el => el.getBoundingClientRect())
      if (rects.some(r => r.width <= 0 || r.height <= 0)) return false
      const centerYs = rects.map(r => r.top + r.height / 2)
      const sameLine = centerYs.every(y => Math.abs(y - centerYs[0]) <= 2)
      const ordered = rects[0].right <= rects[1].left + 1 && rects[1].right <= rects[2].left + 1
      const region = document.querySelector('.composer-region')
      const padRight = parseFloat(getComputedStyle(region).paddingRight || '0')
      const sendRect = document.querySelector('#send')?.getBoundingClientRect()
      const rightClearance = sendRect ? window.innerWidth - sendRect.right : 0
      return sameLine && ordered && padRight >= 70 && rightClearance >= 60
    })
    if (!wideLayoutOk) return fail('wide layout (910px) footer links wrapped or composer Send button lacked >=60px right clearance')
    // 9. Delayed image staging disables #send on current draft, does not block another session, and unstages on switch.
    await page.fill('#draft', 'draft A')
    await page.evaluate(() => {
      window.__smoke.releaseStage = null
      window.__smoke.stageHold = true
      const file = new File([new Uint8Array([137, 80, 78, 71])], 'clip.png', { type: 'image/png' })
      const dt = new DataTransfer()
      dt.items.add(file)
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      document.querySelector('#draft').dispatchEvent(ev)
    })
    await page.waitForFunction(() => document.querySelector('#send')?.disabled === true && typeof window.__smoke.releaseStage === 'function', null, { timeout: 3000 })
    await page.locator('#threads .nav-item', { hasText: 'Second 0.80' }).click()
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Second 0.80', null, { timeout: 3000 })
    await page.fill('#draft', 'draft B')
    if (await page.isDisabled('#send')) return fail('pending attachment on thread A blocked sending on thread B')
    await page.evaluate(() => { window.__smoke.stageHold = false; window.__smoke.releaseStage?.() })
    const unstaged = await page.waitForFunction(() => window.__smoke.requests().some(([name, input]) => name === 'alma.attachment.unstage' && input?.token === 'staged-smoke-1'), null, { timeout: 3000 }).then(() => true, () => false)
    if (!unstaged) return fail('stale staged image was not unstaged after session switch')
    if ((await page.locator('.attachment-chip').count()) !== 0) return fail('stale image leaked onto thread B')
    // 10. Rapid double-send sends only once; send failure preserves draft and shows real error.
    await page.evaluate(() => { window.__smoke.releaseSend = null; window.__smoke.sendHold = true; window.__smoke.sendFail = true })
    await page.evaluate(() => {
      const form = document.querySelector('#composer')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await page.waitForFunction(() => typeof window.__smoke.releaseSend === 'function', null, { timeout: 3000 })
    await page.evaluate(() => { window.__smoke.sendHold = false; window.__smoke.releaseSend?.() })
    const failFeedback = await page.waitForFunction(() => (document.querySelector('#feedback')?.textContent || '').includes('烟雾测试：发送失败'), null, { timeout: 3000 }).then(() => true, () => false)
    if (!failFeedback) return fail('send failure did not show real error in #feedback')
    if ((await page.inputValue('#draft')) !== 'draft B') return fail('send failure did not preserve draft text')
    const sendCount = await page.evaluate(() => window.__smoke.requests().filter(([name]) => name === 'alma.send').length)
    if (sendCount !== 1) return fail(`rapid double-send triggered alma.send ${sendCount} times`)
    // 11. Switching out and back to the same thread while alma.send is in flight must NOT wipe newer draft text.
    await page.evaluate(() => { window.__smoke.sendFail = false; window.__smoke.sendHold = true; window.__smoke.releaseSend = null })
    await page.evaluate(() => { document.querySelector('#composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await page.waitForFunction(() => typeof window.__smoke.releaseSend === 'function', null, { timeout: 3000 })
    await page.locator('#threads .nav-item', { hasText: 'Composer 0.80' }).click()
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Composer 0.80', null, { timeout: 3000 })
    await page.locator('#threads .nav-item', { hasText: 'Second 0.80' }).click()
    await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Second 0.80', null, { timeout: 3000 })
    await page.fill('#draft', 'newer draft B')
    await page.evaluate(() => { window.__smoke.sendHold = false; window.__smoke.releaseSend?.() })
    await page.waitForTimeout(100)
    if ((await page.inputValue('#draft')) !== 'newer draft B') return fail('late alma.send completion wiped newer draft after switching out and back to same thread')
    // 12. Late branchFrom after clicking #new-chat-quick and typing a draft must NOT steal focus or destroy draft.
    await page.evaluate(() => { window.__smoke.branchHold = true; window.__smoke.releaseBranch = null })
    await page.locator('.message[data-message-id="t-080-b--a1"] .message-action').last().click()
    await page.waitForFunction(() => typeof window.__smoke.releaseBranch === 'function', null, { timeout: 3000 })
    await page.locator('#new-chat-quick').click()
    await page.fill('#draft', 'fresh new-chat draft')
    await page.evaluate(() => { window.__smoke.branchHold = false; window.__smoke.releaseBranch?.() })
    const branchAdded = await page.waitForFunction(() => [...document.querySelectorAll('#threads .nav-item')].some(el => el.textContent?.includes('Late Branch 0.80')), null, { timeout: 3000 }).then(() => true, () => false)
    if (!branchAdded) return fail('late branchFrom did not add new branch to sidebar catalog')
    if ((await page.inputValue('#draft')) !== 'fresh new-chat draft') return fail('late branchFrom stole focus or wiped new-chat draft')
    if ((await page.textContent('#title')) === 'Late Branch 0.80') return fail('late branchFrom switched active thread away from new chat')
    if (errors.length) return fail(errors.join(' | '))
    console.log(`ok    ${label}`)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  } finally {
    await page.close()
  }
}
