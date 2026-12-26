import { marked } from './vendor/marked.esm.js'
import { json } from './json.mjs'
import { createReview, linkReferences } from './review-ui.mjs'
import { applyDelta, overlayMessage, startOverlay } from './stream.mjs'
import { renderGroupedModels, bindModelPickerKeyboard } from './model-picker.mjs'
import { segmentMessageParts, renderToolGroup } from './tool-groups.mjs'
import { createComposerUI } from './composer-ui.mjs'
import { renderCompatCheck } from './compat-check.mjs'

const host = window.orca
const $ = id => document.getElementById(id)
const workspace = document.querySelector('.workspace')
const transcript = $('transcript')
const draft = $('draft')
const dialog = $('edit-dialog')
const projectDialog = $('project-dialog')
const skillsDialog = $('skills-dialog')
const usageDialog = $('usage-dialog')
const promptsDialog = $('prompts-dialog')
const memoriesDialog = $('memories-dialog')
const trashDialog = $('trash-dialog')
const loopsDialog = $('loops-dialog')
const mcpDialog = $('mcp-dialog')
const providersDialog = $('providers-dialog')
const connectionsDialog = $('connections-dialog')
const extensionsDialog = $('extensions-dialog')
const vitalsDialog = $('vitals-dialog')
const rearviewDialog = $('rearview-dialog')
const galleryDialog = $('gallery-dialog')
const tracesDialog = $('traces-dialog')
const herdrScreenDialog = $('herdr-screen-dialog')
const agentTaskDialog = $('agent-task-dialog')
const orchestrationDialog = $('orchestration-dialog')
const compatDialog = $('compat-dialog')
const compact = matchMedia('(max-width: 630px)')
// The sidebar and the editor frame share the plugin's storage but each keeps its own view, so the
// view and every draft live under their own key, and a frame writes only what it changed. A frame
// that merely switches or closes writes nothing: it cannot resurrect a draft another frame sent,
// or drop one another frame typed. (`alma.chat.view.v1` was one blob holding everything.)
const viewKey = 'alma.chat.view.v2'
const legacyKey = 'alma.chat.view.v1'
const draftPrefix = 'alma.chat.draft.v1:'
// Which dispatch results have already been shown in 编排. Shared by both surfaces: a result read in
// the sidebar is not news again in the editor tab, and neither is it news after a restart.
const seenKey = 'alma.dispatch.seen.v1'
const seenLimit = 200
const draftLimit = 150000
const state = {
  catalog: { threads: [], workspaces: [] }, catalogReady: false, models: [], modelError: '', online: null,
  dispatchResults: [], seenDispatches: new Set(),
  project: '', selected: '', selectionVersion: 0, current: null, history: [], before: null,
  // Threads this frame created and Alma has not yet listed in a catalog: a catalog computed just
  // before the creation can arrive without them, and that must not look like an archived thread.
  created: new Set(),
  // Whether the open thread came from the directory (navigation, or the view restored at startup)
  // and may therefore be forgotten when a catalog push no longer lists it. Its own history read
  // still forgets a thread Alma 404s. A thread opened from a message search can name one Alma
  // hides from the catalog — an archived workspace is the usual case — and must stay on screen.
  listedSelection: false,
  run: null, lastModel: '', drafts: {}, defaultModel: '', sending: false, sendingKey: '', sendingVersion: -1, edit: null, sentAt: 0,
  feedback: '', feedbackError: false, initialized: false, load: null, loadAgain: false,
  historyLoading: false, historyError: '', saving: false, olderLoading: false, stream: null,
  approvals: new Map(), approvalBusy: '', approvalRemember: null, approvalDeny: null, approvalsError: '', otherApprovalsOpen: false,
  questions: new Map(), questionBusy: '', questionsError: '', otherQuestionsOpen: false,
  attachPending: new Map(),
  messageBusy: '',
  // Attachments the composer will send, keyed like a draft. They stay in memory only: a draft is
  // written to storage on every keystroke and storage refuses values over 256 KiB, so neither a path
  // list nor any image bytes can live in it. Closing the frame drops them, which a stale path deserves.
  attach: {},
  // The project dialog: which project it shows, which tab, what Alma returned, and the resume links
  // being edited (kept in the frame, written only on 保存).
  projectDialog: { id: '', tab: 'card', info: null, loading: false, saving: false, resume: [], agents: null, agentsError: '', plan: null, planLoading: false, planError: '', planWriteError: '', planNotice: '', planClaim: null, planBusy: '', planForm: null, planConfirm: '', rules: null, rulesLoading: false, rulesError: '', rulesBusy: '', rulesClear: false, error: '' },
  // The skills dialog: Alma's skill library (list + one detail read), the search box, and which row
  // a toggle is writing. Nothing here is persisted; every open re-reads what Alma has.
  skillsDialog: { skills: [], personalPath: '', loading: false, error: '', query: '', detailId: '', detail: null, detailError: '', savingId: '' },
  // The usage dialog: Alma's own totals for the chosen period. Read on every open, never persisted.
  // `savings` is Alma's lifetime compression totals, an extra read that never fails the dialog.
  // `storage` is Alma's local footprint and cloud-sync state, read once per open, never per period.
  usageDialog: { period: 'week', usage: null, savings: null, storage: null, storageError: '', storageLoading: false, loading: false, error: '' },
  // The prompt library: Alma's saved prompt templates, the search box, the row being edited (null when
  // the form is closed), and a delete that waits for a second click.
  promptsDialog: { prompts: [], loading: false, error: '', query: '', editing: null, saving: false, confirmId: '' },
  // Alma's memory store: one page at a time, plus the semantic search answer when the person presses
  // Enter. Nothing is persisted; every open re-reads Alma, and no memory is ever created or deleted.
  // `embedding` is `undefined` until the status arrives, then the model name or null when Alma has
  // none configured; it is read alongside the list and never blocks it.
  memoriesDialog: { items: [], total: 0, offset: 0, limit: 20, loading: false, more: false, error: '', query: '', searching: false, editing: '', saving: false, confirmId: '', embedding: undefined, embeddingLoading: false, embeddingError: '' },
  // Alma's recycle bin: the conversations deleted in the last 30 days. Read on every open, never
  // cached. `purgeId` is the row whose permanent delete is armed by a first click, and `busyId` the
  // row a restore or purge is writing, so a second click cannot send a duplicate request.
  trashDialog: { items: [], loading: false, error: '', notice: '', purgeId: '', busyId: '' },
  // Alma's running loop timers, across every thread. Read on every open and after a stop, never
  // cached. `stopId` is the row whose stop is armed by a first click, and `busyId` the row a stop is
  // writing, so a second click cannot send a duplicate request.
  loopsDialog: { loops: [], loading: false, error: '', notice: '', busyId: '', stopId: '' },
  // Alma's configured MCP servers and the tools they expose, read on every open and on every
  // refresh, never cached between opens. `open` maps a server id to whether its cached tools are
  // expanded; the tools arrived with the same read, so expanding never asks Alma again.
  mcp: { servers: [], tools: [], resources: [], loading: false, error: '', open: {}, openResources: {}, reads: {} },
  // Alma's model providers and the models each offers, read on every open and refresh, never
  // cached. `open` maps a provider id to whether its cached model list is expanded; the models
  // arrived with the same read, so expanding never asks Alma again.
  providers: { list: [], loading: false, error: '', open: {} },
  // Alma's integration connections (GitHub, chat channels, mail, sync, subscriptions, remote
  // computers), read on every open and refresh, never cached. The rows carry a state word, a short
  // detail and a count only; no path, account id, token or address ever reached the panel.
  connections: { open: false, data: null, loading: false, error: '' },
  // Alma's plugins and prompt apps, read on every open and refresh, never cached. The two sections
  // are independent: one source can be unavailable while the other still lists rows. Nothing here
  // can carry a prompt body, path, setting, permission or config; the worker projects those away.
  extensions: { open: false, data: null, loading: false, error: '', request: 0 },
  // Alma's own current state (its vitals endpoint): fatigue and its level word, day/night, and the
  // emotion base's mood and energy. Read on every open and refresh, never cached. Every field can be
  // missing; the panel draws only what Alma actually answered. `seq` invalidates a read that lands
  // after the dialog was closed, so a stale answer cannot replace what a later open loaded.
  vitals: { open: false, data: null, loading: false, error: '', seq: 0 },
  // Alma's rearview ledger: its counts and milestones, the whole ledger's totals, and the newest
  // turns it recorded. Read on every open and refresh, never cached. The rows hold no text from the
  // turn, only the fixed waypoints and marks.
  rearview: { status: null, stats: null, entries: [], loading: false, error: '' },
  // Alma's gallery cache, read-only and one page at a time. `pages` counts the pages appended so far
  // so a later page knows its offset; `busyMore` is the 加载更多 write in flight, and `data` is the
  // last page's total and hasMore. `failed` remembers which offset a retry should read again. The
  // image bytes live in the shared imageCache, never here.
  gallery: { open: false, loading: false, error: '', data: null, pages: 0, busyMore: false, failed: null },
  // Alma's own per-turn traces for the selected chat, newest first. Read on every open and on every
  // refresh, never cached across threads. `steps` keeps the fetched steps of one turn by trace id so a
  // second 步骤 click only toggles what is already there; `open` says whether they are drawn.
  traces: { threadId: '', title: '', traces: [], loading: false, error: '', steps: {} },
  // The herdr pane whose screen the read-only dialog shows; `text` is already stripped of escapes.
  herdrScreen: { paneId: '', title: '', agent: null, text: '', loading: false, error: '', sending: false, sendError: '', answering: false, answerError: '', next: null, followed: false, following: false, followError: '', closing: false, closeConfirm: false, closeError: '', keyConfirm: '', keyBusy: false, keyError: '', runConfirm: false, running: false, runError: '' },
  // One Alma subagent task: its detail, the resume that waits for a second click (`confirm`), the
  // in-flight flag, and the notice a successful resume leaves in the hint. `opener` is the button
  // that opened the dialog so closing returns focus to it when it is still on screen.
  agentTask: { id: '', detail: null, loading: false, error: '', confirm: false, busy: false, notice: '', opener: null },
  // Alma's background runtime as an agent: what it is running, what waits for an approval, today's
  // budget, and its scheduled routines (read on open, not by the poll). The dispatch form keeps what
  // was typed; the steer form keeps the one run it writes to plus its draft, error and in-flight flag.
  orchestrationDialog: {
    data: null, loading: false, error: '', dispatchError: '', sending: false, stopping: '', confirmStop: '', deciding: '',
    // 项目任务: an explicit project, an optional model and a task, run through the same
    // `alma.thread.create` + `alma.send` requests the composer uses. `thread` is a conversation the
    // form created whose first send was not confirmed: a second press opens it, never creates
    // another. `receipt` is the last confirmed conversation and its models, kept across closing the
    // dialog. `createUnknown` marks a create that may have landed, so a retry is a deliberate press.
    projectTask: { busy: false, phase: '', error: '', thread: null, receipt: null, createUnknown: false },
    steerId: '', steerText: '', steering: false, steerError: '',
    routines: null, routineLoading: false, routineError: '', routineBusy: '', routineConfirm: '', routineHistory: {},
    // The inline routine form: `routineEditing` is null when it is closed, else `{ id, main }` with an
    // empty id for a new routine. `routineRemove` is the row whose delete is armed by a first click.
    // The form's values live in its own inputs, so a failed save keeps exactly what was typed.
    routineEditing: null, routineFormError: '', routineSaving: false, routineRemove: '',
    // Alma's autonomous heartbeat: its last read, the error or notice under the form, whether a save
    // is in flight, and whether the person has typed since the last read. `heartbeatDirty` is what
    // keeps the dialog's own re-render from overwriting a form in progress.
    heartbeat: null, heartbeatError: '', heartbeatNotice: '', heartbeatSaving: false, heartbeatDirty: false,
    // Boards change slowly, so they load on open and on refresh only. `boardCards` caches one
    // board's cards by id, and `boardOpen` says which of them is expanded: collapsing a board keeps
    // its cards, so reopening it never asks Alma again. A new board is tied to the project chosen
    // when its form opened (`boardCreateProject/Path`), so switching projects cannot retarget it.
    // `boardRename`/`boardDelete` hold one board id at a time; a delete is armed by the first click
    // and explains its consequences before the second.
    boards: null, boardLoading: false, boardError: '', boardCards: {}, boardOpen: {}, boardBusy: '',
    boardCreateOpen: false, boardCreateName: '', boardCreateProject: '', boardCreatePath: '', boardCreateError: '', boardCreateBusy: false,
    boardRename: '', boardRenameName: '', boardRenameError: '', boardRenameBusy: false,
    boardDelete: '', boardDeleteError: '', boardDeleteBusy: false,
    boardCardBusy: '', boardCardConfirm: '', boardCardRemove: '', boardAdd: '', boardAddTitle: '', boardAddBody: '', boardAddError: '', boardAddBusy: false,
    boardSend: '', boardSendText: '', boardSendError: '', boardSendBusy: false,
    // The one card whose inline edit form is open, its draft, and whether it is saving. Collapsing a
    // board keeps this draft: reopening the board draws the form again with what was typed.
    boardEdit: '', boardEditTitle: '', boardEditBody: '', boardEditError: '', boardEditBusy: false,
    // Swarms and herdr's availability, read on open and on refresh. The roster and details are
    // reads; `swarmPost*` is the one write, a two-click message to that swarm's board. Drafts,
    // chosen channels, confirmations, the in-flight flag and errors are keyed by swarm id so a
    // detail refresh never clears what is being written.
    swarms: null, swarmLoading: false, swarmError: '',
    swarmOpen: {}, swarmDetails: {}, swarmDetailLoading: {}, swarmDetailErrors: {},
    swarmPostDrafts: {}, swarmPostChannels: {}, swarmPostConfirm: {}, swarmPostBusy: {}, swarmPostErrors: {},
    // Herdr's workspaces and the chats in them, also read-only. `herdrOpen` says which workspace is
    // expanded; a workspace's chats stay cached when it collapses. `herdrTargets` is the small list
    // of Alma conversations that may follow a chat; it is read lazily, not on every poll.
    herdr: null, herdrLoading: false, herdrError: '', herdrOpen: {}, herdrSaving: false,
    herdrTargets: null, herdrTargetsLoading: false, herdrTargetsError: '',
    // Sleeping panes, read beside the roster but never from the poll. `herdrWakeConfirm` is the pane
    // whose 唤醒 button is armed, and `herdrWaking` the one whose wake is in flight.
    herdrSleeping: null, herdrSleepingError: '', herdrSleepingLoading: false,
    herdrWakeConfirm: '', herdrWaking: ''
  },
  // 总览's three independent counters (loops, running subagents, connected MCP). Each is `null` until
  // its own read answers and stays `null` when that source is unknown; `seq` invalidates a read that
  // lands after the dialog was closed or refreshed again. Read on open and on ↻, never by the poll.
  overview: { loops: null, subagents: null, mcp: null, loading: false, error: '', seq: 0 },
  // The selected thread's context usage (null until read), the request it belongs to, and whether a
  // compaction is in flight.
  context: null, contextKey: '', contextOpen: false, compacting: false,
  // Read-only supervision of what Alma is doing in the selected thread. `activityKey` is the thread
  // the last read belongs to; `activityBusy` is the in-flight guard; `activitySeen` records whether a
  // read has ever succeeded for this thread (the poll runs until it does).
  activity: null, activityKey: '', activityOpen: false, activityError: '', activityLoading: false,
  activityBusy: false, activitySeen: false, activityAgain: false,
  // The two destructive panel actions are armed by a first click and confirmed by a second; one
  // flag each, so a refresh or a thread switch can disarm them.
  activityGoalClear: false, activityLoopStop: false, activityWriting: false,
  // The goal and loop forms keep what was typed across a refresh or a failed write. The goal edit
  // flag is dropped when the popover closes, the thread changes, or the goal is gone.
  activityGoalDraft: '', activityGoalEditing: false,
  activityLoopDraft: '', activityLoopMinutes: 10, activityLoopUnit: 'minute',
  // Alma's own todo list for the thread, read by a second request after the activity read. A
  // failure here empties only the 待办 section.
  activityTodos: null, activityTodosError: '', activityTodosLoading: false,
  search: { query: '', results: [], loading: false, error: '', seq: 0 }
}

// Every bridge call carries pure JSON: an `undefined` member would have the whole request refused.
const call = (name, input = {}, options) => host.plugin.request(name, json(input), options)
const errorText = error => error?.message || String(error)
const make = (tag, text, className) => {
  const element = document.createElement(tag)
  if (text) element.textContent = text
  if (className) element.className = className
  return element
}
const button = (text, className, action) => {
  const element = make('button', text, className)
  element.type = 'button'
  element.addEventListener('click', action)
  return element
}
const review = createReview({ $, make, button, call, state, draft, errorText,
  bindTree(tree) {
    const current = activeDraft().tree
    if (current && (current.id !== tree.id || current.branch !== tree.branch || current.path !== tree.path)) return false
    setDraft(draftKey(), { tree })
    renderHeader()
    return true
  }
})
const currentProject = () => state.catalog.workspaces.find(project => project.id === state.project)
const projectFor = id => state.catalog.workspaces.find(project => project.id === id)
const selectedThread = () => state.catalog.threads.find(thread => thread.id === state.selected) || state.current
const draftKey = () => state.selected ? `thread:${state.selected}` : `new:${state.project}`
const activeDraft = () => state.drafts[draftKey()] || { text: '' }
// The composer's attachments for the draft being typed. Like the draft they follow the selected
// thread, so switching threads shows that thread's own pending files and nothing else.
const activeAttachments = () => state.attach[draftKey()] || []
const searchMatch = (text, query) => text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())

// What this frame changed and has not written yet: draft keys, and whether the view moved.
const pendingDrafts = new Set()
const touched = new Map()
let viewChanged = false
let persistTimer
function persist() {
  if (!state.initialized) return
  clearTimeout(persistTimer)
  persistTimer = setTimeout(flush, 150)
}

async function flush() {
  clearTimeout(persistTimer)
  const keys = [...pendingDrafts]
  const view = viewChanged
  pendingDrafts.clear()
  viewChanged = false
  const writes = keys.map(key => {
    const item = state.drafts[key]
    return item && item.text.length <= draftLimit ? host.storage.set(draftPrefix + key, json({ text: item.text, model: item.model, tree: item.tree })) : host.storage.delete(draftPrefix + key)
  })
  if (view) writes.push(host.storage.set(viewKey, json({ project: state.project, selected: state.selected })))
  await Promise.allSettled(writes)
}

// The view (project and thread) moved; written on its own, never together with another frame's drafts.
const queueSave = () => { if (state.initialized) { viewChanged = true; persist() } }

function setDraft(key, patch) {
  const before = JSON.stringify(state.drafts[key])
  const entry = { text: '', ...state.drafts[key], ...patch }
  delete state.drafts[key]
  if (entry.text || entry.model !== undefined || entry.tree) state.drafts[key] = entry
  if (before === JSON.stringify(state.drafts[key])) return
  if (state.initialized) {
    touched.set(key, Date.now())
    pendingDrafts.add(key)
    persist()
  }
}

// Another frame wrote this draft: follow it, unless this frame is editing the same one right now.
function followDraft(key, value) {
  const id = key.slice(draftPrefix.length)
  if (pendingDrafts.has(id) || Date.now() - (touched.get(id) || 0) < 2000) return
  const item = value && typeof value === 'object' && typeof value.text === 'string' ? value : null
  if (item) state.drafts[id] = item
  else delete state.drafts[id]
  if (id === draftKey() && !state.sending) {
    draft.value = item?.text || ''
    fitDraft()
    renderComposer()
  }
}

async function loadPersisted() {
  const drafts = {}
  const keys = (await host.storage.keys().catch(() => [])).filter(key => key.startsWith(draftPrefix))
  for (const key of keys) {
    const value = await host.storage.get(key).catch(() => null)
    if (value && typeof value.text === 'string') drafts[key.slice(draftPrefix.length)] = value
  }
  const legacy = await host.storage.get(legacyKey).catch(() => null)
  if (legacy && typeof legacy === 'object') {
    // The first frame build kept everything in one blob: fold its drafts in once, each under its own key.
    for (const [id, item] of Object.entries(legacy.drafts || {})) {
      if (item?.text && !drafts[id]) {
        drafts[id] = item
        void host.storage.set(draftPrefix + id, json(item)).catch(() => {})
      }
    }
    void host.storage.delete(legacyKey).catch(() => {})
    return { view: legacy, drafts }
  }
  const view = await host.storage.get(viewKey).catch(() => null)
  return { view: view && typeof view === 'object' ? view : null, drafts }
}

function showFeedback(text = '', error = false) {
  state.feedback = text
  state.feedbackError = error
  renderComposer()
}

function setOnline(online) {
  const changed = state.online !== online
  state.online = online
  if (changed) updateProjectThreads()
  const count = state.catalog.threads.filter(thread => thread.busy).length
  $('connection-dot').dataset.state = online ? 'online' : online === false ? 'offline' : 'connecting'
  $('connection').textContent = online ? (count ? `Alma 已连接 · ${count} 个运行中` : 'Alma 已连接') : online === false ? 'Alma 连接中断' : '正在连接 Alma'
  renderHeader()
  renderComposer()
}

function setExplorer(open, focus = true) {
  workspace.classList.toggle('nav-open', open)
  $('show-explorer').setAttribute('aria-expanded', String(open))
  if (compact.matches && focus) (open ? $('thread-search') : $('show-explorer')).focus()
}

function navigationItem(label, prefix, meta, current, action) {
  const item = button('', 'nav-item', action)
  item.setAttribute('aria-current', String(current))
  if (prefix) {
    const icon = make('span', prefix, 'folder')
    icon.setAttribute('aria-hidden', 'true')
    item.append(icon)
  }
  item.append(make('span', label, 'label'))
  if (meta) item.append(make('span', meta, 'meta'))
  item.title = label
  return item
}

const projectOpen = new Map()
let extraOpen

// The search box filters titles locally as you type; Alma's full-text index is asked only once the
// typing pauses, so the sidebar stays instant while message matches arrive a moment later. A reply
// that comes back after the query moved on is dropped.
const searchDelay = 250
let searchTimer = 0
function scheduleSearch() {
  clearTimeout(searchTimer)
  const query = $('thread-search').value.trim()
  if (query.length < 2) {
    state.search = { query: '', results: [], loading: false, error: '', seq: state.search.seq + 1 }
    renderNavigation()
    return
  }
  state.search = { query, results: [], loading: true, error: '', seq: state.search.seq }
  renderNavigation()
  searchTimer = setTimeout(() => void runSearch(query), searchDelay)
}

async function runSearch(query) {
  const seq = ++state.search.seq
  try {
    const results = await call('alma.search', { query })
    if (seq !== state.search.seq) return
    state.search.results = Array.isArray(results) ? results : []
  } catch (error) {
    if (seq !== state.search.seq) return
    state.search.error = `搜索失败：${errorText(error)}`
  } finally {
    if (seq === state.search.seq) {
      state.search.loading = false
      renderNavigation()
    }
  }
}

function searchSection() {
  const search = state.search
  if (!search.query) return null
  const box = make('div', '', 'search-results')
  const head = make('div', '', 'section-title')
  head.append(make('span', search.loading ? '搜索消息…' : search.results.length ? `消息匹配 · ${search.results.length}` : '消息匹配'))
  box.append(head)
  if (search.error) box.append(make('div', search.error, 'nav-empty search-error'))
  else if (!search.loading && !search.results.length) box.append(make('div', '没有匹配的消息', 'nav-empty'))
  for (const hit of search.results) {
    const item = button('', 'nav-item search-hit', () => openSearchHit(hit))
    item.title = hit.title
    item.setAttribute('aria-current', String(hit.id === state.selected))
    const line = make('div', '', 'search-hit-head')
    line.append(make('span', hit.title, 'label'))
    if (hit.matchCount > 1) line.append(make('span', `${hit.matchCount} 条`, 'meta'))
    item.append(line)
    const where = hit.workspaceName || projectFor(hit.workspaceId)?.name
    if (where) item.append(make('span', where, 'search-hit-project'))
    const snippet = hit.hits[0]?.snippet
    if (snippet) item.append(make('span', snippet.replace(/\s+/g, ' '), 'search-hit-snippet'))
    box.append(item)
  }
  return box
}

// A match may name a thread the catalog has not listed yet (a new chat, or a thread outside the
// loaded list): the search row carries enough to open it and let the history fetch confirm it.
function openSearchHit(hit) {
  const known = state.catalog.threads.find(thread => thread.id === hit.id)
  chooseThread(known || {
    id: hit.id, title: hit.title, workspaceId: hit.workspaceId, busy: hit.busy,
    updatedAt: hit.updatedAt, model: hit.model, favorite: false,
    favoritePinned: false, favoriteOrder: null, pinSlot: null
  }, Boolean(known))
}

function runningDot(thread) {
  if (!thread.busy) return null
  const dot = make('span', '', 'dot running')
  dot.setAttribute('aria-label', '运行中')
  dot.title = '运行中'
  return dot
}

// A thread Alma branched from another: the sidebar marks it, and its title says which one.
function markBranch(item, thread) {
  if (!thread.parentId) return
  const mark = make('span', '⑂', 'branch-mark')
  mark.setAttribute('aria-hidden', 'true')
  const source = state.catalog.threads.find(candidate => candidate.id === thread.parentId)
  const note = source ? `分支自：${source.title}` : '这是一条分支会话'
  mark.title = note
  item.title = `${item.title} · ${note}`
  item.append(mark)
}

function renderNavigation() {
  const query = $('thread-search').value
  const builtWithQuery = !!query
  const matches = thread => !query || searchMatch(thread.title, query)
  const matched = state.catalog.threads.filter(matches)
  const selected = selectedThread()
  const byProject = new Map()
  for (const thread of matched) {
    const key = projectFor(thread.workspaceId)?.id || ''
    if (!byProject.has(key)) byProject.set(key, [])
    byProject.get(key).push(thread)
  }
  const threadItem = thread => {
    const item = navigationItem(thread.title, thread.favorite ? '★' : '', '', thread.id === state.selected, () => chooseThread(thread))
    const dot = runningDot(thread)
    if (dot) item.prepend(dot)
    markBranch(item, thread)
    return item
  }
  const flagItem = (thread, prefix) => {
    const item = navigationItem(thread.title, prefix, '', thread.id === state.selected, () => chooseThread(thread))
    item.title = `${thread.title} · ${projectFor(thread.workspaceId)?.name || '未分类'}`
    const dot = runningDot(thread)
    if (dot) item.prepend(dot)
    markBranch(item, thread)
    return item
  }
  const flagSection = (label, threads, prefix) => {
    if (!threads.length) return null
    const box = make('div', '', 'flag-section')
    box.append(make('div', label, 'section-title'))
    for (const thread of threads) box.append(flagItem(thread, prefix(thread)))
    return box
  }
  const projectGroup = (id, name, path, threads) => {
    const key = id || '__unclassified'
    const holdsSelection = id ? id === selected?.workspaceId : !!selected && !projectFor(selected.workspaceId)
    const group = make('details', '', 'project-group')
    group.dataset.projectId = key
    group.dataset.active = String(!!id && id === state.project)
    group.open = builtWithQuery || (projectOpen.get(key) ?? (holdsSelection || (!!id && id === state.project)))
    // Search forces matching groups open; that temporary state must not become the
    // remembered state once the query is cleared, so only record groups built without one.
    group.addEventListener('toggle', () => { if (!builtWithQuery) projectOpen.set(key, group.open) })
    const summary = make('summary', '', 'project-row')
    summary.append(make('span', name, 'project-name'), make('span', String(threads.length), 'project-count'))
    if (path) summary.title = path
    summary.setAttribute('aria-label', `${name}，${threads.length} 个会话`)
    summary.addEventListener('click', () => {
      if (!id) return
      // The click also toggles this <details>; remember the intended state before a
      // project switch rebuilds the list.
      const restoreFocus = document.activeElement === summary
      if (!builtWithQuery) projectOpen.set(key, !group.open)
      chooseProject(id)
      if (restoreFocus) {
        const next = [...$('threads').querySelectorAll('details[data-project-id]')].find(item => item.dataset.projectId === key)
        next?.querySelector('summary')?.focus()
      }
    })
    group.append(summary)
    const list = make('div', '', 'project-threads')
    if (threads.length) threads.forEach(thread => list.append(threadItem(thread)))
    else list.append(make('div', '暂无会话', 'nav-empty'))
    group.append(list)
    return group
  }
  const fragment = document.createDocumentFragment()
  const results = searchSection()
  if (results) fragment.append(results)
  // While a query is active the search results and the filtered projects are the view; the flag
  // sections would repeat the same threads above them.
  if (!builtWithQuery) {
    const pinnedThreads = state.catalog.threads
      .filter(thread => thread.pinSlot)
      .sort((a, b) => a.pinSlot - b.pinSlot)
    const pinned = flagSection('已固定', pinnedThreads, () => '📌')
    if (pinned) fragment.append(pinned)
    const favorites = state.catalog.threads
      .filter(thread => thread.favorite && !thread.pinSlot)
      .sort((a, b) => Number(b.favoritePinned) - Number(a.favoritePinned)
        || (b.favoriteOrder || 0) - (a.favoriteOrder || 0)
        || b.updatedAt - a.updatedAt)
    const stars = flagSection('收藏', favorites, thread => thread.favoritePinned ? '★' : '☆')
    if (stars) fragment.append(stars)
  }
  const all = navigationItem('全部会话', '', String(matched.length), !state.project, () => chooseProject(''))
  all.classList.add('all-threads')
  fragment.append(all)
  const projects = state.catalog.workspaces.filter(project => !project.extra)
  for (const project of projects) {
    const threads = byProject.get(project.id) || []
    if (!query || threads.length) fragment.append(projectGroup(project.id, project.name, project.path, threads))
  }
  const extra = state.catalog.workspaces.filter(project => project.extra)
  const extraGroups = []
  for (const project of extra) {
    const threads = byProject.get(project.id) || []
    // A hidden, session or temporary workspace with no threads is an empty shell, not a project:
    // it stays out of the directory even when no search is narrowing the list.
    if (threads.length) extraGroups.push(projectGroup(project.id, project.name, project.path, threads))
  }
  if (extraGroups.length) {
    const more = make('details', '', 'extra-projects')
    more.open = builtWithQuery || (extraOpen ?? extra.some(project => project.id === state.project || project.id === selected?.workspaceId))
    more.addEventListener('toggle', () => { if (!builtWithQuery) extraOpen = more.open })
    more.append(make('summary', '其他项目', 'extra-row'), ...extraGroups)
    fragment.append(more)
  }
  const loose = byProject.get('') || []
  if (loose.length) fragment.append(projectGroup('', '未分类', '', loose))
  if (!state.catalog.workspaces.length && !matched.length && !state.search.query) fragment.append(make('div', '暂无项目', 'nav-empty'))
  $('threads').replaceChildren(fragment)
}

// The project dialog: Alma's own project card, run configuration and agent list, in one place. The
// card and config are read together from `alma.project.info`; the agent list is a separate call so a
// project whose agents fail to load still shows its card.
const effortLabels = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' }
const splitList = value => value.split(/[,，]/).map(item => item.trim()).filter(Boolean)
const stampText = time => time ? `上次更新：${new Date(time).toLocaleString()}` : ''
const currentProjectId = () => state.project || selectedThread()?.workspaceId || ''

function setProjectTab(tab) {
  state.projectDialog.tab = tab
  // An armed clear or scope confirmation belongs to the rules tab; leaving it disarms both, so a
  // later visit cannot act on a click made in another context.
  if (tab !== 'rules') {
    state.projectDialog.rulesClear = false
    state.projectDialog.rulesScopeConfirm = false
  }
  for (const name of ['card', 'config', 'agents', 'plan', 'rules']) {
    const chosen = name === tab
    $(`tab-${name}`).setAttribute('aria-selected', String(chosen))
    $(`panel-${name}`).hidden = !chosen
  }
  // The task graph and approval rules are their own controls; they have nothing for 保存 to write.
  $('project-save').hidden = tab === 'agents' || tab === 'plan' || tab === 'rules'
}

function setProjectError(message = '') {
  state.projectDialog.error = message
  $('project-error').textContent = message
  $('project-error').hidden = !message
}

function resumeRow(item, index) {
  const row = make('div', '', 'resume-row')
  row.append(make('span', item.label || item.uri, 'resume-label'))
  if (item.note) row.append(make('span', item.note, 'resume-note'))
  row.append(make('code', item.uri, 'resume-uri'))
  const remove = button('×', 'resume-remove', () => {
    state.projectDialog.resume.splice(index, 1)
    renderResume()
  })
  remove.setAttribute('aria-label', `移除 ${item.label || item.uri}`)
  row.append(remove)
  return row
}

function renderResume() {
  const list = state.projectDialog.resume
  $('card-resume').replaceChildren(...(list.length ? list.map(resumeRow) : [make('div', '暂无恢复入口', 'nav-empty')]))
}

function addResume() {
  const uri = $('resume-uri').value.trim()
  const label = $('resume-label').value.trim()
  const error = $('resume-error')
  if (!uri) return
  if (!/^alma:\/\/[a-z]+\/[A-Za-z0-9._-]{1,160}$/.test(uri)) {
    error.textContent = '链接格式应为 alma://kind/id，例如 alma://skill/dev'
    error.hidden = false
    return
  }
  if (state.projectDialog.resume.some(item => item.uri === uri)) {
    error.textContent = '这个链接已经添加过了'
    error.hidden = false
    return
  }
  state.projectDialog.resume.push({ uri, label: label || uri, note: '' })
  $('resume-uri').value = ''
  $('resume-label').value = ''
  error.hidden = true
  renderResume()
}

function renderProjectAgents() {
  const data = state.projectDialog.agents
  const stats = $('agent-stats')
  const clis = $('agent-clis')
  const profiles = $('agent-profiles')
  const running = $('agent-running')
  const recent = $('agent-recent')
  if (state.projectDialog.agentsError) {
    stats.replaceChildren()
    clis.replaceChildren(make('div', state.projectDialog.agentsError, 'nav-empty project-error'))
    profiles.replaceChildren()
    running.replaceChildren()
    recent.replaceChildren()
    return
  }
  if (!data) {
    stats.replaceChildren(make('span', '正在读取 Alma 的 agent…', 'project-loading'))
    clis.replaceChildren()
    profiles.replaceChildren()
    running.replaceChildren()
    recent.replaceChildren()
    return
  }
  const tile = (label, value) => {
    const item = make('div', '', 'agent-stat')
    item.append(make('span', String(value), 'agent-stat-value'), make('span', label, 'agent-stat-label'))
    return item
  }
  stats.replaceChildren(tile('运行中', data.running), tile('已完成', data.completed), tile('失败', data.failed))
  const cliRows = data.clis.map(cli => {
    const row = make('div', '', `agent-row${cli.installed ? '' : ' missing'}`)
    row.append(make('span', cli.icon || '▣', 'agent-icon'))
    const body = make('div', '', 'agent-body')
    body.append(make('span', cli.name, 'agent-name'))
    body.append(make('span', [cli.kind, cli.bin && `bin: ${cli.bin}`, cli.version].filter(Boolean).join(' · '), 'agent-meta'))
    row.append(body, make('span', cli.installed ? '已安装' : '未安装', 'agent-badge'))
    return row
  })
  clis.replaceChildren(...(cliRows.length ? cliRows : [make('div', '没有发现编码 CLI', 'nav-empty')]))
  const profileRows = data.profiles.map(profile => {
    const row = make('div', `agent-row${profile.enabled ? '' : ' missing'}`)
    row.append(make('span', profile.builtIn ? '◆' : '◇', 'agent-icon'))
    const body = make('div', '', 'agent-body')
    body.append(make('span', profile.name, 'agent-name'))
    const meta = [profile.model || profile.executionMode, ...profile.focus].filter(Boolean).join(' · ')
    if (meta) body.append(make('span', meta, 'agent-meta'))
    if (profile.summary) body.append(make('span', profile.summary, 'agent-summary'))
    row.append(body, make('span', profile.enabled ? (profile.builtIn ? '内置' : '启用') : '停用', 'agent-badge'))
    return row
  })
  profiles.replaceChildren(...(profileRows.length ? profileRows : [make('div', 'Alma 里还没有自定义 agent，可在 Alma 设置中创建。', 'nav-empty')]))
  const runningRows = (data.runningTasks || []).map(task => {
    const row = make('div', '', 'agent-row')
    row.append(make('span', '▶', 'agent-icon'))
    const body = make('div', '', 'agent-body')
    body.append(make('span', task.description || task.id, 'agent-name'))
    body.append(make('span', [task.model, `已运行 ${task.runMinutes} 分钟`].filter(Boolean).join(' · '), 'agent-meta'))
    row.append(body, make('span', task.status, 'agent-badge'), button('查看', '', event => openAgentTask(task.id, event.currentTarget)))
    return row
  })
  running.replaceChildren(...(runningRows.length ? runningRows : [make('div', '没有正在运行的子代理', 'nav-empty')]))
  const recentRows = (data.recentTasks || []).map(task => {
    const outcome = task.success === true || (task.success === null && task.status === 'completed')
      ? 'ok'
      : task.success === false || (task.success === null && task.status === 'failed') ? 'failed' : ''
    const row = make('div', '', 'agent-row')
    row.append(make('span', outcome === 'ok' ? '✓' : outcome === 'failed' ? '✗' : '·', 'agent-icon'))
    const body = make('div', '', 'agent-body')
    body.append(make('span', task.description || task.id, 'agent-name'))
    const meta = [task.model, task.completedAt ? `完成于 ${agentTaskTime(task.completedAt)}` : ''].filter(Boolean).join(' · ')
    if (meta) body.append(make('span', meta, 'agent-meta'))
    if (task.error) body.append(make('span', task.error, 'agent-summary'))
    row.append(body, make('span', outcome === 'ok' ? '成功' : outcome === 'failed' ? '失败' : agentTaskLabel(task.status), 'agent-badge'), button('查看', '', event => openAgentTask(task.id, event.currentTarget)))
    return row
  })
  recent.replaceChildren(...(recentRows.length ? recentRows : [make('div', '还没有已完成的任务', 'nav-empty')]))
}

function fillProjectDialog() {
  const info = state.projectDialog.info
  if (!info) return
  $('project-title').textContent = info.name
  $('project-path').textContent = info.path
  $('project-path').title = info.path
  const card = info.card || { brief: '', focus: '', resume: [], updatedAt: null }
  $('card-brief').value = card.brief
  $('card-focus').value = card.focus
  state.projectDialog.resume = card.resume.map(item => ({ ...item }))
  $('resume-error').hidden = true
  renderResume()
  $('card-stamp').textContent = stampText(card.updatedAt)
  const config = info.config || {
    preferredAgents: [], preferredSkills: [], defaultModel: null, defaultReasoningEffort: null,
    restricted: { tools: [], models: [], agents: [], mcpServers: [] }, completionTemplates: [], updatedAt: null
  }
  $('config-agents').value = config.preferredAgents.join(', ')
  $('config-skills').value = config.preferredSkills.join(', ')
  $('config-model').value = config.defaultModel || ''
  $('config-effort').value = config.defaultReasoningEffort && effortLabels[config.defaultReasoningEffort] ? config.defaultReasoningEffort : ''
  $('config-tools').value = config.restricted.tools.join(', ')
  $('config-bound-models').value = config.restricted.models.join(', ')
  $('config-bound-agents').value = config.restricted.agents.join(', ')
  $('config-servers').value = config.restricted.mcpServers.join(', ')
  $('config-stamp').textContent = stampText(config.updatedAt)
  renderProjectAgents()
}

async function loadProjectDialog(id) {
  const dialogState = state.projectDialog
  dialogState.loading = true
  setProjectError()
  $('project-loading').hidden = false
  try {
    const info = await call('alma.project.info', { workspaceId: id })
    if (dialogState.id !== id) return
    dialogState.info = info
    fillProjectDialog()
  } catch (error) {
    if (dialogState.id === id) setProjectError(errorText(error))
  } finally {
    if (dialogState.id === id) {
      dialogState.loading = false
      $('project-loading').hidden = true
    }
  }
  if (dialogState.id === id && dialogState.tab === 'agents' && !dialogState.agents) void loadProjectAgents()
  if (dialogState.id === id && dialogState.tab === 'plan' && !dialogState.plan) void loadPlan(id)
  if (dialogState.id === id && dialogState.tab === 'rules' && !dialogState.rules) void loadRules(id)
}

async function loadProjectAgents() {
  const dialogState = state.projectDialog
  const id = dialogState.id
  dialogState.agentsError = ''
  renderProjectAgents()
  try {
    const agents = await call('alma.agents')
    if (dialogState.id !== id) return
    dialogState.agents = agents
  } catch (error) {
    if (dialogState.id !== id) return
    dialogState.agentsError = `读取 agent 失败：${errorText(error)}`
  }
  renderProjectAgents()
}

// The task graph: Alma's per-project plan, drawn from the read route and written through the seven
// plan requests. Every write keeps its form in state so a refusal can leave the typed text in place;
// a success shows a notice and re-reads the plan. Statuses come from Alma as strings; the labels
// below are only for known ones, and an unknown status is shown as Alma sent it.
const planStatusLabels = { pending: '待办', ready: '就绪', in_progress: '进行中', blocked: '受阻', done: '完成' }
const planBlockTypes = { implementation: '实现', review: '评审' }
// Reset and archive need two clicks: the first arms and explains, and four seconds without a second
// click put the button back. The timer lives outside state so a re-render does not forget it.
let planConfirmTimer = 0

function planStatus(status) {
  const chip = make('span', planStatusLabels[status] || status, 'plan-status')
  chip.dataset.status = status
  return chip
}

function clearPlanConfirm() {
  if (planConfirmTimer) {
    clearTimeout(planConfirmTimer)
    planConfirmTimer = 0
  }
}

function armPlanConfirm(kind, text) {
  const dialogState = state.projectDialog
  clearPlanConfirm()
  dialogState.planConfirm = kind
  dialogState.planNotice = text
  dialogState.planWriteError = ''
  planConfirmTimer = setTimeout(() => {
    planConfirmTimer = 0
    if (dialogState.planConfirm !== kind) return
    dialogState.planConfirm = ''
    dialogState.planNotice = ''
    renderPlan()
  }, 4000)
  renderPlan()
}

function openPlanForm(form) {
  const dialogState = state.projectDialog
  if (dialogState.planBusy) return
  dialogState.planForm = form
  dialogState.planWriteError = ''
  dialogState.planConfirm = ''
  clearPlanConfirm()
  renderPlan()
}

function cancelPlanForm() {
  state.projectDialog.planForm = null
  state.projectDialog.planWriteError = ''
  renderPlan()
}

function planField(labelText, control) {
  const label = make('label')
  label.append(make('span', labelText), control)
  return label
}

function planFormActions(label, run) {
  const actions = make('div', '', 'plan-form-actions')
  const submit = button(label, '', () => run())
  submit.disabled = Boolean(state.projectDialog.planBusy)
  const cancel = button('取消', '', () => cancelPlanForm())
  cancel.disabled = Boolean(state.projectDialog.planBusy)
  actions.append(submit, cancel)
  return actions
}

// One inline form, drawn under the row (or in the plan-level actions) it belongs to. Text lives in
// `state.projectDialog.planForm`, so a failed write and a re-render both keep what was typed.
function planFormNode(form) {
  const wrap = make('div', '', 'plan-form')
  if (form.kind === 'submit') {
    const area = make('textarea')
    area.rows = 4
    area.placeholder = '写明这次改了什么、怎么验证的'
    area.value = form.report || ''
    area.oninput = () => { form.report = area.value }
    wrap.append(planField('实现报告', area), planFormActions('提交报告', () => void submitPlanForm()))
  } else if (form.kind === 'block') {
    const input = make('input')
    input.type = 'text'
    input.placeholder = '为什么无法继续'
    input.maxLength = 500
    input.value = form.reason || ''
    input.oninput = () => { form.reason = input.value }
    wrap.append(planField('受阻原因', input), planFormActions('标记受阻', () => void blockPlanForm()))
  } else if (form.kind === 'review') {
    const select = make('select')
    for (const [value, label] of [['passed', '通过'], ['needs_changes', '要求修改']]) {
      const option = make('option', label)
      option.value = value
      select.append(option)
    }
    select.value = form.verdict === 'needs_changes' ? 'needs_changes' : 'passed'
    select.onchange = () => {
      form.verdict = select.value
      area.placeholder = select.value === 'needs_changes' ? '要求修改时必须写明需要改什么' : '可选：评审说明'
    }
    const area = make('textarea')
    area.rows = 4
    area.placeholder = form.verdict === 'needs_changes' ? '要求修改时必须写明需要改什么' : '可选：评审说明'
    area.value = form.notes || ''
    area.oninput = () => { form.notes = area.value }
    wrap.append(planField('评审结论', select), planField('评审意见', area), planFormActions('提交评审', () => void reviewPlanForm()))
  } else if (form.kind === 'resolve') {
    const area = make('textarea')
    area.rows = 4
    area.placeholder = '写明这次返工怎么处理了评审意见'
    area.value = form.report || ''
    area.oninput = () => { form.report = area.value }
    wrap.append(planField('返工报告', area), planFormActions('提交返工报告', () => void resolvePlanForm()))
  }
  return wrap
}

function planBlockRow(block) {
  const dialogState = state.projectDialog
  const plan = dialogState.plan
  const writable = Boolean(plan?.exists) && !dialogState.planError
  const row = make('div', '', 'plan-block')
  row.dataset.ref = block.ref
  const head = make('div', '', 'plan-block-head')
  head.append(planStatus(block.status))
  const type = planBlockTypes[block.type] || block.type
  if (type) head.append(make('span', type, 'plan-block-type'))
  head.append(make('span', block.title, 'plan-block-title'))
  const meta = []
  if (block.runs > 0) meta.push(`第 ${block.runs} 次`)
  if (block.type === 'review') meta.push(`评审 ${block.cycles} 次`)
  if (meta.length) head.append(make('span', meta.join(' · '), 'plan-meta'))
  row.append(head)
  if (block.blockedReason) row.append(make('div', `受阻：${block.blockedReason}`, 'plan-block-reason'))
  if (!writable) return row
  // Finished blocks accept no write; Alma would refuse every one of them. A blocked block offers
  // only "解除受阻", which is the one write Alma allows there.
  const actions = make('div', '', 'plan-block-actions')
  const add = (label, run, className = '') => {
    const action = button(label, className, run)
    action.disabled = Boolean(dialogState.planBusy)
    actions.append(action)
  }
  if (block.status === 'blocked') add('解除受阻', () => void unblockPlanBlock(block.ref))
  else if (block.type === 'implementation' && block.status !== 'done') {
    add('提交报告', () => openPlanForm({ kind: 'submit', ref: block.ref, report: '' }))
    add('标记受阻', () => openPlanForm({ kind: 'block', ref: block.ref, reason: '' }))
  }
  if (block.type === 'review' && block.status !== 'done' && block.status !== 'blocked') add('评审', () => openPlanForm({ kind: 'review', ref: block.ref, verdict: 'passed', notes: '' }))
  if (actions.childNodes.length) row.append(actions)
  if (dialogState.planForm && dialogState.planForm.ref === block.ref) row.append(planFormNode(dialogState.planForm))
  return row
}

function planTaskRow(task) {
  const row = make('div', '', 'plan-task')
  const head = make('div', '', 'plan-task-head')
  head.append(planStatus(task.status), make('span', task.id, 'plan-task-id'), make('span', task.title, 'plan-task-title'))
  row.append(head)
  if (task.deps.length) row.append(make('div', `依赖：${task.deps.join('、')}`, 'plan-deps'))
  for (const block of task.blocks) row.append(planBlockRow(block))
  return row
}

function renderPlanClaim() {
  const dialogState = state.projectDialog
  const box = $('plan-claim-result')
  const claim = dialogState.planClaim
  box.replaceChildren()
  box.hidden = !claim
  if (!claim) return
  const meta = make('div', '', 'plan-claim-meta')
  if (claim.kind === 'block') {
    meta.append(make('span', `任务块 ${claim.ref}`), make('span', claim.alreadyClaimed ? '此前已领取' : '新领取'))
    const type = planBlockTypes[claim.blockType] || claim.blockType
    if (type) meta.append(make('span', type))
  } else if (claim.kind === 'feedback') {
    meta.append(make('span', '这是评审反馈返工'), make('span', claim.alreadyClaimed ? '此前已领取' : '新领取'))
    if (claim.feedbackId) meta.append(make('span', claim.feedbackId))
  } else {
    meta.append(make('span', '没有可领取的工作'))
  }
  box.append(meta)
  if (claim.kind === 'none' && claim.reason) box.append(make('p', claim.reason, 'plan-claim-reason'))
  // The packet is Alma's work instructions: plain text, never markup.
  if (claim.packet) {
    const pre = make('pre', '', 'plan-packet')
    pre.textContent = claim.packet
    box.append(pre)
  }
}

function renderPlanActions(plan, writable) {
  const dialogState = state.projectDialog
  const box = $('plan-actions')
  box.replaceChildren()
  box.hidden = !writable
  if (!writable) return
  if (plan.hasFeedback) {
    if (dialogState.planForm && dialogState.planForm.kind === 'resolve') box.append(planFormNode(dialogState.planForm))
    else {
      const resolve = button('处理评审反馈', '', () => openPlanForm({ kind: 'resolve', report: '' }))
      resolve.disabled = Boolean(dialogState.planBusy)
      box.append(resolve)
    }
  }
  const armed = dialogState.planConfirm === 'reset' ? '确认重置' : '重置计划'
  const reset = button(armed, dialogState.planConfirm === 'reset' ? 'confirm' : '', () => void resetPlan())
  reset.disabled = Boolean(dialogState.planBusy)
  const archiveLabel = dialogState.planConfirm === 'archive' ? '确认归档' : '归档计划'
  const archive = button(archiveLabel, dialogState.planConfirm === 'archive' ? 'confirm' : '', () => void archivePlan())
  archive.disabled = Boolean(dialogState.planBusy)
  box.append(reset, archive)
}

function renderPlan() {
  const dialogState = state.projectDialog
  const plan = dialogState.plan
  const planError = $('plan-error')
  planError.textContent = dialogState.planError || dialogState.planWriteError
  planError.hidden = !planError.textContent
  const tools = $('plan-tools')
  const claim = $('plan-claim')
  const refresh = $('plan-refresh')
  const notice = $('plan-notice')
  const actions = $('plan-actions')
  notice.textContent = dialogState.planNotice
  notice.hidden = !dialogState.planNotice
  const progressText = $('plan-progress-text')
  const bar = $('plan-bar')
  const summary = $('plan-summary')
  const list = $('plan-list')
  $('plan-stamp').textContent = ''
  renderPlanClaim()
  if (dialogState.planLoading && !plan) {
    tools.hidden = true
    actions.hidden = true
    progressText.textContent = ''
    bar.hidden = true
    summary.replaceChildren()
    list.replaceChildren(make('div', '正在读取任务计划…', 'plan-empty'))
    return
  }
  if (!plan) {
    tools.hidden = true
    actions.hidden = true
    progressText.textContent = ''
    bar.hidden = true
    summary.replaceChildren()
    list.replaceChildren()
    return
  }
  // A plan that does not exist, or a read that failed, is not writable: only a refresh stays.
  const writable = plan.exists && !dialogState.planError
  const busy = Boolean(dialogState.planBusy)
  tools.hidden = false
  claim.hidden = !writable
  claim.disabled = busy || dialogState.planLoading
  refresh.disabled = busy || dialogState.planLoading
  if (!plan.exists) {
    actions.hidden = true
    progressText.textContent = ''
    bar.hidden = true
    summary.replaceChildren()
    list.replaceChildren(make('div', '这个项目还没有任务计划。可以在 Alma 里用计划模式创建。', 'plan-empty'))
    return
  }
  const total = plan.progress.total
  progressText.textContent = `已完成 ${plan.progress.done} / ${total}`
  bar.hidden = false
  bar.max = total || 1
  bar.value = plan.progress.done
  summary.replaceChildren()
  if (plan.title) summary.append(make('div', plan.title, 'plan-title'))
  if (plan.goal) summary.append(make('p', plan.goal, 'plan-goal'))
  if (plan.current) summary.append(make('div', `进行中：${plan.current}`, 'plan-current'))
  if (plan.hasFeedback) summary.append(make('div', '有未处理的评审反馈', 'plan-feedback'))
  const rows = plan.tasks.map(planTaskRow)
  list.replaceChildren(...(rows.length ? rows : [make('div', '任务计划还没有任务。', 'plan-empty')]))
  renderPlanActions(plan, writable)
  const updated = plan.updatedAt ? new Date(plan.updatedAt) : null
  $('plan-stamp').textContent = updated && !Number.isNaN(updated.getTime()) ? `任务计划更新：${updated.toLocaleString()}` : ''
}

async function loadPlan(id) {
  const dialogState = state.projectDialog
  if (!id) return
  dialogState.planLoading = true
  dialogState.planError = ''
  renderPlan()
  try {
    const plan = await call('alma.plan', { workspaceId: id })
    // The dialog may have switched project while the read was in flight: a stale plan must not land.
    if (dialogState.id !== id) return
    dialogState.plan = plan
  } catch (error) {
    if (dialogState.id !== id) return
    dialogState.planError = errorText(error)
  } finally {
    if (dialogState.id === id) {
      dialogState.planLoading = false
      renderPlan()
    }
  }
}

// Every write goes through here: one place to set the busy flag, clear the last refusal, run the
// bridge call, keep the form on failure, and re-read the plan on success. `success` may read the
// narrow result to phrase its notice; only claim stores that result for the packet view.
async function runPlanWrite(name, input, success, options = {}) {
  const dialogState = state.projectDialog
  const id = dialogState.id
  if (!id || dialogState.planBusy) return
  dialogState.planBusy = name
  dialogState.planWriteError = ''
  dialogState.planNotice = ''
  renderPlan()
  try {
    const result = await call(name, { workspaceId: id, ...input })
    if (dialogState.id !== id) return
    dialogState.planNotice = typeof success === 'function' ? success(result) : success
    if (options.claim) dialogState.planClaim = result
    if (options.archive || options.reset) dialogState.planClaim = null
    dialogState.planForm = null
    dialogState.planConfirm = ''
    clearPlanConfirm()
    await loadPlan(id)
  } catch (error) {
    // Keep the form (and everything typed into it) exactly as it was; the error sits above it.
    if (dialogState.id !== id) return
    dialogState.planWriteError = errorText(error)
  } finally {
    if (dialogState.id === id) {
      dialogState.planBusy = ''
      renderPlan()
    }
  }
}

function claimPlanNext() {
  return runPlanWrite('alma.plan.claim', {}, result => {
    if (result.kind === 'feedback') return '已领取评审反馈返工，工作说明见上方。'
    if (result.kind === 'block') return `已领取任务块 ${result.ref}，工作说明见上方。`
    return '没有可领取的工作。'
  }, { claim: true })
}

async function submitPlanForm() {
  const dialogState = state.projectDialog
  const form = dialogState.planForm
  if (!form || form.kind !== 'submit' || dialogState.planBusy) return
  const report = (form.report || '').trim()
  if (!report) {
    dialogState.planWriteError = '报告内容不能为空'
    renderPlan()
    return
  }
  await runPlanWrite('alma.plan.submit', { ref: form.ref, report }, `已提交 ${form.ref} 的实现报告。`)
}

async function blockPlanForm() {
  const dialogState = state.projectDialog
  const form = dialogState.planForm
  if (!form || form.kind !== 'block' || dialogState.planBusy) return
  const reason = (form.reason || '').trim()
  if (!reason) {
    dialogState.planWriteError = '标记受阻时必须填写原因'
    renderPlan()
    return
  }
  await runPlanWrite('alma.plan.blocked', { ref: form.ref, blocked: true, reason }, `已标记 ${form.ref} 受阻。`)
}

function unblockPlanBlock(ref) {
  return runPlanWrite('alma.plan.blocked', { ref, blocked: false }, `已解除 ${ref} 的受阻。`)
}

async function reviewPlanForm() {
  const dialogState = state.projectDialog
  const form = dialogState.planForm
  if (!form || form.kind !== 'review' || dialogState.planBusy) return
  const verdict = form.verdict === 'needs_changes' ? 'needs_changes' : 'passed'
  const notes = (form.notes || '').trim()
  if (verdict === 'needs_changes' && !notes) {
    dialogState.planWriteError = '要求修改时必须填写评审意见'
    renderPlan()
    return
  }
  await runPlanWrite('alma.plan.review', { ref: form.ref, verdict, notes }, result => {
    if (result.outcome === 'max_cycles') return '评审已记录，并达到评审轮次上限。'
    return verdict === 'passed' ? '评审已通过。' : '已要求修改，并开启评审反馈。'
  })
}

async function resolvePlanForm() {
  const dialogState = state.projectDialog
  const form = dialogState.planForm
  if (!form || form.kind !== 'resolve' || dialogState.planBusy) return
  const report = (form.report || '').trim()
  if (!report) {
    dialogState.planWriteError = '返工报告不能为空'
    renderPlan()
    return
  }
  await runPlanWrite('alma.plan.resolve', { report }, result => result.feedbackId ? `已解决评审反馈 ${result.feedbackId}。` : '已解决评审反馈。')
}

function resetPlan() {
  const dialogState = state.projectDialog
  if (dialogState.planBusy) return
  if (dialogState.planConfirm !== 'reset') {
    armPlanConfirm('reset', '再次点击「确认重置」会清空所有任务块的进度（完成状态、评审轮次和反馈），任务图本身保留。4 秒内不确认会自动取消。')
    return
  }
  clearPlanConfirm()
  void runPlanWrite('alma.plan.reset', {}, '任务计划已重置。', { reset: true })
}

function archivePlan() {
  const dialogState = state.projectDialog
  if (dialogState.planBusy) return
  if (dialogState.planConfirm !== 'archive') {
    armPlanConfirm('archive', '再次点击「确认归档」会移走这个项目的任务计划，任务图标签随后变空。4 秒内不确认会自动取消。')
    return
  }
  clearPlanConfirm()
  // Alma's own answer names the machine directory it archived into; the notice says only that it is gone.
  void runPlanWrite('alma.plan.archive', {}, '任务计划已归档。', { archive: true })
}

async function copyRuleCommand(command) {
  try {
    await navigator.clipboard.writeText(command)
    showFeedback('已复制完整命令')
  } catch {
    showFeedback('复制失败，请手动选择命令文本', true)
  }
}

// Approval rules: the plugin's own, service+project+directory-scoped policy. Its switch covers either
// only the stored rules (the default) or, when the person confirms the broader scope, any request
// that passes the same safety gates. Every row is provable against Alma's own workspace and pending
// list; nothing here changes Alma's permissions, and each auto-approval only answers the single
// request it matched. The panel says, in plain words, what is covered and what still needs a person,
// and lists the recent automatic approvals kept by the worker.
const approvalAutoOperationLabels = { 'safe-readonly': '只读范围', 'stored-command': '记住的命令' }
const approvalScopeOf = rules => (rules?.scope === 'readonly' ? 'readonly' : 'rules')
function approvalAutoOperationLabel(operation) {
  return approvalAutoOperationLabels[operation] || (operation ? `固定命令 ${operation}` : '自动通过')
}
// Same defensive shape as the worker's receipt: one line, bounded, never markup.
function approvalAutoText(command) {
  const flat = String(command ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat
}
function approvalAutoTime(at) {
  const date = new Date(Number(at))
  if (!Number.isFinite(date.getTime())) return ''
  const pad = value => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
function renderRules() {
  const dialogState = state.projectDialog
  const rules = dialogState.rules
  const busy = Boolean(dialogState.rulesBusy)
  const scope = $('rules-scope')
  if (scope) {
    scope.replaceChildren()
    if (rules) {
      scope.append(
        document.createTextNode('当前服务 '),
        make('code', rules.service, 'rules-scope-value'),
        document.createTextNode(' · 项目 '),
        document.createTextNode(`${rules.workspaceName}（${rules.workspaceId}）`),
        document.createTextNode(' · 已验证目录 '),
        make('code', rules.workspacePath, 'rules-scope-value rules-path-value'),
        document.createTextNode('。规则只绑定此服务与此项目；目录类规则还绑定 Alma 验证的目录，项目移动后旧规则失效，需重新添加。从审批卡片记住的命令保留目录仅用于展示，仍按完全相同的文本匹配，项目路径变化不影响它。')
      )
    }
  }
  const toggle = $('rules-enabled')
  toggle.checked = Boolean(rules && rules.enabled)
  toggle.disabled = !rules || busy
  const error = $('rules-error')
  error.textContent = dialogState.rulesError
  error.hidden = !dialogState.rulesError
  // Clearing everything is one action with two clicks: it revokes every rule, turns the switch off
  // and returns the scope to the narrow default, so it never happens on a single stray click.
  const clear = $('rules-clear')
  if (clear) {
    const hasSomething = Boolean(rules) && (rules.rules.length > 0 || rules.enabled || approvalScopeOf(rules) === 'readonly')
    const armed = Boolean(rules) && dialogState.rulesClear
    clear.hidden = !hasSomething
    clear.textContent = armed ? '再点一次：清除全部并关闭自动批准' : '清除全部规则'
    clear.classList.toggle('armed', armed)
    clear.disabled = !hasSomething || busy
    clear.setAttribute('aria-label', armed ? '再点一次清除全部规则、关闭自动批准并恢复为仅记住的命令范围' : '清除全部规则')
  }
  // Scope radios: choosing the broader "read-only" scope only arms a confirmation; the risk text is
  // displayed and nothing is written until the person presses the confirm button a second time.
  const mode = $('rules-mode')
  const rulesChoice = $('rules-mode-rules')
  const readonlyChoice = $('rules-mode-readonly')
  const confirm = $('rules-readonly-confirm')
  const confirming = Boolean(rules && dialogState.rulesScopeConfirm)
  if (mode) mode.hidden = !rules
  if (rulesChoice) {
    rulesChoice.checked = Boolean(rules) && approvalScopeOf(rules) !== 'readonly' && !confirming
    rulesChoice.disabled = !rules || busy
  }
  if (readonlyChoice) {
    readonlyChoice.checked = Boolean(rules) && (approvalScopeOf(rules) === 'readonly' || confirming)
    readonlyChoice.disabled = !rules || busy
  }
  if (confirm) confirm.hidden = !confirming
  const list = $('rules-list')
  const catalog = $('rules-catalog')
  const coverage = $('rules-coverage')
  if (!rules) {
    const text = dialogState.rulesLoading ? '正在读取批准规则…' : ''
    list.replaceChildren(...(text ? [make('div', text, 'rules-empty')] : []))
    catalog.replaceChildren()
    if (coverage) coverage.replaceChildren()
    const autoField = $('rules-auto-field')
    const autoLog = $('rules-auto-log')
    if (autoField) autoField.hidden = true
    if (autoLog) autoLog.replaceChildren()
    return
  }
  const commandLine = command => {
    const line = make('div', '', 'rules-command-line')
    line.append(make('code', command, 'rules-command'))
    const copy = make('button', '复制', 'rules-copy')
    copy.type = 'button'
    copy.dataset.command = command
    copy.title = '复制完整命令，可直接发给项目线程'
    line.append(copy)
    return line
  }
  const rows = rules.rules.map(rule => {
    const row = make('div', '', 'rules-row')
    const text = make('div', '', 'rules-row-text')
    const head = make('div', '', 'rules-row-head')
    head.append(make('span', rule.kind === 'command' ? '记住的命令' : rule.label, 'rules-label'))
    // A remembered command is matched by its exact text, so a changed project directory does not make
    // it stale. Only a catalog operation rule depends on the directory Alma reports now.
    const matches = rule.kind === 'command' || rule.pathMatches
    const covered = rules.enabled && matches
    head.append(make('span', matches ? (rules.enabled ? '自动覆盖' : '已添加') : '路径已变化', `rules-status ${covered ? 'covered' : matches ? 'idle' : 'stale'}`))
    text.append(head, commandLine(rule.command), make('span',
      rule.kind === 'command'
        ? `保存目录 ${rule.path}（仅展示；此规则按完全相同的命令文本匹配，项目路径变化不影响它）`
        : `绑定目录 ${rule.path}`,
      'rules-path'))
    if (rule.kind !== 'command' && !rule.pathMatches) {
      text.append(make('span', `Alma 当前报告 ${rules.workspacePath}；此规则不会匹配任何请求，请更新路径或撤销后重新添加。`, 'rules-warning'))
    }
    const actions = make('div', '', 'rules-row-actions')
    if (rule.kind !== 'command' && !rule.pathMatches) {
      const refresh = make('button', '更新路径', 'rules-refresh')
      refresh.type = 'button'
      refresh.dataset.operation = rule.operation
      refresh.disabled = busy
      actions.append(refresh)
    }
    const remove = make('button', '撤销', 'rules-remove')
    remove.type = 'button'
    remove.dataset.ruleId = rule.id
    remove.disabled = busy
    actions.append(remove)
    row.append(text, actions)
    return row
  })
  list.replaceChildren(...(rows.length ? rows : [make('div', '还没有规则。', 'rules-empty')]))
  const used = new Map(rules.rules.filter(rule => rule.kind === 'operation').map(rule => [rule.operation, rule]))
  catalog.replaceChildren(...rules.operations.map(operation => {
    const row = make('div', '', 'rules-row')
    const text = make('div', '', 'rules-row-text')
    const head = make('div', '', 'rules-row-head')
    head.append(make('span', operation.label, 'rules-label'))
    const existing = used.get(operation.id)
    if (existing) head.append(make('span', existing.pathMatches ? '已添加' : '需更新路径', `rules-status ${existing.pathMatches ? 'idle' : 'stale'}`))
    text.append(head, commandLine(operation.command))
    if (operation.description) text.append(make('span', operation.description, 'rules-description'))
    const actions = make('div', '', 'rules-row-actions')
    // Every catalog operation embeds the verified absolute path. Nothing whose meaning depends on an
    // unprovable working directory is offered.
    const label = operation.needsCwd ? '需目录' : existing ? (existing.pathMatches ? '已添加' : '更新路径') : '添加'
    const add = make('button', label, 'rules-add')
    add.type = 'button'
    add.dataset.operation = operation.id
    add.disabled = Boolean(existing?.pathMatches) || busy || operation.needsCwd
    actions.append(add)
    row.append(text, actions)
    return row
  }))
  if (!coverage) return
  const active = rules.rules.filter(rule => rule.kind === 'command' || rule.pathMatches)
  const remembered = active.filter(rule => rule.kind === 'command').length
  const readonlyScope = rules.enabled && approvalScopeOf(rules) === 'readonly'
  const covered = make('div', '', 'rules-coverage-block')
  covered.append(make('strong', readonlyScope || (rules.enabled && active.length) ? '会被自动覆盖' : '当前没有自动覆盖', 'rules-coverage-title'))
  if (!rules.enabled) {
    covered.append(make('p', '总开关已关闭：即使命令与下面的规则完全一致，所有审批仍会留给你。', 'rules-note'))
  } else if (readonlyScope) {
    covered.append(make('p', '范围「Alma 判定的只读命令」：只要请求来自本机交互或 thread-send（alma thread send / spawn）、工具为 bash、类型为 warning、Alma 分类为 medium 且 mightModifyFiles: false，并且插件回读 Alma 的待批行、线程与项目一致，就会自动 allow_once——不要求命令文本出现在下面的规则里。', 'rules-note'))
    covered.append(make('p', active.length ? `下面 ${active.length} 条规则仍然有效，但在这个范围下不再是自动批准的必要条件。` : '当前没有规则；自动批准完全依赖上面的安全门。', 'rules-note'))
  } else if (!active.length) {
    covered.append(make('p', '还没有绑定当前目录的规则：所有审批都会留给你。', 'rules-note'))
  } else {
    covered.append(make('p', '仅当请求来自本机交互或 thread-send（alma thread send / spawn），Alma 把它分类为 medium 且 mightModifyFiles: false，并且命令与下列全文完全一致时，插件才会代为 allow_once：', 'rules-note'))
    const ul = make('ul', '', 'rules-coverage-list')
    for (const rule of active) ul.append(make('li', rule.command, 'rules-command'))
    covered.append(ul)
    if (remembered) {
      covered.append(make('p', `其中 ${remembered} 条是你在审批卡片上「记住」的命令：它们只匹配完全相同的文本（逐字节），并绑定到保存时的服务与项目；项目目录变化不会让它们失效。`, 'rules-note'))
    }
  }
  const manual = make('div', '', 'rules-coverage-block')
  manual.append(make('strong', '仍然需要人工处理', 'rules-coverage-title'))
  manual.append(make('p', readonlyScope
    ? '高风险或写入类请求（riskLevel 不是 medium，或 mightModifyFiles 为 true）、ACP 工具、外部渠道 / cron / dispatch / routed 来源、其他项目或其他 Alma 服务、无法回读 Alma 权威待批行或线程/项目不一致的请求，以及总开关关闭时的全部请求。'
    : '与已记住命令不逐字节相同的任何命令（多一个空格、换行、前后缀、脚本、管道）、目录类规则中路径已变化的命令、其他项目或其他 Alma 服务、外部渠道 / cron / dispatch / routed 来源、高风险或写入类请求，以及总开关关闭时的全部请求。', 'rules-note'))
  coverage.replaceChildren(covered, manual)
  const autoField = $('rules-auto-field')
  const autoLog = $('rules-auto-log')
  if (autoField && autoLog) {
    const recent = Array.isArray(rules.recentAuto) ? rules.recentAuto : []
    const total = Number(rules.autoCount) || 0
    autoField.hidden = !total && !recent.length
    const title = $('rules-auto-title')
    if (title) title.textContent = total ? `最近的自动通过（累计 ${total} 次，显示最近 ${recent.length} 条）` : '最近的自动通过'
    autoLog.replaceChildren(...recent.map(record => {
      const operation = typeof record?.operation === 'string' ? record.operation : ''
      const row = make('div', '', 'rules-auto-row')
      row.append(
        make('span', approvalAutoTime(record?.at), 'rules-auto-time'),
        make('span', approvalAutoOperationLabel(operation), 'rules-auto-op'),
        make('code', approvalAutoText(record?.command), 'rules-auto-command')
      )
      return row
    }))
  }
}

async function loadRules(id) {
  const dialogState = state.projectDialog
  if (!id) return
  dialogState.rulesLoading = true
  dialogState.rulesError = ''
  renderRules()
  try {
    // Name the service the dialog currently shows. If Alma's address was switched while the dialog
    // was open, the worker refuses instead of returning another service's rules for the same id.
    const rules = await call('alma.approval.rules', {
      workspaceId: id,
      ...(dialogState.rules?.service ? { service: dialogState.rules.service } : {})
    })
    if (dialogState.id !== id) return
    dialogState.rules = rules
  } catch (error) {
    if (dialogState.id !== id) return
    dialogState.rulesError = errorText(error)
  } finally {
    if (dialogState.id === id) {
      dialogState.rulesLoading = false
      renderRules()
    }
  }
}

async function writeRules(request, input, feedback) {
  const dialogState = state.projectDialog
  const id = dialogState.id
  if (!id || dialogState.rulesBusy) return
  if (!dialogState.rules?.service) {
    dialogState.rulesError = '规则尚未加载，请先刷新后再修改'
    renderRules()
    return
  }
  dialogState.rulesBusy = request
  dialogState.rulesError = ''
  renderRules()
  try {
    const rules = await call(request, { ...input, workspaceId: id, service: dialogState.rules.service })
    if (dialogState.id !== id) return
    dialogState.rules = rules
    showFeedback(feedback)
  } catch (error) {
    if (dialogState.id === id) dialogState.rulesError = errorText(error)
  } finally {
    if (dialogState.id === id) {
      dialogState.rulesBusy = ''
      renderRules()
    }
  }
}

const addRule = operation => writeRules('alma.approval.rule.add', { operation }, '已添加批准规则')
const removeRule = ruleId => writeRules('alma.approval.rule.remove', { ruleId }, '已撤销批准规则')
const toggleRulesEnabled = enabled => writeRules('alma.approval.rules.enable', { enabled }, enabled ? '已启用批准规则' : '已关闭批准规则')
// Clearing every rule is two clicks: the first only arms the label, the second writes. It revokes the
// rules, turns the switch off and resets the scope, so re-enabling later starts narrow.
function requestClearRules() {
  const dialogState = state.projectDialog
  if (!dialogState.rules || dialogState.rulesBusy) return
  if (!dialogState.rulesClear) {
    dialogState.rulesClear = true
    renderRules()
    return
  }
  dialogState.rulesClear = false
  void writeRules('alma.approval.rules.clear', {}, '已清除全部规则；自动批准已关闭，范围已恢复为仅记住的命令')
}
// First click arms the risk explanation; only the explicit confirm button writes the broader scope.
function chooseRulesScope(scope, confirmed = false) {
  const dialogState = state.projectDialog
  if (!dialogState.rules || dialogState.rulesBusy) return
  if (scope === 'readonly' && !confirmed) {
    dialogState.rulesScopeConfirm = true
    renderRules()
    return
  }
  dialogState.rulesScopeConfirm = false
  void writeRules(
    'alma.approval.rules.scope',
    scope === 'readonly' ? { scope: 'readonly', confirmReadOnly: true } : { scope: 'rules' },
    scope === 'readonly' ? '已开启「Alma 判定的只读命令」自动批准' : '已改为仅记住的命令，其他命令不再自动通过'
  )
}

function openProjectDialog(tab = 'card') {
  const id = currentProjectId()
  toggleThreadMenu(false)
  if (!id) {
    showFeedback('先选择一个项目', true)
    return
  }
  const dialogState = state.projectDialog
  const changed = dialogState.id !== id
  dialogState.id = id
  dialogState.info = changed ? null : dialogState.info
  dialogState.agents = changed ? null : dialogState.agents
  dialogState.agentsError = ''
  dialogState.plan = changed ? null : dialogState.plan
  dialogState.planLoading = false
  dialogState.planError = ''
  dialogState.planWriteError = ''
  dialogState.planNotice = ''
  dialogState.planClaim = null
  dialogState.planBusy = ''
  dialogState.planForm = null
  dialogState.planConfirm = ''
  clearPlanConfirm()
  dialogState.rules = changed ? null : dialogState.rules
  dialogState.rulesLoading = false
  dialogState.rulesError = ''
  dialogState.rulesBusy = ''
  dialogState.rulesScopeConfirm = false
  dialogState.rulesClear = false
  dialogState.saving = false
  if (changed) {
    $('project-title').textContent = projectFor(id)?.name || '项目'
    $('project-path').textContent = projectFor(id)?.path || ''
    for (const field of ['card-brief', 'card-focus', 'config-agents', 'config-skills', 'config-model', 'config-tools', 'config-bound-models', 'config-bound-agents', 'config-servers']) $(field).value = ''
    dialogState.resume = []
    renderResume()
    $('card-stamp').textContent = ''
    $('config-stamp').textContent = ''
    renderProjectAgents()
    renderPlan()
    renderRules()
  }
  setProjectTab(tab)
  setProjectError()
  if (!projectDialog.open) projectDialog.showModal()
  $('project-save').disabled = false
  $('project-refresh').disabled = false
  if (!dialogState.info || changed) void loadProjectDialog(id)
  else if (tab === 'agents' && !dialogState.agents) void loadProjectAgents()
  else if (tab === 'plan' && !dialogState.plan) void loadPlan(id)
  else if (tab === 'rules') {
    if (!dialogState.rules) void loadRules(id)
    else renderRules()
  }
  else if (tab === 'card') $('card-brief').focus()
}

async function saveProjectDialog() {
  const dialogState = state.projectDialog
  if (!dialogState.id || dialogState.saving) return
  // Agents, task plan and approval rules are read or changed in place; there is nothing to save.
  if (dialogState.tab !== 'card' && dialogState.tab !== 'config') return
  dialogState.saving = $('project-save').disabled = $('project-refresh').disabled = true
  setProjectError()
  try {
    if (dialogState.tab === 'card') {
      const info = await call('alma.project.card.save', {
        workspaceId: dialogState.id,
        brief: $('card-brief').value,
        focus: $('card-focus').value,
        resume: dialogState.resume.map(item => ({ uri: item.uri, label: item.label, note: item.note || '' }))
      })
      if (dialogState.id !== info.id) return
      dialogState.info = info
      fillProjectDialog()
      showFeedback('项目卡片已保存')
    } else if (dialogState.tab === 'config') {
      const info = await call('alma.project.config.save', {
        workspaceId: dialogState.id,
        preferredAgents: splitList($('config-agents').value),
        preferredSkills: splitList($('config-skills').value),
        defaultModel: $('config-model').value.trim(),
        defaultReasoningEffort: $('config-effort').value,
        restricted: {
          tools: splitList($('config-tools').value),
          models: splitList($('config-bound-models').value),
          agents: splitList($('config-bound-agents').value),
          mcpServers: splitList($('config-servers').value)
        }
      })
      if (dialogState.id !== info.id) return
      dialogState.info = info
      fillProjectDialog()
      showFeedback('项目运行配置已保存')
    }
  } catch (error) {
    setProjectError(errorText(error))
  } finally {
    dialogState.saving = false
    $('project-save').disabled = false
    $('project-refresh').disabled = false
  }
}

function closeProjectDialog() {
  if (state.projectDialog.saving) return
  projectDialog.close()
  $('project-info').focus()
}

// The skills dialog: Alma's skill library as its own Skills screen reads it. Rows come from one list
// call; the markdown body only from the detail read, because the list endpoint strips it.
const sourceLabels = { bundled: '内置', personal: '个人', 'claude-code': 'Claude Code' }
const sourceOrder = { bundled: 0, personal: 1, 'claude-code': 2 }

function skillMatches(skill, query) {
  if (!query) return true
  return `${skill.name} ${skill.description} ${skill.source}`.toLowerCase().includes(query.toLowerCase())
}

function skillRow(skill) {
  const saving = state.skillsDialog.savingId === skill.id
  const row = make('div', '', `skill-row${skill.enabled ? '' : ' disabled'}`)
  row.setAttribute('role', 'listitem')
  const toggle = make('label', '', 'skill-toggle')
  toggle.title = skill.enabled ? '停用这个技能' : '启用这个技能'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = skill.enabled
  input.disabled = !!saving
  input.addEventListener('change', () => void toggleSkill(skill, input.checked))
  toggle.append(input)
  const main = button('', 'skill-main', () => void openSkillDetail(skill))
  const head = make('span', '', 'skill-name-row')
  head.append(make('span', skill.name, 'skill-name'), make('span', sourceLabels[skill.source] || skill.source, 'skill-source'))
  main.append(head)
  if (skill.description) main.append(make('span', skill.description, 'skill-desc'))
  row.append(toggle, main)
  return row
}

function renderSkillDetail() {
  const dialogState = state.skillsDialog
  const detail = dialogState.detail
  const head = dialogState.skills.find(skill => skill.id === dialogState.detailId)
  $('skill-title').textContent = detail?.name || head?.name || '技能'
  if (!detail) {
    $('skill-meta').textContent = ''
    $('skill-detail-toggle').hidden = true
    $('skill-body').replaceChildren(...(dialogState.detailError
      ? [make('div', dialogState.detailError, 'nav-empty project-error')]
      : [make('div', '正在读取技能正文…', 'nav-empty project-loading')]))
    return
  }
  const meta = [
    sourceLabels[detail.source] || detail.source,
    detail.path,
    detail.updatedAt ? `更新于 ${new Date(detail.updatedAt).toLocaleString()}` : ''
  ].filter(Boolean)
  $('skill-meta').textContent = meta.join(' · ')
  $('skill-meta').title = detail.path
  $('skill-detail-toggle').hidden = false
  const box = $('skill-enabled')
  box.checked = detail.enabled
  box.disabled = dialogState.savingId === detail.id
  const body = detail.body ? renderMarkdown(detail.body) : make('div', '这个技能没有正文', 'nav-empty')
  $('skill-body').replaceChildren(body)
  if (detail.allowedTools.length) $('skill-body').append(make('p', `允许的工具：${detail.allowedTools.join('、')}`, 'project-hint'))
}

function renderSkills() {
  const dialogState = state.skillsDialog
  $('skills-error').textContent = dialogState.error
  $('skills-error').hidden = !dialogState.error
  const detailOpen = !!dialogState.detailId
  $('skills-list').hidden = detailOpen
  $('skill-detail').hidden = !detailOpen
  if (detailOpen) {
    renderSkillDetail()
    return
  }
  const enabled = dialogState.skills.filter(skill => skill.enabled).length
  $('skills-summary').textContent = dialogState.loading ? '正在读取…' : `${dialogState.skills.length} 个技能 · ${enabled} 个启用`
  const shown = dialogState.skills.filter(skill => skillMatches(skill, dialogState.query.trim()))
  if (dialogState.loading && !dialogState.skills.length) {
    $('skills-list').replaceChildren(make('div', '正在读取 Alma 的技能…', 'nav-empty project-loading'))
    return
  }
  if (!shown.length) {
    $('skills-list').replaceChildren(make('div', dialogState.skills.length ? '没有匹配的技能' : 'Alma 里还没有技能', 'nav-empty'))
    return
  }
  const groups = new Map()
  for (const skill of shown) {
    if (!groups.has(skill.source)) groups.set(skill.source, [])
    groups.get(skill.source).push(skill)
  }
  const order = [...groups.keys()].sort((a, b) => (sourceOrder[a] ?? 9) - (sourceOrder[b] ?? 9) || a.localeCompare(b))
  const fragment = document.createDocumentFragment()
  for (const source of order) {
    fragment.append(make('div', sourceLabels[source] || source, 'skill-group-title'), ...groups.get(source).map(skillRow))
  }
  $('skills-list').replaceChildren(fragment)
}

async function loadSkills(refresh = false) {
  const dialogState = state.skillsDialog
  if (dialogState.loading) return
  dialogState.loading = true
  dialogState.error = ''
  renderSkills()
  try {
    // The active project's folder is in scope, the same way Alma's own screen scans it.
    const workspacePath = currentProject()?.path || ''
    if (refresh) {
      dialogState.skills = await call('alma.skills.refresh', { workspacePath })
      showFeedback(`已重新扫描：${dialogState.skills.length} 个技能`)
    } else {
      const result = await call('alma.skills', { workspacePath })
      dialogState.skills = result.skills
      dialogState.personalPath = result.personalPath || ''
      dialogState.detailId = ''
      dialogState.detail = null
    }
  } catch (error) {
    dialogState.error = errorText(error)
  } finally {
    dialogState.loading = false
    renderSkills()
  }
}

function openSkillsDialog() {
  toggleThreadMenu(false)
  const dialogState = state.skillsDialog
  dialogState.error = ''
  dialogState.detailId = ''
  dialogState.detail = null
  dialogState.detailError = ''
  dialogState.query = ''
  $('skill-search').value = ''
  renderSkills()
  if (!skillsDialog.open) skillsDialog.showModal()
  if (!dialogState.skills.length && !dialogState.loading) void loadSkills()
  else $('skill-search').focus()
}

async function openSkillDetail(skill) {
  const dialogState = state.skillsDialog
  dialogState.detailId = skill.id
  dialogState.detail = null
  dialogState.detailError = ''
  renderSkills()
  try {
    const detail = await call('alma.skill', { id: skill.id })
    if (dialogState.detailId !== detail.id) return
    dialogState.detail = detail
  } catch (error) {
    if (dialogState.detailId !== skill.id) return
    dialogState.detailError = errorText(error)
  }
  renderSkills()
}

async function toggleSkill(skill, enabled) {
  const dialogState = state.skillsDialog
  if (dialogState.savingId) return
  dialogState.savingId = skill.id
  dialogState.error = ''
  renderSkills()
  try {
    const updated = await call('alma.skill.toggle', { id: skill.id, enabled })
    const index = dialogState.skills.findIndex(item => item.id === updated.id)
    if (index >= 0) dialogState.skills[index] = updated
    if (dialogState.detailId === updated.id && dialogState.detail) dialogState.detail = { ...dialogState.detail, enabled: updated.enabled }
    showFeedback(enabled ? `已启用 ${updated.name}` : `已停用 ${updated.name}`)
  } catch (error) {
    dialogState.error = errorText(error)
  } finally {
    dialogState.savingId = ''
    renderSkills()
  }
}

function closeSkillsDialog() {
  state.skillsDialog.detailId = ''
  state.skillsDialog.detail = null
  skillsDialog.close()
  $('thread-actions').focus()
}

// Alma's memory store. The list is paged, and the search box runs Alma's own semantic search only on
// Enter (each search embeds the query and counts an access, so typing must not send one per keystroke).
// A manual memory is written straight from the form; deleting one takes a second click.
const memorySourceLabels = { conversation: '会话', manual: '手动', sleep: '睡眠整理', import: '导入' }
const memoryDurabilityLabels = { temporary: '临时', permanent: '长期' }
let memoryConfirmTimer = null

function memoryRow(memory) {
  const row = make('div', '', 'memory-item')
  row.setAttribute('role', 'listitem')
  row.append(make('p', memory.content, 'memory-content'))
  const meta = make('div', '', 'memory-meta')
  if (memory.source) meta.append(make('span', memorySourceLabels[memory.source] || memory.source, 'memory-chip'))
  if (memory.durability) meta.append(make('span', memoryDurabilityLabels[memory.durability] || memory.durability, 'memory-chip'))
  for (const tag of memory.tags) meta.append(make('span', `#${tag}`, 'memory-chip memory-tag'))
  if (memory.score !== null) meta.append(make('span', `相关度 ${Math.round(memory.score * 100)}%`, 'memory-score'))
  if (memory.threadId) {
    const open = button('会话', 'memory-thread', () => {
      void call('alma.thread.open', { threadId: memory.threadId }).catch(error => showFeedback(errorText(error), true))
    })
    open.setAttribute('aria-label', '在 Alma 中打开这条记忆所属的会话')
    meta.append(open)
  }
  const when = formatMoment(memory.createdAt)
  if (when) meta.append(make('span', when, 'memory-time'))
  const actions = make('div', '', 'memory-actions')
  actions.append(button('编辑', 'memory-edit', () => openMemoryForm(memory)))
  const removing = state.memoriesDialog.confirmId === memory.id
  const remove = button(removing ? '确认删除' : '删除', 'memory-delete', () => { void deleteMemory(memory) })
  if (removing) remove.classList.add('danger')
  remove.setAttribute('aria-label', removing ? '再点一次删除这条记忆' : '删除这条记忆')
  actions.append(remove)
  meta.append(actions)
  row.append(meta)
  return row
}

// The embedding model status: a separate read that runs beside the list, so a slow or failed status
// never delays the memories. A null model is Alma's own state (`语义检索不可用`), not an error; only an
// unreadable answer is one, and it offers a retry without touching the search box or its behavior.
async function loadMemoryEmbedding() {
  const dialogState = state.memoriesDialog
  if (dialogState.embeddingLoading) return
  dialogState.embeddingLoading = true
  dialogState.embeddingError = ''
  renderMemoryEmbedding()
  try {
    const result = await call('alma.memory.embedding')
    dialogState.embedding = typeof result?.model === 'string' && result.model ? result.model : null
  } catch (error) {
    dialogState.embedding = undefined
    dialogState.embeddingError = errorText(error)
  } finally {
    dialogState.embeddingLoading = false
    renderMemoryEmbedding()
  }
}

function renderMemoryEmbedding() {
  const dialogState = state.memoriesDialog
  const line = $('memories-embedding')
  const failed = Boolean(dialogState.embeddingError)
  const pending = dialogState.embeddingLoading || dialogState.embedding === undefined
  const text = failed
    ? `无法读取嵌入模型状态：${dialogState.embeddingError}`
    : pending
      ? '正在读取嵌入模型状态…'
      : dialogState.embedding
        ? `语义检索由 ${dialogState.embedding} 提供`
        : 'Alma 未配置嵌入模型，语义检索不可用'
  line.replaceChildren(make('span', text))
  if (failed && !dialogState.embeddingLoading) line.append(button('重试', 'memory-embedding-retry', () => { void loadMemoryEmbedding() }))
  line.dataset.state = failed ? 'error' : pending ? 'loading' : dialogState.embedding ? 'ready' : 'empty'
  line.hidden = false
}

function renderMemories() {
  const dialogState = state.memoriesDialog
  $('memories-error').textContent = dialogState.error
  $('memories-error').hidden = !dialogState.error
  const summary = dialogState.searching
    ? `搜索到 ${dialogState.items.length} 条`
    : dialogState.loading && !dialogState.items.length
      ? '正在读取…'
      : `共 ${dialogState.total} 条 · 已显示 ${dialogState.items.length} 条`
  $('memories-summary').textContent = summary
  $('memories-more').hidden = dialogState.searching || dialogState.loading || dialogState.more || dialogState.items.length >= dialogState.total
  if (dialogState.loading && !dialogState.items.length) {
    $('memories-list').replaceChildren(make('div', '正在读取 Alma 的记忆…', 'nav-empty project-loading'))
    return
  }
  if (!dialogState.items.length) {
    const message = dialogState.searching ? '没有匹配的记忆' : dialogState.query ? '没有匹配的记忆' : 'Alma 里还没有记忆'
    $('memories-list').replaceChildren(make('div', message, 'nav-empty'))
    return
  }
  $('memories-list').replaceChildren(...dialogState.items.map(memoryRow))
}

async function loadMemories({ append = false } = {}) {
  const dialogState = state.memoriesDialog
  if (dialogState.loading || dialogState.more) return
  const query = dialogState.query.trim()
  if (append && query) return
  if (append) dialogState.more = true
  else dialogState.loading = true
  dialogState.searching = Boolean(query)
  dialogState.error = ''
  renderMemories()
  try {
    if (query) {
      const result = await call('alma.memories.search', { query, limit: 20 })
      dialogState.items = result.items
      dialogState.total = result.total
      dialogState.offset = 0
      dialogState.searching = true
    } else {
      const offset = append ? dialogState.offset : 0
      const result = await call('alma.memories', { limit: dialogState.limit, offset })
      dialogState.items = append ? [...dialogState.items, ...result.items] : result.items
      dialogState.total = result.total
      dialogState.offset = offset + result.items.length
      dialogState.searching = false
    }
  } catch (error) {
    dialogState.error = errorText(error)
  } finally {
    dialogState.loading = false
    dialogState.more = false
    renderMemories()
  }
}

function openMemoryForm(memory) {
  const dialogState = state.memoriesDialog
  dialogState.editing = memory?.id || ''
  $('memory-content').value = memory?.content || ''
  $('memory-tags').value = (memory?.tags || []).join(', ')
  $('memory-durability').value = memory?.durability === 'temporary' ? 'temporary' : 'permanent'
  $('memory-form-error').hidden = true
  $('memory-form-error').textContent = ''
  $('memory-form').hidden = false
  $('memory-new').hidden = true
  $('memory-content').focus()
}

function closeMemoryForm() {
  state.memoriesDialog.editing = ''
  $('memory-form').hidden = true
  $('memory-form').reset()
  $('memory-form-error').hidden = true
  $('memory-form-error').textContent = ''
  $('memory-new').hidden = false
}

async function saveMemory() {
  const dialogState = state.memoriesDialog
  if (dialogState.saving) return
  const content = $('memory-content').value.trim()
  if (!content) {
    $('memory-form-error').textContent = '先写下记忆内容'
    $('memory-form-error').hidden = false
    $('memory-content').focus()
    return
  }
  dialogState.saving = true
  $('memory-save').disabled = true
  try {
    const input = { content, tags: $('memory-tags').value, durability: $('memory-durability').value }
    if (dialogState.editing) await call('alma.memory.update', { id: dialogState.editing, ...input })
    else await call('alma.memory.create', input)
    closeMemoryForm()
    // A write goes back to the plain first page: a search result cannot show where the new row landed.
    dialogState.query = ''
    $('memory-search').value = ''
    dialogState.items = []
    dialogState.total = 0
    dialogState.offset = 0
    renderMemories()
    await loadMemories()
  } catch (error) {
    $('memory-form-error').textContent = errorText(error)
    $('memory-form-error').hidden = false
  } finally {
    dialogState.saving = false
    $('memory-save').disabled = false
  }
}

async function deleteMemory(memory) {
  const dialogState = state.memoriesDialog
  if (dialogState.confirmId !== memory.id) {
    dialogState.confirmId = memory.id
    clearTimeout(memoryConfirmTimer)
    memoryConfirmTimer = setTimeout(() => {
      dialogState.confirmId = ''
      renderMemories()
    }, 4000)
    renderMemories()
    return
  }
  clearTimeout(memoryConfirmTimer)
  dialogState.confirmId = ''
  try {
    await call('alma.memory.delete', { id: memory.id })
    dialogState.error = ''
    if (dialogState.query) {
      // A search answer is the whole result set: removing the hit is enough, and re-searching would
      // embed the query again.
      dialogState.items = dialogState.items.filter(item => item.id !== memory.id)
      dialogState.total = Math.max(0, dialogState.total - 1)
    } else {
      // The plain list is a page: re-read it so the row that moved up from the next offset fills in.
      dialogState.items = []
      dialogState.offset = 0
      renderMemories()
      await loadMemories()
    }
  } catch (error) {
    dialogState.error = errorText(error)
  }
  renderMemories()
}

function openMemoriesDialog() {
  toggleThreadMenu(false)
  const dialogState = state.memoriesDialog
  dialogState.items = []
  dialogState.total = 0
  dialogState.offset = 0
  dialogState.query = ''
  dialogState.searching = false
  dialogState.error = ''
  dialogState.confirmId = ''
  dialogState.saving = false
  dialogState.embedding = undefined
  dialogState.embeddingLoading = false
  dialogState.embeddingError = ''
  clearTimeout(memoryConfirmTimer)
  closeMemoryForm()
  $('memory-search').value = ''
  renderMemories()
  if (!memoriesDialog.open) memoriesDialog.showModal()
  // The status and the list are independent reads: neither waits for the other.
  void loadMemoryEmbedding()
  void loadMemories()
  $('memory-search').focus()
}

function closeMemoriesDialog() {
  clearTimeout(memoryConfirmTimer)
  state.memoriesDialog.confirmId = ''
  closeMemoryForm()
  memoriesDialog.close()
  $('thread-actions').focus()
}

// Alma's recycle bin. Deleting a thread only moves it here for 30 days; restoring puts it back in
// its project and purging erases it for good. The dialog reads on every open and never touches the
// composer's draft: opening or closing it only draws or drops its own rows.
const trashStamp = time => typeof time === 'number' && Number.isFinite(time) ? new Date(time).toLocaleString() : '未知'
let trashPurgeTimer

function trashRow(item) {
  const dialogState = state.trashDialog
  const row = make('article', '', 'trash-item')
  row.setAttribute('role', 'listitem')
  row.dataset.threadId = item.id
  const head = make('div', '', 'trash-item-head')
  head.append(make('b', item.title, 'trash-title'), make('span', `${item.messageCount} 条消息`, 'trash-count'))
  const dates = make('div', '', 'trash-dates')
  dates.append(make('span', `删除：${trashStamp(item.deletedAt)}`), make('span', `到期：${trashStamp(item.expiresAt)}`))
  const busy = dialogState.busyId === item.id
  const armed = dialogState.purgeId === item.id
  const restore = button(busy ? '恢复中…' : '恢复', 'trash-restore', () => void restoreTrashThread(item))
  restore.disabled = busy
  const purge = button(armed ? '确认永久删除' : '永久删除', armed ? 'trash-purge danger' : 'trash-purge', () => void purgeTrashThread(item))
  purge.disabled = busy
  purge.setAttribute('aria-label', armed ? `再点一次永久删除 ${item.title}` : `永久删除 ${item.title}`)
  const actions = make('div', '', 'trash-actions')
  actions.append(restore, purge)
  const note = make('p', '永久删除后无法恢复。', 'trash-purge-note')
  note.hidden = !armed
  row.append(head, dates, actions, note)
  return row
}

function renderTrash() {
  const dialogState = state.trashDialog
  const count = dialogState.items.length
  $('trash-summary').textContent = dialogState.loading
    ? '正在读取…'
    : dialogState.error && !count ? '读取失败' : count ? `共 ${count} 条` : '回收站是空的'
  const error = $('trash-error')
  error.hidden = !dialogState.error
  error.textContent = dialogState.error
  const notice = $('trash-notice')
  notice.hidden = !dialogState.notice
  notice.textContent = dialogState.notice
  const list = $('trash-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '正在读取回收站…', 'nav-empty'))
    return
  }
  if (!count) {
    if (dialogState.error) {
      const retry = button('重试', 'trash-retry', () => void loadTrash())
      const empty = make('div', '回收站读取失败。', 'nav-empty')
      empty.append(retry)
      list.replaceChildren(empty)
    } else list.replaceChildren(make('div', '回收站是空的', 'nav-empty'))
    return
  }
  list.replaceChildren(...dialogState.items.map(trashRow))
}

async function loadTrash() {
  const dialogState = state.trashDialog
  dialogState.loading = true
  dialogState.error = ''
  dialogState.notice = ''
  dialogState.purgeId = ''
  dialogState.busyId = ''
  clearTimeout(trashPurgeTimer)
  renderTrash()
  try {
    const result = await call('alma.trash.list')
    if (!Array.isArray(result?.threads)) throw new Error('Alma 返回的回收站列表无法读取')
    dialogState.items = result.threads
  } catch (error) {
    dialogState.items = []
    dialogState.error = `读取回收站失败：${errorText(error)}`
  }
  dialogState.loading = false
  renderTrash()
}

function openTrashDialog() {
  toggleThreadMenu(false)
  const dialogState = state.trashDialog
  dialogState.items = []
  dialogState.loading = false
  dialogState.error = ''
  dialogState.notice = ''
  dialogState.purgeId = ''
  dialogState.busyId = ''
  clearTimeout(trashPurgeTimer)
  renderTrash()
  if (!trashDialog.open) trashDialog.showModal()
  $('close-trash').focus()
  void loadTrash()
}

function closeTrashDialog() {
  clearTimeout(trashPurgeTimer)
  state.trashDialog.purgeId = ''
  trashDialog.close()
  $('open-trash').focus()
}

async function restoreTrashThread(item) {
  const dialogState = state.trashDialog
  if (dialogState.busyId) return
  dialogState.busyId = item.id
  dialogState.error = ''
  dialogState.notice = ''
  dialogState.purgeId = ''
  clearTimeout(trashPurgeTimer)
  renderTrash()
  try {
    await call('alma.trash.restore', { threadId: item.id })
    dialogState.items = dialogState.items.filter(row => row.id !== item.id)
    dialogState.notice = `已恢复「${item.title}」`
    // The restored thread returns to its project; a project Alma has archived keeps it out of the
    // directory, so say that instead of letting the row vanish without a trace.
    await refreshCatalog()
    if (!state.catalog.threads.some(thread => thread.id === item.id)) {
      dialogState.notice = `已恢复「${item.title}」，但它所在的项目已归档，目录中仍不可见`
    }
  } catch (error) {
    dialogState.error = `恢复失败：${errorText(error)}`
  }
  dialogState.busyId = ''
  renderTrash()
}

async function purgeTrashThread(item) {
  const dialogState = state.trashDialog
  if (dialogState.busyId) return
  if (dialogState.purgeId !== item.id) {
    dialogState.purgeId = item.id
    dialogState.error = ''
    dialogState.notice = ''
    clearTimeout(trashPurgeTimer)
    trashPurgeTimer = setTimeout(() => {
      if (dialogState.purgeId === item.id) {
        dialogState.purgeId = ''
        renderTrash()
      }
    }, 4000)
    renderTrash()
    return
  }
  clearTimeout(trashPurgeTimer)
  dialogState.purgeId = ''
  dialogState.busyId = item.id
  dialogState.error = ''
  renderTrash()
  try {
    await call('alma.trash.purge', { threadId: item.id })
    dialogState.items = dialogState.items.filter(row => row.id !== item.id)
    dialogState.notice = `已永久删除「${item.title}」`
  } catch (error) {
    dialogState.error = `永久删除失败：${errorText(error)}`
  }
  dialogState.busyId = ''
  renderTrash()
}

// Alma's running loop timers, listed across every thread. Each row can be stopped with the same
// two-click arming the recycle bin uses; stopping re-reads the list so the row leaves it for real.
const loopsTime = time => typeof time === 'number' && Number.isFinite(time) ? new Date(time).toLocaleString() : '—'
let loopsStopTimer

function loopRow(loop) {
  const dialogState = state.loopsDialog
  const title = loop.title || '未命名会话'
  const row = make('article', '', 'loops-row')
  row.setAttribute('role', 'listitem')
  row.dataset.threadId = loop.threadId
  const heading = make('b', title, 'loops-title')
  heading.title = title
  const prompt = make('p', loop.prompt, 'loops-prompt')
  const meta = make('div', `每 ${loop.interval} · 已运行 ${loop.iterations} 次 · 下次 ${loopsTime(loop.nextAt)}`, 'loops-meta')
  const armed = dialogState.stopId === loop.threadId
  const stopping = dialogState.busyId === loop.threadId
  const stop = button(stopping ? '停止中…' : armed ? '确认停止' : '停止循环', armed ? 'loops-stop danger' : 'loops-stop', () => void stopLoop(loop))
  stop.disabled = !!dialogState.busyId
  stop.setAttribute('aria-label', armed ? `再点一次停止 ${title} 的循环` : `停止 ${title} 的循环`)
  const actions = make('div', '', 'loops-actions')
  actions.append(stop)
  row.append(heading, prompt, meta, actions)
  return row
}

function renderLoops() {
  const dialogState = state.loopsDialog
  const count = dialogState.loops.length
  $('loops-summary').textContent = dialogState.loading
    ? '正在读取…'
    : dialogState.error && !count ? '读取失败' : count ? `${count} 个循环正在运行` : '没有正在运行的循环'
  const error = $('loops-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error), button('重试', 'loops-retry', () => void refreshLoops()))
  }
  const notice = $('loops-notice')
  notice.hidden = !dialogState.notice
  notice.textContent = dialogState.notice
  const list = $('loops-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '正在读取循环…', 'nav-empty'))
    return
  }
  if (!count) {
    list.replaceChildren(make('div', '没有正在运行的循环', 'nav-empty'))
    return
  }
  list.replaceChildren(...dialogState.loops.map(loopRow))
}

async function refreshLoops() {
  const dialogState = state.loopsDialog
  dialogState.loading = true
  dialogState.error = ''
  dialogState.stopId = ''
  clearTimeout(loopsStopTimer)
  renderLoops()
  try {
    const result = await call('alma.loops')
    if (!Array.isArray(result?.loops)) throw new Error('Alma 返回的循环列表无法读取')
    dialogState.loops = result.loops
  } catch (error) {
    dialogState.loops = []
    dialogState.error = `读取循环失败：${errorText(error)}`
  }
  dialogState.loading = false
  renderLoops()
}

async function stopLoop(loop) {
  const dialogState = state.loopsDialog
  if (dialogState.busyId) return
  if (dialogState.stopId !== loop.threadId) {
    dialogState.stopId = loop.threadId
    dialogState.error = ''
    dialogState.notice = ''
    clearTimeout(loopsStopTimer)
    loopsStopTimer = setTimeout(() => {
      if (dialogState.stopId === loop.threadId) {
        dialogState.stopId = ''
        renderLoops()
      }
    }, 4000)
    renderLoops()
    return
  }
  clearTimeout(loopsStopTimer)
  dialogState.stopId = ''
  dialogState.busyId = loop.threadId
  dialogState.error = ''
  dialogState.notice = ''
  renderLoops()
  try {
    await call('alma.thread.loop.stop', { threadId: loop.threadId })
    dialogState.notice = `已停止「${loop.title || '未命名会话'}」的循环`
    await refreshLoops()
  } catch (error) {
    dialogState.error = errorText(error)
  }
  dialogState.busyId = ''
  renderLoops()
}

function openLoopsDialog() {
  toggleThreadMenu(false)
  const dialogState = state.loopsDialog
  dialogState.loops = []
  dialogState.loading = false
  dialogState.error = ''
  dialogState.notice = ''
  dialogState.busyId = ''
  dialogState.stopId = ''
  clearTimeout(loopsStopTimer)
  renderLoops()
  if (!loopsDialog.open) loopsDialog.showModal()
  $('close-loops').focus()
  void refreshLoops()
}

function closeLoopsDialog() {
  clearTimeout(loopsStopTimer)
  state.loopsDialog.stopId = ''
  loopsDialog.close()
  $('open-loops').focus()
}

// Alma's configured MCP servers, read-only. The worker drops each server's command, args, url,
// headers and env, so a row can only show its name, transport word, live counters and error. The
// tools came with the same read and stay cached: expanding a row never asks Alma again.
const mcpBadge = server => server.connected
  ? '已连接'
  : server.status === 'connecting' ? '连接中' : server.status && server.status !== 'disconnected' ? server.status : '未连接'

const mcpToolsFor = server => state.mcp.tools.filter(tool => tool.server === server.id || tool.server === server.name)
const mcpResourcesFor = server => state.mcp.resources.filter(resource => resource.server === server.id || resource.server === server.name)
// One cached read per server and uri: the content is kept when a resource is collapsed, so a second
// 读取 only toggles the box. Only 读取 ever asks Alma.
const mcpReadKey = (server, uri) => `${server}\n${uri}`

function readMcpResource(server, resource) {
  const key = mcpReadKey(server.id, resource.uri)
  const known = state.mcp.reads[key]
  if (known?.loading) return
  // A cached read collapses and reopens from memory; it never asks Alma twice.
  if (known?.content) {
    known.open = !known.open
    renderMcp()
    return
  }
  state.mcp.reads[key] = { loading: true, error: '', content: null, open: true }
  renderMcp()
  call('alma.mcp.resource', { server: server.id, uri: resource.uri }).then(result => {
    state.mcp.reads[key] = { loading: false, error: '', content: result, open: true }
    if (mcpDialog.open) renderMcp()
  }, error => {
    state.mcp.reads[key] = { loading: false, error: errorText(error), content: null, open: true }
    if (mcpDialog.open) renderMcp()
  })
}

function mcpResourceItem(server, resource) {
  const item = make('div', '', 'mcp-resource')
  item.dataset.uri = resource.uri
  const head = make('div', '', 'mcp-resource-head')
  head.append(make('b', resource.title || resource.name))
  item.append(head, make('div', resource.uri, 'mcp-resource-uri'))
  const meta = [resource.mimeType, resource.size === null ? '' : `${resource.size} 字节`].filter(Boolean).join(' · ')
  if (meta) item.append(make('div', meta, 'mcp-resource-meta'))
  const read = state.mcp.reads[mcpReadKey(server.id, resource.uri)]
  const open = !!read?.content && !!read.open
  const readButton = button(read?.loading ? '读取中…' : open ? '收起' : '读取', 'mcp-resource-read', () => readMcpResource(server, resource))
  readButton.setAttribute('aria-expanded', String(open))
  readButton.setAttribute('aria-label', `${open ? '收起' : '读取'} ${resource.title || resource.name} 的内容`)
  item.append(readButton)
  if (read?.error) {
    const error = make('div', '', 'mcp-resource-error')
    error.append(make('span', read.error), button('重试', 'mcp-resource-retry', () => readMcpResource(server, resource)))
    item.append(error)
  } else if (open) {
    const note = read.content.binary
      ? read.content.size === null ? '二进制内容，不显示' : `二进制内容（${read.content.size} 字节），不显示`
      : read.content.text
    item.append(make('div', note, 'mcp-resource-content'))
  }
  return item
}

function mcpRow(server) {
  const row = make('article', '', 'mcp-row')
  row.setAttribute('role', 'listitem')
  row.dataset.serverId = server.id
  const head = make('div', '', 'mcp-head')
  head.append(make('b', server.name), make('span', mcpBadge(server), server.connected ? 'mcp-badge connected' : 'mcp-badge'))
  const meta = [server.transport, `${server.tools} 个工具`, `${server.resources} 个资源`].filter(Boolean).join(' · ')
  row.append(head, make('div', meta, 'mcp-meta'))
  if (server.error) row.append(make('p', server.error, 'mcp-error'))
  const tools = mcpToolsFor(server)
  if (tools.length) {
    const open = !!state.mcp.open[server.id]
    const toggle = button('工具', 'mcp-toggle', () => {
      state.mcp.open[server.id] = !state.mcp.open[server.id]
      renderMcp()
    })
    toggle.setAttribute('aria-expanded', String(open))
    toggle.setAttribute('aria-label', `${open ? '收起' : '查看'} ${server.name} 的工具`)
    row.append(toggle)
    if (open) {
      const box = make('div', '', 'mcp-tools')
      for (const tool of tools) {
        const item = make('div', '', 'mcp-tool')
        item.append(make('div', tool.name, 'mcp-tool-name'))
        if (tool.description) item.append(make('p', tool.description, 'mcp-tool-description'))
        box.append(item)
      }
      row.append(box)
    }
  }
  const resources = mcpResourcesFor(server)
  if (resources.length) {
    const open = !!state.mcp.openResources[server.id]
    const toggle = button('资源', 'mcp-resource-toggle', () => {
      state.mcp.openResources[server.id] = !state.mcp.openResources[server.id]
      renderMcp()
    })
    toggle.setAttribute('aria-expanded', String(open))
    toggle.setAttribute('aria-label', `${open ? '收起' : '查看'} ${server.name} 的资源`)
    row.append(toggle)
    if (open) {
      const box = make('div', '', 'mcp-resources')
      for (const resource of resources) box.append(mcpResourceItem(server, resource))
      row.append(box)
    }
  }
  return row
}

function renderMcp() {
  const dialogState = state.mcp
  const count = dialogState.servers.length
  $('mcp-summary').textContent = dialogState.loading
    ? '正在读取…'
    : dialogState.error && !count ? '读取失败'
    : count ? `${count} 个服务器 · ${dialogState.tools.length} 个工具` : 'Alma 还没有配置 MCP 服务器'
  const error = $('mcp-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error), button('重试', 'mcp-retry', () => void refreshMcpDialog()))
  }
  const list = $('mcp-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '正在读取 MCP 服务器…', 'nav-empty'))
    return
  }
  if (!count) {
    list.replaceChildren(...(dialogState.error ? [] : [make('div', 'Alma 还没有配置 MCP 服务器', 'nav-empty')]))
    return
  }
  list.replaceChildren(...dialogState.servers.map(mcpRow))
}

async function refreshMcpDialog() {
  const dialogState = state.mcp
  dialogState.loading = true
  dialogState.error = ''
  // A refresh re-reads every list, so every expansion collapses and every cached read is dropped.
  dialogState.open = {}
  dialogState.openResources = {}
  dialogState.reads = {}
  renderMcp()
  try {
    const result = await call('alma.mcp.servers')
    if (!Array.isArray(result?.servers) || !Array.isArray(result?.tools) || !Array.isArray(result?.resources)) throw new Error('Alma 返回的 MCP 服务器列表无法读取')
    dialogState.servers = result.servers
    dialogState.tools = result.tools
    dialogState.resources = result.resources
  } catch (error) {
    dialogState.servers = []
    dialogState.tools = []
    dialogState.resources = []
    dialogState.error = `读取 MCP 服务器失败：${errorText(error)}`
  }
  dialogState.loading = false
  if (!mcpDialog.open) return
  renderMcp()
}

function openMcpDialog() {
  const dialogState = state.mcp
  dialogState.servers = []
  dialogState.tools = []
  dialogState.resources = []
  dialogState.loading = false
  dialogState.error = ''
  dialogState.open = {}
  dialogState.openResources = {}
  dialogState.reads = {}
  renderMcp()
  if (!mcpDialog.open) mcpDialog.showModal()
  $('close-mcp').focus()
  void refreshMcpDialog()
}

function closeMcpDialog() {
  state.mcp.servers = []
  state.mcp.tools = []
  state.mcp.resources = []
  state.mcp.loading = false
  state.mcp.error = ''
  state.mcp.open = {}
  state.mcp.openResources = {}
  state.mcp.reads = {}
  mcpDialog.close()
  $('open-mcp').focus()
}

// Alma's model providers, read-only. The worker drops every provider's api key, base URL, headers
// and account ids, so a row can only show its identity, whether it is enabled, whether a key is
// present, and the models it offers. The models came with the same read and stay cached: expanding
// a row never asks Alma again.
function providerRow(provider) {
  const row = make('article', '', 'provider-row')
  row.setAttribute('role', 'listitem')
  row.dataset.providerId = provider.id
  const head = make('div', '', 'provider-head')
  head.append(make('b', provider.name), make('span', provider.enabled ? '已启用' : '未启用', provider.enabled ? 'provider-badge on' : 'provider-badge'))
  const enabled = provider.models.filter(model => model.enabled).length
  const meta = [provider.type, `${enabled}/${provider.models.length} 个模型`, provider.keyConfigured ? '已配置密钥' : '未配置密钥'].filter(Boolean).join(' · ')
  row.append(head, make('div', meta, 'provider-meta'))
  if (provider.models.length) {
    const open = !!state.providers.open[provider.id]
    const toggle = button('模型', 'provider-toggle', () => {
      state.providers.open[provider.id] = !state.providers.open[provider.id]
      renderProviders()
    })
    toggle.setAttribute('aria-expanded', String(open))
    toggle.setAttribute('aria-label', `${open ? '收起' : '查看'} ${provider.name} 的模型`)
    row.append(toggle)
    if (open) {
      const box = make('div', '', 'provider-models')
      for (const model of provider.models) box.append(providerModelItem(model))
      row.append(box)
    }
  }
  return row
}

function providerModelItem(model) {
  const item = make('div', '', 'provider-model')
  const head = make('div', '', 'provider-model-head')
  head.append(make('b', model.name), make('span', model.enabled ? '已启用' : '未启用', model.enabled ? 'provider-model-badge on' : 'provider-model-badge'))
  item.append(head)
  if (model.name !== model.id) item.append(make('div', model.id, 'provider-model-id'))
  const facts = [
    model.contextWindow === null ? '' : `上下文 ${formatTokens(model.contextWindow)}`,
    model.vision ? '视觉' : '',
    model.functionCalling ? '工具' : '',
    model.reasoning ? '推理' : ''
  ].filter(Boolean).join(' · ')
  if (facts) item.append(make('div', facts, 'provider-model-meta'))
  return item
}

function renderProviders() {
  const dialogState = state.providers
  const count = dialogState.list.length
  const enabled = dialogState.list.reduce((total, provider) => total + provider.models.filter(model => model.enabled).length, 0)
  $('providers-summary').textContent = dialogState.loading
    ? '正在读取…'
    : dialogState.error && !count ? '读取失败'
    : count ? `${count} 个供应商 · ${enabled} 个已启用模型` : 'Alma 还没有配置模型供应商'
  const error = $('providers-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error), button('重试', 'provider-retry', () => void refreshProvidersDialog()))
  }
  const list = $('providers-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '正在读取模型供应商…', 'nav-empty'))
    return
  }
  if (!count) {
    list.replaceChildren(...(dialogState.error ? [] : [make('div', 'Alma 还没有配置模型供应商', 'nav-empty')]))
    return
  }
  list.replaceChildren(...dialogState.list.map(providerRow))
}

async function refreshProvidersDialog() {
  const dialogState = state.providers
  dialogState.loading = true
  dialogState.error = ''
  // A refresh re-reads the providers, so every expansion collapses.
  dialogState.open = {}
  renderProviders()
  try {
    const result = await call('alma.providers')
    if (!Array.isArray(result?.providers)) throw new Error('Alma 返回的模型供应商列表无法读取')
    dialogState.list = result.providers
  } catch (error) {
    dialogState.list = []
    dialogState.error = `读取模型供应商失败：${errorText(error)}`
  }
  dialogState.loading = false
  if (!providersDialog.open) return
  renderProviders()
}

function openProvidersDialog() {
  state.providers.list = []
  state.providers.loading = false
  state.providers.error = ''
  state.providers.open = {}
  renderProviders()
  if (!providersDialog.open) providersDialog.showModal()
  $('close-providers').focus()
  void refreshProvidersDialog()
}

function closeProvidersDialog() {
  state.providers.list = []
  state.providers.loading = false
  state.providers.error = ''
  state.providers.open = {}
  providersDialog.close()
  $('open-providers').focus()
}

// Alma's integrations, read-only. The worker fans out to every service itself, so one row can read
// 不可用 while the rest stay useful. A row shows its state word, a short detail and, when the
// surface has a list, its count; every string is drawn through textContent.
function connectionRow(item) {
  const row = make('article', '', 'connection-row')
  row.setAttribute('role', 'listitem')
  row.dataset.connectionKey = item.key
  const head = make('div', '', 'connection-head')
  const badge = make('span', item.state, 'connection-badge')
  if (item.ok === true) badge.classList.add('ok')
  else if (item.ok === false) badge.classList.add('off')
  head.append(make('b', item.label), badge)
  row.append(head)
  const meta = make('div', '', 'connection-meta')
  if (item.detail) meta.append(make('span', item.detail))
  if (item.count !== null) meta.append(make('span', String(item.count), 'connection-count'))
  if (meta.childElementCount) row.append(meta)
  return row
}

function renderConnections() {
  const dialogState = state.connections
  const items = Array.isArray(dialogState.data) ? dialogState.data : []
  const count = items.length
  const ok = items.filter(item => item.ok === true).length
  $('connections-summary').textContent = dialogState.loading
    ? '正在读取…'
    : dialogState.error && !count ? '读取失败'
    : count ? `${count} 项连接 · ${ok} 个正常` : 'Alma 还没有返回连接状态'
  const error = $('connections-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error), button('重试', 'connection-retry', () => void refreshConnections()))
  }
  const list = $('connections-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '正在读取连接状态…', 'nav-empty'))
    return
  }
  if (!count) {
    list.replaceChildren(...(dialogState.error ? [] : [make('div', 'Alma 还没有返回连接状态', 'nav-empty')]))
    return
  }
  list.replaceChildren(...items.map(connectionRow))
}

async function refreshConnections() {
  const dialogState = state.connections
  dialogState.loading = true
  dialogState.error = ''
  renderConnections()
  try {
    const result = await call('alma.connections')
    if (!Array.isArray(result?.items)) throw new Error('Alma 返回的连接状态无法读取')
    dialogState.data = result.items
  } catch (error) {
    dialogState.data = null
    dialogState.error = `读取连接状态失败：${errorText(error)}`
  }
  dialogState.loading = false
  if (!connectionsDialog.open) return
  renderConnections()
}

function openConnectionsDialog() {
  state.connections.data = null
  state.connections.loading = false
  state.connections.error = ''
  state.connections.open = true
  renderConnections()
  if (!connectionsDialog.open) connectionsDialog.showModal()
  $('close-connections').focus()
  void refreshConnections()
}

function closeConnectionsDialog() {
  state.connections.data = null
  state.connections.loading = false
  state.connections.error = ''
  state.connections.open = false
  connectionsDialog.close()
  $('open-connections').focus()
}

// Alma's extensions, read-only: native plugins and prompt apps as two independent sections. The
// worker projects only display metadata, so a row draws its name, optional description, version
// (plugins) and enabled state; no prompt body, path, setting, permission or config reaches here.
function extensionRow(item, kind) {
  const row = make('article', '', 'extension-row')
  row.setAttribute('role', 'listitem')
  row.dataset.extensionId = item.id
  const head = make('div', '', 'extension-head')
  const badge = make('span', item.enabled ? '已启用' : '未启用', item.enabled ? 'extension-badge on' : 'extension-badge')
  head.append(make('b', item.name), badge)
  row.append(head)
  if (item.description) row.append(make('div', item.description, 'extension-meta'))
  if (kind === 'plugin' && item.version) row.append(make('div', `v${item.version}`, 'extension-version'))
  return row
}

const extensionSections = [
  { key: 'plugins', kind: 'plugin', label: '插件', list: 'extensions-plugins-list', summary: 'extensions-plugins-summary', error: 'extensions-plugins-error', loading: '正在读取插件…', empty: 'Alma 还没有安装插件' },
  { key: 'promptApps', kind: 'promptApp', label: '提示词应用', list: 'extensions-prompt-apps-list', summary: 'extensions-prompt-apps-summary', error: 'extensions-prompt-apps-error', loading: '正在读取提示词应用…', empty: 'Alma 还没有提示词应用' }
]

function renderExtensionSection(section, dialogState) {
  const source = dialogState.data?.[section.key]
  const summary = $(section.summary)
  const error = $(section.error)
  const list = $(section.list)
  if (dialogState.loading) summary.textContent = '正在读取…'
  else if (!source) summary.textContent = '读取失败'
  else if (!source.available) summary.textContent = '不可用'
  else if (!source.items.length) summary.textContent = section.empty
  else summary.textContent = `${source.items.length} 个${section.label}`
  // A request-level failure is drawn once above both sections; a source failure stays in its own.
  const sourceError = source && !source.available
  error.hidden = !sourceError
  error.replaceChildren()
  if (sourceError) {
    error.append(make('span', source.error || `读取${section.label}失败`), button('重试', 'extension-retry', () => void refreshExtensionsDialog()))
  }
  if (dialogState.loading) {
    list.replaceChildren(make('div', section.loading, 'nav-empty'))
    return
  }
  if (!source) {
    list.replaceChildren(make('div', '读取失败', 'nav-empty'))
    return
  }
  if (!source.available) {
    list.replaceChildren()
    return
  }
  if (!source.items.length) {
    list.replaceChildren(make('div', section.empty, 'nav-empty'))
    return
  }
  list.replaceChildren(...source.items.map(item => extensionRow(item, section.kind)))
}

function renderExtensions() {
  const dialogState = state.extensions
  const data = dialogState.data
  $('extensions-summary').textContent = dialogState.loading
    ? '正在读取…'
    : !data || (!data.plugins.available && !data.promptApps.available)
      ? '读取失败'
      : !data.plugins.available || !data.promptApps.available
        ? '部分不可用'
        : `${data.plugins.items.length} 个插件 · ${data.promptApps.items.length} 个提示词应用`
  const error = $('extensions-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error), button('重试', 'extension-retry', () => void refreshExtensionsDialog()))
  }
  for (const section of extensionSections) renderExtensionSection(section, dialogState)
}

async function refreshExtensionsDialog() {
  const dialogState = state.extensions
  // A read already in flight owns this refresh: a second click must not send another one.
  if (dialogState.loading) return
  const request = ++dialogState.request
  dialogState.loading = true
  dialogState.error = ''
  renderExtensions()
  try {
    const result = await call('alma.extensions')
    // A read that started before a close or a reopen is stale and must not replace the newer data.
    if (request !== dialogState.request) return
    const readable = result && typeof result === 'object' && ['plugins', 'promptApps'].every(key => {
      const source = result[key]
      return source && typeof source === 'object' && typeof source.available === 'boolean' && Array.isArray(source.items)
    })
    if (!readable) throw new Error('Alma 返回的扩展列表无法读取')
    dialogState.data = result
  } catch (error) {
    if (request !== dialogState.request) return
    dialogState.data = null
    dialogState.error = `读取扩展失败：${errorText(error)}`
  }
  dialogState.loading = false
  if (!extensionsDialog.open) return
  renderExtensions()
}

function openExtensionsDialog() {
  state.extensions.request += 1
  state.extensions.data = null
  state.extensions.loading = false
  state.extensions.error = ''
  state.extensions.open = true
  renderExtensions()
  if (!extensionsDialog.open) extensionsDialog.showModal()
  $('close-extensions').focus()
  void refreshExtensionsDialog()
}

function closeExtensionsDialog() {
  state.extensions.request += 1
  state.extensions.data = null
  state.extensions.loading = false
  state.extensions.error = ''
  state.extensions.open = false
  extensionsDialog.close()
  $('open-extensions').focus()
}

// Alma's own state (状态), read-only from the rail. The worker has already clamped the numbers and
// dropped unrecognised levels or unusable stamps, so this view only draws plain text rows: it never
// invents a value for a missing one, and an answer with nothing usable is one honest empty state.
const vitalLevelLabel = { awake: '清醒', tired: '疲倦', sleepy: '困倦', sleeping: '睡着' }

function vitalRow(label, value) {
  const row = make('div', '', 'vitals-row')
  row.setAttribute('role', 'listitem')
  row.append(make('span', label, 'vitals-label'), make('span', value, 'vitals-value'))
  return row
}

function renderVitals() {
  const dialogState = state.vitals
  const data = dialogState.data
  $('vitals-summary').textContent = dialogState.loading
    ? '正在读取…'
    : dialogState.error && !data ? '读取失败'
    : data && !data.available ? '暂不可用'
    : data ? 'Alma 当前状态' : ''
  const error = $('vitals-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error), button('重试', 'vitals-retry', () => void refreshVitals()))
  }
  const list = $('vitals-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '正在读取状态…', 'nav-empty'))
    return
  }
  if (!data) {
    list.replaceChildren(...(dialogState.error ? [] : [make('div', '尚未读取状态', 'nav-empty')]))
    return
  }
  if (!data.available) {
    list.replaceChildren(make('div', 'Alma 暂未提供状态', 'nav-empty'))
    return
  }
  const missing = data.fatigue === null && data.level === null && data.isNight === null
    && data.mood === null && data.energy === null
  if (missing) {
    list.replaceChildren(make('div', 'Alma 返回的状态为空', 'nav-empty'))
    return
  }
  const fatigue = data.fatigue === null ? '不可用' : `${data.fatigue} / 100`
  const rows = [
    vitalRow('心情', data.mood === null ? '未提供' : data.mood),
    vitalRow('精力', data.energy === null ? '不可用' : `${data.energy} / 10`),
    vitalRow('疲劳', data.level === null ? fatigue : `${fatigue} · ${vitalLevelLabel[data.level] || data.level}`),
    vitalRow('昼夜', data.isNight === null ? '不可用' : data.isNight ? '夜间' : '白天')
  ]
  // Alma's stamp is the emotion reading's own moment; it is drawn only when the worker accepted it.
  if (data.updated !== null) rows.push(vitalRow('心情更新', new Date(data.updated).toLocaleString()))
  list.replaceChildren(...rows)
}

async function refreshVitals() {
  const dialogState = state.vitals
  // One read at a time: a second refresh click while the first is in flight would only race it.
  if (dialogState.loading) return
  const seq = ++dialogState.seq
  dialogState.loading = true
  dialogState.error = ''
  renderVitals()
  try {
    const result = await call('alma.vitals')
    if (seq !== dialogState.seq) return
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Alma 返回的状态无法读取')
    dialogState.data = result
  } catch (error) {
    if (seq !== dialogState.seq) return
    dialogState.data = null
    dialogState.error = `读取状态失败：${errorText(error)}`
  }
  if (seq !== dialogState.seq) return
  dialogState.loading = false
  if (!vitalsDialog.open) return
  renderVitals()
}

function openVitalsDialog() {
  state.vitals.data = null
  state.vitals.loading = false
  state.vitals.error = ''
  state.vitals.open = true
  renderVitals()
  if (!vitalsDialog.open) vitalsDialog.showModal()
  $('close-vitals').focus()
  void refreshVitals()
}

function closeVitalsDialog() {
  // Invalidate any read still in flight so it cannot replace the state a later open loads.
  state.vitals.seq += 1
  state.vitals.data = null
  state.vitals.loading = false
  state.vitals.error = ''
  state.vitals.open = false
  vitalsDialog.close()
  $('open-vitals').focus()
}

// Alma's rearview ledger, read-only. The worker maps the fixed waypoint keys and mark characters,
// so a row can only draw those and the thread it names; no prompt or output ever reaches the panel.
const rearviewWaypoints = {
  turn: '回合', agent: '子代理', support: '辅助', provider: '模型', reference: '参考', bash: '命令',
  read: '读取', edit: '修改', write: '写入', glob: '匹配', grep: '搜索', task: '任务', skill: '技能',
  websearch: '检索', webfetch: '网页', run_script: '脚本', browser: '浏览器', computer_use: '电脑',
  send_file: '文件', image: '图片', todo: '待办', mail: '消息', mcp: 'MCP', plugin_tool: '插件', tool: '工具'
}
const rearviewLabel = key => rearviewWaypoints[key] || key
const rearviewBadge = mark => mark === 'ok' ? '成功' : mark === 'fail' ? '失败' : '未完成'
const rearviewBadgeClass = mark => `rearview-badge${mark === 'ok' ? ' ok' : mark === 'fail' ? ' fail' : ''}`
const rearviewThreadTitle = threadId => threadId
  ? state.catalog.threads.find(thread => thread.id === threadId)?.title || '无标题会话'
  : '无标题会话'
// `M/D HH:MM` in the viewer's own zone; Alma records the minute only.
function rearviewTime(at) {
  if (!(at > 0)) return '—'
  const date = new Date(at)
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function rearviewRow(entry) {
  const row = make('article', '', 'rearview-row')
  row.setAttribute('role', 'listitem')
  row.dataset.entryId = entry.id
  const head = make('div', '', 'rearview-head')
  head.append(
    make('span', rearviewBadge(entry.mark), rearviewBadgeClass(entry.mark)),
    make('span', rearviewTime(entry.at), 'rearview-time'),
    make('span', rearviewThreadTitle(entry.threadId), 'rearview-thread')
  )
  if (entry.threadId) head.append(button('打开', 'rearview-open rearview-open-thread', () => void openRearviewThread(entry)))
  row.append(head)
  if (entry.chain.length) {
    const chain = make('div', '', 'rearview-chain')
    entry.chain.forEach((step, index) => {
      if (index) chain.append(make('span', '›', 'rearview-sep'))
      const chip = make('span', '', 'rearview-chip')
      chip.append(make('span', rearviewLabel(step.waypoint)))
      const suffix = step.mark === 'fail' ? '!' : step.mark === 'unknown' ? '?' : ''
      if (suffix) chip.append(make('span', suffix, 'rearview-chip-mark'))
      chain.append(chip)
    })
    row.append(chain)
  }
  return row
}

function renderRearview() {
  const dialogState = state.rearview
  const count = dialogState.entries.length
  $('rearview-summary').textContent = dialogState.loading
    ? '正在读取…'
    : !dialogState.status ? (dialogState.error ? '读取失败' : '')
    : dialogState.status.count === 0 ? '还没有可用的回顾'
    : dialogState.stats
      ? `共 ${dialogState.stats.total} 次 · 已完成 ${dialogState.stats.ok} · 失败 ${dialogState.stats.fail} · 未完成 ${dialogState.stats.unknown}`
      : ''
  const error = $('rearview-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error))
    // Only a failed read offers a retry; a failed 打开 leaves its rows in place.
    if (!count) error.append(button('重试', 'rearview-retry', () => void refreshRearviewDialog()))
  }
  const stats = $('rearview-stats')
  stats.replaceChildren()
  if (!dialogState.loading && dialogState.stats) {
    const totals = Number.isFinite(dialogState.stats.averageChain) ? dialogState.stats.averageChain : 0
    const parts = [`平均 ${totals.toFixed(1)} 个环节`, ...dialogState.stats.byWaypoint.slice(0, 8).map(item => `${rearviewLabel(item.key)} ${item.count}`)]
    stats.textContent = parts.join(' · ')
  }
  const list = $('rearview-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '正在读取回顾…', 'nav-empty'))
    return
  }
  if (!count) {
    list.replaceChildren(...(dialogState.error ? [] : [make('div', '还没有可用的回顾', 'nav-empty')]))
    return
  }
  list.replaceChildren(...dialogState.entries.map(rearviewRow))
}

async function refreshRearviewDialog() {
  const dialogState = state.rearview
  dialogState.loading = true
  dialogState.error = ''
  renderRearview()
  try {
    const result = await call('alma.rearview')
    if (!result || typeof result !== 'object' || !result.status || typeof result.status !== 'object' || !Array.isArray(result.entries)) {
      throw new Error('Alma 返回的回顾无法读取')
    }
    dialogState.status = result.status
    dialogState.stats = result.stats && typeof result.stats === 'object' ? result.stats : null
    dialogState.entries = result.entries
  } catch (error) {
    dialogState.status = null
    dialogState.stats = null
    dialogState.entries = []
    dialogState.error = `读取回顾失败：${errorText(error)}`
  }
  dialogState.loading = false
  if (!rearviewDialog.open) return
  renderRearview()
}

async function openRearviewThread(entry) {
  try {
    await call('alma.thread.open', { threadId: entry.threadId })
    showFeedback(`已在 Alma 中打开「${rearviewThreadTitle(entry.threadId)}」`)
  } catch (error) {
    // The rows stay: this is one failed focus request, not a failed read.
    state.rearview.error = `打开会话失败：${errorText(error)}`
    renderRearview()
  }
}

function openRearviewDialog() {
  const dialogState = state.rearview
  dialogState.status = null
  dialogState.stats = null
  dialogState.entries = []
  dialogState.loading = false
  dialogState.error = ''
  renderRearview()
  if (!rearviewDialog.open) rearviewDialog.showModal()
  $('rearview-close').focus()
  void refreshRearviewDialog()
}

function closeRearviewDialog() {
  state.rearview.status = null
  state.rearview.stats = null
  state.rearview.entries = []
  state.rearview.loading = false
  state.rearview.error = ''
  rearviewDialog.close()
  restoreDialogTriggerFocus($('open-rearview'))
}

// Alma's gallery cache, read-only and paged. Every tile draws a thumbnail from the shared image cache
// (`alma.attachment.image`) and its filename, size and moment; the only write is 打开会话, which
// focuses the thread Alma says the image belongs to. No absolute path or message id is ever drawn.
const galleryLimit = 24

function galleryThumb(image) {
  const thumb = make('div', '', 'gallery-thumb')
  const cached = imageCache.get(image.image)
  if (cached === undefined) {
    thumb.classList.add('pending')
    thumb.append(make('span', '载入中…', 'gallery-thumb-note'))
    if (!imagePending.has(image.image)) void loadImage(image.image, () => { if (galleryDialog.open) renderGallery() })
  } else if (cached === null) {
    thumb.classList.add('missing')
    thumb.append(make('span', '不可用', 'gallery-thumb-note'))
  } else {
    thumb.append(imageNode({ text: image.filename || '图片' }, cached))
  }
  return thumb
}

function galleryTile(image) {
  const tile = make('article', '', 'gallery-tile')
  tile.setAttribute('role', 'listitem')
  tile.dataset.focusKey = `gallery:${image.id}`
  tile.append(galleryThumb(image))
  const body = make('div', '', 'gallery-body')
  body.append(make('div', image.filename || '图片', 'gallery-name'))
  const meta = []
  if (image.width > 0 && image.height > 0) meta.push(`${image.width}×${image.height}`)
  const when = formatMoment(image.createdAt)
  if (when) meta.push(when)
  body.append(make('div', meta.join(' · '), 'gallery-meta'))
  body.append(make('div', image.threadTitle || '无标题会话', 'gallery-thread'))
  if (image.threadId) {
    const open = button('打开会话', 'gallery-open', () => { void openGalleryThread(image) })
    open.setAttribute('aria-label', `在 Alma 中打开图片所属的会话：${image.threadTitle || '无标题会话'}`)
    body.append(open)
  }
  tile.append(body)
  return tile
}

function renderGallery() {
  const dialogState = state.gallery
  const images = dialogState.data?.images || []
  $('gallery-summary').textContent = dialogState.loading && !images.length
    ? '正在读取…'
    : dialogState.data
      ? `共 ${dialogState.data.total} 张 · 已载入 ${images.length} 张`
      : dialogState.error ? '读取失败' : ''
  const error = $('gallery-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error))
    const failed = dialogState.failed
    // A failed page retries the same offset; a failed first page starts over at zero.
    if (failed) error.append(button('重试', 'gallery-retry', () => { void loadGallery({ more: failed.more, offset: failed.offset }) }))
  }
  const grid = $('gallery-grid')
  if (dialogState.loading && !images.length) {
    grid.replaceChildren(make('div', '正在读取图片库…', 'nav-empty project-loading'))
  } else if (!images.length) {
    grid.replaceChildren(...(dialogState.error ? [] : [make('div', 'Alma 里还没有缓存的图片', 'nav-empty')]))
  } else {
    grid.replaceChildren(...images.map(galleryTile))
  }
  const busy = dialogState.loading || dialogState.busyMore
  const more = $('gallery-more')
  more.hidden = !dialogState.data?.hasMore
  more.textContent = busy ? '载入中…' : '加载更多'
  more.disabled = busy
  $('gallery-hint').textContent = dialogState.data && !dialogState.data.hasMore && images.length ? '已经到底了' : ''
}

// One page at a time: `offset` names the row to start at, and an append keeps the tiles already
// drawn. A page that fails leaves what was drawn in place and remembers where to try again.
async function loadGallery({ more = false, offset } = {}) {
  const dialogState = state.gallery
  if (dialogState.loading || dialogState.busyMore) return
  const at = Number.isFinite(offset) ? offset : more && dialogState.data ? dialogState.data.offset : 0
  const appending = more && at > 0
  if (appending) dialogState.busyMore = true
  else dialogState.loading = true
  dialogState.error = ''
  dialogState.failed = null
  renderGallery()
  try {
    const result = await call('alma.gallery', { limit: galleryLimit, offset: at })
    if (!result || typeof result !== 'object' || !Array.isArray(result.images)) throw new Error('Alma 返回的图片库无法读取')
    const images = appending ? [...(dialogState.data?.images || []), ...result.images] : result.images
    dialogState.data = {
      images,
      total: Number(result.total) > 0 ? Math.trunc(Number(result.total)) : 0,
      hasMore: result.hasMore === true,
      offset: at + result.images.length
    }
    dialogState.pages = appending ? dialogState.pages + 1 : 1
  } catch (error) {
    dialogState.error = `读取图片库失败：${errorText(error)}`
    dialogState.failed = { more: appending, offset: at }
    if (!appending) {
      dialogState.data = null
      dialogState.pages = 0
    }
  } finally {
    dialogState.loading = false
    dialogState.busyMore = false
  }
  if (!galleryDialog.open) return
  renderGallery()
}

// A refresh goes back to the first page, as a fresh open would: later pages were read against a total
// that may have moved since.
async function refreshGalleryDialog() {
  const dialogState = state.gallery
  if (dialogState.loading || dialogState.busyMore) return
  dialogState.data = null
  dialogState.pages = 0
  dialogState.error = ''
  dialogState.failed = null
  await loadGallery()
}

async function openGalleryThread(image) {
  try {
    await call('alma.thread.open', { threadId: image.threadId })
    showFeedback(`已在 Alma 中打开「${image.threadTitle || '无标题会话'}」`)
  } catch (error) {
    // The tiles stay: this is one failed focus request, not a failed read.
    state.gallery.error = `打开会话失败：${errorText(error)}`
    state.gallery.failed = null
    renderGallery()
  }
}

function openGalleryDialog() {
  const dialogState = state.gallery
  dialogState.open = true
  dialogState.loading = false
  dialogState.error = ''
  dialogState.data = null
  dialogState.pages = 0
  dialogState.busyMore = false
  dialogState.failed = null
  renderGallery()
  if (!galleryDialog.open) galleryDialog.showModal()
  $('gallery-close').focus()
  void loadGallery()
}

function closeGalleryDialog() {
  const dialogState = state.gallery
  dialogState.open = false
  dialogState.loading = false
  dialogState.error = ''
  dialogState.data = null
  dialogState.pages = 0
  dialogState.busyMore = false
  dialogState.failed = null
  galleryDialog.close()
  restoreDialogTriggerFocus($('open-gallery'))
}

// Alma's own per-turn traces of one chat: one row per turn of its model loop, newest first, with the
// steps of a turn loaded on demand. Every number is Alma's; the panel only formats it.
const traceStatus = status => status === 'running' ? '运行中' : status === 'completed' ? '已完成' : status === 'failed' ? '失败' : status
const traceDuration = ms => {
  if (!(ms > 0)) return '0.0 秒'
  if (ms >= 60000) {
    const totalSeconds = Math.round(ms / 1000)
    return `${Math.floor(totalSeconds / 60)} 分 ${totalSeconds % 60} 秒`
  }
  return `${(ms / 1000).toFixed(1)} 秒`
}
// A token count with a `k` suffix at 1000+, keeping one decimal only when it says something.
const traceTokens = value => {
  if (!(value >= 1000)) return String(value)
  const thousands = (value / 1000).toFixed(1)
  return `${thousands.endsWith('.0') ? thousands.slice(0, -2) : thousands}k`
}

function traceStepLine(step) {
  const row = make('div', '', 'trace-step')
  row.append(make('div', `#${step.seq} · ${step.type || '步骤'} · ${traceDuration(step.durationMs)} · 输入 ${traceTokens(step.inputTokens)} / 输出 ${traceTokens(step.outputTokens)}`, 'trace-step-head'))
  if (step.tools.length) row.append(make('div', `工具：${step.tools.join(', ')}`, 'trace-step-meta'))
  if (step.preview) row.append(make('div', step.preview, 'trace-step-meta'))
  return row
}

// The steps beneath one turn, drawn only while its own 步骤 toggle is open. A failed read stays in
// that row with its own 重试, so the other turns are unaffected.
function traceStepsBlock(trace) {
  const entry = state.traces.steps[trace.id]
  if (!entry?.open) return null
  const box = make('div', '', 'trace-steps')
  if (entry.loading) {
    box.append(make('div', '读取中…', 'nav-empty'))
    return box
  }
  if (entry.error) {
    const line = make('div', '', 'trace-step-error')
    line.append(make('span', `步骤读取失败：${entry.error}`), button('重试', 'trace-retry', () => void loadTraceSteps(trace)))
    box.append(line)
    return box
  }
  if (!entry.list.length) {
    box.append(make('div', '这一轮没有步骤记录', 'nav-empty'))
    return box
  }
  box.append(...entry.list.map(traceStepLine))
  return box
}

function traceRow(trace, index) {
  const entry = state.traces.steps[trace.id]
  const row = make('article', '', 'trace-row')
  row.setAttribute('role', 'listitem')
  row.dataset.traceId = trace.id
  const head = make('div', [
    `#${index + 1}`,
    trace.model || '未知模型',
    traceStatus(trace.status),
    `${trace.steps} 步`,
    traceDuration(trace.durationMs),
    `${traceTokens(trace.totalTokens)} tokens`
  ].join(' · '), 'trace-head')
  const meta = make('div', '', 'trace-meta')
  meta.append(make('span', `输入 ${traceTokens(trace.inputTokens)}（缓存 ${traceTokens(trace.cachedTokens)}）· 输出 ${traceTokens(trace.outputTokens)} · 上下文 ${traceTokens(trace.contextTokens)}`))
  if (trace.endReason) meta.append(make('span', ` · ${trace.endReason}`))
  if (trace.error) meta.append(make('span', ` · 错误：${trace.error}`, 'trace-error'))
  const toggle = button('步骤', 'trace-steps-toggle', () => void toggleTraceSteps(trace))
  toggle.setAttribute('aria-expanded', String(!!entry?.open))
  const actions = make('div', '', 'trace-actions')
  actions.append(toggle)
  row.append(head, meta, actions)
  const steps = traceStepsBlock(trace)
  if (steps) row.append(steps)
  return row
}

function renderTraces() {
  const dialogState = state.traces
  $('traces-title').textContent = dialogState.title || $('title').textContent || ''
  const error = $('traces-error')
  error.hidden = !dialogState.error
  error.replaceChildren()
  if (dialogState.error) {
    error.append(make('span', dialogState.error), button('重试', 'traces-retry', () => void refreshTraces()))
  }
  const list = $('traces-list')
  if (dialogState.loading) {
    list.replaceChildren(make('div', '读取中…', 'nav-empty'))
    return
  }
  if (!dialogState.traces.length) {
    list.replaceChildren(...(dialogState.error ? [] : [make('div', '还没有可用的追踪', 'nav-empty')]))
    return
  }
  list.replaceChildren(...dialogState.traces.map((trace, index) => traceRow(trace, index)))
}

function toggleTraceSteps(trace) {
  const entry = state.traces.steps[trace.id]
  // A second click on an open row only collapses it: the fetched steps stay on the row's state.
  if (entry?.open) {
    entry.open = false
    renderTraces()
    return
  }
  void loadTraceSteps(trace)
}

async function loadTraceSteps(trace) {
  const dialogState = state.traces
  const previous = dialogState.steps[trace.id]
  if (previous?.loading) return
  dialogState.steps[trace.id] = { loading: true, error: '', list: previous?.list || [], open: true }
  renderTraces()
  try {
    const result = await call('alma.trace.steps', { traceId: trace.id })
    if (!Array.isArray(result?.steps)) throw new Error('Alma 返回的步骤无法读取')
    dialogState.steps[trace.id] = { loading: false, error: '', list: result.steps, open: true }
  } catch (error) {
    dialogState.steps[trace.id] = { loading: false, error: errorText(error), list: [], open: true }
  }
  if (!tracesDialog.open) return
  renderTraces()
}

async function refreshTraces() {
  const dialogState = state.traces
  if (!dialogState.threadId) return
  dialogState.loading = true
  dialogState.error = ''
  dialogState.steps = {}
  renderTraces()
  try {
    const result = await call('alma.thread.traces', { threadId: dialogState.threadId, limit: 50 })
    if (!Array.isArray(result?.traces)) throw new Error('Alma 返回的追踪列表无法读取')
    dialogState.traces = result.traces
  } catch (error) {
    dialogState.traces = []
    dialogState.error = errorText(error)
  }
  dialogState.loading = false
  if (!tracesDialog.open) return
  renderTraces()
}

function openTraces() {
  toggleThreadMenu(false)
  const thread = selectedThread()
  if (!thread) return
  const dialogState = state.traces
  dialogState.threadId = thread.id
  dialogState.title = thread.title || $('title').textContent || ''
  dialogState.traces = []
  dialogState.loading = false
  dialogState.error = ''
  dialogState.steps = {}
  renderTraces()
  if (!tracesDialog.open) tracesDialog.showModal()
  $('traces-close').focus()
  void refreshTraces()
}

function closeTraces() {
  const dialogState = state.traces
  dialogState.threadId = ''
  dialogState.title = ''
  dialogState.traces = []
  dialogState.loading = false
  dialogState.error = ''
  dialogState.steps = {}
  tracesDialog.close()
  // The menu that opened the dialog is closed by then; when it is still on screen, return focus to it.
  if (!$('thread-menu').hidden) $('open-traces').focus()
}

// The usage dialog: Alma's own totals, as its usage screen shows them. The panel only reads, so every
// open and every period switch is one request; nothing here is cached between opens.
const periodLabels = { day: '今天', week: '近 7 天', month: '本月', year: '今年' }

// Alma's own format for a cost: cents stay visible, and a fraction of a cent is not rounded to $0.00.
const formatCost = value => value <= 0 ? '$0' : value < 0.01 ? `$${value.toFixed(4)}` : value < 1 ? `$${value.toFixed(3)}` : `$${value.toFixed(2)}`
const formatDay = date => {
  const [, month, day] = date.split('-')
  return `${Number(month)}/${Number(day)}`
}

// A byte count in binary units: whole KB, one decimal for MB and GB, and no trailing `.0`.
function formatBytes(value) {
  const bytes = Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '')} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1).replace(/\.0$/, '')} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

// A snapshot moment as `M/D HH:MM` in local time; a bad stamp draws nothing rather than `NaN`.
function formatSnapshot(value) {
  if (!Number.isFinite(value) || value <= 0) return ''
  const at = new Date(value)
  const pad = number => String(number).padStart(2, '0')
  return `${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

// A day list that skips empty days is not a time axis: fill every day of the period, so the columns
// stand for real dates and a gap reads as a gap. Every recorded day is in the table below either way.
function usageDays(usage) {
  const recorded = new Map(usage.days.map(day => [day.date, day]))
  const dates = usage.days.map(day => day.date).sort()
  const last = dates.at(-1) || new Date().toISOString().slice(0, 10)
  const first = dates[0] || last
  const days = []
  for (let cursor = new Date(`${first}T00:00:00Z`); ; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const date = cursor.toISOString().slice(0, 10)
    days.push(recorded.get(date) || { date, tokens: 0, cost: 0, messages: 0 })
    if (date >= last) break
  }
  return days
}

// A year is read by month: 365 daily columns say nothing at panel width. Alma still answers by day, so
// the months are summed here, and January through the last recorded month are drawn so the year's
// shape is visible.
function usageMonths(usage) {
  const totals = new Map()
  for (const day of usage.days) {
    const key = day.date.slice(0, 7)
    const row = totals.get(key) || { date: key, tokens: 0, cost: 0, messages: 0 }
    row.tokens += day.tokens
    row.cost += day.cost
    row.messages += day.messages
    totals.set(key, row)
  }
  const last = [...totals.keys()].sort().at(-1) || new Date().toISOString().slice(0, 7)
  const year = Number(last.slice(0, 4))
  const months = []
  for (let month = 1; month <= 12; month++) {
    const key = `${year}-${String(month).padStart(2, '0')}`
    months.push(totals.get(key) || { date: key, tokens: 0, cost: 0, messages: 0 })
    if (key >= last) break
  }
  return months
}

function renderUsageChart(usage) {
  const chart = $('usage-chart')
  const byMonth = usage.period === 'year'
  const rows = byMonth ? usageMonths(usage) : usageDays(usage)
  const unit = byMonth ? '月' : '天'
  const name = row => byMonth ? `${row.date.slice(0, 4)} 年 ${Number(row.date.slice(5, 7))} 月` : row.date
  const tick = row => byMonth ? `${Number(row.date.slice(5, 7))}月` : formatDay(row.date)
  const peak = Math.max(...rows.map(row => row.tokens), 0)
  // One bar per day (or month), with a hairline baseline and the busiest one marked; the rest read from hover.
  const bars = rows.map(row => {
    const bar = make('div', '', 'usage-bar')
    bar.dataset.date = row.date
    bar.style.setProperty('--share', peak ? String(row.tokens / peak) : '0')
    bar.title = `${name(row)} · ${formatTokens(row.tokens)} tokens · ${formatCost(row.cost)} · ${row.messages} 条消息`
    bar.setAttribute('aria-label', bar.title)
    if (row.tokens === peak && peak > 0) bar.dataset.peak = 'true'
    return bar
  })
  const axis = make('div', '', 'usage-axis')
  // A long month would collide; label its ends only, and let hover name each column.
  const labels = rows.length > 14 ? [rows[0], rows.at(-1)] : rows
  axis.append(...labels.map(row => make('span', tick(row), 'usage-tick')))
  chart.replaceChildren(...bars, axis)
  chart.setAttribute('aria-label', `每${unit}用量，共 ${rows.length} ${unit}，最高 ${formatTokens(peak)} tokens`)
  $('usage-chart-heading').textContent = `每${unit}用量`
  $('usage-table-unit').textContent = byMonth ? '月份' : '日期'
  const recordedRows = rows.filter(row => row.tokens > 0)
  $('usage-table').querySelector('tbody').replaceChildren(...recordedRows.map(row => {
    const tr = make('tr')
    tr.append(make('td', name(row)), make('td', formatTokens(row.tokens)), make('td', formatCost(row.cost)))
    return tr
  }))
  $('usage-table').hidden = !recordedRows.length
}

function renderUsage() {
  const dialogState = state.usageDialog
  const usage = dialogState.usage
  $('usage-error').textContent = dialogState.error
  $('usage-error').hidden = !dialogState.error
  $('usage-body').hidden = !usage
  for (const button of document.querySelectorAll('#usage-dialog .usage-periods button')) {
    button.setAttribute('aria-pressed', String(button.dataset.period === dialogState.period))
  }
  renderSavings()
  renderStorage()
  if (!usage) {
    $('usage-summary').textContent = dialogState.loading ? '正在读取…' : ''
    return
  }
  const { summary } = usage
  $('usage-summary').textContent = `${periodLabels[usage.period] || usage.period}${dialogState.loading ? ' · 正在读取…' : ''}`
  $('usage-tokens').textContent = formatTokens(summary.totalTokens)
  $('usage-cost').textContent = formatCost(summary.cost)
  $('usage-messages').textContent = summary.messages.toLocaleString()
  const mix = [
    `输入 ${formatTokens(summary.inputTokens)}`,
    `输出 ${formatTokens(summary.outputTokens)}`,
    summary.cachedTokens ? `缓存 ${formatTokens(summary.cachedTokens)}` : '',
    summary.reasoningTokens ? `推理 ${formatTokens(summary.reasoningTokens)}` : '',
    summary.unknownPricingModelCount ? `${summary.unknownPricingModelCount} 个模型没有价格，费用可能偏低` : ''
  ].filter(Boolean)
  $('usage-mix').textContent = mix.join(' · ')
  renderUsageChart(usage)
  const models = usage.models.slice(0, 8)
  $('usage-models').replaceChildren(...(models.length
    ? models.map(model => {
      const row = make('div', '', 'usage-model')
      row.setAttribute('role', 'listitem')
      const head = make('div', '', 'usage-model-head')
      head.append(make('span', model.name, 'usage-model-name'), make('span', `${formatTokens(model.tokens)} · ${formatCost(model.cost)}`, 'usage-model-value'))
      const track = make('div', '', 'usage-track')
      const fill = make('div', '', 'usage-fill')
      fill.style.setProperty('--share', String(usage.models[0].tokens ? model.tokens / usage.models[0].tokens : 0))
      track.append(fill)
      row.append(head, track)
      return row
    })
    : [make('div', '这个周期还没有记录', 'nav-empty')]))
}

// The 节省 section: Alma's lifetime compression totals. It is an extra, so it is hidden whenever
// neither side is available, and it is drawn from the cached answer the period switch never re-reads.
function renderSavings() {
  const savings = state.usageDialog.savings
  const section = $('usage-savings-section')
  const prompt = savings?.prompt
  const runtime = savings?.runtime
  const rows = []
  if (prompt?.available) {
    rows.push(savingsRow('提示压缩', `节省 ${formatTokens(prompt.savedTokens)} tokens`, `${prompt.runs} 次运行 · ${prompt.toolCalls} 次工具调用`))
  }
  if (runtime?.available) {
    rows.push(savingsRow(
      '命令压缩',
      `节省 ${formatTokens(runtime.savedTokens)} tokens`,
      `${runtime.commands} 条命令 · ${runtime.averagePercent ? `平均节省 ${runtime.averagePercent}%` : '平均节省 —'}`
    ))
  }
  section.hidden = !rows.length
  $('usage-savings').replaceChildren(...rows)
}

function savingsRow(name, value, meta) {
  const row = make('div', '', 'usage-savings-row')
  row.setAttribute('role', 'listitem')
  const head = make('div', '', 'usage-model-head')
  head.append(make('span', name, 'usage-savings-name'), make('span', value, 'usage-savings-value'))
  row.append(head, make('span', meta, 'usage-savings-meta'))
  return row
}

// The 存储 section: Alma's local data footprint and cloud-sync state. It is read once per open, so
// the period switch never redraws it; a failed read hides the section and leaves the rest alone.
function renderStorage() {
  const dialogState = state.usageDialog
  const storage = dialogState.storage
  const section = $('usage-storage-section')
  const rows = []
  if (storage && !dialogState.storageError) {
    rows.push(storageRow('本地数据', `存储占用 ${formatBytes(storage.bytes)}`, ''))
    const sync = storage.sync
    if (sync.available) {
      const snapshot = formatSnapshot(sync.lastSnapshotAt)
      rows.push(storageRow('云同步', sync.enabled ? '已开启' : '未开启', snapshot ? `最近快照 ${snapshot}` : '还没有快照'))
    } else {
      rows.push(storageRow('云同步', '状态不可用', ''))
    }
  }
  section.hidden = !rows.length
  $('usage-storage').replaceChildren(...rows)
}

function storageRow(name, value, meta) {
  const row = make('div', '', 'usage-storage-row')
  row.setAttribute('role', 'listitem')
  const head = make('div', '', 'usage-model-head')
  head.append(make('span', name, 'usage-storage-name'), make('span', value, 'usage-storage-value'))
  row.append(head)
  if (meta) row.append(make('span', meta, 'usage-storage-meta'))
  return row
}

async function loadUsage(period = state.usageDialog.period) {
  const dialogState = state.usageDialog
  dialogState.period = period
  dialogState.loading = true
  dialogState.error = ''
  renderUsage()
  try {
    const usage = await call('alma.usage', { period })
    if (dialogState.period !== period) return
    dialogState.usage = usage
  } catch (error) {
    if (dialogState.period !== period) return
    dialogState.usage = null
    dialogState.error = errorText(error)
  } finally {
    if (dialogState.period === period) {
      dialogState.loading = false
      renderUsage()
    }
  }
}

function openUsageDialog() {
  const dialogState = state.usageDialog
  dialogState.usage = null
  dialogState.savings = null
  dialogState.storage = null
  dialogState.storageError = ''
  dialogState.error = ''
  renderUsage()
  if (!usageDialog.open) usageDialog.showModal()
  void loadUsage(dialogState.period)
  void loadSavings()
  void loadStorage()
}

// Alma's local data footprint and cloud-sync state for the 存储 section. It is a separate read, so a
// failure hides the section and keeps the error for the next open to replace; there is no retry here.
async function loadStorage() {
  const dialogState = state.usageDialog
  dialogState.storageLoading = true
  try {
    const storage = await call('alma.storage')
    dialogState.storage = storage
    dialogState.storageError = ''
  } catch (error) {
    dialogState.storage = null
    dialogState.storageError = errorText(error)
  } finally {
    dialogState.storageLoading = false
    renderStorage()
  }
}

function closeUsageDialog() {
  state.usageDialog.savings = null
  state.usageDialog.storage = null
  state.usageDialog.storageError = ''
  usageDialog.close()
  $('open-usage').focus()
}

// Alma's lifetime compression totals for the 节省 section. It is an extra read, so a failure leaves
// `savings` null and hides the section; it never touches the usage totals or their error.
async function loadSavings() {
  const dialogState = state.usageDialog
  try {
    const savings = await call('alma.savings')
    dialogState.savings = savings
  } catch {
    dialogState.savings = null
  }
  renderSavings()
}

// The prompt library: Alma's saved prompt templates. A row inserts its text into the composer, and
// the form creates or updates one. Deleting waits for a second click, because a sandboxed frame
// cannot show a confirm dialog. Every open re-reads the library; nothing is cached.
const promptMatches = (prompt, query) => !query || `${prompt.name} ${prompt.content}`.toLowerCase().includes(query.toLowerCase())

function promptRow(prompt) {
  const dialogState = state.promptsDialog
  const confirming = dialogState.confirmId === prompt.id
  const row = make('div', '', 'prompt-row')
  row.setAttribute('role', 'listitem')
  const main = button('', 'prompt-main', () => insertPrompt(prompt))
  main.setAttribute('aria-label', `插入提示词 ${prompt.name}`)
  main.append(make('span', prompt.name, 'prompt-name'), make('span', prompt.content.trim() || '（空）', 'prompt-preview'))
  const actions = make('div', '', 'prompt-actions')
  const edit = button('编辑', 'prompt-action prompt-edit', () => openPromptForm(prompt))
  edit.disabled = dialogState.saving
  const remove = button(confirming ? '确认删除' : '删除', confirming ? 'prompt-action prompt-delete confirm' : 'prompt-action prompt-delete', () => void requestDeletePrompt(prompt))
  if (confirming) remove.dataset.confirm = 'true'
  remove.disabled = dialogState.saving
  actions.append(edit, remove)
  row.append(main, actions)
  return row
}

function renderPrompts() {
  const dialogState = state.promptsDialog
  const editing = dialogState.editing !== null
  $('prompt-form').hidden = !editing
  $('prompts-list').hidden = editing
  $('prompts-error').textContent = dialogState.error
  $('prompts-error').hidden = !dialogState.error
  $('prompt-submit').disabled = dialogState.saving
  $('prompt-submit').textContent = dialogState.saving ? '保存中…' : '保存'
  $('prompt-new').disabled = dialogState.saving
  if (editing) return
  const shown = dialogState.prompts.filter(prompt => promptMatches(prompt, dialogState.query))
  const total = dialogState.prompts.length
  $('prompts-summary').textContent = dialogState.loading
    ? '正在读取…'
    : total ? `${total} 个提示词${dialogState.query ? ` · 匹配 ${shown.length} 个` : ''}` : '还没有提示词'
  $('prompts-list').replaceChildren(...(shown.length
    ? shown.map(promptRow)
    : [make('div', dialogState.loading ? '正在读取提示词…' : dialogState.query ? '没有匹配的提示词' : '还没有提示词。用 ＋ 新建 添加一个。', 'nav-empty')]))
}

async function loadPrompts() {
  const dialogState = state.promptsDialog
  if (dialogState.loading) return
  dialogState.loading = true
  dialogState.error = ''
  renderPrompts()
  try {
    const result = await call('alma.prompts')
    dialogState.prompts = result.prompts
  } catch (error) {
    dialogState.error = errorText(error)
  } finally {
    dialogState.loading = false
    renderPrompts()
  }
}

function openPromptsDialog() {
  toggleThreadMenu(false)
  const dialogState = state.promptsDialog
  dialogState.error = ''
  dialogState.query = ''
  dialogState.editing = null
  dialogState.confirmId = ''
  $('prompt-search').value = ''
  renderPrompts()
  if (!promptsDialog.open) promptsDialog.showModal()
  if (!dialogState.prompts.length && !dialogState.loading) void loadPrompts()
  else $('prompt-search').focus()
}

function closePromptsDialog() {
  if (state.promptsDialog.saving) return
  state.promptsDialog.editing = null
  state.promptsDialog.confirmId = ''
  promptsDialog.close()
  draft.focus()
}

function openPromptForm(prompt = null) {
  const dialogState = state.promptsDialog
  dialogState.editing = { id: prompt?.id || '' }
  dialogState.error = ''
  dialogState.confirmId = ''
  $('prompt-name').value = prompt?.name || ''
  $('prompt-content').value = prompt?.content || ''
  renderPrompts()
  $('prompt-name').focus()
}

function cancelPromptForm() {
  state.promptsDialog.editing = null
  state.promptsDialog.error = ''
  renderPrompts()
  $('prompt-search').focus()
}

async function savePrompt() {
  const dialogState = state.promptsDialog
  if (!dialogState.editing || dialogState.saving) return
  const name = $('prompt-name').value.trim()
  const content = $('prompt-content').value
  if (!name) {
    dialogState.error = '提示词名称不能为空'
    renderPrompts()
    $('prompt-name').focus()
    return
  }
  if (!content.trim()) {
    dialogState.error = '提示词内容不能为空'
    renderPrompts()
    $('prompt-content').focus()
    return
  }
  const editingId = dialogState.editing.id
  dialogState.saving = true
  dialogState.error = ''
  renderPrompts()
  try {
    const saved = await call('alma.prompt.save', { name, content, ...(editingId ? { id: editingId } : {}) })
    dialogState.editing = null
    showFeedback(`已保存提示词「${saved.name}」`)
    // Re-read so the list is in Alma's own order, which a create can change.
    await loadPrompts()
  } catch (error) {
    dialogState.error = errorText(error)
  } finally {
    dialogState.saving = false
    renderPrompts()
  }
}

async function requestDeletePrompt(prompt) {
  const dialogState = state.promptsDialog
  if (dialogState.saving) return
  // The first click arms the row; the second deletes it. Nothing is removed on the first.
  if (dialogState.confirmId !== prompt.id) {
    dialogState.confirmId = prompt.id
    renderPrompts()
    return
  }
  dialogState.saving = true
  dialogState.error = ''
  renderPrompts()
  try {
    await call('alma.prompt.delete', { id: prompt.id })
    dialogState.prompts = dialogState.prompts.filter(item => item.id !== prompt.id)
    dialogState.confirmId = ''
    showFeedback(`已删除提示词「${prompt.name}」`)
  } catch (error) {
    dialogState.error = errorText(error)
  } finally {
    dialogState.saving = false
    renderPrompts()
  }
}

function insertPrompt(prompt) {
  const content = prompt.content.trim()
  if (!content) return
  const existing = draft.value.replace(/\s+$/, '')
  draft.value = existing ? `${existing}\n\n${content}` : content
  // The composer's own input handler saves the draft and resizes the box, exactly as typing would.
  draft.dispatchEvent(new Event('input', { bubbles: true }))
  promptsDialog.close()
  draft.focus()
  draft.setSelectionRange(draft.value.length, draft.value.length)
  showFeedback(`已插入提示词「${prompt.name}」`)
}

// Alma as a background agent: dispatch a task, then watch its runs, stop one, and answer the
// approvals those runs are waiting on. Alma's own runtime does the work and reports to its thread.
const runKindLabels = { routine: '例行', dispatch: '派发', inbound: '来信' }
const runStatusLabels = { running: '运行中', done: '完成', failed: '失败', stopped: '已停止', waiting: '等待批准' }
// Alma's own day labels the same way; an unfamiliar kind keeps Alma's word.
const todayKindLabels = { routine: '例行', dispatch: '派发' }
const todayStatusLabels = { failed: '失败', done: '完成', running: '运行中' }
const approvalCategoryLabels = { web: '网页', browser: '浏览器', files: '文件', send: '发送', spend: '花费' }
// A read that started before a write must not overwrite the write's optimistic state; a write that
// arrives while a read is in flight queues one more read so the last answer on screen is fresh.
let orchestrationRevision = 0
let orchestrationQueued = false
let confirmStopTimer = 0
let boardConfirmTimer = 0
let boardRemoveTimer = 0
let boardDeleteTimer = 0
// Bumped whenever the dialog drops its board drafts. An in-flight create, rename or delete captures
// the value it started under and leaves the new dialog's form alone when it settles after a reopen.
let boardWritesEpoch = 0
let herdrCloseTimer = 0
let herdrKeyTimer = 0
let herdrRunTimer = 0
// One roster read at a time: a second caller during a refresh shares the answer instead of asking
// Alma twice, and board screens can wait for it before deciding whether a chat is followed.
let herdrLoadPromise = null

const formatMoment = value => {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = number => String(number).padStart(2, '0')
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return date.toDateString() === new Date().toDateString() ? clock : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}
const formatDuration = run => {
  if (!run.startedAt) return ''
  const seconds = Math.max(0, Math.round(((run.completedAt || Date.now()) - run.startedAt) / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分`
  const hours = Math.floor(minutes / 60)
  return `${hours} 时 ${minutes % 60} 分`
}
const runDetail = run => run.error || run.lastStep || run.summary

// One row of Alma's own day. The badge reuses the run vocabulary; an unknown status keeps Alma's
// word in the muted default. Only a failed attention row carries its retry count.
function todayRow(entry, tone) {
  const row = make('div', '', 'today-row')
  row.setAttribute('role', 'listitem')
  const head = make('div', '', 'today-head')
  const badge = make('span', todayStatusLabels[entry.status] || entry.status, 'today-badge')
  badge.dataset.state = entry.status
  head.append(badge, make('span', entry.title, 'today-title'))
  row.append(head)
  const meta = [todayKindLabels[entry.kind] || entry.kind, formatMoment(entry.at)].filter(Boolean)
  if (tone === 'attention' && entry.retries > 0) meta.push(`失败 ${entry.retries} 次`)
  row.append(make('span', meta.join(' · '), 'today-meta'))
  if (entry.summary) row.append(make('span', entry.summary, 'today-summary'))
  if (entry.threadId) {
    const open = button('打开', 'today-open', () => void openTodayThread(entry))
    open.dataset.focusKey = `today-open:${entry.id}`
    open.setAttribute('aria-label', `打开：${entry.title}`)
    row.append(open)
  }
  return row
}

async function openTodayThread(entry) {
  try {
    await call('alma.thread.open', { threadId: entry.threadId })
  } catch (error) {
    state.orchestrationDialog.error = errorText(error)
    renderOrchestration()
  }
}

// 总览: one row of tiles that turns every section of the dialog into a jump target. Every count comes
// from state the dialog already holds — the orchestration read for the runs, approvals and today, the
// separate lightweight overview read for loops, subagents and MCP, and each section's own read for
// routines, swarms, boards, terminals and the heartbeat. A source that is still loading or failed
// reads `—`; a section tile is then disabled, but the three detail entry points (循环, 子代理, MCP)
// stay usable because their dialog or section can explain itself. A tile never claims a zero it does
// not know.
const overviewSourceCount = (source, field) => source && source.known ? source[field] : null

let projectThreadsCount = null
let projectThreadsSignature = ''
const overviewTiles = [
  {
    label: '项目会话', section: 'project-threads',
    count: () => projectThreadsCount,
    available: () => projectThreadsCount > 0,
    note: () => state.online === false ? '离线' : ''
  },
  { label: '运行中', section: 'runs-block', count: data => data?.running, note: () => '' },
  { label: '等待批准', section: 'personal-approvals-block', count: data => data?.pendingApprovals, note: () => '' },
  {
    // Alma's attention list covers `today.days` days, not just today, so the label says 需处理 and
    // the note states the window. When the 今日 block hid itself (nothing to report at all) there is
    // nowhere to jump, so the tile is disabled instead of focusing a hidden heading.
    label: '需处理', section: 'today-block',
    count: data => data?.today?.attention?.length,
    note: data => data?.today?.days > 1 ? `近 ${data.today.days} 天` : '',
    available: data => {
      const today = data?.today
      if (!today) return false
      return !!((today.attention?.length) || (today.items?.length) || (today.quiet?.length) || today.running > 0)
    }
  },
  {
    label: '循环', section: 'loops-dialog', jump: 'loops', available: () => true,
    count: (data, dialogState, overview) => overviewSourceCount(overview.loops, 'count'),
    note: () => ''
  },
  {
    label: '子代理', section: 'agents-block', available: () => true,
    count: (data, dialogState, overview) => overviewSourceCount(overview.subagents, 'running'),
    note: (data, dialogState, overview) => {
      const subagents = overview.subagents
      return subagents && subagents.known && subagents.running > subagents.tasks.length
        ? `显示 ${subagents.tasks.length} 个` : ''
    }
  },
  {
    label: 'MCP', section: 'mcp-dialog', jump: 'mcp', available: () => true,
    count: (data, dialogState, overview) => overviewSourceCount(overview.mcp, 'connected'),
    note: (data, dialogState, overview) => {
      const mcp = overview.mcp
      return mcp && mcp.known ? `共 ${mcp.configured} 个` : ''
    }
  },
  {
    label: '例程', section: 'routine-block',
    count: (data, dialogState) => dialogState.routines ? dialogState.routines.jobs.filter(job => job.enabled).length : null,
    note: (data, dialogState) => dialogState.routines ? `共 ${dialogState.routines.jobs.length} 条` : ''
  },
  {
    label: '蜂群', section: 'swarm-block',
    count: (data, dialogState) => dialogState.swarms
      ? dialogState.swarms.swarms.reduce((total, swarm) => total + (swarm.counts?.blocked || 0), 0)
      : null,
    note: (data, dialogState) => dialogState.swarms ? (dialogState.swarms.online ? '在线' : '离线') : ''
  },
  {
    label: '看板', section: 'boards-block',
    count: (data, dialogState) => dialogState.boards
      ? dialogState.boards.boards.reduce((total, board) => total + (board.counts?.needsYou || 0), 0)
      : null,
    note: () => ''
  },
  {
    label: '终端', section: 'herdr-block',
    count: (data, dialogState) => dialogState.herdr
      ? dialogState.herdr.workspaces.reduce((total, workspace) => total + workspace.chats.length, 0)
      : null,
    note: (data, dialogState) => dialogState.herdr ? `${dialogState.herdr.workspaces.length} 个工作区` : ''
  },
  {
    label: '心跳', section: 'heartbeat-block',
    count: (data, dialogState) => dialogState.heartbeat ? (dialogState.heartbeat.enabled ? '已启用' : '已暂停') : null,
    note: (data, dialogState) => dialogState.heartbeat ? (dialogState.heartbeat.running ? '服务运行中' : '服务未运行') : ''
  }
]

// A tile jumps inside the dialog, or ends the dialog and opens the detail dialog that owns the count.
// Closing first matters: two nested modals leave the lower one unreachable until the top one is
// dismissed, and a close refused because a write is in flight must not open one anyway.
function jumpOverviewTile(tile) {
  if (tile.jump === 'loops') {
    if (closeOrchestrationDialog()) openLoopsDialog()
    return
  }
  if (tile.jump === 'mcp') {
    if (closeOrchestrationDialog()) openMcpDialog()
    return
  }
  focusOverviewSection(tile.section)
}

// Scroll the section into view and move focus to its heading. The heading carries `tabindex="-1"` from
// the render pass, so the move is visible and the next Tab continues from there. A hidden block (the
// 今日 section with nothing to report) is not a jump target.
function focusOverviewSection(section) {
  const block = $(section)
  if (!block || block.hidden) return
  block.scrollIntoView({ block: 'start' })
  const heading = block.querySelector('h3.usage-heading')
  if (heading) heading.focus()
}

function renderOverview(data, dialogState) {
  const strip = $('overview-strip')
  const overview = state.overview
  // Replacing a tile drops focus to <body>; keep the focused control's key across the rebuild, so a
  // poll or a refresh that lands while a tile has focus does not move the person's place.
  const focusedKey = focusKeyNow()
  strip.replaceChildren(...overviewTiles.map(tile => {
    const node = button('', 'overview-tile', () => jumpOverviewTile(tile))
    node.dataset.section = tile.section
    node.dataset.focusKey = `overview:${tile.section}`
    const count = tile.count(data, dialogState, overview)
    const note = tile.note(data, dialogState, overview)
    const known = count !== null && count !== undefined
    const available = tile.available ? tile.available(data, dialogState, overview) : known
    node.disabled = !available
    node.append(make('span', known ? String(count) : '—', 'overview-count'))
    node.append(make('span', tile.label, 'overview-label'))
    if (note) node.append(make('span', note, 'overview-note'))
    node.setAttribute('aria-label', note ? `${tile.label}：${known ? count : '—'}，${note}` : `${tile.label}：${known ? count : '—'}`)
    return node
  }))
  // A section heading is a jump target, never a tab stop: it is focused programmatically only.
  for (const tile of overviewTiles) {
    const heading = $(tile.section)?.querySelector('h3.usage-heading')
    if (heading && !heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
  }
  restoreFocusKey(focusedKey)
  if (focusedKey === 'overview:project-threads' && !projectThreadsCount) $('project-threads-heading').focus()
}

// The catalog and the two pending-request maps already follow Alma across all projects.
// A waiting thread can be idle in the catalog, so keep it visible until its request clears.
function renderProjectThreads() {
  const workspaces = new Map(state.catalog.workspaces.map(project => [project.id, project.name]))
  const approvals = new Set([...state.approvals.values()].map(approval => approval.threadId))
  const questions = new Set([...state.questions.values()].map(({ request }) => request.threadId))
  const waiting = []
  const running = []
  for (const thread of state.catalog.threads) {
    if (!thread.id || !thread.workspaceId || !workspaces.has(thread.workspaceId)) continue
    const pending = [approvals.has(thread.id) && '等待审批', questions.has(thread.id) && '等待回答'].filter(Boolean)
    if (!pending.length && !thread.busy) continue
    const project = workspaces.get(thread.workspaceId)
    const group = pending.length ? waiting : running
    group.push({ id: thread.id, title: thread.title, project, status: pending.join(' · ') || '运行中' })
  }
  const rows = [...waiting, ...running]
  const count = state.catalogReady ? rows.length : null
  const status = !state.catalogReady
    ? (state.online === false ? 'Alma 离线，无法读取项目会话' : '正在读取项目会话…')
    : [
        state.online === false ? 'Alma 离线 · 上次读取' : '',
        rows.length ? `${rows.length} 个活跃会话` : '暂无活跃项目会话',
        state.approvalsError || state.questionsError ? '部分待处理状态读取失败' : ''
      ].filter(Boolean).join(' · ')
  const signature = JSON.stringify([count, status, rows])
  if (signature === projectThreadsSignature) return false
  projectThreadsSignature = signature
  projectThreadsCount = count
  const list = $('project-threads-list')
  const focusedKey = list.contains(document.activeElement) ? focusKeyNow() : ''
  const statusNode = $('project-threads-status')
  if (statusNode.textContent !== status) statusNode.textContent = status
  list.replaceChildren(...rows.map(({ id, title, project, status }) => {
    const row = make('div', '', 'agent-row project-thread-row')
    row.setAttribute('role', 'listitem')
    const body = make('div', '', 'agent-body')
    const name = title || '未命名会话'
    const label = make('span', name, 'agent-name')
    const projectLabel = make('span', project, 'agent-meta')
    label.title = name
    projectLabel.title = project
    body.append(label, projectLabel, make('span', status, 'agent-meta project-thread-state'))
    const open = button('在 Orca 中打开', 'project-thread-open', () => {
      const thread = state.catalog.threads.find(item => item.id === id)
      if (thread) openOrchestrationThread(thread)
    })
    open.dataset.focusKey = `project-thread:${id}`
    open.setAttribute('aria-label', `在 Orca 中打开：${name}（${project}）`)
    row.append(body, open)
    return row
  }))
  restoreFocusKey(focusedKey)
  if (focusedKey && !list.contains(document.activeElement)) $('project-threads-heading').focus()
  return true
}

function updateProjectThreads() {
  if (orchestrationDialog.open && renderProjectThreads()) {
    const dialogState = state.orchestrationDialog
    renderOverview(dialogState.data, dialogState)
  }
}

// The bounded running-subagent list inside 编排. Its rows come from `alma.overview`, which maps them
// with the same bounded task mapper the Agents view uses, and each 查看 opens the existing task
// inspector. A source still loading or unknown says so; it never draws a bare zero.
let agentsOverviewSignature = ''
function renderAgentsOverview() {
  const overview = state.overview
  const subagents = overview.subagents
  const signature = JSON.stringify([overview.loading, overview.error, subagents])
  if (signature === agentsOverviewSignature) return
  agentsOverviewSignature = signature
  const focusedKey = focusKeyNow()
  const status = $('agents-status')
  const list = $('agents-running')
  const error = $('agents-error')
  error.hidden = true
  error.replaceChildren()
  if (!subagents) {
    status.textContent = overview.loading ? '正在读取…' : ''
    list.replaceChildren(make('div', overview.loading ? '正在读取正在运行的子代理…' : '无法读取正在运行的子代理', 'nav-empty'))
    if (overview.error) {
      status.textContent = ''
      error.hidden = false
      error.append(make('span', overview.error), button('重试', 'agents-overview-retry', () => void loadOverviewSources()))
    }
    restoreFocusKey(focusedKey)
    return
  }
  const tasks = subagents.tasks
  status.textContent = tasks.length < subagents.running
    ? `${subagents.running} 个运行中 · 显示前 ${tasks.length} 个`
    : `${subagents.running} 个运行中`
  if (!tasks.length) {
    list.replaceChildren(make('div', '没有正在运行的子代理', 'nav-empty'))
    restoreFocusKey(focusedKey)
    return
  }
  list.replaceChildren(...tasks.map(task => {
    const row = make('div', '', 'agent-row')
    row.setAttribute('role', 'listitem')
    row.append(make('span', '▶', 'agent-icon'))
    const body = make('div', '', 'agent-body')
    body.append(make('span', task.description || task.id, 'agent-name'))
    const meta = [task.type, task.model, `已运行 ${task.runMinutes} 分钟`].filter(Boolean).join(' · ')
    if (meta) body.append(make('span', meta, 'agent-meta'))
    const view = button('查看', 'agents-overview-open', event => openAgentTask(task.id, event.currentTarget))
    view.dataset.focusKey = `agents-task:${task.id}`
    view.setAttribute('aria-label', `查看子代理任务：${task.description || task.id}`)
    row.append(body, make('span', task.status || '未知', 'agent-badge'), view)
    return row
  }))
  restoreFocusKey(focusedKey)
}

// 总览's three independent counters. One request carries all three so a single refresh reads them
// together; each source inside it is already mapped by the worker, and an unknown source stays null.
// `seq` drops an answer that landed after the dialog closed or a newer refresh began; the panel never
// polls this, so the four-second run poll cannot ride on it.
async function loadOverviewSources() {
  const overview = state.overview
  const seq = ++overview.seq
  overview.loading = true
  overview.error = ''
  renderAgentsOverview()
  renderOverview(state.orchestrationDialog.data, state.orchestrationDialog)
  try {
    const result = await call('alma.overview')
    if (seq !== overview.seq || !orchestrationDialog.open) return
    const source = value => value && value.known === true
    const loops = result?.loops
    const subagents = result?.subagents
    const mcp = result?.mcp
    overview.loops = source(loops) && Number.isFinite(loops.count) ? { known: true, count: loops.count } : null
    overview.subagents = source(subagents) && Number.isFinite(subagents.running) && Array.isArray(subagents.tasks)
      ? { known: true, running: subagents.running, tasks: subagents.tasks }
      : null
    overview.mcp = source(mcp) && Number.isFinite(mcp.connected) && Number.isFinite(mcp.configured)
      ? { known: true, connected: mcp.connected, configured: mcp.configured }
      : null
    overview.error = ''
  } catch (error) {
    if (seq !== overview.seq || !orchestrationDialog.open) return
    overview.loops = null
    overview.subagents = null
    overview.mcp = null
    overview.error = errorText(error)
  } finally {
    if (seq === overview.seq) {
      overview.loading = false
      if (orchestrationDialog.open) {
        renderAgentsOverview()
        renderOverview(state.orchestrationDialog.data, state.orchestrationDialog)
      }
    }
  }
}

// Drop the last overview read and its rendered rows before a new dialog opens; the caller starts one
// new read immediately, so the section says 正在读取 rather than claiming a zero.
function resetOverviewSources() {
  const overview = state.overview
  overview.seq += 1
  overview.loops = null
  overview.subagents = null
  overview.mcp = null
  overview.loading = true
  overview.error = ''
  agentsOverviewSignature = ''
}

// 今日: what Alma's own runtime finished today and what needs the person. The block is hidden when
// there is nothing at all to say, so an idle Alma leaves the dialog exactly as it was.
function renderToday(data) {
  const block = $('today-block')
  const today = data?.today
  const attention = today?.attention || []
  const items = today?.items || []
  const quiet = today?.quiet || []
  const running = today?.running || 0
  block.hidden = !data || (!attention.length && !items.length && !quiet.length && running === 0)
  if (block.hidden) {
    $('today-summary').textContent = ''
    $('today-attention').replaceChildren()
    $('today-items').replaceChildren()
    $('today-quiet-block').hidden = true
    $('today-quiet').replaceChildren()
    $('today-empty').hidden = true
    return
  }
  const summary = []
  if (today.date) summary.push(today.date)
  if (today.days > 1) summary.push(`近 ${today.days} 天`)
  summary.push(`${attention.length} 条需要你`, `${items.length} 条已完成`)
  if (running > 0) summary.push(`${running} 个运行中`)
  $('today-summary').textContent = summary.join(' · ')
  $('today-attention').replaceChildren(...attention.map(entry => todayRow(entry, 'attention')))
  $('today-items').replaceChildren(...items.map(entry => todayRow(entry, 'item')))
  $('today-quiet-block').hidden = !quiet.length
  $('today-quiet-summary').textContent = quiet.length ? `安静完成 ${quiet.length} 条（Nothing to report）` : ''
  $('today-quiet').replaceChildren(...quiet.map(entry => todayRow(entry, 'quiet')))
  // The block is visible only because something else has content; an empty ledger with a running
  // task still says so rather than drawing a bare heading.
  $('today-empty').hidden = !!(attention.length || items.length || quiet.length)
}

function populateDispatchModels() {
  const select = $('dispatch-model')
  const current = select.value
  const options = [['', 'Alma 默认'], ...state.models.map(model => [model.key, model.name || model.key])]
  select.replaceChildren(...options.map(([value, label]) => {
    const option = make('option', label)
    option.value = value
    return option
  }))
  select.value = options.some(([value]) => value === current) ? current : ''
}

// Real projects only: Alma marks archived, temporary and session workspaces as `extra`, and create
// refuses them. If that is all Alma has, the form still lists them so the choice is explicit.
function projectTaskProjects() {
  const projects = state.catalog.workspaces.filter(project => !project.extra)
  return projects.length ? projects : state.catalog.workspaces
}

// Keep explicit project and model choices across catalog refreshes. If an option disappears, leave
// the project unselected or mark the model unavailable so the next submit cannot silently reroute.
function populateProjectTask(projects) {
  const projectSelect = $('project-task-project')
  const options = projects.map(project => [project.id, project.name || project.path || project.id])
  const signature = JSON.stringify(options)
  if (projectSelect.dataset.signature !== signature) {
    const previous = projectSelect.value
    const preferred = projectSelect.dataset.signature === undefined ? state.project : previous
    projectSelect.replaceChildren(new Option('选择项目', ''), ...options.map(([id, label]) => new Option(label, id)))
    projectSelect.value = options.some(([id]) => id === preferred) ? preferred : ''
    projectSelect.dataset.signature = signature
  }
  const modelSelect = $('project-task-model')
  const models = state.models.map(model => [model.key, model.name || model.key])
  const modelSignature = JSON.stringify(models)
  if (modelSelect.dataset.signature !== modelSignature) {
    const previous = modelSelect.value
    const missing = previous && !models.some(([key]) => key === previous)
    const options = [new Option('Alma 默认', ''), ...models.map(([key, label]) => new Option(label, key))]
    if (missing) {
      const unavailable = new Option(`${previous}（不可用）`, previous)
      unavailable.disabled = true
      options.push(unavailable)
    }
    modelSelect.replaceChildren(...options)
    modelSelect.value = previous
    modelSelect.dataset.signature = modelSignature
  }
}

// Alma may answer with or without the provider prefix (`p:m1` vs `m1`). Only one of the two values
// may be qualified for them to name the same model — `p1:m` and `p2:m` are different models even
// though their bare keys match — and the bare key must identify exactly one known model. Otherwise
// the receipt keeps both values instead of claiming a match.
function sameModel(requested, accepted) {
  if (!requested || !accepted) return false
  if (requested === accepted) return true
  const qualified = key => key.includes(':')
  if (qualified(requested) === qualified(accepted)) return false
  const bare = key => {
    const at = key.indexOf(':')
    return at > 0 ? key.slice(at + 1) : key
  }
  if (bare(requested) !== bare(accepted)) return false
  const matches = state.models.filter(model => bare(model.key) === bare(requested))
  return matches.length === 1 && (matches[0].key === requested || matches[0].key === accepted)
}

// What the receipt may claim about the model: a request that Alma answered with no model is never
// dressed up as verified, an answer to the default request is still worth naming, and a
// provider-qualified answer that is not provably the same model is shown beside the request
// rather than folded into it.
function projectTaskModelLine(receipt) {
  if (!receipt.requested) return receipt.accepted ? `Alma 使用 ${modelName(receipt.accepted)}` : ''
  if (!receipt.accepted) return `请求模型 ${modelName(receipt.requested)}；Alma 未回报实际使用的模型`
  if (sameModel(receipt.requested, receipt.accepted)) return `模型 ${modelName(receipt.accepted)}`
  return `请求 ${modelName(receipt.requested)}，Alma 实际使用 ${modelName(receipt.accepted)}`
}

const dispatchStatusLabels = { done: '已完成', failed: '失败', stopped: '已停止', unavailable: '已不可用' }
const dispatchResultKey = result => `${result.kind}:${result.id}:${result.completedAt}`
const unreadDispatchCount = () => state.dispatchResults.filter(result => !state.seenDispatches.has(dispatchResultKey(result))).length
let dispatchResultsRevision = 0

function renderDispatchUnread() {
  const count = unreadDispatchCount()
  const badge = $('dispatch-unread')
  badge.textContent = count || ''
  badge.hidden = !count
  $('open-orchestration').setAttribute('aria-label', count ? `编排，${count} 个新派发结果` : '编排')
}

function acknowledgeDispatches() {
  const keys = state.dispatchResults.map(dispatchResultKey)
  if (!keys.length) return
  // Keep the newest keys only, so the stored list cannot grow without bound.
  const seen = new Set([...state.seenDispatches, ...keys])
  state.seenDispatches = new Set([...seen].slice(-seenLimit))
  renderDispatchUnread()
  void host.storage.set(seenKey, json([...state.seenDispatches])).catch(() => {})
}

// The receipt keeps its own outcome: a result that has aged out of the capped recent list can no
// longer make a finished task read as 已开始.
function applyReceiptResult(results) {
  const receipt = state.orchestrationDialog.projectTask.receipt
  if (!receipt) return
  const result = results.find(item => item.kind === 'project' && item.threadId === receipt.thread.id)
  if (result && JSON.stringify(result) !== JSON.stringify(receipt.result)) receipt.result = result
}

function applyDispatchResults(results) {
  if (!Array.isArray(results) || JSON.stringify(results) === JSON.stringify(state.dispatchResults)) return
  state.dispatchResults = results
  applyReceiptResult(results)
  renderDispatchUnread()
  renderProjectTaskReceipt()
  const list = $('dispatch-results-list')
  const focusedKey = list.contains(document.activeElement) ? focusKeyNow() : ''
  $('dispatch-results').hidden = !results.length
  list.replaceChildren(...results.map(result => {
    const row = make('div', '', 'agent-row dispatch-result-row')
    row.setAttribute('role', 'listitem')
    const body = make('div', '', 'agent-body')
    body.append(make('span', result.title, 'agent-name'))
    const kind = result.kind === 'project' ? '项目任务' : '后台派发'
    const status = [kind, dispatchStatusLabels[result.status], formatMoment(result.completedAt)].filter(Boolean).join(' · ')
    body.append(make('span', status, 'agent-meta dispatch-result-status'))
    if (result.error) body.append(make('span', result.error, 'agent-meta'))
    row.append(body)
    if (result.threadId && result.status !== 'unavailable') {
      const open = button('在 Orca 中查看', 'project-thread-open', () => {
        openOrchestrationThread({ id: result.threadId, title: result.title })
      })
      open.dataset.focusKey = `dispatch-result:${dispatchResultKey(result)}`
      open.setAttribute('aria-label', `在 Orca 中查看：${result.title}`)
      row.append(open)
    }
    return row
  }))
  restoreFocusKey(focusedKey)
  if (focusedKey && !list.contains(document.activeElement)) {
    $(results.length ? 'dispatch-results-heading' : 'orchestration-refresh').focus()
  }
}

async function refreshDispatchResults() {
  const revision = dispatchResultsRevision
  const results = await call('alma.dispatch.results').catch(() => null)
  if (revision === dispatchResultsRevision) applyDispatchResults(results)
}

let projectTaskReceiptSignature = ''
function renderProjectTaskReceipt() {
  const task = state.orchestrationDialog.projectTask
  const box = $('project-task-receipt')
  const rows = []
  if (task.receipt) {
    const receipt = task.receipt
    // The receipt remembers its own outcome, so a row that has aged out of the capped recent list
    // cannot make a finished task read as 已开始 again.
    const result = receipt.result
    rows.push(make('div', `${dispatchStatusLabels[result?.status] || '已开始'}「${receipt.title}」`, 'project-task-receipt-title'))
    if (result?.error) rows.push(make('div', result.error, 'project-task-receipt-meta'))
    const where = projectFor(receipt.workspaceId)?.name || receipt.projectName
    if (where) rows.push(make('div', where, 'project-task-receipt-meta'))
    const modelLine = projectTaskModelLine(receipt)
    if (modelLine) rows.push(make('div', modelLine, 'project-task-receipt-meta'))
    if (result?.status !== 'unavailable') rows.push(projectTaskActions(receipt.thread, false))
  } else if (task.thread && !task.busy) {
    const thread = task.thread
    if (task.phase === 'mismatch') {
      rows.push(make('div', `会话「${thread.title}」已创建，任务未发送`, 'project-task-receipt-title'))
      rows.push(make('div', '它没有落在所选项目里；先打开确认或回 Alma 移动，再开始新任务。', 'project-task-receipt-meta'))
    } else {
      rows.push(make('div', `会话「${thread.title}」已创建，任务发送未确认`, 'project-task-receipt-title'))
      rows.push(make('div', '先打开它确认任务是否已经发出；不会自动重试。', 'project-task-receipt-meta'))
    }
    rows.push(projectTaskActions(thread, true))
  }
  const signature = JSON.stringify([task.receipt?.thread.id ?? task.thread?.id, rows.map(row => row.textContent)])
  if (signature === projectTaskReceiptSignature) return
  projectTaskReceiptSignature = signature
  const focusedKey = focusKeyNow()
  box.hidden = !rows.length
  box.replaceChildren(...rows)
  restoreFocusKey(focusedKey)
}

function projectTaskActions(thread, allowReset) {
  const actions = make('div', '', 'project-task-receipt-actions')
  if (thread) {
    const open = button('在 Orca 中打开', 'project-task-open', () => openOrchestrationThread(thread))
    open.dataset.focusKey = 'project-task-open'
    actions.append(open)
  }
  if (allowReset) actions.append(button('开始新任务', 'project-task-new', startNewProjectTask))
  return actions
}

function renderProjectTask() {
  const task = state.orchestrationDialog.projectTask
  const projects = projectTaskProjects()
  populateProjectTask(projects)
  const busy = task.busy
  const blocked = Boolean(task.thread) || !projects.length
  const submit = $('project-task-submit')
  submit.disabled = busy || blocked
  submit.textContent = busy
    ? (task.phase === 'sending' ? '发送中…' : '创建中…')
    : task.thread ? '先处理已建会话' : task.createUnknown ? '确认再建一次' : '开始项目任务'
  for (const id of ['project-task-text', 'project-task-title', 'project-task-project', 'project-task-model']) $(id).disabled = busy
  $('project-task-error').textContent = task.error
  $('project-task-error').hidden = !task.error
  const hint = document.querySelector('#project-task-form .dispatch-hint')
  hint.textContent = !projects.length
    ? '还没有可用的 Alma 项目，先在 Alma 里新建一个项目'
    : task.thread
      ? (task.phase === 'mismatch'
        ? '会话建在了别的项目，任务没有发送；先打开确认'
        : '会话已创建，发送未确认；先打开确认，不会自动重试')
      : '新建项目会话并立即开始；不受后台派发的每日预算限制'
  renderProjectTaskReceipt()
}

// Both orchestration links use the directory's navigation, including the run controls and transcript.
function openOrchestrationThread(thread) {
  if (!closeOrchestrationDialog()) return
  chooseThread(state.catalog.threads.find(item => item.id === thread.id) || thread)
}

// The explicit way out of an unconfirmed send: the receipt goes, the typed task stays so nothing is
// lost, and the next press may create a genuinely new conversation.
function startNewProjectTask() {
  const task = state.orchestrationDialog.projectTask
  task.thread = null
  task.receipt = null
  task.createUnknown = false
  task.phase = ''
  task.error = ''
  renderProjectTask()
  $('project-task-text').focus()
}

// 项目任务 creates a conversation in the chosen project and sends the task there through the same
// requests the composer uses. It never consults the personal runtime's budget. A create that fails
// is ambiguous (Alma may have made the conversation): the draft stays, the user is told to inspect
// before pressing again, and the button says so. A send that fails keeps its thread and task in the
// form; a second press opens that thread instead of creating another.
async function startProjectTask() {
  const task = state.orchestrationDialog.projectTask
  if (task.busy) return
  if (task.thread) {
    task.error = task.phase === 'mismatch'
      ? '会话建在了别的项目，任务没有发送。先打开它确认或移动；要换一个新任务，点「开始新任务」。'
      : '会话已经创建，发送结果未确认。先打开它确认；要换一个新任务，点「开始新任务」。'
    renderProjectTask()
    return
  }
  const text = $('project-task-text').value.trim()
  const title = $('project-task-title').value.trim()
  const project = $('project-task-project').value
  const model = $('project-task-model').value
  task.error = ''
  if (!projectTaskProjects().some(item => item.id === project)) {
    task.error = '请选择一个可用的项目'
    renderProjectTask()
    $('project-task-project').focus()
    return
  }
  if (model && !state.models.some(item => item.key === model)) {
    task.error = '所选模型已不可用，请重新选择'
    renderProjectTask()
    $('project-task-model').focus()
    return
  }
  if (!text) {
    task.error = '先写下要交给 Alma 的任务'
    renderProjectTask()
    $('project-task-text').focus()
    return
  }
  const prompt = [...text].slice(0, 20000).join('')
  const name = ([...title].slice(0, 80).join('')) || [...text.replace(/\s+/g, ' ')].slice(0, 64).join('')
  // A receipt belongs to the task that produced it. Clearing it here means a failed send below shows
  // the conversation this attempt created, not the previous success still sitting in the box.
  task.receipt = null
  task.busy = true
  task.phase = 'creating'
  renderProjectTask()
  let thread = null
  try {
    thread = await call('alma.thread.create', { title: name, workspaceId: project, ...(model && { model }) })
  } catch (error) {
    task.busy = false
    task.phase = ''
    task.createUnknown = true
    task.error = `创建会话未确认：${errorText(error)}。草稿已保留；先刷新项目或会话列表确认没有多出来的会话，再决定是否重试。`
    renderProjectTask()
    return
  }
  task.createUnknown = false
  // The conversation is real the moment create answers: put it in the directory at once and protect
  // it from a catalog computed just before the creation, exactly as the composer's own send does.
  state.created.add(thread.id)
  addThread(thread)
  task.thread = thread
  if (thread.workspaceId !== project) {
    // Alma put the conversation somewhere other than the project the user picked. Keep the returned
    // reference so it can be opened, but do not send the task into the wrong project on their behalf.
    task.busy = false
    task.phase = 'mismatch'
    task.error = `会话建在了另一个项目（${projectFor(thread.workspaceId)?.name || '未分类'}），没有发送任务。先打开它确认，或回 Alma 移动它；要换一个新任务，点「开始新任务」。`
    renderProjectTask()
    return
  }
  task.phase = 'sending'
  renderProjectTask()
  try {
    const accepted = await call('alma.send', { threadId: thread.id, prompt, projectTaskTitle: thread.title || name, ...(model && { model }) })
    task.busy = false
    task.phase = ''
    task.thread = null
    task.receipt = {
      thread, title: thread.title || name, workspaceId: thread.workspaceId || project,
      projectName: projectFor(thread.workspaceId)?.name || '', requested: model,
      accepted: typeof accepted?.model === 'string' ? accepted.model : '',
      // The outcome is kept on the receipt itself. 最近派发结果 holds only the newest twelve, so a
      // finished task must not fall back to 已开始 once its own row has aged out of that list.
      // Adopt a result that already arrived while the send was in flight, or no later push would
      // change the list again and the receipt would stay on 已开始.
      result: state.dispatchResults.find(item => item.kind === 'project' && item.threadId === thread.id) || null
    }
    task.error = ''
    // The task leaves the form only once Alma took it.
    $('project-task-text').value = ''
    $('project-task-title').value = ''
    renderProjectTask()
  } catch (error) {
    // The conversation exists but the turn is unconfirmed. Keep the thread and the typed task, never
    // retry by itself, and make opening the conversation one click away.
    task.busy = false
    task.phase = ''
    task.error = `会话已创建，但任务发送未确认：${errorText(error)}。先打开它确认；不会自动重试。`
    renderProjectTask()
  }
}

// Drop the steer form and everything typed into it; the caller decides what to render next.
function resetSteer() {
  const dialogState = state.orchestrationDialog
  dialogState.steerId = ''
  dialogState.steerText = ''
  dialogState.steerError = ''
}

// Replacing a row drops focus to <body>; keep the focused control's key across the rebuild.
const focusKeyNow = () => orchestrationDialog.open ? document.activeElement?.dataset?.focusKey || '' : ''
const restoreFocusKey = key => {
  if (!key) return
  const target = document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`)
  if (target && target !== document.activeElement) target.focus()
}

function runRow(run) {
  const dialogState = state.orchestrationDialog
  const item = make('div', '', 'run-item')
  const row = make('div', '', 'run-row')
  row.setAttribute('role', 'listitem')
  const status = make('span', runStatusLabels[run.status] || run.status, 'run-status')
  status.dataset.state = run.status
  const main = button('', 'run-main', () => void openRunThread(run))
  main.disabled = !run.threadId
  main.title = run.threadId ? '在 Alma 中打开这次运行的会话' : ''
  main.dataset.focusKey = `run-open:${run.id}`
  main.setAttribute('aria-label', `${run.title}：在 Alma 中打开这次运行的会话`)
  main.append(make('span', run.title, 'run-title'))
  const meta = [
    runKindLabels[run.kind] || run.kind,
    formatMoment(run.startedAt),
    formatDuration(run),
    run.steps ? `${run.steps} 步` : '',
    run.costUsd > 0 ? formatCost(run.costUsd) : ''
  ].filter(Boolean)
  main.append(make('span', meta.join(' · '), 'run-meta'))
  const detail = runDetail(run)
  if (detail) main.append(make('span', detail, 'run-detail'))
  const actions = make('div', '', 'run-actions')
  if (run.status === 'running' || run.status === 'waiting') {
    // Guidance only goes to a run that is still going; the form opens under this row.
    const steer = button('跟进', 'run-action', () => openSteer(run))
    steer.dataset.focusKey = `run-steer:${run.id}`
    steer.setAttribute('aria-label', `跟进 ${run.title}`)
    steer.setAttribute('aria-expanded', String(dialogState.steerId === run.id))
    steer.disabled = dialogState.steering
    actions.append(steer)
    const confirming = dialogState.confirmStop === run.id
    const stop = button(dialogState.stopping === run.id ? '停止中…' : confirming ? '确认停止' : '停止', 'run-action', () => void requestStopRun(run))
    if (confirming) stop.dataset.confirm = 'true'
    stop.dataset.focusKey = `run-stop:${run.id}`
    stop.setAttribute('aria-label', `停止 ${run.title}`)
    stop.disabled = !!(dialogState.stopping || dialogState.deciding)
    actions.append(stop)
  }
  row.append(status, main, actions)
  item.append(row)
  if (dialogState.steerId === run.id) item.append(steerForm(run))
  return item
}

function steerInput(run) {
  return document.querySelector(`[data-focus-key="${CSS.escape(`run-steer-input:${run.id}`)}"]`)
}

function openSteer(run) {
  const dialogState = state.orchestrationDialog
  if (dialogState.steering) return
  // One form at a time: opening another row's form closes the first and drops its draft.
  if (dialogState.steerId !== run.id) {
    resetSteer()
    dialogState.steerId = run.id
  }
  renderOrchestration()
  steerInput(run)?.focus()
}

function closeSteer(run) {
  if (state.orchestrationDialog.steering) return
  resetSteer()
  renderOrchestration()
  document.querySelector(`[data-focus-key="${CSS.escape(`run-steer:${run.id}`)}"]`)?.focus()
}

function steerForm(run) {
  const dialogState = state.orchestrationDialog
  const form = make('form', '', 'run-steer')
  form.addEventListener('submit', event => { event.preventDefault(); void submitSteer(run) })
  const input = make('input')
  input.type = 'text'
  input.placeholder = '告诉它下一步怎么做'
  input.maxLength = 4000
  input.autocomplete = 'off'
  input.value = dialogState.steerText
  input.dataset.focusKey = `run-steer-input:${run.id}`
  input.setAttribute('aria-label', `跟进 ${run.title}`)
  input.disabled = dialogState.steering
  input.addEventListener('input', () => { dialogState.steerText = input.value })
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      // Escape closes this form, not the whole dialog.
      event.preventDefault()
      event.stopPropagation()
      closeSteer(run)
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void submitSteer(run)
    }
  })
  const send = button(dialogState.steering ? '发送中…' : '发送', 'run-steer-send', () => {})
  send.type = 'submit'
  send.dataset.focusKey = `run-steer-send:${run.id}`
  send.setAttribute('aria-label', `发送跟进给 ${run.title}`)
  send.disabled = dialogState.steering
  const cancel = button('取消', 'run-steer-cancel', () => closeSteer(run))
  cancel.dataset.focusKey = `run-steer-cancel:${run.id}`
  cancel.setAttribute('aria-label', `取消跟进 ${run.title}`)
  cancel.disabled = dialogState.steering
  form.append(input, send, cancel)
  if (dialogState.steerError) form.append(make('span', dialogState.steerError, 'run-steer-error'))
  return form
}

async function submitSteer(run) {
  const dialogState = state.orchestrationDialog
  if (dialogState.steering) return
  const text = (dialogState.steerText || '').trim()
  dialogState.steerError = ''
  if (!text) {
    dialogState.steerError = '先写下要告诉它的内容'
    renderOrchestration()
    steerInput(run)?.focus()
    return
  }
  dialogState.steering = true
  renderOrchestration()
  try {
    const result = await call('alma.personal.steer', { runId: run.id, text })
    if (result?.ok === false) throw new Error('跟进没有发送成功')
    resetSteer()
    showFeedback(`已把跟进发给「${run.title}」`)
  } catch (error) {
    dialogState.steerError = errorText(error)
  } finally {
    dialogState.steering = false
    renderOrchestration()
    // After a success the form is gone, so focus returns to the row's own action.
    if (dialogState.steerError) steerInput(run)?.focus()
    else document.querySelector(`[data-focus-key="${CSS.escape(`run-steer:${run.id}`)}"]`)?.focus()
  }
}

function approvalRow(approval) {
  const dialogState = state.orchestrationDialog
  const busy = dialogState.deciding === approval.id
  const row = make('div', '', 'approval-row')
  row.setAttribute('role', 'listitem')
  const body = make('div', '', 'approval-body')
  body.append(make('span', approval.summary || approval.action || '需要你的允许', 'approval-summary'))
  const meta = [
    approvalCategoryLabels[approval.category] || approval.category,
    approval.action && approval.action !== approval.summary ? approval.action : '',
    formatMoment(approval.createdAt)
  ].filter(Boolean)
  body.append(make('span', meta.join(' · '), 'approval-meta'))
  const actions = make('div', '', 'approval-actions')
  const allow = button(busy ? '…' : '允许', 'run-action approval-allow', () => void decideApproval(approval, true))
  const deny = button('拒绝', 'run-action', () => void decideApproval(approval, false))
  allow.dataset.focusKey = `approval-allow:${approval.id}`
  deny.dataset.focusKey = `approval-deny:${approval.id}`
  allow.setAttribute('aria-label', `允许：${approval.summary || approval.action}`)
  deny.setAttribute('aria-label', `拒绝：${approval.summary || approval.action}`)
  allow.disabled = deny.disabled = !!dialogState.deciding
  actions.append(allow, deny)
  row.append(body, actions)
  return row
}

function routineRunRow(job, run) {
  const row = button('', 'routine-run', () => void openRoutineThread(job, run))
  row.disabled = !run.threadId
  row.title = run.threadId ? '在 Alma 中打开这次运行的会话' : ''
  row.dataset.focusKey = `routine-history-run:${run.id}`
  row.setAttribute('aria-label', `${job.name} 的运行：${run.result || run.error || '没有结果'}`)
  const moment = [formatMoment(run.startedAt), formatDuration(run)].filter(Boolean).join(' · ') || '时间未知'
  row.append(make('span', moment, 'routine-run-time'))
  row.append(make('span', run.result || run.error || '没有结果', 'routine-run-result'))
  return row
}

function routineHistory(job) {
  const entry = state.orchestrationDialog.routineHistory[job.id]
  const box = make('div', '', 'routine-history')
  box.setAttribute('role', 'list')
  if (!entry || entry.loading) {
    box.append(make('div', '正在读取历史…', 'nav-empty'))
  } else if (entry.error) {
    box.append(make('div', entry.error, 'routine-error'))
  } else if (!entry.runs.length) {
    box.append(make('div', '还没有运行记录。', 'nav-empty'))
  } else {
    box.append(...entry.runs.map(run => routineRunRow(job, run)))
  }
  return box
}

function routineRow(job) {
  const dialogState = state.orchestrationDialog
  const item = make('div', '', 'routine-item')
  const row = make('div', '', 'routine-row')
  row.setAttribute('role', 'listitem')
  const status = make('span', job.enabled ? '启用' : '停用', 'routine-status')
  status.dataset.state = job.enabled ? 'on' : 'off'
  const main = make('div', '', 'routine-main')
  main.append(make('span', job.name, 'routine-name'))
  const schedule = [job.schedule || job.scheduleType]
  if (job.nextRunAt) schedule.push(`下次 ${formatMoment(job.nextRunAt)}`)
  main.append(make('span', schedule.filter(Boolean).join(' · '), 'routine-meta'))
  if (job.lastResult) main.append(make('span', job.lastResult, 'routine-detail'))
  const actions = make('div', '', 'routine-actions')
  const confirming = dialogState.routineConfirm === job.id
  const removing = dialogState.routineRemove === job.id
  const busy = !!dialogState.routineBusy || dialogState.routineSaving
  const history = button('历史', 'run-action', () => void toggleRoutineHistory(job))
  const start = button(confirming ? '确认运行' : '运行', 'run-action', () => void requestRunRoutine(job))
  if (confirming) start.dataset.confirm = 'true'
  const edit = button('编辑', 'run-action routine-edit', () => openRoutineForm(job))
  const remove = button(removing ? '确认删除' : '删除', removing ? 'run-action routine-delete confirm' : 'run-action routine-delete', () => void requestRemoveRoutine(job))
  if (removing) remove.dataset.confirm = 'true'
  const toggle = button(job.enabled ? '停用' : '启用', 'run-action', () => void toggleRoutine(job))
  history.dataset.focusKey = `routine-history:${job.id}`
  start.dataset.focusKey = `routine-run:${job.id}`
  edit.dataset.focusKey = `routine-edit:${job.id}`
  remove.dataset.focusKey = `routine-delete:${job.id}`
  toggle.dataset.focusKey = `routine-toggle:${job.id}`
  history.setAttribute('aria-label', `查看 ${job.name} 的运行历史`)
  start.setAttribute('aria-label', `立即运行 ${job.name}`)
  edit.setAttribute('aria-label', `编辑 ${job.name}`)
  remove.setAttribute('aria-label', removing ? `确认删除 ${job.name}` : `删除 ${job.name}`)
  toggle.setAttribute('aria-label', `${job.enabled ? '停用' : '启用'} ${job.name}`)
  for (const action of [history, start, edit, remove, toggle]) action.disabled = busy
  actions.append(history, start, edit, remove, toggle)
  row.append(status, main, actions)
  item.append(row)
  // A delete waits for a second click and says what it costs; the warning replaces the history.
  if (removing) item.append(make('div', '删除后不再运行，也无法恢复。再点一次「确认删除」才会真的删除。', 'routine-error'))
  // The edit form and the history share the row: opening one closes the other.
  if (dialogState.routineEditing?.id === job.id) item.append(routineForm())
  else if (dialogState.routineHistory[job.id]?.open) item.append(routineHistory(job))
  return item
}

// The schedule hint follows the chosen type, so the expression's shape is on screen before a save.
const routineScheduleHints = {
  cron: 'cron 写法：分 时 日 月 周，例如 0 9 * * *（每天 9:00）或 30 9,13,17 * * *。',
  every: '间隔写法：数字加 s/m/h/d，例如 15m、2h、1d。',
  at: '相对时间或具体时间：30m、2h，或 2026-12-02T09:00:00+08:00。'
}
// What a new form starts with for each type.
const routineFormDefaults = { cron: '0 9 * * *', every: '15m', at: '30m' }

// The form draws from `routineEditing`, not from the job: every keystroke writes back there, so a
// failed save redraws exactly what was typed. `id` empty means a new routine.
function routineForm() {
  const dialogState = state.orchestrationDialog
  const editing = dialogState.routineEditing
  const isMain = !!editing.main
  const update = patch => Object.assign(editing, patch)
  const form = make('form', '', 'routine-form-box')
  const name = make('input', '', 'routine-form-name')
  name.type = 'text'
  name.maxLength = 120
  name.placeholder = '例程名称'
  name.setAttribute('aria-label', '例程名称')
  name.value = editing.name
  name.disabled = dialogState.routineSaving
  name.dataset.focusKey = 'routine-form-name'
  name.oninput = () => update({ name: name.value })
  const prompt = make('textarea', '', 'routine-form-prompt')
  prompt.rows = 3
  prompt.maxLength = 8000
  prompt.placeholder = isMain ? '由 Alma 管理，不能在这里修改' : '每次运行时交给 Alma 的提示词'
  prompt.setAttribute('aria-label', '例程提示词')
  prompt.value = editing.prompt
  // A main-mode routine's payload is Alma's own; its prompt is shown but never written from here.
  prompt.readOnly = isMain
  prompt.disabled = dialogState.routineSaving
  prompt.dataset.focusKey = 'routine-form-prompt'
  prompt.oninput = () => update({ prompt: prompt.value })
  const type = make('select', '', 'routine-form-type')
  type.setAttribute('aria-label', '例程类型')
  for (const [value, label] of [['cron', '按 cron 时间'], ['every', '固定间隔'], ['at', '指定时间']]) {
    const option = make('option', label)
    option.value = value
    type.append(option)
  }
  type.value = editing.scheduleType
  type.disabled = dialogState.routineSaving
  type.dataset.focusKey = 'routine-form-type'
  const schedule = make('input', '', 'routine-form-schedule')
  schedule.type = 'text'
  schedule.maxLength = 120
  schedule.setAttribute('aria-label', '例程时间')
  schedule.value = editing.schedule
  schedule.disabled = dialogState.routineSaving
  schedule.dataset.focusKey = 'routine-form-schedule'
  schedule.oninput = () => update({ schedule: schedule.value })
  const hint = make('p', routineScheduleHints[type.value], 'project-hint')
  type.onchange = () => {
    // Only an untouched or example schedule follows the type; a real expression is left alone.
    const next = { scheduleType: type.value }
    if (!schedule.value.trim() || Object.values(routineFormDefaults).includes(schedule.value.trim())) {
      schedule.value = routineFormDefaults[type.value]
      next.schedule = schedule.value
    }
    update(next)
    hint.textContent = routineScheduleHints[type.value]
  }
  const enabled = make('input')
  enabled.type = 'checkbox'
  enabled.id = 'routine-form-enabled'
  enabled.checked = editing.enabled
  enabled.disabled = dialogState.routineSaving
  enabled.dataset.focusKey = 'routine-form-enabled'
  enabled.onchange = () => update({ enabled: enabled.checked })
  const check = make('label', '', 'routine-form-check')
  check.append(enabled, make('span', '保存后启用'))
  const mainHint = make('p', '这个例程由 Alma 自己管理（主会话例程），提示词只能在那里修改。', 'project-hint')
  mainHint.hidden = !isMain
  const error = make('div', dialogState.routineFormError, 'dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = !dialogState.routineFormError
  const actions = make('div', '', 'herdr-form-actions')
  const cancel = button('取消', '', () => closeRoutineForm())
  cancel.disabled = dialogState.routineSaving
  const submit = button(dialogState.routineSaving ? '保存中…' : '保存', 'routine-form-submit', () => void saveRoutine())
  submit.type = 'button'
  submit.disabled = dialogState.routineSaving
  actions.append(cancel, submit)
  form.append(name, prompt, type, schedule, hint, check, mainHint, error, actions)
  form.onsubmit = event => { event.preventDefault(); void saveRoutine() }
  return form
}

// Opening the form prefills everything the job shows, so an edit starts from Alma's own values.
function openRoutineForm(job = null) {
  const dialogState = state.orchestrationDialog
  if (dialogState.routineSaving || dialogState.routineBusy) return
  // Pressing 新建例程 while its form is open returns to it rather than wiping the draft.
  if (!job && dialogState.routineEditing && !dialogState.routineEditing.id) {
    document.querySelector('#routines-list .routine-form-name')?.focus()
    return
  }
  const scheduleType = job?.scheduleType || 'cron'
  dialogState.routineEditing = {
    id: job?.id || '',
    main: job?.executionMode === 'main',
    name: job?.name || '',
    prompt: job?.prompt || '',
    scheduleType: routineScheduleHints[scheduleType] ? scheduleType : 'cron',
    schedule: job?.schedule || routineFormDefaults[scheduleType] || routineFormDefaults.cron,
    enabled: job ? job.enabled : true
  }
  dialogState.routineFormError = ''
  dialogState.routineRemove = ''
  // One inline form at a time: an open history closes with it.
  if (job) delete dialogState.routineHistory[job.id]
  renderRoutines()
  document.querySelector('#routines-list .routine-form-name')?.focus()
}

function closeRoutineForm() {
  const dialogState = state.orchestrationDialog
  if (dialogState.routineSaving) return
  dialogState.routineEditing = null
  dialogState.routineFormError = ''
  renderRoutines()
}

// A new routine is always an isolated agent run; an edit sends only the fields that changed. A failed
// save keeps the form and everything in it, so nothing typed is lost.
async function saveRoutine() {
  const dialogState = state.orchestrationDialog
  const editing = dialogState.routineEditing
  if (!editing || dialogState.routineSaving) return
  const name = editing.name.trim()
  const prompt = editing.prompt.trim()
  const schedule = editing.schedule.trim()
  dialogState.routineFormError = ''
  const invalid = !name ? '例程名称不能为空'
    : !editing.main && !prompt ? '例程提示词不能为空'
    : !schedule ? '例程时间不能为空'
    : ''
  if (invalid) {
    dialogState.routineFormError = invalid
    renderRoutines()
    return
  }
  const job = editing.id ? dialogState.routines?.jobs.find(item => item.id === editing.id) : null
  dialogState.routineSaving = true
  renderRoutines()
  try {
    if (!editing.id) {
      const created = await call('alma.routine.create', {
        name, scheduleType: editing.scheduleType, schedule, prompt, enabled: editing.enabled
      })
      showFeedback(`已新建例程「${created.name}」`)
    } else {
      // Compare against the job as it stands: an untouched field never leaves the panel.
      const patch = {}
      if (job) {
        if (name !== job.name) patch.name = name
        if (editing.scheduleType !== job.scheduleType) patch.scheduleType = editing.scheduleType
        if (schedule !== job.schedule) patch.schedule = schedule
        if (editing.enabled !== job.enabled) patch.enabled = editing.enabled
        // A main-mode prompt is read-only, so it is never compared, let alone sent.
        if (!editing.main && prompt !== (job.prompt || '').trim()) patch.prompt = prompt
      }
      if (!job || !Object.keys(patch).length) {
        dialogState.routineFormError = job ? '没有要保存的更改' : '这个例程已经不在列表里了，请刷新后再试'
        dialogState.routineSaving = false
        renderRoutines()
        return
      }
      const updated = await call('alma.routine.update', { id: editing.id, ...patch })
      showFeedback(`已保存例程「${updated.name}」`)
    }
    dialogState.routineEditing = null
    await loadRoutines({ quiet: true })
  } catch (error) {
    // Keep the form and what was typed so a failed save loses nothing.
    dialogState.routineFormError = `${editing.id ? '保存例程失败' : '新建例程失败'}：${errorText(error)}`
  } finally {
    dialogState.routineSaving = false
    renderRoutines()
  }
}

// Deleting takes two clicks, like starting a routine: the first arms the row, the second removes it.
async function requestRemoveRoutine(job) {
  const dialogState = state.orchestrationDialog
  if (dialogState.routineBusy || dialogState.routineSaving) return
  if (dialogState.routineRemove !== job.id) {
    dialogState.routineRemove = job.id
    dialogState.routineConfirm = ''
    if (dialogState.routineEditing?.id === job.id) dialogState.routineEditing = null
    renderRoutines()
    return
  }
  dialogState.routineRemove = ''
  dialogState.routineBusy = job.id
  dialogState.routineError = ''
  renderRoutines()
  try {
    await call('alma.routine.delete', { id: job.id })
    if (dialogState.routines) {
      dialogState.routines = { jobs: dialogState.routines.jobs.filter(item => item.id !== job.id) }
    }
    delete dialogState.routineHistory[job.id]
    showFeedback(`已删除例程「${job.name}」`)
    await loadRoutines({ quiet: true })
  } catch (error) {
    dialogState.routineError = errorText(error)
  } finally {
    dialogState.routineBusy = ''
    renderRoutines()
  }
}

function renderRoutines() {
  const dialogState = state.orchestrationDialog
  const focusedKey = focusKeyNow()
  const data = dialogState.routines
  $('routines-heading').textContent = data ? `例行 · ${data.jobs.length}` : '例行'
  const newButton = $('routine-new')
  newButton.disabled = !!dialogState.routineSaving || !!dialogState.routineBusy
  newButton.textContent = dialogState.routineEditing && !dialogState.routineEditing.id ? '填写中…' : '新建例程'
  const children = []
  // A new routine's form sits above the list; an edit's form sits inside its own row.
  if (dialogState.routineEditing && !dialogState.routineEditing.id) children.push(routineForm())
  if (dialogState.routineError) children.push(make('div', dialogState.routineError, 'routine-error'))
  if (!data) {
    if (!dialogState.routineError) children.push(make('div', dialogState.routineLoading ? '正在读取…' : '', 'nav-empty'))
  } else if (!data.jobs.length) {
    children.push(make('div', '还没有例行任务。用「新建例程」添加一个。', 'nav-empty'))
  } else {
    children.push(...data.jobs.map(routineRow))
  }
  $('routines-list').replaceChildren(...children)
  renderOverview(dialogState.data, dialogState)
  restoreFocusKey(focusedKey)
}

// Alma's board columns, in Alma's own order, and the labels its card chats carry. A board is drawn
// read-only: a row opens its cards, and nothing here writes to Alma.
const boardColumns = [['todo', '待办'], ['doing', '进行'], ['review', '评审'], ['done', '完成']]
const boardStatusLabels = { working: '工作中', blocked: '等待你', done: '完成', unknown: '状态未知', gone: '会话已关闭' }

function boardCard(card, board) {
  const dialogState = state.orchestrationDialog
  const busy = dialogState.boardCardBusy === card.id
  const node = make('div', '', 'board-card')
  node.append(make('div', card.title, 'board-card-title'))
  const meta = make('div', '', 'board-card-meta')
  if (card.agent) meta.append(make('span', card.agent, 'board-card-agent'))
  if (card.chat) {
    const status = make('span', boardStatusLabels[card.chat.status] || card.chat.status || '状态未知', 'board-card-status')
    status.dataset.state = card.chat.status
    meta.append(status)
  } else {
    meta.append(make('span', '无会话', 'board-card-status'))
  }
  if (card.needsYou) meta.append(make('span', '需要你', 'board-needs'))
  // The chat behind a card opens in the same read-only screen dialog the 终端会话 list uses; its
  // composer there can hand that chat the next task.
  if (card.chat) {
    const view = button('查看', 'board-card-view', () => openHerdrScreen({ paneId: card.chat.paneId, tab: card.title, agent: card.chat.agent }))
    view.setAttribute('aria-label', `查看 ${card.title} 的终端屏幕`)
    meta.append(view)
  }
  node.append(meta)
  if (card.body) node.append(make('div', card.body, 'board-card-body'))
  if (card.error) node.append(make('div', card.error, 'board-card-error'))
  const actions = make('div', '', 'board-card-actions')
  const move = make('select', '', 'board-card-move')
  move.setAttribute('aria-label', `移动 ${card.title}`)
  for (const [key, label] of boardColumns) {
    const option = make('option', label)
    option.value = key
    move.append(option)
  }
  move.value = card.column
  move.disabled = !!dialogState.boardCardBusy
  move.onchange = () => void moveBoardCard(card, board, move.value)
  actions.append(move)
  // Running a card starts or continues its chat, which spends that agent's quota; only a card that
  // is still to do or in progress offers it, and it takes two clicks.
  if (card.column === 'todo' || card.column === 'doing') {
    const confirming = dialogState.boardCardConfirm === card.id
    const run = button(confirming ? '确认运行' : '运行', 'board-card-run', () => void requestRunBoardCard(card, board))
    run.disabled = !!dialogState.boardCardBusy
    if (confirming) run.classList.add('confirm')
    run.setAttribute('aria-label', confirming ? `确认运行 ${card.title}` : `运行 ${card.title}`)
    actions.append(run)
  }
  // Sending hands the card's chat more work and puts the card back in progress; with no live chat
  // Alma appends the text to the card and starts it, which spends that agent's quota.
  if (dialogState.boardSend !== card.id) {
    const send = button('发送', 'board-card-send', () => {
      resetBoardEdit()
      dialogState.boardSend = card.id
      dialogState.boardSendText = ''
      dialogState.boardSendError = ''
      renderBoards()
    })
    send.disabled = !!dialogState.boardCardBusy
    send.setAttribute('aria-label', `给 ${card.title} 发送更多工作`)
    actions.append(send)
  }
  // 编辑 opens an inline form for the card's title and body. Only one edit form is open at a time,
  // and opening it drops the send form so the card never shows two inline forms at once.
  if (dialogState.boardEdit !== card.id) {
    const edit = button('编辑', 'board-card-edit', () => openBoardEdit(card))
    edit.disabled = !!dialogState.boardCardBusy
    edit.setAttribute('aria-label', `编辑 ${card.title}`)
    actions.append(edit)
  }
  // Deleting removes the card from its board; Alma keeps its chat open. It takes two clicks.
  const removing = dialogState.boardCardRemove === card.id
  const remove = button(removing ? '确认删除' : '删除', 'board-card-remove', () => void requestRemoveBoardCard(card, board))
  remove.disabled = !!dialogState.boardCardBusy
  if (removing) remove.classList.add('confirm')
  remove.setAttribute('aria-label', removing ? `确认删除 ${card.title}` : `删除 ${card.title}`)
  actions.append(remove)
  node.append(actions)
  if (dialogState.boardSend === card.id) node.append(boardSendBox(card, board))
  if (dialogState.boardEdit === card.id) node.append(boardEditBox(card, board))
  if (busy) node.classList.add('busy')
  return node
}

async function moveBoardCard(card, board, column) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardCardBusy || column === card.column) return
  dialogState.boardCardBusy = card.id
  dialogState.boardError = ''
  renderBoards()
  try {
    const moved = await call('alma.board.move', { cardId: card.id, column })
    const cards = dialogState.boardCards[board.id]
    if (cards) dialogState.boardCards[board.id] = cards.map(item => (item.id === moved.id ? moved : item))
    showFeedback(`已把「${moved.title}」移到${boardColumns.find(([key]) => key === moved.column)?.[1] || moved.column}`)
    void loadBoards({ quiet: true })
  } catch (error) {
    dialogState.boardError = `移动卡片失败：${errorText(error)}`
  } finally {
    dialogState.boardCardBusy = ''
    renderBoards()
  }
}

async function requestRunBoardCard(card, board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardCardBusy) return
  // Two clicks: the first arms the card for a few seconds, the second asks Alma to start it.
  if (dialogState.boardCardConfirm !== card.id) {
    dialogState.boardCardConfirm = card.id
    renderBoards()
    clearTimeout(boardConfirmTimer)
    boardConfirmTimer = setTimeout(() => {
      if (state.orchestrationDialog.boardCardConfirm !== card.id) return
      state.orchestrationDialog.boardCardConfirm = ''
      renderBoards()
    }, 5000)
    return
  }
  clearTimeout(boardConfirmTimer)
  dialogState.boardCardConfirm = ''
  dialogState.boardCardBusy = card.id
  dialogState.boardError = ''
  renderBoards()
  try {
    const result = await call('alma.board.run', { cardId: card.id })
    const cards = dialogState.boardCards[board.id]
    if (cards) dialogState.boardCards[board.id] = cards.map(item => (item.id === result.card.id ? result.card : item))
    if (result.error) dialogState.boardError = `运行卡片失败：${result.error}`
    else showFeedback(`已开始运行「${result.card.title}」`)
    void loadBoards({ quiet: true })
  } catch (error) {
    dialogState.boardError = `运行卡片失败：${errorText(error)}`
  } finally {
    dialogState.boardCardBusy = ''
    renderBoards()
  }
}

function boardCardsBox(board) {
  const dialogState = state.orchestrationDialog
  const box = make('div', '', 'board-cards')
  const cards = dialogState.boardCards[board.id]
  if (!cards) {
    box.append(make('div', dialogState.boardBusy === board.id ? '正在读取卡片…' : '', 'nav-empty'))
    return box
  }
  for (const [key, label] of boardColumns) {
    const column = make('div', '', 'board-column')
    column.dataset.column = key
    const inColumn = cards.filter(card => card.column === key)
    column.append(make('div', `${label} · ${inColumn.length}`, 'board-column-head'))
    for (const card of inColumn) column.append(boardCard(card, board))
    box.append(column)
  }
  box.append(boardAddBox(board))
  return box
}

// Adding a card is the only board create the panel offers, and it always lands in To do, so it
// never starts an agent.
function boardAddBox(board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardAdd !== board.id) {
    const open = button('＋ 加卡片', 'board-add-open', () => {
      dialogState.boardAdd = board.id
      dialogState.boardAddError = ''
      renderBoards()
    })
    open.setAttribute('aria-label', `给 ${board.name} 加一张卡片`)
    return open
  }
  const form = make('form', '', 'board-add-form')
  const title = make('input', '', 'board-add-title')
  title.type = 'text'
  title.maxLength = 200
  title.placeholder = '卡片标题'
  title.setAttribute('aria-label', '卡片标题')
  title.value = dialogState.boardAddTitle
  title.oninput = () => { dialogState.boardAddTitle = title.value }
  const body = make('textarea', '', 'board-add-body')
  body.rows = 2
  body.maxLength = 20000
  body.placeholder = '补充说明（可选）'
  body.setAttribute('aria-label', '卡片内容')
  body.value = dialogState.boardAddBody
  body.oninput = () => { dialogState.boardAddBody = body.value }
  const error = make('div', dialogState.boardAddError, 'dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = !dialogState.boardAddError
  const actions = make('div', '', 'herdr-form-actions')
  const cancel = button('取消', '', () => {
    dialogState.boardAdd = ''
    dialogState.boardAddError = ''
    dialogState.boardAddTitle = ''
    dialogState.boardAddBody = ''
    renderBoards()
  })
  const submit = button(dialogState.boardAddBusy ? '添加中…' : '添加', 'board-add-submit', () => void addBoardCard(board))
  submit.type = 'button'
  submit.disabled = dialogState.boardAddBusy
  actions.append(cancel, submit)
  form.append(title, body, error, actions)
  form.onsubmit = event => { event.preventDefault(); void addBoardCard(board) }
  return form
}

async function addBoardCard(board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardAddBusy) return
  const title = dialogState.boardAddTitle.trim()
  const body = dialogState.boardAddBody.trim()
  dialogState.boardAddError = ''
  if (!title) {
    dialogState.boardAddError = '先写下卡片标题'
    renderBoards()
    return
  }
  dialogState.boardAddBusy = true
  renderBoards()
  try {
    const card = await call('alma.board.add', { boardId: board.id, title, ...(body && { body }) })
    const cards = dialogState.boardCards[board.id] || []
    dialogState.boardCards[board.id] = [...cards, card]
    dialogState.boardAdd = ''
    dialogState.boardAddTitle = ''
    dialogState.boardAddBody = ''
    showFeedback(`已添加「${card.title}」`)
    void loadBoards({ quiet: true })
  } catch (error) {
    dialogState.boardAddError = `添加卡片失败：${errorText(error)}`
  } finally {
    dialogState.boardAddBusy = false
    renderBoards()
  }
}

// Sending more work is a card write with two possible outcomes: a live chat gets the text and the
// card returns to In progress, while a gone chat makes Alma append the text to the card and start it
// again. The form says so before anything is sent.
function boardSendBox(card, board) {
  const dialogState = state.orchestrationDialog
  const form = make('form', '', 'board-send-form')
  const text = make('textarea', '', 'board-send-text')
  text.rows = 2
  text.maxLength = 20000
  text.placeholder = '要把什么交给这张卡片'
  text.setAttribute('aria-label', `交给 ${card.title} 的工作`)
  text.value = dialogState.boardSendText
  text.oninput = () => { dialogState.boardSendText = text.value }
  const error = make('div', dialogState.boardSendError, 'dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = !dialogState.boardSendError
  const hint = make('p', '发送会把内容交给卡片自己的会话，卡片回到进行；没有可用的会话时 Alma 会把内容加到卡片上并重新启动，消耗该 agent 的额度。', 'project-hint')
  const actions = make('div', '', 'herdr-form-actions')
  const cancel = button('取消', '', () => {
    dialogState.boardSend = ''
    dialogState.boardSendText = ''
    dialogState.boardSendError = ''
    renderBoards()
  })
  const submit = button(dialogState.boardSendBusy ? '发送中…' : '发送', 'board-send-submit', () => void sendBoardCard(card, board))
  submit.type = 'button'
  submit.disabled = dialogState.boardSendBusy
  actions.append(cancel, submit)
  form.append(text, error, hint, actions)
  form.onsubmit = event => { event.preventDefault(); void sendBoardCard(card, board) }
  return form
}

async function sendBoardCard(card, board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardSendBusy || dialogState.boardCardBusy) return
  const work = dialogState.boardSendText.trim()
  dialogState.boardSendError = ''
  if (!work) {
    dialogState.boardSendError = '先写下要发送的内容'
    renderBoards()
    return
  }
  dialogState.boardSendBusy = true
  dialogState.boardCardBusy = card.id
  renderBoards()
  try {
    const result = await call('alma.board.send', { cardId: card.id, text: work })
    const cards = dialogState.boardCards[board.id]
    if (cards) dialogState.boardCards[board.id] = cards.map(item => (item.id === result.card.id ? result.card : item))
    if (result.error) {
      // Alma still answers with the card; keep the form open so the text is not lost.
      dialogState.boardSendError = `发送失败：${result.error}`
    } else {
      dialogState.boardSend = ''
      dialogState.boardSendText = ''
      showFeedback(`已把这件事交给「${result.card.title}」`)
    }
    void loadBoards({ quiet: true })
  } catch (error) {
    dialogState.boardSendError = `发送失败：${errorText(error)}`
  } finally {
    dialogState.boardSendBusy = false
    dialogState.boardCardBusy = ''
    renderBoards()
  }
}

// Editing is a card write of its own: only the title and body are shown, prefilled from the card,
// and only the fields the person actually changed are sent. It never offers a column or an agent,
// because those are separate writes that can start the card.
function resetBoardEdit() {
  const dialogState = state.orchestrationDialog
  dialogState.boardEdit = ''
  dialogState.boardEditTitle = ''
  dialogState.boardEditBody = ''
  dialogState.boardEditError = ''
  dialogState.boardEditBusy = false
}

function openBoardEdit(card) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardCardBusy) return
  resetBoardEdit()
  dialogState.boardEdit = card.id
  dialogState.boardEditTitle = card.title
  dialogState.boardEditBody = card.body || ''
  // One inline form at a time: the send form and its draft close. An armed delete is disarmed too.
  dialogState.boardSend = ''
  dialogState.boardSendText = ''
  dialogState.boardSendError = ''
  dialogState.boardCardRemove = ''
  renderBoards()
}

function boardEditBox(card, board) {
  const dialogState = state.orchestrationDialog
  const form = make('form', '', 'board-edit-form')
  const title = make('input', '', 'board-edit-title')
  title.type = 'text'
  title.maxLength = 200
  title.placeholder = '卡片标题'
  title.setAttribute('aria-label', '编辑卡片标题')
  title.value = dialogState.boardEditTitle
  title.disabled = dialogState.boardEditBusy
  title.oninput = () => { dialogState.boardEditTitle = title.value }
  const body = make('textarea', '', 'board-edit-body')
  body.rows = 3
  body.maxLength = 20000
  body.placeholder = '卡片内容（可以清空）'
  body.setAttribute('aria-label', '编辑卡片内容')
  body.value = dialogState.boardEditBody
  body.disabled = dialogState.boardEditBusy
  body.oninput = () => { dialogState.boardEditBody = body.value }
  const error = make('div', dialogState.boardEditError, 'dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = !dialogState.boardEditError
  const actions = make('div', '', 'herdr-form-actions')
  const cancel = button('取消', 'board-edit-cancel', () => {
    resetBoardEdit()
    renderBoards()
  })
  cancel.disabled = dialogState.boardEditBusy
  const submit = button(dialogState.boardEditBusy ? '保存中…' : '保存', 'board-edit-submit', () => void saveBoardCardEdit(card, board))
  submit.type = 'button'
  submit.disabled = dialogState.boardEditBusy
  actions.append(cancel, submit)
  form.append(title, body, error, actions)
  form.onsubmit = event => { event.preventDefault(); void saveBoardCardEdit(card, board) }
  return form
}

async function saveBoardCardEdit(card, board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardEditBusy) return
  const title = dialogState.boardEditTitle.trim()
  const body = dialogState.boardEditBody.trim()
  dialogState.boardEditError = ''
  if (!title) {
    dialogState.boardEditError = '先写下卡片标题'
    renderBoards()
    return
  }
  // Compare against the card as it stands, so an untouched field never leaves the panel.
  const patch = {}
  if (title !== card.title) patch.title = title
  if (body !== (card.body || '').trim()) patch.body = body
  if (patch.title === undefined && patch.body === undefined) {
    dialogState.boardEditError = '没有要保存的更改'
    renderBoards()
    return
  }
  dialogState.boardEditBusy = true
  dialogState.boardCardBusy = card.id
  renderBoards()
  try {
    const updated = await call('alma.board.edit', { cardId: card.id, ...patch })
    const cards = dialogState.boardCards[board.id]
    if (cards) dialogState.boardCards[board.id] = cards.map(item => (item.id === updated.id ? updated : item))
    resetBoardEdit()
    showFeedback(`已保存「${updated.title}」`)
    void loadBoards({ quiet: true })
  } catch (error) {
    // Keep the form and what was typed so a failed save loses nothing.
    dialogState.boardEditError = `保存卡片失败：${errorText(error)}`
  } finally {
    dialogState.boardEditBusy = false
    dialogState.boardCardBusy = ''
    renderBoards()
  }
}

// Deleting a card takes two clicks, like starting it: the first arms the card for five seconds and
// the second removes it. The card's chat is Alma's to close, so deleting never touches herdr.
async function requestRemoveBoardCard(card, board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardCardBusy) return
  if (dialogState.boardCardRemove !== card.id) {
    dialogState.boardCardRemove = card.id
    renderBoards()
    clearTimeout(boardRemoveTimer)
    boardRemoveTimer = setTimeout(() => {
      if (state.orchestrationDialog.boardCardRemove !== card.id) return
      state.orchestrationDialog.boardCardRemove = ''
      renderBoards()
    }, 5000)
    return
  }
  clearTimeout(boardRemoveTimer)
  dialogState.boardCardRemove = ''
  dialogState.boardCardBusy = card.id
  dialogState.boardError = ''
  renderBoards()
  try {
    await call('alma.board.remove', { cardId: card.id })
    const cards = dialogState.boardCards[board.id]
    if (cards) dialogState.boardCards[board.id] = cards.filter(item => item.id !== card.id)
    if (dialogState.boardSend === card.id) dialogState.boardSend = ''
    if (dialogState.boardEdit === card.id) resetBoardEdit()
    showFeedback(`已删除「${card.title}」`)
    void loadBoards({ quiet: true })
  } catch (error) {
    dialogState.boardError = `删除卡片失败：${errorText(error)}`
  } finally {
    dialogState.boardCardBusy = ''
    renderBoards()
  }
}

// Opening or closing the dialog drops every board draft, arm and error. The writes themselves are
// keyed by board id, so nothing here can carry a pending rename or delete onto another board.
function resetBoardWrites() {
  const dialogState = state.orchestrationDialog
  // This bump is what retires every request started under the old dialog: their catch/finally must
  // not clear a draft, flip a busy flag or show an error in the form drawn after this reset.
  boardWritesEpoch += 1
  clearTimeout(boardDeleteTimer)
  dialogState.boardCreateOpen = false
  dialogState.boardCreateName = ''
  dialogState.boardCreateProject = ''
  dialogState.boardCreatePath = ''
  dialogState.boardCreateError = ''
  dialogState.boardCreateBusy = false
  dialogState.boardRename = ''
  dialogState.boardRenameName = ''
  dialogState.boardRenameError = ''
  dialogState.boardRenameBusy = false
  dialogState.boardDelete = ''
  dialogState.boardDeleteError = ''
  dialogState.boardDeleteBusy = false
}

function resetBoardCreate() {
  const dialogState = state.orchestrationDialog
  dialogState.boardCreateOpen = false
  dialogState.boardCreateName = ''
  dialogState.boardCreateProject = ''
  dialogState.boardCreatePath = ''
  dialogState.boardCreateError = ''
  dialogState.boardCreateBusy = false
}

// A new board is tied to the project that was current when its form opened. `workspace` on an Alma
// board is a herdr workspace, not an Alma project, so the panel sends the project's folder as `cwd`
// instead; Alma opens or reuses a herdr workspace there when a card starts. The worker creates the
// board with parallel 0, so nothing starts until the person runs a card.
function boardCreateBox() {
  const dialogState = state.orchestrationDialog
  const project = currentProject()
  if (!dialogState.boardCreateOpen) {
    const box = make('div', '', 'board-create')
    const open = button('＋ 新建看板', 'board-create-open', () => openBoardCreate())
    open.dataset.focusKey = 'board-create-name'
    open.disabled = !project
    open.setAttribute('aria-label', project ? `在项目 ${project.name} 中新建看板` : '新建看板（先选择一个项目）')
    box.append(open)
    box.append(project
      ? make('div', `新看板在「${project.name}」的目录里运行：${project.path}`, 'project-hint board-target')
      : make('div', '先选择一个项目；新看板会在那个项目的目录里运行。', 'project-hint'))
    return box
  }
  const form = make('form', '', 'board-create-form')
  const input = make('input', '', 'board-create-name')
  input.type = 'text'
  input.maxLength = 200
  input.placeholder = '看板名称'
  input.setAttribute('aria-label', '新看板名称')
  input.value = dialogState.boardCreateName
  input.disabled = dialogState.boardCreateBusy
  input.dataset.focusKey = 'board-create-name'
  input.oninput = () => { dialogState.boardCreateName = input.value }
  const target = dialogState.boardCreatePath
    ? `运行目录：${dialogState.boardCreatePath}`
    : '没有记录运行目录；这个看板只能在 Alma 里设置工作区或目录后才能运行卡片。'
  const error = make('div', dialogState.boardCreateError, 'dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = !dialogState.boardCreateError
  const hint = make('div', '新看板不会自动运行待办卡片；添加卡片后按「运行」再启动。', 'project-hint')
  const actions = make('div', '', 'herdr-form-actions')
  const cancel = button('取消', 'board-create-cancel', () => {
    resetBoardCreate()
    renderBoards()
  })
  cancel.disabled = dialogState.boardCreateBusy
  const submit = button(dialogState.boardCreateBusy ? '创建中…' : '创建', 'board-create-submit', () => void createBoard())
  submit.type = 'button'
  submit.disabled = dialogState.boardCreateBusy
  actions.append(cancel, submit)
  form.append(input, make('div', target, 'project-hint'), error, hint, actions)
  form.onsubmit = event => { event.preventDefault(); void createBoard() }
  return form
}

function openBoardCreate() {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardCreateBusy) return
  const project = currentProject()
  if (!project) {
    dialogState.boardError = '先选择一个项目，新看板会在它的目录里运行'
    renderBoards()
    return
  }
  dialogState.boardCreateOpen = true
  dialogState.boardCreateName = ''
  dialogState.boardCreateProject = project.id
  dialogState.boardCreatePath = project.path || ''
  dialogState.boardCreateError = ''
  renderBoards()
}

async function createBoard() {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardCreateBusy) return
  const name = dialogState.boardCreateName.trim()
  const project = state.catalog.workspaces.find(item => item.id === dialogState.boardCreateProject)
  dialogState.boardCreateError = ''
  if (!name) {
    dialogState.boardCreateError = '先写下看板名称'
    renderBoards()
    return
  }
  // The form was opened for one project, and this panel must still be on it. Checking only the
  // captured project's folder is not enough: with two projects in the catalog, A's row still has
  // its old path after the person switches to B, and the board would land in A.
  if (!project || (project.path || '') !== dialogState.boardCreatePath || currentProject()?.id !== dialogState.boardCreateProject) {
    dialogState.boardCreateError = '项目已切换，请重新打开新建看板'
    renderBoards()
    return
  }
  dialogState.boardCreateBusy = true
  const epoch = boardWritesEpoch
  renderBoards()
  try {
    const board = await call('alma.board.create', { name, ...(dialogState.boardCreatePath && { cwd: dialogState.boardCreatePath }) })
    // The dialog was reopened while Alma was answering: refresh the list, but the reopen already
    // dropped this draft and whatever is typed now belongs to a newer form.
    if (epoch !== boardWritesEpoch) {
      void loadBoards({ quiet: true })
      return
    }
    resetBoardCreate()
    showFeedback(`已创建看板「${board.name}」`)
    void loadBoards({ quiet: true })
  } catch (error) {
    if (epoch !== boardWritesEpoch) return
    // Keep the form and the typed name; only a save Alma accepted clears them.
    dialogState.boardCreateError = `创建看板失败：${errorText(error)}`
  } finally {
    if (epoch === boardWritesEpoch) {
      dialogState.boardCreateBusy = false
      renderBoards()
    }
  }
}

function openBoardRename(board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardRenameBusy || dialogState.boardDeleteBusy || dialogState.boardCardBusy) return
  dialogState.boardRename = board.id
  dialogState.boardRenameName = board.name
  dialogState.boardRenameError = ''
  dialogState.boardDelete = ''
  dialogState.boardDeleteError = ''
  clearTimeout(boardDeleteTimer)
  renderBoards()
}

function boardRenameBox(board) {
  const dialogState = state.orchestrationDialog
  const form = make('form', '', 'board-rename-form')
  const input = make('input', '', 'board-rename-name')
  input.type = 'text'
  input.maxLength = 200
  input.placeholder = '看板名称'
  input.setAttribute('aria-label', `重命名看板 ${board.name}`)
  input.value = dialogState.boardRenameName
  input.disabled = dialogState.boardRenameBusy
  input.dataset.focusKey = `board-rename-name:${board.id}`
  input.oninput = () => { dialogState.boardRenameName = input.value }
  // Alma re-runs its auto-start after any board save. A name-only PATCH therefore can start To-do
  // cards on a board that runs them automatically, and that spends agent quota.
  const hint = make('div', board.parallel > 0
    ? `这个看板并发为 ${board.parallel}：Alma 保存看板时会重新调度待办卡片，改名可能立刻启动它们（消耗 agent 额度）。`
    : '这个看板并发为 0，改名不会自动启动卡片。', 'project-hint')
  const error = make('div', dialogState.boardRenameError, 'dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = !dialogState.boardRenameError
  const actions = make('div', '', 'herdr-form-actions')
  const cancel = button('取消', 'board-rename-cancel', () => {
    dialogState.boardRename = ''
    dialogState.boardRenameName = ''
    dialogState.boardRenameError = ''
    renderBoards()
  })
  cancel.disabled = dialogState.boardRenameBusy
  const submit = button(dialogState.boardRenameBusy ? '保存中…' : '保存', 'board-rename-submit', () => void saveBoardRename(board))
  submit.type = 'button'
  submit.disabled = dialogState.boardRenameBusy
  actions.append(cancel, submit)
  form.append(input, hint, error, actions)
  form.onsubmit = event => { event.preventDefault(); void saveBoardRename(board) }
  return form
}

async function saveBoardRename(board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardRenameBusy) return
  const name = dialogState.boardRenameName.trim()
  dialogState.boardRenameError = ''
  if (!name) {
    dialogState.boardRenameError = '先写下看板名称'
    renderBoards()
    return
  }
  // Saving the same name would still be a PATCH, and Alma's auto-start runs after every save. A
  // no-op rename must not be able to launch cards.
  if (name === board.name) {
    dialogState.boardRenameError = '名称没有变化'
    renderBoards()
    return
  }
  const boardId = board.id
  dialogState.boardRenameBusy = true
  dialogState.boardCardBusy = boardId
  const epoch = boardWritesEpoch
  renderBoards()
  try {
    const updated = await call('alma.board.rename', { boardId, name })
    // A reopen during the request already dropped this form; refreshing the list is all that is
    // still useful, and the new form keeps its own board and draft.
    if (epoch !== boardWritesEpoch) {
      void loadBoards({ quiet: true })
      return
    }
    if (updated.id !== boardId) throw new Error('Alma 返回了另一块看板')
    if (dialogState.boards) dialogState.boards = { boards: dialogState.boards.boards.map(item => (item.id === updated.id ? updated : item)) }
    dialogState.boardRename = ''
    dialogState.boardRenameName = ''
    dialogState.boardRenameError = ''
    showFeedback(`已把看板改名为「${updated.name}」`)
    void loadBoards({ quiet: true })
  } catch (error) {
    if (epoch !== boardWritesEpoch) return
    // Only this board's form shows the reason; a panel that moved on must not open another's form.
    if (dialogState.boardRename === boardId) dialogState.boardRenameError = `改名失败：${errorText(error)}`
  } finally {
    if (epoch === boardWritesEpoch) {
      dialogState.boardRenameBusy = false
      dialogState.boardCardBusy = ''
      renderBoards()
    }
  }
}

function boardDeleteBox(board) {
  const dialogState = state.orchestrationDialog
  const counts = board.counts || { todo: 0, doing: 0, review: 0, done: 0 }
  const total = counts.todo + counts.doing + counts.review + counts.done
  const box = make('div', '', 'board-delete-confirm')
  box.setAttribute('role', 'alert')
  box.append(make('div',
    `删除看板「${board.name}」会同时删除它的 ${total} 张卡片和看板附件（含缩略图）；运行中的聊天不会被关闭，会继续运行。此操作不能撤销。`,
    'board-delete-text'))
  if (total) {
    box.append(make('div', `待办 ${counts.todo} · 进行 ${counts.doing} · 评审 ${counts.review} · 完成 ${counts.done}`, 'project-hint'))
  }
  const error = make('div', dialogState.boardDeleteError, 'dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = !dialogState.boardDeleteError
  const actions = make('div', '', 'herdr-form-actions')
  const cancel = button('取消', 'board-delete-cancel', () => {
    clearTimeout(boardDeleteTimer)
    dialogState.boardDelete = ''
    dialogState.boardDeleteError = ''
    renderBoards()
  })
  cancel.disabled = dialogState.boardDeleteBusy
  const submit = button(dialogState.boardDeleteBusy ? '删除中…' : `确认删除「${board.name}」`, 'board-delete-submit', () => void deleteBoard(board))
  submit.type = 'button'
  submit.disabled = dialogState.boardDeleteBusy
  actions.append(cancel, submit)
  box.append(error, actions)
  return box
}

// A board delete takes two clicks, like a card's: the first only arms it and draws what it affects;
// the second deletes. Only one board can be armed, so switching rows cannot delete the wrong one.
function requestRemoveBoard(board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardDeleteBusy || dialogState.boardCardBusy) return
  if (dialogState.boardDelete !== board.id) {
    dialogState.boardDelete = board.id
    dialogState.boardDeleteError = ''
    dialogState.boardRename = ''
    dialogState.boardRenameName = ''
    dialogState.boardRenameError = ''
    renderBoards()
    clearTimeout(boardDeleteTimer)
    boardDeleteTimer = setTimeout(() => {
      if (state.orchestrationDialog.boardDelete !== board.id) return
      state.orchestrationDialog.boardDelete = ''
      state.orchestrationDialog.boardDeleteError = ''
      renderBoards()
    }, 6000)
    return
  }
  void deleteBoard(board)
}

async function deleteBoard(board) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardDeleteBusy) return
  const boardId = board.id
  clearTimeout(boardDeleteTimer)
  dialogState.boardDeleteBusy = true
  dialogState.boardDeleteError = ''
  const epoch = boardWritesEpoch
  renderBoards()
  try {
    await call('alma.board.delete', { boardId })
    // A reopen during the request already reset this arm; only the list refresh is still useful.
    if (epoch !== boardWritesEpoch) {
      void loadBoards({ quiet: true })
      return
    }
    if (dialogState.boards) dialogState.boards = { boards: dialogState.boards.boards.filter(item => item.id !== boardId) }
    delete dialogState.boardCards[boardId]
    delete dialogState.boardOpen[boardId]
    if (dialogState.boardRename === boardId) {
      dialogState.boardRename = ''
      dialogState.boardRenameName = ''
      dialogState.boardRenameError = ''
    }
    dialogState.boardDelete = ''
    dialogState.boardDeleteError = ''
    showFeedback(`已删除看板「${board.name}」`)
    void loadBoards({ quiet: true })
  } catch (error) {
    if (epoch !== boardWritesEpoch) return
    dialogState.boardDeleteError = `删除看板失败：${errorText(error)}`
  } finally {
    if (epoch === boardWritesEpoch) {
      dialogState.boardDeleteBusy = false
      renderBoards()
    }
  }
}

function boardRow(board) {
  const dialogState = state.orchestrationDialog
  const open = !!dialogState.boardOpen[board.id]
  const item = make('div', '', 'board-item')
  item.setAttribute('role', 'listitem')
  const row = button('', 'board-row', () => void toggleBoardCards(board.id))
  row.dataset.focusKey = `board-open:${board.id}`
  row.setAttribute('aria-expanded', open ? 'true' : 'false')
  row.setAttribute('aria-label', `${open ? '收起' : '展开'}看板 ${board.name}`)
  const main = make('div', '', 'board-main')
  const name = make('span', board.name, 'board-name')
  main.append(name)
  if (board.parallel > 0) main.append(make('span', `并发 ${board.parallel}`, 'board-parallel'))
  const counts = make('div', '', 'board-counts')
  for (const [key, label] of boardColumns) {
    const chip = make('span', `${label} ${board.counts[key] || 0}`, 'board-count')
    chip.dataset.kind = key
    counts.append(chip)
  }
  if (board.counts.needsYou > 0) counts.append(make('span', `需要你 ${board.counts.needsYou}`, 'board-needs'))
  row.append(main, counts)
  const actions = make('div', '', 'board-actions')
  const rename = button('改名', 'board-rename-open', () => openBoardRename(board))
  rename.dataset.focusKey = `board-rename-open:${board.id}`
  rename.disabled = !!dialogState.boardRenameBusy || !!dialogState.boardDeleteBusy || !!dialogState.boardCardBusy
  rename.setAttribute('aria-label', `重命名看板 ${board.name}`)
  const armed = dialogState.boardDelete === board.id
  const remove = button(armed ? '确认删除' : '删除', 'board-delete-open', () => void requestRemoveBoard(board))
  if (armed) remove.classList.add('confirm')
  remove.disabled = !!dialogState.boardDeleteBusy || !!dialogState.boardCardBusy
  remove.setAttribute('aria-label', armed ? `确认删除看板 ${board.name}` : `删除看板 ${board.name}`)
  actions.append(rename, remove)
  const head = make('div', '', 'board-head')
  head.append(row, actions)
  item.dataset.boardId = board.id
  item.append(head)
  if (dialogState.boardRename === board.id) item.append(boardRenameBox(board))
  if (armed) item.append(boardDeleteBox(board))
  if (open) item.append(boardCardsBox(board))
  return item
}

function renderBoards() {
  const dialogState = state.orchestrationDialog
  const focusedKey = focusKeyNow()
  const data = dialogState.boards
  $('boards-heading').textContent = data ? `看板 · ${data.boards.length}` : '看板'
  $('boards-error').textContent = dialogState.boardError
  $('boards-error').hidden = !dialogState.boardError
  const create = $('boards-create')
  if (create) create.replaceChildren(boardCreateBox())
  const children = []
  if (!data) {
    children.push(make('div', dialogState.boardLoading ? '正在读取…' : '', 'nav-empty'))
  } else if (!data.boards.length) {
    children.push(make('div', 'Alma 里还没有看板。用上面的「新建看板」创建一个。', 'nav-empty'))
  } else {
    children.push(...data.boards.map(boardRow))
  }
  $('boards-list').replaceChildren(...children)
  renderOverview(dialogState.data, dialogState)
  restoreFocusKey(focusedKey)
}

// Boards change slowly: read them on open and on refresh, never by the four-second run poll.
async function loadBoards({ quiet = false } = {}) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardLoading) return
  dialogState.boardLoading = true
  if (!quiet) {
    dialogState.boardError = ''
    renderBoards()
  }
  try {
    dialogState.boards = await call('alma.boards')
    // A board renamed or deleted elsewhere must not leave this panel's form armed at a stale id.
    const ids = new Set(dialogState.boards.boards.map(board => board.id))
    if (dialogState.boardRename && !ids.has(dialogState.boardRename)) {
      clearTimeout(boardDeleteTimer)
      dialogState.boardRename = ''
      dialogState.boardRenameName = ''
      dialogState.boardRenameError = ''
      dialogState.boardRenameBusy = false
    }
    if (dialogState.boardDelete && !ids.has(dialogState.boardDelete)) {
      clearTimeout(boardDeleteTimer)
      dialogState.boardDelete = ''
      dialogState.boardDeleteError = ''
      dialogState.boardDeleteBusy = false
    }
    dialogState.boardError = ''
  } catch (error) {
    dialogState.boardError = `读取看板失败：${errorText(error)}`
  } finally {
    dialogState.boardLoading = false
    renderBoards()
  }
}

// One click opens a board: the first load asks Alma for its cards, later clicks reuse the cache. A
// second click on an open board collapses it without another request.
async function toggleBoardCards(id) {
  const dialogState = state.orchestrationDialog
  if (dialogState.boardOpen[id]) {
    dialogState.boardOpen[id] = false
    renderBoards()
    return
  }
  if (dialogState.boardCards[id]) {
    dialogState.boardOpen[id] = true
    renderBoards()
    return
  }
  if (dialogState.boardBusy) return
  const revision = orchestrationRevision
  dialogState.boardBusy = id
  dialogState.boardError = ''
  renderBoards()
  try {
    const cards = await call('alma.board.cards', { boardId: id })
    // A write elsewhere in the dialog may have raced this read; its answer would be stale.
    if (revision !== orchestrationRevision) return
    dialogState.boardCards[id] = cards
    dialogState.boardOpen[id] = true
  } catch (error) {
    if (revision === orchestrationRevision) dialogState.boardError = `读取看板卡片失败：${errorText(error)}`
  } finally {
    if (dialogState.boardBusy === id) dialogState.boardBusy = ''
    // Always redraw: a stale read still has to drop its "正在读取卡片…" placeholder.
    renderBoards()
  }
}

// Herdr runs Alma's swarms and board cards. The roster and a swarm's detail are reads; the one
// write here is posting a message to that swarm's board as the person, which takes two clicks.
function swarmCountChips(counts) {
  const chips = make('div', '', 'swarm-counts')
  const add = (value, label, kind) => {
    if (!value) return
    const chip = make('span', `${label} ${value}`, 'swarm-count')
    if (kind) chip.dataset.kind = kind
    chips.append(chip)
  }
  add(counts.members, '成员')
  add(counts.working, '工作中', 'working')
  add(counts.waiting, '等待', 'waiting')
  add(counts.blocked, '受阻', 'blocked')
  add(counts.done, '完成', 'done')
  return chips
}

// Each expanded swarm draws its cached read: members first, then the newest board messages. The
// cache is keyed by swarm id, so a slow answer for one swarm can never land in another row.
function swarmMemberRow(member) {
  const row = make('div', '', 'swarm-member')
  row.setAttribute('role', 'listitem')
  const head = make('div', '', 'swarm-member-head')
  head.append(make('span', member.name, 'swarm-member-name'))
  if (member.role) head.append(make('span', member.role, 'swarm-member-role'))
  const status = make('span', herdrStatusLabels[member.state] || member.state || '状态未知', 'swarm-member-state')
  status.dataset.state = member.state || 'unknown'
  head.append(status)
  if (member.unread) head.append(make('span', `未读 ${member.unread}`, 'swarm-member-unread'))
  row.append(head)
  const meta = make('div', '', 'swarm-member-meta')
  if (member.agent || member.model) meta.append(make('span', [member.agent, member.model].filter(Boolean).join(' · '), 'swarm-member-agent'))
  if (member.activity) meta.append(make('span', member.activity, 'swarm-member-activity'))
  if (meta.childNodes.length) row.append(meta)
  if (member.brief) row.append(make('div', member.brief, 'swarm-member-brief'))
  return row
}

function swarmPostRow(post) {
  const row = make('div', '', 'swarm-post')
  row.setAttribute('role', 'listitem')
  const head = make('div', '', 'swarm-post-head')
  head.append(make('span', `@${post.agent}`, 'swarm-post-agent'))
  if (post.time) head.append(make('span', formatMoment(post.time), 'swarm-post-time'))
  if (post.channel) head.append(make('span', `#${post.channel}`, 'swarm-post-channel'))
  if (post.to) head.append(make('span', `→ ${post.to}`, 'swarm-post-to'))
  row.append(head, make('div', post.text, 'swarm-post-text'))
  return row
}

// `#ops`, `#Ops` and `ops` name the same channel; the worker drops the `#` too, so the preview and
// the request carry the same normalized name.
function swarmChannelText(value) {
  return String(value || '').trim().replace(/^#+/, '').trim()
}

// Posting as the person is the one swarm write. The first click only arms it and previews exactly
// what will be sent; the second click sends. Draft, channel, error and the in-flight flag live in
// the dialog state keyed by swarm id, so a detail refresh redraws the form without losing them.
function swarmPostForm(detail) {
  const dialogState = state.orchestrationDialog
  const id = detail.id
  const draft = dialogState.swarmPostDrafts[id] || ''
  const channel = dialogState.swarmPostChannels[id] || ''
  const error = dialogState.swarmPostErrors[id] || ''
  const busy = !!dialogState.swarmPostBusy[id]
  const armed = !!dialogState.swarmPostConfirm[id]
  const form = make('form', '', 'swarm-post-form')
  form.setAttribute('aria-label', `在蜂群 ${detail.title} 发言`)
  const text = make('textarea', '', 'swarm-post-input')
  text.rows = 3
  text.maxLength = 4000
  text.placeholder = '输入要发到蜂群看板的内容'
  text.value = draft
  text.disabled = busy
  text.dataset.focusKey = `swarm-post-text:${id}`
  text.setAttribute('aria-label', `发到蜂群 ${detail.title} 的内容`)
  const channelInput = make('input', '', 'swarm-post-channel-input')
  channelInput.type = 'text'
  channelInput.maxLength = 64
  channelInput.placeholder = '频道（可选，如 ops）'
  channelInput.value = channel
  channelInput.disabled = busy
  channelInput.dataset.focusKey = `swarm-post-channel:${id}`
  channelInput.setAttribute('aria-label', `发到蜂群 ${detail.title} 的频道`)
  const errorLine = make('div', error, 'dialog-error')
  errorLine.setAttribute('role', 'alert')
  errorLine.hidden = !error
  // A board message is visible to every member, an @name wakes that member, and the write cannot
  // be undone. The form says all three before anything leaves the panel.
  const hint = make('p', '消息会写入蜂群看板，所有成员都能看到；@成员名 会唤醒该成员。发言不能撤销。', 'project-hint')
  const preview = make('div', '', 'swarm-post-preview')
  preview.hidden = !armed
  if (armed) {
    const where = swarmChannelText(channel)
    preview.append(
      make('div', where ? `确认发言到 #${where}：` : '确认发言到蜂群看板：', 'swarm-post-preview-label'),
      make('div', draft.trim(), 'swarm-post-preview-text')
    )
  }
  const actions = make('div', '', 'herdr-form-actions')
  const submit = button(busy ? '发送中…' : armed ? '确认发言' : '发言', 'swarm-post-submit', () => void requestSwarmPost(detail))
  submit.type = 'button'
  submit.disabled = busy
  submit.dataset.focusKey = `swarm-post-submit:${id}`
  if (armed) submit.classList.add('confirm')
  actions.append(submit)
  // Editing the text or channel after the first click drops the arm, so the second click always
  // confirms what is on screen at that moment rather than an older preview.
  const disarm = () => {
    if (!dialogState.swarmPostConfirm[id]) return
    dialogState.swarmPostConfirm[id] = false
    preview.hidden = true
    submit.textContent = '发言'
    submit.classList.remove('confirm')
  }
  text.oninput = () => { dialogState.swarmPostDrafts[id] = text.value; disarm() }
  channelInput.oninput = () => { dialogState.swarmPostChannels[id] = channelInput.value; disarm() }
  form.append(make('div', '在蜂群发言', 'swarm-post-title'), text, channelInput, errorLine, hint, preview, actions)
  form.onsubmit = event => { event.preventDefault(); void requestSwarmPost(detail) }
  return form
}

// The first click checks the draft and arms the confirmation; a second click sends. Nothing here
// touches the roster: only `alma.swarm.post` is ever requested.
function requestSwarmPost(detail) {
  const dialogState = state.orchestrationDialog
  const id = detail.id
  if (dialogState.swarmPostBusy[id]) return
  const text = (dialogState.swarmPostDrafts[id] || '').trim()
  const rawChannel = (dialogState.swarmPostChannels[id] || '').trim()
  const channel = swarmChannelText(rawChannel)
  dialogState.swarmPostErrors[id] = ''
  if (!text) {
    dialogState.swarmPostErrors[id] = '先写下要发言的内容'
    dialogState.swarmPostConfirm[id] = false
    renderSwarms()
    return
  }
  if (!channel && rawChannel) {
    dialogState.swarmPostErrors[id] = '频道格式无效'
    dialogState.swarmPostConfirm[id] = false
    renderSwarms()
    return
  }
  if (channel.length > 64) {
    dialogState.swarmPostErrors[id] = '频道太长了'
    dialogState.swarmPostConfirm[id] = false
    renderSwarms()
    return
  }
  if (!dialogState.swarmPostConfirm[id]) {
    dialogState.swarmPostConfirm[id] = true
    renderSwarms()
    return
  }
  void sendSwarmPost(detail)
}

async function sendSwarmPost(detail) {
  const dialogState = state.orchestrationDialog
  const id = detail.id
  if (dialogState.swarmPostBusy[id] || !dialogState.swarmPostConfirm[id]) return
  const text = (dialogState.swarmPostDrafts[id] || '').trim()
  const channel = swarmChannelText(dialogState.swarmPostChannels[id])
  dialogState.swarmPostBusy[id] = true
  dialogState.swarmPostErrors[id] = ''
  dialogState.swarmPostConfirm[id] = false
  renderSwarms()
  try {
    const input = { swarmId: id, text }
    if (channel) input.channel = channel
    const result = await call('alma.swarm.post', input)
    const current = dialogState.swarmDetails[id]
    const post = result?.post
    // Append Alma's own row so the board shows the message without another read; the 50-message
    // window stays. A later **刷新** replaces the cached detail with Alma's full answer.
    if (current && post) {
      current.posts = [...current.posts, post].slice(-50)
      current.total = Math.max(current.total + 1, current.posts.length)
    }
    // The draft leaves only after Alma stored the message; a failure keeps it.
    dialogState.swarmPostDrafts[id] = ''
    dialogState.swarmPostChannels[id] = ''
    showFeedback('已把发言发到蜂群看板')
  } catch (error) {
    dialogState.swarmPostErrors[id] = `发言失败：${errorText(error)}`
  } finally {
    dialogState.swarmPostBusy[id] = false
    renderSwarms()
  }
}

function swarmDetailBody(detail) {
  const body = make('div', '', 'swarm-detail-body')
  if (detail.total > detail.posts.length) body.append(make('div', `最近 ${detail.posts.length} 条消息，共 ${detail.total} 条`, 'swarm-detail-note'))
  const members = make('div', '', 'swarm-members')
  members.setAttribute('role', 'list')
  members.append(...(detail.members.length ? detail.members.map(swarmMemberRow) : [make('div', '这个蜂群还没有成员。', 'nav-empty')]))
  body.append(members)
  const posts = make('div', '', 'swarm-posts')
  posts.setAttribute('role', 'list')
  posts.append(...(detail.posts.length ? detail.posts.map(swarmPostRow) : [make('div', '这个蜂群还没有看板消息。', 'nav-empty')]))
  body.append(posts)
  body.append(swarmPostForm(detail))
  return body
}

function swarmDetailBox(swarm) {
  const dialogState = state.orchestrationDialog
  const detail = dialogState.swarmDetails[swarm.id]
  const error = dialogState.swarmDetailErrors[swarm.id] || ''
  const loading = !!dialogState.swarmDetailLoading[swarm.id]
  const box = make('div', '', 'swarm-detail')
  const head = make('div', '', 'swarm-detail-head')
  head.append(make('span', '成员与看板消息', 'swarm-detail-title'))
  const refresh = button('刷新', 'swarm-detail-refresh', () => void loadSwarmDetail(swarm.id))
  refresh.dataset.focusKey = `swarm-refresh:${swarm.id}`
  refresh.setAttribute('aria-label', `刷新蜂群 ${swarm.title} 的详情`)
  refresh.disabled = loading
  head.append(refresh)
  box.append(head)
  if (loading && detail === undefined) {
    box.append(make('div', '正在读取蜂群详情…', 'nav-empty'))
  } else {
    // A failed refresh keeps whatever was read before and puts the error above it, so the failure
    // is visible without discarding the last good members and messages.
    if (error) {
      const line = make('div', '', 'dialog-error')
      line.setAttribute('role', 'alert')
      line.append(make('span', error), button('重试', 'swarm-detail-retry', () => void loadSwarmDetail(swarm.id)))
      box.append(line)
    }
    if (detail === null) box.append(make('div', '这个蜂群已经不存在了。', 'nav-empty'))
    else if (detail) box.append(swarmDetailBody(detail))
    else if (!error) box.append(make('div', '正在读取蜂群详情…', 'nav-empty'))
  }
  return box
}

function swarmRow(swarm) {
  const dialogState = state.orchestrationDialog
  const open = !!dialogState.swarmOpen[swarm.id]
  const item = make('div', '', 'swarm-item')
  item.setAttribute('role', 'listitem')
  const row = button('', 'swarm-row', () => void toggleSwarm(swarm.id))
  row.dataset.focusKey = `swarm-open:${swarm.id}`
  row.setAttribute('aria-expanded', open ? 'true' : 'false')
  row.setAttribute('aria-label', `${open ? '收起' : '展开'}蜂群 ${swarm.title} 的成员和看板消息`)
  const main = make('div', '', 'swarm-main')
  main.append(make('span', swarm.title, 'swarm-title'))
  if (swarm.done) main.append(make('span', '已结束', 'swarm-done'))
  row.append(main, swarmCountChips(swarm.counts))
  if (swarm.updatedAt) row.append(make('div', `更新：${formatMoment(swarm.updatedAt)}`, 'swarm-meta'))
  item.append(row)
  if (open) item.append(swarmDetailBox(swarm))
  return item
}

function renderSwarms() {
  const dialogState = state.orchestrationDialog
  const focusedKey = focusKeyNow()
  const data = dialogState.swarms
  $('swarms-heading').textContent = data ? `蜂群 · ${data.swarms.length}` : '蜂群'
  const status = $('herdr-status')
  if (!data) {
    status.replaceChildren(dialogState.swarmLoading ? make('span', '正在读取 Herdr…', 'herdr-badge') : make('span', '', 'herdr-badge'))
  } else {
    const online = make('span', data.online ? 'Herdr 在线' : 'Herdr 离线', 'herdr-badge')
    online.dataset.state = data.online ? 'online' : 'offline'
    status.replaceChildren(online)
    if (data.agents.length) status.append(make('span', `可启动：${data.agents.join('、')}`, 'herdr-agents'))
  }
  $('swarms-error').textContent = dialogState.swarmError
  $('swarms-error').hidden = !dialogState.swarmError
  const children = []
  if (!data) children.push(make('div', dialogState.swarmLoading ? '' : '', 'nav-empty'))
  else if (!data.swarms.length) children.push(make('div', '还没有蜂群。在 Alma 的 herdr 会话里创建后会显示。', 'nav-empty'))
  else children.push(...data.swarms.map(swarmRow))
  $('swarms-list').replaceChildren(...children)
  renderOverview(dialogState.data, dialogState)
  restoreFocusKey(focusedKey)
}

// One click opens a row and asks for its detail the first time; later clicks reuse that read until
// **刷新**. A second click collapses it. The row is a read-only list item: it never writes.
async function toggleSwarm(id) {
  const dialogState = state.orchestrationDialog
  if (dialogState.swarmOpen[id]) {
    dialogState.swarmOpen[id] = false
    renderSwarms()
    return
  }
  dialogState.swarmOpen[id] = true
  renderSwarms()
  if (!(id in dialogState.swarmDetails)) await loadSwarmDetail(id)
}

// The detail is read only for the row that is open, keyed by its id. A failed read stays visible
// with a retry; a `swarm:null` answer is an empty state, not an error.
async function loadSwarmDetail(id) {
  const dialogState = state.orchestrationDialog
  if (!id || dialogState.swarmDetailLoading[id]) return
  dialogState.swarmDetailLoading[id] = true
  delete dialogState.swarmDetailErrors[id]
  renderSwarms()
  try {
    const result = await call('alma.swarm.detail', { swarmId: id })
    dialogState.swarmDetails[id] = result?.swarm || null
  } catch (error) {
    dialogState.swarmDetailErrors[id] = `读取蜂群详情失败：${errorText(error)}`
  } finally {
    delete dialogState.swarmDetailLoading[id]
    renderSwarms()
  }
}

// Swarms change with their members' turns; the dialog's four-second poll already covers the runs, so
// the roster is read on open and on refresh to keep the request count small. A refresh also re-reads
// each expanded row's detail, so the members and board messages do not lag the counts.
async function loadSwarms() {
  const dialogState = state.orchestrationDialog
  if (dialogState.swarmLoading) return
  dialogState.swarmLoading = true
  dialogState.swarmError = ''
  renderSwarms()
  try {
    dialogState.swarms = await call('alma.swarms')
  } catch (error) {
    dialogState.swarmError = `读取蜂群失败：${errorText(error)}`
  } finally {
    dialogState.swarmLoading = false
    renderSwarms()
    // The empty terminal list says "Herdr 离线" when the roster knows it, so redraw it too.
    renderHerdr()
  }
  if (!dialogState.swarms) return
  const listed = new Set(dialogState.swarms.swarms.map(swarm => swarm.id))
  for (const id of Object.keys(dialogState.swarmOpen)) {
    if (dialogState.swarmOpen[id] && listed.has(id)) await loadSwarmDetail(id)
  }
}

// Herdr's workspaces hold the chats a person can hand work to. Read-only like the roster: the panel
// draws the panes Alma already runs, and a workspace collapses with its chats cached.
const herdrStatusLabels = {
  idle: '空闲', done: '完成', working: '工作中', waiting: '等待', blocked: '等待你',
  starting: '启动中', stopped: '已停止', error: '出错', unknown: '状态未知'
}
const folderName = path => path.split(/[\\/]/).filter(Boolean).at(-1) || path

function herdrChatRow(chat) {
  const row = make('div', '', 'herdr-chat')
  const main = make('div', '', 'herdr-chat-main')
  main.append(make('span', chat.tab, 'herdr-chat-tab'))
  const meta = make('div', '', 'herdr-chat-meta')
  meta.append(make('span', chat.paneId, 'herdr-chat-pane'))
  meta.append(make('span', chat.agent || '无 agent', 'herdr-chat-agent'))
  const status = make('span', herdrStatusLabels[chat.status] || chat.status, 'herdr-chat-status')
  status.dataset.state = chat.status
  meta.append(status)
  if (chat.followed) meta.append(make('span', '跟随中', 'herdr-chat-follow'))
  const view = button('查看', 'herdr-chat-view', () => openHerdrScreen(chat))
  view.setAttribute('aria-label', `查看 ${chat.tab} 的终端屏幕`)
  meta.append(view)
  main.append(meta)
  row.append(main)
  if (chat.cwd) row.title = chat.cwd
  return row
}

function herdrWorkspaceRow(workspace) {
  const dialogState = state.orchestrationDialog
  const open = dialogState.herdrOpen[workspace.id] === true
  const item = make('div', '', 'herdr-workspace')
  item.setAttribute('role', 'listitem')
  const row = make('button', '', 'herdr-workspace-row')
  row.type = 'button'
  row.setAttribute('aria-expanded', String(open))
  row.append(make('span', workspace.label, 'herdr-workspace-name'))
  const free = workspace.chats.filter(chat => chat.status === 'idle' || chat.status === 'done').length
  row.append(make('span', `${workspace.chats.length} 个会话 · ${free} 空闲`, 'herdr-workspace-count'))
  if (workspace.folder) row.append(make('span', folderName(workspace.folder), 'herdr-workspace-folder'))
  row.title = workspace.folder || workspace.label
  row.onclick = () => {
    dialogState.herdrOpen[workspace.id] = !open
    renderHerdr()
  }
  item.append(row)
  if (open) {
    const list = make('div', '', 'herdr-chats')
    list.append(...(workspace.chats.length ? workspace.chats.map(herdrChatRow) : [make('div', '这个工作区还没有会话', 'nav-empty')]))
    item.append(list)
  }
  return item
}

function renderHerdr() {
  const dialogState = state.orchestrationDialog
  const data = dialogState.herdr
  $('herdr-heading').textContent = data ? `终端会话 · ${data.workspaces.length}` : '终端会话'
  $('herdr-workspaces-error').textContent = dialogState.herdrError
  $('herdr-workspaces-error').hidden = !dialogState.herdrError
  const children = []
  if (!data) {
    children.push(make('div', dialogState.herdrLoading ? '正在读取 Herdr…' : '', 'nav-empty'))
  } else if (!data.workspaces.length) {
    const offline = dialogState.swarms?.online === false
    children.push(make('div', offline ? 'Herdr 离线，暂无终端会话' : '还没有终端会话。在 Alma 里打开一个 herdr 终端后会显示。', 'nav-empty'))
  } else {
    children.push(...data.workspaces.map(herdrWorkspaceRow))
  }
  $('herdr-workspaces').replaceChildren(...children)
  $('herdr-new').disabled = !data || data.workspaces.length === 0
  renderHerdrSleeping()
  renderOverview(dialogState.data, dialogState)
}

async function loadHerdr() {
  const dialogState = state.orchestrationDialog
  if (herdrLoadPromise) return herdrLoadPromise
  dialogState.herdrLoading = true
  dialogState.herdrError = ''
  renderHerdr()
  herdrLoadPromise = (async () => {
    try {
      dialogState.herdr = await call('alma.herdr.workspaces')
    } catch (error) {
      dialogState.herdrError = `读取终端会话失败：${errorText(error)}`
    } finally {
      dialogState.herdrLoading = false
      renderHerdr()
    }
    return dialogState.herdr
  })()
  try {
    return await herdrLoadPromise
  } finally {
    herdrLoadPromise = null
  }
}

// Sleeping panes are parked agents, not a live roster: they are read when the dialog opens, on ↻ and
// after a wake — never from the four-second poll. Waking one resumes a real agent and may spend its
// quota, so the button takes two clicks and nothing is retried.
let herdrSleepingLoadPromise = null
let herdrWakeTimer = 0

function renderHerdrSleeping() {
  const dialogState = state.orchestrationDialog
  const data = dialogState.herdrSleeping
  const panes = data?.panes || []
  const block = $('herdr-sleeping')
  // Hidden until the read arrives, and when nothing is asleep; a failed read stays visible so its
  // 重试 can be reached.
  block.hidden = !panes.length && !dialogState.herdrSleepingError
  $('herdr-sleeping-head').textContent = panes.length ? `休眠终端 · ${panes.length} 个（唤醒会继续消耗该 agent 的额度）` : ''
  // A failed list read hides the rows and offers 重试 right in the error line; a failed wake keeps
  // its rows and only explains itself, so the row's own 唤醒 is the way to try again.
  const error = $('herdr-sleeping-error')
  error.textContent = dialogState.herdrSleepingError
  error.hidden = !dialogState.herdrSleepingError
  if (!data && dialogState.herdrSleepingError && !dialogState.herdrSleepingLoading) {
    error.append(' ', button('重试', 'herdr-sleeping-retry', () => { void loadHerdrSleeping() }))
  }
  $('herdr-sleeping-list').replaceChildren(...panes.map(herdrSleepingRow))
}

function herdrSleepingRow(pane) {
  const dialogState = state.orchestrationDialog
  const row = make('div', '', 'herdr-sleeping-row')
  row.setAttribute('role', 'listitem')
  const main = make('div', '', 'herdr-sleeping-main')
  const head = make('div', '', 'herdr-sleeping-line')
  head.append(make('span', pane.agent, 'herdr-sleeping-agent'))
  head.append(make('span', pane.title, 'herdr-sleeping-title'))
  main.append(head)
  const meta = make('div', '', 'herdr-sleeping-meta')
  if (pane.cwd) meta.append(make('span', pane.cwd, 'herdr-sleeping-cwd'))
  if (pane.sleptAt) meta.append(make('span', `休眠于 ${formatMoment(pane.sleptAt)}`, 'herdr-sleeping-slept'))
  main.append(meta)
  row.append(main)
  if (pane.cwd) row.title = pane.cwd
  const waking = dialogState.herdrWaking === pane.paneId
  const armed = dialogState.herdrWakeConfirm === pane.paneId
  const wake = button(waking ? '唤醒中…' : armed ? '确认唤醒' : '唤醒', `herdr-sleeping-wake${armed ? ' confirm' : ''}`, () => wakeHerdrPane(pane))
  wake.setAttribute('aria-label', `唤醒 ${pane.title}`)
  wake.disabled = dialogState.herdrWaking !== ''
  row.append(wake)
  return row
}

function wakeHerdrPane(pane) {
  const dialogState = state.orchestrationDialog
  if (dialogState.herdrWaking) return
  dialogState.herdrSleepingError = ''
  if (dialogState.herdrWakeConfirm !== pane.paneId) {
    dialogState.herdrWakeConfirm = pane.paneId
    renderHerdrSleeping()
    clearTimeout(herdrWakeTimer)
    herdrWakeTimer = setTimeout(() => {
      if (state.orchestrationDialog.herdrWakeConfirm !== pane.paneId) return
      state.orchestrationDialog.herdrWakeConfirm = ''
      renderHerdrSleeping()
    }, 6000)
    return
  }
  clearTimeout(herdrWakeTimer)
  dialogState.herdrWakeConfirm = ''
  dialogState.herdrWaking = pane.paneId
  renderHerdrSleeping()
  call('alma.herdr.wake', { paneId: pane.paneId })
    .then(result => {
      if (result?.woken === false) throw new Error('Alma 没有唤醒这个终端')
      showFeedback(`已唤醒「${pane.title}」`)
      // A woken pane moves back into its workspace, so both lists are read again — but never the
      // wake itself: a resumed agent is not woken twice. A quiet re-read keeps this receipt on
      // screen instead of clearing it on the way in.
      void loadHerdrSleeping({ quiet: true })
      void loadHerdr()
    })
    .catch(error => { dialogState.herdrSleepingError = `唤醒失败：${errorText(error)}` })
    .finally(() => {
      dialogState.herdrWaking = ''
      renderHerdrSleeping()
    })
}

async function loadHerdrSleeping({ quiet = false } = {}) {
  const dialogState = state.orchestrationDialog
  if (herdrSleepingLoadPromise) return herdrSleepingLoadPromise
  dialogState.herdrSleepingLoading = true
  if (!quiet) dialogState.herdrSleepingError = ''
  renderHerdrSleeping()
  herdrSleepingLoadPromise = (async () => {
    try {
      dialogState.herdrSleeping = await call('alma.herdr.sleeping')
    } catch (error) {
      // A failed read keeps the section visible with its 重试, so the person can try again.
      dialogState.herdrSleeping = null
      dialogState.herdrSleepingError = `读取休眠终端失败：${errorText(error)}`
    } finally {
      dialogState.herdrSleepingLoading = false
      renderHerdrSleeping()
    }
    return dialogState.herdrSleeping
  })()
  try {
    return await herdrSleepingLoadPromise
  } finally {
    herdrSleepingLoadPromise = null
  }
}

// A board card carries no `followed` of its own; the herdr roster behind the dialog does, and it
// is the same source that marks a chat `跟随中` in the 终端会话 list.
function findHerdrChat(paneId) {
  const workspaces = state.orchestrationDialog.herdr?.workspaces || []
  for (const workspace of workspaces) {
    const chat = workspace.chats.find(item => item.paneId === paneId)
    if (chat) return chat
  }
  return null
}

function herdrTargetThreads() {
  return state.orchestrationDialog.herdrTargets?.threads || []
}

// Alma only accepts its personal assistant's main thread or a personal run parented to it. The
// selects are built from that answer, never from the panel's guess; an empty list is a real answer
// and is explained rather than silently leaving the person with a dead button.
function fillHerdrTargetSelect(select, allowNone) {
  const dialogState = state.orchestrationDialog
  const previous = select.value
  const threads = herdrTargetThreads()
  const loading = dialogState.herdrTargetsLoading && !threads.length
  const options = []
  if (allowNone) {
    const option = make('option', !loading && !threads.length && dialogState.herdrTargetsError
      ? '不跟随（无法读取 Alma 会话）'
      : !loading && !threads.length
        ? '不跟随（没有可跟随的 Alma 会话）'
        : '不跟随')
    option.value = ''
    options.push(option)
  } else if (loading) {
    const option = make('option', '正在读取可跟随的 Alma 会话…')
    option.value = ''
    options.push(option)
  } else if (!threads.length) {
    const option = make('option', dialogState.herdrTargetsError
      ? '无法读取可跟随的 Alma 会话'
      : '没有可跟随的 Alma 会话')
    option.value = ''
    options.push(option)
  } else {
    // Following carries a thread to Alma, so the person must pick one; do not silently default to
    // the main thread or a run the panel guessed.
    const option = make('option', '选择一个可跟随的 Alma 会话')
    option.value = ''
    options.push(option)
  }
  for (const target of threads) {
    const option = make('option', `${target.kind === 'main' ? '个人助手' : '后台运行'} · ${target.title}`)
    option.value = target.threadId
    options.push(option)
  }
  select.replaceChildren(...options)
  if (options.some(option => option.value === previous)) select.value = previous
  else if (options.length) select.value = options[0].value
}

function renderHerdrTargetHints() {
  const dialogState = state.orchestrationDialog
  const threads = herdrTargetThreads()
  const loading = dialogState.herdrTargetsLoading && !threads.length
  const error = dialogState.herdrTargetsError
  const followHint = loading
    ? '正在读取可跟随的 Alma 会话…'
    : error
      ? `读取可跟随的 Alma 会话失败：${error}`
      : threads.length
        ? '先选择一个 Alma 会话。跟随由 Alma 的个人助手发起；也可以选择它名下的后台运行，Alma 拒绝时会说明原因。'
        : 'Alma 还没有可跟随的个人助手会话。先在 Alma 里设置个人助手，再回来跟随。'
  $('herdr-follow-target-hint').textContent = followHint
  const newHint = loading
    ? '正在读取可跟随的 Alma 会话…'
    : error
      ? `读取可跟随的 Alma 会话失败：${error}；仍可只启动终端会话。`
      : threads.length
        ? '跟随是可选的：选一个 Alma 会话后，Alma 会在启动后跟着这个终端会话。'
        : '没有可跟随的 Alma 会话；这次只会启动终端会话。'
  $('herdr-new-target-hint').textContent = newHint
}

async function loadHerdrTargets() {
  const dialogState = state.orchestrationDialog
  if (dialogState.herdrTargetsLoading) return
  dialogState.herdrTargetsLoading = true
  dialogState.herdrTargetsError = ''
  fillHerdrTargetSelect($('herdr-follow-thread'), false)
  fillHerdrTargetSelect($('herdr-new-thread'), true)
  renderHerdrTargetHints()
  try {
    dialogState.herdrTargets = await call('alma.herdr.followTargets')
  } catch (error) {
    dialogState.herdrTargets = { threads: [] }
    dialogState.herdrTargetsError = errorText(error)
  } finally {
    dialogState.herdrTargetsLoading = false
    fillHerdrTargetSelect($('herdr-follow-thread'), false)
    fillHerdrTargetSelect($('herdr-new-thread'), true)
    renderHerdrTargetHints()
  }
}

// A board card can be opened before the roster read has landed. Once it does, adopt the roster's
// followed flag so an already-followed chat opens with 取消跟随 instead of the follow form.
async function refreshHerdrScreenFollow(paneId) {
  if (state.orchestrationDialog.herdr) return
  await loadHerdr()
  const screen = state.herdrScreen
  if (screen.paneId !== paneId || screen.following) return
  const chat = findHerdrChat(paneId)
  if (!chat) return
  screen.followed = chat.followed === true
  renderHerdrScreen()
}

// Launching a chat is the one herdr write here. The form only offers workspaces Alma already has,
// and the panel reloads the workspaces afterwards so the new (or reused) pane is visible.
function showHerdrFormError(message) {
  $('herdr-form-error').textContent = message
  $('herdr-form-error').hidden = !message
}

function openHerdrForm() {
  const dialogState = state.orchestrationDialog
  const workspaces = dialogState.herdr?.workspaces || []
  if (!workspaces.length) return
  const workspaceSelect = $('herdr-workspace')
  workspaceSelect.replaceChildren(...workspaces.map(workspace => {
    const folder = workspace.folder ? folderName(workspace.folder) : ''
    const option = make('option', folder && folder !== workspace.label ? `${workspace.label} · ${folder}` : workspace.label)
    option.value = workspace.id
    return option
  }))
  const agents = dialogState.swarms?.agents?.length ? dialogState.swarms.agents : ['claude', 'codex', 'pi']
  const agentSelect = $('herdr-agent')
  const options = [''].concat(agents).map(agent => {
    const option = make('option', agent ? agent : 'Alma 默认 agent')
    option.value = agent
    return option
  })
  agentSelect.replaceChildren(...options)
  // Alma needs an explicit conversation to follow, and it will refuse one outside its personal
  // assistant. The list is read lazily here; 不跟随 is the default so a launch never follows by
  // accident.
  if (!dialogState.herdrTargets && !dialogState.herdrTargetsLoading) void loadHerdrTargets()
  else {
    fillHerdrTargetSelect($('herdr-new-thread'), true)
    renderHerdrTargetHints()
  }
  showHerdrFormError('')
  $('herdr-form').hidden = false
  $('herdr-new').hidden = true
  $('herdr-task').focus()
}

function closeHerdrForm() {
  state.orchestrationDialog.herdrSaving = false
  $('herdr-start').disabled = false
  $('herdr-form').hidden = true
  $('herdr-form').reset()
  showHerdrFormError('')
  $('herdr-new').hidden = false
}

async function launchHerdr() {
  const dialogState = state.orchestrationDialog
  if (dialogState.herdrSaving) return
  const workspace = $('herdr-workspace').value
  const task = $('herdr-task').value.trim()
  if (!workspace) return showHerdrFormError('先选择一个终端工作区')
  if (!task) {
    showHerdrFormError('先写下要交给这个会话的任务')
    $('herdr-task').focus()
    return
  }
  const agent = $('herdr-agent').value
  const title = $('herdr-title').value.trim()
  const threadId = $('herdr-new-thread').value
  dialogState.herdrSaving = true
  $('herdr-start').disabled = true
  try {
    const result = await call('alma.herdr.new', { workspace, text: task, ...(agent && { agent }), ...(title && { title }), ...(threadId && { threadId }) })
    dialogState.herdrOpen[result.workspaceId || workspace] = true
    closeHerdrForm()
    await loadHerdr()
    if (threadId) {
      if (result.followed) showFeedback('已启动终端会话，Alma 开始跟随')
      else if (result.notFollowed) showFeedback(`已启动终端会话，但 Alma 没有跟随：${result.notFollowed}`)
    }
  } catch (error) {
    showHerdrFormError(errorText(error))
  } finally {
    dialogState.herdrSaving = false
    $('herdr-start').disabled = false
  }
}

// A chat's screen is herdr's own text, full of terminal escapes; the dialog strips them and shows
// what the person would see. Reading a pane never types into it.
function stripAnsi(value) {
  return String(value)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '')
}

// The key buttons the dialog offers. Every one is a real key press in the terminal: the first
// click only arms it for five seconds, the second one sends it, and nothing is ever retried.
const herdrKeyLabels = { enter: 'Enter', esc: 'Esc', tab: 'Tab', up: '↑', down: '↓', left: '←', right: '→', 'ctrl+c': 'Ctrl-C' }

function sendHerdrKey(key) {
  const screen = state.herdrScreen
  if (screen.keyBusy || screen.running || screen.sending || screen.answering || screen.following || screen.closing) return
  screen.keyError = ''
  if (screen.keyConfirm !== key) {
    screen.keyConfirm = key
    renderHerdrScreen()
    clearTimeout(herdrKeyTimer)
    herdrKeyTimer = setTimeout(() => {
      if (state.herdrScreen.keyConfirm !== key) return
      state.herdrScreen.keyConfirm = ''
      renderHerdrScreen()
    }, 5000)
    return
  }
  clearTimeout(herdrKeyTimer)
  screen.keyConfirm = ''
  screen.keyBusy = true
  renderHerdrScreen()
  const title = screen.title
  call('alma.herdr.keys', { paneId: screen.paneId, keys: [key] })
    .then(() => {
      showFeedback(`已向「${title}」发送 ${herdrKeyLabels[key] || key}`)
      // The screen may have moved on; read it again, but never send the key twice.
      void loadHerdrScreen()
    })
    .catch(error => { screen.keyError = errorText(error) })
    .finally(() => {
      screen.keyBusy = false
      renderHerdrScreen()
    })
}

// Running a command is offered only for a pane with no agent: the worker proves that from the
// roster before typing. The first click arms, the second runs; the form says what will happen.
async function runHerdrShellCommand() {
  const screen = state.herdrScreen
  if (screen.running || screen.agent || screen.keyBusy) return
  const command = $('herdr-run-text').value.trim()
  screen.runError = ''
  if (!command) {
    screen.runError = '先写下要运行的命令'
    renderHerdrScreen()
    $('herdr-run-text').focus()
    return
  }
  if (command.length > 2000) {
    screen.runError = '命令太长了'
    renderHerdrScreen()
    return
  }
  if (!screen.runConfirm) {
    screen.runConfirm = true
    renderHerdrScreen()
    clearTimeout(herdrRunTimer)
    herdrRunTimer = setTimeout(() => {
      if (!state.herdrScreen.runConfirm) return
      state.herdrScreen.runConfirm = false
      renderHerdrScreen()
    }, 5000)
    return
  }
  clearTimeout(herdrRunTimer)
  screen.runConfirm = false
  screen.running = true
  renderHerdrScreen()
  try {
    await call('alma.herdr.run', { paneId: screen.paneId, text: command })
    $('herdr-run-text').value = ''
    showFeedback(`已在「${screen.title}」运行命令`)
    // The command may change the chat's status or screen; refresh both.
    void loadHerdr()
    void loadHerdrScreen()
  } catch (error) {
    screen.runError = errorText(error)
  } finally {
    screen.running = false
    renderHerdrScreen()
  }
}

function renderHerdrScreen() {
  const screen = state.herdrScreen
  $('herdr-screen-title').textContent = screen.title
  $('herdr-screen-error').textContent = screen.error
  $('herdr-screen-error').hidden = !screen.error
  $('herdr-screen-text').textContent = screen.loading && !screen.text
    ? '正在读取屏幕…'
    : screen.text || (screen.error ? '' : '这个终端没有可显示的屏幕内容')
  // A bare shell or a chat whose agent exited has no agent to hand work to.
  $('herdr-send-form').hidden = !screen.agent
  $('herdr-screen-hint').textContent = screen.agent
    ? '显示这个终端当前可见的屏幕；在下面可以把下一步任务交给它，也可以发送按键。'
    : '显示这个终端当前可见的屏幕；这个裸 shell 可以在下面运行命令，按键会真实输入到终端。'
  $('herdr-send-error').textContent = screen.sendError
  $('herdr-send-error').hidden = !screen.sendError
  $('herdr-send').disabled = screen.sending
  $('herdr-send').textContent = screen.sending ? '发送中…' : '发送'
  // Keys reach every pane, including a bare shell; each button arms on the first click and sends
  // on the second. While a key or command is in flight nothing else in the row is clickable.
  const keyBusy = screen.keyBusy || screen.running || screen.sending || screen.answering || screen.following || screen.closing
  for (const node of document.querySelectorAll('#herdr-keys [data-key]')) {
    const key = node.dataset.key
    node.disabled = keyBusy
    node.textContent = screen.keyConfirm === key ? `确认 ${herdrKeyLabels[key] || key}` : (herdrKeyLabels[key] || key)
    node.classList.toggle('confirm', screen.keyConfirm === key)
  }
  $('herdr-keys-error').textContent = screen.keyError
  $('herdr-keys-error').hidden = !screen.keyError
  // A command may only be typed into a pane the roster reports without an agent; an agent chat
  // gets the task composer above instead.
  $('herdr-run-form').hidden = Boolean(screen.agent)
  $('herdr-run').textContent = screen.running ? '运行中…' : screen.runConfirm ? '确认运行' : '运行命令'
  $('herdr-run').classList.toggle('confirm', screen.runConfirm)
  $('herdr-run').disabled = screen.running || screen.keyBusy
  $('herdr-run-text').disabled = screen.running || screen.keyBusy
  $('herdr-run-error').textContent = screen.runError
  $('herdr-run-error').hidden = !screen.runError
  // The answer row is offered to any agent chat; Alma says when nothing is waiting on its screen.
  $('herdr-answer-form').hidden = !screen.agent
  $('herdr-answer-error').textContent = screen.answerError
  $('herdr-answer-error').hidden = !screen.answerError
  $('herdr-answer').disabled = screen.answering
  $('herdr-answer-submit').disabled = screen.answering
  $('herdr-answer').textContent = screen.answering ? '回答中…' : '回答'
  const next = screen.next
  const nextText = next
    ? `${next.question ? `${next.question}：` : ''}${next.options.map(option => `${option.number}. ${option.label}${option.checked === true ? ' ✓' : option.checked === false ? ' ▢' : ''}`).join(' · ')}`
    : ''
  $('herdr-answer-next').textContent = nextText
  $('herdr-answer-next').hidden = !nextText
  // Following is offered to an agent chat until Alma's personal agent is already watching it.
  $('herdr-follow-form').hidden = !screen.agent || screen.followed
  // A board card opens without the target list; read it the first time a follow form is actually
  // shown (for example after 取消跟随) so the select is never an empty dead end.
  if (!screen.followed && screen.agent && !state.orchestrationDialog.herdrTargets && !state.orchestrationDialog.herdrTargetsLoading) void loadHerdrTargets()
  $('herdr-follow-error').textContent = screen.followError
  $('herdr-follow-error').hidden = !screen.followError
  $('herdr-follow').disabled = screen.following
  $('herdr-follow').textContent = screen.following ? '跟随中…' : '跟随'
  $('herdr-unfollow').hidden = !screen.followed
  $('herdr-unfollow').disabled = screen.following
  $('herdr-unfollow').textContent = screen.following ? '取消中…' : '取消跟随'
  $('herdr-close-chat').textContent = screen.closing ? '关闭中…' : screen.closeConfirm ? '确认关闭' : '关闭会话'
  $('herdr-close-chat').disabled = screen.closing || screen.sending || screen.answering || screen.following
  $('herdr-close-chat').classList.toggle('confirm', screen.closeConfirm)
  $('herdr-close-error').textContent = screen.closeError
  $('herdr-close-error').hidden = !screen.closeError
}

async function loadHerdrScreen() {
  const screen = state.herdrScreen
  if (!screen.paneId || screen.loading) return
  screen.loading = true
  screen.error = ''
  renderHerdrScreen()
  try {
    const result = await call('alma.herdr.read', { paneId: screen.paneId })
    screen.text = stripAnsi(result.text).replace(/\s+$/, '')
  } catch (error) {
    screen.error = errorText(error)
  } finally {
    screen.loading = false
    renderHerdrScreen()
  }
}

async function sendHerdrTask() {
  const screen = state.herdrScreen
  if (screen.sending) return
  const text = $('herdr-send-text').value.trim()
  screen.sendError = ''
  if (!text) {
    screen.sendError = '先写下要交给这个会话的任务'
    renderHerdrScreen()
    $('herdr-send-text').focus()
    return
  }
  screen.sending = true
  renderHerdrScreen()
  try {
    await call('alma.herdr.send', { paneId: screen.paneId, text })
    $('herdr-send-text').value = ''
    showFeedback(`已把任务交给「${screen.title}」`)
    // The chat's status changed; refresh the roster behind the dialog, then show its new screen.
    await loadHerdr()
    void loadHerdrScreen()
  } catch (error) {
    screen.sendError = errorText(error)
  } finally {
    screen.sending = false
    renderHerdrScreen()
  }
}

async function answerHerdrChoice(submit) {
  const screen = state.herdrScreen
  if (screen.answering) return
  const rawOption = $('herdr-answer-option').value.trim()
  const option = rawOption ? Number(rawOption) : undefined
  const words = $('herdr-answer-text').value.trim()
  screen.answerError = ''
  if (!submit && option === undefined && !words) {
    screen.answerError = '先填选项编号，或直接提交'
    renderHerdrScreen()
    $('herdr-answer-option').focus()
    return
  }
  screen.answering = true
  renderHerdrScreen()
  try {
    const result = await call('alma.herdr.answer', {
      paneId: screen.paneId,
      ...(option !== undefined && { option }),
      ...(words && { text: words }),
      submit
    })
    screen.next = result.next
    $('herdr-answer-option').value = ''
    $('herdr-answer-text').value = ''
    showFeedback(result.chosen ? `已回答「${screen.title}」` : `已提交「${screen.title}」的回答`)
    // The chat's status and screen change once it takes the answer.
    void loadHerdr()
    void loadHerdrScreen()
  } catch (error) {
    screen.answerError = errorText(error)
  } finally {
    screen.answering = false
    renderHerdrScreen()
  }
}

// Following hands a chat to Alma's personal agent until the task is done. It needs a pane, the Alma
// conversation the person picked, and what counts as done; stopping only needs the pane and never
// closes the chat.
async function followHerdrChat() {
  const screen = state.herdrScreen
  if (screen.following) return
  const task = $('herdr-follow-task').value.trim()
  const threadId = $('herdr-follow-thread').value
  screen.followError = ''
  if (!task) {
    screen.followError = '先写下这个会话在做什么、什么算完成'
    renderHerdrScreen()
    return
  }
  if (!threadId) {
    screen.followError = state.orchestrationDialog.herdrTargetsError
      ? `无法读取可跟随的 Alma 会话：${state.orchestrationDialog.herdrTargetsError}`
      : '先选择一个可跟随的 Alma 会话'
    renderHerdrScreen()
    return
  }
  screen.following = true
  renderHerdrScreen()
  try {
    const result = await call('alma.herdr.follow', { paneId: screen.paneId, threadId, task })
    screen.followed = result.followed
    $('herdr-follow-task').value = ''
    showFeedback(result.followed ? 'Alma 开始跟随这个会话' : 'Alma 不再跟随这个会话')
    void loadHerdr()
  } catch (error) {
    screen.followError = errorText(error)
  } finally {
    screen.following = false
    renderHerdrScreen()
  }
}

async function stopFollowingHerdrChat() {
  const screen = state.herdrScreen
  if (screen.following) return
  screen.following = true
  screen.followError = ''
  renderHerdrScreen()
  try {
    const result = await call('alma.herdr.follow', { paneId: screen.paneId, stop: true })
    screen.followed = result.followed
    showFeedback('Alma 不再跟随这个会话')
    void loadHerdr()
  } catch (error) {
    screen.followError = errorText(error)
  } finally {
    screen.following = false
    renderHerdrScreen()
  }
}

async function requestCloseHerdrChat() {
  const screen = state.herdrScreen
  if (screen.closing || screen.sending || screen.answering || screen.following) return
  // Two clicks: the first arms the button for five seconds, the second ends the chat.
  if (!screen.closeConfirm) {
    screen.closeConfirm = true
    screen.closeError = ''
    renderHerdrScreen()
    clearTimeout(herdrCloseTimer)
    herdrCloseTimer = setTimeout(() => {
      if (!state.herdrScreen.closeConfirm) return
      state.herdrScreen.closeConfirm = false
      renderHerdrScreen()
    }, 5000)
    return
  }
  clearTimeout(herdrCloseTimer)
  screen.closeConfirm = false
  screen.closing = true
  screen.closeError = ''
  renderHerdrScreen()
  const title = screen.title
  try {
    const result = await call('alma.herdr.close', { paneId: screen.paneId })
    showFeedback(result.closedWorkspace ? `已关闭「${title}」和它的工作区` : `已关闭「${title}」`)
    herdrScreenDialog.close()
    await loadHerdr()
  } catch (error) {
    screen.closeError = errorText(error)
  } finally {
    screen.closing = false
    renderHerdrScreen()
  }
}

function openHerdrScreen(chat) {
  const screen = state.herdrScreen
  const dialogState = state.orchestrationDialog
  clearTimeout(herdrCloseTimer)
  // A board card's chat object has no `followed`; its pane can still be in the herdr roster, which
  // is where Alma reports the watch. Resolve from both so a followed card opens with 取消跟随.
  const rosterChat = findHerdrChat(chat.paneId)
  screen.paneId = chat.paneId
  screen.title = chat.tab
  screen.agent = chat.agent || rosterChat?.agent || null
  screen.text = ''
  screen.error = ''
  screen.loading = false
  screen.sending = false
  screen.sendError = ''
  screen.answering = false
  screen.answerError = ''
  screen.next = null
  screen.followed = chat.followed === true || rosterChat?.followed === true
  screen.following = false
  screen.followError = ''
  screen.closing = false
  screen.closeConfirm = false
  screen.closeError = ''
  screen.keyConfirm = ''
  screen.keyBusy = false
  screen.keyError = ''
  screen.runConfirm = false
  screen.running = false
  screen.runError = ''
  clearTimeout(herdrKeyTimer)
  clearTimeout(herdrRunTimer)
  $('herdr-send-text').value = ''
  $('herdr-answer-option').value = ''
  $('herdr-answer-text').value = ''
  $('herdr-follow-task').value = ''
  $('herdr-run-text').value = ''
  if (!screen.followed) {
    if (!dialogState.herdrTargets && !dialogState.herdrTargetsLoading) void loadHerdrTargets()
    else {
      fillHerdrTargetSelect($('herdr-follow-thread'), false)
      renderHerdrTargetHints()
    }
  }
  renderHerdrScreen()
  if (!herdrScreenDialog.open) herdrScreenDialog.showModal()
  void loadHerdrScreen()
  // If the roster had not arrived when the card was opened, adopt its followed flag once it does.
  if (!dialogState.herdr) void refreshHerdrScreenFollow(chat.paneId)
}

function closeHerdrScreen() {
  if (state.herdrScreen.sending || state.herdrScreen.answering || state.herdrScreen.following || state.herdrScreen.closing || state.herdrScreen.keyBusy || state.herdrScreen.running) return
  clearTimeout(herdrCloseTimer)
  clearTimeout(herdrKeyTimer)
  clearTimeout(herdrRunTimer)
  herdrScreenDialog.close()
  state.herdrScreen.paneId = ''
  state.herdrScreen.text = ''
}

// One subagent task, drawn in its own dialog. A task in running/created/resumed cannot be resumed,
// so that button disappears and the hint says 任务正在运行 instead.
const agentTaskRunning = status => ['running', 'created', 'resumed'].includes(status)
const agentTaskTime = time => typeof time === 'number' && Number.isFinite(time) ? new Date(time).toLocaleString() : ''
const agentTaskLabel = status => status || '未知'

function openAgentTask(id, opener) {
  const task = state.agentTask
  task.id = id
  task.detail = null
  task.loading = false
  task.error = ''
  task.confirm = false
  task.busy = false
  task.notice = ''
  task.opener = opener && opener.isConnected ? opener : null
  $('agent-task-title').textContent = id
  renderAgentTask()
  if (!agentTaskDialog.open) agentTaskDialog.showModal()
  void loadAgentTask()
}

async function loadAgentTask() {
  const task = state.agentTask
  const id = task.id
  if (!id) return
  task.loading = true
  task.error = ''
  task.confirm = false
  renderAgentTask()
  try {
    const detail = await call('alma.agents.task', { taskId: id })
    if (task.id !== id) return
    task.detail = detail
  } catch (error) {
    if (task.id === id) task.error = errorText(error)
  } finally {
    if (task.id === id) {
      task.loading = false
      renderAgentTask()
    }
  }
}

function refreshAgentTask() {
  void loadAgentTask()
}

function focusAgentTaskOpener() {
  const opener = state.agentTask.opener
  state.agentTask.opener = null
  if (opener && opener.isConnected) opener.focus()
}

function closeAgentTask() {
  state.agentTask.confirm = false
  agentTaskDialog.close()
  focusAgentTaskOpener()
}

async function resumeAgentTask() {
  const task = state.agentTask
  const id = task.id
  if (!id || task.busy || !task.detail) return
  if (agentTaskRunning(task.detail.task.status)) return
  task.busy = true
  task.confirm = false
  task.error = ''
  task.notice = ''
  renderAgentTask()
  try {
    await call('alma.agents.resume', { taskId: id })
    if (task.id !== id) return
    task.busy = false
    task.notice = '已继续任务'
    renderAgentTask()
    // Re-read the detail so the status Alma just changed is what the dialog shows.
    void loadAgentTask()
  } catch (error) {
    if (task.id !== id) return
    task.busy = false
    // Alma's 409 reason arrives as the request's own message and is shown as it came; nothing retries.
    task.error = errorText(error)
    renderAgentTask()
  }
}

function renderAgentTask() {
  const task = state.agentTask
  $('agent-task-title').textContent = task.id
  const error = $('agent-task-error')
  if (task.error) {
    error.replaceChildren(make('span', task.error), button('重试', '', () => void loadAgentTask()))
    error.hidden = false
  } else {
    error.replaceChildren()
    error.hidden = true
  }
  const hint = $('agent-task-hint')
  const resume = $('agent-task-resume')
  const meta = $('agent-task-meta')
  const prompt = $('agent-task-prompt')
  const result = $('agent-task-result')
  const resultLabel = $('agent-task-result-label')
  const messages = $('agent-task-messages')
  const detail = task.detail
  if (!detail) {
    meta.replaceChildren(make('span', task.loading ? '读取中…' : '', 'project-hint'))
    prompt.textContent = ''
    result.textContent = ''
    result.hidden = true
    resultLabel.hidden = true
    messages.replaceChildren()
    resume.hidden = true
    hint.textContent = task.loading ? '' : task.notice
    return
  }
  const info = detail.task
  const metaRows = [make('span', [info.type, info.model, agentTaskLabel(info.status)].filter(Boolean).join(' · '), 'agent-meta')]
  const stamps = [info.createdAt ? `创建于 ${agentTaskTime(info.createdAt)}` : '', info.updatedAt ? `更新于 ${agentTaskTime(info.updatedAt)}` : ''].filter(Boolean)
  if (stamps.length) metaRows.push(make('span', stamps.join(' · '), 'project-hint'))
  meta.replaceChildren(...metaRows)
  // The prompt is drawn whole; the result is a one-line answer shown only when Alma sent one.
  prompt.textContent = info.prompt
  result.textContent = info.result
  result.hidden = !info.result
  resultLabel.hidden = !info.result
  const rows = []
  if (detail.truncated) rows.push(make('div', '仅显示最近 60 条消息', 'project-hint'))
  for (const message of detail.messages) {
    const row = make('div', '', 'agent-task-message')
    row.append(make('span', message.role, 'agent-task-role'))
    const time = agentTaskTime(message.at)
    if (time) row.append(make('span', time, 'agent-task-time'))
    row.append(make('div', message.content, 'agent-task-content'))
    rows.push(row)
  }
  messages.replaceChildren(...(rows.length ? rows : [make('div', '没有消息', 'nav-empty')]))
  // A notice from a successful resume wins over 任务正在运行: it is the answer to the click that
  // just happened, and the re-read that follows puts the status right anyway.
  const running = agentTaskRunning(info.status)
  resume.hidden = running
  resume.disabled = task.busy
  resume.textContent = task.busy ? '继续中…' : task.confirm ? '确认继续任务' : '继续任务'
  resume.classList.toggle('armed', task.confirm && !task.busy)
  hint.textContent = task.notice || (running ? '任务正在运行' : '')
}

function renderOrchestration() {
  const dialogState = state.orchestrationDialog
  const data = dialogState.data
  // Replacing a row drops focus to <body>; put it back on the same control after the rebuild.
  const focusedKey = focusKeyNow()
  // A reload that no longer lists the steered run closes its form: there is nothing left to steer.
  if (data && dialogState.steerId && !data.runs.some(run => run.id === dialogState.steerId)) resetSteer()
  // Routines load on their own schedule (open, refresh, after a write), so they draw before the
  // orchestration read has an answer. The subagent rows come from the separate overview read and
  // redraw on that read too; their signature keeps this poll from rebuilding identical rows.
  renderRoutines()
  renderAgentsOverview()
  renderProjectTask()
  $('orchestration-error').textContent = dialogState.error
  $('orchestration-error').hidden = !dialogState.error
  $('dispatch-error').textContent = dialogState.dispatchError
  $('dispatch-error').hidden = !dialogState.dispatchError
  const over = data ? data.budget.over : false
  const submit = $('dispatch-submit')
  submit.disabled = dialogState.sending || over
  submit.textContent = dialogState.sending ? '派发中…' : '派发'
  $('dispatch-task').disabled = dialogState.sending
  $('dispatch-title').disabled = dialogState.sending
  $('dispatch-model').disabled = dialogState.sending
  document.querySelector('#dispatch-form .dispatch-hint').textContent = over
    ? '今日预算已用完，明天再派发'
    : '后台运行花费计入 Alma 的每日预算'
  renderOverview(data, dialogState)
  renderToday(data)
  if (!data) {
    $('orchestration-summary').textContent = dialogState.loading ? '正在读取…' : ''
    $('personal-approvals-block').hidden = true
    $('runs-list').replaceChildren(make('div', dialogState.loading ? '正在读取后台运行…' : '还没有后台运行。在上面派发一个任务。', 'nav-empty'))
    restoreFocusKey(focusedKey)
    return
  }
  const summary = [`今日 ${formatCost(data.budget.spentUsd)}${data.budget.budgetUsd > 0 ? ` / ${formatCost(data.budget.budgetUsd)}` : ''}`]
  if (data.budget.over) summary.push('已超出预算')
  if (data.running) summary.push(`${data.running} 个运行中`)
  if (data.pendingApprovals) summary.push(`${data.pendingApprovals} 条等待批准`)
  $('orchestration-summary').textContent = summary.join(' · ') + (dialogState.loading ? ' · 正在刷新…' : '')
  $('personal-approvals-block').hidden = !data.approvals.length
  $('personal-approvals').replaceChildren(...data.approvals.map(approvalRow))
  $('runs-list').replaceChildren(...(data.runs.length
    ? data.runs.map(runRow)
    : [make('div', '还没有后台运行。在上面派发一个任务。', 'nav-empty')]))
  restoreFocusKey(focusedKey)
}

const orchestrationSignature = data => data ? JSON.stringify(data) : ''

async function loadOrchestration({ quiet = false } = {}) {
  const dialogState = state.orchestrationDialog
  if (dialogState.loading) {
    // A write landed while this read was in flight: read once more when it finishes, so the last
    // answer on screen is the fresh one.
    orchestrationQueued = true
    return
  }
  dialogState.loading = true
  const revision = orchestrationRevision
  if (!quiet) {
    dialogState.error = ''
    renderOrchestration()
  }
  let changed = false
  try {
    const data = await call('alma.orchestration')
    // A response that started before a write is stale; the queued read will replace it.
    if (revision === orchestrationRevision) {
      const signature = orchestrationSignature(data)
      changed = signature !== dialogState.signature
      dialogState.signature = signature
      dialogState.data = data
      dialogState.error = ''
    }
  } catch (error) {
    if (revision === orchestrationRevision) dialogState.error = errorText(error)
  } finally {
    dialogState.loading = false
    // An unchanged snapshot needs no rebuild, which would drop focus and interrupt a screen reader.
    if (changed || !quiet) renderOrchestration()
    if (orchestrationQueued) {
      orchestrationQueued = false
      void loadOrchestration({ quiet: true })
    }
  }
}

// Routines change slowly, so they are read on open, on the refresh button and after a write, never by
// the four-second poll the runs use.
async function loadRoutines({ quiet = false } = {}) {
  const dialogState = state.orchestrationDialog
  if (dialogState.routineLoading) return
  dialogState.routineLoading = true
  if (!quiet) {
    dialogState.routineError = ''
    renderRoutines()
  }
  try {
    dialogState.routines = await call('alma.routines')
    dialogState.routineError = ''
  } catch (error) {
    dialogState.routineError = errorText(error)
  } finally {
    dialogState.routineLoading = false
    renderRoutines()
  }
}

// Alma's heartbeat changes slowly too, so it is read on open, on the refresh button and after a
// save — never from the four-second poll, which would clobber a form the person is typing into.
async function loadHeartbeat({ quiet = false } = {}) {
  const dialogState = state.orchestrationDialog
  if (!quiet) {
    dialogState.heartbeatError = ''
    dialogState.heartbeatNotice = ''
    renderHeartbeat()
  }
  try {
    dialogState.heartbeat = await call('alma.heartbeat')
    dialogState.heartbeatError = ''
  } catch (error) {
    dialogState.heartbeatError = errorText(error)
  }
  renderHeartbeat()
}

// The four controls are drawn from the last read only while the form is untouched and the field is
// not focused, so a re-render can never overwrite what the person is typing.
function renderHeartbeat() {
  const dialogState = state.orchestrationDialog
  const heartbeat = dialogState.heartbeat
  const stateNode = $('heartbeat-state')
  stateNode.textContent = heartbeat
    ? `${heartbeat.running ? '服务运行中' : '服务未运行'} · ${heartbeat.enabled ? '已启用' : '已暂停'}`
    : (dialogState.heartbeatError ? '' : '正在读取…')
  const meta = $('heartbeat-meta')
  const parts = []
  if (heartbeat) {
    parts.push(heartbeat.lastAt ? `上次触发：${formatMoment(heartbeat.lastAt)}` : '还没有触发过')
    const patrol = heartbeat.patrol
    parts.push(`群巡逻：${patrol.enabled ? '已启用' : '已关闭'} · 冷却 ${patrol.cooldownMinutes} 分 · 静默 ${patrol.quietMinutes} 分 · 每次最多 ${patrol.maxGroupsPerTick} 组`)
  }
  if (dialogState.heartbeatNotice) parts.push(dialogState.heartbeatNotice)
  meta.textContent = parts.join(' · ')
  const error = $('heartbeat-error')
  error.textContent = dialogState.heartbeatError
  error.hidden = !dialogState.heartbeatError
  const ready = Boolean(heartbeat)
  for (const id of ['heartbeat-enabled', 'heartbeat-interval', 'heartbeat-start', 'heartbeat-end']) {
    $(id).disabled = !ready || dialogState.heartbeatSaving
  }
  const save = $('heartbeat-save')
  save.disabled = !ready || dialogState.heartbeatSaving
  save.textContent = dialogState.heartbeatSaving ? '保存中…' : '保存心跳'
  renderOverview(dialogState.data, dialogState)
  if (!heartbeat || dialogState.heartbeatDirty) return
  const fields = [
    ['heartbeat-enabled', heartbeat.enabled],
    ['heartbeat-interval', heartbeat.intervalMinutes],
    ['heartbeat-start', heartbeat.activeHoursStart],
    ['heartbeat-end', heartbeat.activeHoursEnd]
  ]
  for (const [id, value] of fields) {
    const input = $(id)
    if (input === document.activeElement) continue
    if (input.type === 'checkbox') input.checked = value
    else input.value = String(value)
  }
}

// A save sends only the fields that differ from the last read. The same ranges the worker checks are
// checked here first, so the form answers instantly and Alma's unvalidated PUT is never reached.
async function saveHeartbeat() {
  const dialogState = state.orchestrationDialog
  if (dialogState.heartbeatSaving || !dialogState.heartbeat) return
  dialogState.heartbeatError = ''
  dialogState.heartbeatNotice = ''
  const body = {}
  try {
    const enabled = $('heartbeat-enabled').checked
    if (enabled !== dialogState.heartbeat.enabled) body.enabled = enabled
    const intervalText = $('heartbeat-interval').value.trim()
    if (intervalText) {
      const interval = Number(intervalText)
      if (!Number.isInteger(interval)) throw new Error('心跳间隔必须是整分钟')
      if (interval < 1 || interval > 1440) throw new Error('心跳间隔需要在 1 到 1440 分钟之间')
      if (interval !== dialogState.heartbeat.intervalMinutes) body.intervalMinutes = interval
    }
    for (const [id, key] of [['heartbeat-start', 'activeHoursStart'], ['heartbeat-end', 'activeHoursEnd']]) {
      const text = $(id).value.trim()
      if (!text) continue
      const hour = Number(text)
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('生效小时需要在 0 到 23 之间')
      if (hour !== dialogState.heartbeat[key]) body[key] = hour
    }
    if (!Object.keys(body).length) throw new Error('没有要保存的心跳设置')
  } catch (error) {
    dialogState.heartbeatError = errorText(error)
    renderHeartbeat()
    return
  }
  dialogState.heartbeatSaving = true
  renderHeartbeat()
  try {
    dialogState.heartbeat = await call('alma.heartbeat.set', body)
    dialogState.heartbeatError = ''
    dialogState.heartbeatDirty = false
    dialogState.heartbeatNotice = '已保存心跳设置'
    // Re-read quietly so the form shows Alma's merged config, not just the echo it sent.
    void loadHeartbeat({ quiet: true })
  } catch (error) {
    dialogState.heartbeatError = errorText(error)
  } finally {
    dialogState.heartbeatSaving = false
    renderHeartbeat()
  }
}

// Drop the last read and any dirty flag, so switching dialogs never keeps a stale heartbeat form.
function resetHeartbeat() {
  const dialogState = state.orchestrationDialog
  dialogState.heartbeat = null
  dialogState.heartbeatError = ''
  dialogState.heartbeatNotice = ''
  dialogState.heartbeatSaving = false
  dialogState.heartbeatDirty = false
  renderHeartbeat()
}

let orchestrationPoll = 0
function stopOrchestrationPoll() {
  if (!orchestrationPoll) return
  clearInterval(orchestrationPoll)
  orchestrationPoll = 0
}
function startOrchestrationPoll() {
  stopOrchestrationPoll()
  orchestrationPoll = setInterval(() => {
    if (orchestrationDialog.open && !document.hidden) void loadOrchestration({ quiet: true })
  }, 4000)
}

function openOrchestrationDialog() {
  toggleThreadMenu(false)
  const dialogState = state.orchestrationDialog
  dialogState.dispatchError = ''
  dialogState.confirmStop = ''
  resetSteer()
  dialogState.routineConfirm = ''
  dialogState.routineHistory = {}
  dialogState.routineEditing = null
  dialogState.routineFormError = ''
  dialogState.routineSaving = false
  dialogState.routineRemove = ''
  dialogState.boardError = ''
  dialogState.boardCards = {}
  dialogState.boardOpen = {}
  dialogState.boardBusy = ''
  dialogState.boardCardBusy = ''
  dialogState.boardCardConfirm = ''
  dialogState.boardAdd = ''
  dialogState.boardAddTitle = ''
  dialogState.boardAddBody = ''
  dialogState.boardAddError = ''
  dialogState.boardAddBusy = false
  resetBoardEdit()
  resetBoardWrites()
  resetHeartbeat()
  dialogState.swarmError = ''
  dialogState.swarmOpen = {}
  dialogState.swarmDetails = {}
  dialogState.swarmDetailLoading = {}
  dialogState.swarmDetailErrors = {}
  dialogState.herdrError = ''
  dialogState.herdrOpen = {}
  dialogState.herdrTargets = null
  dialogState.herdrTargetsLoading = false
  dialogState.herdrTargetsError = ''
  dialogState.herdrSleeping = null
  dialogState.herdrSleepingError = ''
  dialogState.herdrSleepingLoading = false
  dialogState.herdrWakeConfirm = ''
  dialogState.herdrWaking = ''
  resetOverviewSources()
  populateDispatchModels()
  renderProjectThreads()
  renderOrchestration()
  if (!orchestrationDialog.open) orchestrationDialog.showModal()
  acknowledgeDispatches()
  void refreshDispatchResults()
  void loadOrchestration()
  void loadOverviewSources()
  void loadRoutines()
  void loadHeartbeat()
  void loadBoards()
  void loadSwarms()
  void loadHerdr()
  void loadHerdrSleeping()
  startOrchestrationPoll()
  $('orchestration-refresh').focus()
}

function closeOrchestrationDialog() {
  if (state.orchestrationDialog.sending || state.orchestrationDialog.herdrSaving || state.orchestrationDialog.projectTask.busy) return false
  stopOrchestrationPoll()
  clearTimeout(confirmStopTimer)
  clearTimeout(boardConfirmTimer)
  state.orchestrationDialog.confirmStop = ''
  state.orchestrationDialog.routineConfirm = ''
  state.orchestrationDialog.routineEditing = null
  state.orchestrationDialog.routineFormError = ''
  state.orchestrationDialog.routineSaving = false
  state.orchestrationDialog.routineRemove = ''
  state.orchestrationDialog.boardBusy = ''
  state.orchestrationDialog.boardCardBusy = ''
  state.orchestrationDialog.boardCardConfirm = ''
  state.orchestrationDialog.boardAdd = ''
  state.orchestrationDialog.boardAddTitle = ''
  state.orchestrationDialog.boardAddBody = ''
  state.orchestrationDialog.boardAddError = ''
  state.orchestrationDialog.boardAddBusy = false
  resetBoardEdit()
  state.orchestrationDialog.boardOpen = {}
  state.orchestrationDialog.swarmOpen = {}
  state.orchestrationDialog.swarmDetails = {}
  state.orchestrationDialog.swarmDetailLoading = {}
  state.orchestrationDialog.swarmDetailErrors = {}
  state.orchestrationDialog.herdrOpen = {}
  state.orchestrationDialog.herdrTargets = null
  state.orchestrationDialog.herdrTargetsLoading = false
  state.orchestrationDialog.herdrTargetsError = ''
  state.orchestrationDialog.herdrSleeping = null
  state.orchestrationDialog.herdrSleepingError = ''
  state.orchestrationDialog.herdrSleepingLoading = false
  state.orchestrationDialog.herdrWakeConfirm = ''
  state.orchestrationDialog.herdrWaking = ''
  clearTimeout(herdrWakeTimer)
  // A read still in flight must not paint into a closed dialog or the next open.
  state.overview.seq += 1
  state.overview.loading = false
  orchestrationDialog.close()
  $('open-orchestration').focus()
  return true
}

async function dispatchTask() {
  const dialogState = state.orchestrationDialog
  if (dialogState.sending) return
  // The button is disabled while the budget is over; the keyboard shortcut must obey the same rule.
  if (dialogState.data?.budget.over) {
    dialogState.dispatchError = '今日预算已用完，明天再派发'
    renderOrchestration()
    return
  }
  const task = $('dispatch-task').value.trim()
  const title = $('dispatch-title').value.trim()
  const model = $('dispatch-model').value
  dialogState.dispatchError = ''
  if (!task) {
    dialogState.dispatchError = '先写下要交给 Alma 的任务'
    renderOrchestration()
    $('dispatch-task').focus()
    return
  }
  dialogState.sending = true
  renderOrchestration()
  try {
    const run = await call('alma.personal.dispatch', { task, ...(title ? { title } : {}), ...(model ? { model } : {}) })
    $('dispatch-task').value = ''
    $('dispatch-title').value = ''
    // Show the started run at once; a poll may be in flight, so the refresh below can be skipped.
    orchestrationRevision++
    if (dialogState.data) {
      dialogState.data = {
        ...dialogState.data,
        running: dialogState.data.running + 1,
        runs: [run, ...dialogState.data.runs.filter(item => item.id !== run.id)]
      }
    }
    showFeedback(`已派发「${run.title}」`)
    await loadOrchestration({ quiet: true })
  } catch (error) {
    dialogState.dispatchError = errorText(error)
  } finally {
    dialogState.sending = false
    renderOrchestration()
  }
}

async function requestStopRun(run) {
  const dialogState = state.orchestrationDialog
  if (dialogState.stopping) return
  // Two clicks: the first arms the run for a few seconds, the second stops it. A sandboxed frame
  // cannot confirm, and an armed button must not stay armed while the person does something else.
  if (dialogState.confirmStop !== run.id) {
    dialogState.confirmStop = run.id
    renderOrchestration()
    clearTimeout(confirmStopTimer)
    confirmStopTimer = setTimeout(() => {
      if (state.orchestrationDialog.confirmStop !== run.id) return
      state.orchestrationDialog.confirmStop = ''
      renderOrchestration()
    }, 6000)
    return
  }
  clearTimeout(confirmStopTimer)
  dialogState.confirmStop = ''
  dialogState.stopping = run.id
  // A stop makes any steer form moot: the run this row was steering is going away.
  resetSteer()
  dialogState.error = ''
  renderOrchestration()
  try {
    const result = await call('alma.personal.stop', { runId: run.id })
    if (result?.stopped === false) {
      // Alma found nothing to stop: the run finished on its own, so say so and reconcile.
      showFeedback(`「${run.title}」已经结束`, true)
      await loadOrchestration({ quiet: true })
      return
    }
    // Reflect the stop immediately; a quiet refresh may be skipped while a poll is in flight.
    orchestrationRevision++
    if (dialogState.data) {
      dialogState.data = {
        ...dialogState.data,
        running: Math.max(0, dialogState.data.running - 1),
        runs: dialogState.data.runs.map(item => item.id === run.id ? { ...item, status: 'stopped', completedAt: Date.now() } : item)
      }
    }
    showFeedback(`已请求停止「${run.title}」`)
    await loadOrchestration({ quiet: true })
  } catch (error) {
    dialogState.error = errorText(error)
    // A 404 means the row is stale; re-read so it does not keep offering a stop that cannot work.
    await loadOrchestration({ quiet: true })
  } finally {
    dialogState.stopping = ''
    renderOrchestration()
  }
}

async function decideApproval(approval, approve) {
  const dialogState = state.orchestrationDialog
  if (dialogState.deciding) return
  dialogState.deciding = approval.id
  dialogState.error = ''
  renderOrchestration()
  try {
    await call('alma.personal.decide', { id: approval.id, approve })
    orchestrationRevision++
    if (dialogState.data) {
      dialogState.data = {
        ...dialogState.data,
        approvals: dialogState.data.approvals.filter(item => item.id !== approval.id),
        pendingApprovals: Math.max(0, dialogState.data.pendingApprovals - 1)
      }
    }
    showFeedback(approve ? '已允许这次操作' : '已拒绝这次操作')
    await loadOrchestration({ quiet: true })
  } catch (error) {
    dialogState.error = errorText(error)
    // The card may already be settled elsewhere; re-read so it does not stay actionable.
    await loadOrchestration({ quiet: true })
  } finally {
    dialogState.deciding = ''
    renderOrchestration()
  }
}

async function openRunThread(run) {
  if (!run.threadId) return
  try {
    await call('alma.thread.open', { threadId: run.threadId })
    showFeedback(`已在 Alma 中打开「${run.title}」`)
  } catch (error) {
    state.orchestrationDialog.error = errorText(error)
    renderOrchestration()
  }
}

async function toggleRoutineHistory(job) {
  const dialogState = state.orchestrationDialog
  const entry = dialogState.routineHistory[job.id]
  if (entry?.open && entry.runs) {
    entry.open = false
    renderRoutines()
    return
  }
  if (entry?.runs && !entry.open) {
    entry.open = true
    renderRoutines()
    return
  }
  dialogState.routineHistory[job.id] = { open: true, loading: true, error: '', runs: [] }
  renderRoutines()
  try {
    const runs = await call('alma.routine.runs', { id: job.id, limit: 10 })
    dialogState.routineHistory[job.id] = { open: true, loading: false, error: '', runs }
  } catch (error) {
    dialogState.routineHistory[job.id] = { open: true, loading: false, error: errorText(error), runs: [] }
  }
  renderRoutines()
}

async function toggleRoutine(job) {
  const dialogState = state.orchestrationDialog
  if (dialogState.routineBusy) return
  dialogState.routineBusy = job.id
  dialogState.routineConfirm = ''
  dialogState.routineError = ''
  renderOrchestration()
  try {
    const updated = await call('alma.routine.toggle', { id: job.id, enabled: !job.enabled })
    if (dialogState.routines) {
      dialogState.routines = { jobs: dialogState.routines.jobs.map(item => item.id === updated.id ? updated : item) }
    }
    showFeedback(updated.enabled ? `已启用「${updated.name}」` : `已停用「${updated.name}」`)
    await loadRoutines({ quiet: true })
  } catch (error) {
    dialogState.routineError = errorText(error)
  } finally {
    dialogState.routineBusy = ''
    renderOrchestration()
  }
}

async function requestRunRoutine(job) {
  const dialogState = state.orchestrationDialog
  if (dialogState.routineBusy) return
  // Two clicks: the first arms the row, the second asks Alma to run it now. A sandboxed frame
  // cannot show a confirm dialog.
  if (dialogState.routineConfirm !== job.id) {
    dialogState.routineConfirm = job.id
    renderOrchestration()
    return
  }
  dialogState.routineConfirm = ''
  dialogState.routineBusy = job.id
  dialogState.routineError = ''
  renderOrchestration()
  try {
    await call('alma.routine.run', { id: job.id })
    showFeedback(`已开始运行「${job.name}」`)
    await loadRoutines({ quiet: true })
  } catch (error) {
    dialogState.routineError = errorText(error)
  } finally {
    dialogState.routineBusy = ''
    renderOrchestration()
  }
}

async function openRoutineThread(job, run) {
  if (!run.threadId) return
  try {
    await call('alma.thread.open', { threadId: run.threadId })
    showFeedback(`已在 Alma 中打开「${job.name}」的运行会话`)
  } catch (error) {
    state.orchestrationDialog.routineError = errorText(error)
    renderOrchestration()
  }
}

function busy() {
  return !!(state.run?.busy ?? selectedThread()?.busy)
}

// Track the host's focused worktree without ever switching the chat or silently rebinding.
let focusedTree = null
let treeMatch = null
let treeMatchSeq = 0
let associatingTree = false
const hasDraftContent = key => {
  const item = state.drafts[key]
  const files = state.attach[key]
  return Boolean(item?.tree || (item?.text && item.text.trim()) || item?.model !== undefined || (Array.isArray(files) && files.length > 0))
}
async function refreshTreeMatch({ autoSelect = false } = {}) {
  const seq = ++treeMatchSeq
  const selVer = state.selectionVersion
  let res = null
  try {
    res = await call('alma.trees.match', {})
  } catch {
    res = null
  }
  if (seq !== treeMatchSeq) return
  treeMatch = res
  if (res?.currentTree) {
    focusedTree = { workspaceId: res.currentTree.id, branch: res.currentTree.branch }
  }
  // When uniquely matched on a blank new-chat context, suggest/select that project without touching existing sessions or drafts.
  const targetKey = res?.matchedProject?.id ? `new:${res.matchedProject.id}` : ''
  if (autoSelect && res?.matchedProject && !res.ambiguous && res.currentTree && targetKey
      && selVer === state.selectionVersion && !state.selected && !state.project
      && !draft.value.trim() && !activeAttachments().length && !activeDraft().tree && activeDraft().model === undefined
      && !hasDraftContent(targetKey)) {
    setDraft(targetKey, { tree: { id: res.currentTree.id, path: res.currentTree.path, branch: res.currentTree.branch } })
    switchContext(res.matchedProject.id)
    return
  }
  renderWorkStrip()
}
async function associateCurrentTree() {
  const target = treeMatch?.currentTree
  if (associatingTree || !target || treeMatch?.matchedProject || treeMatch?.ambiguous) return
  const seq = treeMatchSeq
  const selVer = state.selectionVersion
  const wasSelected = state.selected
  const hadDraft = !!draft.value.trim() || !!activeAttachments().length || !!activeDraft().tree || activeDraft().model !== undefined
  associatingTree = true
  $('work-associate').disabled = true
  try {
    // Reuse alma.trees.use so local Git/branch/realpath validations are never bypassed.
    const project = await call('alma.trees.use', { id: target.id, path: target.path, branch: target.branch }, { timeoutMs: 90000 })
    state.catalog.workspaces = [project, ...state.catalog.workspaces.filter(item => item.id !== project.id)]
    const seqUnchanged = seq === treeMatchSeq
    if (seqUnchanged) {
      treeMatchSeq++
      treeMatch = { currentTree: target, matchedProject: project, ambiguous: false, reason: '' }
    }
    const targetKey = `new:${project.id}`
    const currentNowClean = seqUnchanged && selVer === state.selectionVersion && !wasSelected && !state.selected && !state.project
      && !hadDraft && !draft.value.trim() && !activeAttachments().length && !activeDraft().tree && activeDraft().model === undefined
    // Never move existing sessions/drafts, overwrite a populated target draft, or apply a stale async match.
    if (currentNowClean && !hasDraftContent(targetKey)) {
      setDraft(targetKey, { tree: project.tree })
      switchContext(project.id)
      showFeedback(`已将当前目录关联为 Alma 项目：${project.name}`)
    } else {
      renderNavigation()
      renderWorkStrip()
      showFeedback(`已将当前目录关联为 Alma 项目：${project.name}（当前会话与草稿未变动）`)
    }
  } catch (error) {
    showFeedback(`关联目录失败：${errorText(error)}`, true)
  } finally {
    associatingTree = false
    $('work-associate').disabled = false
  }
}
$('work-associate').onclick = () => void associateCurrentTree()
function renderWorkStrip() {
  const boundTree = activeDraft().tree
  const thread = selectedThread()
  const matchedExisting = !boundTree && thread && treeMatch?.currentTree && treeMatch?.matchedProject && !treeMatch.ambiguous
    && thread.workspaceId === treeMatch.matchedProject.id
    ? treeMatch.currentTree
    : null
  const tree = boundTree || matchedExisting
  const branch = $('work-branch')
  const mismatch = boundTree && focusedTree && (boundTree.id !== focusedTree.workspaceId ||
    (focusedTree.branch && boundTree.branch !== focusedTree.branch.replace(/^refs\/heads\//, '')))
  branch.toggleAttribute('data-mismatch', !!mismatch)
  branch.querySelector('span').textContent = tree ? `${tree.branch}${mismatch ? ' · 非当前' : ''}` : '工作树'
  branch.title = boundTree
    ? `会话绑定 ${boundTree.path} · ${boundTree.branch}${mismatch ? '，与 Orca 当前工作树不同' : ''}。选择工作树新建会话`
    : matchedExisting
      ? `已匹配本地工作树 ${matchedExisting.path} · ${matchedExisting.branch}（可用于终端与审查）`
      : '选择 Orca 工作树，新建会话'
  const associate = $('work-associate')
  const canAssociate = state.online === true && !!treeMatch?.currentTree && !treeMatch.matchedProject && !treeMatch.ambiguous
  associate.hidden = !canAssociate
  if (canAssociate) {
    associate.title = `将当前 Orca 目录（${treeMatch.currentTree.path} · ${treeMatch.currentTree.branch || 'HEAD'}）一键关联为 Alma 项目，不影响已有会话与草稿`
  }
  $('work-review').hidden = !state.selected
  const stats = $('work-stats')
  const diff = state.selected && state.activityKey === state.selected && state.activity?.diff
  stats.hidden = !diff?.filesChanged
  if (!stats.hidden) {
    const [count, added, deleted] = stats.children
    count.textContent = `会话 ${diff.filesChanged}`
    added.textContent = `+${diff.additions}`
    deleted.textContent = `−${diff.deletions}`
    stats.title = `本会话累计 ${diff.filesChanged} 个文件，+${diff.additions} −${diff.deletions}。点击查看最近写入`
  }
}
$('work-stats').onclick = () => toggleActivityPanel(true)
function renderHeader() {
  renderWorkStrip()
  const thread = selectedThread()
  const project = projectFor(thread?.workspaceId) || (!thread && (currentProject() || state.catalog.workspaces.find(item => item.default)))
  const status = state.online === false ? '离线' : state.run?.state
  const bound = activeDraft().tree
  $('project-name').textContent = (project?.name || (thread ? '未分类' : 'Alma')) + (bound ? ` · ${bound.branch}` : '')
  $('project-name').title = bound ? `${bound.branch} · ${bound.path}` : ''
  $('title').textContent = thread?.title || '新对话'
  $('title').title = thread?.title || ''
  const label = $('run-label')
  label.textContent = state.online === null ? '连接中' : status === '离线' ? '离线' : busy() ? '运行中' : ({ done: '已完成', error: '执行失败', stopped: '已停止' }[status] || (thread ? '就绪' : '新会话'))
  label.dataset.state = busy() ? 'running' : status || ''
  label.title = state.run?.error || ''
  $('thread-actions').hidden = !thread
  $('open-native-quick').hidden = !thread || !/Mac/.test(navigator.platform)
  // The project button belongs to whichever project the header names, and needs no thread.
  const projectId = thread?.workspaceId || state.project || project?.id || ''
  $('project-info').hidden = !projectId
  $('open-project').hidden = !projectId
  $('favorite').textContent = thread?.favorite ? '取消收藏' : '收藏'
  $('pin-favorite').hidden = !thread?.favorite
  $('pin-favorite').textContent = thread?.favoritePinned ? '取消置顶收藏' : '置顶收藏'
  $('pin-sidebar').textContent = thread?.pinSlot ? '取消侧栏固定' : '固定到侧栏'
  $('new-chat-quick').hidden = !thread
}

function modelName(key) {
  return state.models.find(model => model.key === key)?.name || key
}

function renderModels() {
  const choice = activeDraft().model ?? (!state.selected ? state.defaultModel : '')
  const selectedModel = selectedThread()?.model
  const query = $('model-search').value
  renderGroupedModels({
    container: $('models'),
    models: state.models,
    choice,
    selectedModel,
    modelName,
    query,
    error: state.modelError,
    make,
    button,
    onSelect: key => {
      setDraft(draftKey(), { model: key })
      togglePicker(false)
      renderComposer()
      draft.focus()
    }
  })
}

function togglePicker(open) {
  $('model-picker').hidden = !open
  $('choose-model').setAttribute('aria-expanded', String(open))
  if (open) {
    $('model-search').value = ''
    renderModels()
    $('model-search').focus()
    if (!state.models.length || state.modelError) void refreshModels()
  }
}

function toggleThreadMenu(open) {
  $('thread-menu').hidden = !open
  $('thread-actions').setAttribute('aria-expanded', String(open))
  if (!open) disarmThreadDelete()
}

// Deleting a conversation is a two-click action in this frame (a sandboxed panel has no confirm
// dialog). The first click only arms the menu item and explains where the thread goes; leaving the
// menu or waiting four seconds puts it back.
let threadDeleteArmed = false
let threadDeleteTimer
function disarmThreadDelete() {
  threadDeleteArmed = false
  clearTimeout(threadDeleteTimer)
  const item = $('delete-thread')
  item.textContent = '删除会话'
  item.classList.remove('danger')
  $('thread-delete-note').hidden = true
}

function armThreadDelete() {
  threadDeleteArmed = true
  const item = $('delete-thread')
  item.textContent = '确认删除'
  item.classList.add('danger')
  $('thread-delete-note').hidden = false
  clearTimeout(threadDeleteTimer)
  threadDeleteTimer = setTimeout(disarmThreadDelete, 4000)
}

async function requestDeleteThread() {
  const thread = selectedThread()
  if (!thread) return
  if (!threadDeleteArmed) {
    armThreadDelete()
    return
  }
  disarmThreadDelete()
  toggleThreadMenu(false)
  try {
    await call('alma.thread.delete', { threadId: thread.id })
    // `forgetThread` carries the unsent draft to the project's new-chat key, clears the view and
    // applies the same directory cleanup a thread Alma no longer lists already gets.
    forgetThread(thread.id, '已移到回收站，可在回收站恢复。', false)
  } catch (error) { showFeedback(errorText(error), true) }
}

// Alma's own thread flags. Favorites and their pins are written through PUT /api/threads/:id; the
// three sidebar slots through PUT /api/threads/:id/sidebar-pin. Both keep `updatedAt` untouched.
async function toggleFavorite() {
  const thread = selectedThread()
  if (!thread) return
  toggleThreadMenu(false)
  try {
    const updated = await call('alma.thread.favorite', { threadId: thread.id, favorite: !thread.favorite })
    replaceThread(updated)
    showFeedback(updated.favorite ? `已收藏：${updated.title}` : `已取消收藏：${updated.title}`)
  } catch (error) { showFeedback(errorText(error), true) }
}

async function toggleFavoritePin() {
  const thread = selectedThread()
  if (!thread) return
  toggleThreadMenu(false)
  const pinned = !thread.favoritePinned
  const order = pinned ? state.catalog.threads.reduce((max, item) =>
    item.favorite && item.favoritePinned ? Math.max(max, item.favoriteOrder || 0) : max, 0) + 1 : null
  try {
    const updated = await call('alma.thread.favoritePin', { threadId: thread.id, pinned, order })
    replaceThread(updated)
    showFeedback(pinned ? `已置顶收藏：${updated.title}` : `已取消置顶收藏：${updated.title}`)
  } catch (error) { showFeedback(errorText(error), true) }
}

async function toggleSidebarPin() {
  const thread = selectedThread()
  if (!thread) return
  toggleThreadMenu(false)
  try {
    let slot = null
    if (!thread.pinSlot) {
      const used = new Set(state.catalog.threads.filter(item => item.pinSlot).map(item => item.pinSlot))
      slot = [1, 2, 3].find(value => !used.has(value))
      // Alma offers a slot picker when all three are taken; the Workbench asks to unpin one first.
      if (!slot) throw new Error('侧栏已固定 3 个会话，请先取消一个')
    }
    const updated = await call('alma.thread.sidebarPin', { threadId: thread.id, slot })
    replaceThread(updated)
    showFeedback(updated.pinSlot ? `已固定到侧栏：${updated.title}` : `已取消侧栏固定：${updated.title}`)
  } catch (error) { showFeedback(errorText(error), true) }
}

function fitDraft() {
  draft.style.height = 'auto'
  draft.style.height = `${Math.min(draft.scrollHeight, 180)}px`
}

// Attachments: the frame cannot open a file dialog or read bytes (its request lane is 64 KiB), so the
// composer takes local paths. The worker inspects them and, on send, reads and uploads the bytes;
// here they are chips with a thumbnail for an image.
function pendingAttachmentsCount(key = draftKey()) {
  return state.attachPending.get(key) || 0
}

function beginAttachPending(key) {
  if (!key) return
  state.attachPending.set(key, pendingAttachmentsCount(key) + 1)
  renderComposer()
}

function endAttachPending(key) {
  if (!key) return
  const next = pendingAttachmentsCount(key) - 1
  if (next > 0) state.attachPending.set(key, next)
  else state.attachPending.delete(key)
  renderComposer()
}

function setAttachments(list) {
  state.attach[draftKey()] = list
  renderAttachments()
  renderComposer()
}

async function attachPaths(paths, ctx = { draftKey: draftKey(), selectionVersion: state.selectionVersion }) {
  const targetKey = ctx.draftKey
  const targetVersion = ctx.selectionVersion
  const isCurrent = () => targetKey === draftKey() && targetVersion === state.selectionVersion
  if (!isCurrent()) return false
  const current = activeAttachments()
  const unique = paths.map(p => String(p || '').trim()).filter(p => p && !current.some(item => item.path === p))
  if (!unique.length) return false
  const remaining = Math.max(0, 10 - current.length)
  if (!remaining) { showFeedback('一次最多附加 10 个文件', true); return false }
  beginAttachPending(targetKey)
  try {
    const result = await call('alma.attachment.inspect', { paths: unique.slice(0, remaining) })
    if (!isCurrent()) return false
    const added = Array.isArray(result?.attachments) ? result.attachments : []
    if (added.length) setAttachments([...activeAttachments(), ...added].slice(0, 10))
    const problem = result?.problems?.[0]
    if (problem) showFeedback(problem.error || '部分文件无法附加', true)
    return added.length > 0
  } catch (error) {
    if (isCurrent()) showFeedback(errorText(error), true)
    return false
  } finally {
    endAttachPending(targetKey)
  }
}

async function stageClipboardImage({ name, mediaType, base64, ctx }) {
  const targetKey = ctx?.draftKey ?? draftKey()
  const targetVersion = ctx?.selectionVersion ?? state.selectionVersion
  const isCurrent = () => targetKey === draftKey() && targetVersion === state.selectionVersion
  if (!isCurrent()) return false
  if (activeAttachments().length >= 10) { showFeedback('一次最多附加 10 个文件', true); return false }
  const chunkChars = 32768
  const total = Math.max(1, Math.ceil(base64.length / chunkChars))
  let token = ''
  beginAttachPending(targetKey)
  try {
    let staged = null
    for (let i = 0; i < total; i++) {
      if (!isCurrent()) {
        if (token) void call('alma.attachment.unstage', { token }).catch(() => {})
        return false
      }
      const chunk = base64.slice(i * chunkChars, (i + 1) * chunkChars)
      staged = await call('alma.attachment.stage', {
        name,
        mediaType,
        base64: chunk,
        ...(token && { token }),
        chunkIndex: i,
        chunkCount: total
      })
      if (staged?.token) token = staged.token
    }
    if (!staged?.token || staged.partial) return false
    if (!isCurrent() || activeAttachments().length >= 10) {
      void call('alma.attachment.unstage', { token: staged.token }).catch(() => {})
      return false
    }
    setAttachments([...activeAttachments(), { token: staged.token, name: staged.name, size: staged.size, kind: 'image', mediaType: staged.mediaType }])
    showFeedback(`已暂存剪贴板图片：${staged.name}`)
    return true
  } catch (error) {
    if (token) void call('alma.attachment.unstage', { token }).catch(() => {})
    if (isCurrent()) {
      showFeedback(`剪贴板图片暂存失败：${errorText(error)}`, true)
    }
    return false
  } finally {
    endAttachPending(targetKey)
  }
}

async function addAttachment() {
  const input = $('attach-path')
  const path = input.value.trim()
  if (!path) { input.focus(); return }
  const targetKey = draftKey()
  const targetVersion = state.selectionVersion
  const isCurrent = () => targetKey === draftKey() && targetVersion === state.selectionVersion
  const current = activeAttachments()
  if (current.some(item => item.path === path)) { input.value = ''; return }
  if (current.length >= 10) { $('attach-error').hidden = false; $('attach-error').textContent = '一次最多附加 10 个文件'; return }
  $('attach-error').hidden = true
  $('attach-add').disabled = true
  beginAttachPending(targetKey)
  try {
    const result = await call('alma.attachment.inspect', { paths: [path] })
    if (!isCurrent()) return
    const found = result?.attachments?.[0]
    const problem = result?.problems?.[0]
    if (problem || !found) {
      $('attach-error').hidden = false
      $('attach-error').textContent = problem?.error || '无法附加这个文件'
      return
    }
    if (activeAttachments().length >= 10) {
      $('attach-error').hidden = false
      $('attach-error').textContent = '一次最多附加 10 个文件'
      return
    }
    setAttachments([...activeAttachments(), found])
    input.value = ''
    toggleAttach(false)
  } catch (error) {
    if (isCurrent()) {
      $('attach-error').hidden = false
      $('attach-error').textContent = errorText(error)
    }
  } finally {
    endAttachPending(targetKey)
    $('attach-add').disabled = false
  }
}

function removeAttachment(target) {
  if (target?.token) void call('alma.attachment.unstage', { token: target.token }).catch(() => {})
  setAttachments(activeAttachments().filter(item => target?.token ? item.token !== target.token : item.path !== (target?.path ?? target)))
}

// A local image has no gallery URL yet, so its chip shows a type glyph and its name. After a send the
// transcript draws it from the gallery like any other image in the thread.
function attachmentChip(item) {
  const chip = make('div', '', 'attachment-chip')
  chip.append(make('span', item.kind === 'image' ? '▧' : '▤', 'attachment-icon'))
  chip.append(make('span', item.name, 'attachment-name'))
  chip.append(make('span', `${Math.max(1, Math.round(item.size / 1024))} KB`, 'attachment-size'))
  const remove = button('×', 'attachment-remove', () => removeAttachment(item))
  remove.setAttribute('aria-label', `移除 ${item.name}`)
  chip.append(remove)
  return chip
}

function renderAttachments() {
  const list = activeAttachments()
  const container = $('attachments')
  container.hidden = !list.length
  container.replaceChildren(...list.map(attachmentChip))
}

function toggleAttach(open) {
  $('attach-form').hidden = !open
  $('attach').setAttribute('aria-expanded', String(open))
  if (open) { $('attach-error').hidden = true; $('attach-path').focus() }
}

function renderComposer() {
  renderWorkStrip()
  const model = activeDraft().model ?? (!state.selected ? state.defaultModel : '')
  const current = model || selectedThread()?.model || state.lastModel
  const attachBusy = pendingAttachmentsCount(draftKey()) > 0
  const sendingHere = state.sending && state.sendingKey === draftKey() && state.sendingVersion === state.selectionVersion
  draft.readOnly = sendingHere
  $('model-label').textContent = modelName(current) || 'Alma 默认模型'
  $('choose-model').title = model ? `本轮使用 ${model}` : current || '选择本轮模型'
  $('choose-model').disabled = !state.initialized || sendingHere
  $('attach').disabled = !state.initialized || sendingHere
  $('send').disabled = !state.initialized || state.online !== true || state.sending || attachBusy || busy()
    || (!draft.value.trim() && !activeAttachments().length)
  $('send').firstChild.textContent = sendingHere ? '发送中 ' : attachBusy ? '处理附件… ' : '发送 '
  $('stop').hidden = !state.selected || !busy()
  $('stop').disabled = state.online !== true
  const feedback = $('feedback')
  const runError = state.run?.state === 'error' ? state.run.error || 'Alma 未完成这轮回复' : ''
  feedback.hidden = !state.feedback && !runError
  feedback.textContent = state.feedback || runError
  feedback.dataset.tone = state.feedbackError || (!state.feedback && runError) ? 'error' : 'info'
  renderContext()
}

// Context usage: how full the thread is for the model it would run with. It lives in the composer
// hint, opens a small panel with the numbers, and offers Alma's own manual compaction.
// Token counts: a context window is millions at most, but a month of usage runs to billions, so the
// same compact form goes one step further there.
const formatTokens = value => value >= 1e9
  ? `${(value / 1e9).toFixed(value >= 10e9 ? 0 : 1)}B`
  : value >= 1e6
    ? `${(value / 1e6).toFixed(value >= 10e6 ? 0 : 1)}M`
    : value >= 1000 ? `${Math.round(value / 1000)}K` : String(value)

function toggleContextPanel(open = $('context-panel').hidden) {
  state.contextOpen = open && !!state.context
  $('context-panel').hidden = !state.contextOpen
  $('context-usage').setAttribute('aria-expanded', String(state.contextOpen))
}

function renderContext() {
  const usage = state.context
  const button = $('context-usage')
  button.hidden = !usage
  if (usage) {
    const percent = usage.usagePercent >= 10 ? Math.round(usage.usagePercent) : Math.round(usage.usagePercent * 10) / 10
    $('context-percent').textContent = `${percent}%`
    button.title = `上下文已用 ${formatTokens(usage.totalTokens)} / ${formatTokens(usage.contextWindow)} tokens`
    button.dataset.level = usage.usagePercent >= 90 ? 'high' : usage.usagePercent >= 70 ? 'warm' : ''
    $('context-total').textContent = `${formatTokens(usage.totalTokens)} tokens`
    $('context-window').textContent = `${formatTokens(usage.contextWindow)} tokens`
    $('context-reserve').textContent = `${formatTokens(usage.outputReserve)} tokens`
  } else {
    toggleContextPanel(false)
  }
  $('compact-thread').disabled = state.compacting || busy()
  $('compact-menu').disabled = state.compacting || busy()
  $('compact-thread').textContent = state.compacting ? '正在压缩…' : '压缩上下文'
}

async function refreshContext() {
  const thread = selectedThread()
  if (!thread?.id) {
    state.context = null
    state.contextKey = ''
    renderContext()
    return
  }
  // The draft's choice wins, then the thread row the history just read, then the catalog's copy.
  const model = activeDraft().model || (state.current?.id === thread.id ? state.current.model : '') || thread.model || ''
  const key = `${thread.id}|${model}`
  state.contextKey = key
  try {
    const usage = await call('alma.thread.context', { threadId: thread.id, ...(model && { model }) })
    if (state.contextKey !== key) return
    state.context = usage
  } catch {
    // An Alma without the endpoint, or a thread it no longer has: the meter simply stays hidden.
    if (state.contextKey !== key) return
    state.context = null
  }
  renderContext()
}

async function compactThread() {
  const thread = selectedThread()
  if (!thread || state.compacting) return
  if (busy()) {
    showFeedback('会话正在运行，结束后再压缩', true)
    return
  }
  toggleContextPanel(false)
  toggleThreadMenu(false)
  state.compacting = true
  renderContext()
  showFeedback('正在压缩上下文…')
  try {
    const result = await call('alma.thread.compact', { threadId: thread.id }, { timeoutMs: 120000 })
    if (result.success) {
      showFeedback(`已压缩 ${result.compactedCount} 条消息，节省约 ${formatTokens(result.savedTokens)} tokens`)
      await syncThread()
      void refreshContext()
    } else if (result.code === 'nothing_to_compact') {
      // A normal outcome for a short thread, not a failure.
      showFeedback('没有可压缩的内容')
    } else {
      showFeedback(result.error || '压缩没有完成', true)
    }
  } catch (error) {
    showFeedback(errorText(error), true)
  } finally {
    state.compacting = false
    renderContext()
  }
}

// Supervision: what Alma is doing inside the selected thread right now. Read-only — the worker maps
// run status, diff stats, recent file writes, live subagents and missions into one bounded shape.
const activityLimits = { files: 20, subagents: 10, missions: 5 }
const activityRunning = activity => !!activity && Boolean(
  activity.busy || activity.generating || activity.backgroundShells || activity.backgroundTasks
  || activity.queuedSteers || activity.pendingResumes || activity.goalRunning
)
// The chip only appears when there is something to supervise: work in progress, a diff, a list, or
// a goal or loop the person can act on.
const activityVisible = activity => !!activity && (activityRunning(activity)
  || activity.diff?.filesChanged > 0
  || activity.files?.length > 0 || activity.subagents?.length > 0 || activity.missions?.length > 0
  || Boolean(activity.goal) || Boolean(activity.loop))

function toggleActivityPanel(open = $('activity-panel').hidden) {
  state.activityOpen = Boolean(open)
  if (!state.activityOpen) {
    state.activityGoalClear = false
    state.activityLoopStop = false
    state.activityGoalEditing = false
  }
  if (state.activityOpen) renderActivityPanel()
  $('activity-panel').hidden = !state.activityOpen
  $('activity-usage').setAttribute('aria-expanded', String(state.activityOpen))
  if (state.activityOpen) void refreshActivity()
}

function renderActivity() {
  renderWorkStrip()
  const activity = state.activity
  const button = $('activity-usage')
  const visible = activityVisible(activity) || Boolean(state.activityError)
  button.hidden = !visible
  if (!visible) {
    toggleActivityPanel(false)
    return
  }
  const running = activityRunning(activity)
  const changed = activity?.diff?.filesChanged || 0
  $('activity-label').textContent = `${running ? '运行中' : '运行'}${changed > 0 ? ` · 改动 ${changed}` : ''}`
  button.dataset.level = running ? 'busy' : ''
  if (state.activityOpen) renderActivityPanel()
}

const activityRow = (...children) => {
  const row = make('div', '', 'activity-row')
  row.append(...children)
  return row
}

// A panel action: compact, disabled while another write is in flight, and visibly armed after the
// first click of a two-click action.
function activityAction(label, className, action, options = {}) {
  const element = button(label, `activity-action${className ? ` ${className}` : ''}`, action)
  if (options.disabled) element.disabled = true
  if (options.armed) {
    element.classList.add('armed')
    element.dataset.confirm = 'true'
  }
  return element
}

// The goal's state line. Alma's own `active` stays true for a paused goal, so pause and achievement
// are checked first.
const activityGoalState = goal => goal.paused ? '已暂停' : goal.achieved ? '已达成' : goal.active ? '运行中' : '已停止'

async function writeGoalPaused(paused) {
  const thread = selectedThread()
  if (!thread?.id || state.activityWriting) return
  state.activityWriting = true
  renderActivityPanel()
  try {
    await call('alma.thread.goal.paused', { threadId: thread.id, paused })
    showFeedback(paused ? '已暂停目标' : '已继续目标')
    await refreshActivity()
  } catch (error) {
    showFeedback(errorText(error), true)
  } finally {
    state.activityWriting = false
    if (state.activityOpen) renderActivityPanel()
  }
}

async function writeGoalClear() {
  const thread = selectedThread()
  if (!thread?.id || state.activityWriting) return
  state.activityWriting = true
  state.activityGoalClear = false
  renderActivityPanel()
  try {
    await call('alma.thread.goal.clear', { threadId: thread.id })
    showFeedback('已清除目标')
    await refreshActivity()
  } catch (error) {
    showFeedback(errorText(error), true)
  } finally {
    state.activityWriting = false
    if (state.activityOpen) renderActivityPanel()
  }
}

async function writeLoopStop() {
  const thread = selectedThread()
  if (!thread?.id || state.activityWriting) return
  state.activityWriting = true
  state.activityLoopStop = false
  renderActivityPanel()
  try {
    await call('alma.thread.loop.stop', { threadId: thread.id })
    showFeedback('已停止循环')
    await refreshActivity()
  } catch (error) {
    showFeedback(errorText(error), true)
  } finally {
    state.activityWriting = false
    if (state.activityOpen) renderActivityPanel()
  }
}

// Set a first goal. Alma starts a turn as soon as it creates one, so the panel says so and keeps the
// typed text until the write succeeds.
async function writeGoalSet() {
  const thread = selectedThread()
  if (!thread?.id || state.activityWriting) return
  state.activityWriting = true
  renderActivityPanel()
  try {
    await call('alma.thread.goal.set', { threadId: thread.id, condition: state.activityGoalDraft.trim() })
    state.activityGoalDraft = ''
    showFeedback('已设定目标')
    await refreshActivity()
  } catch (error) {
    showFeedback(errorText(error), true)
  } finally {
    state.activityWriting = false
    if (state.activityOpen) renderActivityPanel()
  }
}

// Replace the condition of the goal that already exists; Alma starts no turn for an edit.
async function writeGoalEdit() {
  const thread = selectedThread()
  if (!thread?.id || state.activityWriting) return
  state.activityWriting = true
  renderActivityPanel()
  try {
    await call('alma.thread.goal.set', { threadId: thread.id, condition: state.activityGoalDraft.trim(), edit: true })
    state.activityGoalEditing = false
    state.activityGoalDraft = ''
    showFeedback('已修改目标')
    await refreshActivity()
  } catch (error) {
    showFeedback(errorText(error), true)
  } finally {
    state.activityWriting = false
    if (state.activityOpen) renderActivityPanel()
  }
}

// Start a loop. The interval is rejected here, before any request, unless it is a whole number
// inside Alma's own range of one minute to one day.
async function writeLoopStart() {
  const thread = selectedThread()
  if (!thread?.id || state.activityWriting) return
  const value = Number(state.activityLoopMinutes)
  const intervalMs = value * (state.activityLoopUnit === 'hour' ? 3600000 : 60000)
  if (!Number.isInteger(value) || intervalMs < 60000 || intervalMs > 86400000) {
    showFeedback('间隔需在 1 分钟到 24 小时之间', true)
    return
  }
  state.activityWriting = true
  renderActivityPanel()
  try {
    await call('alma.thread.loop.start', {
      threadId: thread.id,
      prompt: state.activityLoopDraft.trim(),
      intervalMs
    })
    state.activityLoopDraft = ''
    showFeedback('已启动循环')
    await refreshActivity()
  } catch (error) {
    showFeedback(errorText(error), true)
  } finally {
    state.activityWriting = false
    if (state.activityOpen) renderActivityPanel()
  }
}

// The three small forms share one look. Each keeps its text in state while the person types, so a
// refresh does not steal the focus or the draft.
function activityForm() {
  return make('div', '', 'activity-form')
}

function activityTextarea(placeholder, value, size) {
  const area = make('textarea')
  area.placeholder = placeholder
  area.value = value
  area.rows = size
  return area
}

// 目标 with no goal: a condition and one button. Submitting starts Alma's turn immediately.
function goalCreateForm() {
  const form = activityForm()
  const area = activityTextarea('描述目标达成的条件', state.activityGoalDraft, 3)
  area.addEventListener('input', () => { state.activityGoalDraft = area.value })
  const row = make('div', '', 'activity-form-row')
  row.append(activityAction('设定目标', '', () => void writeGoalSet(), { disabled: state.activityWriting }))
  form.append(area, make('div', '设定后 Alma 会立即开始工作', 'activity-hint'), row)
  return form
}

// 目标 editing: the same textarea, prefilled with the condition, and save/cancel.
function goalEditForm() {
  const form = activityForm()
  const area = activityTextarea('描述目标达成的条件', state.activityGoalDraft, 3)
  area.addEventListener('input', () => { state.activityGoalDraft = area.value })
  const row = make('div', '', 'activity-form-row')
  row.append(
    activityAction('保存', '', () => void writeGoalEdit(), { disabled: state.activityWriting }),
    activityAction('取消', '', () => {
      state.activityGoalEditing = false
      state.activityGoalDraft = ''
      renderActivityPanel()
    }, { disabled: state.activityWriting })
  )
  form.append(area, row)
  return form
}

// 循环 with no running loop: a prompt, an interval in whole minutes or hours, and one button.
function loopCreateForm() {
  const form = activityForm()
  const area = activityTextarea('循环要做什么', state.activityLoopDraft, 3)
  area.addEventListener('input', () => { state.activityLoopDraft = area.value })
  const row = make('div', '', 'activity-form-row')
  const amount = make('input')
  amount.type = 'number'
  amount.min = '1'
  amount.max = '1440'
  amount.step = '1'
  amount.value = String(state.activityLoopMinutes)
  amount.setAttribute('aria-label', '间隔')
  amount.addEventListener('input', () => { state.activityLoopMinutes = amount.value })
  const unit = make('select')
  for (const [value, label] of [['minute', '分钟'], ['hour', '小时']]) {
    const option = make('option', label)
    option.value = value
    unit.append(option)
  }
  unit.value = state.activityLoopUnit
  unit.setAttribute('aria-label', '间隔单位')
  unit.addEventListener('change', () => { state.activityLoopUnit = unit.value })
  row.append(amount, unit, activityAction('启动循环', '', () => void writeLoopStart(), { disabled: state.activityWriting }))
  form.append(area, row, make('div', '首次运行在一个间隔之后', 'activity-hint'))
  return form
}

// The popover re-renders on every poll. Keep the caret in a form field and the scroll position, so
// typing a goal or a loop is not interrupted every four seconds.
function activityFocus() {
  const panel = $('activity-panel')
  const active = document.activeElement
  if (!active || !panel.contains(active) || !['TEXTAREA', 'INPUT', 'SELECT'].includes(active.tagName)) return null
  return {
    tag: active.tagName,
    label: active.getAttribute('aria-label') || active.getAttribute('placeholder') || '',
    start: active.selectionStart,
    end: active.selectionEnd,
    scrollTop: panel.scrollTop
  }
}

function restoreActivityFocus(panel, saved) {
  if (!saved) return
  const next = [...panel.querySelectorAll('textarea, input, select')].find(node =>
    node.tagName === saved.tag && (node.getAttribute('aria-label') || node.getAttribute('placeholder') || '') === saved.label)
  panel.scrollTop = saved.scrollTop
  if (!next) return
  next.focus()
  try { next.setSelectionRange(saved.start, saved.end) } catch { /* number and select fields have no selection */ }
}

function renderActivityPanel() {
  const panel = $('activity-panel')
  if (state.activityError) {
    panel.replaceChildren(
      make('div', `运行状态读取失败：${state.activityError}`, 'activity-error'),
      button('重试', 'activity-retry', () => void refreshActivity())
    )
    return
  }
  const activity = state.activity
  if (!activity) {
    panel.replaceChildren(make('div', state.activityLoading ? '读取中…' : '暂无运行信息', 'activity-empty'))
    return
  }
  const nodes = []
  const section = (heading, truncatedKey, rows) => {
    if (!rows.length) return
    const label = truncatedKey && activity.truncated?.[truncatedKey]
      ? `${heading}（仅显示最近 ${activityLimits[truncatedKey]} 条）`
      : heading
    const wrap = make('div', '', 'activity-section')
    wrap.append(make('div', label, 'activity-heading'), ...rows)
    nodes.push(wrap)
  }
  const status = []
  if (activity.state) status.push(activityRow(make('span', '状态 '), activity.state))
  for (const [label, count] of [
    ['后台命令', activity.backgroundShells], ['后台任务', activity.backgroundTasks],
    ['排队消息', activity.queuedSteers], ['待恢复', activity.pendingResumes]
  ]) if (count > 0) status.push(activityRow(make('span', `${label} `), String(count)))
  if (activity.goalRunning) status.push(activityRow(make('span', '目标循环 '), '运行中'))
  if (activity.endedAt) status.push(activityRow(make('span', '结束于 '), activity.endedAt))
  section('状态', null, status)
  // 目标: a goal's condition and actions, or a form that creates one. The edit flag is dropped once
  // the goal is gone, so a stale editor never writes to a thread the panel no longer shows.
  const goal = activity.goal
  if (!goal) {
    state.activityGoalClear = false
    state.activityGoalEditing = false
  }
  if (goal) {
    const rows = [
      state.activityGoalEditing ? goalEditForm() : activityRow(goal.condition),
      activityRow(make('span', '状态 '), activityGoalState(goal))
    ]
    if (goal.turnsEvaluated > 0 || goal.tokensSpent > 0) {
      rows.push(activityRow(`第 ${goal.turnsEvaluated} 次评估 · ${goal.tokensSpent} tokens`))
    }
    if (goal.lastReason) rows.push(activityRow(make('small', goal.lastReason)))
    const actions = []
    if (goal.active && !goal.paused) {
      actions.push(activityAction('暂停目标', '', () => void writeGoalPaused(true), { disabled: state.activityWriting }))
    } else if (goal.paused) {
      actions.push(activityAction('继续目标', '', () => void writeGoalPaused(false), { disabled: state.activityWriting }))
    }
    if (!state.activityGoalEditing) {
      actions.push(activityAction('修改条件', '', () => {
        state.activityGoalEditing = true
        state.activityGoalDraft = goal.condition
        renderActivityPanel()
      }, { disabled: state.activityWriting }))
    }
    actions.push(activityAction(state.activityGoalClear ? '确认清除目标' : '清除目标', 'activity-danger', () => {
      if (!state.activityGoalClear) {
        state.activityGoalClear = true
        renderActivityPanel()
        return
      }
      void writeGoalClear()
    }, { disabled: state.activityWriting, armed: state.activityGoalClear }))
    const actionRow = make('div', '', 'activity-actions')
    actionRow.append(...actions)
    rows.push(activityRow(actionRow))
    section('目标', null, rows)
  } else {
    section('目标', null, [goalCreateForm()])
  }
  // 循环: a running timer's prompt, cadence and iterations with a two-click stop, or a form that
  // starts one. A stopped loop reads as no loop and offers the form again.
  const loop = activity.loop
  if (!loop || !loop.active) state.activityLoopStop = false
  if (loop?.active) {
    const rows = [
      activityRow(loop.prompt),
      activityRow(`每 ${loop.interval} · 已运行 ${loop.iterations} 次`)
    ]
    if (loop.stopReason) rows.push(activityRow(make('small', loop.stopReason)))
    const actionRow = make('div', '', 'activity-actions')
    actionRow.append(activityAction(state.activityLoopStop ? '确认停止循环' : '停止循环', 'activity-danger', () => {
      if (!state.activityLoopStop) {
        state.activityLoopStop = true
        renderActivityPanel()
        return
      }
      void writeLoopStop()
    }, { disabled: state.activityWriting, armed: state.activityLoopStop }))
    rows.push(activityRow(actionRow))
    section('循环', null, rows)
  } else {
    section('循环', null, [loopCreateForm()])
  }
  if (activity.diff.filesChanged > 0) {
    section('文件改动', null, [activityRow(`+${activity.diff.additions} −${activity.diff.deletions}，${activity.diff.filesChanged} 个文件`)])
  }
  const writes = new Map()
  for (const file of activity.files) {
    const previous = writes.get(file.filePath)
    if (!previous) writes.set(file.filePath, { file, count: 1 })
    else {
      previous.count++
      if (file.at > previous.file.at) previous.file = file
    }
  }
  section('最近写入', 'files', [...writes.values()].map(({ file, count }) => {
    const link = button(file.filePath, 'review-link', () => {
      toggleActivityPanel(false)
      $('activity-usage').focus()
      void review.show({ path: file.filePath })
    })
    const row = activityRow(make('span', file.type === 'edit' ? '编辑 ' : '写入 '), link)
    if (count > 1) row.append(make('small', ` · ${count} 次`))
    else if (file.bytes !== null) row.append(make('small', ` ${file.bytes} B`))
    return row
  }))
  section('正在运行的子代理', 'subagents', activity.subagents.map(item => activityRow(
    make('span', `${item.taskId} `),
    item.preview,
    activityAction('查看', '', event => openAgentTask(item.taskId, event.currentTarget))
  )))
  section('任务编队', 'missions', activity.missions.map(mission => activityRow(
    `${mission.title} · ${mission.status} · 运行 ${mission.totalRuns}（完成 ${mission.completedRuns} / 失败 ${mission.failedRuns} / 活跃 ${mission.activeRuns}）`
    + (mission.latestAgent ? ` · ${mission.latestAgent}` : '')
  )))
  // 待办: Alma's own TodoWrite list, drawn last and read-only. A failed read empties only this
  // section, with a retry that re-reads just the todos.
  if (state.activityTodosError) {
    const retry = activityAction('重试', '', () => void refreshTodos(), { disabled: state.activityTodosLoading })
    const wrap = make('div', '', 'activity-section')
    wrap.append(make('div', '待办', 'activity-heading'), activityRow(make('span', '待办读取失败 '), retry))
    nodes.push(wrap)
  } else if (state.activityTodos?.total > 0) {
    const todos = state.activityTodos
    const wrap = make('div', '', 'activity-section')
    wrap.append(make('div', `待办 ${todos.total} · 已完成 ${todos.completed}`, 'activity-heading'))
    for (const todo of todos.todos) {
      const mark = todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '▶' : '·'
      wrap.append(activityRow(make('span', `${mark} `), todo.content))
    }
    nodes.push(wrap)
  }
  const savedFocus = activityFocus()
  panel.replaceChildren(...(nodes.length ? nodes : [make('div', '暂无运行信息', 'activity-empty')]))
  restoreActivityFocus(panel, savedFocus)
}

// A draft belongs to the thread it was typed in; leaving that thread discards it, so a goal typed
// in one thread can never be submitted from another one's popover.
function clearActivityDrafts() {
  state.activityGoalEditing = false
  state.activityGoalDraft = ''
  state.activityLoopDraft = ''
  state.activityLoopMinutes = 10
  state.activityLoopUnit = 'minute'
}

async function refreshActivity() {
  const thread = selectedThread()
  if (!thread?.id) {
    state.activity = null
    state.activityKey = ''
    state.activitySeen = false
    state.activityError = ''
    state.activityOpen = false
    state.activityGoalClear = false
    state.activityLoopStop = false
    clearActivityDrafts()
    state.activityTodos = null
    state.activityTodosError = ''
    state.activityTodosLoading = false
    renderActivity()
    return
  }
  const key = thread.id
  // A different thread's data never carries over: the chip starts from nothing on a switch.
  if (state.activityKey !== key) {
    state.activity = null
    state.activityKey = key
    state.activitySeen = false
    state.activityError = ''
    state.activityOpen = false
    state.activityGoalClear = false
    state.activityLoopStop = false
    clearActivityDrafts()
    state.activityTodos = null
    state.activityTodosError = ''
    state.activityTodosLoading = false
    $('activity-panel').hidden = true
    $('activity-usage').setAttribute('aria-expanded', 'false')
  }
  if (state.activityBusy) {
    // A read for another thread is in flight: ask for this one as soon as it lands.
    state.activityAgain = true
    return
  }
  state.activityBusy = true
  state.activityLoading = true
  renderActivity()
  try {
    const activity = await call('alma.thread.activity', { threadId: key })
    if (state.activityKey !== key || state.selected !== key) return
    state.activity = activity
    state.activitySeen = true
    state.activityError = ''
    // Todos are their own request: a failure there never fails the panel, only that section.
    void refreshTodos(key)
  } catch (error) {
    if (state.activityKey !== key || state.selected !== key) return
    state.activityError = errorText(error)
  } finally {
    state.activityBusy = false
    state.activityLoading = false
    if (state.activityKey === key && state.selected === key) renderActivity()
    // The thread moved while the read was out: read the new one now rather than at the next beat.
    if (state.activityAgain) {
      state.activityAgain = false
      if (state.selected && state.activityKey !== key) void refreshActivity()
    }
  }
}

// The thread's TodoWrite list. Read-only and separate from the activity request, so its failure
// leaves every other section as it was and offers a retry that asks for nothing else.
async function refreshTodos(key = state.activityKey) {
  if (!key || state.selected !== key) return
  state.activityTodosLoading = true
  // Keep any error row visible but disabled while the retry is in flight.
  if (state.activityOpen) renderActivityPanel()
  try {
    const todos = await call('alma.thread.todos', { threadId: key })
    if (state.activityKey !== key || state.selected !== key) return
    state.activityTodos = todos
    state.activityTodosError = ''
  } catch (error) {
    if (state.activityKey !== key || state.selected !== key) return
    state.activityTodos = null
    state.activityTodosError = errorText(error)
  } finally {
    state.activityTodosLoading = false
    if (state.activityKey === key && state.selected === key && state.activityOpen) renderActivityPanel()
  }
}

// Approvals: Alma's own tool-approval channel, drawn above the composer. A request may belong to a
// thread this frame is not showing; it is still listed, with a way to switch to it.
function applyApprovalList(list) {
  state.approvals = new Map((Array.isArray(list) ? list : [])
    .filter(item => item && typeof item.requestId === 'string')
    .map(item => [item.requestId, item]))
  renderApprovals()
}

async function refreshApprovals() {
  try {
    applyApprovalList(await call('alma.approvals'))
    state.approvalsError = ''
  } catch (error) {
    // Alma older than the approval endpoint has none; that is not an error worth a banner. Every other
    // failure is shown, because a request waiting in Alma would otherwise leave no trace here.
    state.approvalsError = /404|not found|未知请求|unknown request/i.test(errorText(error)) ? '' : errorText(error)
  }
  renderApprovals()
}

function approvalThread(approval) {
  if (!approval.threadId) return null
  if (state.current?.id === approval.threadId) return state.current
  return state.catalog.threads.find(item => item.id === approval.threadId) || null
}

function renderApprovals() {
  updateProjectThreads()
  const container = $('approvals')
  // An armed "remember" belongs to a request; once that request is settled (here or elsewhere) the
  // confirmation disappears with its card. The same holds for an armed denial reason.
  if (state.approvalRemember && !state.approvals.has(state.approvalRemember.requestId)) state.approvalRemember = null
  if (state.approvalDeny && !state.approvals.has(state.approvalDeny.requestId)) state.approvalDeny = null
  const list = [...state.approvals.values()]
  if (!list.length && !state.approvalsError) {
    container.hidden = true
    container.replaceChildren()
    return
  }
  // The thread on screen first: its request is the one a send is waiting on.
  list.sort((a, b) => Number(b.threadId === state.selected) - Number(a.threadId === state.selected))
  container.hidden = false
  const nodes = []
  if (state.selected) {
    const current = list.filter(item => item.threadId === state.selected)
    const others = list.filter(item => item.threadId !== state.selected)
    nodes.push(...current.map(approvalCard))
    if (others.length) {
      const open = state.otherApprovalsOpen
      const toggle = button(
        `其他会话待审批 (${others.length}) ${open ? '▾' : '▸'}`,
        'pending-other-toggle',
        () => {
          state.otherApprovalsOpen = !state.otherApprovalsOpen
          renderApprovals()
        }
      )
      toggle.setAttribute('aria-expanded', String(open))
      toggle.dataset.kind = 'approvals'
      toggle.dataset.count = String(others.length)
      nodes.push(toggle)
      if (open) nodes.push(...others.map(approvalCard))
    } else {
      state.otherApprovalsOpen = false
    }
  } else {
    nodes.push(...list.map(approvalCard))
  }
  // A failed read is visible and retryable: otherwise a request waiting in Alma would look like none.
  if (state.approvalsError) {
    const notice = make('div', '', 'approval-load-error')
    notice.append(make('span', `审批列表读取失败：${state.approvalsError}`, 'approval-load-text'))
    const retry = button('重试', 'approval-load-retry', () => void refreshApprovals())
    notice.append(retry)
    nodes.unshift(notice)
  }
  container.replaceChildren(...nodes)
}

// Remembering a command is two clicks: the first only reveals the exact text that would be saved, the
// second writes it. Nothing is approved by remembering alone; "记住并允许这一次" is its own two-click
// action that also posts allow_once for this one request.
function armApprovalRemember(approval, approve) {
  if (state.approvalBusy) return
  state.approvalRemember = { requestId: approval.requestId, approve: approve === true }
  renderApprovals()
}

function approvalRememberControls(approval, busy) {
  const armed = state.approvalRemember?.requestId === approval.requestId
  const approve = armed && state.approvalRemember.approve === true
  const box = make('div', '', 'approval-remember-box')
  if (!armed) {
    const actions = make('div', '', 'approval-remember-actions')
    const remember = button('记住此命令，以后自动通过', 'approval-remember', () => armApprovalRemember(approval, false))
    const rememberAllow = button('记住并允许，以后自动通过', 'approval-remember-allow', () => armApprovalRemember(approval, true))
    remember.title = '把这个待批请求里的完整命令保存为本项目的规则，之后本项目所有会话（含重启后）遇到完全相同的命令自动通过；本次请求仍需你决定'
    rememberAllow.title = '保存本项目规则，并且只允许当前这一次请求；以后本项目相同命令跨会话自动通过'
    for (const item of [remember, rememberAllow]) item.disabled = busy
    actions.append(remember, rememberAllow)
    box.append(actions)
    return box
  }
  box.append(make('p', approve
    ? '确认记住并只允许这一次？下面这条命令会保存为本项目的规则，自动批准开关会打开，以后本项目相同命令跨会话自动通过；当前请求同时被允许一次。'
    : '确认记住这条命令？下面这条完整命令会保存为本项目的规则，自动批准开关会打开，之后本项目所有会话（含重启后）遇到完全相同的命令自动通过；本次请求仍需你决定。',
  'approval-remember-note'))
  box.append(make('pre', approval.rememberCommand, 'approval-remember-command'))
  const actions = make('div', '', 'approval-remember-actions')
  const confirm = button(approve ? '确认记住并允许这一次' : '确认记住', 'approval-remember-confirm-button', () => void submitApprovalRemember(approval, approve))
  const cancel = button('取消', 'approval-remember-cancel', () => {
    state.approvalRemember = null
    renderApprovals()
  })
  for (const item of [confirm, cancel]) item.disabled = busy
  actions.append(confirm, cancel)
  box.append(actions)
  return box
}

async function submitApprovalRemember(approval, approve) {
  if (state.approvalBusy) return
  const command = approval.rememberCommand
  state.approvalBusy = approval.requestId
  renderApprovals()
  try {
    // The worker derives the project from the request's own thread and re-reads the pending list, so
    // this call cannot remember a forged or already-settled request. `approveRequest` is the only way
    // it answers anything, and it posts exactly one allow_once.
    const result = await call('alma.approval.rule.remember', {
      requestId: approval.requestId,
      ...(approve ? { approveRequest: true } : {})
    })
    const rules = result?.rules
    if (rules && state.projectDialog.id === rules.workspaceId) {
      state.projectDialog.rules = rules
      state.projectDialog.rulesError = ''
      renderRules()
    }
    state.approvalRemember = null
    if (result?.approved) {
      state.approvals.delete(approval.requestId)
      showFeedback(`已记住并允许这一次；本项目以后相同命令跨会话自动通过：${command}`)
    } else if (result?.error) {
      showFeedback(result.error, true)
    } else {
      showFeedback('已记住此命令；本项目以后相同命令跨会话自动通过，本次审批仍需你决定')
    }
  } catch (error) {
    // The rule was not created: the card and its approval stay exactly as they were.
    showFeedback(errorText(error), true)
  } finally {
    state.approvalBusy = ''
    renderApprovals()
  }
}

function approvalCard(approval) {
  const card = make('div', '', `approval${approval.type === 'danger' ? ' danger' : ''}`)
  card.dataset.requestId = approval.requestId
  const head = make('div', '', 'approval-head')
  head.append(make('span', approval.type === 'danger' ? '高风险' : '需要批准', 'approval-badge'))
  head.append(make('strong', approval.title, 'approval-title'))
  if (approval.threadId && approval.threadId !== state.selected) {
    const thread = approvalThread(approval)
    const jump = button(thread?.title || '其他会话', 'approval-thread', () => { if (thread) chooseThread(thread) })
    jump.title = '切换到等待批准的会话'
    head.append(jump)
  }
  card.append(head)
  if (approval.message) card.append(make('pre', approval.message, 'approval-message'))
  const busy = state.approvalBusy === approval.requestId
  const denyState = state.approvalDeny?.requestId === approval.requestId ? state.approvalDeny : null
  const actions = make('div', '', 'approval-actions')
  // Denying can carry a reason to Alma. The first click only opens that box; the box offers a plain
  // deny too, so an explanation stays optional and nothing is decided by opening it.
  const deny = button(approval.cancelLabel || '拒绝', 'approval-deny', () => {
    state.approvalDeny = denyState ? null : { requestId: approval.requestId, reason: '' }
    renderApprovals()
  })
  deny.title = denyState ? '收起理由输入' : '拒绝；可以先说明理由再拒绝'
  // Alma's own grant is keyed by thread id, so "always" lasts only for this session. Say so on the
  // button itself: the plugin's remember rule is the option that spans sessions.
  const always = button('本会话始终允许', 'approval-always', () => void respondApproval(approval, 'allow_always'))
  always.title = '由 Alma 记住，仅当前会话（线程）内对相同请求自动允许；其他会话（线程）仍会再次询问'
  const allow = button(approval.confirmLabel || '允许', 'send', () => void respondApproval(approval, 'allow_once'))
  for (const item of [deny, always, allow]) item.disabled = busy
  actions.append(deny, always, allow)
  card.append(actions)
  card.append(make('p', approval.rememberCommand
    ? '「本会话始终允许」仅当前会话有效；「记住此命令，以后自动通过」按本项目保存，跨会话和重启后相同命令自动通过。'
    : '「本会话始终允许」仅当前会话（线程）有效，其他会话仍会再次询问。',
  'approval-scope-note'))
  // Only a request the worker would accept as a rule offers this: local bash, medium risk, non-write,
  // one bounded line. The button never approves the request by itself.
  if (approval.rememberCommand) card.append(approvalRememberControls(approval, busy))
  if (denyState) card.append(approvalDenyControls(approval, busy, denyState))
  return card
}

// The denial reason is optional and capped like Alma's own (it trims and slices at 800). Empty text
// falls back to a plain `deny`, so the box can never send a meaningless `deny_with_reason`.
function approvalDenyControls(approval, busy, denyState) {
  const box = make('div', '', 'approval-deny-box')
  const input = make('input', '', 'approval-deny-reason')
  input.type = 'text'
  input.maxLength = 800
  input.placeholder = '告诉 Alma 为什么拒绝（可留空，直接拒绝）'
  input.setAttribute('aria-label', '拒绝理由')
  input.value = denyState.reason
  input.oninput = () => { denyState.reason = input.value }
  input.onkeydown = event => {
    if (event.key === 'Escape') { state.approvalDeny = null; renderApprovals() }
    else if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      void respondApproval(approval, 'deny_with_reason', denyState.reason)
    }
  }
  const row = make('div', '', 'approval-deny-actions')
  const cancel = button('取消', 'approval-deny-cancel', () => { state.approvalDeny = null; renderApprovals() })
  const plain = button('直接拒绝', 'approval-deny', () => void respondApproval(approval, 'deny'))
  const explained = button('拒绝并说明', 'approval-deny-confirm', () => void respondApproval(approval, 'deny_with_reason', denyState.reason))
  for (const item of [cancel, plain, explained]) item.disabled = busy
  row.append(cancel, plain, explained)
  box.append(input, row)
  // Focus after the box is in the document, so typing can start immediately.
  setTimeout(() => { if (input.isConnected) input.focus() }, 0)
  return box
}

async function respondApproval(approval, action, reason = '') {
  if (state.approvalBusy) return
  const note = typeof reason === 'string' ? reason.trim().slice(0, 800) : ''
  // An explanation is optional: denying with empty text is a plain deny rather than a reason nobody
  // typed.
  const decided = action === 'deny_with_reason' && !note ? 'deny' : action
  state.approvalBusy = approval.requestId
  renderApprovals()
  try {
    await call('alma.approval.respond', {
      requestId: approval.requestId,
      action: decided,
      ...(decided === 'deny_with_reason' ? { reason: note } : {})
    })
    state.approvals.delete(approval.requestId)
    const done = decided === 'deny_with_reason' ? '已拒绝并说明理由'
      : decided === 'deny' ? '已拒绝'
      : decided === 'allow_always' ? '已在本会话始终允许（其他会话仍会询问）'
      : '已允许'
    showFeedback(`${done}：${approval.title}`)
  } catch (error) {
    showFeedback(errorText(error), true)
    // Settled elsewhere (another window, or Alma's timeout): drop the stale card rather than retry it.
    if (/已处理|已过期/.test(errorText(error))) state.approvals.delete(approval.requestId)
  } finally {
    state.approvalBusy = ''
    state.approvalDeny = null
    renderApprovals()
  }
}

// Alma's `AskUserQuestion` channel: a turn waits until every question has a picked option or a
// custom answer. Drafts live on the entry, so a catalog refresh or a re-render keeps them.
function applyQuestionList(list) {
  const previous = state.questions
  state.questions = new Map((Array.isArray(list) ? list : [])
    .filter(item => item && typeof item.requestId === 'string' && Array.isArray(item.questions) && item.questions.length)
    .map(item => {
      const old = previous.get(item.requestId)
      const answers = old?.answers?.length === item.questions.length
        ? old.answers
        : item.questions.map(() => ({ selected: [], custom: '' }))
      return [item.requestId, { request: item, answers }]
    }))
  renderQuestions()
}

async function refreshQuestions() {
  try {
    applyQuestionList(await call('alma.questions'))
    state.questionsError = ''
  } catch (error) {
    // Same rule as approvals: an Alma without the endpoint is silent, any other failure is shown.
    state.questionsError = /404|not found|未知请求|unknown request/i.test(errorText(error)) ? '' : errorText(error)
  }
  renderQuestions()
}

function questionThread(request) {
  if (!request.threadId) return null
  if (state.current?.id === request.threadId) return state.current
  return state.catalog.threads.find(item => item.id === request.threadId) || null
}

function renderQuestions() {
  updateProjectThreads()
  const container = $('questions')
  const list = [...state.questions.values()]
  if (!list.length && !state.questionsError) {
    container.hidden = true
    container.replaceChildren()
    return
  }
  // The thread on screen first: its question is the one a send is waiting on.
  list.sort((a, b) => Number(b.request.threadId === state.selected) - Number(a.request.threadId === state.selected))
  container.hidden = false
  const nodes = []
  if (state.selected) {
    const current = list.filter(entry => entry.request.threadId === state.selected)
    const others = list.filter(entry => entry.request.threadId !== state.selected)
    nodes.push(...current.map(questionCard))
    if (others.length) {
      const open = state.otherQuestionsOpen
      const toggle = button(
        `其他会话提问 (${others.length}) ${open ? '▾' : '▸'}`,
        'pending-other-toggle',
        () => {
          state.otherQuestionsOpen = !state.otherQuestionsOpen
          renderQuestions()
        }
      )
      toggle.setAttribute('aria-expanded', String(open))
      toggle.dataset.kind = 'questions'
      toggle.dataset.count = String(others.length)
      nodes.push(toggle)
      if (open) nodes.push(...others.map(questionCard))
    } else {
      state.otherQuestionsOpen = false
    }
  } else {
    nodes.push(...list.map(questionCard))
  }
  if (state.questionsError) {
    const notice = make('div', '', 'approval-load-error')
    notice.append(make('span', `提问列表读取失败：${state.questionsError}`, 'approval-load-text'))
    notice.append(button('重试', 'approval-load-retry', () => void refreshQuestions()))
    nodes.unshift(notice)
  }
  container.replaceChildren(...nodes)
}

const answersComplete = entry => entry.answers.every(answer => answer.selected.length > 0 || answer.custom.trim())

function syncQuestionSubmit(entry) {
  const submit = entry.element?.querySelector('.question-submit')
  if (submit) submit.disabled = state.questionBusy === entry.request.requestId || !answersComplete(entry)
}

function questionCard(entry) {
  const request = entry.request
  const card = make('div', '', 'question')
  const head = make('div', '', 'question-head')
  head.append(make('span', '需要回答', 'question-badge'))
  head.append(make('strong', request.title, 'question-title'))
  if (request.threadId && request.threadId !== state.selected) {
    const thread = questionThread(request)
    const jump = button(thread?.title || '其他会话', 'question-thread', () => { if (thread) chooseThread(thread) })
    jump.title = '切换到提问的会话'
    head.append(jump)
  }
  card.append(head)
  request.questions.forEach((question, index) => {
    const block = make('div', '', 'question-block')
    if (question.header && question.header !== request.title) block.append(make('div', question.header, 'question-header'))
    block.append(make('div', question.question, 'question-text'))
    if (question.options.length) {
      const options = make('div', '', 'question-options')
      for (const option of question.options) {
        const chosen = entry.answers[index].selected.includes(option.label)
        const item = button('', 'question-option', () => chooseQuestionOption(entry, index, option.label))
        item.setAttribute('aria-pressed', String(chosen))
        item.append(make('span', option.label))
        if (option.description) item.append(make('small', option.description))
        options.append(item)
      }
      block.append(options)
    }
    if (question.allowCustom) {
      const input = make('input', '', 'question-custom')
      input.type = question.secret ? 'password' : 'text'
      input.placeholder = question.options.length ? '其他回答（可选）' : '输入回答'
      input.value = entry.answers[index].custom
      input.setAttribute('aria-label', `回答：${question.question}`)
      input.addEventListener('input', () => {
        entry.answers[index].custom = input.value
        syncQuestionSubmit(entry)
      })
      block.append(input)
    }
    card.append(block)
  })
  const busy = state.questionBusy === request.requestId
  const actions = make('div', '', 'question-actions')
  const decline = button('拒绝回答', 'question-deny', () => void respondQuestion(entry, 'decline'))
  const submit = button('提交回答', 'send question-submit', () => void respondQuestion(entry, 'accept'))
  decline.disabled = busy
  submit.disabled = busy || !answersComplete(entry)
  actions.append(decline, submit)
  card.append(actions)
  entry.element = card
  return card
}

function chooseQuestionOption(entry, index, label) {
  const answer = entry.answers[index]
  const question = entry.request.questions[index]
  if (question.multiSelect) {
    answer.selected = answer.selected.includes(label)
      ? answer.selected.filter(item => item !== label)
      : [...answer.selected, label]
  } else {
    answer.selected = answer.selected.includes(label) ? [] : [label]
  }
  renderQuestions()
}

async function respondQuestion(entry, action) {
  if (state.questionBusy) return
  const id = entry.request.requestId
  state.questionBusy = id
  renderQuestions()
  try {
    const answers = action === 'accept'
      ? entry.answers.map(answer => ({ selected: answer.selected, ...(answer.custom.trim() && { custom: answer.custom.trim() }) }))
      : undefined
    await call('alma.question.respond', { requestId: id, action, ...(answers && { answers }) })
    state.questions.delete(id)
    showFeedback(action === 'accept' ? '已回答 Alma 的问题' : '已拒绝回答')
  } catch (error) {
    showFeedback(errorText(error), true)
    if (/已处理|已过期/.test(errorText(error))) state.questions.delete(id)
  } finally {
    state.questionBusy = ''
    renderQuestions()
  }
}

async function copyCodeBlock(rawCode, codeEl, copyBtn) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
    await navigator.clipboard.writeText(rawCode)
    copyBtn.textContent = '已复制'
    copyBtn.dataset.state = 'copied'
    setTimeout(() => {
      copyBtn.textContent = '复制'
      delete copyBtn.dataset.state
    }, 1800)
  } catch {
    // Manual selection fallback when clipboard permission is denied or unavailable.
    const target = codeEl || copyBtn.closest('.code-block')?.querySelector('pre')
    if (target && typeof window.getSelection === 'function' && typeof document.createRange === 'function') {
      const range = document.createRange()
      range.selectNodeContents(target)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    copyBtn.textContent = '已选中，请复制'
    delete copyBtn.dataset.state
    showFeedback('剪贴板权限受限，已选中代码块，请按 Cmd/Ctrl+C 复制')
    setTimeout(() => { copyBtn.textContent = '复制' }, 2500)
  }
}

const safeTags = new Set('A B BLOCKQUOTE BR CODE DEL DIV EM H1 H2 H3 H4 H5 H6 HR I LI OL P PRE S STRONG TABLE TBODY TD TH THEAD TR UL'.split(' '))
function renderMarkdown(text, messageId) {
  const source = document.createElement('template')
  source.innerHTML = marked.parse(text, { breaks: true })
  function renderNode(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent)
    if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment()
    if (node.tagName === 'IMG') return document.createTextNode(node.alt ? `［图片：${node.alt}］` : '［图片］')
    if (!safeTags.has(node.tagName)) return document.createTextNode(node.textContent)
    const element = document.createElement(node.tagName.toLowerCase())
    if (node.tagName === 'A') {
      const url = node.getAttribute('href') || ''
      const location = messageId && /^(?:\.\/)?((?!\/\/)[^?#:\\]+?)(?:#L|:)([1-9]\d{0,6})(?:-L?\d+)?$/.exec(url)
      if (location && !location[1].split('/').includes('..')) {
        const target = button(node.textContent || url, 'review-link', () => review.show({ messageId, path: location[1], line: +location[2] }))
        target.title = url
        return target
      }
      if (/^https?:\/\//i.test(url)) {
        element.href = url
        element.addEventListener('click', event => {
          event.preventDefault()
          void host.shell.openExternal(url).catch(error => showFeedback(errorText(error), true))
        })
        element.addEventListener('auxclick', event => event.preventDefault())
      }
    }
    element.append(...Array.from(node.childNodes, renderNode))
    if (node.tagName === 'PRE') {
      const rawCode = node.textContent || ''
      const codeEl = element.querySelector('code') || element
      const langMatch = /language-([a-zA-Z0-9_+#.-]+)/.exec(node.querySelector('code')?.className || '')
      const wrapper = make('div', '', 'code-block')
      const bar = make('div', '', 'code-block-bar')
      bar.append(make('span', langMatch ? langMatch[1] : '代码', 'code-block-lang'))
      const copyBtn = button('复制', 'code-copy', () => void copyCodeBlock(rawCode, codeEl, copyBtn))
      copyBtn.setAttribute('aria-label', '复制代码')
      bar.append(copyBtn)
      wrapper.append(bar, element)
      return wrapper
    }
    return element
  }
  const output = make('div')
  output.append(...Array.from(source.content.childNodes, renderNode))
  if (messageId) linkReferences(output, button, (path, line, endLine) => review.show({ messageId, path, line, endLine }))
  return output
}

const messageViews = new Map()
// Gallery images already fetched as data: URLs, keyed by their gallery path. The frame's CSP draws
// only `data:` images, so the worker hands over the bytes; a miss is remembered too, so a broken
// image is not asked for again on every redraw.
const imageCache = new Map()
// Gallery paths whose bytes are already on the way, so a redraw mid-flight asks once, not again.
const imagePending = new Set()

function attachmentView(part) {
  if (part.image) {
    const cached = imageCache.get(part.image)
    if (cached === undefined) {
      if (!imagePending.has(part.image)) void loadImage(part.image)
      return make('span', `${part.text || '图片'} · 载入中…`, 'part')
    }
    if (cached === null) return make('span', part.text || '图片', 'attachment-missing')
    const figure = make('figure', '', 'attachment-figure')
    figure.append(imageNode(part, cached))
    if (part.text) figure.append(make('figcaption', part.text, 'attachment-caption'))
    return figure
  }
  return make('div', `附件 · ${part.text}`, 'part')
}

function imageNode(part, dataUrl) {
  const image = make('img', '', 'attachment-image')
  image.src = dataUrl
  image.alt = part.text || '图片'
  image.loading = 'lazy'
  return image
}

async function loadImage(gallery, redraw = () => renderMessages('auto')) {
  imagePending.add(gallery)
  try {
    const result = await call('alma.attachment.image', { image: gallery })
    imageCache.set(gallery, result?.dataUrl || null)
  } catch {
    imageCache.set(gallery, null)
  } finally {
    imagePending.delete(gallery)
  }
  redraw()
}

function messageView(message) {
  // The busy state is part of the signature: a regenerate, a version switch or a branch starts and
  // ends, and the action row's disabled state has to follow without rebuilding the whole transcript.
  const blocked = busy() || !!state.messageBusy
  // An attachment image redraws once its bytes arrive (or are known to be missing), so the cache's
  // three states are part of the signature: undefined (asked for), a data URL, or null (no bytes).
  const signature = JSON.stringify([message, blocked, state.messageBusy === message.id,
    message.parts.map(part => part.image ? (imageCache.has(part.image) ? (imageCache.get(part.image) ? 'ok' : 'none') : 'wait') : 0)])
  const existing = messageViews.get(message.id)
  if (existing?.signature === signature) return existing.element
  const role = message.role === 'user' ? 'user' : 'assistant'
  const element = make('article', '', `message ${role}${message.streaming ? ' streaming' : ''}`)
  element.dataset.messageId = message.id
  const headline = make('div', message.role === 'user' ? '你' : message.role === 'assistant' ? 'Alma' : message.role === 'tool' ? '工具' : '系统', 'message-meta')
  if (message.at) {
    const date = new Date(message.at)
    const time = make('time', date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
    time.dateTime = date.toISOString()
    time.title = date.toLocaleString()
    headline.append(time)
  }
  const actions = messageActions(message)
  if (actions) headline.append(actions)
  element.append(headline)
  for (const segment of segmentMessageParts(message.parts)) {
    if (segment.kind === 'tool-group') element.append(renderToolGroup(segment.items, { make }))
    else if (segment.part?.kind === 'text') element.append(renderMarkdown(segment.part.text, message.role === 'assistant' ? message.id : null))
    else if (segment.part?.kind === 'attachment') element.append(attachmentView(segment.part))
    else if (segment.part) element.append(make('div', `附件 · ${segment.part.text || ''}`, 'part'))
  }
  messageViews.set(message.id, { signature, element })
  return element
}

// Alma's own per-message actions: version arrows for a message with alternatives, regenerate for a
// reply, retry for a user message, and branch for either. They stay hidden until the message is
// hovered (or focused), so the transcript reads the same as before.
function messageActions(message) {
  const streaming = !!message.streaming
  const locked = streaming || busy() || !!state.messageBusy
  const count = message.versionCount || 0
  const index = message.versionIndex || 0
  const row = make('div', '', 'message-actions')
  if (count > 1) {
    const versions = make('span', '', 'message-versions')
    const prev = button('‹', 'message-action', () => void switchVersion(message, 'prev'))
    const next = button('›', 'message-action', () => void switchVersion(message, 'next'))
    for (const item of [prev, next]) item.disabled = locked
    prev.title = '上一个版本'
    next.title = '下一个版本'
    prev.setAttribute('aria-label', `上一个版本，当前第 ${index + 1} 个，共 ${count} 个`)
    next.setAttribute('aria-label', `下一个版本，当前第 ${index + 1} 个，共 ${count} 个`)
    versions.append(prev, make('span', `${index + 1}/${count}`, 'message-version-count'), next)
    row.append(versions)
  }
  if (message.role === 'user' || message.role === 'assistant') {
    const label = message.role === 'user' ? '重试' : '重新生成'
    const retry = button(label, 'message-action', () => void regenerate(message))
    retry.disabled = locked
    retry.title = message.role === 'user' ? '从这条消息重新生成回复' : '重新生成这条回复'
    const branch = button('分支', 'message-action', () => void branchFrom(message))
    branch.disabled = locked
    branch.title = '从这条消息创建分支会话'
    row.append(retry)
    if (message.role === 'assistant' && !streaming) {
      row.append(button('查看改动', 'message-action review-trigger', () => void review.show({ messageId: message.id })))
    }
    row.append(branch)
  }
  return row.children.length ? row : null
}

// Versions of one message slot; Alma switches the thread's active path, so the transcript is re-read.
async function switchVersion(message, direction) {
  const id = state.selected
  const version = state.selectionVersion
  if (!id || state.messageBusy) return
  state.messageBusy = message.id
  renderMessages('auto')
  try {
    await call('alma.message.version', { threadId: id, messageId: message.id, direction })
    if (state.selectionVersion === version && state.selected === id) await syncThread()
  } catch (error) {
    if (state.selectionVersion === version && state.selected === id) showFeedback(errorText(error), true)
  } finally {
    if (state.messageBusy === message.id) state.messageBusy = ''
    if (state.selectionVersion === version && state.selected === id) renderMessages('auto')
  }
}

async function regenerate(message) {
  const id = state.selected
  const version = state.selectionVersion
  if (!id || state.messageBusy || busy()) return
  state.messageBusy = message.id
  renderMessages('auto')
  showFeedback()
  try {
    const model = activeDraft().model || undefined
    // Both roles target the message itself: Alma replays the turn that produced it, so a reply is
    // replaced in place rather than an extra answer being appended after the thread's last message.
    const result = await call('alma.message.regenerate', {
      threadId: id, messageId: message.id, ...(model && { model })
    })
    if (state.selectionVersion !== version || state.selected !== id) return
    state.lastModel = result?.model || state.lastModel
    state.run = { busy: true, state: 'running', optimistic: true }
    state.sentAt = Date.now()
    renderHeader()
    jumpLatest()
    void syncThread()
  } catch (error) {
    if (state.selectionVersion === version && state.selected === id) showFeedback(errorText(error), true)
  } finally {
    if (state.messageBusy === message.id) state.messageBusy = ''
    if (state.selectionVersion === version && state.selected === id) renderMessages('auto')
  }
}

// A branch is a new thread in the same project: list it, then open it only if the user has not switched away.
async function branchFrom(message) {
  const id = state.selected
  const version = state.selectionVersion
  if (!id || state.messageBusy) return
  state.messageBusy = message.id
  renderMessages('auto')
  showFeedback()
  try {
    const thread = await call('alma.message.branch', { threadId: id, messageId: message.id })
    state.created.add(thread.id)
    addThread(thread)
    if (state.selectionVersion !== version || state.selected !== id) return
    showFeedback(`已从这条消息创建分支：${thread.title}`)
    chooseThread(thread)
  } catch (error) {
    if (state.selectionVersion === version && state.selected === id) showFeedback(errorText(error), true)
  } finally {
    if (state.messageBusy === message.id) state.messageBusy = ''
    if (state.selectionVersion === version && state.selected === id) renderMessages('auto')
  }
}

const nearBottom = () => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 55
let unreadMessages = 0
let lastRenderedCount = 0
function updateLatestButton() {
  const latest = $('latest')
  const atBottom = nearBottom()
  if (atBottom) unreadMessages = 0
  latest.textContent = unreadMessages > 0 ? `↓ ${unreadMessages} 条新消息` : '↓ 跳到最新消息'
  latest.hidden = atBottom
}
const jumpLatest = () => { unreadMessages = 0; transcript.scrollTop = transcript.scrollHeight; updateLatestButton() }
function renderMessages(scroll = 'auto') {
  const follow = scroll === 'bottom' || (scroll === 'auto' && nearBottom())
  const oldTop = transcript.scrollTop
  const oldHeight = transcript.scrollHeight
  $('older').hidden = !state.before
  $('older').disabled = state.olderLoading
  $('older').textContent = state.olderLoading ? '加载中…' : '加载更早消息'
  const root = $('messages')
  // The streamed reply is drawn where history will put it: if HTTP already carries a partial copy of
  // the same message, the overlay replaces that copy rather than duplicating it.
  const streamed = overlayMessage(state.stream)
  const messages = streamed ? [...state.history.filter(message => message.id !== streamed.id), streamed] : state.history
  if (messages.length) {
    const ids = new Set(messages.map(message => message.id))
    for (const id of messageViews.keys()) if (!ids.has(id)) messageViews.delete(id)
    messages.map(messageView).forEach((element, index) => {
      if (root.children[index] !== element) root.insertBefore(element, root.children[index] || null)
    })
    while (root.children.length > messages.length) root.lastElementChild.remove()
  } else {
    messageViews.clear()
    const title = state.historyLoading ? '正在读取会话…' : state.historyError ? '无法读取会话' : state.selected ? '这段会话还没有消息' : '开始新对话'
    const detail = state.historyError || (state.selected ? '' : '在下方输入消息。你也可以从项目导航打开历史会话。')
    const empty = make('div', '', 'empty')
    empty.append(make('h2', title))
    if (detail) empty.append(make('p', detail))
    if (!state.selected && !state.historyLoading) empty.append(button('浏览项目与会话', 'empty-button narrow', () => setExplorer(true)))
    root.replaceChildren(empty)
  }
  if (!follow && scroll === 'auto') {
    if (messages.length > lastRenderedCount) unreadMessages += messages.length - lastRenderedCount
    else if (streamed && unreadMessages === 0) unreadMessages = 1
  }
  lastRenderedCount = messages.length
  if (follow) jumpLatest()
  else if (scroll === 'prepend') { transcript.scrollTop = oldTop + transcript.scrollHeight - oldHeight; updateLatestButton() }
  else { transcript.scrollTop = oldTop; updateLatestButton() }
}

function showContext() {
  draft.value = activeDraft().text
  fitDraft()
  togglePicker(false)
  toggleThreadMenu(false)
  toggleAttach(false)
  renderAttachments()
  renderNavigation()
  renderHeader()
  renderMessages('bottom')
  renderComposer()
  renderApprovals()
  renderQuestions()
}

// Deltas can arrive several per frame: each is applied at once, and the transcript is drawn at most
// once per frame.
let streamFrame = 0
function renderStream() {
  if (streamFrame) return
  const draw = () => { streamFrame = 0; renderMessages('auto') }
  streamFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(draw) : setTimeout(draw, 16)
}

function switchContext(project, id = '', thread = null, listed = false) {
  review.close()
  toggleAttach(false)
  $('attach-error').hidden = true
  unreadMessages = 0
  lastRenderedCount = 0
  composerUI?.closeMenu()
  state.selectionVersion++
  state.project = project
  state.selected = id
  state.otherApprovalsOpen = false
  state.otherQuestionsOpen = false
  state.listedSelection = Boolean(id) && listed
  state.current = thread
  state.history = []
  state.before = null
  state.run = null
  state.stream = null
  state.lastModel = ''
  state.historyError = ''
  state.historyLoading = !!id
  state.load = null
  state.loadAgain = false
  state.olderLoading = false
  state.feedback = ''
  state.context = null
  state.contextKey = ''
  state.compacting = false
  state.contextOpen = false
  state.activity = null
  state.activityKey = ''
  state.activitySeen = false
  state.activityError = ''
  state.activityOpen = false
  state.activityLoading = false
  state.activityGoalClear = false
  state.activityLoopStop = false
  state.activityWriting = false
  clearActivityDrafts()
  state.activityTodos = null
  state.activityTodosError = ''
  state.activityTodosLoading = false
  $('activity-panel').hidden = true
  $('activity-usage').setAttribute('aria-expanded', 'false')
  queueSave()
  showContext()
  renderContext()
  renderActivity()
  void refreshActivity()
  if (id) void syncThread()
}

function chooseProject(id) {
  if (state.project === id) return
  if (id && selectedThread()?.workspaceId !== id) switchContext(id)
  else {
    state.project = id
    showContext()
    queueSave()
  }
}

// `listed` says whether the thread came from the directory. A row drawn from `catalog.threads` is
// listed; a search hit the catalog does not hold is not, so a later push cannot clear it. A thread
// this frame just created stays protected by `state.created` either way.
function chooseThread(thread, listed = state.catalog.threads.some(item => item.id === thread.id) || state.created.has(thread.id)) {
  setExplorer(false, false)
  const project = projectFor(thread.workspaceId)
  state.listedSelection = listed
  if (state.selected !== thread.id) switchContext(project?.id || state.project, thread.id, thread, listed)
  else if (project && state.project !== project.id) {
    state.project = project.id
    queueSave()
    renderNavigation()
    renderHeader()
  }
  draft.focus()
}

// The worker's own wording for a thread Alma answers 404 for.
const deletedThread = /会话不存在或已被删除/
// Deleted elsewhere: back to a new chat in the same project, with anything unsent carried over.
// A catalog refresh can drop a thread for either an archive or a delete, so its caller can pass a
// wording that does not claim the thread was deleted.
function forgetThread(id, message = '这段会话已被删除，已回到新对话；未发送的文字已保留。', error = true) {
  const leftover = state.drafts[`thread:${id}`]
  const fresh = `new:${state.project}`
  if (leftover?.text && !state.drafts[fresh]?.text) setDraft(fresh, { text: leftover.text, model: leftover.model })
  switchContext(state.project)
  showFeedback(message, error)
}

function newChat() {
  setExplorer(false, false)
  switchContext(state.project)
  draft.focus()
}

function addThread(thread) {
  state.catalog.threads = [thread, ...state.catalog.threads.filter(item => item.id !== thread.id)]
  renderNavigation()
}

// A flag changed on a thread already listed: replace it in place, so favoriting does not reorder the
// recency list. The catalog refresh that follows confirms the write.
function replaceThread(thread) {
  state.catalog.threads = state.catalog.threads.map(item => item.id === thread.id ? thread : item)
  if (state.current?.id === thread.id) state.current = { ...state.current, ...thread }
  renderNavigation()
  renderHeader()
}

function applyCatalog(catalog) {
  const previous = selectedThread()
  state.catalog = catalog
  state.catalogReady = true
  setOnline(true)
  $('connection').title = ''
  // The chosen project no longer exists: a send would be refused, so keep typing under all threads.
  if (state.project && !catalog.workspaces.some(project => project.id === state.project)) {
    const from = `new:${state.project}`
    if (state.drafts[from]?.text && !state.drafts['new:']?.text) setDraft('new:', { text: state.drafts[from].text, model: state.drafts[from].model })
    state.project = ''
    if (!state.selected) showContext()
    queueSave()
  }
  // The chosen thread is no longer in the directory: Alma archived or deleted it (usually along
  // with its project) while the panel kept it open, a restored selection being the usual case.
  // Forget it the way a 404 does, so a stale conversation cannot stay on screen and an in-flight
  // syncThread is discarded by the selectionVersion bump that switchContext makes. The message
  // says "not visible" because an archive reaches this path too, and the unsent draft moves to the
  // project's new-chat key. A selection opened from a search hit that the directory never listed
  // is exempt: Alma hides archived workspaces from the catalog, and only that thread's own 404 may
  // forget it.
  if (state.selected && state.listedSelection && !catalog.threads.some(thread => thread.id === state.selected) && !state.created.has(state.selected)) {
    forgetThread(state.selected, '这段会话在 Alma 中已不可见（可能已归档或移出目录），已回到新对话；未发送的文字已保留。')
  }
  // A thread the catalog now lists is confirmed by Alma; it no longer needs the creation grace. A
  // selection that reappears is a directory thread from then on.
  for (const thread of catalog.threads) {
    state.created.delete(thread.id)
    if (thread.id === state.selected) state.listedSelection = true
  }
  renderNavigation()
  renderApprovals()
  renderQuestions()
  // The 项目任务 form draws its project choices from this catalog; a push while the dialog is open
  // must refresh them without waiting for the poll.
  if (orchestrationDialog.open) renderProjectTask()
  // The header names the project the dialog button opens, and a catalog push can be what first tells
  // this frame which project that is (a panel opened with no thread selected).
  renderHeader()
  const next = selectedThread()
  if (state.selected && (!previous || !next || previous.updatedAt !== next.updatedAt || previous.busy !== next.busy || previous.model !== next.model)) void syncThread()
}

async function refreshCatalog() {
  try {
    applyCatalog(await call('alma.catalog'))
  } catch (error) {
    setOnline(false)
    $('connection').title = errorText(error)
  }
}

async function refreshModels() {
  try {
    state.models = await call('alma.models')
    state.modelError = ''
  } catch (error) {
    state.modelError = `模型列表读取失败：${errorText(error)}`
  }
  if (!$('model-picker').hidden) renderModels()
  $('config-models').replaceChildren(...state.models.map(model => new Option(model.key)))
  if (orchestrationDialog.open) renderProjectTask()
  renderComposer()
}

// A fresh tail replaces what is shown, cursor included, unless it starts inside the history with older
// messages kept above that point (then that older part keeps its own cursor). The cursor has to follow
// the tail, or "加载更早消息" would never appear for a thread that grew one after a compaction.
function mergeTail(page) {
  const firstId = page.messages[0]?.id
  const overlap = firstId ? state.history.findIndex(message => message.id === firstId) : -1
  if (page.before && overlap > 0) state.history = [...state.history.slice(0, overlap), ...page.messages]
  else {
    state.history = page.messages
    state.before = page.before
  }
}

function syncThread() {
  if (!state.selected) return Promise.resolve()
  if (state.load) {
    state.loadAgain = true
    return state.load
  }
  const id = state.selected
  const version = state.selectionVersion
  const first = state.historyLoading
  state.load = (async () => {
    const [history, run] = await Promise.allSettled([
      call('alma.history', { threadId: id }), call('alma.status', { threadId: id })
    ])
    if (version !== state.selectionVersion) return
    if (history.status === 'rejected' && deletedThread.test(errorText(history.reason))) return forgetThread(id)
    state.historyLoading = false
    if (history.status === 'fulfilled') {
      state.current = history.value.thread
      state.historyError = ''
      mergeTail(history.value)
    } else {
      state.historyError = errorText(history.reason)
    }
    // Just after a send Alma may not report the run yet: trust the receipt briefly, and never longer
    // than the first status that answers; when status fails, the catalog's own busy flag takes over.
    if (run.status === 'fulfilled') {
      if (run.value.busy || !state.run?.optimistic || Date.now() - state.sentAt > 2500) state.run = run.value
    } else if (state.run?.optimistic) state.run = null
    // History now carries the reply the overlay was showing, and the turn is over: history owns it.
    // While the turn still runs the overlay stays, so a poll with a partial copy cannot stall it.
    // An overlay that ended up with nothing to show is dropped too, rather than linger as an empty reply.
    if (state.stream && !busy()) {
      const shown = overlayMessage(state.stream)
      if (!shown?.parts.length || state.history.some(message => message.id === state.stream.id)) state.stream = null
    }
    renderHeader()
    renderMessages(first ? 'bottom' : 'auto')
    renderComposer()
    void refreshContext()
    // The first read after a switch (or a restored selection) seeds the chip; later polls of the
    // transcript do not, so an idle thread with a closed popover is never polled.
    if (first) void refreshActivity()
    // The run may have ended since the last activity read; reconcile once when the transcript says the
    // thread is idle, so a "运行中" chip does not linger until the four-second poll.
    else if (state.activity && activityRunning(state.activity) && !busy()) void refreshActivity()
  })().finally(() => {
    if (version !== state.selectionVersion) return
    state.load = null
    if (state.loadAgain) {
      state.loadAgain = false
      void syncThread()
    }
  })
  return state.load
}

async function loadOlder() {
  if (!state.before || state.olderLoading || !state.selected) return
  const version = state.selectionVersion
  state.olderLoading = true
  $('older').disabled = true
  $('older').textContent = '加载中…'
  try {
    const page = await call('alma.history', { threadId: state.selected, before: state.before })
    if (version !== state.selectionVersion) return
    const ids = new Set(state.history.map(message => message.id))
    state.history = [...page.messages.filter(message => !ids.has(message.id)), ...state.history]
    state.before = page.before
    renderMessages('prepend')
  } catch (error) {
    if (version === state.selectionVersion) showFeedback(errorText(error), true)
  } finally {
    if (version === state.selectionVersion) {
      state.olderLoading = false
      $('older').disabled = false
      $('older').textContent = '加载更早消息'
    }
  }
}

async function sendMessage() {
  if (state.sending) return
  let key = draftKey()
  if (pendingAttachmentsCount(key) > 0) return
  const sentRawText = draft.value
  const text = sentRawText.trim()
  const files = [...activeAttachments()]
  if ((!text && !files.length) || $('send').disabled) return
  // Lock sending and disable #send synchronously before any await to prevent double-click / rapid-Enter duplicates.
  let version = state.selectionVersion
  let id = state.selected
  state.sending = true
  state.sendingKey = key
  state.sendingVersion = version
  $('send').disabled = true
  renderComposer()
  const project = state.project
  const tree = activeDraft().tree
  const model = activeDraft().model ?? (!id ? state.defaultModel : '')
  const paths = files.filter(item => item.path).map(item => item.path)
  const stagedAttachments = files.filter(item => item.token).map(item => item.token)
  const sentSet = new Set(files)
  showFeedback()
  try {
    if (!id) {
      const title = [...(text || files[0]?.name || '附件').replace(/\s+/g, ' ')].slice(0, 64).join('')
      const thread = await call('alma.thread.create', { title, ...(project && { workspaceId: project }), ...(model && { model }) })
      id = thread.id
      state.created.add(id)
      const previous = key
      key = `thread:${id}`
      addThread(thread)
      setDraft(key, { text: sentRawText, tree, ...(model && { model }) })
      if ((state.drafts[previous]?.text ?? '') === sentRawText) setDraft(previous, { text: '', tree: undefined })
      if (files.length) {
        state.attach[key] = [...files]
        const prevRemaining = (state.attach[previous] || []).filter(item => !sentSet.has(item))
        if (prevRemaining.length) state.attach[previous] = prevRemaining
        else delete state.attach[previous]
      }
      if (version === state.selectionVersion) {
        switchContext(project, id, thread, true)
        version = state.selectionVersion
        state.sendingKey = key
        state.sendingVersion = version
        renderComposer()
      }
    }
    const accepted = await call('alma.send', {
      threadId: id,
      tree,
      prompt: text,
      ...(model && { model }),
      ...(paths.length && { attachments: paths }),
      ...(stagedAttachments.length && { stagedAttachments })
    })
    composerUI?.recordSent(key, text)
    // Clear only the exact sent text and attachments; never wipe newer text or attachments added after switching out and back.
    const draftUnchanged = (state.drafts[key]?.text ?? '') === sentRawText
    if (draftUnchanged) setDraft(key, { text: '' })
    if (files.length && Array.isArray(state.attach[key])) {
      const remaining = state.attach[key].filter(item => !sentSet.has(item))
      if (remaining.length) state.attach[key] = remaining
      else delete state.attach[key]
    }
    if (key === draftKey()) {
      if (draftUnchanged && draft.value === sentRawText) {
        draft.value = ''
        fitDraft()
      }
      renderAttachments()
    }
    if (version === state.selectionVersion && key === draftKey()) {
      state.lastModel = accepted.model || state.lastModel
      if (model && accepted.model && accepted.model !== model) showFeedback(`Alma 本轮实际使用 ${modelName(accepted.model)}`)
      else if (accepted.steered) showFeedback('Alma 已将消息加入当前运行')
      state.run = { busy: true, state: 'running', optimistic: true }
      state.sentAt = Date.now()
      renderHeader()
      jumpLatest()
      void syncThread()
      void refreshActivity()
      draft.focus()
    }
  } catch (error) {
    if (state.selectionVersion === version && key === draftKey()) {
      showFeedback(`发送未确认：${errorText(error)}。草稿已保留。`, true)
    }
  } finally {
    state.sending = false
    state.sendingKey = ''
    state.sendingVersion = -1
    renderComposer()
  }
}

// Ask Alma to title the selected thread from its own messages. Alma writes the title itself and
// answers it, so the panel only merges that title into the row it already has; a second click while
// one is in flight is ignored.
let retitling = false
async function generateThreadTitle() {
  const thread = selectedThread()
  const version = state.selectionVersion
  if (!thread || retitling) return
  toggleThreadMenu(false)
  retitling = true
  showFeedback('正在让 Alma 生成标题…')
  try {
    const result = await call('alma.thread.retitle', { threadId: thread.id })
    const title = typeof result?.title === 'string' ? result.title.trim() : ''
    if (!title) throw new Error('Alma 没有返回标题')
    const updated = { ...thread, title }
    addThread(updated)
    if (state.selectionVersion === version && state.selected === updated.id) {
      state.current = updated
      queueSave()
      renderNavigation()
      renderHeader()
      showFeedback(`标题已更新：${title}`)
    }
  } catch (error) {
    if (state.selectionVersion === version && state.selected === thread.id) {
      showFeedback(`生成标题失败：${errorText(error)}`, true)
    }
  } finally {
    retitling = false
  }
}

function openEditor(kind) {
  const thread = selectedThread()
  if (kind !== 'project' && !thread) return
  toggleThreadMenu(false)
  state.edit = { kind, thread }
  $('edit-title').textContent = { project: '新建项目', rename: '重命名会话', move: '移动到项目' }[kind]
  $('name-label').textContent = kind === 'project' ? '项目名' : '会话标题'
  $('name-field').hidden = kind === 'move'
  $('path-field').hidden = kind !== 'project'
  $('move-field').hidden = kind !== 'move'
  $('edit-name').value = kind === 'rename' ? thread.title : ''
  $('edit-path').value = ''
  $('edit-error').hidden = true
  $('apply-edit').textContent = kind === 'project' ? '创建' : '保存'
  if (kind === 'move') {
    const targets = state.catalog.workspaces.filter(project => project.id !== thread.workspaceId)
    $('move-target').replaceChildren(...targets.map(project => new Option(project.name, project.id)))
  }
  dialog.showModal()
  $(kind === 'move' ? 'move-target' : 'edit-name').focus()
}

async function submitEditor() {
  if (!state.edit || state.saving) return
  const { kind, thread } = state.edit
  const name = $('edit-name').value.trim()
  const path = $('edit-path').value.trim()
  const destination = $('move-target').value
  if (kind === 'move' ? !destination : !name) return
  state.saving = $('apply-edit').disabled = $('cancel-edit').disabled = true
  $('edit-error').hidden = true
  try {
    if (kind === 'project') {
      const project = await call('alma.project.create', { name, ...(path && { path }) })
      state.catalog.workspaces = [project, ...state.catalog.workspaces.filter(item => item.id !== project.id)]
      switchContext(project.id)
      setExplorer(false, false)
    } else {
      const updated = await call('alma.thread.update', { threadId: thread.id, ...(kind === 'rename' ? { title: name } : { workspaceId: destination }) })
      addThread(updated)
      if (state.selected === updated.id) {
        state.current = updated
        if (kind === 'move') state.project = destination
        queueSave()
        renderNavigation()
        renderHeader()
      }
    }
    dialog.close()
    draft.focus()
  } catch (error) {
    $('edit-error').textContent = errorText(error)
    $('edit-error').hidden = false
  } finally {
    state.saving = $('apply-edit').disabled = $('cancel-edit').disabled = false
  }
}

async function initialize() {
  // Orca derives a frame's surface from its entry path, so a panel whose entry file is also a custom
  // editor's can be handed the editor document facade; a panel is never sent an editor document, and
  // that get() would then never settle. The chat does not read the document, so only ask for it (the
  // subscription signal) and never let it hold up the composer.
  if (host.document) void host.document.get().catch(() => {})
  const [saved, settings, seen] = await Promise.all([
    loadPersisted(), host.settings.get().catch(() => ({})), host.storage.get(seenKey).catch(() => null)
  ])
  state.project = saved.view?.project ?? settings.defaultProject ?? ''
  state.selected = saved.view?.selected ?? ''
  // A restored selection is treated as a directory one: the catalog that loads next decides whether
  // it still exists, and a saved thread Alma no longer lists is the stale case this cleanup serves.
  state.listedSelection = Boolean(state.selected)
  state.drafts = saved.drafts
  state.defaultModel = settings.defaultModel || ''
  // Read before the first results snapshot is applied, so a result already read is not announced again.
  if (Array.isArray(seen)) state.seenDispatches = new Set(seen.filter(key => typeof key === 'string').slice(-seenLimit))
  state.initialized = true
  state.historyLoading = !!state.selected
  showContext()
  await Promise.all([refreshCatalog(), refreshModels(), syncThread(), refreshApprovals(), refreshQuestions(), refreshDispatchResults(), refreshTreeMatch({ autoSelect: true })])
}

$('show-explorer').onclick = () => setExplorer(true)
$('hide-explorer').onclick = $('scrim').onclick = () => setExplorer(false)
$('new-chat').onclick = $('new-chat-quick').onclick = newChat

// Resolve the worktree only on request. Never move an existing conversation or send its draft.
function bindWorktrees() {
  const modal = $('trees-dialog'), list = $('trees-list'), mode = $('trees-mode')
  const apply = $('trees-apply'), cancel = $('trees-cancel'), name = $('trees-name'), terminal = $('trees-terminal')
  const note = $('trees-note'), error = $('trees-error')
  let trees = [], epoch = 0, saving = false, selection = 0, truncated = false
  const selected = () => trees.find(tree => tree.id === list.value)
  const params = ({ id, path, branch }) => ({ id, path, branch })
  const fail = reason => {
    error.textContent = reason?.message || String(reason)
    error.hidden = false
  }
  const update = async () => {
    const serial = ++epoch, tree = selected(), create = mode.value === 'create', focus = mode.value === 'terminal'
    $('trees-path').textContent = tree?.path || ''
    $('trees-name-label').hidden = !create
    $('trees-terminal-label').hidden = !focus
    apply.textContent = create ? '创建并关联' : focus ? '前往终端' : '新建会话'
    note.textContent = (truncated ? 'Orca 仅返回了部分工作树。' : '') + (create
      ? '从该分支的已提交版本创建工作树，跳过安装脚本。未提交的修改会留在原目录。'
      : focus ? '只切换到该终端，不发送命令或聊天记录。' : '自动匹配本地 Alma 项目，找不到时会关联此目录。首次发送时创建会话。')
    error.hidden = true
    terminal.replaceChildren()
    apply.disabled = !tree || focus || (create && (!tree.projectId || !tree.branch || !name.value.trim()))
    if (!tree || !focus) return
    try {
      const data = await call('alma.trees.terminals', params(tree))
      if (!modal.open || serial !== epoch) return
      data.terminals.forEach((term, i) => terminal.add(new Option(term.title || `终端 ${i + 1}`, term.id)))
      if (!terminal.length) fail('所选工作树中没有打开的终端。')
      else apply.disabled = false
    } catch (err) { if (serial === epoch) fail(err) }
  }
  const openSelector = async (operation = 'use') => {
    if (saving || modal.open) return
    const serial = ++epoch
    selection = state.selectionVersion
    mode.value = operation
    name.value = ''
    trees = []
    list.replaceChildren()
    list.disabled = mode.disabled = apply.disabled = true
    error.hidden = true
    $('trees-path').textContent = ''
    $('trees-name-label').hidden = $('trees-terminal-label').hidden = true
    note.textContent = '正在读取本机 Orca 工作树…'
    modal.showModal()
    try {
      const result = await call('alma.trees.list')
      if (!modal.open || serial !== epoch) return
      trees = result.trees
      truncated = result.truncated
      if (!trees.length) throw new Error('请先在 Orca 中添加本地 Git 仓库。')
      for (const tree of trees) list.add(new Option(`${tree.name} · ${tree.branch || 'HEAD'}${tree.id === result.current ? '（当前）' : ''}`, tree.id))
      const bound = activeDraft().tree
      const preferred = trees.find(tree => tree.id === bound?.id && tree.path === bound.path && tree.branch === bound.branch)
        || trees.find(tree => tree.path === projectFor(currentProjectId())?.path) || trees.find(tree => tree.id === result.current)
      const current = trees.find(tree => tree.id === result.current)
      focusedTree = current && { workspaceId: current.id, branch: current.branch }
      renderWorkStrip()
      if (preferred) list.value = preferred.id
      list.disabled = mode.disabled = false
      await update()
    } catch (err) { if (serial === epoch) { note.textContent = ''; fail(err) } }
  }
  $('choose-tree').onclick = $('work-branch').onclick = () => openSelector()
  $('work-terminal').onclick = () => openSelector('terminal')
  list.onchange = mode.onchange = name.oninput = update
  modal.oncancel = event => { if (saving) event.preventDefault() }
  modal.onclose = () => { epoch++ }
  cancel.onclick = () => modal.close()
  apply.onclick = async () => {
    const tree = selected()
    if (!tree || saving || apply.disabled) return
    const inputs = [apply, cancel, list, mode, name, terminal]
    inputs.forEach(item => { item.disabled = true })
    error.hidden = true
    saving = true
    try {
      if (mode.value === 'terminal') {
        const result = await call('alma.trees.focus', { ...params(tree), terminalId: terminal.value })
        if (!result.focused) throw new Error('终端已变动，请重新选择。')
        modal.close()
        return
      }
      const project = await call('alma.trees.use', { ...params(tree), ...(mode.value === 'create' && { createName: name.value.trim() }) }, { timeoutMs: 90000 })
      modal.close()
      if (selection !== state.selectionVersion) { showFeedback('项目已关联，当前会话已变动，请从项目列表打开。'); return }
      state.catalog.workspaces = [project, ...state.catalog.workspaces.filter(item => item.id !== project.id)]
      setExplorer(false, false)
      setDraft(`new:${project.id}`, { tree: project.tree })
      switchContext(project.id)
      showFeedback(`工作树 · ${project.tree.branch} · ${project.path}`)
      draft.focus()
    } catch (err) { fail(err) } finally {
      saving = false
      inputs.forEach(item => { item.disabled = false })
    }
  }
}
bindWorktrees()
// Older hosts may not expose the focus event. The worker always rechecks on send.
try {
  host.on?.('workspace.changed', ({ context }) => {
    focusedTree = context
    renderWorkStrip()
    void refreshTreeMatch()
  })
} catch { /* Optional on old Orca versions. */ }
$('thread-search').oninput = () => { renderNavigation(); scheduleSearch() }
$('thread-search').addEventListener('keydown', event => {
  if (event.key !== 'Enter') return
  const first = state.search.results[0]
  if (!first) return
  event.preventDefault()
  openSearchHit(first)
})
$('model-search').oninput = renderModels
bindModelPickerKeyboard({
  searchInput: $('model-search'),
  listEl: $('models'),
  onClose: () => { togglePicker(false); $('choose-model').focus() }
})
$('choose-model').onclick = () => togglePicker($('model-picker').hidden)
$('attach').onclick = () => toggleAttach($('attach-form').hidden)
$('attach-add').onclick = () => void addAttachment()
$('attach-path').onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    void addAttachment()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    toggleAttach(false)
    $('attach').focus()
  }
}
$('thread-actions').onclick = () => toggleThreadMenu($('thread-menu').hidden)
$('refresh').onclick = () => void Promise.all([refreshCatalog(), refreshModels(), syncThread(), refreshTreeMatch()])
$('older').onclick = () => void loadOlder()
$('latest').onclick = jumpLatest
transcript.onscroll = () => updateLatestButton()
$('new-project').onclick = () => openEditor('project')
$('project-info').onclick = () => openProjectDialog('card')
$('open-project').onclick = () => openProjectDialog('card')
$('open-skills').onclick = openSkillsDialog
$('context-usage').onclick = () => toggleContextPanel()
$('activity-usage').onclick = () => toggleActivityPanel()
$('compact-thread').onclick = () => void compactThread()
$('compact-menu').onclick = () => void compactThread()
$('close-skills').onclick = closeSkillsDialog
$('skills-refresh').onclick = () => void loadSkills(true)
$('skill-search').oninput = event => {
  state.skillsDialog.query = event.target.value
  renderSkills()
}
$('skill-close').onclick = () => {
  state.skillsDialog.detailId = ''
  state.skillsDialog.detail = null
  renderSkills()
  $('skill-search').focus()
}
$('skill-enabled').onchange = event => {
  if (state.skillsDialog.detail) void toggleSkill(state.skillsDialog.detail, event.target.checked)
}
skillsDialog.addEventListener('cancel', event => {
  if (state.skillsDialog.savingId) {
    event.preventDefault()
    return
  }
  state.skillsDialog.detailId = ''
  state.skillsDialog.detail = null
})
$('open-memories').onclick = openMemoriesDialog
$('delete-thread').onclick = () => void requestDeleteThread()
$('open-traces').onclick = openTraces
$('traces-close').onclick = closeTraces
$('traces-refresh').onclick = () => void refreshTraces()
tracesDialog.addEventListener('cancel', () => {
  state.traces.threadId = ''
  state.traces.title = ''
  state.traces.traces = []
  state.traces.loading = false
  state.traces.error = ''
  state.traces.steps = {}
})
tracesDialog.addEventListener('close', () => { if (!$('thread-menu').hidden) $('open-traces').focus() })
$('open-trash').onclick = openTrashDialog
$('close-trash').onclick = closeTrashDialog
$('trash-refresh').onclick = () => void loadTrash()
trashDialog.addEventListener('cancel', () => {
  clearTimeout(trashPurgeTimer)
  state.trashDialog.purgeId = ''
})
trashDialog.addEventListener('close', () => $('open-trash').focus())
$('open-loops').onclick = openLoopsDialog
$('close-loops').onclick = closeLoopsDialog
$('loops-refresh').onclick = () => void refreshLoops()
loopsDialog.addEventListener('cancel', () => {
  clearTimeout(loopsStopTimer)
  state.loopsDialog.stopId = ''
})
const restoreDialogTriggerFocus = trigger => {
  const more = $('more-tools')
  if (trigger && more?.contains(trigger) && !more.open) {
    more.querySelector('summary')?.focus()
    return
  }
  trigger?.focus()
}
loopsDialog.addEventListener('close', () => restoreDialogTriggerFocus($('open-loops')))
$('open-mcp').onclick = openMcpDialog
$('close-mcp').onclick = closeMcpDialog
$('mcp-refresh').onclick = () => void refreshMcpDialog()
mcpDialog.addEventListener('cancel', () => {
  state.mcp.open = {}
  state.mcp.openResources = {}
  state.mcp.reads = {}
})
mcpDialog.addEventListener('close', () => restoreDialogTriggerFocus($('open-mcp')))
$('open-providers').onclick = openProvidersDialog
$('close-providers').onclick = closeProvidersDialog
$('providers-refresh').onclick = () => void refreshProvidersDialog()
providersDialog.addEventListener('cancel', () => {
  state.providers.open = {}
})
providersDialog.addEventListener('close', () => restoreDialogTriggerFocus($('open-providers')))
$('open-connections').onclick = openConnectionsDialog
$('close-connections').onclick = closeConnectionsDialog
$('connections-refresh').onclick = () => void refreshConnections()
connectionsDialog.addEventListener('close', () => restoreDialogTriggerFocus($('open-connections')))
$('open-extensions').onclick = openExtensionsDialog
$('close-extensions').onclick = closeExtensionsDialog
$('extensions-refresh').onclick = () => void refreshExtensionsDialog()
extensionsDialog.addEventListener('close', () => {
  // A close queued before an immediate reopen must not clobber the newer open's state.
  if (extensionsDialog.open) return
  // Escape closes the dialog without the button's handler: invalidate an in-flight read too.
  state.extensions.request += 1
  state.extensions.loading = false
  state.extensions.open = false
  restoreDialogTriggerFocus($('open-extensions'))
})
$('open-vitals').onclick = openVitalsDialog
$('close-vitals').onclick = closeVitalsDialog
$('vitals-refresh').onclick = () => void refreshVitals()
vitalsDialog.addEventListener('close', () => restoreDialogTriggerFocus($('open-vitals')))
$('open-rearview').onclick = openRearviewDialog
$('rearview-close').onclick = closeRearviewDialog
$('rearview-refresh').onclick = () => void refreshRearviewDialog()
rearviewDialog.addEventListener('close', () => restoreDialogTriggerFocus($('open-rearview')))
$('open-gallery').onclick = openGalleryDialog
$('gallery-close').onclick = closeGalleryDialog
$('gallery-refresh').onclick = () => void refreshGalleryDialog()
$('gallery-more').onclick = () => void loadGallery({ more: true })
galleryDialog.addEventListener('close', () => restoreDialogTriggerFocus($('open-gallery')))
$('close-memories').onclick = closeMemoriesDialog
$('memories-refresh').onclick = () => {
  // Refresh means the list: a leftover query would otherwise re-run a search and count another access.
  state.memoriesDialog.query = ''
  state.memoriesDialog.items = []
  state.memoriesDialog.total = 0
  state.memoriesDialog.offset = 0
  $('memory-search').value = ''
  renderMemories()
  void loadMemoryEmbedding()
  void loadMemories()
}
$('memories-more').onclick = () => void loadMemories({ append: true })
$('memory-new').onclick = () => openMemoryForm()
$('memory-cancel').onclick = closeMemoryForm
$('memory-form').onsubmit = event => { event.preventDefault(); void saveMemory() }
memoriesDialog.addEventListener('cancel', event => {
  // Esc closes the form first; a save in flight is not interrupted.
  if (state.memoriesDialog.saving) {
    event.preventDefault()
    return
  }
  if (!$('memory-form').hidden) {
    event.preventDefault()
    closeMemoryForm()
  }
})
$('memory-search').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  state.memoriesDialog.query = $('memory-search').value
  state.memoriesDialog.items = []
  state.memoriesDialog.total = 0
  state.memoriesDialog.offset = 0
  renderMemories()
  void loadMemories()
})
$('open-usage').onclick = openUsageDialog
$('close-usage').onclick = closeUsageDialog
for (const button of document.querySelectorAll('#usage-dialog .usage-periods button')) {
  button.onclick = () => { if (!state.usageDialog.loading || state.usageDialog.period !== button.dataset.period) void loadUsage(button.dataset.period) }
}
usageDialog.addEventListener('cancel', () => { state.usageDialog.usage = null })
$('open-prompts').onclick = openPromptsDialog
$('close-prompts').onclick = closePromptsDialog
$('prompt-new').onclick = () => openPromptForm()
$('prompt-cancel').onclick = cancelPromptForm
$('prompt-form').onsubmit = event => { event.preventDefault(); void savePrompt() }
$('prompt-search').oninput = event => {
  state.promptsDialog.query = event.target.value
  renderPrompts()
}
promptsDialog.addEventListener('cancel', event => {
  // Esc closes the form first, then the dialog; a save in flight is not interrupted.
  if (state.promptsDialog.saving) {
    event.preventDefault()
    return
  }
  if (state.promptsDialog.editing !== null) {
    event.preventDefault()
    cancelPromptForm()
    return
  }
  state.promptsDialog.confirmId = ''
})
$('open-orchestration').onclick = openOrchestrationDialog
$('routine-new').onclick = () => openRoutineForm()
$('heartbeat-form').noValidate = true
$('heartbeat-form').onsubmit = event => { event.preventDefault(); void saveHeartbeat() }
for (const id of ['heartbeat-enabled', 'heartbeat-interval', 'heartbeat-start', 'heartbeat-end']) {
  $(id).addEventListener('input', () => {
    state.orchestrationDialog.heartbeatDirty = true
    state.orchestrationDialog.heartbeatNotice = ''
  })
}
$('close-orchestration').onclick = closeOrchestrationDialog
$('orchestration-refresh').onclick = () => {
  void Promise.all([
    refreshCatalog(), refreshApprovals(), refreshQuestions(), refreshDispatchResults(), loadOrchestration(), loadOverviewSources(),
    loadRoutines(), loadHeartbeat(), loadBoards(), loadSwarms(), loadHerdr(), loadHerdrSleeping()
  ])
}
$('herdr-new').onclick = openHerdrForm
$('herdr-cancel').onclick = closeHerdrForm
$('herdr-form').onsubmit = event => { event.preventDefault(); void launchHerdr() }
$('herdr-screen-refresh').onclick = () => { state.herdrScreen.loading = false; void loadHerdrScreen() }
$('herdr-screen-close').onclick = closeHerdrScreen
$('agent-task-refresh').onclick = refreshAgentTask
$('agent-task-close').onclick = closeAgentTask
$('agent-task-resume').onclick = () => {
  const task = state.agentTask
  if (!task.detail || task.busy || agentTaskRunning(task.detail.task.status)) return
  if (!task.confirm) {
    task.confirm = true
    renderAgentTask()
    return
  }
  void resumeAgentTask()
}
agentTaskDialog.addEventListener('close', () => {
  const task = state.agentTask
  task.id = ''
  task.detail = null
  task.loading = false
  task.error = ''
  task.confirm = false
  task.busy = false
  task.notice = ''
  focusAgentTaskOpener()
})
$('herdr-send-form').onsubmit = event => { event.preventDefault(); void sendHerdrTask() }
$('herdr-keys').addEventListener('click', event => {
  const button = event.target.closest('[data-key]')
  if (!button) return
  sendHerdrKey(button.dataset.key)
})
$('herdr-run-form').onsubmit = event => { event.preventDefault(); void runHerdrShellCommand() }
$('herdr-run-text').addEventListener('input', () => {
  if (!state.herdrScreen.runConfirm) return
  clearTimeout(herdrRunTimer)
  state.herdrScreen.runConfirm = false
  renderHerdrScreen()
})
$('herdr-answer-form').onsubmit = event => { event.preventDefault(); void answerHerdrChoice(false) }
$('herdr-answer-submit').onclick = () => void answerHerdrChoice(true)
$('herdr-follow-form').onsubmit = event => { event.preventDefault(); void followHerdrChat() }
$('herdr-unfollow').onclick = () => void stopFollowingHerdrChat()
$('herdr-close-chat').onclick = () => void requestCloseHerdrChat()
herdrScreenDialog.addEventListener('cancel', event => {
  if (state.herdrScreen.sending || state.herdrScreen.answering || state.herdrScreen.following || state.herdrScreen.closing || state.herdrScreen.keyBusy || state.herdrScreen.running) event.preventDefault()
})
herdrScreenDialog.addEventListener('close', () => {
  clearTimeout(herdrCloseTimer)
  clearTimeout(herdrKeyTimer)
  clearTimeout(herdrRunTimer)
  state.herdrScreen.paneId = ''
  state.herdrScreen.text = ''
  state.herdrScreen.error = ''
  state.herdrScreen.sendError = ''
  state.herdrScreen.answerError = ''
  state.herdrScreen.next = null
  state.herdrScreen.followed = false
  state.herdrScreen.following = false
  state.herdrScreen.followError = ''
  state.herdrScreen.closeConfirm = false
  state.herdrScreen.closeError = ''
  state.herdrScreen.keyConfirm = ''
  state.herdrScreen.keyBusy = false
  state.herdrScreen.keyError = ''
  state.herdrScreen.runConfirm = false
  state.herdrScreen.running = false
  state.herdrScreen.runError = ''
})
$('dispatch-form').onsubmit = event => { event.preventDefault(); void dispatchTask() }
$('project-task-form').onsubmit = event => { event.preventDefault(); void startProjectTask() }
$('project-task-text').onkeydown = event => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    void startProjectTask()
  }
}
$('dispatch-task').onkeydown = event => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    void dispatchTask()
  }
}
orchestrationDialog.addEventListener('cancel', event => {
  if (state.orchestrationDialog.sending || state.orchestrationDialog.herdrSaving || state.orchestrationDialog.projectTask.busy) {
    event.preventDefault()
    return
  }
  // Esc closes the launch form first, then the dialog.
  if (!$('herdr-form').hidden) {
    event.preventDefault()
    closeHerdrForm()
  }
})
orchestrationDialog.addEventListener('close', () => {
  stopOrchestrationPoll()
  clearTimeout(confirmStopTimer)
  clearTimeout(boardConfirmTimer)
  state.orchestrationDialog.confirmStop = ''
  resetSteer()
  state.orchestrationDialog.routineConfirm = ''
  state.orchestrationDialog.boardBusy = ''
  state.orchestrationDialog.boardCardBusy = ''
  state.orchestrationDialog.boardCardConfirm = ''
  state.orchestrationDialog.boardAdd = ''
  state.orchestrationDialog.boardAddTitle = ''
  state.orchestrationDialog.boardAddBody = ''
  state.orchestrationDialog.boardAddError = ''
  state.orchestrationDialog.boardAddBusy = false
  resetBoardEdit()
  resetBoardWrites()
  state.orchestrationDialog.boardOpen = {}
  state.orchestrationDialog.swarmOpen = {}
  state.orchestrationDialog.swarmDetails = {}
  state.orchestrationDialog.swarmDetailLoading = {}
  state.orchestrationDialog.swarmDetailErrors = {}
  state.orchestrationDialog.herdrTargets = null
  state.orchestrationDialog.herdrTargetsLoading = false
  state.orchestrationDialog.herdrTargetsError = ''
  closeHerdrForm()
})
$('close-project').onclick = closeProjectDialog
$('tab-card').onclick = () => { setProjectTab('card'); renderProjectAgents() }
$('tab-config').onclick = () => { setProjectTab('config'); renderProjectAgents() }
$('tab-agents').onclick = () => {
  setProjectTab('agents')
  if (!state.projectDialog.agents && !state.projectDialog.agentsError) void loadProjectAgents()
  else renderProjectAgents()
}
$('tab-plan').onclick = () => {
  setProjectTab('plan')
  if (!state.projectDialog.plan) void loadPlan(state.projectDialog.id)
  else renderPlan()
}
$('plan-claim').onclick = () => void claimPlanNext()
$('plan-refresh').onclick = () => {
  const dialogState = state.projectDialog
  if (!dialogState.id || dialogState.planBusy) return
  dialogState.planWriteError = ''
  void loadPlan(dialogState.id)
}
$('tab-rules').onclick = () => {
  setProjectTab('rules')
  if (!state.projectDialog.rules) void loadRules(state.projectDialog.id)
  else renderRules()
}
$('rules-enabled').onchange = event => void toggleRulesEnabled(event.target.checked)
$('rules-clear').onclick = () => requestClearRules()
$('rules-mode-rules').onchange = () => {
  if ($('rules-mode-rules').checked) chooseRulesScope('rules')
}
$('rules-mode-readonly').onchange = () => {
  if ($('rules-mode-readonly').checked) chooseRulesScope('readonly')
}
$('rules-readonly-cancel').onclick = () => {
  state.projectDialog.rulesScopeConfirm = false
  renderRules()
}
$('rules-readonly-confirm-button').onclick = () => chooseRulesScope('readonly', true)
const copyRule = event => {
  const copy = event.target.closest('.rules-copy')
  if (!copy) return false
  void copyRuleCommand(copy.dataset.command || '')
  return true
}
$('rules-list').onclick = event => {
  if (copyRule(event)) return
  const refresh = event.target.closest('.rules-refresh')
  if (refresh && !refresh.disabled) {
    void addRule(refresh.dataset.operation)
    return
  }
  const remove = event.target.closest('.rules-remove')
  if (remove && !remove.disabled) void removeRule(remove.dataset.ruleId)
}
$('rules-catalog').onclick = event => {
  if (copyRule(event)) return
  const add = event.target.closest('.rules-add')
  if (add && !add.disabled) void addRule(add.dataset.operation)
}
$('resume-add').onclick = addResume
$('resume-uri').onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); addResume() }
}
$('resume-label').onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); addResume() }
}
$('project-refresh').onclick = () => {
  const id = state.projectDialog.id
  if (!id) return
  state.projectDialog.agents = null
  state.projectDialog.agentsError = ''
  state.projectDialog.plan = null
  state.projectDialog.planError = ''
  state.projectDialog.planWriteError = ''
  state.projectDialog.planNotice = ''
  state.projectDialog.planClaim = null
  state.projectDialog.planForm = null
  state.projectDialog.planConfirm = ''
  clearPlanConfirm()
  state.projectDialog.rules = null
  state.projectDialog.rulesError = ''
  state.projectDialog.rulesBusy = ''
  if (state.projectDialog.tab === 'plan') renderPlan()
  if (state.projectDialog.tab === 'rules') renderRules()
  void loadProjectDialog(id)
}
$('project-form').onsubmit = event => { event.preventDefault(); void saveProjectDialog() }
projectDialog.addEventListener('cancel', event => { if (state.projectDialog.saving) event.preventDefault() })
projectDialog.addEventListener('close', () => clearPlanConfirm())
$('rename').onclick = () => openEditor('rename')
$('ai-title').onclick = () => void generateThreadTitle()
$('move').onclick = () => openEditor('move')
$('favorite').onclick = () => void toggleFavorite()
$('pin-favorite').onclick = () => void toggleFavoritePin()
$('pin-sidebar').onclick = () => void toggleSidebarPin()
$('cancel-edit').onclick = () => dialog.close()
$('edit-form').onsubmit = event => { event.preventDefault(); void submitEditor() }
dialog.addEventListener('cancel', event => { if (state.saving) event.preventDefault() })
// Only macOS registers `alma://`; the worker refuses the deep link anywhere else, so do not offer it.
$('open-native').hidden = !/Mac/.test(navigator.platform)
const openNativeThread = () => {
  toggleThreadMenu(false)
  if (state.selected) void call('alma.thread.open', { threadId: state.selected }).catch(error => showFeedback(errorText(error), true))
}
$('open-native').onclick = openNativeThread
$('open-native-quick').onclick = openNativeThread

// Strictly read-only API compatibility self-check dialog.
async function runCompatCheck() {
  $('compat-refresh').disabled = true
  $('compat-summary').textContent = '正在只读检测接口兼容性…'
  $('compat-list').replaceChildren()
  try {
    const result = await call('alma.compat.check', {})
    renderCompatCheck({ listEl: $('compat-list'), summaryEl: $('compat-summary'), result, make })
  } catch (error) {
    renderCompatCheck({ listEl: $('compat-list'), summaryEl: $('compat-summary'), error: errorText(error), make })
  } finally {
    $('compat-refresh').disabled = false
  }
}
$('open-compat').onclick = () => {
  if (!compatDialog.open) compatDialog.showModal()
  void runCompatCheck()
}
$('compat-refresh').onclick = () => void runCompatCheck()
$('compat-close').onclick = () => compatDialog.close()
$('more-tools')?.addEventListener('click', event => {
  if (event.target.closest('button')) $('more-tools').open = false
})

function initBrandIcons() {
  for (const img of document.querySelectorAll('.brand-mark .brand-img')) {
    const mark = img.closest('.brand-mark')
    const letter = mark?.querySelector('.brand-letter')
    const showFallback = () => {
      img.hidden = true
      if (letter) letter.hidden = false
      mark?.classList.add('is-fallback')
    }
    const showImage = () => {
      img.hidden = false
      if (letter) letter.hidden = true
      mark?.classList.remove('is-fallback')
    }
    img.addEventListener('error', showFallback)
    img.addEventListener('load', () => {
      if (img.naturalWidth > 0) showImage()
      else showFallback()
    })
    if (img.complete && img.naturalWidth === 0) showFallback()
  }
}
initBrandIcons()

const composerUI = createComposerUI({
  draft,
  composerBox: document.querySelector('.composer'),
  menuEl: $('composer-menu'),
  make,
  button,
  call,
  getWorkspaceId: () => selectedThread()?.workspaceId || state.project || '',
  getDraftKey: () => draftKey(),
  getSelectionVersion: () => state.selectionVersion,
  showFeedback,
  onAttachPaths: (paths, ctx) => attachPaths(paths, ctx),
  onStageImage: payload => stageClipboardImage(payload),
  onBeginAttachmentWork: ctx => beginAttachPending(ctx.draftKey),
  onEndAttachmentWork: ctx => endAttachPending(ctx.draftKey),
  onOpenAttachFallback: () => toggleAttach(true),
  onDraftChanged: () => { setDraft(draftKey(), { text: draft.value }); fitDraft(); renderComposer() }
})

$('stop').onclick = async () => {
  const id = state.selected
  if (!id) return
  try {
    await call('alma.stop', { threadId: id })
    if (state.selected === id) void syncThread()
    if (state.selected === id) void refreshActivity()
  } catch (error) {
    if (state.selected === id) showFeedback(errorText(error), true)
  }
}
$('composer').onsubmit = event => { event.preventDefault(); void sendMessage() }
draft.oninput = () => { setDraft(draftKey(), { text: draft.value }); fitDraft(); renderComposer() }
draft.onkeydown = event => {
  if (composerUI.handleKeydown(event)) return
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    void sendMessage()
  }
}
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.model-control')) togglePicker(false)
  if (!event.target.closest('.composer-left')) toggleAttach(false)
  if (!event.target.closest('.composer')) composerUI.closeMenu()
  if (!event.target.closest('.chat-header .actions')) toggleThreadMenu(false)
  if (!event.target.closest('.context-control')) toggleContextPanel(false)
  if (!event.target.closest('.activity-control')) toggleActivityPanel(false)
  if (!event.target.closest('#more-tools') && $('more-tools')?.open) $('more-tools').open = false
})
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('trees-dialog').open || $('review-dialog').open || compatDialog.open || dialog.open || projectDialog.open || skillsDialog.open || memoriesDialog.open || trashDialog.open || loopsDialog.open || mcpDialog.open || providersDialog.open || rearviewDialog.open || galleryDialog.open || tracesDialog.open || usageDialog.open || promptsDialog.open || orchestrationDialog.open || agentTaskDialog.open || connectionsDialog.open || extensionsDialog.open || vitalsDialog.open) return
  if (!$('composer-menu').hidden) { composerUI.closeMenu(); draft.focus() }
  else if (!$('model-picker').hidden) { togglePicker(false); $('choose-model').focus() }
  else if (!$('context-panel').hidden) { toggleContextPanel(false); $('context-usage').focus() }
  else if (!$('activity-panel').hidden) { toggleActivityPanel(false); $('activity-usage').focus() }
  else if (!$('attach-form').hidden) { toggleAttach(false); $('attach').focus() }
  else if (!$('thread-menu').hidden) { toggleThreadMenu(false); $('thread-actions').focus() }
  else if ($('more-tools')?.open) { $('more-tools').open = false }
  else if (workspace.classList.contains('nav-open')) setExplorer(false)
})
compact.addEventListener('change', () => setExplorer(false, false))
const transcriptBounds = new ResizeObserver(() => {
  const main = document.querySelector('main')
  const bottom = main.getBoundingClientRect().bottom - transcript.getBoundingClientRect().bottom
  main.style.setProperty('--composer-height', `${bottom + 9}px`)
})
transcriptBounds.observe(transcript)
transcriptBounds.observe(document.querySelector('main'))

host.plugin.on('alma.catalog.changed', applyCatalog)
host.plugin.on('alma.dispatch.results', results => {
  dispatchResultsRevision += 1
  if (Array.isArray(results) && !results.length) {
    state.orchestrationDialog.projectTask.receipt = null
    renderProjectTaskReceipt()
  }
  applyDispatchResults(results)
})
host.plugin.on('alma.connection', ({ online, error }) => {
  const reconnected = online && state.online === false
  setOnline(online)
  $('connection').title = online ? '' : error || ''
  if (online) composerUI?.resetAvailability()
  if (reconnected) void Promise.all([refreshModels(), syncThread(), refreshApprovals(), refreshQuestions()])
})
host.plugin.on('alma.thread.changed', ({ threadId }) => { if (state.selected === threadId) void syncThread() })
// A reply being generated in the selected thread: keep one overlay message and grow it from the
// chunks. Events reach every frame; a frame applies only what belongs to the thread it shows.
host.plugin.on('alma.stream.added', ({ threadId, message }) => {
  if (!state.selected || threadId !== state.selected || !message?.id || message.role !== 'assistant') return
  if (state.stream?.id === message.id || state.history.some(item => item.id === message.id)) return
  state.stream = startOverlay(threadId, message)
  renderStream()
})
host.plugin.on('alma.stream.delta', delta => {
  if (!state.selected || !delta || delta.threadId !== state.selected || typeof delta.messageId !== 'string') return
  if (state.stream?.id !== delta.messageId) {
    // A chunk for a message history already has is a replay, not a new reply.
    if (state.history.some(message => message.id === delta.messageId)) return
    state.stream = startOverlay(delta.threadId, { id: delta.messageId, role: 'assistant', parts: [] })
  }
  if (!applyDelta(state.stream, delta)) return
  renderStream()
})
host.plugin.on('alma.model.changed', () => void refreshModels())
// Approvals reach every frame; each keeps its own map, so a request raised while this frame was
// closed is recovered by `alma.approval.list` (the socket's snapshot) and by the initial fetch.
host.plugin.on('alma.approval.show', approval => {
  if (!approval?.requestId) return
  state.approvals.set(approval.requestId, approval)
  renderApprovals()
})
host.plugin.on('alma.approval.resolved', decision => {
  if (!decision?.requestId) return
  if (state.approvalRemember?.requestId === decision.requestId) state.approvalRemember = null
  if (state.approvals.delete(decision.requestId)) renderApprovals()
})
host.plugin.on('alma.approval.list', list => applyApprovalList(list))
// Rules can also change from another frame of the same panel; the worker broadcasts the new state.
// A broadcast belongs to one service, so a state for a different service than the dialog is showing
// is ignored rather than drawn over the current project's rules.
host.plugin.on('alma.approval.rules.changed', rules => {
  const dialogState = state.projectDialog
  if (!rules?.workspaceId || dialogState.id !== rules.workspaceId) return
  if (dialogState.rules?.service && dialogState.rules.service !== rules.service) return
  dialogState.rules = rules
  dialogState.rulesError = ''
  // The worker has just confirmed the stored scope, so any pending confirmation is stale.
  dialogState.rulesScopeConfirm = false
  dialogState.rulesClear = false
  renderRules()
})
// A request answered by a project rule leaves the pending list; say which rule acted and why not.
// A successful one is also appended to the open project's receipt list, so it remains visible without
// waiting for a reload; the worker keeps the durable, bounded copy.
host.plugin.on('alma.approval.auto', result => {
  if (!result?.requestId) return
  if (state.approvals.delete(result.requestId)) renderApprovals()
  if (result.ok === true) {
    const dialogState = state.projectDialog
    const rules = dialogState.rules
    if (rules && rules.service === result.service && rules.workspaceId === result.workspaceId) {
      rules.autoCount = (Number(rules.autoCount) || 0) + 1
      rules.recentAuto = [{
        at: Date.now(),
        operation: typeof result.operation === 'string' ? result.operation : 'safe-readonly',
        command: approvalAutoText(result.command)
      }, ...(Array.isArray(rules.recentAuto) ? rules.recentAuto : [])].slice(0, 20)
      renderRules()
    }
  }
  showFeedback(
    result.ok ? `已按项目规则自动批准：${result.command}` : `项目规则未能自动批准：${result.error || '未知原因'}`,
    !result.ok
  )
})
// Questions work the same way: `alma.question.list` is the socket's snapshot, so a frame opened after
// the request was raised still draws it.
host.plugin.on('alma.question.show', request => {
  if (!request?.requestId || !Array.isArray(request.questions) || !request.questions.length) return
  const old = state.questions.get(request.requestId)
  const answers = old?.answers?.length === request.questions.length
    ? old.answers
    : request.questions.map(() => ({ selected: [], custom: '' }))
  state.questions.set(request.requestId, { request, answers })
  renderQuestions()
})
host.plugin.on('alma.question.resolved', decision => {
  if (!decision?.requestId) return
  if (state.questions.delete(decision.requestId)) renderQuestions()
})
host.plugin.on('alma.question.list', list => applyQuestionList(list))
host.storage.onDidChange?.(({ key }) => { if (key.startsWith(draftPrefix)) void host.storage.get(key).then(value => followDraft(key, value)).catch(() => {}) })
const poll = setInterval(() => { if (!document.hidden && state.selected) void syncThread() }, 5000)
// Supervision polls on its own beat: only while the thread is working, the popover is open, or no
// read has succeeded yet (so a chip that would appear late is not missed).
const activityPoll = setInterval(() => {
  if (document.hidden || !state.selected) return
  if (state.activityOpen || !state.activitySeen || activityRunning(state.activity)) void refreshActivity()
}, 4000)
// Closing writes only what this frame changed and has not written yet; never another frame's drafts.
window.addEventListener('pagehide', () => {
  clearInterval(poll)
  clearInterval(activityPoll)
  if (state.initialized) void flush()
})
void initialize().catch(error => { setOnline(false); showFeedback(errorText(error), true) })
