import { createReview } from './review'
import { execFile } from 'node:child_process'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { localProject, registerTreeHandlers, requireLocalAlma, resolveTree } from './worktrees'
import type {
  AlmaAgents, AlmaAgentCli, AlmaAgentProfile, AlmaAgentTask, AlmaAgentTaskDetail, AlmaAgentTaskRecent, AlmaApproval, AlmaApprovalAction, AlmaApprovalDecision, AlmaAttachment,
  AlmaCompatItem, AlmaCompatReport, AlmaRefItem, AlmaRefSearch, AlmaStagedAttachment,
  AlmaApprovalOperation, AlmaApprovalRule, AlmaApprovalRules, AlmaApprovalScope,
  AlmaAttachmentInspection, AlmaBoard, AlmaBoardCard, AlmaBoardCardChat, AlmaBoardCardRun, AlmaBoardCardSend, AlmaBoardCardRemove, AlmaBoardCounts, AlmaBoardRemove, AlmaBoards,
  AlmaMemory, AlmaMemories, AlmaEmbeddingModel, AlmaSwarm, AlmaSwarmCounts, AlmaSwarms,
  AlmaSwarmDetail, AlmaSwarmDetailResult, AlmaSwarmMember, AlmaSwarmPost, AlmaSwarmPostResult,
  AlmaHerdrChat, AlmaHerdrWorkspace, AlmaHerdrWorkspaces, AlmaHerdrSleeping, AlmaHerdrLaunch, AlmaHerdrScreen,
  AlmaHerdrKeys, AlmaHerdrRun,
  AlmaHerdrSend, AlmaHerdrAnswer, AlmaHerdrAnswerOption, AlmaHerdrAnswerPrompt, AlmaHerdrClose, AlmaHerdrFollow,
  AlmaHerdrFollowTarget, AlmaHerdrFollowTargets,
  AlmaCatalog, AlmaDispatchResult, AlmaMessage, AlmaModel, AlmaProjectCard, AlmaProjectConfig, AlmaProjectInfo,
  AlmaCompactResult, AlmaContextUsage, AlmaProjectResume, AlmaPlan, AlmaPlanBlock, AlmaPlanTask,
  AlmaThreadActivity, AlmaThreadActivityFile, AlmaThreadGoal, AlmaThreadLoop, AlmaThreadMission, AlmaThreadSubagent, AlmaThreadTodo,
  AlmaThreadTrace, AlmaTraceStep,
  AlmaLoop,
  AlmaMcpServer, AlmaMcpTool, AlmaMcpResource, AlmaMcpResourceContent, AlmaProvider, AlmaProviderModel,
  AlmaRearviewEntry, AlmaRearviewStats, AlmaRearviewStatus, AlmaRearviewStep,
  AlmaPlanClaim, AlmaPlanSubmit, AlmaPlanReview, AlmaPlanResolve, AlmaPlanArchive,
  AlmaQuestion, AlmaQuestionAction, AlmaQuestionAnswer,
  AlmaQuestionDecision, AlmaQuestionRequest, AlmaPrompt, AlmaPromptSavings, AlmaPrompts, AlmaGallery, AlmaGalleryImage, AlmaOrchestration, AlmaOverview, AlmaPersonalApproval, AlmaPersonalRun,
  AlmaTodayEntry,
  AlmaRoutine, AlmaRoutineRun, AlmaRoutines, AlmaHeartbeat,
  AlmaConnection, AlmaConnections,
  AlmaExtensionPlugin, AlmaExtensionPromptApp, AlmaExtensionSource, AlmaExtensions,
  AlmaRun, AlmaRuntimeSavings, AlmaSearchHit, AlmaSkill, AlmaSkillDetail, AlmaSkills, AlmaStorage, AlmaThread, AlmaTrashedThread,
  AlmaVitals,
  AlmaUsage, AlmaUsageDay, AlmaUsagePeriod, AlmaUsageSlice, AlmaWorkspace
} from './protocol'

const defaultBase = 'http://127.0.0.1:23001'
const historySize = 35
const socketTimeout = 4000

// Orca's bridge and Alma's API carry JSON only: members holding `undefined` are dropped, never sent.
function json<T>(value: T): T {
  if (Array.isArray(value)) return value.map(json) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, json(item)])) as T
  }
  return value
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// Alma's approval list is JSON except that a request's `message` may carry raw newlines, which JSON
// forbids inside a string. Escape those control characters and parse again, so one pending approval
// does not hide every other one. Valid JSON parses on the first try and never reaches the repair.
function parseLoose(text: string): unknown {
  try { return JSON.parse(text) } catch { /* Repair only what a strict parse refused. */ }
  let repaired = ''
  let inString = false
  let escaped = false
  for (const char of text) {
    const code = char.charCodeAt(0)
    if (inString) {
      if (escaped) { repaired += char; escaped = false }
      else if (char === '\\') { repaired += char; escaped = true }
      else if (char === '"') { inString = false; repaired += char }
      else if (code < 0x20) repaired += `\\u${code.toString(16).padStart(4, '0')}`
      else repaired += char
    } else {
      if (char === '"') inString = true
      repaired += char
    }
  }
  return JSON.parse(repaired)
}

async function baseUrl(orca: OrcaWorkerApi): Promise<string> {
  const base = String((await orca.settings.get('baseUrl')) || defaultBase).trim().replace(/\/+$/, '')
  if (!/^https?:\/\/\S+$/.test(base)) throw new Error(`Alma API 地址无效：${base || '（空）'}`)
  return base
}

class AlmaError extends Error {
  readonly status: number
  // Alma's own error code (`exists`, `not_found`, `bad_request`, …) when its body carries one.
  readonly code: string
  constructor(message: string, status = 0, code = '') {
    super(message)
    this.status = status
    this.code = code
  }
}

async function api<T>(base: string, path: string, method = 'GET', body?: object, timeout = 8500): Promise<T> {
  let response: Response
  try {
    response = await fetch(base + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json(body)) })
    })
  } catch (error) {
    const failure = error as { name?: string; cause?: { code?: string } }
    if (failure?.cause?.code === 'ECONNREFUSED') throw new Error(`无法连接 Alma（${base}），请确认 Alma 正在运行`)
    if (failure?.name === 'TimeoutError') throw new Error(`Alma 响应超时：${method} ${path}`)
    throw new Error(`请求 Alma 失败：${errorText(error)}`)
  }
  const text = await response.text().catch(() => '')
  let result: unknown = null
  if (text) {
    try { result = parseLoose(text) } catch { result = null }
  }
  // Alma's errors are `{error:{code,message}}`; older routes, and a few hand-written ones, answer
  // `{error:"text"}` or `{message:"text"}`. All three read the same way here.
  const detail = (candidate: unknown): string => {
    if (!candidate || typeof candidate !== 'object') return ''
    const { error, message } = candidate as { error?: unknown; message?: unknown }
    if (error && typeof error === 'object') {
      const nested = (error as { message?: unknown }).message
      if (typeof nested === 'string') return nested
    }
    return typeof error === 'string' ? error : typeof message === 'string' ? message : ''
  }
  const code = (candidate: unknown): string => {
    if (!candidate || typeof candidate !== 'object') return ''
    const error = (candidate as { error?: unknown }).error
    if (!error || typeof error !== 'object') return ''
    const value = (error as { code?: unknown }).code
    return typeof value === 'string' ? value : ''
  }
  if (!response.ok) throw new AlmaError(detail(result) || `Alma HTTP ${response.status}${text ? `：${text.slice(0, 200)}` : ''}`, response.status, code(result))
  // DELETE answers 204 with no body: that is success, not an unreadable reply.
  if (result === null && response.status !== 204) throw new Error('Alma API 返回了无法读取的响应')
  return result as T
}

// Attachments move as raw bytes, not JSON, so they cannot go through `api`: the same error mapping,
// but the body is the file itself and an upload may take longer than a plain read.
async function upload<T>(base: string, path: string, bytes: Uint8Array, headers: Record<string, string>): Promise<T> {
  let response: Response
  try {
    response = await fetch(base + path, { method: 'POST', headers, body: bytes as BodyInit, signal: AbortSignal.timeout(60000) })
  } catch (error) {
    const failure = error as { name?: string; cause?: { code?: string } }
    if (failure?.cause?.code === 'ECONNREFUSED') throw new Error(`无法连接 Alma（${base}），请确认 Alma 正在运行`)
    if (failure?.name === 'TimeoutError') throw new Error(`上传超时：${path}`)
    throw new Error(`上传到 Alma 失败：${errorText(error)}`)
  }
  const body = await response.text().catch(() => '')
  let result: unknown = null
  if (body) {
    try { result = parseLoose(body) } catch { result = null }
  }
  if (!response.ok) {
    const detail = result && typeof result === 'object' ? String((result as { error?: unknown }).error || '') : ''
    throw new AlmaError(detail || `Alma HTTP ${response.status}${body ? `：${body.slice(0, 200)}` : ''}`, response.status)
  }
  if (result === null) throw new Error('Alma 返回了无法读取的上传响应')
  return result as T
}

const missing = (error: unknown) => error instanceof AlmaError && error.status === 404
const conflict = (error: unknown) => error instanceof AlmaError && error.status === 409

function required(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name}不能为空`)
  return value
}

function optional(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new Error(`${name}必须是文本`)
  return value
}

function threadPath(id: string): string {
  return `/api/threads/${encodeURIComponent(id)}`
}

// The directory mirrors Alma's own project list: hidden, session and temporary workspaces are kept
// but folded into "其他项目", and an archived row is never a project anyone can open.
function mapWorkspace(w: any): AlmaWorkspace {
  return {
    id: w.id,
    name: w.name || w.path || w.id,
    path: w.path || '',
    default: !!w.isDefault,
    extra: w.showInList === false || !!w.isSession || !!w.isTemporary || !!w.archivedAt
  }
}

function mapThread(t: any): AlmaThread {
  const slot = t.sidebarPinSlot
  return {
    id: t.id,
    title: t.title || '未命名会话',
    workspaceId: t.workspaceId || null,
    busy: !!t.isGenerating,
    updatedAt: Date.parse(t.updatedAt || t.createdAt) || 0,
    model: t.model || null,
    favorite: !!t.isFavorited,
    favoritePinned: !!t.isFavoritePinned,
    favoriteOrder: Number.isFinite(t.favoritePinnedOrder) ? t.favoritePinnedOrder : null,
    pinSlot: Number.isInteger(slot) && slot >= 1 && slot <= 3 ? slot : null,
    parentId: typeof t.parentThreadId === 'string' && t.parentThreadId ? t.parentThreadId : null
  }
}

function mapTrashedThread(item: any): AlmaTrashedThread | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  if (!threadIdPattern.test(id)) return null
  const count = Number(item.messageCount)
  const deletedAt = Date.parse(text(item.deletedAt))
  const expiresAt = Date.parse(text(item.expiresAt))
  return {
    id,
    title: text(item.title).trim() || '未命名会话',
    messageCount: Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 0,
    deletedAt: Number.isFinite(deletedAt) ? deletedAt : null,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : null
  }
}

function mapSearchHit(t: any): AlmaSearchHit | null {
  if (!t || typeof t.id !== 'string' || !t.id) return null
  const hits = Array.isArray(t.hits)
    ? t.hits.flatMap((hit: any) => hit && typeof hit.messageId === 'string' && typeof hit.snippet === 'string'
      ? [{ messageId: hit.messageId, role: typeof hit.role === 'string' ? hit.role : 'unknown', snippet: hit.snippet }]
      : [])
    : []
  return {
    id: t.id,
    title: typeof t.title === 'string' && t.title ? t.title : '未命名会话',
    workspaceId: typeof t.workspaceId === 'string' && t.workspaceId ? t.workspaceId : null,
    workspaceName: typeof t.workspaceName === 'string' && t.workspaceName ? t.workspaceName : null,
    model: typeof t.model === 'string' && t.model ? t.model : null,
    updatedAt: Date.parse(t.updatedAt || t.createdAt) || 0,
    busy: !!t.isGenerating,
    matchCount: Number.isFinite(t.matchCount) && t.matchCount > 0 ? t.matchCount : 1,
    hits
  }
}

// A message's file/image part carries the bytes as a `data:` URL or a gallery-cache path, plus its
// name. The panel cannot draw a gallery URL under its CSP, so it keeps the path and asks
// `alma.attachment.image` for a `data:` URL when it needs one.
function mapAttachmentPart(part: any): AlmaMessage['parts'][number] {
  const mediaType = typeof part.mediaType === 'string' ? part.mediaType : ''
  const filename = typeof part.filename === 'string' ? part.filename : typeof part.name === 'string' ? part.name : ''
  const url = typeof part.url === 'string' ? part.url : ''
  const gallery = galleryPath(url)
  return {
    kind: 'attachment',
    text: filename || (mediaType.startsWith('image/') || part.type === 'image' ? '图片' : '附件'),
    ...(mediaType && { mediaType }),
    ...(gallery && { image: gallery })
  }
}

// The gallery-cache path inside an Alma image URL (`http://localhost:…/api/gallery/cache/<name>`).
// Anything else is not one, and the panel is never handed a foreign URL to fetch.
function galleryPath(url: string): string | null {
  const marker = '/api/gallery/cache/'
  const at = url.indexOf(marker)
  if (at < 0) return null
  const name = url.slice(at + marker.length).split(/[?#]/)[0]
  return galleryName(name) ? `${marker}${name}` : null
}

const galleryName = (name: string) => /^[A-Za-z0-9._-]{1,160}$/.test(name) && name !== '.' && name !== '..'

function mapPart(part: any): AlmaMessage['parts'][number] | null {
  if (!part || typeof part !== 'object') return null
  if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
    return { kind: 'text', text: part.text }
  }
  if (part.type === 'dynamic-tool' || part.type?.startsWith('tool-')) {
    const text = part.toolName || part.name || (part.type === 'dynamic-tool' ? '工具' : part.type.slice(5))
    return { kind: 'tool', text, ...(part.state && { state: String(part.state) }) }
  }
  if (['image', 'file', 'attachment'].includes(part.type)) return mapAttachmentPart(part)
  return null
}

// Alma annotates each history row with its version slot: `versionCount > 1` means regenerate, edit or
// retry left alternatives behind, and `versionIndex` says which one is on the active path.
function versionFields(metadata: any): Pick<AlmaMessage, 'versionIndex' | 'versionCount'> {
  if (!metadata || typeof metadata !== 'object') return {}
  const index = Number(metadata.versionIndex)
  const count = Number(metadata.versionCount)
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 0 || index >= count) return {}
  return count > 1 ? { versionIndex: index, versionCount: count } : {}
}

function mapMessage(row: any): AlmaMessage | null {
  const message = row.message || {}
  const parts: AlmaMessage['parts'] = []
  for (const part of message.parts ?? []) {
    const mapped = mapPart(part)
    if (mapped) parts.push(mapped)
  }
  for (const item of row.metadata?.endResources ?? []) {
    parts.push({ kind: 'attachment', text: item.filename || item.name || item.title || '附件' })
  }
  return parts.length
    ? { id: row.id, role: message.role || 'system', parts, at: Date.parse(row.createdAt || row.timestamp) || 0, ...versionFields(row.metadata) }
    : null
}

// `message_added` is the same shape with one difference: its `id` is `<threadId>--<messageId>`, while
// the message's own id is unprefixed. Parts keep their raw index so a later `text_append` chunk, which
// names a `partIndex`, lands on the part it belongs to.
function mapStreamMessage(threadId: string, data: any): AlmaMessage | null {
  const message = data?.message
  if (!message || typeof message !== 'object') return null
  const id = typeof message.id === 'string' && message.id ? message.id
    : typeof data?.id === 'string' && data.id.startsWith(`${threadId}--`) ? data.id.slice(threadId.length + 2) : ''
  if (!id) return null
  const parts: AlmaMessage['parts'] = []
  const raw = Array.isArray(message.parts) ? message.parts : []
  for (let index = 0; index < raw.length; index++) {
    const mapped = mapPart(raw[index])
    if (mapped) parts.push({ ...mapped, index })
  }
  return {
    id, role: typeof message.role === 'string' ? message.role : 'assistant', parts,
    at: Date.parse(message.createdAt || data.createdAt) || 0,
    ...versionFields(data?.metadata)
  }
}

function rawMessageId(data: any): string {
  const threadId = typeof data?.threadId === 'string' ? data.threadId : ''
  // `message_delta` names the message in `messageId`; `message_added`/`message_updated` in `id`.
  const prefixed = typeof data?.messageId === 'string' ? data.messageId : typeof data?.id === 'string' ? data.id : ''
  return threadId && prefixed.startsWith(`${threadId}--`) ? prefixed.slice(threadId.length + 2) : ''
}

function mapMessages(rows: unknown): AlmaMessage[] {
  if (!Array.isArray(rows)) throw new Error('Alma 返回的消息列表无法读取')
  return rows.map(mapMessage).filter((message): message is AlmaMessage => message !== null)
}

// Approval ids Alma makes (`tool-approval-<ms>-<rand>`); nothing else may be echoed back to it.
const approvalIdPattern = /^[A-Za-z0-9_-]{1,160}$/
// A message id is `<threadId>--<messageId>`: both halves are Alma's generated ids.
const messageIdPattern = /^[A-Za-z0-9_-]{1,200}$/
const approvalActions = new Set<AlmaApprovalAction>(['allow_once', 'allow_always', 'deny', 'deny_with_reason'])

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function mapApproval(request: any): AlmaApproval | null {
  if (!request || typeof request !== 'object') return null
  const requestId = text(request.requestId).trim()
  if (!approvalIdPattern.test(requestId)) return null
  const metadata = request.metadata && typeof request.metadata === 'object' ? request.metadata : {}
  const threadId = text(request.threadId).trim()
  const label = [metadata.toolName, metadata.kind, metadata.command].map(text).find(value => value.trim()) || text(request.source)
  // The panel may offer "remember this command" only when the worker would accept it: the same local
  // bash / medium / non-write gate used for automatic matching, and one bounded single-line command.
  // This is a display hint; the real validation happens again when the rule is created.
  const candidate = approvalCandidate(request)
  const rememberCommand = candidate ? normalizeApprovalCommand(candidate.command) : null
  return {
    requestId,
    threadId: threadId || null,
    source: text(request.source),
    title: text(request.title).trim() || 'Alma 请求批准',
    message: text(request.message),
    confirmLabel: text(request.confirmLabel).trim() || '允许',
    cancelLabel: text(request.cancelLabel).trim() || '拒绝',
    type: request.type === 'danger' ? 'danger' : 'warning',
    tool: label.trim().slice(0, 160),
    rememberCommand
  }
}

function mapApprovalDecision(decision: any): AlmaApprovalDecision | null {
  if (!decision || typeof decision !== 'object') return null
  const requestId = text(decision.requestId).trim()
  if (!approvalIdPattern.test(requestId)) return null
  const reason = [decision.denyReason, decision.reason].map(text).find(value => value.trim())
  return { requestId, approved: decision.approved === true, action: text(decision.action), ...(reason && { reason }) }
}

// User-question ids Alma makes (`user-question-<ms>-<rand>`); nothing else may be echoed back.
const questionIdPattern = /^[A-Za-z0-9_-]{1,160}$/
const questionActions = new Set<AlmaQuestionAction>(['accept', 'decline', 'cancel'])

function mapQuestion(question: any): AlmaQuestion | null {
  if (!question || typeof question !== 'object' || !text(question.question).trim()) return null
  const options = Array.isArray(question.options)
    ? question.options.flatMap((option: any) => option && typeof option.label === 'string' && option.label.trim()
      ? [{ label: option.label, ...(typeof option.description === 'string' && option.description ? { description: option.description } : {}) }]
      : [])
    : []
  return {
    header: text(question.header).trim(),
    question: question.question,
    multiSelect: question.multiSelect === true,
    allowCustom: question.allowCustomAnswer === true,
    secret: question.isSecret === true,
    options
  }
}

function mapQuestionRequest(request: any): AlmaQuestionRequest | null {
  if (!request || typeof request !== 'object') return null
  const requestId = text(request.requestId).trim()
  if (!questionIdPattern.test(requestId)) return null
  const questions = Array.isArray(request.questions)
    ? request.questions.map(mapQuestion).filter((question: AlmaQuestion | null): question is AlmaQuestion => question !== null)
    : []
  if (!questions.length) return null
  const threadId = text(request.threadId).trim()
  return {
    requestId,
    threadId: threadId || null,
    source: text(request.source),
    title: questions[0].header || 'Alma 需要你的回答',
    questions
  }
}

function mapQuestionDecision(decision: any): AlmaQuestionDecision | null {
  if (!decision || typeof decision !== 'object') return null
  const requestId = text(decision.requestId).trim()
  if (!questionIdPattern.test(requestId)) return null
  const reason = text(decision.reason).trim()
  return { requestId, action: text(decision.action), ...(reason && { reason }) }
}

async function getWorkspaces(base: string): Promise<AlmaWorkspace[]> {
  // Archived workspaces are not asked for; they are what Alma itself removed from the list. The
  // filter is still here so an older or chattier Alma cannot put one back into the directory.
  const rows = await api<unknown>(base, '/api/workspaces?includeHiddenTemporary=true&includeWorktrees=true')
  if (!Array.isArray(rows)) throw new Error('Alma 返回的项目列表无法读取')
  return rows
    .filter((w: any) => w && typeof w === 'object' && !w.archivedAt)
    .map(mapWorkspace)
}

async function getCatalog(base: string): Promise<AlmaCatalog> {
  const [workspaces, rows] = await Promise.all([
    getWorkspaces(base),
    api<unknown>(base, '/api/threads?fields=list&showExternal=true')
  ])
  if (!Array.isArray(rows)) throw new Error('Alma 返回的会话列表无法读取')
  // A thread whose workspace this load did not return belongs to an archived or deleted project,
  // which Alma's own sidebar does not list. Only threads with no workspace at all stay, under
  // "未分类".
  const known = new Set(workspaces.map(w => w.id))
  const threads = rows
    .map(mapThread)
    .filter(thread => !thread.workspaceId || known.has(thread.workspaceId))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return { workspaces, threads }
}

async function getModels(base: string): Promise<AlmaModel[]> {
  const result = await api<{ data?: unknown }>(base, '/api/models')
  if (!Array.isArray(result?.data)) throw new Error('Alma 返回的模型列表无法读取')
  return result.data
    .filter(m => m.providerId && m.id && m.capabilities?.imageOutput !== true)
    .map(m => ({ key: `${m.providerId}:${m.id}`, name: m.name || m.id, provider: m.providerName || m.providerId }))
}

async function getStatus(base: string, id: string): Promise<AlmaRun> {
  const run = await api<AlmaRun>(base, threadPath(id) + '/run-status')
  return { busy: !!run.busy, state: String(run.state || ''), ...(run.error && { error: String(run.error) }), ...(run.endedAt && { endedAt: run.endedAt }) }
}

// What Alma is doing inside one thread, as a bounded read-only snapshot. Run status and diff are the
// spine: without either the panel would draw a misleading picture, so they fail the whole request.
// File writes, live subagents and missions are extras an older Alma may not have, so each degrades to
// an empty list. Nothing written by a tool is echoed back: file bodies and edit strings are dropped.
const activityLimits = { files: 20, subagents: 10, missions: 5 }
const activityPathMax = 400
const activityPreviewMax = 200
const activityTitleMax = 120
const activityStatusMax = 40
const activityAgentMax = 80

function activityText(value: unknown, max: number): string {
  // Control characters are flattened to spaces so a preview stays one line in the popover.
  return text(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)
}

function activityCount(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0
}

// A byte count is reported when Alma gave a real one; zero bytes is still a real count, not a gap.
function activityBytes(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : null
}

function activityFile(row: any): AlmaThreadActivityFile | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const filePath = activityText(row.filePath, activityPathMax)
  if (!filePath) return null
  return {
    type: row.type === 'edit' ? 'edit' : 'write',
    filePath,
    bytes: activityBytes(row.bytesWritten),
    at: stamp(row.timestamp)
  }
}

function activitySubagent(row: any): AlmaThreadSubagent | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const taskId = activityText(row.context?.taskId, 80)
  if (!taskId) return null
  const parts = Array.isArray(row.message?.parts) ? row.message.parts : []
  const preview = activityText(parts
    .filter((part: any) => part?.type === 'text')
    .map((part: any) => text(part.text))
    .join(' '), activityPreviewMax)
  const lastSeq = Number(row.lastSeq)
  return { taskId, lastSeq: Number.isFinite(lastSeq) ? lastSeq : null, preview }
}

function activityMission(row: any): AlmaThreadMission | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const id = activityText(row.id, 80)
  if (!id) return null
  const runs = Array.isArray(row.runs) ? row.runs.filter((run: any) => run && typeof run === 'object') : []
  // The last run by its own timestamp, falling back to the array order Alma returned.
  const last = runs.reduce((latest: any, run: any) => {
    if (!latest) return run
    const a = stamp(run.updatedAt)
    const b = stamp(latest.updatedAt)
    if (a === null) return latest
    return b === null || a >= b ? run : latest
  }, null)
  const summary = row.summary && typeof row.summary === 'object' ? row.summary : {}
  return {
    id,
    title: activityText(row.title, activityTitleMax),
    status: activityText(row.status, activityStatusMax),
    totalRuns: activityCount(summary.totalRuns),
    completedRuns: activityCount(summary.completedRuns),
    failedRuns: activityCount(summary.failedRuns),
    activeRuns: activityCount(summary.activeRuns),
    latestAgent: activityText(last?.agentName, activityAgentMax),
    latestStatus: activityText(last?.status, activityStatusMax),
    updatedAt: stamp(row.updatedAt)
  }
}

// A goal or loop is drawn whole in the popover, so its text keeps its newlines but is bounded; the
// last reason and a stop reason are one-line labels.
const activityBodyMax = 4000
const activityReasonMax = 400

function activityBody(value: unknown, max: number): string {
  // Keep line breaks (the panel wraps the condition) but flatten every other control character.
  return text(value).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max)
}

// A loop interval as one short label: whole days, then whole hours, else minutes.
function activityInterval(ms: number): string {
  if (ms > 0 && ms % 86400000 === 0) return `${ms / 86400000}d`
  if (ms > 0 && ms % 3600000 === 0) return `${ms / 3600000}h`
  return `${Math.floor(ms / 60000)}m`
}

function mapThreadGoal(value: any, active: unknown): AlmaThreadGoal | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return {
    condition: activityBody(value.condition, activityBodyMax),
    active: !!active,
    paused: Boolean(value.pausedAt),
    achieved: Boolean(value.achievedAt),
    setAt: stamp(value.setAt),
    turnsEvaluated: activityCount(value.turnsEvaluated),
    tokensSpent: activityCount(value.tokensSpent),
    lastReason: activityText(value.lastReason, activityReasonMax),
    achievedAt: stamp(value.achievedAt),
    pausedAt: stamp(value.pausedAt)
  }
}

function mapThreadLoop(value: any, active: unknown): AlmaThreadLoop | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const prompt = activityBody(value.prompt, activityBodyMax)
  if (!prompt) return null
  const intervalMs = activityCount(value.intervalMs)
  return {
    prompt,
    active: !!active,
    intervalMs,
    interval: activityInterval(intervalMs),
    startedAt: stamp(value.startedAt),
    lastFiredAt: stamp(value.lastFiredAt),
    iterations: activityCount(value.iterations),
    stoppedAt: stamp(value.stoppedAt),
    stopReason: activityText(value.stoppedReason, activityReasonMax)
  }
}

async function getThreadActivity(base: string, id: string): Promise<AlmaThreadActivity> {
  const path = threadPath(id)
  const [runStatus, diffStats] = await Promise.all([
    api<any>(base, path + '/run-status').catch((error: unknown) => {
      throw missing(error) ? new Error('会话不存在或已被删除') : error
    }),
    api<any>(base, path + '/diff-stats').catch((error: unknown) => {
      throw missing(error) ? new Error('会话不存在或已被删除') : error
    })
  ])
  const [fileWrites, subagents, crew, goalReply, loopReply] = await Promise.all([
    api<any>(base, path + '/file-writes').catch(() => null),
    api<any>(base, path + '/subagents/live').catch(() => null),
    api<any>(base, path + '/agent-crew').catch(() => null),
    api<any>(base, path + '/goal').catch(() => null),
    api<any>(base, path + '/loop').catch(() => null)
  ])
  const activity = runStatus?.activity && typeof runStatus.activity === 'object' ? runStatus.activity : {}

  // Newest first by timestamp; rows without one keep Alma's order after the stamped ones.
  const rawFiles: any[] = Array.isArray(fileWrites?.fileWrites) ? fileWrites.fileWrites : []
  type FileEntry = { file: AlmaThreadActivityFile; index: number }
  const files = rawFiles
    .map((row: any, index: number): { file: AlmaThreadActivityFile | null; index: number } => ({ file: activityFile(row), index }))
    .filter((entry: { file: AlmaThreadActivityFile | null; index: number }): entry is FileEntry => entry.file !== null)
    .sort((a: FileEntry, b: FileEntry) => (b.file.at ?? -Infinity) - (a.file.at ?? -Infinity) || a.index - b.index)
    .map((entry: FileEntry) => entry.file)

  const rawSubagents: any[] = Array.isArray(subagents) ? subagents : []
  const mappedSubagents = rawSubagents
    .map((row: any) => activitySubagent(row))
    .filter((row: AlmaThreadSubagent | null): row is AlmaThreadSubagent => row !== null)

  const rawMissions: any[] = Array.isArray(crew?.missions) ? crew.missions : []
  type MissionEntry = { mission: AlmaThreadMission; index: number }
  const missions = rawMissions
    .map((row: any, index: number): { mission: AlmaThreadMission | null; index: number } => ({ mission: activityMission(row), index }))
    .filter((entry: { mission: AlmaThreadMission | null; index: number }): entry is MissionEntry => entry.mission !== null)
    .sort((a: MissionEntry, b: MissionEntry) => (b.mission.updatedAt ?? -Infinity) - (a.mission.updatedAt ?? -Infinity) || a.index - b.index)
    .map((entry: MissionEntry) => entry.mission)

  const endedAt = activityText(runStatus?.endedAt, 40)
  return {
    threadId: id,
    busy: !!runStatus?.busy,
    state: activityText(runStatus?.state, activityStatusMax),
    generating: !!activity.generating,
    backgroundShells: activityCount(activity.backgroundShells),
    backgroundTasks: activityCount(activity.backgroundTasks),
    queuedSteers: activityCount(activity.queuedSteers),
    pendingResumes: activityCount(activity.pendingResumes),
    goalRunning: !!activity.goalRunning,
    endedAt: endedAt || null,
    diff: {
      additions: activityCount(diffStats?.additions),
      deletions: activityCount(diffStats?.deletions),
      filesChanged: activityCount(diffStats?.filesChanged)
    },
    files: files.slice(0, activityLimits.files),
    subagents: mappedSubagents.slice(0, activityLimits.subagents),
    missions: missions.slice(0, activityLimits.missions),
    goal: mapThreadGoal(goalReply?.goal, goalReply?.active),
    loop: mapThreadLoop(loopReply?.loop, loopReply?.active),
    truncated: {
      files: files.length > activityLimits.files,
      subagents: mappedSubagents.length > activityLimits.subagents,
      missions: missions.length > activityLimits.missions
    }
  }
}

// Alma records one "agent operation" per turn of its model loop and returns them oldest first. The
// panel draws newest first, so the worker keeps the newest usable rows and reverses them. A row
// without an id or a message id cannot be loaded further and is dropped.
const traceLimit = 50
const traceRequestMax = 200
const traceErrorMax = 400
const traceEndReasonMax = 80

function traceRequestLimit(value: unknown): number {
  // An absent limit is the default; anything numeric is rounded and clamped the way Alma clamps it.
  if (value === undefined || value === null) return traceLimit
  const number = Number(value)
  if (!Number.isFinite(number)) return traceLimit
  return Math.min(traceRequestMax, Math.max(1, Math.round(number)))
}

function mapThreadTrace(row: any): AlmaThreadTrace | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const id = activityText(row.id, 120)
  const messageId = activityText(row.messageId, 200)
  if (!id || !messageId) return null
  return {
    id,
    messageId,
    model: activityText(row.model, 120),
    status: activityText(row.status, activityStatusMax),
    endReason: activityText(row.turnEndReasonNormalized || row.turnEndReason, traceEndReasonMax),
    steps: activityCount(row.stepCount),
    durationMs: activityCount(row.durationMs),
    inputTokens: activityCount(row.inputTokens),
    outputTokens: activityCount(row.outputTokens),
    cachedTokens: activityCount(row.cachedInputTokens),
    totalTokens: activityCount(row.totalTokens),
    contextTokens: activityCount(row.contextTokens),
    error: activityText(row.errorMessage || row.errorName, traceErrorMax),
    startedAt: stamp(row.startedAt),
    endedAt: stamp(row.endedAt)
  }
}

async function getThreadTraces(base: string, id: string, limit: unknown): Promise<{ traces: AlmaThreadTrace[] }> {
  const reply = await api<any>(base, `${threadPath(id)}/traces?limit=${traceRequestLimit(limit)}`).catch((error: unknown) => {
    throw missing(error) ? new Error('会话不存在或已被删除') : error
  })
  const rows: any[] = Array.isArray(reply?.traces) ? reply.traces : []
  const mapped = rows
    .map((row: any) => mapThreadTrace(row))
    .filter((row: AlmaThreadTrace | null): row is AlmaThreadTrace => row !== null)
  // Alma is oldest first: keep the newest 50 usable rows, then hand the panel newest first.
  return { traces: mapped.slice(-traceLimit).reverse() }
}

const traceStepLimit = 60
const traceStepToolLimit = 20
const traceStepToolMax = 80
const traceStepPreviewMax = 200
const traceStepTypeMax = 40

// Tool names are labels, not payloads: each is one trimmed line, at most 20 of them. Anything else
// Alma put in `toolNames` is ignored.
function traceTools(value: unknown): string[] {
  const rows = Array.isArray(value) ? value : []
  const tools: string[] = []
  for (const row of rows) {
    const name = activityText(row, traceStepToolMax)
    if (!name) continue
    tools.push(name)
    if (tools.length === traceStepToolLimit) break
  }
  return tools
}

function mapTraceStep(row: any): AlmaTraceStep | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  return {
    seq: activityCount(row.seq),
    type: activityText(row.stepType, traceStepTypeMax),
    finishReason: activityText(row.finishReason, traceEndReasonMax),
    durationMs: activityCount(row.durationMs),
    inputTokens: activityCount(row.inputTokens),
    outputTokens: activityCount(row.outputTokens),
    cachedTokens: activityCount(row.cachedInputTokens),
    totalTokens: activityCount(row.totalTokens),
    toolCalls: activityCount(row.toolCallCount),
    tools: traceTools(row.toolNames),
    preview: activityText(row.textPreview, traceStepPreviewMax)
  }
}

async function getTraceSteps(base: string, id: string): Promise<{ steps: AlmaTraceStep[] }> {
  const reply = await api<any>(base, `/api/messages/${encodeURIComponent(id)}/trace`).catch((error: unknown) => {
    throw missing(error) ? new Error('这条消息没有追踪记录') : error
  })
  // A 200 reply without a `steps` key is a trace with nothing recorded, not an unreadable answer.
  const rows: any[] = Array.isArray(reply?.steps) ? reply.steps : []
  const steps = rows
    .map((row: any) => mapTraceStep(row))
    .filter((row: AlmaTraceStep | null): row is AlmaTraceStep => row !== null)
    .slice(0, traceStepLimit)
  return { steps }
}

// The goal and loop routes answer in English. A 404 means the conversation is gone; a 400 carries
// Alma's own reason, which is kept after a Chinese lead-in. Nothing else is rewritten.
function goalWriteError(error: unknown): Error {
  if (missing(error)) return new Error('会话不存在或已被删除')
  if (error instanceof AlmaError && error.status === 400) return new Error(`Alma 无法修改目标：${error.message}`)
  return error instanceof Error ? error : new Error(errorText(error))
}

function loopWriteError(error: unknown): Error {
  if (missing(error)) return new Error('会话不存在或已被删除')
  if (error instanceof AlmaError && error.status === 400) return new Error(`Alma 无法停止循环：${error.message}`)
  return error instanceof Error ? error : new Error(errorText(error))
}

// Alma regenerates a thread's title from its own messages with the tool model. It answers the new
// title only, so the panel merges it into the row it already has. Its refusals are English, so each
// status gets a Chinese lead-in that keeps Alma's own reason.
const retitleMax = 200

function retitleError(error: unknown): Error {
  if (missing(error)) return new Error('会话不存在或已被删除')
  if (error instanceof AlmaError && error.status === 409) return new Error('Alma 正在为这个会话生成标题，请稍后再试')
  if (error instanceof AlmaError && error.status === 400) return new Error(`Alma 无法生成标题：${error.message}`)
  if (error instanceof AlmaError && error.status === 502) return new Error('Alma 没有返回标题；请检查设置里的工具模型')
  return error instanceof Error ? error : new Error(errorText(error))
}

async function retitleThread(base: string, id: string): Promise<{ title: string }> {
  const reply = await api<any>(base, threadPath(id) + '/regenerate-title', 'POST').catch((error: unknown) => {
    throw retitleError(error)
  })
  const title = text(reply?.title).trim()
  if (!title) throw new Error('Alma 没有返回标题')
  return { title: title.slice(0, retitleMax) }
}

// Pause or resume the goal Alma already has. Alma's PUT requires the condition, so the goal is read
// first; a thread without one is refused here rather than creating a goal by accident.
async function setThreadGoalPaused(base: string, id: string, paused: boolean): Promise<{ goal: AlmaThreadGoal | null }> {
  const path = threadPath(id) + '/goal'
  const current = await api<any>(base, path).catch((error: unknown) => {
    throw missing(error) ? new Error('会话不存在或已被删除') : error
  })
  const condition = text(current?.goal?.condition).trim()
  if (!current?.goal || typeof current.goal !== 'object' || !condition) throw new Error('还没有目标')
  const reply = await api<any>(base, path, 'PUT', { condition, paused }).catch((error: unknown) => {
    throw goalWriteError(error)
  })
  // The PUT answers `{goal, started}` without the active flag; read it back so the panel draws the
  // same shape the activity read does.
  if (!reply?.goal || typeof reply.goal !== 'object') return { goal: null }
  const fresh = await api<any>(base, path).catch(() => null)
  const goal = mapThreadGoal(reply.goal, fresh?.active)
  return { goal }
}

async function clearThreadGoal(base: string, id: string): Promise<{ cleared: string | null }> {
  const reply = await api<any>(base, threadPath(id) + '/goal', 'DELETE').catch((error: unknown) => {
    throw goalWriteError(error)
  })
  const cleared = text(reply?.cleared).trim()
  return { cleared: cleared || null }
}

async function stopThreadLoop(base: string, id: string): Promise<{ stopped: string | null }> {
  const reply = await api<any>(base, threadPath(id) + '/loop', 'DELETE').catch((error: unknown) => {
    throw loopWriteError(error)
  })
  const stopped = text(reply?.stopped).trim()
  return { stopped: stopped || null }
}

const loopListLimit = 50
const loopTitleMax = 200

// Alma's own list of running loop timers, across every thread. It answers 200 with an empty list
// when none run, so an empty answer is not an error; a down Alma or a 500 is passed through raw,
// with no Chinese rewrite invented for it.
async function getLoops(base: string): Promise<{ loops: AlmaLoop[] }> {
  const reply = await api<any>(base, '/api/loops')
  const rows: any[] = Array.isArray(reply?.loops) ? reply.loops : []
  const loops: AlmaLoop[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const threadId = text(row.threadId).trim()
    if (!threadId) continue
    const prompt = activityBody(row.prompt, activityBodyMax)
    if (!prompt) continue
    const intervalMs = activityCount(row.intervalMs)
    loops.push({
      threadId,
      title: activityText(row.title, loopTitleMax),
      prompt,
      intervalMs,
      interval: activityInterval(intervalMs),
      iterations: activityCount(row.iterations),
      startedAt: stamp(row.startedAt),
      lastFiredAt: stamp(row.lastFiredAt),
      nextAt: stamp(row.nextAt)
    })
    if (loops.length === loopListLimit) break
  }
  return { loops }
}

// Alma's configured MCP servers, read with their runtime status, tools and resources. The configured
// list is the spine: without it there is nothing to draw, so its failure and a non-array reply both
// fail the request with Alma's own message. Status, tools and resources are extras an older Alma may
// not have, so each degrades to nothing rather than failing the read. The config never crosses:
// command, args, url, headers and env can carry a token, and a tool's input schema, a resource's id
// and its annotations are never needed.
const mcpLimits = { servers: 50, tools: 300, resources: 200 }
const mcpIdMax = 80
const mcpNameMax = 120
const mcpStatusMax = 40
const mcpErrorMax = 400
const mcpToolServerMax = 80
const mcpToolNameMax = 80
const mcpToolDescriptionMax = 160
const mcpResourceServerMax = 80
const mcpResourceUriMax = 400
const mcpResourceNameMax = 80
const mcpResourceTitleMax = 120
const mcpResourceDescriptionMax = 200
const mcpResourceMimeMax = 80
const mcpResourceContentMimeMax = 120
const mcpResourceTextMax = 4000

async function getMcpServers(base: string): Promise<{ servers: AlmaMcpServer[]; tools: AlmaMcpTool[]; resources: AlmaMcpResource[] }> {
  const rows = await api<any>(base, '/api/mcp-servers')
  if (!Array.isArray(rows)) throw new Error('Alma 返回的 MCP 服务器列表无法读取')
  const [statusReply, toolsReply, resourcesReply] = await Promise.all([
    api<any>(base, '/api/mcp-client/status').catch(() => null),
    api<any>(base, '/api/mcp-client/tools').catch(() => null),
    api<any>(base, '/api/mcp-client/resources').catch(() => null)
  ])
  const statusRows: any[] = Array.isArray(statusReply?.servers) ? statusReply.servers : []
  const servers: AlmaMcpServer[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const rawId = activityText(row.id, mcpIdMax)
    const rawName = activityText(row.name, mcpNameMax)
    if (!rawId && !rawName) continue
    // Either half may be missing; the other names the server, with that field's own bound.
    const id = rawId || rawName.slice(0, mcpIdMax)
    const name = rawName || rawId
    const status = statusRows.find((entry: any) => entry && typeof entry === 'object' && !Array.isArray(entry) && activityText(entry.name, mcpNameMax) === id)
    const config = row.config && typeof row.config === 'object' && !Array.isArray(row.config) ? row.config : {}
    // The transport word only: the command, args, url and headers stay in the worker.
    const transport = activityText(config.command, mcpNameMax) ? 'stdio' : activityText(config.url, mcpErrorMax) ? 'http' : ''
    const error = activityText(row.lastError, mcpErrorMax) || activityText(status?.lastError, mcpErrorMax)
    servers.push({
      id,
      name,
      transport,
      connected: status?.initialized === true,
      status: activityText(row.status, mcpStatusMax),
      tools: activityCount(status?.toolCount),
      resources: activityCount(status?.resourceCount),
      error,
      updatedAt: stamp(row.updatedAt)
    })
    if (servers.length === mcpLimits.servers) break
  }
  const toolRows: any[] = Array.isArray(toolsReply?.tools) ? toolsReply.tools : []
  const tools: AlmaMcpTool[] = []
  for (const row of toolRows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const server = activityText(row.serverName, mcpToolServerMax)
    const name = activityText(row.name, mcpToolNameMax)
    if (!server || !name) continue
    // The description may be empty; the schema and the id never leave the worker.
    tools.push({ server, name, description: activityText(row.description, mcpToolDescriptionMax) })
    if (tools.length === mcpLimits.tools) break
  }
  const resourceRows: any[] = Array.isArray(resourcesReply?.resources) ? resourcesReply.resources : []
  const resources: AlmaMcpResource[] = []
  for (const row of resourceRows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const server = activityText(row.serverName, mcpResourceServerMax)
    const uri = activityText(row.uri, mcpResourceUriMax)
    if (!server || !uri) continue
    // The id and annotations never leave the worker; the size is reported only when Alma gave one.
    resources.push({
      server,
      uri,
      name: activityText(row.name, mcpResourceNameMax),
      title: activityText(row.title, mcpResourceTitleMax),
      description: activityText(row.description, mcpResourceDescriptionMax),
      mimeType: activityText(row.mimeType, mcpResourceMimeMax),
      size: activityBytes(row.size)
    })
    if (resources.length === mcpLimits.resources) break
  }
  return { servers, tools, resources }
}

// The 总览 counters: three independent GETs, each caught on its own so one failing store leaves only
// that source unknown. The subagent list is the same bounded mapping the Agents view uses. Loops are
// counted with the same usability rule as `getLoops`, without carrying a prompt; MCP counts configured
// servers and how many of them the status read says are initialized, without carrying any config.
async function getOverview(base: string): Promise<AlmaOverview> {
  const unknown = { known: false } as const
  const [loopsReply, agentsReply, serversReply, statusReply] = await Promise.all([
    api<any>(base, '/api/loops').catch(() => null),
    api<any>(base, '/api/agents').catch(() => null),
    api<any>(base, '/api/mcp-servers').catch(() => null),
    api<any>(base, '/api/mcp-client/status').catch(() => null)
  ])
  let loops: AlmaOverview['loops'] = unknown
  if (Array.isArray(loopsReply?.loops)) {
    const count = loopsReply.loops.filter((row: any) => text(row?.threadId).trim() && text(row?.prompt).trim()).length
    loops = { known: true, count }
  }
  let subagents: AlmaOverview['subagents'] = unknown
  if (Array.isArray(agentsReply?.running)) {
    const tasks = mapAgentTasks(agentsReply.running, agentsReply.running.length)
    subagents = { known: true, running: tasks.length, tasks: tasks.slice(0, agentTaskMax) }
  }
  let mcp: AlmaOverview['mcp'] = unknown
  if (Array.isArray(serversReply) && Array.isArray(statusReply?.servers)) {
    const initialized = new Set<string>(statusReply.servers.flatMap((row: any) => {
      const name = text(row?.name).trim()
      return row?.initialized === true && name ? [name] : []
    }))
    const configured = new Set<string>(serversReply.map(row => text(row?.id).trim() || text(row?.name).trim()).filter(Boolean))
    const connected = [...configured].filter(id => initialized.has(id)).length
    mcp = { known: true, connected, configured: configured.size }
  }
  return { loops, subagents, mcp }
}

// One MCP resource's content. Text crosses with its newlines, bounded; a binary resource crosses as
// a flag and its size alone, never its blob. A failed read is thrown as-is so Alma's own message
// reaches the panel, and a reply with no content object is named in Chinese.
// MCP sends a blob as base64, so its byte count is the decoded length, not the string's length.
function base64Bytes(value: string): number {
  const clean = value.replace(/\s+/g, '')
  if (!clean) return 0
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor(clean.length * 3 / 4) - padding)
}

async function getMcpResource(base: string, server: string, uri: string): Promise<AlmaMcpResourceContent> {
  const serverName = server.trim()
  const address = uri.trim()
  const reply = await api<any>(base, '/api/mcp-client/resources/read', 'POST', { serverName, uri: address })
  const content = reply?.content
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('Alma 返回的资源内容无法读取')
  const rawText = typeof content.text === 'string' ? content.text : ''
  const text = rawText.slice(0, mcpResourceTextMax)
  // Only a resource with no text at all and a blob key is binary; a text resource is never one.
  const blob = content.blob
  const binary = !rawText && Object.prototype.hasOwnProperty.call(content, 'blob')
  // The size is the whole text's length even when the panel only shows its first 4000 characters.
  const size = rawText ? rawText.length : typeof blob === 'string' ? base64Bytes(blob) : null
  return {
    uri: activityText(content.uri, mcpResourceUriMax) || address.slice(0, mcpResourceUriMax),
    mimeType: activityText(content.mimeType, mcpResourceContentMimeMax),
    text,
    binary,
    size
  }
}

// Alma's model providers, read-only. A provider's record holds its api key, base URL, headers, ACP
// command and account ids, so none of those crosses: a row carries only its identity, whether Alma
// has it enabled, whether a key is present, and the models it offers. `models` is the enabled set
// and `availableModels` the full list; a model present only in the first is still drawn.
const providerLimits = { providers: 50, models: 300 }
const providerIdMax = 80
const providerNameMax = 120
const providerTypeMax = 40
const providerModelIdMax = 200
const providerModelNameMax = 200

const providerFlag = (value: unknown): boolean => value === true

// A context window is a positive token count; anything else means Alma did not give one.
function providerWindow(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : null
}

async function getProviders(base: string): Promise<{ providers: AlmaProvider[] }> {
  const rows = await api<any>(base, '/api/providers')
  if (!Array.isArray(rows)) throw new Error('Alma 返回的模型供应商列表无法读取')
  const providers: AlmaProvider[] = []
  let totalModels = 0
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const rawId = activityText(row.id, providerIdMax)
    const rawName = activityText(row.name, providerNameMax)
    if (!rawId && !rawName) continue
    // Either half may be missing; the other names the provider, with that field's own bound.
    const id = rawId || rawName.slice(0, providerIdMax)
    const name = rawName || rawId
    const enabledIds = new Set<string>(
      (Array.isArray(row.models) ? row.models : [])
        .slice(0, providerLimits.models)
        .map((value: unknown) => activityText(value, providerModelIdMax))
        .filter((value: string) => value !== '')
    )
    const models: AlmaProviderModel[] = []
    const available = Array.isArray(row.availableModels) ? row.availableModels : []
    for (const entry of available) {
      if (totalModels + models.length >= providerLimits.models) break
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const modelId = activityText(entry.id, providerModelIdMax)
      if (!modelId) continue
      const capabilities = entry.capabilities && typeof entry.capabilities === 'object' && !Array.isArray(entry.capabilities) ? entry.capabilities : {}
      models.push({
        id: modelId,
        name: activityText(entry.name, providerModelNameMax) || modelId,
        enabled: enabledIds.has(modelId),
        contextWindow: providerWindow(capabilities.contextWindow),
        vision: providerFlag(capabilities.vision),
        functionCalling: providerFlag(capabilities.functionCalling),
        reasoning: providerFlag(capabilities.reasoning)
      })
    }
    // An enabled model Alma did not list as available still exists; draw it without capabilities.
    const seen = new Set(models.map(model => model.id))
    for (const modelId of enabledIds) {
      if (totalModels + models.length >= providerLimits.models) break
      if (seen.has(modelId)) continue
      models.push({ id: modelId, name: modelId, enabled: true, contextWindow: null, vision: false, functionCalling: false, reasoning: false })
    }
    totalModels += models.length
    providers.push({
      id,
      name,
      type: activityText(row.type, providerTypeMax),
      enabled: providerFlag(row.enabled),
      keyConfigured: typeof row.apiKey === 'string' && row.apiKey.trim() !== '',
      models,
      updatedAt: stamp(row.updatedAt)
    })
    if (providers.length === providerLimits.providers || totalModels >= providerLimits.models) break
  }
  return { providers }
}

// Alma's integrations, read-only. Every surface is its own GET, so the whole read is one fan-out:
// a missing or failing integration becomes a single unavailable row instead of failing the panel.
// Only a boolean, a short status word, a count and GitHub's own account name cross — never a sync
// directory, log file, account id, token or e-mail address.
const connectionTextMax = 120
type ConnectionRead = { ok: true; value: any } | { ok: false; error: string }

async function readConnection(base: string, path: string): Promise<ConnectionRead> {
  try {
    return { ok: true, value: await api<any>(base, path) }
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
}

// A reply of the wrong shape is an empty list, never a throw: these lists are empty on many machines.
const connectionList = (value: unknown): any[] => Array.isArray(value) ? value : []
const connectionObject = (value: unknown): any => value && typeof value === 'object' && !Array.isArray(value) ? value : {}

async function getConnections(base: string): Promise<AlmaConnections> {
  const [github, feishu, telegram, discord, email, cloudSync, claude, copilot, computers] = await Promise.all([
    readConnection(base, '/api/github/status'),
    readConnection(base, '/api/feishu/status'),
    readConnection(base, '/api/channels/telegram'),
    readConnection(base, '/api/discord/servers'),
    readConnection(base, '/api/email/accounts'),
    readConnection(base, '/api/cloud-sync/state'),
    readConnection(base, '/api/claude-subscription/status'),
    readConnection(base, '/api/copilot/accounts'),
    readConnection(base, '/api/herdr/computers')
  ])
  const row = (key: string, label: string, read: ConnectionRead, map: (value: any) => { ok: boolean; state: string; detail: string; count: number | null }): AlmaConnection => {
    if (!read.ok) return { key, label, available: false, ok: null, state: '不可用', detail: activityText(read.error, connectionTextMax), count: null }
    const mapped = map(read.value)
    return {
      key,
      label,
      available: true,
      ok: mapped.ok,
      state: activityText(mapped.state, connectionTextMax),
      detail: activityText(mapped.detail, connectionTextMax),
      count: mapped.count === null ? null : count(mapped.count)
    }
  }
  const items: AlmaConnection[] = []
  items.push(row('github', 'GitHub', github, value => {
    const reply = connectionObject(value)
    const ok = reply.isAuthenticated === true
    const detail = ok ? activityText(reply.username, connectionTextMax) : reply.isInstalled === true ? '已安装，未登录' : '未安装'
    return { ok, state: ok ? '已连接' : '未连接', detail, count: null }
  }))
  items.push(row('feishu', '飞书', feishu, value => {
    const ok = connectionObject(value).running === true
    return { ok, state: ok ? '运行中' : '未运行', detail: ok ? '已启动' : '未启动', count: null }
  }))
  items.push(row('telegram', 'Telegram', telegram, value => {
    const channels = connectionList(connectionObject(value).channels)
    const total = count(channels.length)
    return { ok: channels.length > 0, state: channels.length > 0 ? '已配置' : '未配置', detail: `${total} 个频道`, count: total }
  }))
  items.push(row('discord', 'Discord', discord, value => {
    const servers = connectionList(connectionObject(value).servers)
    const total = count(servers.length)
    return { ok: servers.length > 0, state: servers.length > 0 ? '已连接' : '未连接', detail: `${total} 个服务器`, count: total }
  }))
  items.push(row('email', '邮件', email, value => {
    const accounts = connectionList(value)
    const total = count(accounts.length)
    return { ok: accounts.length > 0, state: accounts.length > 0 ? '已配置' : '未配置', detail: `${total} 个账号`, count: total }
  }))
  items.push(row('cloudSync', '云同步', cloudSync, value => {
    const reply = connectionObject(value)
    const ok = reply.enabled === true
    return { ok, state: ok ? '已启用' : '未启用', detail: reply.lastSnapshotAt ? '最近快照' : '还没有快照', count: null }
  }))
  items.push(row('claude', 'Claude 订阅', claude, value => {
    const reply = connectionObject(value)
    const ok = reply.authenticated === true
    return { ok, state: ok ? '已登录' : '未登录', detail: reply.tokenValid === true ? '令牌有效' : '令牌无效', count: null }
  }))
  items.push(row('copilot', 'Copilot', copilot, value => {
    const reply = connectionObject(value)
    const accounts = connectionList(reply.accounts)
    const total = count(accounts.length)
    const ok = reply.authenticated === true
    return { ok, state: ok ? '已登录' : '未登录', detail: `${total} 个账号`, count: total }
  }))
  items.push(row('computers', '远程电脑', computers, value => {
    const list = connectionList(connectionObject(value).computers)
    const total = count(list.length)
    return { ok: list.length > 0, state: list.length > 0 ? '已配对' : '未配对', detail: `${total} 台`, count: total }
  }))
  return { items }
}

// Alma's extensions, read-only: installed plugins and prompt apps, each its own GET. The two reads
// are independent, so a failing one answers an unavailable source while the other still lists rows.
// Both endpoints are bare arrays; anything else is a source that cannot be read, never an empty list.
// Projections carry only display metadata: a plugin's manifest, source path, install URL, settings
// and permissions and a prompt app's template, placeholders, tools, model and window configuration
// never cross.
const extensionLimits = { plugins: 100, promptApps: 100 }
const extensionIdMax = 120
const extensionNameMax = 200
const extensionDescriptionMax = 400
const extensionVersionMax = 40

async function readExtensionSource<T>(
  base: string,
  path: string,
  label: string,
  limit: number,
  project: (row: any) => T | null
): Promise<AlmaExtensionSource<T>> {
  const read = await readConnection(base, path)
  // Alma's own error text can name a server message, a path, a credential or the configured URL, so a
  // failed read answers a short source-specific message instead of echoing it.
  if (!read.ok) return { available: false, error: `无法读取${label}列表`, items: [] }
  if (!Array.isArray(read.value)) return { available: false, error: `Alma 返回的${label}列表无法读取`, items: [] }
  const items: T[] = []
  for (const row of read.value) {
    const item = project(row)
    if (item) items.push(item)
    if (items.length === limit) break
  }
  return { available: true, error: '', items }
}

function extensionPlugin(row: any): AlmaExtensionPlugin | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const rawId = activityText(row.id, extensionIdMax)
  const rawName = activityText(row.name, extensionNameMax)
  if (!rawId && !rawName) return null
  const id = rawId || rawName.slice(0, extensionIdMax)
  return {
    id,
    name: rawName || rawId,
    description: activityText(row.description, extensionDescriptionMax),
    version: activityText(row.version, extensionVersionMax),
    // Alma sets `enabled` on a loaded plugin and `status` alongside it; an explicit boolean wins.
    enabled: typeof row.enabled === 'boolean' ? row.enabled : row.status === 'enabled'
  }
}

function extensionPromptApp(row: any): AlmaExtensionPromptApp | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const rawId = activityText(row.id, extensionIdMax)
  const rawName = activityText(row.name, extensionNameMax)
  if (!rawId && !rawName) return null
  const id = rawId || rawName.slice(0, extensionIdMax)
  return {
    id,
    name: rawName || rawId,
    description: activityText(row.description, extensionDescriptionMax),
    enabled: typeof row.enabled === 'boolean' ? row.enabled : false
  }
}

async function getExtensions(base: string): Promise<AlmaExtensions> {
  const [plugins, promptApps] = await Promise.all([
    readExtensionSource(base, '/api/plugins', '插件', extensionLimits.plugins, extensionPlugin),
    readExtensionSource(base, '/api/prompt-apps', '提示词应用', extensionLimits.promptApps, extensionPromptApp)
  ])
  return { plugins, promptApps }
}

// Alma's rearview ledger, read-only. It records one row per turn: the fixed waypoints that turn
// passed, how it ended, the minute it ended and optionally the thread. Status and entries are the
// spine, so their failure and a reply of the wrong shape both fail the request with Alma's own
// message. The whole-ledger stats are an extra an older Alma may not have, so they degrade to
// zeros rather than hiding the rows. No prompt, output, argument or identity crosses.
const rearviewLimits = { entries: 100, chain: 20, waypoints: 24, waypointMax: 40, idMax: 120, threadMax: 128 }

// Alma's mark characters map to stable words; anything else is simply unmarked.
function rearviewMark(value: unknown): string {
  const raw = text(value).trim()
  return raw === '✓' ? 'ok' : raw === '!' ? 'fail' : raw === '?' ? 'unknown' : ''
}

function rearviewChain(value: unknown): AlmaRearviewStep[] {
  const chain: AlmaRearviewStep[] = []
  for (const segment of text(value).split('>')) {
    const raw = segment.trim()
    if (!raw) continue
    // A trailing ! or ? is that waypoint's own worst mark; the waypoint itself keeps its key.
    const suffix = raw.endsWith('!') || raw.endsWith('?') ? raw.slice(-1) : ''
    const waypoint = activityText(suffix ? raw.slice(0, -1) : raw, rearviewLimits.waypointMax)
    // A segment that was only a mark has no waypoint to draw, so it is not a step.
    if (!waypoint) continue
    chain.push({ waypoint, mark: rearviewMark(suffix) })
    if (chain.length === rearviewLimits.chain) break
  }
  return chain
}

async function getRearview(base: string): Promise<{ status: AlmaRearviewStatus; stats: AlmaRearviewStats; entries: AlmaRearviewEntry[] }> {
  const statusReply = await api<any>(base, '/api/rearview/status')
  if (!statusReply || typeof statusReply !== 'object' || Array.isArray(statusReply)) throw new Error('Alma 返回的回顾状态无法读取')
  const statsReply = await api<any>(base, '/api/rearview/stats').catch(() => null)
  const entriesReply = await api<any>(base, '/api/rearview/entries?limit=200')
  if (!entriesReply || typeof entriesReply !== 'object' || Array.isArray(entriesReply) || !Array.isArray(entriesReply.entries)) {
    throw new Error('Alma 返回的回顾列表无法读取')
  }
  const status: AlmaRearviewStatus = {
    count: activityCount(statusReply.count),
    lastMilestone: activityCount(statusReply.lastMilestone),
    nextMilestone: statusReply.nextMilestone === null || statusReply.nextMilestone === undefined ? null : activityCount(statusReply.nextMilestone),
    pendingAck: statusReply.pendingMilestoneAck === true
  }
  const rawStats = statsReply && typeof statsReply === 'object' && !Array.isArray(statsReply) ? statsReply : null
  const byMark = rawStats?.byMark && typeof rawStats.byMark === 'object' && !Array.isArray(rawStats.byMark) ? rawStats.byMark : {}
  const rawWaypoints = rawStats?.byWaypoint && typeof rawStats.byWaypoint === 'object' && !Array.isArray(rawStats.byWaypoint) ? rawStats.byWaypoint : {}
  const average = Number(rawStats?.avgChainLength)
  const byWaypoint: { key: string; count: number }[] = []
  for (const [rawKey, rawCount] of Object.entries(rawWaypoints)) {
    const key = activityText(rawKey, rearviewLimits.waypointMax)
    if (!key) continue
    byWaypoint.push({ key, count: activityCount(rawCount) })
  }
  // Counts descend; Alma's own order stays for ties (Array.sort is stable).
  byWaypoint.sort((a, b) => b.count - a.count)
  const stats: AlmaRearviewStats = {
    total: activityCount(rawStats?.total),
    ok: activityCount(byMark['✓']),
    fail: activityCount(byMark['!']),
    unknown: activityCount(byMark['?']),
    averageChain: Number.isFinite(average) && average >= 0 ? Math.round(average * 100) / 100 : 0,
    byWaypoint: byWaypoint.slice(0, rearviewLimits.waypoints)
  }
  const entries: AlmaRearviewEntry[] = []
  for (const row of entriesReply.entries) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const id = activityText(row.i, rearviewLimits.idMax)
    if (!id) continue
    const rawThread = row.x && typeof row.x === 'object' && !Array.isArray(row.x) ? row.x.threadId : undefined
    const threadId = typeof rawThread === 'string' ? activityText(rawThread, rearviewLimits.threadMax) : ''
    entries.push({
      id,
      at: stamp(row.t),
      mark: rearviewMark(row.m),
      chain: rearviewChain(row.c),
      threadId
    })
    // Alma answers newest first; the dialog shows the newest 100 of them, in that order.
    if (entries.length === rearviewLimits.entries) break
  }
  return { status, stats, entries }
}

// The creation routes answer with the same English errors as the other goal and loop writes. Only
// the lead-in differs: setting a goal, then starting a loop.
function goalSetError(error: unknown): Error {
  if (missing(error)) return new Error('会话不存在或已被删除')
  if (error instanceof AlmaError && error.status === 400) return new Error(`Alma 无法设定目标：${error.message}`)
  return error instanceof Error ? error : new Error(errorText(error))
}

function loopStartError(error: unknown): Error {
  if (missing(error)) return new Error('会话不存在或已被删除')
  if (error instanceof AlmaError && error.status === 400) return new Error(`Alma 无法启动循环：${error.message}`)
  return error instanceof Error ? error : new Error(errorText(error))
}

// A new goal, or a new condition for the existing one. Alma starts a turn only when it has to create
// the goal; `edit` replaces the condition instead. Its PUT answer carries no `active`, so the goal is
// read back for that flag — the same shape the activity read returns.
async function setThreadGoal(base: string, id: string, condition: string, edit: boolean): Promise<{ goal: AlmaThreadGoal | null; started: boolean }> {
  const path = threadPath(id) + '/goal'
  const body = edit ? { condition, edit: true } : { condition }
  const reply = await api<any>(base, path, 'PUT', body).catch((error: unknown) => {
    throw goalSetError(error)
  })
  const started = reply?.started === true
  if (!reply?.goal || typeof reply.goal !== 'object' || Array.isArray(reply.goal)) return { goal: null, started }
  const active = typeof reply.active === 'boolean' ? reply.active : (await api<any>(base, path).catch(() => null))?.active
  return { goal: mapThreadGoal(reply.goal, active), started }
}

// Alma's own bounds for a loop interval: one whole minute to one day, rounded to the nearest minute.
const loopIntervalMin = 60000
const loopIntervalMax = 86400000
const loopIntervalDefault = 600000

function loopInterval(value: unknown): number {
  const ms = Number(value)
  if (!Number.isFinite(ms)) return loopIntervalDefault
  const rounded = Math.round(ms / 60000) * 60000
  return Math.min(loopIntervalMax, Math.max(loopIntervalMin, rounded))
}

// Start or overwrite the thread's loop. A fresh loop is active, so it is mapped as running; Alma's
// own interval label wins when it sends one, else the clamped value is drawn.
async function startThreadLoop(base: string, id: string, prompt: string, intervalMs: unknown): Promise<{ loop: AlmaThreadLoop | null; interval: string }> {
  const clamped = loopInterval(intervalMs)
  const reply = await api<any>(base, threadPath(id) + '/loop', 'PUT', { prompt, intervalMs: clamped }).catch((error: unknown) => {
    throw loopStartError(error)
  })
  const label = typeof reply?.interval === 'string' ? reply.interval.trim() : ''
  return {
    loop: mapThreadLoop(reply?.loop, true),
    interval: label || activityInterval(clamped)
  }
}

const todoLimit = 100
const todoContentMax = 400

function mapThreadTodo(value: any): AlmaThreadTodo | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const status = value.status === 'pending' || value.status === 'in_progress' || value.status === 'completed'
    ? value.status
    : 'other'
  // One line, however Alma wrapped it, and capped well below the goal body's bound.
  const content = activityBody(value.content, activityBodyMax).replace(/\s+/g, ' ').trim().slice(0, todoContentMax)
  return { content, status }
}

// Alma's TodoWrite list for one thread. It is never written here. A 404, or a reply without a
// `todos` array (what Alma answers for a thread it does not know), is an empty list, not an error.
async function getThreadTodos(base: string, id: string): Promise<{ todos: AlmaThreadTodo[]; total: number; completed: number; active: number }> {
  const reply = await api<any>(base, `/api/todos?threadId=${encodeURIComponent(id)}`).catch((error: unknown) => {
    if (missing(error)) return null
    throw error
  })
  const rows: any[] = Array.isArray(reply?.todos) ? reply.todos : []
  const todos = rows
    .map((row: any) => mapThreadTodo(row))
    .filter((row: AlmaThreadTodo | null): row is AlmaThreadTodo => row !== null)
    .slice(0, todoLimit)
  return {
    todos,
    total: todos.length,
    completed: todos.filter(todo => todo.status === 'completed').length,
    active: todos.filter(todo => todo.status === 'in_progress').length
  }
}

// Only `alma://kind/id` links are kept: a resume entry is something Alma's window can navigate to, and
// nothing else may reach the panel (which opens it through the worker, never the frame).
const resumeUri = /^alma:\/\/[a-z]+[/][A-Za-z0-9._-]{1,160}$/
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()).map(item => item.trim()) : []
// Most Alma stamps are ISO strings; its loops list reports epoch milliseconds instead.
const stamp = (value: unknown): number | null =>
  typeof value === 'number'
    ? (Number.isFinite(value) && value > 0 ? Math.trunc(value) : null)
    : Date.parse(text(value)) || null

function mapProjectCard(card: any): AlmaProjectCard | null {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return null
  const resume: AlmaProjectResume[] = Array.isArray(card.resume)
    ? card.resume.flatMap((item: any) => item && typeof item.uri === 'string' && resumeUri.test(item.uri)
      ? [{ uri: item.uri, label: text(item.label).trim() || item.uri, note: text(item.note).trim() }]
      : [])
    : []
  return {
    brief: text(card.brief).trim(),
    focus: text(card.focus).trim(),
    resume,
    updatedAt: stamp(card.updatedAt)
  }
}

// The run configuration, narrowed to what the panel draws. `restricted` is Alma's boundary: an empty
// list means no restriction for that kind, so it is always present and always four arrays.
function mapProjectConfig(config: any): AlmaProjectConfig | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null
  const restricted = config.restricted && typeof config.restricted === 'object' ? config.restricted : {}
  return {
    preferredAgents: stringList(config.preferredAgents),
    preferredSkills: stringList(config.preferredSkills),
    defaultModel: text(config.defaultModel).trim() || null,
    defaultReasoningEffort: text(config.defaultReasoningEffort).trim() || null,
    restricted: {
      tools: stringList(restricted.tools),
      models: stringList(restricted.models),
      agents: stringList(restricted.agents),
      mcpServers: stringList(restricted.mcpServers)
    },
    completionTemplates: Array.isArray(config.completionTemplates)
      ? config.completionTemplates.flatMap((item: any) => typeof item?.name === 'string' && item.name.trim() ? [item.name.trim()] : [])
      : [],
    updatedAt: stamp(config.updatedAt)
  }
}

async function getProjectInfo(base: string, id: string): Promise<AlmaProjectInfo> {
  // One request serves both halves; the workspace row carries them as JSON strings.
  const workspace = await api<any>(base, `/api/workspaces/${encodeURIComponent(id)}`).catch((error: unknown) => {
    throw missing(error) ? new Error('项目不存在或已被删除') : error
  })
  const parse = (value: unknown): any => {
    if (value && typeof value === 'object') return value
    if (typeof value !== 'string' || !value.trim()) return null
    try { return JSON.parse(value) } catch { return null }
  }
  return {
    id: workspace?.id || id,
    name: workspace?.name || workspace?.path || id,
    path: workspace?.path || '',
    card: mapProjectCard(parse(workspace?.projectCard)),
    config: mapProjectConfig(parse(workspace?.projectConfig))
  }
}

// A plan's own statuses are free-form strings; a missing one reads as `pending` rather than blank.
const planStatus = (value: unknown): string => text(value).trim() || 'pending'
// Counters on a plan are non-negative integers; a bad value reads as zero, never `undefined`.
const planCount = (value: unknown): number => Number.isFinite(Number(value)) && Number(value) > 0 ? Math.trunc(Number(value)) : 0

function mapPlanBlock(taskId: string, block: any): AlmaPlanBlock | null {
  if (!block || typeof block !== 'object') return null
  const title = text(block.title).trim()
  if (!title) return null
  const id = text(block.id).trim()
  // Alma normally sends `ref`; a row that only has an id is still drawable under the task it belongs to.
  const ref = text(block.ref).trim() || (id ? `${taskId}:${id}` : '')
  if (!ref) return null
  // `null`/missing means Alma has no review cap for this block; it is not a cap of zero.
  const max = block.maxReviewCycles === null || block.maxReviewCycles === undefined || block.maxReviewCycles === '' ? NaN : Number(block.maxReviewCycles)
  return {
    ref,
    type: text(block.type).trim(),
    title,
    status: planStatus(block.status),
    runs: planCount(block.runs),
    cycles: planCount(block.cycles),
    maxReviewCycles: Number.isFinite(max) && max >= 0 ? Math.trunc(max) : null,
    outcome: text(block.outcome).trim() || null,
    blockedReason: text(block.blockedReason).trim() || null
  }
}

// One task of the graph. A task without an id, or a block without a ref and a title, is dropped so one
// broken row cannot hide the rest of the plan.
function mapPlanTask(task: any): AlmaPlanTask | null {
  if (!task || typeof task !== 'object') return null
  const id = text(task.id).trim()
  if (!id) return null
  const blocks: AlmaPlanBlock[] = Array.isArray(task.blocks)
    ? task.blocks.map((block: any) => mapPlanBlock(id, block)).filter((block: AlmaPlanBlock | null): block is AlmaPlanBlock => block !== null)
    : []
  return {
    id,
    title: text(task.title).trim() || id,
    status: planStatus(task.status),
    deps: stringList(task.deps),
    blocks
  }
}

// The directory a project's plan lives in: the workspace row's own path. One read answers both "does
// the project exist" and "where is its plan"; an empty path means there is no directory to read or
// write, and every plan route (read and write alike) starts here so the resolution is never guessed.
async function workspacePlanDir(base: string, workspaceId: string): Promise<string> {
  const workspace = await api<any>(base, `/api/workspaces/${encodeURIComponent(workspaceId)}`).catch((error: unknown) => {
    throw missing(error) ? new Error('项目不存在或已被删除') : error
  })
  return text(workspace?.path).trim()
}

// The project's task graph, read from Alma's plan route for a directory already resolved.
async function readPlan(base: string, path: string): Promise<AlmaPlan> {
  const data = await api<any>(base, `/api/plan?dir=${encodeURIComponent(path)}`).catch((error: unknown) => {
    // The plan route answers 400/404 for a directory it will not read; that is a failure, not "no plan".
    throw missing(error) || (error instanceof AlmaError && error.status === 400) ? new Error('读取任务计划失败') : error
  })
  const tasks: AlmaPlanTask[] = Array.isArray(data?.tasks)
    ? data.tasks.map(mapPlanTask).filter((task: AlmaPlanTask | null): task is AlmaPlanTask => task !== null)
    : []
  const total = planCount(data?.progress?.total)
  const title = text(data?.title).trim()
  return {
    // Alma may answer `exists:true` for a plan it has not titled yet: a plan with neither a title nor a
    // task is not something the panel can draw, so it reads as absent.
    exists: data?.exists === true && (!!title || tasks.length > 0),
    title,
    goal: text(data?.goal).trim(),
    tasks,
    current: text(data?.current).trim() || null,
    // Only the presence of open feedback is exposed: its notes are the person's own review text.
    hasFeedback: Boolean(data?.openFeedback),
    progress: { done: Math.min(total, planCount(data?.progress?.done)), total },
    updatedAt: text(data?.updatedAt).trim() || null
  }
}

// The project's task graph, read from Alma's plan route for the workspace's own directory. Without
// one there is no plan to ask about, and an empty answer says so rather than guessing a folder.
async function getPlan(base: string, workspaceId: string): Promise<AlmaPlan> {
  const path = await workspacePlanDir(base, workspaceId)
  if (!path) {
    return { exists: false, title: '', goal: '', tasks: [], current: null, hasFeedback: false, progress: { done: 0, total: 0 }, updatedAt: null }
  }
  return readPlan(base, path)
}

// A block ref as Alma writes it (`T1:B1`): two non-empty halves joined by one colon, no whitespace or
// path characters. Checked here so a malformed ref never reaches Alma's plan files.
const planRefPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}:[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/

function planRef(value: unknown): string {
  const ref = text(value).trim()
  if (!ref) throw new Error('任务块标识不能为空')
  if (!planRefPattern.test(ref)) throw new Error('任务块标识无效')
  return ref
}

// A report, note or reason: trimmed, non-empty when required, and capped before it is stored by Alma.
function planBody(value: unknown, name: string, max: number, required = true): string {
  const body = text(value).trim()
  if (!body && required) throw new Error(`${name}不能为空`)
  if (body.length > max) throw new Error(`${name}不能超过 ${max} 个字符`)
  return body
}

// Alma's plan route answers in English with a small, stable set of messages. The panel speaks
// Chinese, so the common refusals become a sentence that says what to do; anything else keeps Alma's
// own detail. `404` with no plan and `409` (another thread owns the plan) are the two cross-cutting
// cases; the rest are per-action wording Alma uses for a bad submission or a stale block.
function planWriteError(error: unknown): Error {
  if (!(error instanceof AlmaError)) return error instanceof Error ? error : new Error(errorText(error))
  const detail = error.message
  if (error.status === 409 || /belongs to another thread/i.test(detail)) return new Error('任务计划属于另一个会话，无法在这里修改')
  if (error.status === 404 && /no plan found/i.test(detail)) return new Error('任务计划不存在')
  if (error.status === 404 && /no open feedback/i.test(detail)) return new Error('没有待处理的评审反馈')
  if (error.status === 404 && /unknown (task|block)/i.test(detail)) return new Error('任务块不存在，任务计划可能已经变化')
  if (error.status === 400) {
    if (/report (content|is) required|rework report is required/i.test(detail)) return new Error('报告内容不能为空')
    if (/reason is required to block/i.test(detail)) return new Error('标记受阻时必须填写原因')
    if (/needs_changes verdict requires notes/i.test(detail)) return new Error('要求修改时必须填写评审意见')
    if (/verdict must be/i.test(detail)) return new Error('评审结论无效')
    if (/already done/i.test(detail)) return new Error('任务块已经完成，无法标记受阻')
    if (/is not blocked/i.test(detail)) return new Error('任务块当前没有受阻')
    if (/cannot accept a submission/i.test(detail)) return new Error('任务块当前状态不能提交报告')
    if (/another work item is in progress/i.test(detail)) return new Error('另一个任务正在进行中，请先完成它')
    if (/is a review block/i.test(detail)) return new Error('这是评审块，不能提交实现报告')
    if (/is an implementation block/i.test(detail)) return new Error('这是实现块，不能提交评审结果')
  }
  return error
}

// A plan write: resolve the directory, POST to Alma's route, and map its refusal. Every write shares
// this so no route can skip the workspace lookup or leak a machine path into the panel. The directory
// comes back with the answer so a caller that re-reads the plan does not look the workspace up twice.
async function writePlan<T>(base: string, workspaceId: string, route: string, body: object): Promise<{ path: string; data: T }> {
  const path = await workspacePlanDir(base, workspaceId)
  if (!path) throw new Error('项目没有可用的目录，无法修改任务计划')
  const data = await api<T>(base, route, 'POST', { dir: path, ...body }).catch((error: unknown) => {
    throw planWriteError(error)
  })
  return { path, data }
}

// The next work item Alma would hand out. A feedback claim has no ref: `feedbackId` names the open
// review note instead. `packet` is returned as plain text for the panel's scrollable pre.
async function claimPlan(base: string, workspaceId: string): Promise<AlmaPlanClaim> {
  const { data } = await writePlan<any>(base, workspaceId, '/api/plan/claim', {})
  const kind = data?.kind === 'block' || data?.kind === 'feedback' ? data.kind : 'none'
  return {
    kind,
    ref: kind === 'block' ? text(data?.ref).trim() : '',
    blockType: kind === 'block' ? text(data?.blockType).trim() : '',
    feedbackId: kind === 'feedback' ? text(data?.feedbackId).trim() : '',
    alreadyClaimed: data?.alreadyClaimed === true,
    packet: text(data?.packet),
    reason: text(data?.reason).trim()
  }
}

function submitPlan(base: string, workspaceId: string, ref: string, report: string): Promise<AlmaPlanSubmit> {
  return writePlan<any>(base, workspaceId, '/api/plan/submit', { ref, report }).then(({ data }) => ({
    ref: text(data?.ref).trim(),
    runId: data?.runId === undefined || data?.runId === null ? '' : String(data.runId),
    status: text(data?.status).trim(),
    next: text(data?.next).trim()
  }))
}

function reviewPlan(base: string, workspaceId: string, ref: string, verdict: 'passed' | 'needs_changes', notes: string): Promise<AlmaPlanReview> {
  return writePlan<any>(base, workspaceId, '/api/plan/review', { ref, verdict, notes }).then(({ data }) => ({
    ref: text(data?.ref).trim(),
    verdict: text(data?.verdict).trim(),
    cycles: planCount(data?.cycles),
    status: text(data?.status).trim(),
    outcome: text(data?.outcome).trim() || null,
    feedbackId: text(data?.feedbackId).trim(),
    next: text(data?.next).trim()
  }))
}

async function blockedPlan(base: string, workspaceId: string, ref: string, blocked: boolean, reason: string): Promise<AlmaPlan> {
  const { path } = await writePlan<any>(base, workspaceId, '/api/plan/blocked', { ref, blocked, ...(blocked ? { reason } : {}) })
  // Blocking and unblocking answer with Alma's full plan, but it is re-read below with every other
  // write so the panel always draws the same mapping it does for a plain read.
  return readPlan(base, path)
}

function resolvePlan(base: string, workspaceId: string, report: string): Promise<AlmaPlanResolve> {
  return writePlan<any>(base, workspaceId, '/api/plan/resolve', { report }).then(({ data }) => ({
    feedbackId: text(data?.feedbackId).trim(),
    reviewRef: text(data?.reviewRef).trim(),
    next: text(data?.next).trim()
  }))
}

// Reset clears every block's progress but keeps the graph itself; the re-read returns the same shape
// a plain load does, so the panel can draw it without a second bridge call.
async function resetPlan(base: string, workspaceId: string): Promise<AlmaPlan> {
  const { path } = await writePlan<any>(base, workspaceId, '/api/plan/reset', {})
  return readPlan(base, path)
}

function archivePlan(base: string, workspaceId: string): Promise<AlmaPlanArchive> {
  return writePlan<any>(base, workspaceId, '/api/plan/archive', {}).then(({ data }) => ({
    // The path Alma archived into is its own business; the panel only needs to know it is gone.
    archived: typeof data?.archivedTo === 'string' && data.archivedTo.trim() !== ''
  }))
}

// The configuration as Alma stores it, not the narrowed view the panel draws: `PUT project-config`
// replaces the whole object, so a save must start from the raw row or it drops fields the panel does
// not edit (completion templates, and anything a later Alma adds). `updatedAt` is Alma's to set.
async function readRawProjectConfig(base: string, id: string): Promise<Record<string, unknown>> {
  const workspace = await api<any>(base, `/api/workspaces/${encodeURIComponent(id)}`).catch((error: unknown) => {
    throw missing(error) ? new Error('项目不存在或已被删除') : error
  })
  const value = workspace?.projectConfig
  const parsed = value && typeof value === 'object' ? value : typeof value === 'string' && value.trim() ? (() => {
    try { return JSON.parse(value) } catch { return null }
  })() : null
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const { updatedAt: _updatedAt, ...rest } = parsed as Record<string, unknown>
  return rest
}

// Alma's agent runtime as its own Agents view reads it: the coding CLIs discovered on this machine,
// the managed profiles kept in settings (`agents.profiles`), the tasks running right now, the most
// recent finished tasks (`recent`), and the task counters.
const agentTaskMax = 20

// One row of Alma's `running` array. It is the only place the panel learns a task id, so a row without
// one cannot be opened and is dropped.
function mapAgentTask(row: any): AlmaAgentTask | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  if (!id) return null
  return {
    id,
    description: activityText(row.description, 200),
    status: activityText(row.status, activityStatusMax),
    model: activityText(row.model, 120),
    type: activityText(row.type, activityStatusMax),
    runMinutes: activityCount(row.runMinutes)
  }
}

function mapAgentTasks(rows: unknown, limit = agentTaskMax): AlmaAgentTask[] {
  return Array.isArray(rows)
    ? rows.map(mapAgentTask).filter((task): task is AlmaAgentTask => task !== null).slice(0, limit)
    : []
}

// One row of Alma's `recent` array: a task that already finished, in Alma's own order (newest first).
// A row without an id cannot be opened, so it is dropped like a running one.
function mapAgentTaskRecent(row: any): AlmaAgentTaskRecent | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  if (!id) return null
  return {
    id,
    description: activityText(row.description, 200),
    status: activityText(row.status, activityStatusMax),
    model: activityText(row.model, 120),
    type: activityText(row.type, activityStatusMax),
    success: typeof row.success === 'boolean' ? row.success : null,
    createdAt: stamp(row.createdAt),
    completedAt: stamp(row.completedAt),
    error: activityText(row.error, 400)
  }
}

function mapAgentTasksRecent(rows: unknown): AlmaAgentTaskRecent[] {
  return Array.isArray(rows)
    ? rows.map(mapAgentTaskRecent).filter((task): task is AlmaAgentTaskRecent => task !== null).slice(0, agentTaskMax)
    : []
}

function mapAgents(discovered: any, profiles: unknown, stats: any, running: unknown, recent: unknown): AlmaAgents {
  const clis: AlmaAgentCli[] = Array.isArray(discovered)
    ? discovered.flatMap((item: any) => typeof item?.name === 'string' && item.name.trim()
      ? [{
          name: item.name.trim(),
          bin: text(item.bin).trim(),
          kind: text(item.type).trim(),
          icon: text(item.icon).trim(),
          installed: item.installed === true,
          version: text(item.version).trim() || null
        }]
      : [])
    : []
  const list: AlmaAgentProfile[] = Array.isArray(profiles)
    ? profiles.flatMap((item: any) => typeof item?.id === 'string' && item.id.trim() && typeof item?.name === 'string' && item.name.trim()
      ? [{
          id: item.id.trim(),
          name: item.name.trim(),
          summary: text(item.summary).trim(),
          focus: stringList(item.focus),
          model: text(item.model).trim() || null,
          executionMode: text(item.executionMode).trim() || 'general-purpose',
          enabled: item.enabled !== false,
          builtIn: item.builtIn === true
        }]
      : [])
    : []
  const count = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? Math.trunc(Number(value)) : 0
  const runningTasks = mapAgentTasks(running)
  return {
    clis,
    profiles: list,
    running: runningTasks.length,
    runningTasks,
    recentTasks: mapAgentTasksRecent(recent),
    completed: count(stats?.totalCompleted),
    failed: count(stats?.totalFailed)
  }
}

// One subagent task as Alma's own task screen reads it. The prompt keeps its newlines so the dialog
// can draw it whole; the result is a one-line answer. Alma already cut the prompt and each message,
// so these bounds only guard against a smaller or larger Alma.
const agentTaskMessageMax = 60

function mapAgentTaskInfo(value: any): AlmaAgentTaskDetail['task'] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const id = activityText(value.id, 80)
  if (!id) return null
  return {
    id,
    description: activityText(value.description, 200),
    prompt: activityBody(value.prompt, activityBodyMax),
    type: activityText(value.type, 80),
    model: activityText(value.model, 80),
    status: activityText(value.status, 80),
    result: activityText(value.result, activityBodyMax),
    createdAt: stamp(value.createdAt),
    updatedAt: stamp(value.updatedAt)
  }
}

function mapAgentTaskMessage(row: any): AlmaAgentTaskDetail['messages'][number] | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  return {
    role: activityText(row.role, 20),
    content: activityBody(row.content, 2000),
    at: stamp(row.createdAt)
  }
}

async function getAgentTask(base: string, taskId: string): Promise<AlmaAgentTaskDetail> {
  const reply = await api<any>(base, `/api/agents/tasks/${encodeURIComponent(taskId)}`).catch((error: unknown) => {
    throw missing(error) ? new Error('任务不存在或已被删除') : error
  })
  const task = mapAgentTaskInfo(reply?.task)
  if (!task) throw new Error('Alma 返回的任务无法读取')
  const raw = Array.isArray(reply?.messages) ? reply.messages : []
  const messages = raw.map(mapAgentTaskMessage).filter((message: any): message is AlmaAgentTaskDetail['messages'][number] => message !== null)
  return {
    task,
    // The last 60 in Alma's order: the newest messages are what a person resumes from.
    messages: messages.slice(-agentTaskMessageMax),
    truncated: raw.length > agentTaskMessageMax
  }
}

// Resuming starts a new run of the same subagent in its parent thread. Alma refuses it with 409 and
// its own English reason when the task or its parent is busy; that reason is shown as Alma gave it,
// never retried automatically.
async function resumeAgentTask(base: string, taskId: string): Promise<{ task: AlmaAgentTaskDetail['task'] }> {
  const reply = await api<any>(base, `/api/agents/tasks/${encodeURIComponent(taskId)}/resume`, 'POST').catch((error: unknown) => {
    if (missing(error)) throw new Error('任务不存在或已被删除')
    if (conflict(error)) throw new Error(`Alma 无法继续任务：${error instanceof AlmaError ? error.message : text(error)}`)
    throw error
  })
  const task = mapAgentTaskInfo(reply?.task)
  if (!task) throw new Error('Alma 返回的任务无法读取')
  return { task }
}

// One row of Alma's skill library. `content`/`fullContent` are dropped by the list endpoint; the
// detail read maps `content` to a body and never sends `fullContent` (the same text plus frontmatter).
function mapSkill(item: any): AlmaSkill | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const id = text(item.id).trim()
  const name = text(item.name).trim()
  if (!id || !name) return null
  return {
    id,
    name,
    description: text(item.description).trim(),
    source: text(item.source).trim() || 'personal',
    enabled: item.enabled !== false,
    path: text(item.path).trim(),
    updatedAt: stamp(item.updatedAt),
    alwaysInject: item.alwaysInject === true,
    allowedTools: stringList(item.allowedTools)
  }
}

function mapSkills(rows: unknown): AlmaSkill[] {
  return Array.isArray(rows)
    ? rows.map(mapSkill).filter((skill): skill is AlmaSkill => skill !== null)
    : []
}

function mapSkillDetail(item: any): AlmaSkillDetail {
  const skill = mapSkill(item)
  if (!skill) throw new Error('Alma 返回的技能无法读取')
  return { ...skill, body: text(item.content).trim() }
}

// The list and the personal-skills folder are separate reads; a missing folder is not an error.
async function getSkills(base: string, workspacePath: string | undefined): Promise<AlmaSkills> {
  const query = workspacePath ? `?workspacePath=${encodeURIComponent(workspacePath)}` : ''
  const [list, folder] = await Promise.all([
    api<{ skills?: unknown }>(base, `/api/skills${query}`),
    api<{ personalPath?: unknown }>(base, '/api/skills-path').catch(() => null)
  ])
  return {
    skills: mapSkills(list?.skills),
    personalPath: text(folder?.personalPath).trim() || null
  }
}

// Alma's prompt library: a name and its text, in Alma's own order. A template without a name cannot
// be drawn, and without text it would insert nothing, so both are dropped rather than shown blank.
function mapPrompt(item: any): AlmaPrompt | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  const name = text(item.name).trim()
  if (!id || !name) return null
  const updated = Date.parse(text(item.updatedAt))
  return {
    id,
    name,
    content: text(item.content),
    sortOrder: Number.isFinite(Number(item.sortOrder)) ? Number(item.sortOrder) : 0,
    updatedAt: Number.isFinite(updated) ? updated : null
  }
}

async function getPrompts(base: string): Promise<AlmaPrompts> {
  const list = await api<unknown>(base, '/api/prompts')
  const rows = Array.isArray(list) ? list : (list as any)?.prompts
  if (!Array.isArray(rows)) return { prompts: [] }
  return { prompts: rows.map(mapPrompt).filter((prompt): prompt is AlmaPrompt => prompt !== null) }
}

// Alma's own prompt screen writes the same two fields. A duplicate name is its answer, not ours, so
// the error text is surfaced as Alma sent it.
async function savePrompt(base: string, input: { id?: string; name: string; content: string }): Promise<AlmaPrompt> {
  const name = required(input.name, '提示词名称')
  const content = required(input.content, '提示词内容')
  if (name.length > 120) throw new Error('提示词名称最多 120 个字符')
  const id = input.id ? required(input.id, '提示词 ID ') : ''
  const path = id ? `/api/prompts/${encodeURIComponent(id)}` : '/api/prompts'
  const saved = await api<any>(base, path, id ? 'PUT' : 'POST', { name: name.trim(), content }).catch((error: unknown) => {
    throw missing(error) ? new Error('提示词不存在或已被删除') : error
  })
  const mapped = mapPrompt(saved)
  if (!mapped) throw new Error('Alma 返回的提示词无法读取')
  return mapped
}

async function deletePrompt(base: string, id: string): Promise<void> {
  await api<unknown>(base, `/api/prompts/${encodeURIComponent(id)}`, 'DELETE').catch((error: unknown) => {
    throw missing(error) ? new Error('提示词不存在或已被删除') : error
  })
}

// Alma's gallery cache, one page at a time. The endpoint answers a bare array without `limit`, so a
// page always carries both numbers; the reply may still be an object or an array, and both read the
// same. A row without an id cannot be keyed, and one without a drawable gallery URL cannot be drawn.
const galleryPageMax = 60
const galleryPageDefault = 40

function mapGalleryImage(row: any): AlmaGalleryImage | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const id = text(row.id).trim()
  if (!id) return null
  const image = galleryPath(text(row.url))
  if (!image) return null
  return {
    id: id.slice(0, 160),
    threadId: text(row.threadId).trim().slice(0, 80),
    threadTitle: activityText(row.threadTitle, 160),
    mediaType: activityText(row.mediaType, 60),
    filename: activityText(row.filename, 160),
    width: count(row.width),
    height: count(row.height),
    createdAt: stamp(row.createdAt),
    image
  }
}

async function getGallery(base: string, input: { limit?: number; offset?: number }): Promise<AlmaGallery> {
  const requested = Number(input?.limit)
  const limit = Number.isFinite(requested) ? Math.min(galleryPageMax, Math.max(1, Math.trunc(requested))) : galleryPageDefault
  const requestedOffset = Number(input?.offset)
  const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.trunc(requestedOffset)) : 0
  const reply = await api<any>(base, `/api/gallery/images?limit=${limit}&offset=${offset}`)
  const rows: any[] = Array.isArray(reply?.images) ? reply.images : Array.isArray(reply) ? reply : []
  const images = rows.map(mapGalleryImage).filter((image): image is AlmaGalleryImage => image !== null)
  const total = count(Array.isArray(reply) ? reply.length : reply?.total)
  // An older Alma sends no `hasMore`; a full page with room left behind it still pages.
  const hasMore = (Array.isArray(reply) ? undefined : reply?.hasMore) === true || offset + images.length < total
  return { images, total, hasMore, offset }
}

// Alma's usage screen totals, narrowed to what the panel draws. Every number is coerced: the endpoint
// sums rows from Alma's database, and a missing field there must read as zero, never as `undefined`.
const usagePeriods = new Set<AlmaUsagePeriod>(['day', 'week', 'month', 'year'])
const count = (value: unknown): number => Number.isFinite(Number(value)) && Number(value) > 0 ? Math.trunc(Number(value)) : 0
const money = (value: unknown): number => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0
const isoDay = /^\d{4}-\d{2}-\d{2}$/

function mapUsageSlices(rows: unknown, pick: (row: any) => { id: string; name: string }): AlmaUsageSlice[] {
  if (!Array.isArray(rows)) return []
  const slices: AlmaUsageSlice[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const { id, name } = pick(row)
    if (!id) continue
    slices.push({ id, name: name || id, tokens: count(row.totalTokens), cost: money(row.cost), messages: count(row.messageCount) })
  }
  // Biggest first: the list is drawn as ranked bars, and Alma's order is by id.
  return slices.sort((a, b) => b.tokens - a.tokens || b.cost - a.cost)
}

function mapUsageDays(rows: unknown): AlmaUsageDay[] {
  if (!Array.isArray(rows)) return []
  return rows
    .filter((row: any) => row && typeof row.date === 'string' && isoDay.test(row.date))
    .map((row: any) => ({ date: row.date, tokens: count(row.totalTokens), cost: money(row.cost), messages: count(row.messageCount) }))
    .sort((a: AlmaUsageDay, b: AlmaUsageDay) => a.date.localeCompare(b.date))
}

function mapUsage(period: AlmaUsagePeriod, data: any): AlmaUsage {
  const summary = data?.summary && typeof data.summary === 'object' ? data.summary : {}
  return {
    period,
    summary: {
      totalTokens: count(summary.totalTokens),
      inputTokens: count(summary.totalInputTokens),
      outputTokens: count(summary.totalOutputTokens),
      cachedTokens: count(summary.totalCachedTokens),
      reasoningTokens: count(summary.totalReasoningTokens),
      cost: money(summary.totalCost),
      messages: count(summary.messageCount),
      unknownPricingModelCount: count(summary.unknownPricingModelCount)
    },
    providers: mapUsageSlices(data?.byProvider, row => ({ id: text(row.providerId).trim(), name: text(row.providerName).trim() })),
    models: mapUsageSlices(data?.byModel, row => ({ id: text(row.modelId).trim(), name: text(row.modelId).trim() })),
    days: mapUsageDays(data?.byDate),
    pricingReady: data?.pricingReady === true
  }
}

async function getUsage(base: string, period: AlmaUsagePeriod): Promise<AlmaUsage> {
  const data = await api<any>(base, `/api/usage/stats?period=${encodeURIComponent(period)}`, 'GET', undefined, 15000)
  return mapUsage(period, data)
}

// Alma's lifetime compression savings, drawn under the usage dialog. Both stats reads are extras: a
// failed request or a reply of the wrong shape contributes a zeroed, unavailable side, and neither
// ever fails the whole read. They are lifetime totals, so the period switch never re-reads them.
function unavailablePromptSavings(): AlmaPromptSavings {
  return { available: false, savedTokens: 0, runs: 0, toolCalls: 0 }
}

function unavailableRuntimeSavings(): AlmaRuntimeSavings {
  return { available: false, savedTokens: 0, commands: 0, averagePercent: 0 }
}

function mapPromptSavings(data: any): AlmaPromptSavings {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return unavailablePromptSavings()
  return {
    available: data.available === true,
    savedTokens: activityCount(data.totalSavedTokens),
    runs: activityCount(data.totalRuns),
    toolCalls: activityCount(data.totalToolCalls)
  }
}

function mapRuntimeSavings(data: any): AlmaRuntimeSavings {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return unavailableRuntimeSavings()
  const summary = data.summary && typeof data.summary === 'object' && !Array.isArray(data.summary) ? data.summary : {}
  const raw = Number(summary.avgSavingsPct)
  // One decimal at most, and never a negative or a non-number: the meta line shows it as a percent.
  const averagePercent = Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 10) / 10 : 0
  return {
    available: data.available === true,
    savedTokens: activityCount(summary.totalSavedTokens),
    commands: activityCount(summary.totalCommands),
    averagePercent
  }
}

async function getSavings(base: string): Promise<{ prompt: AlmaPromptSavings; runtime: AlmaRuntimeSavings }> {
  const [promptReply, runtimeReply] = await Promise.all([
    api<any>(base, '/api/ptc/stats').catch(() => null),
    api<any>(base, '/api/rtk/stats').catch(() => null)
  ])
  return { prompt: mapPromptSavings(promptReply), runtime: mapRuntimeSavings(runtimeReply) }
}

// Alma's local data footprint and cloud-sync state, drawn under the usage dialog. The storage total
// is required: a failure throws so the panel hides the section. The sync read is an extra, and its
// directory is a machine path that never crosses; only the switch and the last snapshot moment do.
async function getStorage(base: string): Promise<AlmaStorage> {
  const [storageReply, syncReply] = await Promise.all([
    api<any>(base, '/api/data/storage', 'GET', undefined, 15000),
    api<any>(base, '/api/cloud-sync/state').catch(() => null)
  ])
  const sync = syncReply && typeof syncReply === 'object' && !Array.isArray(syncReply) ? syncReply : null
  return {
    bytes: activityBytes(storageReply?.bytes) ?? 0,
    sync: sync
      ? { available: true, enabled: sync.enabled === true, lastSnapshotAt: stamp(sync.lastSnapshotAt) }
      : { available: false, enabled: false, lastSnapshotAt: null }
  }
}

// Alma's own state, read-only from `GET /api/alma/vitals`. Alma's handler computes `fatigue` (0–100)
// and the `level` word from its fatigue file (awake/tired/sleepy/sleeping) and reads `mood` and
// `energy` from its emotion base file; when that file is missing or older than six hours it answers
// mood:null and its default 7/7. (`valence` is not carried: no row needs it.) Nothing here is
// guessed: only real numbers or decimal numeric strings count, out-of-range values are clamped, an
// unrecognised level or a stamp that cannot be a real update moment becomes null, and `available`
// says whether the endpoint answered a readable object at all.
const vitalLevels = new Set<string>(['awake', 'tired', 'sleepy', 'sleeping'])
const vitalDecimal = /^-?(?:\d+\.?\d*|\.\d+)$/
function unavailableVitals(): AlmaVitals {
  return { available: false, fatigue: null, level: null, isNight: null, mood: null, energy: null, updated: null }
}

function vitalNumber(value: unknown, min: number, max: number, decimals: number): number | null {
  // A number, or a plain decimal string; booleans and arrays are not numbers even though Number()
  // would coerce them.
  const raw = typeof value === 'number' ? value : typeof value === 'string' && vitalDecimal.test(value.trim()) ? Number(value) : NaN
  if (!Number.isFinite(raw)) return null
  const factor = 10 ** decimals
  return Math.round(Math.min(max, Math.max(min, raw)) * factor) / factor
}

function vitalUpdated(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const ms = Date.parse(value)
  // A real update moment is in the past (a small clock skew is tolerated); anything else is not shown.
  return Number.isFinite(ms) && ms > 0 && ms <= Date.now() + 60000 ? ms : null
}

function mapVitals(data: any): AlmaVitals {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return unavailableVitals()
  const level = typeof data.level === 'string' && vitalLevels.has(data.level.trim())
    ? data.level.trim() as AlmaVitals['level']
    : null
  return {
    available: true,
    fatigue: vitalNumber(data.fatigue, 0, 100, 0),
    level,
    isNight: typeof data.isNight === 'boolean' ? data.isNight : null,
    mood: text(data.mood).trim().slice(0, 80) || null,
    energy: vitalNumber(data.energy, 0, 10, 1),
    updated: vitalUpdated(data.updated)
  }
}

async function getVitals(base: string): Promise<AlmaVitals> {
  return mapVitals(await api<any>(base, '/api/alma/vitals'))
}

// Alma's background orchestration: its personal runtime's runs and the actions waiting for approval.
// Timestamps are parsed here, numbers coerced, so the frame never sees `undefined` or an ISO string
// it would have to parse.
function mapPersonalRun(item: any): AlmaPersonalRun | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  if (!id) return null
  const started = Date.parse(text(item.startedAt))
  const completed = Date.parse(text(item.completedAt))
  return {
    id,
    kind: text(item.kind).trim().toLowerCase() || 'dispatch',
    status: text(item.status).trim().toLowerCase() || 'unknown',
    title: text(item.title).trim() || '后台任务',
    startedAt: Number.isFinite(started) ? started : null,
    completedAt: Number.isFinite(completed) ? completed : null,
    threadId: text(item.threadId).trim(),
    costUsd: money(item.costUsd),
    steps: count(item.steps),
    error: text(item.error),
    lastStep: text(item.lastStep),
    summary: text(item.summary)
  }
}

function mapPersonalApproval(item: any): AlmaPersonalApproval | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  if (!id) return null
  const created = Date.parse(text(item.createdAt))
  return {
    id,
    runId: text(item.runId).trim() || null,
    threadId: text(item.threadId).trim(),
    category: text(item.category).trim(),
    action: text(item.action).trim(),
    summary: text(item.summary).trim(),
    createdAt: Number.isFinite(created) ? created : null
  }
}

// One row of Alma's own ledger for today. Its `at` is the completion moment, which Alma reports
// either as an ISO string or as epoch milliseconds; both land as one millisecond number.
function mapTodayEntry(item: any): AlmaTodayEntry | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  if (!id) return null
  const parsed = Date.parse(text(item.at))
  const at = Number.isFinite(parsed) ? parsed : stamp(item.at)
  const threadId = text(item.threadId).trim() || text(item.runThreadId).trim()
  return {
    id,
    kind: text(item.kind).trim().toLowerCase().slice(0, 40) || 'routine',
    title: text(item.title).trim().slice(0, 120) || '后台任务',
    status: text(item.status).trim().toLowerCase().slice(0, 40) || 'unknown',
    at,
    threadId: threadId.slice(0, 80),
    failure: activityText(item.failure, 60),
    retries: count(item.retries),
    summary: activityText(item.summary, 400)
  }
}

// Each of Alma's three lists is drawn as sent (newest first) and capped here so a chattier server
// cannot flood the dialog. Anything that is not an array reads as empty.
function mapTodayRows(rows: unknown): AlmaTodayEntry[] {
  if (!Array.isArray(rows)) return []
  return rows
    .map(mapTodayEntry)
    .filter((row: AlmaTodayEntry | null): row is AlmaTodayEntry => row !== null)
    .slice(0, 50)
}

async function getOrchestration(base: string): Promise<AlmaOrchestration> {
  const [overview, listed, pending, todayReply] = await Promise.all([
    api<any>(base, '/api/personal'),
    api<any>(base, '/api/personal/runs?limit=20'),
    // The dedicated approvals read is not capped by the runs limit; the embedded copy is the fallback
    // for an Alma that does not serve it.
    api<any>(base, '/api/personal/approvals').catch(() => null),
    // Alma's own day is the extra, not the spine: a missing or garbled answer leaves the runs and
    // approvals intact and draws an empty 今日.
    api<any>(base, '/api/personal/today?days=7').catch(() => null)
  ])
  const runs: AlmaPersonalRun[] = (Array.isArray(listed?.runs) ? listed.runs : [])
    .map(mapPersonalRun)
    .filter((run: AlmaPersonalRun | null): run is AlmaPersonalRun => run !== null)
    // Newest first, whatever order Alma answered in: the list is read as a timeline.
    .sort((a: AlmaPersonalRun, b: AlmaPersonalRun) => (b.startedAt || 0) - (a.startedAt || 0))
  const approvalRows = Array.isArray(pending?.approvals) ? pending.approvals : Array.isArray(listed?.approvals) ? listed.approvals : []
  const approvals: AlmaPersonalApproval[] = approvalRows
    .map(mapPersonalApproval)
    .filter((approval: AlmaPersonalApproval | null): approval is AlmaPersonalApproval => approval !== null)
  const budgetToday = overview?.today && typeof overview.today === 'object' ? overview.today : {}
  // A server `0` is an answer, not a missing field: only an absent counter falls back to the list.
  const counter = (value: unknown, fallback: number) => value === undefined || value === null ? fallback : count(value)
  return {
    threadId: text(overview?.threadId).trim(),
    budget: { spentUsd: money(budgetToday.spentUsd), budgetUsd: money(budgetToday.budgetUsd), over: budgetToday.over === true },
    running: counter(overview?.running, runs.filter(run => run.status === 'running').length),
    pendingApprovals: counter(overview?.pendingApprovals, approvals.length),
    approvals,
    runs,
    today: {
      date: activityText(todayReply?.date, 20),
      days: count(todayReply?.days),
      running: count(todayReply?.running),
      attention: mapTodayRows(todayReply?.attention),
      items: mapTodayRows(todayReply?.items),
      quiet: mapTodayRows(todayReply?.quiet)
    }
  }
}

// Dispatch is Alma's own door for "do this in the background": it checks the daily budget, picks the
// personal thread's model when none is given, and answers with the run it started.
async function dispatchPersonal(base: string, input: { title?: string; task: string; model?: string }): Promise<AlmaPersonalRun> {
  const task = required(input.task, '任务').trim()
  const title = (optional(input.title, '任务名称') || '').trim().slice(0, 80)
  const model = optional(input.model, '模型')
  const started = await api<any>(base, '/api/personal/dispatch', 'POST', json({ task, ...(title && { title }), ...(model && { model }) }))
  const run = mapPersonalRun(started)
  if (!run) throw new Error('Alma 返回的后台任务无法读取')
  return run
}

async function stopPersonalRun(base: string, runId: string): Promise<boolean> {
  const result = await api<any>(base, '/api/personal/stop', 'POST', { runId }).catch((error: unknown) => {
    throw missing(error) ? new Error('这次运行不存在或已经结束') : error
  })
  return result?.stopped !== false
}

// Guidance for a run that is already going: Alma hands the text to that run's own conversation, so it
// joins the work in progress instead of starting another run.
async function steerPersonalRun(base: string, runId: string, value: unknown): Promise<boolean> {
  const text = required(value, '跟进内容 ').trim()
  if (text.length > 4000) throw new Error('跟进内容太长了')
  const result = await api<any>(base, '/api/personal/send', 'POST', json({ runId, text })).catch((error: unknown) => {
    throw missing(error) ? new Error('这次运行不存在或已经结束') : error
  })
  return result?.ok !== false
}

// `decision` is the one field Alma's own approval screen posts; a missing approval reads as 404.
async function decidePersonalApproval(base: string, id: string, approve: boolean): Promise<void> {
  await api<any>(base, `/api/personal/approvals/${encodeURIComponent(id)}`, 'POST', { decision: approve ? 'approve' : 'deny' }).catch((error: unknown) => {
    throw missing(error) ? new Error('这条批准请求不存在或已经处理') : error
  })
}

// Alma's cron jobs: the scheduled agents its own routines screen keeps. `payload` never leaves the
// worker; the panel only draws the schedule, the last result and the counters.
function mapRoutine(item: any): AlmaRoutine | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  const name = text(item.name).trim()
  if (!id || !name) return null
  return {
    id,
    name,
    schedule: text(item.schedule).trim(),
    scheduleType: text(item.scheduleType).trim(),
    executionMode: text(item.executionMode).trim(),
    // Only an explicit `false` turns a job off: a missing field is a job Alma runs.
    enabled: item.enabled !== false,
    nextRunAt: stamp(item.nextRunAt),
    lastRunAt: stamp(item.lastRunAt),
    lastResult: text(item.lastRunResult).trim(),
    runCount: count(item.runCount),
    // Only an isolated job's prompt is drawn; a main-mode payload holds the check-in's thread and
    // system event and stays in the worker.
    prompt: text(item.executionMode).trim() === 'main' ? '' : text(item.payload?.agentTurn).trim()
  }
}

function mapRoutineRun(item: any): AlmaRoutineRun | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  if (!id) return null
  return {
    id,
    startedAt: stamp(item.startedAt),
    completedAt: stamp(item.completedAt),
    result: text(item.result).trim(),
    error: text(item.error).trim(),
    threadId: text(item.threadId).trim()
  }
}

const routinePath = (id: string) => `/api/cron/jobs/${encodeURIComponent(id)}`

// A cron endpoint says 404 for a job that is gone, and 503 while Alma's cron service has not
// started; both have a clearer message than Alma's own.
function routineFailure(error: unknown): never {
  if (missing(error)) throw new Error('例行任务不存在或已被删除')
  if (error instanceof AlmaError && error.status === 503) throw new Error('Alma 的例行任务服务没有启动')
  throw error
}

async function getRoutines(base: string): Promise<AlmaRoutines> {
  const rows = await api<unknown>(base, '/api/cron/jobs').catch((error: unknown) => routineFailure(error))
  if (!Array.isArray(rows)) throw new Error('Alma 返回的例行任务列表无法读取')
  const jobs: AlmaRoutine[] = rows
    .map(mapRoutine)
    .filter((job: AlmaRoutine | null): job is AlmaRoutine => job !== null)
    // Running jobs first, then by name: a stable order whatever order Alma answered in.
    .sort((a: AlmaRoutine, b: AlmaRoutine) =>
      Number(b.enabled) - Number(a.enabled)
      || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { jobs }
}

async function toggleRoutine(base: string, id: string, enabled: boolean): Promise<AlmaRoutine> {
  const updated = await api<any>(base, `${routinePath(id)}/toggle`, 'POST', { enabled }).catch((error: unknown) => routineFailure(error))
  const routine = mapRoutine(updated)
  if (!routine) throw new Error('Alma 返回的例行任务无法读取')
  return routine
}

// Alma's run endpoint answers only once the whole run is over, which can take minutes. Check the job
// exists first, then fire the POST and answer at once; the run reports through Alma's own thread.
async function runRoutine(base: string, id: string): Promise<{ ok: true }> {
  await api<any>(base, routinePath(id)).catch((error: unknown) => routineFailure(error))
  void fetch(base + `${routinePath(id)}/run`, { method: 'POST' }).catch(() => {})
  return { ok: true }
}

async function getRoutineRuns(base: string, id: string, limit?: number): Promise<AlmaRoutineRun[]> {
  const requested = Number(limit)
  // No limit (or an unreadable one) is the panel's default; a real number is clamped to 1..50.
  const size = limit === undefined || limit === null || !Number.isFinite(requested) ? 10 : Math.min(50, Math.max(1, Math.trunc(requested)))
  const rows = await api<unknown>(base, `${routinePath(id)}/runs?limit=${size}`).catch((error: unknown) => routineFailure(error))
  if (!Array.isArray(rows)) throw new Error('Alma 返回的例行运行记录无法读取')
  return rows.map(mapRoutineRun).filter((run: AlmaRoutineRun | null): run is AlmaRoutineRun => run !== null)
}

// Alma's autonomous heartbeat: whether the service is alive, when it last ticked, and the schedule
// the person can change. Only an exact `true` is on; every counter goes through `count`, and group
// patrol is read-only here because it is Alma's own knob.
function mapHeartbeat(reply: any): AlmaHeartbeat {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new Error('Alma 返回的心跳配置无法读取')
  const config = reply.config
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Alma 返回的心跳配置无法读取')
  const patrol = config.groupPatrol && typeof config.groupPatrol === 'object' ? config.groupPatrol : {}
  return {
    running: reply.running === true,
    lastAt: stamp(reply.lastHeartbeat),
    enabled: config.enabled === true,
    intervalMinutes: count(config.intervalMinutes),
    activeHoursStart: count(config.activeHoursStart),
    activeHoursEnd: count(config.activeHoursEnd),
    patrol: {
      enabled: patrol.enabled === true,
      cooldownMinutes: count(patrol.cooldownMinutes),
      quietMinutes: count(patrol.quietMinutes),
      maxGroupsPerTick: count(patrol.maxGroupsPerTick)
    }
  }
}

async function getHeartbeat(base: string): Promise<AlmaHeartbeat> {
  const reply = await api<unknown>(base, '/api/heartbeat/status')
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new Error('Alma 返回的心跳配置无法读取')
  return mapHeartbeat(reply)
}

// Alma validates nothing here — it persists a string or an out-of-range number as sent — so the
// panel checks every field first and sends only the ones supplied. `groupPatrol` is never written.
const heartbeatHours = ['activeHoursStart', 'activeHoursEnd'] as const

function heartbeatInteger(value: unknown, integerMessage: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) throw new Error(integerMessage)
  return value
}

async function setHeartbeat(base: string, input: any): Promise<AlmaHeartbeat> {
  const body: Record<string, unknown> = {}
  if (input?.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw new Error('心跳开关必须是布尔值')
    body.enabled = input.enabled
  }
  if (input?.intervalMinutes !== undefined) {
    const interval = heartbeatInteger(input.intervalMinutes, '心跳间隔必须是整分钟')
    if (interval < 1 || interval > 1440) throw new Error('心跳间隔需要在 1 到 1440 分钟之间')
    body.intervalMinutes = interval
  }
  for (const key of heartbeatHours) {
    if (input?.[key] === undefined) continue
    const hour = heartbeatInteger(input[key], '生效小时需要在 0 到 23 之间')
    if (hour < 0 || hour > 23) throw new Error('生效小时需要在 0 到 23 之间')
    body[key] = hour
  }
  if (!Object.keys(body).length) throw new Error('没有要保存的心跳设置')
  return mapHeartbeat(await api<unknown>(base, '/api/heartbeat/config', 'PUT', body))
}

// Writing a routine: Alma barely validates its own cron jobs (it accepts an empty name and a
// four-field cron), so the panel checks the shape first and lets Alma's own 400 text through when it
// does refuse. A create is always an isolated agent run; a main-mode job can be switched off or
// renamed, but its payload (the check-in's thread and system event) is never written from here.
const routineScheduleTypes = new Set(['cron', 'every', 'at'])
const routineInterval = /^\d+(s|m|h|d)$/

function routineName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('例程名称必须是文本')
  const name = value.trim()
  if (!name) throw new Error('例程名称不能为空')
  if (name.length > 120) throw new Error('例程名称太长了（最多 120 个字符）')
  return name
}

function routinePrompt(value: unknown): string {
  if (typeof value !== 'string') throw new Error('例程提示词必须是文本')
  const prompt = value.trim()
  if (!prompt) throw new Error('例程提示词不能为空')
  if (prompt.length > 8000) throw new Error('例程提示词太长了（最多 8000 个字符）')
  return prompt
}

function routineScheduleType(value: unknown): string {
  if (typeof value !== 'string' || !routineScheduleTypes.has(value.trim())) {
    throw new Error('例程类型只能是 cron、every 或 at')
  }
  return value.trim()
}

function routineSchedule(type: string, value: unknown): string {
  if (typeof value !== 'string') throw new Error('例程时间必须是文本')
  const schedule = value.trim()
  if (!schedule) throw new Error('例程时间不能为空')
  if (type === 'cron') {
    // A light check only: five or more fields. Alma decides what the fields mean, and a refusal
    // arrives with her own text.
    if (schedule.split(/\s+/).length < 5) throw new Error('cron 时间至少要有 5 段，例如 0 9 * * *')
    return schedule
  }
  if (type === 'every') {
    if (!routineInterval.test(schedule)) throw new Error('every 时间要写成 15m、2h 这样的间隔')
    return schedule
  }
  // `at` takes the same relative form or an absolute time Alma can parse.
  if (routineInterval.test(schedule)) return schedule
  if (!Number.isNaN(Date.parse(schedule))) return schedule
  throw new Error('at 时间要写成 30m、2h 这样的间隔或可读的时间')
}

// Alma's write errors: a gone job, a stopped cron service, or a 400 whose own text is clearer than a
// generic one. `what` names the write in the fallback.
function routineWriteFailure(error: unknown, what: string): never {
  if (missing(error)) throw new Error('例行任务不存在或已被删除')
  if (error instanceof AlmaError && error.status === 503) throw new Error('Alma 的例行任务服务没有启动')
  if (error instanceof AlmaError && error.status === 400) {
    throw new Error(/^Alma HTTP 400/.test(error.message) ? `${what}失败：Alma 认为这个设置无效` : error.message)
  }
  throw error
}

function routineResult(value: unknown): AlmaRoutine {
  const routine = mapRoutine(value)
  if (!routine) throw new Error('Alma 返回的例行任务无法读取')
  return routine
}

async function createRoutine(base: string, input: { name?: unknown; scheduleType?: unknown; schedule?: unknown; prompt?: unknown; enabled?: unknown }): Promise<AlmaRoutine> {
  const name = routineName(input?.name)
  const scheduleType = routineScheduleType(input?.scheduleType)
  const schedule = routineSchedule(scheduleType, input?.schedule)
  const prompt = routinePrompt(input?.prompt)
  if (input?.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('启用状态必须是布尔值')
  const created = await api<any>(base, '/api/cron/jobs', 'POST', {
    name,
    scheduleType,
    schedule,
    // Never `main`: a routine made here is an isolated agent run with its own conversation.
    executionMode: 'isolated',
    // No timezone: Alma fills in its own for a cron job, which is the schedule the person sees there.
    payload: { agentTurn: prompt },
    ...(input?.enabled === undefined ? {} : { enabled: input.enabled })
  }).catch((error: unknown) => routineWriteFailure(error, '新建例程'))
  return routineResult(created)
}

async function updateRoutine(base: string, input: { id?: unknown; name?: unknown; scheduleType?: unknown; schedule?: unknown; prompt?: unknown; enabled?: unknown }): Promise<AlmaRoutine> {
  const id = required(input?.id, '例行任务 ID ').trim()
  // Only the fields the person changed go out; Alma merges the rest. Everything that does not need
  // the current job is checked before any request reaches Alma.
  const patch: { name?: string; scheduleType?: string; schedule?: string; enabled?: boolean; payload?: { agentTurn: string } } = {}
  if (input?.name !== undefined) patch.name = routineName(input.name)
  if (input?.scheduleType !== undefined) patch.scheduleType = routineScheduleType(input.scheduleType)
  if (input?.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw new Error('启用状态必须是布尔值')
    patch.enabled = input.enabled
  }
  const prompt = input?.prompt === undefined ? undefined : routinePrompt(input.prompt)
  if (!Object.keys(patch).length && prompt === undefined && input?.schedule === undefined) throw new Error('没有要保存的更改')
  const current = await api<any>(base, routinePath(id)).catch((error: unknown) => routineFailure(error))
  const main = text(current?.executionMode).trim() === 'main'
  if (prompt !== undefined) {
    // A main-mode job's payload is Alma's own: writing it would drop the check-in's thread and
    // system event, so the prompt is read-only there.
    if (main) throw new Error('Alma 自己管理的例程不能改提示词')
    patch.payload = { agentTurn: prompt }
  }
  if (input?.schedule !== undefined) {
    const scheduleType = patch.scheduleType || text(current?.scheduleType).trim()
    if (!scheduleType) throw new Error('先选例程类型再写时间')
    patch.schedule = routineSchedule(scheduleType, input.schedule)
  }
  const updated = await api<any>(base, routinePath(id), 'PUT', patch).catch((error: unknown) => routineWriteFailure(error, '保存例程'))
  return routineResult(updated)
}

async function deleteRoutine(base: string, id: string): Promise<{ id: string }> {
  const result = await api<any>(base, routinePath(id), 'DELETE').catch((error: unknown) => routineFailure(error))
  // A missing job answers 200 { removed: false } rather than a 404.
  if (result && typeof result === 'object' && result.removed === false) throw new Error('例行任务不存在或已被删除')
  return { id }
}

// Alma's boards: the panel lists them with Alma's own counts, reads one board's cards, then adds,
// moves, starts, sends to, edits and deletes a card. A card edit never carries a column or an agent,
// because moving a card to Doing can start it.
const boardColumnNames = new Set(['todo', 'doing', 'review', 'done'])
const boardText = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null

function mapBoardCounts(value: any): AlmaBoardCounts {
  const counts = value && typeof value === 'object' ? value : {}
  // A count is a non-negative integer; anything else (a negative, a fraction, a string Alma meant as
  // text) reads as zero rather than reaching the frame as a surprising number.
  return {
    todo: count(counts.todo),
    doing: count(counts.doing),
    review: count(counts.review),
    done: count(counts.done),
    needsYou: count(counts.needsYou)
  }
}

function mapBoard(item: any): AlmaBoard | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  const name = text(item.name).trim()
  if (!id || !name) return null
  return {
    id,
    name,
    parallel: count(item.parallel),
    // Only an explicit `true` turns follow mode on; a missing field is off.
    follow: item.follow === true,
    agent: boardText(item.agent),
    workspace: boardText(item.workspace),
    updatedAt: boardText(item.updatedAt),
    counts: mapBoardCounts(item.counts)
  }
}

// A board's own writes. `workspace` is a herdr workspace label, not an Alma project id; the panel
// ties a new board to the current project through `cwd` instead, so Alma opens or reuses a herdr
// workspace in that folder when a card starts. `parallel: 0` keeps a panel-created board from
// starting its To-do cards by itself.
const boardNameLimit = 200

function boardName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('看板名称必须是文本')
  const name = value.trim()
  if (!name) throw new Error('看板名称不能为空')
  if (name.length > boardNameLimit) throw new Error('看板名称太长了')
  return name
}

// A board write's failures get names the panel can show: a duplicate is Alma's `exists`, a board
// deleted elsewhere is a 404, and a bad setting is Alma's own 400.
function boardWriteFailure(error: unknown, name: string): never {
  if (!(error instanceof AlmaError)) throw error
  if (error.status === 404) throw new Error('看板不存在或已被删除')
  if (error.code === 'exists') throw new Error(`已有同名看板${name ? `「${name}」` : ''}`)
  if (error.status === 400) {
    const reason = error.message.trim()
    if (/a board needs a name/i.test(reason)) throw new Error('看板名称不能为空')
    if (/parallel/i.test(reason)) throw new Error('自动并发必须是 0 到 20 的整数')
    if (/agent/i.test(reason)) throw new Error('agent 只能是 claude、codex 或 pi')
    // A 400 whose body carried no text has no reason to quote back.
    throw new Error(reason && !/^Alma HTTP 400/.test(reason) ? reason : 'Alma 认为这个看板设置无效')
  }
  throw error
}

async function createAlmaBoard(base: string, input: { name?: unknown; cwd?: unknown }): Promise<AlmaBoard> {
  const name = boardName(input?.name)
  const cwd = optional(input?.cwd, '项目目录 ')?.trim()
  const body: { name: string; parallel: number; cwd?: string } = { name, parallel: 0 }
  if (cwd) body.cwd = cwd
  const result = await api<any>(base, '/api/boards', 'POST', json(body)).catch((error: unknown) => boardWriteFailure(error, name))
  const board = mapBoard(result?.board)
  if (!board) throw new Error('Alma 返回的看板无法读取')
  return board
}

// Only the name is sent. The response must name the board that was asked for: a stale request must
// never make the panel relabel a different row.
async function renameAlmaBoard(base: string, input: { boardId?: unknown; name?: unknown }): Promise<AlmaBoard> {
  const id = required(input?.boardId, '看板 ID ').trim()
  const name = boardName(input?.name)
  const result = await api<any>(base, `/api/boards/${encodeURIComponent(id)}`, 'PATCH', json({ name })).catch((error: unknown) => boardWriteFailure(error, name))
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法重命名这个看板')
  const board = mapBoard(result?.board)
  if (!board || board.id !== id) throw new Error('Alma 返回的看板无法读取')
  return board
}

// Deleting a board removes its cards and their attachment files. Alma does not close the herdr chats
// those cards started, so this write leaves running sessions alone.
async function removeAlmaBoard(base: string, boardId: unknown): Promise<AlmaBoardRemove> {
  const id = required(boardId, '看板 ID ').trim()
  const result = await api<any>(base, `/api/boards/${encodeURIComponent(id)}`, 'DELETE').catch((error: unknown) => boardWriteFailure(error, ''))
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法删除这个看板')
  if (result?.ok !== true) throw new Error('Alma 返回的删除结果无法读取')
  return { boardId: id }
}

async function getBoards(base: string): Promise<AlmaBoards> {
  const result = await api<any>(base, '/api/boards')
  if (!Array.isArray(result?.boards)) throw new Error('Alma 返回的看板列表无法读取')
  const boards = result.boards
    .map(mapBoard)
    .filter((board: AlmaBoard | null): board is AlmaBoard => board !== null)
    // By name, then id: a stable order the panel's focus keys rely on.
    .sort((a: AlmaBoard, b: AlmaBoard) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return { boards }
}

function mapBoardCardChat(value: any): AlmaBoardCardChat | null {
  if (!value || typeof value !== 'object') return null
  const paneId = text(value.paneId).trim()
  // Without a pane there is no chat to point at, so the card reads as having none.
  if (!paneId) return null
  return {
    paneId,
    agent: text(value.agent).trim(),
    status: text(value.status).trim() || 'unknown',
    title: boardText(value.title)
  }
}

function mapBoardCard(item: any): AlmaBoardCard | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  const title = text(item.title).trim()
  if (!id || !title) return null
  const column = text(item.column).trim()
  return {
    id,
    title,
    body: text(item.body),
    // Alma names four columns; anything else is drawn as the first so a card never disappears.
    column: boardColumnNames.has(column) ? column : 'todo',
    order: count(item.order),
    agent: boardText(item.agent),
    needsYou: item.needsYou === true,
    error: boardText(item.error),
    chat: mapBoardCardChat(item.chat)
  }
}

async function getBoardCards(base: string, boardId: string): Promise<AlmaBoardCard[]> {
  const id = required(boardId, '看板 ID ').trim()
  const result = await api<any>(base, `/api/boards/${encodeURIComponent(id)}`).catch((error: unknown) => {
    throw missing(error) ? new Error('看板不存在或已被删除') : error
  })
  if (!Array.isArray(result?.cards)) throw new Error('Alma 返回的看板卡片无法读取')
  return result.cards.map(mapBoardCard).filter((card: AlmaBoardCard | null): card is AlmaBoardCard => card !== null)
}

// A new card joins Alma's To do column; the panel does not pass a column, so nothing starts.
async function addBoardCard(base: string, input: { boardId?: unknown; title?: unknown; body?: unknown }): Promise<AlmaBoardCard> {
  const boardId = required(input?.boardId, '看板 ID ').trim()
  const title = required(input?.title, '卡片标题 ').trim()
  if (title.length > 200) throw new Error('卡片标题太长了')
  const body = typeof input?.body === 'string' ? input.body.trim() : ''
  if (body.length > 20000) throw new Error('卡片内容太长了')
  const result = await api<any>(base, `/api/boards/${encodeURIComponent(boardId)}/cards`, 'POST', json({
    title,
    body: body || undefined,
    column: 'todo'
  })).catch((error: unknown) => {
    throw missing(error) ? new Error('看板不存在或已被删除') : error
  })
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法添加这张卡片')
  const card = mapBoardCard(result?.card)
  if (!card) throw new Error('Alma 返回的看板卡片无法读取')
  return card
}

// Editing a card changes its title and body only. The body is trimmed and may be empty, which clears
// it; the title must stay non-empty. A request carries exactly the fields the person changed, and
// never a column, index, workspace, cwd, agent or attach field: PATCHing `column:"doing"` can start
// the card, so that stays the column picker's own separate write.
async function editBoardCard(base: string, input: { cardId?: unknown; title?: unknown; body?: unknown }): Promise<AlmaBoardCard> {
  const id = required(input?.cardId, '卡片 ID ').trim()
  const patch: { title?: string; body?: string } = {}
  if (input?.title !== undefined) {
    if (typeof input.title !== 'string') throw new Error('卡片标题必须是文本')
    const title = input.title.trim()
    if (!title) throw new Error('卡片标题不能为空')
    if (title.length > 200) throw new Error('卡片标题太长了')
    patch.title = title
  }
  if (input?.body !== undefined) {
    if (typeof input.body !== 'string') throw new Error('卡片内容必须是文本')
    const body = input.body.trim()
    if (body.length > 20000) throw new Error('卡片内容太长了')
    patch.body = body
  }
  if (patch.title === undefined && patch.body === undefined) throw new Error('没有要保存的更改')
  const result = await api<any>(base, `/api/boards/cards/${encodeURIComponent(id)}`, 'PATCH', json(patch)).catch((error: unknown) => {
    if (missing(error)) throw new Error('卡片不存在或已被删除')
    if (error instanceof AlmaError && error.status === 400) {
      throw new Error(/^Alma HTTP 400/.test(error.message) ? 'Alma 认为这个更改无效' : error.message)
    }
    throw error
  })
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法保存这张卡片')
  const card = mapBoardCard(result?.card)
  if (!card) throw new Error('Alma 返回的看板卡片无法读取')
  return card
}

// Moving a card only changes its column; its place inside the column stays Alma's own.
async function moveBoardCard(base: string, input: { cardId?: unknown; column?: unknown }): Promise<AlmaBoardCard> {
  const id = required(input?.cardId, '卡片 ID ').trim()
  const column = required(input?.column, '看板列 ').trim()
  if (!boardColumnNames.has(column)) throw new Error('看板列只能是 todo、doing、review 或 done')
  const result = await api<any>(base, `/api/boards/cards/${encodeURIComponent(id)}`, 'PATCH', json({ column })).catch((error: unknown) => {
    throw missing(error) ? new Error('卡片不存在或已被删除') : error
  })
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法移动这张卡片')
  const card = mapBoardCard(result?.card)
  if (!card) throw new Error('Alma 返回的看板卡片无法读取')
  return card
}

// Starting a card launches or continues its own herdr chat, so it spends that agent's quota. When
// the chat cannot start, Alma still answers with the card and puts the reason in `error`.
async function runBoardCard(base: string, cardId: unknown): Promise<AlmaBoardCardRun> {
  const id = required(cardId, '卡片 ID ').trim()
  const result = await api<any>(base, `/api/boards/cards/${encodeURIComponent(id)}/run`, 'POST', json({})).catch((error: unknown) => {
    throw missing(error) ? new Error('卡片不存在或已被删除') : error
  })
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法运行这张卡片')
  const card = mapBoardCard(result?.card)
  if (!card) throw new Error('Alma 返回的看板卡片无法读取')
  return { card, error: text(result.error).trim() || null }
}

// Sending more work hands the text to the card's own chat and puts the card back in progress. When
// the chat is gone Alma appends the text to the card and starts it instead, so this can spend that
// agent's quota; a start Alma could not do still answers with the card and puts the reason in `error`.
async function sendBoardCard(base: string, input: { cardId?: unknown; text?: unknown }): Promise<AlmaBoardCardSend> {
  const id = required(input?.cardId, '卡片 ID ').trim()
  const work = required(input?.text, '要发送的内容 ').trim()
  if (work.length > 20000) throw new Error('要发送的内容太长了')
  const result = await api<any>(base, `/api/boards/cards/${encodeURIComponent(id)}/send`, 'POST', json({ text: work })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法把任务交给这张卡片')
    throw missing(error) ? new Error('卡片不存在或已被删除') : error
  })
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法把任务交给这张卡片')
  const card = mapBoardCard(result?.card)
  if (!card) throw new Error('Alma 返回的看板卡片无法读取')
  return { card, error: text(result.error).trim() || null }
}

// Deleting a card removes it from its board; Alma keeps its chat open, so nothing is closed here.
async function removeBoardCard(base: string, cardId: unknown): Promise<AlmaBoardCardRemove> {
  const id = required(cardId, '卡片 ID ').trim()
  const result = await api<any>(base, `/api/boards/cards/${encodeURIComponent(id)}`, 'DELETE').catch((error: unknown) => {
    throw missing(error) ? new Error('卡片不存在或已被删除') : error
  })
  if (result?.error && typeof result.error === 'object') throw new Error(text(result.error.message).trim() || 'Alma 无法删除这张卡片')
  if (result?.ok !== true) throw new Error('Alma 返回的删除结果无法读取')
  return { cardId: id }
}

// Swarms are read except for one write: the person may post a message to the swarm's own board.
// Adding, ending or killing members, and changing a model, title, plan or channel route, still
// belong to Alma's own swarm surface. The worker maps the roster, herdr's availability and that one
// post, and builds no other mutating swarm route.
function mapSwarmCounts(value: any): AlmaSwarmCounts {
  const counts = value && typeof value === 'object' ? value : {}
  return {
    members: count(counts.members),
    workers: count(counts.workers),
    working: count(counts.working),
    waiting: count(counts.waiting),
    blocked: count(counts.blocked),
    starting: count(counts.starting),
    stopped: count(counts.stopped),
    done: count(counts.done)
  }
}

function mapSwarm(item: any): AlmaSwarm | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  if (!id) return null
  return {
    id,
    // A swarm Alma has not titled yet is still a real one; its id is the only stable label.
    title: text(item.title).trim() || id,
    done: item.done === true,
    updatedAt: boardText(item.updatedAt),
    counts: mapSwarmCounts(item.counts)
  }
}

// Herdr drives swarms and board cards; `online:false` is a normal answer (Herdr not started), so it
// must not turn into an error. The roster keeps Alma's own newest-first order.
async function getSwarms(base: string): Promise<AlmaSwarms> {
  const [listed, info, agents] = await Promise.all([
    api<any>(base, '/api/herdr/swarms'),
    api<any>(base, '/api/herdr/info').catch(() => null),
    api<any>(base, '/api/herdr/agents').catch(() => null)
  ])
  if (!Array.isArray(listed?.swarms)) throw new Error('Alma 返回的蜂群列表无法读取')
  return {
    online: info?.online === true,
    agents: stringList(agents?.installed).slice(0, 20),
    swarms: listed.swarms.map(mapSwarm).filter((swarm: AlmaSwarm | null): swarm is AlmaSwarm => swarm !== null)
  }
}

// A swarm detail is one read of the swarm's own id: the member roster and the newest board messages.
// Nothing here mutates the swarm; the id must be one Alma could have issued before it is echoed back.
const swarmIdPattern = /^[A-Za-z0-9_-]{1,200}$/
const swarmPostLimit = 50

function mapSwarmMember(item: any): AlmaSwarmMember | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const name = text(item.name).trim()
  if (!name) return null
  return {
    name,
    role: text(item.role).trim(),
    pane: text(item.pane).trim() || null,
    tab: text(item.tab).trim() || null,
    agent: text(item.agent).trim() || null,
    model: text(item.model).trim() || null,
    parent: text(item.parent).trim() || null,
    group: text(item.group).trim() || null,
    state: text(item.state).trim() || 'unknown',
    done: item.done === true,
    posts: count(item.posts),
    lastPostAt: boardText(item.lastPostAt),
    activity: text(item.activity).trim(),
    unread: count(item.unread),
    brief: text(item.brief).trim(),
    channels: stringList(item.channels).slice(0, 20),
    workdir: text(item.workdir).trim() || null,
    joinedAt: boardText(item.joinedAt)
  }
}

// A post without both an author and text is a bad row: a `@` with nothing behind it would make the
// board look like someone spoke when nobody did. `order` keeps Alma's sequence for sorting while
// rows without a usable `seq` stay where Alma put them.
function mapSwarmPost(item: any, index: number): { post: AlmaSwarmPost; order: number } | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const agent = text(item.agent).trim()
  const body = text(item.text).trim()
  if (!agent || !body) return null
  const rawSeq = Number(item.seq)
  const hasSeq = Number.isFinite(rawSeq) && rawSeq >= 0
  const seq = hasSeq ? Math.trunc(rawSeq) : index + 1
  return {
    order: hasSeq ? seq : index,
    post: {
      seq,
      agent,
      text: body,
      time: boardText(item.time),
      kind: text(item.kind).trim() || 'post',
      channel: text(item.channel).trim() || null,
      to: text(item.to).trim() || null
    }
  }
}

function mapSwarmDetail(value: any): AlmaSwarmDetail | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const id = text(value.id).trim()
  if (!id) return null
  const members = Array.isArray(value.members)
    ? value.members.map(mapSwarmMember).filter((member: AlmaSwarmMember | null): member is AlmaSwarmMember => member !== null)
    : []
  const rows: { post: AlmaSwarmPost; order: number }[] = Array.isArray(value.posts)
    ? value.posts.map(mapSwarmPost).filter((row: { post: AlmaSwarmPost; order: number } | null): row is { post: AlmaSwarmPost; order: number } => row !== null)
    : []
  // Alma's board sequence is the order the posts were made; the panel shows the newest 50 only.
  rows.sort((left, right) => left.order - right.order)
  const posts = rows.slice(-swarmPostLimit).map(row => row.post)
  return {
    id,
    // As in the roster, an untitled swarm is still real and its id is the only stable label.
    title: text(value.title).trim() || id,
    createdAt: boardText(value.createdAt),
    updatedAt: boardText(value.updatedAt),
    workspaceId: text(value.workspaceId).trim() || null,
    // The roster sends a boolean but the detail sends Alma's own `done` record (null until ended),
    // so any truthy value marks the swarm ended.
    done: !!value.done,
    counts: mapSwarmCounts(value.counts),
    stalls: count(value.stalls),
    members,
    posts,
    // A missing `total` still counts every row Alma sent, not just the 50 kept here.
    total: Math.max(count(value.total), rows.length),
    channels: stringList(value.channels).slice(0, 50)
  }
}

// `swarm:null` is Alma's deliberate answer that the id no longer names a swarm. An unreadable body
// and a 404 are different: the first is a contract failure, the second means the swarm is gone.
async function getSwarmDetail(base: string, swarmId: unknown): Promise<AlmaSwarmDetailResult> {
  const id = required(swarmId, '蜂群 ID ').trim()
  if (!swarmIdPattern.test(id)) throw new Error('蜂群 ID 格式无效')
  const result = await api<any>(base, `/api/herdr/swarm?id=${encodeURIComponent(id)}`).catch((error: unknown) => {
    if (missing(error)) throw new Error('蜂群不存在或已被结束')
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法读取蜂群详情')
    throw error
  })
  if (!result || typeof result !== 'object' || !('swarm' in result)) throw new Error('Alma 返回的蜂群详情无法读取')
  if (result.swarm === null) return { swarm: null }
  const swarm = mapSwarmDetail(result.swarm)
  if (!swarm) throw new Error('Alma 返回的蜂群详情无法读取')
  return { swarm }
}

// Posting is the one swarm write the panel offers: the text reaches the swarm's shared board as the
// person (`as:"you"`), and a `@member` in it is what wakes that member. Only the id, the text and an
// optional channel are sent; no add, kill, end, model, title, plan or channel route is built.
const swarmPostTextLimit = 4000
const swarmChannelLimit = 64

// `#ops`, `#Ops` and `ops` all name the same channel: the leading `#` is dropped here and Alma
// lowercases the name itself. A blank channel means the whole swarm, so it is simply left out.
function swarmChannel(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error('频道格式无效')
  if (!value.trim()) return undefined
  const channel = value.trim().replace(/^#+/, '').trim()
  if (!channel) throw new Error('频道格式无效')
  if (channel.length > swarmChannelLimit) throw new Error('频道太长了')
  return channel
}

function swarmPostFailure(error: unknown): never {
  if (error instanceof AlmaError) {
    const detail = error.message.trim().toLowerCase()
    if (error.status === 400) throw new Error('发言内容不能为空')
    if (error.status === 404 && /no[_-]?channel/.test(detail)) throw new Error('蜂群没有这个频道')
    if (error.status === 404) throw new Error('蜂群不存在或已被结束')
    if (error.status === 502) throw new Error('Herdr 离线，无法在蜂群发言')
  }
  throw error
}

async function postSwarmMessage(base: string, input: { swarmId?: unknown; text?: unknown; channel?: unknown }): Promise<AlmaSwarmPostResult> {
  const id = required(input?.swarmId, '蜂群 ID ').trim()
  if (!swarmIdPattern.test(id)) throw new Error('蜂群 ID 格式无效')
  // Only the edges are trimmed: the spacing inside a message is what the person wrote.
  const body = required(input?.text, '发言内容').trim()
  if (body.length > swarmPostTextLimit) throw new Error('发言内容太长了')
  const channel = swarmChannel(input?.channel)
  const payload: { as: string; id: string; text: string; channel?: string } = { as: 'you', id, text: body }
  if (channel) payload.channel = channel
  const result = await api<any>(base, '/api/herdr/swarm/post', 'POST', payload).catch(swarmPostFailure)
  const mapped = mapSwarmPost(result?.post, 0)
  if (!mapped) throw new Error('Alma 返回的蜂群发言无法读取')
  return { post: mapped.post }
}

// Herdr's workspaces hold the chats a person can hand work to. The list is read-only: `pane_id` is
// the chat's identity, `tab` its human name, and an empty agent is a shell or an exited agent.
function mapHerdrChat(item: any): AlmaHerdrChat | null {
  if (!item || typeof item !== 'object') return null
  const paneId = text(item.pane_id).trim()
  if (!paneId) return null
  const tab = text(item.tab).trim()
  const title = text(item.title).trim()
  const agent = text(item.agent).trim()
  return {
    paneId,
    tab: tab || title || paneId,
    agent: agent || null,
    status: text(item.status).trim() || 'unknown',
    title,
    cwd: text(item.cwd).trim() || null,
    followed: item.followed === true
  }
}

function mapHerdrWorkspace(item: any): AlmaHerdrWorkspace | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.workspace_id).trim()
  if (!id) return null
  const label = text(item.label).trim()
  const folder = text(item.folder).trim()
  return {
    id,
    label: label || folder || id,
    folder,
    chats: Array.isArray(item.chats)
      ? item.chats.map(mapHerdrChat).filter((chat: AlmaHerdrChat | null): chat is AlmaHerdrChat => chat !== null)
      : []
  }
}

async function getHerdrWorkspaces(base: string): Promise<AlmaHerdrWorkspaces> {
  const result = await api<any>(base, '/api/herdr/workspaces')
  if (!Array.isArray(result?.workspaces)) throw new Error('Alma 返回的终端工作区无法读取')
  return {
    workspaces: result.workspaces.map(mapHerdrWorkspace).filter((workspace: AlmaHerdrWorkspace | null): workspace is AlmaHerdrWorkspace => workspace !== null)
  }
}

// A sleeping pane is one Alma parked to save its quota. The panel only needs enough to name it and
// wake it: its session, its agent, where it ran and when it went to sleep. `agent_session`, `args`
// and `asleep` never cross the bridge.
const herdrSleepingMax = 50

function mapHerdrSleeping(item: any): AlmaHerdrSleeping | null {
  if (!item || typeof item !== 'object') return null
  const paneId = text(item.pane_id).trim()
  if (!paneId) return null
  return {
    paneId,
    agent: (text(item.agent).trim().toLowerCase() || 'shell').slice(0, 40),
    title: text(item.terminal_title).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120) || '终端',
    cwd: text(item.cwd).trim().slice(0, 400),
    sleptAt: stamp(item.slept_at)
  }
}

async function getHerdrSleeping(base: string): Promise<{ panes: AlmaHerdrSleeping[] }> {
  const result = await api<any>(base, '/api/herdr/sleeping')
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Alma 返回的休眠终端无法读取')
  const rows = Array.isArray(result.panes) ? result.panes : []
  return {
    panes: rows
      .map(mapHerdrSleeping)
      .filter((pane: AlmaHerdrSleeping | null): pane is AlmaHerdrSleeping => pane !== null)
      .slice(0, herdrSleepingMax)
  }
}

// Waking a pane resumes its agent, which spends that agent's quota: the panel asks twice and never
// retries. An unknown pane is a no-op in Alma (`{ok:true}`), so `ok:false` is the only refusal.
async function wakeHerdr(base: string, input: { paneId?: unknown }): Promise<{ woken: boolean }> {
  const pane = required(input?.paneId, '终端 ').trim()
  const result = await api<any>(base, '/api/herdr/wake', 'POST', json({ pane })).catch((error: unknown) => {
    // A `bad_request` (no pane) already carries Alma's own message; anything else that is not a
    // refusal is passed through as it came.
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法唤醒这个终端')
    throw error
  })
  return { woken: result?.ok !== false }
}

// Alma lets a herdr chat be followed only from its personal assistant's main thread, or from a
// personal run whose parent is that main thread. This reads exactly those conversations, so the
// panel never offers a thread Alma would refuse. A run whose thread is gone, or whose metadata no
// longer points at the main thread, is left out; the main thread itself is included even if its
// row cannot be read, because `/api/personal` only reports it after checking that it exists.
function threadMetadata(row: any): any {
  const value = row?.metadata
  if (typeof value === 'string') {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }
  return value && typeof value === 'object' ? value : null
}

async function getHerdrFollowTargets(base: string): Promise<AlmaHerdrFollowTargets> {
  const overview = await api<any>(base, '/api/personal').catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 503) throw new Error('Alma 的个人助手还没有就绪，暂时无法跟随终端会话')
    throw error
  })
  const mainId = text(overview?.threadId).trim()
  if (!mainId || !threadIdPattern.test(mainId)) return { threads: [] }

  // The runs list is a convenience, not a requirement: without it the main thread still follows.
  const listed = await api<any>(base, '/api/personal/runs?limit=20').catch(() => null)
  const runs = Array.isArray(listed?.runs) ? listed.runs : []
  const runTargets: { threadId: string; title: string }[] = []
  for (const run of runs) {
    const threadId = text(run?.threadId).trim()
    if (!threadId || threadId === mainId || !threadIdPattern.test(threadId) || runTargets.some(target => target.threadId === threadId)) continue
    runTargets.push({ threadId, title: text(run?.title).trim() })
  }

  const ids = [mainId, ...runTargets.map(target => target.threadId)]
  const rows = await api<any>(base, `/api/threads?ids=${encodeURIComponent(ids.join(','))}`).catch(() => null)
  const byId = new Map<string, any>()
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = text(row?.id).trim()
    if (id) byId.set(id, row)
  }
  const titleOf = (row: any) => text(row?.title).trim()
  const mainTitle = titleOf(byId.get(mainId)) || 'Alma 个人助手'
  const threads: AlmaHerdrFollowTarget[] = [{ threadId: mainId, title: mainTitle, kind: 'main' }]
  for (const target of runTargets) {
    const row = byId.get(target.threadId)
    // Eligibility mirrors Alma's `followerOf`: a personal-run thread is accepted only when its
    // parent is the main thread, with the main thread as the default parent.
    const personalRun = threadMetadata(row)?.personalRun
    if (!row || !personalRun || typeof personalRun !== 'object') continue
    const parent = text(personalRun.parentThreadId).trim() || mainId
    if (parent !== mainId) continue
    threads.push({
      threadId: target.threadId,
      title: titleOf(row) || target.title || '后台运行',
      kind: 'run'
    })
  }
  return { threads }
}

// Alma answers a follow refusal with a code the panel can explain better than its own English
// message. Anything else keeps Alma's message as-is.
function followRefusal(value: any): string | null {
  if (!value || typeof value !== 'object') return null
  const code = text(value.code).trim()
  if (code === 'missing_thread') return 'Alma 没有收到可跟随的会话，请重新选择一个 Alma 会话'
  if (code === 'not_followed') return '这个 Alma 会话不能跟随终端：只有个人助手的会话可以跟随'
  return text(value.message).trim() || 'Alma 没有跟随这个终端会话'
}

// Opening a chat (or handing the task to a free one in the workspace) is the one herdr write the
// panel makes. When a thread is offered, Alma also registers that conversation as the follower;
// without one it only starts the chat. Alma answers a busy or blocked pane with HTTP 200 and an
// `error` object, so that is checked here as well as the plain HTTP failures.
async function launchHerdrChat(base: string, input: { workspace?: unknown; text?: unknown; agent?: unknown; title?: unknown; threadId?: unknown }): Promise<AlmaHerdrLaunch> {
  const workspace = required(input?.workspace, '终端工作区 ').trim()
  const task = required(input?.text, '任务内容 ').trim()
  if (task.length > 20000) throw new Error('任务内容太长了')
  const agent = typeof input?.agent === 'string' && input.agent.trim() ? input.agent.trim() : undefined
  if (agent && !['claude', 'codex', 'pi'].includes(agent)) throw new Error('agent 只能是 claude、codex 或 pi')
  const title = typeof input?.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : undefined
  const threadId = typeof input?.threadId === 'string' ? input.threadId.trim() : ''
  if (threadId && !threadIdPattern.test(threadId)) throw new Error('Alma 会话 ID 无效')
  const result = await api<any>(base, '/api/herdr/task', 'POST', json({ workspace, agent, title, text: task, thread_id: threadId || undefined })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法启动终端会话')
    throw error
  })
  if (result?.error && typeof result.error === 'object') {
    throw new Error(text(result.error.message).trim() || 'Alma 无法启动这个终端会话')
  }
  const paneId = text(result?.result?.pane_id).trim()
  if (!paneId) throw new Error('Alma 没有返回新的终端会话')
  return {
    paneId,
    workspaceId: text(result.result.workspace_id).trim() || null,
    workspace: text(result.result.workspace).trim() || null,
    agent: text(result.result.agent).trim() || null,
    reused: result.result.reused === true,
    // Alma returns `notFollowed` even when no thread was offered; that is not a refusal, it is a
    // launch that never asked to follow, so only report it when this call offered a conversation.
    followed: threadId !== '' && result.followed === true,
    notFollowed: threadId ? followRefusal(result.notFollowed) : null
  }
}

// Handing a task to a chat that is already open. Alma refuses a chat that is mid-turn or waiting on
// the user; that refusal is its own HTTP 200 error object and its message is what the person needs.
async function sendHerdrTask(base: string, input: { paneId?: unknown; text?: unknown }): Promise<AlmaHerdrSend> {
  const pane = required(input?.paneId, '终端会话 ID ').trim()
  const task = required(input?.text, '任务内容 ').trim()
  if (task.length > 20000) throw new Error('任务内容太长了')
  const result = await api<any>(base, '/api/herdr/task', 'POST', json({ pane, text: task })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法把任务交给这个会话')
    throw error
  })
  if (result?.error && typeof result.error === 'object') {
    throw new Error(text(result.error.message).trim() || 'Alma 无法把任务交给这个会话')
  }
  return {
    paneId: text(result?.result?.pane_id).trim() || pane,
    workspaceId: text(result?.result?.workspace_id).trim() || null,
    workspace: text(result?.result?.workspace).trim() || null,
    agent: text(result?.result?.agent).trim() || null
  }
}

// The choice waiting on a chat's screen, as Alma reports it after an answer. An empty prompt is null.
function mapHerdrPrompt(value: any): AlmaHerdrAnswerPrompt | null {
  if (!value || typeof value !== 'object') return null
  const options: AlmaHerdrAnswerOption[] = (Array.isArray(value.options) ? value.options : [])
    .map((option: any): AlmaHerdrAnswerOption | null => {
      if (!option || typeof option !== 'object') return null
      const label = text(option.label).trim()
      if (!label) return null
      return {
        number: count(option.number),
        label,
        checked: option.checked === true ? true : option.checked === false ? false : null
      }
    })
    .filter((option: AlmaHerdrAnswerOption | null): option is AlmaHerdrAnswerOption => option !== null)
  const question = text(value.question).trim() || null
  if (!question && !options.length) return null
  return { question, options }
}

// Answering the choice on a chat's screen: an option number, some words, or just Enter. Alma parses
// the screen itself, so a stale screen comes back as its own refusal instead of a wrong keypress.
async function answerHerdrPrompt(base: string, input: { paneId?: unknown; option?: unknown; text?: unknown; submit?: unknown }): Promise<AlmaHerdrAnswer> {
  const pane = required(input?.paneId, '终端会话 ID ').trim()
  const submit = input?.submit === true
  const rawOption = input?.option
  let option: number | undefined
  if (rawOption !== undefined && rawOption !== null && !(typeof rawOption === 'string' && !rawOption.trim())) {
    const parsed = typeof rawOption === 'number' ? rawOption : Number(rawOption)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) throw new Error('选项编号看起来不对')
    option = parsed
  }
  const words = typeof input?.text === 'string' ? input.text.trim() : ''
  if (!submit && option === undefined && !words) throw new Error('先选一个选项编号，或直接提交')
  const result = await api<any>(base, '/api/herdr/answer', 'POST', json({
    pane,
    option,
    text: words || undefined,
    submit
  })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法回答这个会话')
    throw error
  })
  if (result?.error && typeof result.error === 'object') {
    throw new Error(text(result.error.message).trim() || 'Alma 无法回答这个选择')
  }
  return { chosen: text(result?.chosen).trim() || null, next: mapHerdrPrompt(result?.next) }
}

// Closing a chat ends whatever it is running. Alma also closes the workspace when it opened that
// workspace for this chat and no other chat is left there; `kept` says why it stayed otherwise.
async function closeHerdrChat(base: string, paneId: unknown): Promise<AlmaHerdrClose> {
  const pane = required(paneId, '终端会话 ID ').trim()
  const result = await api<any>(base, '/api/herdr/close', 'POST', json({ pane })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法关闭这个会话')
    throw error
  })
  if (result?.error && typeof result.error === 'object') {
    throw new Error(text(result.error.message).trim() || 'Alma 无法关闭这个会话')
  }
  return {
    paneId: pane,
    closedWorkspace: result?.closed_workspace === true,
    workspace: text(result?.workspace).trim() || null,
    kept: text(result?.kept).trim() || null
  }
}

// Following gives the chat to Alma's personal agent until the task it is told about is done, so it
// needs a pane, an Alma conversation that is allowed to follow, and what counts as done. Stopping
// takes the pane alone and never closes it; it sends neither a task nor a thread.
async function followHerdrChat(base: string, input: { paneId?: unknown; threadId?: unknown; task?: unknown; stop?: unknown }): Promise<AlmaHerdrFollow> {
  const pane = required(input?.paneId, '终端会话 ID ').trim()
  const stop = input?.stop === true
  const threadId = typeof input?.threadId === 'string' ? input.threadId.trim() : ''
  const task = typeof input?.task === 'string' ? input.task.trim() : ''
  if (!stop) {
    if (!task) throw new Error('先写下这个会话在做什么、什么算完成')
    if (task.length > 20000) throw new Error('跟随说明太长了')
    if (!threadId) throw new Error('先选择一个可跟随的 Alma 会话')
    if (!threadIdPattern.test(threadId)) throw new Error('Alma 会话 ID 无效')
  }
  const result = await api<any>(base, '/api/herdr/follow', 'POST', json({
    pane,
    ...(stop ? { stop: true } : { task, thread_id: threadId })
  })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法跟随这个会话')
    throw error
  })
  if (result?.error && typeof result.error === 'object') {
    const code = text(result.error.code).trim()
    if (code === 'missing_thread') throw new Error('Alma 没有收到可跟随的会话，请重新选择一个 Alma 会话')
    if (code === 'not_followed') throw new Error('这个 Alma 会话不能跟随终端：只有个人助手的会话可以跟随')
    throw new Error(text(result.error.message).trim() || (stop ? 'Alma 无法停止跟随这个会话' : 'Alma 无法跟随这个会话'))
  }
  if (result?.ok !== true) throw new Error('Alma 返回的跟随结果无法读取')
  return { paneId: pane, followed: result?.followed === true }
}

// A pane's visible screen comes from herdr's own RPC. Reading it never types into the terminal.
async function readHerdrPane(base: string, paneId: unknown): Promise<AlmaHerdrScreen> {
  const pane = required(paneId, '终端会话 ID ').trim()
  const result = await api<any>(base, '/api/herdr/rpc', 'POST', json({
    method: 'pane.read',
    params: { pane_id: pane, source: 'visible' }
  })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法读取终端屏幕')
    throw error
  })
  if (result?.error && typeof result.error === 'object') {
    throw new Error(text(result.error.message).trim() || 'Alma 无法读取这个终端会话')
  }
  if (!result?.result || typeof result.result !== 'object') throw new Error('Alma 返回的终端屏幕无法读取')
  return { paneId: pane, text: text(result.result.read?.text).slice(0, 20000) }
}

// The only keys this plugin may type into a terminal, in herdr's own lowercase names. The UI offers
// the navigation, editing and interrupt keys a person needs; nothing else can reach a pane.
const herdrKeyNames = new Set(['enter', 'esc', 'tab', 'up', 'down', 'left', 'right', 'space', 'backspace', 'ctrl+c'])

// Every herdr RPC answer is `{result}`, or `{error:{code,message}}` with HTTP 200. Sending keys and
// typing text answer `{result:{ok:true}}`; a body without it is not a success, even at HTTP 200.
async function herdrRpc(
  base: string,
  method: string,
  params: Record<string, unknown>,
  offline: string,
  refused: string,
  unreadable: string
): Promise<any> {
  const result = await api<any>(base, '/api/herdr/rpc', 'POST', json({ method, params })).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error(offline)
    throw error
  })
  if (result?.error && typeof result.error === 'object') {
    const code = text(result.error.code).trim()
    const message = text(result.error.message).trim()
    if (code === 'pane_not_found') throw new Error('终端会话不存在，请刷新后重试')
    if (code === 'bad_request') throw new Error(message || 'Alma 认为这个请求无效')
    throw new Error(message || refused)
  }
  if (result?.result?.ok !== true) throw new Error(unreadable)
  return result.result
}

// Type a fixed key (or up to four) into a pane. This reaches the real terminal, so the worker takes
// only the allow-listed names and never retries: a key that was refused is not replayed.
async function sendHerdrKeys(base: string, input: { paneId?: unknown; keys?: unknown }): Promise<AlmaHerdrKeys> {
  const pane = required(input?.paneId, '终端会话 ID ').trim()
  const raw = Array.isArray(input?.keys) ? input.keys : null
  if (!raw || !raw.length) throw new Error('先选择要发送的按键')
  if (raw.length > 4) throw new Error('一次最多发送 4 个按键')
  const keys: string[] = []
  for (const value of raw) {
    const key = typeof value === 'string' ? value.trim().toLowerCase() : ''
    if (!herdrKeyNames.has(key)) throw new Error(`不支持的按键：${typeof value === 'string' && value.trim() ? value.trim() : '（空）'}`)
    keys.push(key)
  }
  await herdrRpc(
    base, 'pane.send_keys', { pane_id: pane, keys },
    'Herdr 离线，无法发送按键', 'Alma 无法发送按键', 'Alma 返回的按键结果无法读取'
  )
  return { paneId: pane, keys }
}

// Run one short command in a bare shell: type the text, pause, then press Enter (the same pause
// Alma's own answer route uses). The roster read is the proof: only a pane with no agent may run,
// and a chat with an agent is sent work through the task composer instead.
async function runHerdrCommand(base: string, input: { paneId?: unknown; text?: unknown }): Promise<AlmaHerdrRun> {
  const pane = required(input?.paneId, '终端会话 ID ').trim()
  const command = required(input?.text, '命令 ').trim()
  if (command.length > 2000) throw new Error('命令太长了')
  const roster = await getHerdrWorkspaces(base).catch((error: unknown) => {
    if (error instanceof AlmaError && error.status === 502) throw new Error('Herdr 离线，无法确认这个终端会话')
    throw error
  })
  const chat = roster.workspaces.map(workspace => workspace.chats).flat().find(item => item.paneId === pane)
  if (!chat) throw new Error('终端会话不存在，请刷新后重试')
  if (chat.agent) throw new Error('这个终端正在运行 agent，不能用「运行命令」；请用「发送任务」')
  await herdrRpc(
    base, 'pane.send_text', { pane_id: pane, text: command },
    'Herdr 离线，无法在这台终端运行命令', 'Alma 无法在这个终端输入命令', 'Alma 返回的命令结果无法读取'
  )
  await new Promise(resolve => setTimeout(resolve, 150))
  await herdrRpc(
    base, 'pane.send_keys', { pane_id: pane, keys: ['enter'] },
    'Herdr 离线，无法在这台终端运行命令', 'Alma 无法在这个终端按下 Enter', 'Alma 返回的命令结果无法读取'
  )
  return { paneId: pane, text: command }
}

// Alma stores a memory's extra fields as one bag; the panel draws only the source, durability and
// tags, so everything else stays in the worker. Older rows may hold that bag as a JSON string.
function memoryMetadata(value: unknown): Record<string, any> {
  let parsed = value
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch { return {} }
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, any> : {}
}

function mapMemory(item: any): AlmaMemory | null {
  if (!item || typeof item !== 'object') return null
  const id = text(item.id).trim()
  const content = text(item.content).trim()
  if (!id || !content) return null
  const meta = memoryMetadata(item.metadata)
  const score = Number(item.score)
  return {
    id,
    content,
    source: typeof meta.source === 'string' && meta.source.trim() ? meta.source.trim() : null,
    durability: meta.durability === 'temporary' || meta.durability === 'permanent' ? meta.durability : null,
    tags: stringList(meta.tags).slice(0, 20),
    threadId: text(item.threadId).trim() || null,
    createdAt: text(item.createdAt).trim() || null,
    updatedAt: text(item.updatedAt).trim() || null,
    // A search answer carries a cosine score; a plain list has none.
    score: Number.isFinite(score) && score >= 0 ? score : null
  }
}

const memoryLimit = (value: unknown, fallback: number): number => {
  const limit = Math.trunc(Number(value))
  return Number.isFinite(limit) ? Math.min(50, Math.max(1, limit)) : fallback
}

// The plain list is Alma's own page: newest last in its store, so the panel asks for an offset and
// keeps Alma's order rather than re-sorting what it cannot see the whole of.
async function getMemories(base: string, limit?: unknown, offset?: unknown): Promise<AlmaMemories> {
  const page = memoryLimit(limit, 20)
  const start = Math.max(0, Math.trunc(Number(offset)) || 0)
  const result = await api<any>(base, `/api/memories?limit=${page}&offset=${start}`).catch((error: unknown) => {
    throw error instanceof AlmaError && error.status === 503
      ? new Error('Alma 的记忆服务还没有就绪')
      : error
  })
  if (!Array.isArray(result?.items)) throw new Error('Alma 返回的记忆列表无法读取')
  return {
    items: result.items.map(mapMemory).filter((memory: AlmaMemory | null): memory is AlmaMemory => memory !== null),
    total: count(result.total),
    limit: page,
    offset: start
  }
}

// Search is read-shaped but Alma counts the access in the memory's metadata, so the panel only runs
// it when the person asks (Enter), never while typing.
async function searchMemories(base: string, query: unknown, limit?: unknown): Promise<AlmaMemories> {
  const text = required(query, '搜索内容 ').trim()
  if (text.length > 500) throw new Error('搜索内容太长了')
  const page = memoryLimit(limit, 10)
  const result = await api<any>(base, '/api/memories/search', 'POST', json({ query: text, limit: page })).catch((error: unknown) => {
    if (!(error instanceof AlmaError)) throw error
    if (error.status === 503) throw new Error('Alma 的记忆服务还没有就绪')
    if (error.status === 400 && /embedding provider/i.test(error.message)) throw new Error('Alma 没有配置可用的嵌入模型，无法搜索记忆')
    throw error
  })
  if (!Array.isArray(result?.results)) throw new Error('Alma 返回的记忆搜索结果无法读取')
  const items = result.results.map(mapMemory).filter((memory: AlmaMemory | null): memory is AlmaMemory => memory !== null)
  return { items, total: items.length, limit: page, offset: 0 }
}

// Which embedding model Alma's memory search and writes use. A null model is a state the panel
// reports (`语义检索不可用`), not a failure; an unreadable answer is a failure.
async function getMemoryEmbedding(base: string): Promise<AlmaEmbeddingModel> {
  const result = await api<any>(base, '/api/memories/embedding-model').catch((error: unknown) => {
    if (!(error instanceof AlmaError)) throw error
    if (error.status === 503) throw new Error('Alma 的记忆服务还没有就绪')
    if (error.status === 404) throw new Error('这个 Alma 版本不支持读取嵌入模型状态')
    throw error
  })
  const model = result?.model
  if (model === null || model === undefined) return { model: null }
  if (typeof model !== 'string') throw new Error('Alma 返回的嵌入模型状态无法读取')
  const name = model.trim()
  return { model: name || null }
}

// Writes. Alma embeds a memory's content when it stores it, so both create and update need an
// embedding provider; without one Alma answers 400 and the panel says so instead of a raw error.
function memoryWriteError(error: unknown): never {
  if (!(error instanceof AlmaError)) throw error
  if (error.status === 503) throw new Error('Alma 的记忆服务还没有就绪')
  if (error.status === 404) throw new Error('记忆不存在或已被删除')
  if (error.status === 400 && /embedding provider/i.test(error.message)) throw new Error('Alma 没有配置可用的嵌入模型，无法写入记忆')
  throw error
}

// The panel sends tags as the text the person typed; Alma stores one list, deduplicated and without
// a leading `#`, because the row draws its own hash mark.
function memoryTags(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，\n]/) : []
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'string') continue
    const tag = item.trim().replace(/^#+/, '').slice(0, 40)
    if (tag) seen.add(tag)
    if (seen.size >= 20) break
  }
  return [...seen]
}

function memoryPayload(input: { content?: unknown; tags?: unknown; durability?: unknown }, created: boolean) {
  const content = typeof input?.content === 'string' ? input.content.trim() : ''
  if (!content) throw new Error('记忆内容不能为空')
  if (content.length > 4000) throw new Error('记忆内容太长了')
  const metadata: Record<string, unknown> = {
    durability: input?.durability === 'temporary' ? 'temporary' : 'permanent',
    tags: memoryTags(input?.tags)
  }
  // A manual write is stamped as such; an edit keeps whatever source Alma already recorded.
  if (created) metadata.source = 'manual'
  return { content, metadata }
}

function storedMemory(result: any): AlmaMemory {
  const memory = mapMemory(result)
  if (!memory) throw new Error('Alma 返回的记忆无法读取')
  return memory
}

async function createMemory(base: string, input: { content?: unknown; tags?: unknown; durability?: unknown }): Promise<AlmaMemory> {
  const body = memoryPayload(input || {}, true)
  const result = await api<any>(base, '/api/memories', 'POST', json(body)).catch(memoryWriteError)
  return storedMemory(result)
}

async function updateMemory(base: string, input: { id?: unknown; content?: unknown; tags?: unknown; durability?: unknown }): Promise<AlmaMemory> {
  const id = required(input?.id, '记忆 ID ').trim()
  const body = memoryPayload(input || {}, false)
  const result = await api<any>(base, `/api/memories/${encodeURIComponent(id)}`, 'PUT', json(body)).catch(memoryWriteError)
  return storedMemory(result)
}

async function deleteMemory(base: string, id: unknown): Promise<{ deleted: boolean }> {
  const memoryId = required(id, '记忆 ID ').trim()
  await api(base, `/api/memories/${encodeURIComponent(memoryId)}`, 'DELETE').catch(memoryWriteError)
  return { deleted: true }
}

// `alma project create <name> [--path <dir>]` of the CLI, over the API: the same default folder,
// so a project made here is indistinguishable from one made in a terminal.
function projectPath(name: string, given?: string): string {
  const expand = (value: string) => value.replace(/^~(?=$|\/)/, homedir())
  if (given) {
    const target = expand(given.trim())
    return isAbsolute(target) ? target : join(homedir(), 'AlmaProjects', target)
  }
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
  return join(homedir(), 'AlmaProjects', slug)
}

// Thread ids are Alma's own (`[A-Za-z0-9_-]`); nothing else may reach the opener.
const threadIdPattern = /^[A-Za-z0-9_-]{1,128}$/

// What a local file goes as: Alma decides from the MIME type whether a part is an image (kept as a
// file part the model can see) or a document (turned into a path note the model reads). The extension
// is the only hint the worker has, so this is the list Alma's own picker accepts.
const mimeTypes: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.heic': 'image/heic', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
  '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.log': 'text/plain', '.xml': 'application/xml',
  '.yaml': 'application/yaml', '.yml': 'application/yaml', '.toml': 'application/toml', '.ini': 'text/plain',
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.jsx': 'text/javascript',
  '.ts': 'application/typescript', '.tsx': 'application/typescript', '.py': 'text/x-python', '.rb': 'text/x-ruby',
  '.go': 'text/x-go', '.rs': 'text/x-rust', '.java': 'text/x-java', '.c': 'text/x-c', '.cc': 'text/x-c++',
  '.cpp': 'text/x-c++', '.h': 'text/x-c', '.hpp': 'text/x-c++', '.sh': 'application/x-sh', '.zsh': 'application/x-sh',
  '.sql': 'application/sql', '.tex': 'text/x-tex', '.bib': 'text/x-bibtex', '.rtf': 'application/rtf',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.ipynb': 'application/json'
}
const mimeOf = (name: string) => mimeTypes[extname(name).toLowerCase()] || 'application/octet-stream'

// The composer sends paths, not bytes, so this is where the trust boundary is: only an absolute path
// (or one starting `~`) to a regular file of a sane size is attached, and the file's own name — never
// a directory listing — is what comes back.
const attachmentLimit = 50 * 1024 * 1024
const expandPath = (value: string) => value.replace(/^~(?=$|\/)/, homedir())

async function inspectAttachment(path: string): Promise<AlmaAttachment> {
  const target = expandPath(path.trim())
  if (!isAbsolute(target)) throw new Error('请使用绝对路径或 ~ 开头的路径')
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(target)
  } catch {
    throw new Error('文件不存在或无法读取')
  }
  if (!info.isFile()) throw new Error('不是普通文件')
  if (info.size === 0) throw new Error('文件是空的')
  if (info.size > attachmentLimit) throw new Error('文件超过 50 MB')
  const mediaType = mimeOf(target)
  return { path: target, name: basename(target), mediaType, kind: mediaType.startsWith('image/') ? 'image' : 'file', size: info.size }
}

// The bytes of one gallery-cache image, for the transcript. The frame's CSP draws only `data:` images
// and the bridge caps a reply near 1 MiB, so a larger file is reported as missing rather than sent.
const imageLimit = 600 * 1024

async function galleryImage(base: string, image: string): Promise<{ dataUrl: string | null }> {
  const path = galleryPath(image)
  if (!path) throw new Error('图片地址无效')
  const response = await fetch(base + path, { signal: AbortSignal.timeout(8500) }).catch(() => null)
  if (!response?.ok) return { dataUrl: null }
  const type = (response.headers.get('content-type') || '').split(';')[0].trim()
  if (!type.startsWith('image/')) return { dataUrl: null }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > imageLimit) return { dataUrl: null }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > imageLimit) return { dataUrl: null }
  return { dataUrl: `data:${type};base64,${bytes.toString('base64')}` }
}

// One uploaded attachment, as the turn needs it: images keep their gallery URL (Alma inlines it for the
// model), every other file is passed as the path Alma cached it at, which is how its own window sends
// one and how its path-note prompt reaches the model.
async function uploadAttachment(base: string, attachment: AlmaAttachment): Promise<{ type: 'file'; mediaType: string; url: string; filename: string } | { type: 'text'; text: string }> {
  let bytes: Buffer
  try {
    bytes = await readFile(attachment.path)
  } catch {
    throw new Error(`无法读取附件 ${attachment.name}`)
  }
  if (attachment.kind === 'image') {
    const result = await upload<{ url?: unknown }>(base, '/api/attachments/image', bytes, {
      'Content-Type': attachment.mediaType === 'image/svg+xml' ? 'image/png' : attachment.mediaType
    })
    if (typeof result?.url !== 'string' || !result.url) throw new Error(`Alma 未返回图片地址（${attachment.name}）`)
    return { type: 'file', mediaType: attachment.mediaType, url: result.url, filename: attachment.name }
  }
  const result = await upload<{ filePath?: unknown }>(base, '/api/attachments/file', bytes, {
    'Content-Type': attachment.mediaType, 'X-Alma-Filename': encodeURIComponent(attachment.name)
  })
  if (typeof result?.filePath !== 'string' || !result.filePath) throw new Error(`Alma 未返回文件路径（${attachment.name}）`)
  return { type: 'text', text: result.filePath }
}

// `alma://thread/<id>` opens a thread in the Alma desktop app; `alma thread switch` only re-points bot
// channels. The frame never navigates to the protocol: the trusted worker opens it on the user's click,
// with the URL as the single argument. Only macOS registers the scheme, so elsewhere it is refused.
function openInAlma(id: string): Promise<void> {
  if (platform() !== 'darwin') return Promise.reject(new Error('在 Alma 桌面应用中打开仅支持 macOS'))
  if (!threadIdPattern.test(id)) return Promise.reject(new Error('会话 ID 无效'))
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/open', [`alma://thread/${id}`], { timeout: 8000 }, error => {
      if (error) reject(new Error(`无法在 Alma 中打开：${errorText(error)}`))
      else resolve()
    })
  })
}

// The plugin's own project-level approval rules.
//
// Alma's official `allow_always` grant is stored per thread and exact command/tool
// (`bash:thread:<id>:command:<text>` in its runtime), so it cannot express "every thread in this
// project". These rules are the plugin's policy instead, and deliberately narrower than Alma's:
//
//  * a rule belongs to one *service* (the normalized Alma address a person configured) and one
//    project on that service. The same `workspaceId` on another service never inherits it, and a
//    rule store written before service attribution existed is ignored rather than enabled;
//  * the catalog is a closed set of fixed, read-only commands whose operand is the project's
//    absolute path, taken from Alma's own workspace row and safely quoted. The approval payload has
//    no trustworthy working directory, so the command itself pins the directory: `/bin/ls -la
//    '<path>'` and `/bin/pwd && /bin/ls -la '<path>'`. Nothing that depends on cwd, no glob, no
//    arbitrary prefix/suffix, no script, no write and no network command is offered;
//  * the request is re-read from Alma's own pending list and matched by exact string equality on
//    `metadata.command`, never a prefix, regex or shell parse. The frame is only a hint;
//  * the request must come from a local turn (`metadata.source` absent, or `thread-send`, which is
//    how Alma's own `alma thread send` / `alma thread spawn` starts work in another project
//    thread), carry `type: 'warning'`, an explicit `riskLevel: 'medium'` and
//    `mightModifyFiles: false` — the classification Alma's real analysis branch produces for these
//    absolute-path reads when no tool model is configured. A missing or different risk, an
//    external/channel/cron/dispatch/routed origin, or a write-classified command stays manual;
//  * the project is Alma's `workspaceId` for the request's thread, read fresh from Alma, and the
//    project's current `path` must still equal the path the rule was created for. Moving or
//    changing the directory therefore invalidates the old rule;
//  * a match posts `allow_once` for that one request. It never posts `allow_always`, never writes
//    an Alma grant, and never changes Alma's settings;
//  * the project's switch defaults to off, and every request without a provable service, thread,
//    project, local origin, risk or bash source is left to manual approval. Alma auto-approves
//    in-session subagents itself, so they never reach this path;
//  * the switch has two scopes. `rules` (the default) also requires the exact text to be one of the
//    stored rules. `readonly` additionally answers any request that passed every gate above even
//    when its text was never saved — Alma's own medium/non-write classification is the evidence, not
//    a text match. Turning it on needs an explicit second confirmation; turning it off is immediate;
//  * every automatic approval leaves a bounded receipt (time, one-line truncated command, operation)
//    under the project so the person can see afterwards what was answered without being shown. The
//    full request message is never stored.
type ApprovalOperationSpec = {
  id: string
  label: string
  description: string
  // The path arrives already shell-quoted.
  render: (quotedPath: string) => string
}
const approvalOperationSpecs: ApprovalOperationSpec[] = [
  {
    id: 'project-ls',
    label: '列出项目根目录',
    description: '用固定的 /bin/ls -la 列出项目根目录；操作数是 Alma 项目已验证的绝对路径，不依赖当前工作目录，也不读取项目外的文件。',
    render: quotedPath => `/bin/ls -la ${quotedPath}`
  },
  {
    id: 'project-pwd-ls',
    label: '确认目录并列出项目根目录',
    description: '先由 /bin/pwd 打印实际工作目录，再用固定的 /bin/ls -la 列出项目根目录；两段都只读，项目路径是绝对路径。',
    render: quotedPath => `/bin/pwd && /bin/ls -la ${quotedPath}`
  }
]
const approvalOperationById = new Map(approvalOperationSpecs.map(operation => [operation.id, operation]))
// v3 stores the project path with each rule. v2 stored context-free commands (`pwd`) and cannot say
// which directory a rule was for, so it is deliberately ignored rather than migrated; v1 is likewise
// ignored because it had no service attribution.
const approvalRuleStorageKey = 'alma.approval.rules.v3'
const approvalRuleIdPattern = /^rule-[A-Za-z0-9-]{1,80}$/
const approvalWorkspaceIdPattern = /^[A-Za-z0-9_-]{1,128}$/
const reservedObjectKeys = new Set(['__proto__', 'constructor', 'prototype'])
// The store is keyed by id; a reserved object key would replace a prototype instead of adding a row.
const isApprovalWorkspaceId = (id: string) => approvalWorkspaceIdPattern.test(id) && !reservedObjectKeys.has(id)
// The catalog stays at two operations; remembered commands are a separate, person-created set. Both
// live in one project row, and each has its own cap so a long command list cannot crowd the catalog.
const approvalOperationLimit = approvalOperationSpecs.length
const approvalCommandLimit = 50
// Receipts for automatic approvals are bounded both in count and in command length: the panel only
// needs enough to recognize what was answered, and a long or multi-line command must not turn the
// store into a transcript. The full message/title is never kept.
const approvalAutoLogLimit = 20
const approvalAutoCommandMaxLength = 160
const approvalAutoOperationPattern = /^[A-Za-z0-9-]{1,40}$/
function approvalAutoCommand(command: string): string {
  // One line, no control characters, bounded length. The original text stays untouched in the live
  // request; only this display receipt is flattened.
  const flat = command.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (!flat) return ''
  return flat.length > approvalAutoCommandMaxLength ? `${flat.slice(0, approvalAutoCommandMaxLength - 1)}…` : flat
}
// A remembered command is one real pending bash request saved verbatim. It must be a single visible
// line: empty text, any C0 control character (newline, carriage return, tab included) or more than
// 2000 characters is refused rather than trimmed or normalized. Matching stays byte-for-byte.
const approvalCommandMaxLength = 2000
const approvalCommandPattern = /^[^\u0000-\u001f\u007f]+$/
function normalizeApprovalCommand(value: unknown): string | null {
  const raw = text(value)
  // Whitespace-only is empty for this purpose; any surrounding spaces on a real command stay as they
  // are, because matching is byte-for-byte.
  if (!raw.trim() || raw.length > approvalCommandMaxLength || !approvalCommandPattern.test(raw)) return null
  return raw
}
// The catalog is POSIX shell. On Windows the operand quoting below would be wrong, so the feature is
// not offered there rather than offering a command that cannot be made safe.
const approvalShellSupported = platform() !== 'win32'

// Alma's path is used as an operand, so it must be absolute, canonical, bounded and free of control
// characters. A trailing slash is accepted and normalized; `..`, `.` segments, repeated separators or
// a relative path are not, so a stored path cannot silently name another directory.
const approvalPathPattern = /^\/[^\u0000-\u001f\u007f]*$/
function normalizeApprovalPath(value: unknown): string | null {
  // Do not trim: a leading or trailing space is part of a directory name. A trailing newline or any
  // other control character is rejected by the pattern instead of being silently removed.
  const raw = text(value)
  if (!raw || raw.length > 4096 || !approvalPathPattern.test(raw) || !isAbsolute(raw)) return null
  const normalized = resolve(raw)
  if (normalized === '/' || normalized === '') return null
  if (raw.replace(/\/+$/, '') !== normalized) return null
  return normalized
}
// POSIX single-quote quoting: `'` becomes `'\''`. The result is one shell word for any path,
// including spaces, quotes, `$`, `!`, `;`, `&` and backticks, and it is also what the exact command
// match compares against.
function quoteApprovalPath(path: string): string {
  return `'${path.replace(/'/g, "'\\''")}'`
}
function publicApprovalOperation(operation: ApprovalOperationSpec, path: string): AlmaApprovalOperation {
  return { id: operation.id, label: operation.label, command: operation.render(quoteApprovalPath(path)), description: operation.description, needsCwd: false }
}

// An operation rule is the fixed catalog command for a project path. A command rule is one exact
// bash command the person chose to remember from a real pending request. Both keep the project path
// they were created for; the command rule carries it for display only and matches on the text alone.
type StoredApprovalOperationRule = { kind: 'operation'; id: string; operation: string; path: string; createdAt: number }
type StoredApprovalCommandRule = { kind: 'command'; id: string; command: string; path: string; createdAt: number }
type StoredApprovalRule = StoredApprovalOperationRule | StoredApprovalCommandRule
// A display-only receipt for one automatic approval. `command` is already flattened and truncated by
// `approvalAutoCommand`; nothing else from the request is kept.
type StoredApprovalAutoRecord = { at: number; operation: string; command: string }
// `rules` covers only `rules`; `readonly` also covers any request that passes the safety gates.
type StoredApprovalScope = 'rules' | 'readonly'
type StoredApprovalProject = {
  enabled: boolean
  scope: StoredApprovalScope
  rules: StoredApprovalRule[]
  autoCount: number
  recentAuto: StoredApprovalAutoRecord[]
  updatedAt: number | null
}
type StoredApprovalService = { projects: Record<string, StoredApprovalProject> }
type StoredApprovalPolicy = { version: 3; services: Record<string, StoredApprovalService> }

const emptyApprovalPolicy = (): StoredApprovalPolicy => ({ version: 3, services: {} })

// The identity of one Alma service: lowercased scheme and host, a non-default port, and a path
// prefix when the base URL has one. Two spellings of the same address (`http://host:23001` and
// `http://host:23001/`) name one service; a different host, port or prefix never does.
function serviceKey(base: string): string {
  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new Error(`Alma API 地址无效：${base || '（空）'}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Alma API 地址无效：${base || '（空）'}`)
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
}

function isServiceKey(value: string): boolean {
  try {
    return serviceKey(value) === value
  } catch {
    return false
  }
}

// Keeps the dedupe sets from growing for the life of a long-running worker.
function rememberBounded<T>(set: Set<T>, value: T, limit = 500): void {
  set.add(value)
  if (set.size <= limit) return
  const first = set.values().next().value
  if (first !== undefined) set.delete(first)
}

// The store is a local file a person can edit, so it is data, not policy: an operation rule keeps
// only a known operation id, a command rule keeps only a bounded single-line command, and every rule
// keeps a canonical absolute path. Catalog commands are always derived from the catalog above, never
// read from storage. A rule whose path is missing or malformed is dropped, not repaired from the
// current project, because that would silently move the rule to a different directory. Command rules
// with the same exact text are collapsed to one row.
function readApprovalPolicy(raw: unknown): StoredApprovalPolicy {
  const policy = emptyApprovalPolicy()
  if (!raw || typeof raw !== 'object') return policy
  const value = raw as { version?: unknown; services?: unknown }
  if (value.version !== 3 || !value.services || typeof value.services !== 'object' || Array.isArray(value.services)) return policy
  for (const [service, entry] of Object.entries(value.services as Record<string, unknown>)) {
    if (!isServiceKey(service) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const projectsValue = (entry as { projects?: unknown }).projects
    if (!projectsValue || typeof projectsValue !== 'object' || Array.isArray(projectsValue)) continue
    const projects: Record<string, StoredApprovalProject> = {}
    for (const [workspaceId, projectEntry] of Object.entries(projectsValue as Record<string, unknown>)) {
      if (!isApprovalWorkspaceId(workspaceId) || !projectEntry || typeof projectEntry !== 'object' || Array.isArray(projectEntry)) continue
      const project = projectEntry as { enabled?: unknown; scope?: unknown; rules?: unknown; autoCount?: unknown; recentAuto?: unknown; updatedAt?: unknown }
      const rules: StoredApprovalRule[] = []
      const seenOperations = new Set<string>()
      const seenCommands = new Set<string>()
      for (const item of Array.isArray(project.rules) ? project.rules : []) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const row = item as { kind?: unknown; id?: unknown; operation?: unknown; command?: unknown; path?: unknown; createdAt?: unknown }
        const id = text(row.id).trim()
        const path = normalizeApprovalPath(row.path)
        if (!approvalRuleIdPattern.test(id) || !path) continue
        const createdAt = Number(row.createdAt)
        const at = Number.isFinite(createdAt) && createdAt > 0 ? Math.trunc(createdAt) : 0
        // Rows written before command rules existed have no `kind` and only an operation.
        if (text(row.kind).trim() === 'command') {
          const command = normalizeApprovalCommand(row.command)
          if (!command || seenCommands.has(command) || seenCommands.size >= approvalCommandLimit) continue
          seenCommands.add(command)
          rules.push({ kind: 'command', id, command, path, createdAt: at })
          continue
        }
        const operation = text(row.operation).trim()
        if (!approvalOperationById.has(operation) || seenOperations.has(operation) || seenOperations.size >= approvalOperationLimit) continue
        seenOperations.add(operation)
        rules.push({ kind: 'operation', id, operation, path, createdAt: at })
      }
      const updatedAt = Number(project.updatedAt)
      // Receipts are data too: drop a malformed row instead of trusting it, keep at most the log
      // limit, and re-flatten each command so an edited store cannot inject control characters or an
      // unbounded string into the panel.
      const recentAuto: StoredApprovalAutoRecord[] = []
      for (const item of Array.isArray(project.recentAuto) ? project.recentAuto : []) {
        if (recentAuto.length >= approvalAutoLogLimit) break
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const row = item as { at?: unknown; operation?: unknown; command?: unknown }
        const at = Number(row.at)
        const operation = text(row.operation).trim()
        const command = approvalAutoCommand(text(row.command))
        if (!Number.isFinite(at) || at <= 0 || !approvalAutoOperationPattern.test(operation) || !command) continue
        recentAuto.push({ at: Math.trunc(at), operation, command })
      }
      const autoCount = Number(project.autoCount)
      projects[workspaceId] = {
        enabled: project.enabled === true,
        // A store written before the scope existed is `rules`, never silently broadened.
        scope: project.scope === 'readonly' ? 'readonly' : 'rules',
        rules,
        autoCount: Number.isFinite(autoCount) && autoCount > 0 ? Math.min(Math.trunc(autoCount), 1_000_000_000) : 0,
        recentAuto,
        updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.trunc(updatedAt) : null
      }
    }
    policy.services[service] = { projects }
  }
  return policy
}

async function loadApprovalPolicy(orca: OrcaWorkerApi): Promise<StoredApprovalPolicy> {
  const raw = await orca.storage.get(approvalRuleStorageKey).catch(() => null)
  return readApprovalPolicy(raw)
}

async function saveApprovalPolicy(orca: OrcaWorkerApi, policy: StoredApprovalPolicy): Promise<void> {
  await orca.storage.set(approvalRuleStorageKey, json(policy))
}

// Writes are serialized: two panels editing the same project must not lose each other's rule.
let approvalPolicyWrite: Promise<unknown> = Promise.resolve()
function updateApprovalPolicy<T>(orca: OrcaWorkerApi, change: (policy: StoredApprovalPolicy) => T | Promise<T>): Promise<T> {
  const run = approvalPolicyWrite.then(async () => {
    const policy = await loadApprovalPolicy(orca)
    const result = await change(policy)
    await saveApprovalPolicy(orca, policy)
    return result
  })
  approvalPolicyWrite = run.catch(() => {})
  return run
}

function approvalProject(policy: StoredApprovalPolicy, service: string, workspaceId: string): StoredApprovalProject {
  const row = policy.services[service] || { projects: {} }
  policy.services[service] = row
  const project = row.projects[workspaceId] || { enabled: false, scope: 'rules', rules: [], autoCount: 0, recentAuto: [], updatedAt: null }
  row.projects[workspaceId] = project
  return project
}

function newApprovalRuleId(policy: StoredApprovalPolicy, service: string, workspaceId: string): string {
  const used = new Set((policy.services[service]?.projects[workspaceId]?.rules || []).map(rule => rule.id))
  for (let attempt = 0; attempt < 20; attempt++) {
    const id = `rule-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    if (approvalRuleIdPattern.test(id) && !used.has(id)) return id
  }
  throw new Error('无法生成规则 ID')
}

function publicApprovalRules(service: string, workspace: { id: string; name: string; path: string }, policy: StoredApprovalPolicy): AlmaApprovalRules {
  const project = policy.services[service]?.projects[workspace.id]
  const rules: AlmaApprovalRule[] = []
  for (const rule of project?.rules || []) {
    if (rule.kind === 'command') {
      rules.push({
        id: rule.id,
        kind: 'command',
        operation: null,
        label: '记住的命令',
        // The stored text is shown verbatim. The path is the one Alma reported when remembering; it is
        // informational and deliberately does not participate in matching.
        command: rule.command,
        path: rule.path,
        pathMatches: rule.path === workspace.path,
        createdAt: rule.createdAt
      })
      continue
    }
    const operation = approvalOperationById.get(rule.operation)
    if (!operation) continue
    rules.push({
      id: rule.id,
      kind: 'operation',
      operation: operation.id,
      label: operation.label,
      command: operation.render(quoteApprovalPath(rule.path)),
      path: rule.path,
      // The rule keeps the path it was created for. When Alma reports a different path the rule no
      // longer authorizes anything and the panel says so; re-adding the operation refreshes the path.
      pathMatches: rule.path === workspace.path,
      createdAt: rule.createdAt
    })
  }
  return {
    service,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspacePath: workspace.path,
    enabled: project?.enabled === true,
    scope: project?.scope === 'readonly' ? 'readonly' : 'rules',
    autoCount: project?.autoCount ?? 0,
    // Newest first, already bounded and flattened when read from storage.
    recentAuto: (project?.recentAuto || []).map(record => ({ ...record })),
    rules,
    operations: approvalOperationSpecs.map(operation => publicApprovalOperation(operation, workspace.path)),
    updatedAt: project?.updatedAt ?? null
  }
}

// Every rule write proves the project with Alma itself, so a stale or invented id cannot seed a rule.
// The absolute path comes from Alma's workspace row, not from the panel, and it must be canonical and
// usable as one shell operand.
async function approvalWorkspace(base: string, workspaceId: string): Promise<{ id: string; name: string; path: string }> {
  if (!approvalShellSupported) throw new Error('当前系统不支持固定 POSIX 命令规则')
  const id = required(workspaceId, '项目 ').trim()
  if (!isApprovalWorkspaceId(id)) throw new Error('项目 ID 无效')
  const workspace = await api<any>(base, `/api/workspaces/${encodeURIComponent(id)}`).catch((error: unknown) => {
    throw missing(error) ? new Error('项目不存在或已被删除') : error
  })
  if (!workspace || typeof workspace !== 'object' || text(workspace.id).trim() !== id) throw new Error('项目不存在或已被删除')
  const path = normalizeApprovalPath(workspace.path)
  if (!path) throw new Error('项目没有可验证的绝对路径，不能使用固定路径规则')
  return { id, name: text(workspace.name).trim() || path || id, path }
}

// A rule write names the service it was loaded from. If the setting moved to another Alma between
// the read and the write, the write is refused instead of applying the old rules to the new service.
function claimedService(value: unknown, base: string): string {
  const current = serviceKey(base)
  const raw = optional(value, '服务地址')
  if (!raw) return current
  let claimed: string
  try {
    claimed = serviceKey(raw)
  } catch {
    throw new Error('服务地址无效')
  }
  if (claimed !== current) throw new Error('Alma 服务地址已更改，请重新打开项目后再修改规则')
  return current
}

// Alma records `metadata.source` only when a turn has a declared origin (channel, cron, dispatch,
// routed, steering, …), so an absent origin is the local interactive case. `thread-send` is the
// origin Alma's own `alma thread send` / `alma thread spawn` gives work started in another project
// thread — the local development case this feature is for. Any other present value is self-declared
// and is not trusted here, even one that sounds local.
const localApprovalSources = new Set(['', 'thread-send'])
// These commands are absolute-path reads. In this environment Alma's real analysis branch (no
// configured tool model) returns exactly `needsPermission: true`, `riskLevel: 'medium'` and
// `mightModifyFiles: false` for them; that is the classification a rule may cover. `safe`/`low` are
// not accepted because Alma would not have asked for them, and `high`/unknown/write is never covered.
const approvalRiskLevel = 'medium'

type ApprovalCandidate = { requestId: string; threadId: string; command: string }

// The only requests this feature may consider. Everything else is left to Alma's manual approval.
// The command is only shape-checked here; matchApprovalRule renders the project's catalog command
// from the verified path and requires exact equality.
function approvalCandidate(request: any): ApprovalCandidate | null {
  if (!request || typeof request !== 'object') return null
  if (text(request.source).trim().toLowerCase() !== 'bash') return null
  // `type`, the risk and the non-write flag are required: a missing value is not evidence of a
  // read-only request.
  if (request.type !== 'warning') return null
  if (text(request.metadata?.riskLevel).trim().toLowerCase() !== approvalRiskLevel) return null
  if (request.metadata?.mightModifyFiles !== false) return null
  const origin = text(request.metadata?.source).trim().toLowerCase()
  if (!localApprovalSources.has(origin)) return null
  const requestId = text(request.requestId).trim()
  const threadId = text(request.threadId).trim()
  // No trimming or normalization on the command: only an exact rendered catalog command may match.
  const command = text(request.metadata?.command)
  if (!approvalIdPattern.test(requestId) || !threadIdPattern.test(threadId) || !command || command.length > 4096) return null
  return { requestId, threadId, command }
}

// The frame is a hint; this is Alma's authoritative pending list. A request that is not waiting
// there cannot be answered, so a forged or stale `show` frame has no effect.
async function authoritativeApproval(base: string, requestId: string): Promise<any | null> {
  const rows = await api<unknown>(base, '/api/handoff/tool-approvals').catch(() => null)
  if (!Array.isArray(rows)) return null
  return rows.find((row: any) => text(row?.requestId).trim() === requestId) ?? null
}

// The thread is read fresh from Alma. A missing thread, a thread without a workspace, or a cron
// thread proves nothing and yields no match.
async function approvalThread(base: string, threadId: string): Promise<any | null> {
  const rows = await api<unknown>(base, `/api/threads?ids=${encodeURIComponent(threadId)}`).catch(() => null)
  if (!Array.isArray(rows)) return null
  const row = rows.find((item: any) => text(item?.id).trim() === threadId)
  if (!row || row.metadata?.isCron === true) return null
  return row
}

type ApprovalMatch = {
  service: string
  workspaceId: string
  path: string
  // `rules` matched a stored rule; `readonly` matched only the safety gates, with no stored rule.
  scope: StoredApprovalScope
  // Present for `rules`; null for the broader `readonly` scope.
  rule: StoredApprovalRule | null
  // Present for a catalog operation rule; absent for a remembered command rule.
  operation: ApprovalOperationSpec | null
  command: string
}

// Exact equality only for the `rules` scope: the request is re-read from Alma, its thread and project
// are read fresh, and the command must equal what the rule covers. A catalog operation rule
// additionally requires the project's current path to equal the path it was created for; a remembered
// command rule compares the stored text byte for byte and does not use the project path. No prefix,
// regex, normalization or cwd inference is involved anywhere. The `readonly` scope still re-reads the
// same authoritative row, thread and project; it skips only the exact-text test, because the safety
// gates above are what qualify the request.
async function matchApprovalRule(orca: OrcaWorkerApi, base: string, request: any): Promise<ApprovalMatch | null> {
  if (!approvalShellSupported) return null
  const hinted = approvalCandidate(request)
  if (!hinted) return null
  const authoritative = await authoritativeApproval(base, hinted.requestId)
  const candidate = authoritative ? approvalCandidate(authoritative) : null
  if (!candidate) return null
  const service = serviceKey(base)
  const thread = await approvalThread(base, candidate.threadId)
  if (!thread) return null
  const workspaceId = text(thread.workspaceId).trim()
  if (!isApprovalWorkspaceId(workspaceId)) return null
  const workspace = await approvalWorkspace(base, workspaceId).catch(() => null)
  if (!workspace) return null
  const policy = await loadApprovalPolicy(orca)
  const project = policy.services[service]?.projects[workspaceId]
  if (!project?.enabled) return null
  if (project.scope === 'readonly') {
    // Everything `approvalCandidate` requires is already proven against Alma's authoritative row and
    // the thread's own project. No stored command text is consulted in this scope.
    return { service, workspaceId, path: workspace.path, scope: 'readonly', rule: null, operation: null, command: candidate.command }
  }
  for (const rule of project.rules) {
    if (rule.kind === 'command') {
      // Remembered commands are stored as one exact line and matched verbatim. The path kept with the
      // rule is display-only, so moving the project does not change what this rule covers.
      if (rule.command !== candidate.command) continue
      return { service, workspaceId, path: workspace.path, scope: 'rules', rule, operation: null, command: rule.command }
    }
    const operation = approvalOperationById.get(rule.operation)
    if (!operation) continue
    // A catalog rule is bound to the directory Alma reported when it was added. A moved project
    // therefore invalidates the old rule; it must be re-added for the new path.
    if (rule.path !== workspace.path) continue
    const command = operation.render(quoteApprovalPath(rule.path))
    if (command !== candidate.command) continue
    return { service, workspaceId, path: workspace.path, scope: 'rules', rule, operation, command }
  }
  return null
}

// Re-read the rule immediately before answering: a revoke or disable that landed after matching wins,
// and the request stays with the person. `isCurrent` refuses to answer for a service the person has
// since switched away from. `allow_once` is the only action this feature ever posts.
async function commitApprovalMatch(
  orca: OrcaWorkerApi,
  base: string,
  match: ApprovalMatch,
  requestId: string,
  isCurrent: () => boolean
): Promise<{ ok: boolean; error?: string }> {
  if (!isCurrent() || serviceKey(base) !== match.service) return { ok: false, error: 'Alma 服务地址已更改，保持人工批准' }
  const policy = await loadApprovalPolicy(orca)
  const project = policy.services[match.service]?.projects[match.workspaceId]
  if (!project?.enabled) return { ok: false, error: '规则已撤销或已停用，保持人工批准' }
  if (match.scope === 'readonly') {
    // The person may have switched the scope back while this request was in flight; that wins.
    if (project.scope !== 'readonly') return { ok: false, error: '自动批准范围已改为仅记住的命令，保持人工批准' }
  } else {
    const matchedRule = match.rule
    if (!matchedRule) return { ok: false, error: '规则已撤销或已停用，保持人工批准' }
    const rule = project.rules.find(item => item.id === matchedRule.id && item.kind === matchedRule.kind)
    if (!rule) return { ok: false, error: '规则已撤销或已停用，保持人工批准' }
    if (rule.kind === 'command') {
      if (matchedRule.kind !== 'command' || rule.command !== match.command) {
        return { ok: false, error: '规则已撤销或已停用，保持人工批准' }
      }
    } else {
      if (matchedRule.kind !== 'operation' || rule.operation !== matchedRule.operation) {
        return { ok: false, error: '规则已撤销或已停用，保持人工批准' }
      }
      if (rule.path !== match.path) return { ok: false, error: '规则绑定的项目路径已变化，保持人工批准' }
    }
  }
  // The directory may have moved after matching; re-read Alma's current path so a catalog rule never
  // answers a request for a directory other than the one it was created for. A remembered command is
  // matched by its text alone, so a moved directory only has to remain a valid project. The broader
  // scope has no stored directory, but the project must still exist and have a verified absolute path.
  const workspace = await approvalWorkspace(base, match.workspaceId).catch(() => null)
  if (!workspace || (match.scope === 'rules' && match.rule?.kind === 'operation' && workspace.path !== match.path)) {
    return { ok: false, error: '项目路径已变化，保持人工批准' }
  }
  if (!isCurrent()) return { ok: false, error: 'Alma 服务地址已更改，保持人工批准' }
  // The setting may already point elsewhere before the next catalog refresh tears this socket down.
  // Re-read it here so a request from the old service is never answered after the person switched.
  try {
    if (serviceKey(await baseUrl(orca)) !== match.service) {
      return { ok: false, error: 'Alma 服务地址已更改，保持人工批准' }
    }
  } catch (error) {
    return { ok: false, error: errorText(error).slice(0, 200) }
  }
  try {
    const result = await api<{ ok?: boolean }>(base, '/api/handoff/tool-approvals', 'POST', {
      requestId,
      response: { action: 'allow_once' }
    })
    if (result?.ok !== true) return { ok: false, error: 'Alma 未确认这次自动批准' }
    return { ok: true }
  } catch (error) {
    // A conflict means the request is already settled (another window, Alma's timeout, or a revoke
    // racing this post); the card must not stay and no second answer is possible.
    if (conflict(error)) return { ok: true }
    return { ok: false, error: errorText(error).slice(0, 200) }
  }
}

// One bounded receipt per automatic approval, kept under the project so the person can see afterwards
// which requests were answered. Best-effort: a failed write must not undo an approval Alma accepted.
async function recordApprovalAuto(orca: OrcaWorkerApi, match: ApprovalMatch): Promise<void> {
  const operation = match.operation?.id || (match.scope === 'readonly' ? 'safe-readonly' : 'stored-command')
  const command = approvalAutoCommand(match.command)
  if (!command) return
  await updateApprovalPolicy(orca, policy => {
    const project = approvalProject(policy, match.service, match.workspaceId)
    project.autoCount = Math.min(project.autoCount + 1, 1_000_000_000)
    project.recentAuto = [{ at: Date.now(), operation, command }, ...project.recentAuto].slice(0, approvalAutoLogLimit)
    project.updatedAt = Date.now()
  })
}

type PendingDispatch = Pick<AlmaDispatchResult, 'id' | 'kind' | 'threadId' | 'title'> & { status: 'pending' }
// A terminal result is committed to storage before it is announced. `announced` stays false until the
// panel post and the desktop notification have both landed, so a service switch or a worker restart in
// between cannot swallow a completion for good: the next reconciliation announces it instead.
type TerminalDispatch = AlmaDispatchResult & { announced?: boolean }
type StoredDispatch = TerminalDispatch | PendingDispatch

export default function activate(orca: OrcaWorkerApi): void {
  disposePrevious?.()
  let socket: WebSocket | undefined
  let providers: WebSocket | undefined
  let approvals: WebSocket | undefined
  let questions: WebSocket | undefined
  // Resolves once the current socket opened, failed or timed out, and records which; it never rejects,
  // so a failure during a routine refresh (nobody waiting yet) cannot become an unhandled rejection.
  let socketOpen: Promise<void> = new Promise<void>(() => {})
  let socketError = ''
  let socketBase = ''
  let reconnects = 0
  let stopped = false
  let timer: ReturnType<typeof setInterval> | undefined
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let approvalReconnects = 0
  let approvalReconnectTimer: ReturnType<typeof setTimeout> | undefined
  let questionReconnects = 0
  let questionReconnectTimer: ReturnType<typeof setTimeout> | undefined
  let pendingRefresh: ReturnType<typeof setTimeout> | undefined
  let pendingModels: ReturnType<typeof setTimeout> | undefined
  let catalogRefresh: Promise<AlmaCatalog> | undefined
  let catalogSignature = ''
  let online = false
  let statusText = ''
  let runningCount = 0
  const tracked = new Set<string>()
  const dispatches = new Map<string, Promise<Map<string, StoredDispatch>>>()
  const checkingRows = new Set<string>()
  const terminalProjectReads = new Map<StoredDispatch, AlmaDispatchResult['status']>()
  let dispatchScope = ''
  let dispatchWrites = Promise.resolve()
  const pendingApprovals = new Set<string>()
  const pendingQuestions = new Set<string>()
  // Rule auto-approval bookkeeping. `autoDecided` stops a duplicate `show`/reconnect from answering
  // the same request twice; `autoAttempts` caps retries; `settledApprovals` remembers requests Alma
  // already settled so a late duplicate frame cannot redraw them; `autoResolved` avoids posting the
  // same local resolution twice. Every key is service + request: two Alma instances can hand out the
  // same id, and an answer or a dedupe entry must never cross a service switch.
  const autoDecided = new Set<string>()
  const autoInFlight = new Set<string>()
  const autoAttempts = new Map<string, number>()
  const settledApprovals = new Set<string>()
  const autoResolved = new Set<string>()
  const threadEvents = new Map<string, ReturnType<typeof setTimeout>>()

  const serviceRequestKey = (base: string, requestId: string) => `${serviceKey(base)}\u0000${requestId}`
  // Before the first catalog load there is no old service to protect against; afterwards only the
  // configured service may receive a callback.
  const isCurrentService = (base: string) => !socketBase || serviceKey(socketBase) === serviceKey(base)

  function setStatus(text: string, tone: 'neutral' | 'accent' | 'danger', tooltip: string) {
    if (statusText === `${text}|${tooltip}`) return
    statusText = `${text}|${tooltip}`
    void orca.host.call('statusBar.update', { id: 'alma-status', text, tone, tooltip }).catch(() => {})
  }

  // Running sessions and anything waiting on the user share one status item: a pending approval or
  // question blocks its turn until answered or timed out, so it outranks the run count.
  function paintStatus() {
    if (!online) return
    const waitingApprovals = pendingApprovals.size
    const waitingQuestions = pendingQuestions.size
    const waiting = waitingApprovals + waitingQuestions
    const label = waitingApprovals && waitingQuestions ? '待处理' : waitingQuestions ? '待回答' : '待批准'
    const text = waiting
      ? `Alma · ${label} ${waiting}`
      : runningCount ? `Alma · ${runningCount}` : 'Alma'
    const tooltip = [
      runningCount ? `${runningCount} 个 Alma 会话运行中` : '',
      waitingApprovals ? `${waitingApprovals} 个工具等待批准` : '',
      waitingQuestions ? `${waitingQuestions} 个问题等待回答` : ''
    ].filter(Boolean).join(' · ') || 'Alma Console'
    setStatus(text, waiting ? 'danger' : runningCount ? 'accent' : 'neutral', tooltip)
  }

  function threadChanged(threadId: string) {
    if (threadEvents.has(threadId)) return
    threadEvents.set(threadId, setTimeout(() => {
      threadEvents.delete(threadId)
      if (!stopped) orca.panels.post('alma.thread.changed', { threadId })
    }, 220))
  }

  function scheduleRefresh() {
    if (stopped || pendingRefresh) return
    pendingRefresh = setTimeout(() => {
      pendingRefresh = undefined
      void refreshCatalog().catch(() => {})
    }, 280)
  }

  function approvalNotification(approval: AlmaApproval) {
    void (async () => {
      try {
        if ((await orca.settings.get('notifyOnApproval')) === false) return
        const detail = approval.message.split('\n').map(line => line.trim()).find(Boolean) || approval.tool
        const body = [approval.title, detail].filter(Boolean).join(' · ').slice(0, 180)
        await orca.host.call('notifications.show', { title: 'Alma 等待批准', body })
      } catch { /* A missed notification does not affect the request. */ }
    })()
  }

  // Try the project's rules for one request. A match posts exactly one `allow_once` and removes the
  // card. Anything unprovable (no thread/project/command, non-bash, missing/high risk, unknown or
  // external origin, no authoritative pending row, rule off or revoked) returns without posting, so
  // Alma's normal manual approval remains.
  async function maybeAutoApprove(base: string, request: any, approval: AlmaApproval) {
    const requestId = approval.requestId
    const key = serviceRequestKey(base, requestId)
    if (stopped || !isCurrentService(base)) return
    if (settledApprovals.has(key) || autoDecided.has(key) || autoInFlight.has(key)) return
    if ((autoAttempts.get(key) || 0) >= 2) return
    autoInFlight.add(key)
    try {
      const match = await matchApprovalRule(orca, base, request)
      if (!match || stopped || !isCurrentService(base)) return
      autoAttempts.set(key, (autoAttempts.get(key) || 0) + 1)
      const result = await commitApprovalMatch(orca, base, match, requestId, () => isCurrentService(base))
      if (result.ok) {
        rememberBounded(autoDecided, key)
        pendingApprovals.delete(requestId)
        paintStatus()
        await recordApprovalAuto(orca, match).catch(error => {
          orca.log(`approval receipt for ${requestId} was not saved: ${errorText(error).slice(0, 160)}`)
        })
        if (stopped || !isCurrentService(base)) return
        orca.panels.post('alma.approval.auto', json({
          service: match.service, requestId, workspaceId: match.workspaceId, ruleId: match.rule?.id ?? null,
          operation: match.operation?.id || (match.scope === 'readonly' ? 'safe-readonly' : 'stored-command'),
          command: match.command, ok: true
        }))
        if (!autoResolved.has(key)) {
          rememberBounded(autoResolved, key)
          orca.panels.post('alma.approval.resolved', json({ requestId, approved: true, action: 'allow_once' }))
        }
      } else if (!stopped && isCurrentService(base)) {
        orca.panels.post('alma.approval.auto', json({
          service: match.service, requestId, workspaceId: match.workspaceId, ruleId: match.rule?.id ?? null,
          operation: match.operation?.id || (match.scope === 'readonly' ? 'safe-readonly' : 'stored-command'),
          command: match.command, ok: false,
          error: result.error || '自动批准没有完成'
        }))
        orca.log(`approval rule ${match.rule?.id || match.scope} matched ${requestId} but was not applied: ${result.error || 'unknown'}`)
      }
    } catch (error) {
      // A storage or Alma read failed: no match, so the card stays and the person decides.
      orca.log(`approval rule check failed for ${requestId}: ${errorText(error).slice(0, 160)}`)
    } finally {
      autoInFlight.delete(key)
    }
  }

  // Requests already waiting when this socket connected (or reconnected) — the panel replaces its
  // list with them, so an approval raised while the plugin was closed still appears. Rules are tried
  // for each one that is still pending; a request settled earlier is not redrawn.
  function syncApprovals(base: string, current: WebSocket) {
    void (async () => {
      const rows = await api<unknown>(base, '/api/handoff/tool-approvals').catch(() => null)
      if (stopped || approvals !== current || !isCurrentService(base) || !Array.isArray(rows)) return
      const visible = rows
        .map(row => ({ raw: row, approval: mapApproval(row) }))
        .filter((entry): entry is { raw: unknown; approval: AlmaApproval } =>
          entry.approval !== null &&
          !settledApprovals.has(serviceRequestKey(base, entry.approval.requestId)) &&
          !autoDecided.has(serviceRequestKey(base, entry.approval.requestId)))
      const list = visible.map(entry => entry.approval)
      pendingApprovals.clear()
      for (const approval of list) pendingApprovals.add(approval.requestId)
      paintStatus()
      orca.panels.post('alma.approval.list', json(list))
      // A request raised while the socket was down is covered here, and a duplicate evaluation is
      // stopped by `autoDecided`/`autoInFlight`/the attempt cap.
      for (const entry of visible) void maybeAutoApprove(base, entry.raw, entry.approval)
    })()
  }

  // Alma's own approval channel (`/ws/handoff/tool-approvals`): the same one its desktop dialog and
  // remote clients use, so a decision made here settles the request everywhere.
  function connectApprovals(base: string) {
    if (approvals && approvals.readyState <= WebSocket.OPEN) return
    const current = new WebSocket(base.replace(/^http/, 'ws') + '/ws/handoff/tool-approvals')
    approvals = current
    current.addEventListener('open', () => { if (!stopped && approvals === current) syncApprovals(base, current) })
    current.addEventListener('message', event => {
      if (stopped || approvals !== current) return
      try {
        const frame = JSON.parse(String(event.data))
        if (frame?.type === 'show') {
          const approval = mapApproval(frame.request)
          if (!approval) return
          const key = serviceRequestKey(base, approval.requestId)
          // A duplicate frame for a request already drawn, auto-approved or settled must not notify
          // again or start a second decision.
          if (settledApprovals.has(key) || autoDecided.has(key)) return
          if (pendingApprovals.has(approval.requestId)) return
          pendingApprovals.add(approval.requestId)
          paintStatus()
          orca.panels.post('alma.approval.show', json(approval))
          approvalNotification(approval)
          void maybeAutoApprove(base, frame.request, approval)
        } else if (frame?.type === 'resolved') {
          const decision = mapApprovalDecision(frame.decision)
          if (!decision) return
          const key = serviceRequestKey(base, decision.requestId)
          rememberBounded(settledApprovals, key)
          autoAttempts.delete(key)
          pendingApprovals.delete(decision.requestId)
          paintStatus()
          orca.panels.post('alma.approval.resolved', json(decision))
        }
      } catch { /* A malformed frame does not interrupt the socket. */ }
    })
    current.addEventListener('close', () => {
      // Alma restarting drops this socket like the thread one: come back with backoff.
      if (stopped || approvals !== current) return
      approvalReconnects = Math.min(approvalReconnects + 1, 4)
      clearTimeout(approvalReconnectTimer)
      approvalReconnectTimer = setTimeout(() => {
        if (!stopped && approvals === current) connectApprovals(socketBase)
      }, Math.min(15000, 1000 * 2 ** approvalReconnects))
    })
  }

  function questionNotification(request: AlmaQuestionRequest) {
    void (async () => {
      try {
        if ((await orca.settings.get('notifyOnQuestion')) === false) return
        const detail = request.questions[0]?.question || ''
        const body = [request.title, detail].filter(Boolean).join(' · ').slice(0, 180)
        await orca.host.call('notifications.show', { title: 'Alma 等待回答', body })
      } catch { /* A missed notification does not affect the request. */ }
    })()
  }

  // Questions already waiting when the socket connected: the panel replaces its list with them.
  function syncQuestions(base: string, current: WebSocket) {
    void (async () => {
      const rows = await api<unknown>(base, '/api/handoff/user-questions').catch(() => null)
      if (stopped || questions !== current || !Array.isArray(rows)) return
      const list = rows.map(mapQuestionRequest).filter((request): request is AlmaQuestionRequest => request !== null)
      pendingQuestions.clear()
      for (const request of list) pendingQuestions.add(request.requestId)
      paintStatus()
      orca.panels.post('alma.question.list', json(list))
    })()
  }

  // Alma's user-question channel (`/ws/handoff/user-questions`): the same one its desktop dialog uses.
  function connectQuestions(base: string) {
    if (questions && questions.readyState <= WebSocket.OPEN) return
    const current = new WebSocket(base.replace(/^http/, 'ws') + '/ws/handoff/user-questions')
    questions = current
    current.addEventListener('open', () => { if (!stopped && questions === current) syncQuestions(base, current) })
    current.addEventListener('message', event => {
      if (stopped || questions !== current) return
      try {
        const frame = JSON.parse(String(event.data))
        if (frame?.type === 'show') {
          const request = mapQuestionRequest(frame.request)
          if (!request) return
          pendingQuestions.add(request.requestId)
          paintStatus()
          orca.panels.post('alma.question.show', json(request))
          questionNotification(request)
        } else if (frame?.type === 'resolved') {
          const decision = mapQuestionDecision(frame.decision)
          if (!decision) return
          pendingQuestions.delete(decision.requestId)
          paintStatus()
          orca.panels.post('alma.question.resolved', json(decision))
        }
      } catch { /* A malformed frame does not interrupt the socket. */ }
    })
    current.addEventListener('close', () => {
      if (stopped || questions !== current) return
      questionReconnects = Math.min(questionReconnects + 1, 4)
      clearTimeout(questionReconnectTimer)
      questionReconnectTimer = setTimeout(() => {
        if (!stopped && questions === current) connectQuestions(socketBase)
      }, Math.min(15000, 1000 * 2 ** questionReconnects))
    })
  }

  function connectThreadEvents(base: string) {
    if (socketBase !== base) {
      // A different address is a different Alma: nothing already waiting belongs to the new service.
      // Close the old sockets first so their late frames cannot be delivered, then drop every
      // service-scoped approval/question fact and clear the panel's lists.
      const switched = !!socketBase && serviceKey(socketBase) !== serviceKey(base)
      socket?.close()
      providers?.close()
      approvals?.close()
      questions?.close()
      socket = providers = approvals = questions = undefined
      clearTimeout(approvalReconnectTimer)
      clearTimeout(questionReconnectTimer)
      approvalReconnects = 0
      questionReconnects = 0
      socketBase = base
      reconnects = 0
      if (switched) {
        tracked.clear()
        pendingApprovals.clear()
        pendingQuestions.clear()
        autoDecided.clear()
        autoInFlight.clear()
        autoAttempts.clear()
        settledApprovals.clear()
        autoResolved.clear()
        paintStatus()
        if (!stopped) {
          orca.panels.post('alma.approval.list', json([]))
          orca.panels.post('alma.question.list', json([]))
        }
      }
    }
    const root = base.replace(/^http/, 'ws')
    if (!socket || socket.readyState > WebSocket.OPEN) {
      const current = new WebSocket(root + '/ws/threads')
      socket = current
      socketError = ''
      socketOpen = new Promise<void>(resolve => {
        let settled = false
        const settle = (error: string) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          socketError = error
          resolve()
        }
        const timer = setTimeout(() => settle('Alma 实时连接超时'), socketTimeout)
        current.addEventListener('open', () => settle(''), { once: true })
        current.addEventListener('error', () => settle('Alma 实时连接未建立'), { once: true })
        current.addEventListener('close', () => settle('Alma 实时连接已断开'), { once: true })
      })
      current.addEventListener('message', event => {
        if (stopped || socket !== current) return
        try {
          const { type, data } = JSON.parse(String(event.data))
          if (typeof type !== 'string') return
          // A delta is a text chunk for the open transcript, not a state change: forward it as is and
          // skip the refresh below, so a stream does not turn into an HTTP poll per chunk.
          if (type === 'message_delta') {
            const threadId = typeof data?.threadId === 'string' ? data.threadId : ''
            for (const delta of Array.isArray(data?.deltas) ? data.deltas : []) {
              if (!threadId || delta?.type !== 'text_append' || typeof delta.text !== 'string' || !delta.text) continue
              const seq = Number(delta.seq)
              const partIndex = Number(delta.partIndex)
              if (!Number.isFinite(seq) || !Number.isInteger(partIndex) || partIndex < 0) continue
              const messageId = typeof delta.messageId === 'string' && delta.messageId ? delta.messageId : rawMessageId(data)
              if (!messageId) continue
              orca.panels.post('alma.stream.delta', { threadId, messageId, seq, partIndex, text: delta.text })
            }
            return
          }
          const id = typeof data?.threadId === 'string' ? data.threadId : typeof data?.id === 'string' && /^thread_/.test(type) ? data.id : null
          // The message as Alma added it (often before any text exists), for the panel's overlay.
          if (type === 'message_added' && id) {
            const message = mapStreamMessage(id, data)
            if (message) orca.panels.post('alma.stream.added', json({ threadId: id, message }))
          }
          if (id && /^(message_|generation_|thread_(generating|updated|workspace_set|deleted)$)/.test(type)) threadChanged(id)
          if (/^(thread_|workspace_|generation_(completed|stopped|error)$|personal_state_changed$|title_generated)/.test(type)) scheduleRefresh()
          if (type === 'generation_completed' && id && tracked.delete(id)) void notifyDone(id, socketBase)
          if ((type === 'generation_stopped' || type === 'generation_error') && id) tracked.delete(id)
        } catch { /* A malformed event does not interrupt HTTP refresh. */ }
      })
      current.addEventListener('close', () => {
        // Alma restarting drops the socket: come back with backoff, and on the next poll.
        if (stopped || socket !== current) return
        reconnects = Math.min(reconnects + 1, 4)
        clearTimeout(reconnectTimer)
        reconnectTimer = setTimeout(() => { if (!stopped && socket === current) connectThreadEvents(socketBase) }, Math.min(15000, 1000 * 2 ** reconnects))
      })
    }
    if (!providers || providers.readyState > WebSocket.OPEN) {
      providers = new WebSocket(root + '/ws/providers')
      providers.addEventListener('message', () => {
        if (pendingModels || stopped) return
        pendingModels = setTimeout(() => {
          pendingModels = undefined
          if (!stopped) orca.panels.post('alma.model.changed', {})
        }, 800)
      })
    }
    connectApprovals(base)
    connectQuestions(base)
  }

  async function openSocket(base: string): Promise<WebSocket> {
    connectThreadEvents(base)
    if (socket?.readyState !== WebSocket.OPEN) await socketOpen
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      socket?.close()
      throw new Error(`${socketError || 'Alma 实时连接已断开'}，请稍后重试`)
    }
    return socket
  }

  async function notifyDone(id: string, base: string) {
    try {
      if ((await orca.settings.get('notifyOnDone')) === false) return
      const data = await api<unknown>(base, `/api/threads?ids=${encodeURIComponent(id)}`)
      const thread = Array.isArray(data) ? data[0] : null
      if (!stopped && isCurrentService(base)) {
        await orca.host.call('notifications.show', { title: 'Alma 会话完成', body: String(thread?.title || '会话').slice(0, 180) })
      }
    } catch { /* Notifications do not affect turn state. */ }
  }

  const dispatchKey = (scope: string) => `dispatches:v1:${encodeURIComponent(scope)}`
  const dispatchId = (row: StoredDispatch) => `${row.kind}:${row.id}`
  // What the panel reads never carries the bookkeeping flag.
  const toResult = (row: TerminalDispatch): AlmaDispatchResult => ({
    id: row.id, kind: row.kind, threadId: row.threadId, title: row.title,
    status: row.status, error: row.error, completedAt: row.completedAt
  })
  const recentDispatches = (rows: Map<string, StoredDispatch>) => [...rows.values()]
    .filter((row): row is TerminalDispatch => row.status !== 'pending')
    .sort((a, b) => b.completedAt - a.completedAt)
    .map(toResult)

  function dispatchHistory(scope: string) {
    let history = dispatches.get(scope)
    if (!history) {
      history = orca.storage.get(dispatchKey(scope)).catch(() => null).then(value => {
        const rows = new Map<string, StoredDispatch>()
        if (!Array.isArray(value)) return rows
        for (const entry of value) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
          if (typeof entry.id !== 'string' || typeof entry.threadId !== 'string' || typeof entry.title !== 'string') continue
          if (entry.kind !== 'project' && entry.kind !== 'personal') continue
          if (entry.status !== 'pending') {
            if (!['done', 'failed', 'stopped', 'unavailable'].includes(String(entry.status))) continue
            if (typeof entry.completedAt !== 'number' || typeof entry.error !== 'string') continue
          }
          // Rows written before this flag existed were announced by the version that wrote them;
          // treating them as pending would replay every stored result on the first upgrade.
          const base = { id: entry.id, kind: entry.kind as AlmaDispatchResult['kind'], threadId: entry.threadId, title: entry.title }
          const row: StoredDispatch = entry.status === 'pending'
            ? { ...base, status: 'pending' }
            : {
                ...base,
                status: String(entry.status) as AlmaDispatchResult['status'],
                error: String(entry.error),
                completedAt: Number(entry.completedAt),
                announced: entry.announced === true
              }
          rows.set(dispatchId(row), row)
        }
        return rows
      })
      dispatches.set(scope, history)
    }
    return history
  }

  function selectDispatchScope(base: string) {
    const scope = serviceKey(base)
    if (stopped || scope === dispatchScope) return scope
    const switched = !!dispatchScope
    dispatchScope = scope
    terminalProjectReads.clear()
    if (switched) {
      orca.panels.post('alma.dispatch.results', [])
      void dispatchHistory(scope).then(rows => {
        const results = recentDispatches(rows)
        if (!stopped && dispatchScope === scope && results.length) orca.panels.post('alma.dispatch.results', results)
      })
    }
    return scope
  }

  function saveDispatches(scope: string, rows: Map<string, StoredDispatch>) {
    for (const row of recentDispatches(rows).slice(12)) rows.delete(dispatchId(row))
    // Pending rows are bounded as well, oldest first: a row is added when Alma accepts it, and the
    // map keeps insertion order. Without a bound a dispatch Alma can never settle would grow the
    // stored blob by one row per task for as long as the plugin lives.
    const pendingRows = [...rows.values()].filter(item => item.status === 'pending')
    for (const row of pendingRows.slice(0, Math.max(0, pendingRows.length - 40))) {
      rows.delete(dispatchId(row))
      terminalProjectReads.delete(row)
      orca.log(`stopped tracking an Alma dispatch that never settled: ${row.kind} ${row.id}`)
    }
    // Serialize writes so a slower storage update cannot overwrite a newer terminal result.
    dispatchWrites = dispatchWrites.then(() => orca.storage.set(dispatchKey(scope), json([...rows.values()])))
      .catch(error => { orca.log(`could not save Alma dispatches: ${errorText(error).slice(0, 160)}`) })
    return dispatchWrites
  }

  // Run `task` over `items` with at most `limit` in flight, keeping the results in input order. One
  // dispatch Alma is slow to answer must not hold every other dispatch's outcome behind it.
  async function mapLimited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length)
    let next = 0
    const run = async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await task(items[index])
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
    return results
  }

  async function trackDispatch(base: string, row: StoredDispatch) {
    const scope = serviceKey(base)
    const rows = await dispatchHistory(scope)
    rows.set(dispatchId(row), row)
    await saveDispatches(scope, rows)
    scheduleRefresh()
  }

  async function dispatchOutcome(base: string, row: Extract<StoredDispatch, { status: 'pending' }>): Promise<AlmaDispatchResult | null> {
    try {
      if (row.kind === 'project') {
        const run = await getStatus(base, row.threadId)
        if (run.busy || !['done', 'error', 'stopped'].includes(run.state)) return null
        return { ...row, status: run.state === 'error' ? 'failed' : run.state === 'stopped' ? 'stopped' : 'done',
          error: activityText(run.error, 300), completedAt: stamp(run.endedAt) || Date.now() }
      }
      const run = mapPersonalRun(await api(base, `/api/personal/runs/${encodeURIComponent(row.id)}`))
      if (!run || run.id !== row.id || !['done', 'failed', 'stopped'].includes(run.status)) return null
      const status = run.status === 'stopped' || /^stopped$/i.test(run.error.trim()) ? 'stopped' : run.status === 'failed' ? 'failed' : 'done'
      return { ...row, threadId: run.threadId || row.threadId, status, error: activityText(run.error, 300), completedAt: run.completedAt || Date.now() }
    } catch (error) {
      // A failed read is retried. A definitive 404 cannot be a successful completion.
      return missing(error) ? { ...row, status: 'unavailable', error: 'Alma 已找不到这次派发', completedAt: Date.now() } : null
    }
  }

  // Settle one dispatch: read it, apply the project two-read rule, and commit a terminal result.
  // Each row takes its own lock, so a read that hangs delays only that row's outcome and not the
  // others' — and a later cycle cannot race this one into a duplicate result.
  async function settleDispatch(base: string, scope: string, key: string, row: PendingDispatch): Promise<TerminalDispatch | null> {
    const lock = `${scope}|${key}`
    if (checkingRows.has(lock)) return null
    checkingRows.add(lock)
    try {
      const rows = await dispatchHistory(scope)
      const live = rows.get(key)
      if (live !== row) { terminalProjectReads.delete(row); return null }
      const result = await dispatchOutcome(base, row)
      if (stopped || dispatchScope !== scope) return null
      if (rows.get(key) !== row) { terminalProjectReads.delete(row); return null }
      if (row.kind === 'project') {
        // Like `alma thread wait`, confirm a quiescent result twice. A queued continuation can
        // start just after a generation finishes, even though the catalog already looks idle.
        const previous = terminalProjectReads.get(row)
        terminalProjectReads.delete(row)
        if (result && result.status !== 'unavailable' && result.status !== previous) {
          terminalProjectReads.set(row, result.status)
          return null
        }
      }
      if (!result) return null
      const settled: TerminalDispatch = { ...result, announced: false }
      rows.set(key, settled)
      return settled
    } finally {
      checkingRows.delete(lock)
    }
  }

  async function reconcileDispatches(base: string) {
    const scope = serviceKey(base)
    const current = () => !stopped && dispatchScope === scope
    const stillConfigured = async () => scope === serviceKey(await baseUrl(orca)) && current()
    if (!current()) return
    // The cycle itself is not locked: each row carries its own lock inside settleDispatch, so a
    // read still outstanding from an earlier cycle cannot keep the other rows from settling now.
    const rows = await dispatchHistory(scope)
      const pending = [...rows].filter((entry): entry is [string, PendingDispatch] => entry[1].status === 'pending')
      // One slow or unsettleable dispatch must not delay the others' outcomes behind it.
      const settled = (await mapLimited(pending, 4, ([key, row]) => settleDispatch(base, scope, key, row)))
        .filter((row): row is TerminalDispatch => row !== null)
      // Commit first, then announce. Anything already committed but not yet announced is picked up
      // here too, so a switch away and back (or a worker restart) still reports the completion.
      const unannounced = [...rows.values()].some(row => row.status !== 'pending' && !(row as TerminalDispatch).announced)
      if (!settled.length && !unannounced) return
      if (settled.length) await saveDispatches(scope, rows)
      const pendingAnnouncements = [...rows.values()]
        .filter((row): row is TerminalDispatch => row.status !== 'pending' && !(row as TerminalDispatch).announced)
        .sort((a, b) => a.completedAt - b.completedAt)
      if (!pendingAnnouncements.length || !await stillConfigured()) return
      orca.panels.post('alma.dispatch.results', recentDispatches(rows))
      const notify = (await orca.settings.get('notifyOnDone')) !== false
      for (const row of pendingAnnouncements) {
        // A result whose address is no longer configured stays unannounced for its own service
        // rather than being delivered to whichever service is current now.
        if (!await stillConfigured()) break
        if (notify && row.status !== 'unavailable') {
          const title = row.status === 'done' ? 'Alma 任务完成' : row.status === 'failed' ? 'Alma 任务失败' : 'Alma 任务已停止'
          await orca.host.call('notifications.show', { title, body: row.title.slice(0, 180) }).catch(() => {})
        }
        if (!current()) break
        row.announced = true
      }
      await saveDispatches(scope, rows)
  }

  function refreshCatalog(): Promise<AlmaCatalog> {
    if (catalogRefresh) return catalogRefresh
    catalogRefresh = (async () => {
      const base = await baseUrl(orca)
      // A failed directory read must not prevent direct status reads for accepted dispatches.
      selectDispatchScope(base)
      void reconcileDispatches(base).catch(() => {})
      const data = await getCatalog(base)
      if (stopped) return data
      if (!online) orca.panels.post('alma.connection', { online: true })
      online = true
      connectThreadEvents(base)
      const running = new Set(data.threads.filter(t => t.busy).map(t => t.id))
      for (const id of tracked) {
        if (running.has(id)) continue
        const run = await getStatus(base, id).catch(error => {
          if (missing(error)) tracked.delete(id)
          return null
        })
        if (run?.busy) running.add(id)
        else if (run?.state === 'done' && tracked.delete(id)) void notifyDone(id, base)
        else if (run?.state === 'error' || run?.state === 'stopped') tracked.delete(id)
      }
      const signature = JSON.stringify(data)
      if (signature !== catalogSignature) {
        catalogSignature = signature
        orca.panels.post('alma.catalog.changed', data)
      }
      runningCount = running.size
      paintStatus()
      return data
    })().catch(error => {
      if (!stopped) {
        const message = errorText(error).slice(0, 160)
        if (online || !statusText) orca.panels.post('alma.connection', { online: false, error: message })
        online = false
        setStatus('Alma · 离线', 'danger', message)
      }
      throw error
    }).finally(() => { catalogRefresh = undefined })
    return catalogRefresh
  }

  registerTreeHandlers(orca, async () => {
    const base = await baseUrl(orca)
    requireLocalAlma(base)
    return {
      projects: async () => {
        const rows = await api<unknown>(base, '/api/workspaces?includeHiddenTemporary=true&includeWorktrees=true')
        if (!Array.isArray(rows)) throw new Error('Alma 项目列表不可用')
        return rows.filter(localProject).map(mapWorkspace)
      },
      register: async (name, path) => {
        const raw = await api(base, '/api/workspaces', 'POST', { name, path })
        if (!localProject(raw)) throw new Error('Alma 返回了非本机项目。')
        const project = mapWorkspace(raw)
        scheduleRefresh()
        return project
      }
    }
  })
  orca.panels.handle('alma.catalog', refreshCatalog)
  orca.panels.handle('alma.dispatch.results', async () => {
    const scope = selectDispatchScope(await baseUrl(orca))
    const rows = await dispatchHistory(scope)
    return scope === dispatchScope ? recentDispatches(rows) : []
  })
  orca.panels.handle('alma.models', async () => getModels(await baseUrl(orca)))
  orca.panels.handle('alma.history', async ({ threadId, before }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    const cursor = optional(before, '游标')
    const query = cursor ? `before=${encodeURIComponent(cursor)}&limit=${historySize}` : `tail=${historySize}`
    const data = await api<{ messages?: unknown; messagesOffset?: number }>(base, `${threadPath(id)}?${query}`).catch((error: unknown) => {
      // A stable message: the panel leaves a thread Alma no longer has instead of retrying it.
      throw missing(error) ? new Error('会话不存在或已被删除') : error
    })
    const rows = Array.isArray(data.messages) ? data.messages : []
    return {
      thread: mapThread(data),
      messages: mapMessages(rows),
      before: typeof data.messagesOffset === 'number' && data.messagesOffset > 0 && rows[0] ? String(rows[0].id) : null
    }
  })
  orca.panels.handle('alma.search', async ({ query, limit, workspaceId }) => {
    const base = await baseUrl(orca)
    const text = required(query, '搜索词').trim()
    if (text.length > 200) throw new Error('搜索词过长（最多 200 个字符）')
    // Alma caps the result list itself; asking for metadata and two snippets keeps the reply small.
    const count = Math.min(50, Math.max(1, Math.trunc(Number(limit)) || 20))
    const scope = optional(workspaceId, '项目')
    const params = new URLSearchParams({ q: text, limit: String(count), hits: '2', metadataOnly: '1' })
    if (scope) params.set('workspaceId', scope)
    const rows = await api<unknown>(base, `/api/search/threads?${params}`).catch((error: unknown) => {
      throw missing(error) ? new Error('这个 Alma 版本不支持会话搜索') : error
    })
    if (!Array.isArray(rows)) throw new Error('Alma 返回的搜索结果无法读取')
    return rows.map(mapSearchHit).filter((hit): hit is AlmaSearchHit => hit !== null)
  })
  orca.panels.handle('alma.status', async ({ threadId }) => getStatus(await baseUrl(orca), required(threadId, '会话 ')))
  // One bad path must not hide the good ones: the composer shows a chip for each attachment and the
  // reason beside each problem, and only sends what inspected cleanly.
  orca.panels.handle('alma.attachment.inspect', async ({ paths }) => {
    if (!Array.isArray(paths)) throw new Error('附件列表无效')
    if (paths.length > 10) throw new Error('一次最多附加 10 个文件')
    const attachments: AlmaAttachment[] = []
    const problems: AlmaAttachmentInspection['problems'] = []
    for (const path of paths.slice(0, 10)) {
      if (typeof path !== 'string' || !path.trim()) continue
      try {
        attachments.push(await inspectAttachment(path))
      } catch (error) {
        problems.push({ path, error: errorText(error) })
      }
    }
    return { attachments, problems }
  })
  orca.panels.handle('alma.attachment.image', async ({ image }) => galleryImage(await baseUrl(orca), required(image, '图片')))
  // Transient in-memory staging for validated clipboard/dropped images (never persisted to disk/storage).
  // Supports chunked uploads under Orca's 64 KiB frame request limit with magic-byte and total-size checks.
  const stagedImages = new Map<string, { name: string; mediaType: string; bytes: Buffer; at: number }>()
  const pendingStaged = new Map<string, { name: string; mediaType: string; chunks: string[]; total: number; at: number }>()
  const stagedImageMime = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
  const stagedImageLimit = 4 * 1024 * 1024
  const stagedTotalLimit = 12 * 1024 * 1024
  const stagedMaxCount = 5
  const stagedMaxChunkChars = 48_000
  const stagedMaxChunks = 180
  const matchesImageMagic = (bytes: Buffer, mime: string) => {
    if (mime === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    if (mime === 'image/gif') return bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii').startsWith('GIF8')
    if (mime === 'image/webp') return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    return false
  }
  const pruneStagedImages = () => {
    const now = Date.now()
    for (const [k, v] of stagedImages) if (now - v.at > 10 * 60_000) stagedImages.delete(k)
    for (const [k, v] of pendingStaged) if (now - v.at > 60_000) pendingStaged.delete(k)
  }
  const stagedTotalBytes = () => {
    let sum = 0
    for (const v of stagedImages.values()) sum += v.bytes.length
    return sum
  }
  const finalizeStagedImage = (token: string, safeName: string, type: string, rawBase64: string): AlmaStagedAttachment => {
    pruneStagedImages()
    const bytes = Buffer.from(rawBase64, 'base64')
    if (!bytes.length || bytes.length > stagedImageLimit) throw new Error('剪贴板图片为空或超过 4 MB 限制，请改用本地路径附件')
    if (!matchesImageMagic(bytes, type)) throw new Error('图片内容与声明格式不匹配，已拒绝暂存')
    if (stagedImages.size >= stagedMaxCount) {
      throw new Error(`暂存图片已达上限（最多 ${stagedMaxCount} 张），请先发送或移除其他草稿中的暂存图片，或改用本地路径附件`)
    }
    if (stagedTotalBytes() + bytes.length > stagedTotalLimit) {
      throw new Error('暂存图片总大小已达 12 MB 上限，请先发送或移除其他草稿中的暂存图片，或改用本地路径附件')
    }
    stagedImages.set(token, { name: safeName, mediaType: type, bytes, at: Date.now() })
    return { token, name: safeName, mediaType: type, size: bytes.length, kind: 'image' }
  }
  orca.panels.handle('alma.attachment.stage', async ({ name, mediaType, base64, token: reqToken, chunkIndex, chunkCount }) => {
    pruneStagedImages()
    const type = String(mediaType || '').toLowerCase().trim()
    if (!stagedImageMime.has(type)) throw new Error('仅支持 PNG、JPEG、WebP 或 GIF 图片')
    if (typeof base64 !== 'string' || !base64.trim() || base64.length > stagedMaxChunkChars) {
      throw new Error('单个图片分片无效或超过 64 KiB 通道限制')
    }
    const safeName = basename(String(name || 'image.png')).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) || 'image.png'
    const total = Number.isInteger(chunkCount) ? Number(chunkCount) : 1
    const index = Number.isInteger(chunkIndex) ? Number(chunkIndex) : 0
    if (total < 1 || total > stagedMaxChunks || index < 0 || index >= total) {
      throw new Error('图片分片参数无效')
    }
    if (total === 1) {
      const token = `staged-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      return finalizeStagedImage(token, safeName, type, base64)
    }
    if (index === 0) {
      if (stagedImages.size >= stagedMaxCount) {
        throw new Error(`暂存图片已达上限（最多 ${stagedMaxCount} 张），请先发送或移除其他草稿中的暂存图片，或改用本地路径附件`)
      }
      if (pendingStaged.size >= stagedMaxCount) {
        throw new Error('正在上传的暂存图片过多，请稍候或先取消已有暂存图片')
      }
      const token = `staged-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      pendingStaged.set(token, { name: safeName, mediaType: type, chunks: [base64], total, at: Date.now() })
      return { token, partial: true as const, received: 1, total }
    }
    const pending = typeof reqToken === 'string' ? pendingStaged.get(reqToken) : undefined
    if (!pending || pending.total !== total || pending.chunks.length !== index) {
      if (typeof reqToken === 'string') pendingStaged.delete(reqToken)
      throw new Error('图片分片已过期或顺序异常，请重新粘贴')
    }
    pending.chunks.push(base64)
    pending.at = Date.now()
    if (pending.chunks.length < total) {
      return { token: reqToken as string, partial: true as const, received: pending.chunks.length, total }
    }
    pendingStaged.delete(reqToken as string)
    return finalizeStagedImage(reqToken as string, pending.name, pending.mediaType, pending.chunks.join(''))
  })
  orca.panels.handle('alma.attachment.unstage', async ({ token }) => {
    const removedPending = typeof token === 'string' && pendingStaged.delete(token)
    const removedStaged = typeof token === 'string' && stagedImages.delete(token)
    return { removed: removedPending || removedStaged }
  })
  // Optional @ reference search via Alma /api/refs/search; strict alma:// URI validation, no meta leakage.
  const validAlmaRefUri = /^alma:\/\/[A-Za-z0-9_.-]+\/[^\s\u0000-\u001f\u007f()[\]]+$/
  orca.panels.handle('alma.refs.search', async ({ query, workspaceId }): Promise<AlmaRefSearch> => {
    const base = await baseUrl(orca)
    const q = typeof query === 'string' ? query.trim().slice(0, 120) : ''
    const scope = optional(workspaceId, '项目')
    const params = new URLSearchParams({ q })
    if (scope) params.set('workspaceId', scope)
    try {
      const raw = await api<any>(base, `/api/refs/search?${params}`, 'GET', undefined, 4500)
      const rows: any[] = Array.isArray(raw?.results) ? raw.results : []
      const items: AlmaRefItem[] = []
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue
        const uri = typeof row.uri === 'string' ? row.uri : ''
        if (!uri || uri.length > 400 || !validAlmaRefUri.test(uri)) continue
        const kind = activityText(row.kind, 32).replace(/[^A-Za-z0-9_.-]/g, '') || uri.slice(7).split('/')[0] || 'ref'
        const id = activityText(row.id, 300) || uri.slice(7 + kind.length + 1)
        const label = activityText(row.title ?? row.label ?? id, 160) || id
        const detail = activityText(row.subtitle ?? '', 200)
        items.push({ uri, kind, id, label, detail })
        if (items.length >= 20) break
      }
      return { available: true, items }
    } catch (error) {
      if (error instanceof AlmaError && [404, 405, 501].includes(error.status)) return { available: false, items: [] }
      return { available: false, items: [] }
    }
  })
  // Strictly read-only compatibility self-check; never writes data or sends messages.
  orca.panels.handle('alma.compat.check', async (): Promise<AlmaCompatReport> => {
    const base = await baseUrl(orca)
    const probes: { key: string; label: string; required: boolean; path: string; validate?: (v: any) => boolean }[] = [
      { key: 'workspaces', label: '项目列表 (/api/workspaces)', required: true, path: '/api/workspaces?includeHiddenTemporary=true&includeWorktrees=true', validate: Array.isArray },
      { key: 'models', label: '模型列表 (/api/models)', required: true, path: '/api/models', validate: v => Array.isArray(v?.data) },
      { key: 'refs', label: '@ 引用搜索 (/api/refs/search)', required: false, path: '/api/refs/search?q=' },
      { key: 'skills', label: '技能库 (/api/skills)', required: false, path: '/api/skills' },
      { key: 'prompts', label: '提示词库 (/api/prompts)', required: false, path: '/api/prompts' },
      { key: 'search', label: '会话搜索 (/api/search/threads)', required: false, path: '/api/search/threads?q=a&limit=1&metadataOnly=1' },
      { key: 'todos', label: '会话待办 (/api/todos)', required: false, path: '/api/todos?threadId=compat-probe' },
      { key: 'usage', label: '用量统计 (/api/usage/stats)', required: false, path: '/api/usage/stats?period=day' }
    ]
    const items: AlmaCompatItem[] = await Promise.all(probes.map(async probe => {
      try {
        const data = await api<any>(base, probe.path, 'GET', undefined, 4500)
        if (probe.validate && !probe.validate(data)) {
          return { key: probe.key, label: probe.label, required: probe.required, status: probe.required ? 'unavailable' : 'degraded', detail: '响应格式不符合预期' }
        }
        return { key: probe.key, label: probe.label, required: probe.required, status: 'ok', detail: '只读探测通过' }
      } catch (error) {
        const detail = errorText(error).slice(0, 120)
        return {
          key: probe.key,
          label: probe.label,
          required: probe.required,
          status: probe.required ? 'unavailable' : 'degraded',
          detail: probe.required ? detail : `已自动降级：${detail}`
        }
      }
    }))
    return { baseUrl: base, checkedAt: Date.now(), items }
  })
  orca.panels.handle('alma.thread.create', async ({ title, workspaceId, model }) => {
    const base = await baseUrl(orca)
    const name = required(title, '标题')
    const scope = optional(workspaceId, '项目')
    const pick = optional(model, '模型')
    if (scope) {
      // Alma silently starts a chat outside a workspace it no longer knows: refuse before creating anything.
      const workspace = await api<any>(base, `/api/workspaces/${encodeURIComponent(scope)}`).catch(() => {
        throw new Error('项目不存在或已被删除，请刷新项目列表后重试')
      })
      if (!workspace?.id) throw new Error('项目不存在或已被删除，请刷新项目列表后重试')
    }
    const created = await api<any>(base, '/api/threads', 'POST', { title: name, ...(scope && { workspaceId: scope }), ...(pick && { model: pick }) })
    let thread = mapThread(created)
    if (scope && thread.workspaceId !== scope) {
      // Should not happen after the check above; move it rather than leave a stray chat behind.
      const moved = await api<any>(base, threadPath(thread.id), 'PUT', { workspaceId: scope }).catch(() => null)
      if (moved) thread = mapThread(moved)
      else throw new Error(`Alma 已创建会话，但未能放入所选项目（${thread.id}）。请刷新项目后移动它。`)
    }
    scheduleRefresh()
    return thread
  })
  // A text-only turn keeps the HTTP path: it is what every earlier version used, and it answers with
  // the model Alma really picked. Attachments cannot ride that route (it builds a single text part),
  // so those turns go over the thread socket with the parts Alma's own window sends.
  orca.panels.handle('alma.send', async ({ threadId, prompt, model, attachments, stagedAttachments, projectTaskTitle, tree }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    if (tree) {
      requireLocalAlma(base)
      const current = await api<any>(base, threadPath(id) + '?tail=1')
      if (current.id !== id || !current.workspaceId || !localProject(current)) throw new Error('会话已变动，请重新选择工作树。')
      const project = await api<any>(base, '/api/workspaces/' + encodeURIComponent(current.workspaceId))
      if (!localProject(project) || project.id !== current.workspaceId || project.path !== tree.path) throw new Error('会话项目已变动，请重新选择工作树。')
      await resolveTree(orca.host, tree)
    }
    const message = optional(prompt, '消息')
    const pick = optional(model, '模型')
    const paths = Array.isArray(attachments) ? attachments.filter(path => typeof path === 'string' && path.trim()) : []
    const tokens = Array.isArray(stagedAttachments) ? stagedAttachments.filter(tok => typeof tok === 'string' && tok.trim()) : []
    if (!message?.trim() && !paths.length && !tokens.length) throw new Error('消息不能为空')
    if (paths.length + tokens.length > 0) {
      if (paths.length + tokens.length > 10) throw new Error('一次最多附加 10 个文件')
      const files: AlmaAttachment[] = []
      for (const path of paths) {
        try {
          files.push(await inspectAttachment(path))
        } catch (error) {
          throw new Error(`${path}：${errorText(error)}`)
        }
      }
      pruneStagedImages()
      const stagedItems: { token: string; name: string; mediaType: string; bytes: Buffer }[] = []
      for (const token of tokens) {
        const entry = stagedImages.get(token)
        if (!entry) throw new Error('暂存图片已过期或已清除，请重新粘贴或改用本地路径附件')
        stagedItems.push({ token, name: entry.name, mediaType: entry.mediaType, bytes: entry.bytes })
      }
      const parts: object[] = message?.trim() ? [{ type: 'text', text: message.trim() }] : []
      for (const file of files) parts.push(await uploadAttachment(base, file))
      for (const item of stagedItems) {
        const uploaded = await upload<{ url?: unknown }>(base, '/api/attachments/image', item.bytes, { 'Content-Type': item.mediaType })
        if (typeof uploaded?.url !== 'string' || !uploaded.url) throw new Error(`Alma 未返回图片地址（${item.name}）`)
        parts.push({ type: 'file', mediaType: item.mediaType, url: uploaded.url, filename: item.name })
      }
      const current = await openSocket(base)
      // `tools: ['__auto__']` is the thread's own tool selection; without it Alma runs the turn bare.
      const data = {
        threadId: id,
        userMessage: { role: 'user', parts },
        tools: ['__auto__'],
        ...(pick && { model: pick }),
        userMessageMetadata: { sentAtTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
      }
      current.send(JSON.stringify({ type: 'generate_response', data }))
      for (const item of stagedItems) stagedImages.delete(item.token)
      tracked.add(id)
      threadChanged(id)
      scheduleRefresh()
      return { model: pick ?? null, steered: false }
    }
    // Alma answers 202 { ok, model } for a new turn, 200 { ok, steered } when folded into a running one,
    // and `model` is what it will really use: a project may restrict models and make it fall back.
    const result = await api<{ ok?: boolean; model?: string; steered?: boolean }>(base, threadPath(id) + '/send', 'POST', {
      text: message as string, ...(pick && { model: pick })
    })
    if (!result?.ok) throw new Error('Alma 未确认接收消息')
    const title = activityText(projectTaskTitle, 160)
    if (title) await trackDispatch(base, { kind: 'project', id, threadId: id, title, status: 'pending' })
    else if (isCurrentService(base)) tracked.add(id)
    threadChanged(id)
    scheduleRefresh()
    return { model: typeof result.model === 'string' && result.model ? result.model : null, steered: result.steered === true }
  })
  orca.panels.handle('alma.stop', async ({ threadId }) => {
    const id = required(threadId, '会话 ')
    const base = await baseUrl(orca)
    const current = await openSocket(base)
    current.send(JSON.stringify({ type: 'stop_generation', data: { threadId: id } }))
    threadChanged(id)
    scheduleRefresh()
    return { accepted: true }
  })
  orca.panels.handle('alma.thread.update', async ({ threadId, title, workspaceId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    const name = optional(title, '标题')
    const scope = optional(workspaceId, '项目')
    if (!name && !scope) throw new Error('没有要保存的更改')
    const data = mapThread(await api(base, threadPath(id), 'PUT', { ...(name && { title: name }), ...(scope && { workspaceId: scope }) }))
    scheduleRefresh()
    return data
  })
  // Alma titles the thread from its own messages with its tool model and answers the new title.
  orca.panels.handle('alma.thread.retitle', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    return retitleThread(base, id)
  })
  // Flags on the thread, the same writes Alma's own sidebar makes. `skipUpdatedAt` keeps a favorite
  // or a pin from jumping to the top of a recency list; unfavoriting also drops its favorite pin.
  orca.panels.handle('alma.thread.favorite', async ({ threadId, favorite }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    if (typeof favorite !== 'boolean') throw new Error('收藏状态无效')
    const body = favorite
      ? { isFavorited: true }
      : { isFavorited: false, isFavoritePinned: false, favoritePinnedOrder: null }
    const data = mapThread(await api(base, threadPath(id), 'PUT', { ...body, skipUpdatedAt: true }))
    scheduleRefresh()
    return data
  })
  orca.panels.handle('alma.thread.favoritePin', async ({ threadId, pinned, order }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    if (typeof pinned !== 'boolean') throw new Error('置顶状态无效')
    let favoriteOrder: number | null = null
    if (pinned) {
      if (typeof order !== 'number' || !Number.isInteger(order) || order < 1) throw new Error('置顶顺序无效')
      favoriteOrder = order
    }
    const data = mapThread(await api(base, threadPath(id), 'PUT', {
      isFavoritePinned: pinned, favoritePinnedOrder: favoriteOrder, skipUpdatedAt: true
    }))
    scheduleRefresh()
    return data
  })
  orca.panels.handle('alma.thread.sidebarPin', async ({ threadId, slot }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    const target = slot === null ? null : Number(slot)
    if (target !== null && (!Number.isInteger(target) || target < 1 || target > 3)) throw new Error('固定位置无效')
    // Alma answers { thread, replacedThreadId? }: replacing a full slot unpins the thread that held it.
    const data = await api<any>(base, threadPath(id) + '/sidebar-pin', 'PUT', { slot: target })
    const thread = mapThread(data?.thread || data)
    scheduleRefresh()
    return thread
  })
  orca.panels.handle('alma.thread.delete', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    if (!threadIdPattern.test(id)) throw new Error('会话 ID 无效')
    // Alma's DELETE is a soft delete: the thread moves to its recycle bin and can be restored there.
    await api<unknown>(base, threadPath(id), 'DELETE').catch((error: unknown) => {
      if (!missing(error)) throw error
      throw new Error('会话不存在或已被删除，无法移到回收站')
    })
    threadChanged(id)
    scheduleRefresh()
    return { threadId: id }
  })
  orca.panels.handle('alma.trash.list', async () => {
    const base = await baseUrl(orca)
    const data = await api<unknown>(base, '/api/trash/threads').catch((error: unknown) => {
      if (!missing(error)) throw error
      throw new Error('这个 Alma 版本不支持回收站')
    })
    const rows = data && typeof data === 'object' ? (data as { threads?: unknown }).threads : null
    if (!Array.isArray(rows)) throw new Error('Alma 返回的回收站列表无法读取')
    return { threads: rows.map(mapTrashedThread).filter((thread): thread is AlmaTrashedThread => thread !== null) }
  })
  orca.panels.handle('alma.trash.restore', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    if (!threadIdPattern.test(id)) throw new Error('会话 ID 无效')
    const data = await api<any>(base, `/api/trash/threads/${encodeURIComponent(id)}/restore`, 'POST').catch((error: unknown) => {
      if (missing(error)) throw new Error('回收站中没有这个会话，可能已被恢复或永久删除')
      if (conflict(error)) throw new Error('Alma 中已存在同 ID 的会话，无法恢复')
      throw error
    })
    const raw = data?.thread && typeof data.thread === 'object' ? data.thread : null
    if (!raw || typeof raw.id !== 'string' || !raw.id) throw new Error('Alma 返回的恢复结果无法读取')
    threadChanged(id)
    scheduleRefresh()
    return { threadId: id, thread: mapThread(raw) }
  })
  orca.panels.handle('alma.trash.purge', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    if (!threadIdPattern.test(id)) throw new Error('会话 ID 无效')
    // A 204 confirms the row is gone; there is nothing left to read back.
    await api<unknown>(base, `/api/trash/threads/${encodeURIComponent(id)}`, 'DELETE').catch((error: unknown) => {
      if (!missing(error)) throw error
      throw new Error('回收站中没有这个会话，可能已被恢复或永久删除')
    })
    scheduleRefresh()
    return { threadId: id }
  })
  const review = createReview(orca.host, () => baseUrl(orca))
  orca.panels.handle('alma.review.get', review.get)
  orca.panels.handle('alma.review.open', review.open)
  orca.panels.handle('alma.thread.open', async ({ threadId }) => {
    await openInAlma(required(threadId, '会话 '))
    return { opened: true }
  })
  // Branching copies the conversation up to and including the chosen message into a new thread.
  // Alma answers 201 with the whole new thread, which is what the panel switches to.
  orca.panels.handle('alma.message.branch', async ({ threadId, messageId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    const target = required(messageId, '消息 ')
    if (!messageIdPattern.test(target)) throw new Error('消息 ID 无效')
    const created = await api<any>(base, threadPath(id) + '/branch', 'POST', { targetMessageId: target }).catch((error: unknown) => {
      // Alma distinguishes a missing thread from a message that is not in it; keep both readable.
      if (!missing(error)) throw error
      throw new Error('这段会话或其消息已不存在，无法创建分支')
    })
    if (!created?.id) throw new Error('Alma 未返回新分支会话')
    threadChanged(created.id)
    scheduleRefresh()
    return mapThread(created)
  })
  // Versions are alternatives inside one message slot (a regenerate, an edit or a retry). Switching
  // moves the thread's active path; the panel re-reads the history it now shows.
  orca.panels.handle('alma.message.version', async ({ threadId, messageId, direction }) => {
    const base = await baseUrl(orca)
    const thread = required(threadId, '会话 ')
    const id = required(messageId, '消息 ')
    if (!messageIdPattern.test(id)) throw new Error('消息 ID 无效')
    if (direction !== 'prev' && direction !== 'next') throw new Error('切换方向无效')
    await api<{ activePath?: unknown }>(base, `/api/messages/${encodeURIComponent(id)}/switch-version`, 'POST', { direction }).catch((error: unknown) => {
      if (!missing(error)) throw error
      throw new Error('这条消息已不存在，请刷新会话')
    })
    threadChanged(thread)
    scheduleRefresh()
    return { changed: true }
  })
  // Regenerating goes over the thread socket, the same channel Alma's own window uses. `tools` is
  // required for an ordinary turn: without it Alma runs the turn with no tools at all, rather than
  // falling back to the thread's stored selection, so the auto sentinel keeps the normal behavior.
  orca.panels.handle('alma.message.regenerate', async ({ threadId, messageId, model }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ')
    const target = optional(messageId, '消息')
    if (target && !messageIdPattern.test(target)) throw new Error('消息 ID 无效')
    const pick = optional(model, '模型')
    const current = await openSocket(base)
    const data = {
      threadId: id,
      userMessage: null,
      ...(target ? { retryOfMessageId: target } : { regenerate: true }),
      tools: ['__auto__'],
      ...(pick && { model: pick })
    }
    current.send(JSON.stringify({ type: 'generate_response', data }))
    tracked.add(id)
    threadChanged(id)
    scheduleRefresh()
    return { model: pick ?? null, steered: false }
  })
  orca.panels.handle('alma.project.create', async ({ name, path }) => {
    const base = await baseUrl(orca)
    const title = required(name, '项目名').trim()
    const given = optional(path, '项目路径')
    let dir = projectPath(title, given)
    await mkdir(dir, { recursive: true })
    let created: Promise<unknown> = api(base, '/api/workspaces', 'POST', { name: title, path: dir })
    if (!given) {
      // The default folder is taken by an earlier project of the same name: take the next free one.
      created = created.catch(async (error: unknown) => {
        if (!conflict(error)) throw error
        for (let attempt = 2; attempt <= 9; attempt++) {
          dir = `${projectPath(title)}-${attempt}`
          try {
            await mkdir(dir, { recursive: true })
            return await api(base, '/api/workspaces', 'POST', { name: title, path: dir })
          } catch (retryError) {
            if (!conflict(retryError) || attempt === 9) throw retryError
          }
        }
        throw error
      })
    }
    const workspace = mapWorkspace(await created)
    scheduleRefresh()
    return workspace
  })

  orca.panels.handle('alma.project.info', async ({ workspaceId }) => {
    return getProjectInfo(await baseUrl(orca), required(workspaceId, '项目 '))
  })
  // The task graph and its writes. Every write validates its own inputs before any request, resolves
  // the workspace directory the same way a read does, maps Alma's English refusals, refreshes the
  // catalog, and returns either a narrow result or the re-read plan.
  orca.panels.handle('alma.plan', async ({ workspaceId }) => getPlan(await baseUrl(orca), required(workspaceId, '项目 ')))
  orca.panels.handle('alma.plan.claim', async ({ workspaceId }) => {
    const result = await claimPlan(await baseUrl(orca), required(workspaceId, '项目 '))
    scheduleRefresh()
    return result
  })
  orca.panels.handle('alma.plan.submit', async ({ workspaceId, ref, report }) => {
    const id = required(workspaceId, '项目 ')
    const result = await submitPlan(
      await baseUrl(orca),
      id,
      planRef(ref),
      planBody(report, '报告内容', 20000)
    )
    scheduleRefresh()
    return result
  })
  orca.panels.handle('alma.plan.review', async ({ workspaceId, ref, verdict, notes }) => {
    const id = required(workspaceId, '项目 ')
    if (verdict !== 'passed' && verdict !== 'needs_changes') throw new Error('评审结论无效')
    // Notes are required only for `needs_changes`; for `passed` they may be left out entirely.
    const note = planBody(notes, '评审意见', 20000, verdict === 'needs_changes')
    const result = await reviewPlan(await baseUrl(orca), id, planRef(ref), verdict, note)
    scheduleRefresh()
    return result
  })
  orca.panels.handle('alma.plan.blocked', async ({ workspaceId, ref, blocked, reason }) => {
    const id = required(workspaceId, '项目 ')
    if (typeof blocked !== 'boolean') throw new Error('受阻状态无效')
    // A reason is required to block; unblocking carries none and Alma would ignore one.
    const why = blocked ? planBody(reason, '受阻原因', 500) : ''
    const plan = await blockedPlan(await baseUrl(orca), id, planRef(ref), blocked, why)
    scheduleRefresh()
    return plan
  })
  orca.panels.handle('alma.plan.resolve', async ({ workspaceId, report }) => {
    const result = await resolvePlan(
      await baseUrl(orca),
      required(workspaceId, '项目 '),
      planBody(report, '返工报告', 20000)
    )
    scheduleRefresh()
    return result
  })
  orca.panels.handle('alma.plan.reset', async ({ workspaceId }) => {
    const plan = await resetPlan(await baseUrl(orca), required(workspaceId, '项目 '))
    scheduleRefresh()
    return plan
  })
  orca.panels.handle('alma.plan.archive', async ({ workspaceId }) => {
    const result = await archivePlan(await baseUrl(orca), required(workspaceId, '项目 '))
    scheduleRefresh()
    return result
  })
  // The card is the user's own note about the project; writing it is the same PUT Alma's card UI makes,
  // and an empty brief and focus clear it. `resume` links are checked against `alma://kind/id`.
  orca.panels.handle('alma.project.card.save', async ({ workspaceId, brief, focus, resume }) => {
    const base = await baseUrl(orca)
    const id = required(workspaceId, '项目 ')
    if (typeof brief !== 'string' || typeof focus !== 'string') throw new Error('项目卡片必须是文本')
    const links: AlmaProjectResume[] = Array.isArray(resume)
      ? resume.slice(0, 20).flatMap(item => {
          const uri = typeof item?.uri === 'string' ? item.uri.trim() : ''
          if (!uri) return []
          if (!resumeUri.test(uri)) throw new Error(`恢复链接无效：${uri.slice(0, 80)}`)
          return [{ uri, label: text(item.label).trim() || uri, note: text(item.note).trim() }]
        })
      : []
    const body = { brief: brief.trim(), focus: focus.trim(), resume: links }
    await api(base, `/api/workspaces/${encodeURIComponent(id)}/project-card`, 'PUT', body).catch((error: unknown) => {
      throw missing(error) ? new Error('项目不存在或已被删除') : error
    })
    return getProjectInfo(base, id)
  })
  // The run configuration is replaced wholesale by Alma, so this reads the current one and merges the
  // fields the panel edits: a member it does not know (a completion template, say) survives the write.
  orca.panels.handle('alma.project.config.save', async ({ workspaceId, preferredAgents, preferredSkills, defaultModel, defaultReasoningEffort, restricted }) => {
    const base = await baseUrl(orca)
    const id = required(workspaceId, '项目 ')
    const list = (value: unknown, name: string): string[] | undefined => {
      if (value === undefined) return undefined
      if (!Array.isArray(value)) throw new Error(`${name}必须是列表`)
      return [...new Set(value.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean))].slice(0, 100)
    }
    // Start from Alma's raw configuration so fields the panel does not edit ride along untouched.
    const next = await readRawProjectConfig(base, id)
    const currentRestricted = next.restricted && typeof next.restricted === 'object' && !Array.isArray(next.restricted)
      ? next.restricted as Record<string, unknown>
      : {}
    const agents = list(preferredAgents, '常驻协作者')
    const skills = list(preferredSkills, '偏好技能')
    if (agents !== undefined) { if (agents.length) next.preferredAgents = agents; else delete next.preferredAgents }
    if (skills !== undefined) { if (skills.length) next.preferredSkills = skills; else delete next.preferredSkills }
    if (defaultModel !== undefined) {
      if (typeof defaultModel !== 'string') throw new Error('默认模型必须是文本')
      if (defaultModel.trim()) next.defaultModel = defaultModel.trim()
      else delete next.defaultModel
    }
    if (defaultReasoningEffort !== undefined) {
      const effort = typeof defaultReasoningEffort === 'string' ? defaultReasoningEffort.trim() : ''
      if (effort && !['minimal', 'low', 'medium', 'high'].includes(effort)) throw new Error('思考强度无效')
      if (effort) next.defaultReasoningEffort = effort
      else delete next.defaultReasoningEffort
    }
    if (restricted !== undefined) {
      if (!restricted || typeof restricted !== 'object') throw new Error('权限边界必须是对象')
      const tools = list(restricted.tools, '允许的工具')
      const models = list(restricted.models, '允许的模型')
      const agentIds = list(restricted.agents, '允许的 agent')
      const servers = list(restricted.mcpServers, '允许的 MCP 服务器')
      const boundary = {
        ...currentRestricted,
        ...(tools !== undefined && { tools }),
        ...(models !== undefined && { models }),
        ...(agentIds !== undefined && { agents: agentIds }),
        ...(servers !== undefined && { mcpServers: servers })
      }
      next.restricted = boundary
    }
    await api(base, `/api/workspaces/${encodeURIComponent(id)}/project-config`, 'PUT', next).catch((error: unknown) => {
      throw missing(error) ? new Error('项目不存在或已被删除') : error
    })
    return getProjectInfo(base, id)
  })
  // The agent runtime as Alma's Agents view reads it: discovered CLIs, managed profiles, task counts.
  orca.panels.handle('alma.agents', async () => {
    const base = await baseUrl(orca)
    const [agents, settings] = await Promise.all([
      api<{ discovered?: unknown; stats?: unknown; running?: unknown; recent?: unknown }>(base, '/api/agents'),
      api<{ agents?: { profiles?: unknown } }>(base, '/api/settings').catch(() => null)
    ])
    return mapAgents(agents?.discovered, settings?.agents?.profiles, agents?.stats, agents?.running, agents?.recent)
  })
  orca.panels.handle('alma.agents.task', async ({ taskId }) => {
    const base = await baseUrl(orca)
    return getAgentTask(base, required(taskId, '任务 ID '))
  })
  orca.panels.handle('alma.agents.resume', async ({ taskId }) => {
    const base = await baseUrl(orca)
    return resumeAgentTask(base, required(taskId, '任务 ID '))
  })
  // Alma's skill library: the list plus the folder where personal skills go.
  orca.panels.handle('alma.skills', async ({ workspacePath }) => {
    const base = await baseUrl(orca)
    return getSkills(base, optional(workspacePath, '项目路径'))
  })
  orca.panels.handle('alma.skill', async ({ id }) => {
    const base = await baseUrl(orca)
    const skillId = required(id, '技能 ID ')
    const skill = await api<any>(base, `/api/skills/${encodeURIComponent(skillId)}`).catch((error: unknown) => {
      throw missing(error) ? new Error('技能不存在或已被删除') : error
    })
    return mapSkillDetail(skill)
  })
  // Alma's own skills screen only writes `enabled` and `sortOrder` per skill; the panel toggles the
  // first, and re-reads the list afterwards so it shows what Alma stored.
  orca.panels.handle('alma.skill.toggle', async ({ id, enabled }) => {
    const base = await baseUrl(orca)
    const skillId = required(id, '技能 ID ')
    if (typeof enabled !== 'boolean') throw new Error('启用状态必须是布尔值')
    const skill = await api<any>(base, `/api/skills/${encodeURIComponent(skillId)}`, 'PUT', { enabled }).catch((error: unknown) => {
      throw missing(error) ? new Error('技能不存在或已被删除') : error
    })
    const mapped = mapSkill(skill)
    if (!mapped) throw new Error('Alma 返回的技能无法读取')
    return mapped
  })
  orca.panels.handle('alma.skills.refresh', async ({ workspacePath }) => {
    const base = await baseUrl(orca)
    const result = await api<{ skills?: unknown }>(base, '/api/skills/refresh', 'POST', json({ workspacePath: optional(workspacePath, '项目路径') }))
    return mapSkills(result?.skills)
  })
  // Alma's prompt library: read on every open, and the three writes its own screen makes.
  orca.panels.handle('alma.prompts', async () => {
    const base = await baseUrl(orca)
    return getPrompts(base)
  })
  orca.panels.handle('alma.prompt.save', async ({ id, name, content }) => {
    const base = await baseUrl(orca)
    return savePrompt(base, { id: optional(id, '提示词 ID'), name, content })
  })
  orca.panels.handle('alma.prompt.delete', async ({ id }) => {
    const base = await baseUrl(orca)
    await deletePrompt(base, required(id, '提示词 ID '))
    return { deleted: true as const }
  })
  // Alma's gallery cache: one page of thumbnails, read-only. The bytes come separately through
  // alma.attachment.image, so no absolute path ever reaches the panel.
  orca.panels.handle('alma.gallery', async input => getGallery(await baseUrl(orca), input))
  // Alma as a background agent: read what it runs and what it waits on, dispatch new work, stop a
  // run, and settle the approvals it raised.
  orca.panels.handle('alma.orchestration', async () => {
    const base = await baseUrl(orca)
    return getOrchestration(base)
  })
  // The three 总览 counters are their own read, on open and on refresh, never on the run poll.
  orca.panels.handle('alma.overview', async () => getOverview(await baseUrl(orca)))
  orca.panels.handle('alma.personal.dispatch', async ({ title, task, model }) => {
    const base = await baseUrl(orca)
    const run = await dispatchPersonal(base, { title, task, model })
    await trackDispatch(base, { kind: 'personal', id: run.id, threadId: run.threadId, title: activityText(run.title, 160), status: 'pending' })
    return run
  })
  orca.panels.handle('alma.personal.stop', async ({ runId }) => {
    const base = await baseUrl(orca)
    return { stopped: await stopPersonalRun(base, required(runId, '运行 ID ')) }
  })
  orca.panels.handle('alma.personal.steer', async ({ runId, text }) => {
    const base = await baseUrl(orca)
    return { ok: await steerPersonalRun(base, required(runId, '运行 ID '), text) }
  })
  orca.panels.handle('alma.personal.decide', async ({ id, approve }) => {
    const base = await baseUrl(orca)
    const approvalId = required(id, '批准 ID ')
    if (typeof approve !== 'boolean') throw new Error('决定必须是布尔值')
    await decidePersonalApproval(base, approvalId, approve)
    return { ok: true as const }
  })
  // Alma's scheduled agents: read the jobs, switch one on or off, start one now, read its history.
  orca.panels.handle('alma.routines', async () => {
    const base = await baseUrl(orca)
    return getRoutines(base)
  })
  orca.panels.handle('alma.routine.toggle', async ({ id, enabled }) => {
    const base = await baseUrl(orca)
    const routineId = required(id, '例行任务 ID ')
    if (typeof enabled !== 'boolean') throw new Error('启用状态必须是布尔值')
    return toggleRoutine(base, routineId, enabled)
  })
  orca.panels.handle('alma.routine.run', async ({ id }) => {
    const base = await baseUrl(orca)
    return runRoutine(base, required(id, '例行任务 ID '))
  })
  orca.panels.handle('alma.routine.runs', async ({ id, limit }) => {
    const base = await baseUrl(orca)
    return getRoutineRuns(base, required(id, '例行任务 ID '), limit)
  })
  // Creating, editing and deleting a routine. Each success refreshes the catalog, as every other
  // write does; the panel re-reads the job list itself.
  orca.panels.handle('alma.routine.create', async input => {
    const base = await baseUrl(orca)
    const routine = await createRoutine(base, input)
    scheduleRefresh()
    return routine
  })
  orca.panels.handle('alma.routine.update', async input => {
    const base = await baseUrl(orca)
    const routine = await updateRoutine(base, input)
    scheduleRefresh()
    return routine
  })
  orca.panels.handle('alma.routine.delete', async ({ id }) => {
    const base = await baseUrl(orca)
    const removed = await deleteRoutine(base, required(id, '例行任务 ID ').trim())
    scheduleRefresh()
    return removed
  })
  // Alma's autonomous heartbeat: read whether it is alive and its schedule, then save the fields
  // the person changed. The panel validates first because Alma does not.
  orca.panels.handle('alma.heartbeat', async () => {
    const base = await baseUrl(orca)
    return getHeartbeat(base)
  })
  orca.panels.handle('alma.heartbeat.set', async input => {
    const base = await baseUrl(orca)
    return setHeartbeat(base, input)
  })
  orca.panels.handle('alma.connections', async () => getConnections(await baseUrl(orca)))
  // Alma's plugins and prompt apps, two independent read-only sources. One failing source answers
  // an unavailable section rather than failing the request.
  orca.panels.handle('alma.extensions', async () => getExtensions(await baseUrl(orca)))
  // Alma's task boards: the list with counts, one board's cards, and a card's own writes.
  orca.panels.handle('alma.boards', async () => {
    const base = await baseUrl(orca)
    return getBoards(base)
  })
  orca.panels.handle('alma.board.create', async input => {
    const base = await baseUrl(orca)
    return createAlmaBoard(base, input)
  })
  orca.panels.handle('alma.board.rename', async input => {
    const base = await baseUrl(orca)
    return renameAlmaBoard(base, input)
  })
  orca.panels.handle('alma.board.delete', async ({ boardId }) => {
    const base = await baseUrl(orca)
    return removeAlmaBoard(base, boardId)
  })
  orca.panels.handle('alma.board.cards', async ({ boardId }) => {
    const base = await baseUrl(orca)
    return getBoardCards(base, boardId)
  })
  orca.panels.handle('alma.board.move', async input => {
    const base = await baseUrl(orca)
    return moveBoardCard(base, input)
  })
  orca.panels.handle('alma.board.run', async ({ cardId }) => {
    const base = await baseUrl(orca)
    return runBoardCard(base, cardId)
  })
  orca.panels.handle('alma.board.send', async input => {
    const base = await baseUrl(orca)
    return sendBoardCard(base, input)
  })
  orca.panels.handle('alma.board.remove', async ({ cardId }) => {
    const base = await baseUrl(orca)
    return removeBoardCard(base, cardId)
  })
  orca.panels.handle('alma.board.edit', async input => {
    const base = await baseUrl(orca)
    return editBoardCard(base, input)
  })
  orca.panels.handle('alma.board.add', async input => {
    const base = await baseUrl(orca)
    return addBoardCard(base, input)
  })
  // Herdr's swarms, read-only: the roster, its counts, and whether herdr is reachable.
  orca.panels.handle('alma.swarms', async () => {
    const base = await baseUrl(orca)
    return getSwarms(base)
  })
  // One swarm's members and recent board posts: a read, loaded only when the row is expanded.
  orca.panels.handle('alma.swarm.detail', async ({ swarmId }) => {
    const base = await baseUrl(orca)
    return getSwarmDetail(base, swarmId)
  })
  // The one swarm write: post a message to that swarm's board as the person.
  orca.panels.handle('alma.swarm.post', async input => {
    const base = await baseUrl(orca)
    return postSwarmMessage(base, input)
  })
  orca.panels.handle('alma.herdr.workspaces', async () => {
    const base = await baseUrl(orca)
    return getHerdrWorkspaces(base)
  })
  orca.panels.handle('alma.herdr.sleeping', async () => {
    const base = await baseUrl(orca)
    return getHerdrSleeping(base)
  })
  orca.panels.handle('alma.herdr.wake', async input => {
    const base = await baseUrl(orca)
    return wakeHerdr(base, input)
  })
  orca.panels.handle('alma.herdr.followTargets', async () => {
    const base = await baseUrl(orca)
    return getHerdrFollowTargets(base)
  })
  orca.panels.handle('alma.herdr.new', async input => {
    const base = await baseUrl(orca)
    return launchHerdrChat(base, input)
  })
  orca.panels.handle('alma.herdr.read', async ({ paneId }) => {
    const base = await baseUrl(orca)
    return readHerdrPane(base, paneId)
  })
  orca.panels.handle('alma.herdr.keys', async input => {
    const base = await baseUrl(orca)
    return sendHerdrKeys(base, input)
  })
  orca.panels.handle('alma.herdr.run', async input => {
    const base = await baseUrl(orca)
    return runHerdrCommand(base, input)
  })
  orca.panels.handle('alma.herdr.send', async input => {
    const base = await baseUrl(orca)
    return sendHerdrTask(base, input)
  })
  orca.panels.handle('alma.herdr.answer', async input => {
    const base = await baseUrl(orca)
    return answerHerdrPrompt(base, input)
  })
  orca.panels.handle('alma.herdr.close', async ({ paneId }) => {
    const base = await baseUrl(orca)
    return closeHerdrChat(base, paneId)
  })
  orca.panels.handle('alma.herdr.follow', async input => {
    const base = await baseUrl(orca)
    return followHerdrChat(base, input)
  })
  // Alma's memory store: a page of it, a semantic search, and manual writes.
  orca.panels.handle('alma.memories', async ({ limit, offset }) => {
    const base = await baseUrl(orca)
    return getMemories(base, limit, offset)
  })
  orca.panels.handle('alma.memories.search', async ({ query, limit }) => {
    const base = await baseUrl(orca)
    return searchMemories(base, query, limit)
  })
  // Read-only: never embeds, writes or changes the configured model.
  orca.panels.handle('alma.memory.embedding', async () => getMemoryEmbedding(await baseUrl(orca)))
  orca.panels.handle('alma.memory.create', async input => {
    const base = await baseUrl(orca)
    return createMemory(base, input)
  })
  orca.panels.handle('alma.memory.update', async input => {
    const base = await baseUrl(orca)
    return updateMemory(base, input)
  })
  orca.panels.handle('alma.memory.delete', async ({ id }) => {
    const base = await baseUrl(orca)
    return deleteMemory(base, id)
  })
  // Context usage is per model: without one Alma answers 400, so fall back to the thread's own model,
  // which is what a normal turn would use.
  orca.panels.handle('alma.thread.context', async ({ threadId, model }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    let chosen = optional(model, '模型') || ''
    if (!chosen) {
      const thread = await api<any>(base, threadPath(id)).catch((error: unknown) => {
        throw missing(error) ? new Error('会话不存在或已被删除') : error
      })
      chosen = text(thread?.model).trim()
    }
    if (!chosen) throw new Error('这个会话还没有模型')
    const usage = await api<any>(base, `${threadPath(id)}/context-usage?model=${encodeURIComponent(chosen)}`).catch((error: unknown) => {
      throw missing(error) ? new Error('会话不存在或已被删除') : error
    })
    const number = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0
    return {
      usagePercent: Math.min(100, number(usage?.usagePercent)),
      totalTokens: Math.trunc(number(usage?.totalTokens)),
      contextWindow: Math.trunc(number(usage?.contextWindow)),
      outputReserve: Math.trunc(number(usage?.outputReserve))
    } satisfies AlmaContextUsage
  })
  // Read-only supervision: the run state, diff, file writes, live subagents and missions of one
  // thread, each bounded. Nothing here writes to Alma; every call is a GET.
  orca.panels.handle('alma.thread.activity', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    return getThreadActivity(base, id)
  })
  // Read-only traces: Alma's own per-turn records for a thread, and the steps inside one turn. Both
  // are GETs; nothing here writes, and a turn with no step detail is an empty list.
  orca.panels.handle('alma.thread.traces', async ({ threadId, limit }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    return getThreadTraces(base, id, limit)
  })
  orca.panels.handle('alma.trace.steps', async ({ traceId }) => {
    const base = await baseUrl(orca)
    const id = required(traceId, '追踪 ID ')
    return getTraceSteps(base, id)
  })
  // The three writes the popover offers on a goal or a loop. Each needs an existing goal or loop;
  // nothing here creates one, and each returns what Alma answered so the panel can confirm it.
  orca.panels.handle('alma.thread.goal.paused', async ({ threadId, paused }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    return setThreadGoalPaused(base, id, !!paused)
  })
  orca.panels.handle('alma.thread.goal.clear', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    return clearThreadGoal(base, id)
  })
  orca.panels.handle('alma.thread.loop.stop', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    return stopThreadLoop(base, id)
  })
  // Every loop Alma's timer is running, across threads. One read; nothing is written here.
  orca.panels.handle('alma.loops', async () => getLoops(await baseUrl(orca)))
  // Every MCP server Alma has configured, with its live counters, tools and resources. Read-only;
  // the config, tool schemas and resource annotations are dropped in the worker.
  orca.panels.handle('alma.mcp.servers', async () => getMcpServers(await baseUrl(orca)))
  // One MCP resource's content, by server and uri. Read-only; a binary blob never crosses, only its
  // size does.
  orca.panels.handle('alma.mcp.resource', async ({ server, uri }) => {
    const base = await baseUrl(orca)
    const name = required(server, '服务器')
    const address = required(uri, '资源地址')
    return getMcpResource(base, name, address)
  })
  // Alma's model providers and the models each offers. Read-only; the api keys, base URLs, headers
  // and account ids are dropped in the worker.
  orca.panels.handle('alma.providers', async () => getProviders(await baseUrl(orca)))
  // Alma's rearview ledger: its counts, the whole ledger's totals and the newest rows. Read-only;
  // the ledger itself carries no prompt, output, argument or identity.
  orca.panels.handle('alma.rearview', async () => getRearview(await baseUrl(orca)))
  // Creating a goal and starting a loop. Both refuse empty text before any request; the loop's
  // interval is clamped the way Alma clamps it. Todos stay read-only.
  orca.panels.handle('alma.thread.goal.set', async ({ threadId, condition, edit }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    const value = text(condition).trim()
    if (!value) throw new Error('目标条件不能为空')
    return setThreadGoal(base, id, value, edit === true)
  })
  orca.panels.handle('alma.thread.loop.start', async ({ threadId, prompt, intervalMs }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    const value = text(prompt).trim()
    if (!value) throw new Error('循环提示词不能为空')
    return startThreadLoop(base, id, value, intervalMs)
  })
  orca.panels.handle('alma.thread.todos', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    return getThreadTodos(base, id)
  })
  // Compaction summarises with a model, so it takes far longer than a read; the frame allows 120 s and
  // this stops just short of it, so its own error reaches the panel instead of a bare bridge timeout.
  orca.panels.handle('alma.thread.compact', async ({ threadId }) => {
    const base = await baseUrl(orca)
    const id = required(threadId, '会话 ID ')
    const result = await api<any>(base, `${threadPath(id)}/compact`, 'POST', {}, 110000).catch((error: unknown) => {
      throw missing(error) ? new Error('会话不存在或已被删除') : error
    })
    const count = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? Math.trunc(Number(value)) : 0
    return {
      success: result?.success === true,
      compactedCount: count(result?.compactedCount),
      savedTokens: count(result?.savedTokens),
      code: typeof result?.code === 'string' ? result.code : null,
      error: typeof result?.error === 'string' ? result.error : null
    } satisfies AlmaCompactResult
  })
  // Alma's usage screen: a read-only total for one period. The period is checked here because Alma
  // silently ignores an unknown one and would answer with all time.
  orca.panels.handle('alma.usage', async ({ period }) => {
    const base = await baseUrl(orca)
    if (!usagePeriods.has(period)) throw new Error(`用量周期无效：${text(period) || '（空）'}`)
    return getUsage(base, period)
  })
  // Alma's lifetime compression savings for the usage dialog's 节省 section. Both reads are
  // best-effort, so this request resolves even when Alma's stats stores are not running.
  orca.panels.handle('alma.savings', async () => getSavings(await baseUrl(orca)))
  // Alma's local data footprint and cloud-sync state for the usage dialog's 存储 section. The
  // storage total is required; the sync state degrades to unavailable instead of failing the read.
  orca.panels.handle('alma.storage', async () => getStorage(await baseUrl(orca)))
  // Read-only: Alma's own current state — fatigue and its level word, day/night, and the emotion
  // base file's mood and energy. Every field may be missing or null; the panel draws only what Alma
  // actually answered.
  orca.panels.handle('alma.vitals', async () => getVitals(await baseUrl(orca)))

  orca.panels.handle('alma.approvals', async () => {
    const base = await baseUrl(orca)
    const rows = await api<unknown>(base, '/api/handoff/tool-approvals')
    if (!Array.isArray(rows)) throw new Error('Alma 返回的审批列表无法读取')
    return rows.map(mapApproval).filter((approval): approval is AlmaApproval => approval !== null)
  })
  orca.panels.handle('alma.approval.respond', async ({ requestId, action, reason }) => {
    const base = await baseUrl(orca)
    const id = required(requestId, '审批 ')
    if (!approvalIdPattern.test(id)) throw new Error('审批 ID 无效')
    const choice = action as AlmaApprovalAction
    if (!approvalActions.has(choice)) throw new Error('审批动作无效')
    const note = optional(reason, '理由')
    try {
      // Alma reads `response.action`; `reason` only travels with deny_with_reason (it trims it itself).
      const result = await api<{ ok?: boolean }>(base, '/api/handoff/tool-approvals', 'POST', {
        requestId: id,
        response: { action: choice, ...(note && { reason: note.slice(0, 800) }) }
      })
      if (result?.ok !== true) throw new Error('Alma 未确认这次审批')
      return { ok: true }
    } catch (error) {
      if (conflict(error)) throw new Error('该审批已处理或已过期')
      throw error
    }
  })

  // The plugin's own project-level rules. Every read and write proves the workspace with Alma first;
  // `rule.add` accepts only a catalog id, so no command text can be invented over the bridge. State is
  // scoped to the configured service; a write that names another service is refused, and a change is
  // only broadcast while that service is still the configured one.
  orca.panels.handle('alma.approval.rules', async ({ workspaceId, service: claimed }) => {
    const base = await baseUrl(orca)
    const service = claimedService(claimed, base)
    const workspace = await approvalWorkspace(base, workspaceId)
    return publicApprovalRules(service, workspace, await loadApprovalPolicy(orca))
  })
  orca.panels.handle('alma.approval.rule.add', async ({ workspaceId, operation, service: claimed }) => {
    const base = await baseUrl(orca)
    const service = claimedService(claimed, base)
    if (!approvalShellSupported) throw new Error('当前系统不支持固定 POSIX 命令规则')
    const workspace = await approvalWorkspace(base, workspaceId)
    const operationId = required(operation, '操作 ').trim()
    const chosen = approvalOperationById.get(operationId)
    if (!chosen) throw new Error('不支持的操作；只能添加固定的只读项目命令')
    const state = await updateApprovalPolicy(orca, policy => {
      const project = approvalProject(policy, service, workspace.id)
      const existing = project.rules.find(rule => rule.kind === 'operation' && rule.operation === chosen.id)
      if (existing) {
        // Re-adding an operation whose rule points at an old directory refreshes the rule to Alma's
        // current verified path instead of leaving a dead rule that can never match.
        if (existing.path !== workspace.path) {
          existing.path = workspace.path
          existing.createdAt = Date.now()
        }
      } else {
        if (project.rules.filter(rule => rule.kind === 'operation').length >= approvalOperationLimit) {
          throw new Error('这个项目的固定命令规则已满')
        }
        project.rules.push({ kind: 'operation', id: newApprovalRuleId(policy, service, workspace.id), operation: chosen.id, path: workspace.path, createdAt: Date.now() })
      }
      project.updatedAt = Date.now()
      return publicApprovalRules(service, workspace, policy)
    })
    if (isCurrentService(base)) orca.panels.post('alma.approval.rules.changed', json(state))
    return state
  })
  // Remember one real pending bash request as a stored command rule. The request is read from Alma's
  // authoritative pending list and must pass the same local/bash/medium/non-write gate as automatic
  // approval; the project comes from the request's own thread, never from the panel. The text is saved
  // verbatim and matched byte for byte later. Creating the rule does not answer the request: only an
  // explicit second click (`approveRequest`) posts the one `allow_once` for this request.
  orca.panels.handle('alma.approval.rule.remember', async ({ requestId, approveRequest, service: claimed }) => {
    const base = await baseUrl(orca)
    const service = claimedService(claimed, base)
    if (!approvalShellSupported) throw new Error('当前系统不支持固定 POSIX 命令规则')
    if (approveRequest !== undefined && typeof approveRequest !== 'boolean') throw new Error('允许一次标志必须是布尔值')
    const id = required(requestId, '审批 ').trim()
    if (!approvalIdPattern.test(id)) throw new Error('审批 ID 无效')
    const rows = await api<unknown>(base, '/api/handoff/tool-approvals').catch(() => null)
    if (!Array.isArray(rows)) throw new Error('Alma 返回的审批列表无法读取')
    const row = rows.find((item: any) => text(item?.requestId).trim() === id)
    if (!row) throw new Error('该审批已处理或已过期，无法记住')
    const candidate = approvalCandidate(row)
    if (!candidate) throw new Error('这条请求不能记住：只支持本机来源、bash、medium 风险且非写入的请求')
    const command = normalizeApprovalCommand(candidate.command)
    if (!command) throw new Error('命令为空、含换行或控制字符、或超过 2000 字符，不能记住')
    // The request's own thread proves the project; a request from another project is remembered there,
    // not in whichever project the panel happens to show.
    const thread = await approvalThread(base, candidate.threadId)
    const workspaceId = text(thread?.workspaceId).trim()
    if (!thread || !isApprovalWorkspaceId(workspaceId)) throw new Error('这条审批没有可验证的项目，不能记住')
    const workspace = await approvalWorkspace(base, workspaceId)
    const state = await updateApprovalPolicy(orca, policy => {
      const project = approvalProject(policy, service, workspace.id)
      const existing = project.rules.find(rule => rule.kind === 'command' && rule.command === command)
      if (existing) {
        // The same exact text is one rule; keep its id and refresh the display path.
        existing.path = workspace.path
        existing.createdAt = Date.now()
      } else {
        if (project.rules.filter(rule => rule.kind === 'command').length >= approvalCommandLimit) throw new Error('这个项目的记住命令已达上限')
        project.rules.push({
          kind: 'command', id: newApprovalRuleId(policy, service, workspace.id), command, path: workspace.path, createdAt: Date.now()
        })
      }
      // Remembering this request is a request to answer the same text from now on; the project switch
      // is turned on so the saved rule actually takes effect.
      project.enabled = true
      project.updatedAt = Date.now()
      return publicApprovalRules(service, workspace, policy)
    })
    let approved = false
    let failure = ''
    if (approveRequest === true) {
      // The setting may have moved between the rule write and the answer; never answer the old service.
      const current = await baseUrl(orca).then(serviceKey).catch(() => '')
      if (current !== service) {
        failure = 'Alma 服务地址已更改，保持人工批准'
      } else {
        try {
          const result = await api<{ ok?: boolean }>(base, '/api/handoff/tool-approvals', 'POST', {
            requestId: id,
            response: { action: 'allow_once' }
          })
          if (result?.ok !== true) failure = 'Alma 未确认这次允许'
          else {
            approved = true
            pendingApprovals.delete(id)
            paintStatus()
          }
        } catch (error) {
          if (conflict(error)) {
            approved = true
            pendingApprovals.delete(id)
            paintStatus()
          } else {
            failure = `规则已记住，但这一次没有允许：${errorText(error).slice(0, 200)}`
          }
        }
      }
    }
    if (isCurrentService(base)) {
      orca.panels.post('alma.approval.rules.changed', json(state))
      if (approved) orca.panels.post('alma.approval.resolved', json({ requestId: id, approved: true, action: 'allow_once' }))
    }
    return { rules: state, approved, ...(failure && { error: failure }) }
  })
  orca.panels.handle('alma.approval.rule.remove', async ({ workspaceId, ruleId, service: claimed }) => {
    const base = await baseUrl(orca)
    const service = claimedService(claimed, base)
    const workspace = await approvalWorkspace(base, workspaceId)
    const id = required(ruleId, '规则 ').trim()
    if (!approvalRuleIdPattern.test(id)) throw new Error('规则 ID 无效')
    const state = await updateApprovalPolicy(orca, policy => {
      const project = approvalProject(policy, service, workspace.id)
      const before = project.rules.length
      project.rules = project.rules.filter(rule => rule.id !== id)
      if (project.rules.length !== before) project.updatedAt = Date.now()
      return publicApprovalRules(service, workspace, policy)
    })
    if (isCurrentService(base)) orca.panels.post('alma.approval.rules.changed', json(state))
    return state
  })
  orca.panels.handle('alma.approval.rules.enable', async ({ workspaceId, enabled, service: claimed }) => {
    const base = await baseUrl(orca)
    const service = claimedService(claimed, base)
    const workspace = await approvalWorkspace(base, workspaceId)
    if (typeof enabled !== 'boolean') throw new Error('启用状态必须是布尔值')
    const state = await updateApprovalPolicy(orca, policy => {
      const project = approvalProject(policy, service, workspace.id)
      project.enabled = enabled
      project.updatedAt = Date.now()
      return publicApprovalRules(service, workspace, policy)
    })
    if (isCurrentService(base)) orca.panels.post('alma.approval.rules.changed', json(state))
    return state
  })
  // Widen or narrow what the project's switch covers. `readonly` answers any request that passes the
  // gates without a stored rule, so it requires the panel's explicit second confirmation; `rules`
  // narrows immediately and needs none. Enabling `readonly` also turns the switch on, because a scope
  // with the switch off would cover nothing.
  orca.panels.handle('alma.approval.rules.scope', async ({ workspaceId, scope: wanted, confirmReadOnly, service: claimed }) => {
    const base = await baseUrl(orca)
    const service = claimedService(claimed, base)
    const workspace = await approvalWorkspace(base, workspaceId)
    const next = text(wanted).trim()
    if (next !== 'rules' && next !== 'readonly') throw new Error('自动批准范围无效')
    if (next === 'readonly' && confirmReadOnly !== true) throw new Error('开启只读命令自动批准需要先确认风险')
    const state = await updateApprovalPolicy(orca, policy => {
      const project = approvalProject(policy, service, workspace.id)
      project.scope = next
      if (next === 'readonly') project.enabled = true
      project.updatedAt = Date.now()
      return publicApprovalRules(service, workspace, policy)
    })
    if (isCurrentService(base)) orca.panels.post('alma.approval.rules.changed', json(state))
    return state
  })
  orca.panels.handle('alma.approval.rules.clear', async ({ workspaceId, service: claimed }) => {
    const base = await baseUrl(orca)
    const service = claimedService(claimed, base)
    const workspace = await approvalWorkspace(base, workspaceId)
    const state = await updateApprovalPolicy(orca, policy => {
      const project = approvalProject(policy, service, workspace.id)
      project.rules = []
      // Revoking everything also turns the project's switch off and returns it to the narrow default:
      // nothing is left to match, and re-enabling must not silently restore the broad scope.
      project.enabled = false
      project.scope = 'rules'
      project.updatedAt = Date.now()
      return publicApprovalRules(service, workspace, policy)
    })
    if (isCurrentService(base)) orca.panels.post('alma.approval.rules.changed', json(state))
    return state
  })

  orca.panels.handle('alma.questions', async () => {
    const base = await baseUrl(orca)
    const rows = await api<unknown>(base, '/api/handoff/user-questions')
    if (!Array.isArray(rows)) throw new Error('Alma 返回的问题列表无法读取')
    return rows.map(mapQuestionRequest).filter((request): request is AlmaQuestionRequest => request !== null)
  })
  orca.panels.handle('alma.question.respond', async ({ requestId, action, answers }) => {
    const base = await baseUrl(orca)
    const id = required(requestId, '问题 ')
    if (!questionIdPattern.test(id)) throw new Error('问题 ID 无效')
    const choice = action as AlmaQuestionAction
    if (!questionActions.has(choice)) throw new Error('回答动作无效')
    let list: AlmaQuestionAnswer[] | undefined
    if (choice === 'accept') {
      if (!Array.isArray(answers) || !answers.length) throw new Error('请先回答每个问题')
      list = answers.map(answer => {
        if (!answer || typeof answer !== 'object') throw new Error('回答格式无效')
        const selected = Array.isArray(answer.selected)
          ? answer.selected.filter((label): label is string => typeof label === 'string' && !!label.trim())
          : []
        const custom = typeof answer.custom === 'string' ? answer.custom.trim() : ''
        if (!selected.length && !custom) throw new Error('请先回答每个问题')
        return { selected, ...(custom && { custom: custom.slice(0, 2000) }) }
      })
    }
    try {
      // Alma normalizes answers by question index; a custom answer overrides the picked labels there.
      const result = await api<{ ok?: boolean }>(base, '/api/handoff/user-questions', 'POST', {
        requestId: id,
        response: { action: choice, ...(list && { answers: list }) }
      })
      if (result?.ok !== true) throw new Error('Alma 未确认这次回答')
      return { ok: true }
    } catch (error) {
      if (conflict(error)) throw new Error('该问题已处理或已过期')
      throw error
    }
  })
  orca.commands.register('alma.refresh', async () => {
    catalogSignature = ''
    await refreshCatalog()
    orca.panels.post('alma.model.changed', {})
    return 'Alma 已刷新'
  })
  orca.commands.register('alma.summary', async () => {
    const { threads } = await refreshCatalog()
    const running = threads.filter(t => t.busy)
    const body = running.length ? running.map(t => `• ${t.title}`).join('\n').slice(0, 500) : '当前没有运行中的 Alma 会话'
    await orca.host.call('notifications.show', { title: `Alma · ${running.length} 运行中`, body })
    return body
  })

  void (async () => {
    const seconds = Math.min(60, Math.max(1, Number(await orca.settings.get('pollSeconds')) || 3))
    if (stopped) return
    timer = setInterval(() => void refreshCatalog().catch(() => {}), seconds * 1000)
    await refreshCatalog()
  })().catch(() => {})
  disposePrevious = () => {
    stopped = true
    stagedImages.clear()
    clearInterval(timer)
    clearTimeout(reconnectTimer)
    clearTimeout(approvalReconnectTimer)
    clearTimeout(questionReconnectTimer)
    clearTimeout(pendingRefresh)
    clearTimeout(pendingModels)
    for (const pending of threadEvents.values()) clearTimeout(pending)
    threadEvents.clear()
    socket?.close()
    providers?.close()
    approvals?.close()
    questions?.close()
  }
}

let disposePrevious: (() => void) | undefined

export function deactivate(): void {
  disposePrevious?.()
  disposePrevious = undefined
}
