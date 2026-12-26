export type AlmaWorkspace = {
  id: string
  name: string
  path: string
  default: boolean
  extra: boolean
}

export type AlmaThread = {
  id: string
  title: string
  workspaceId: string | null
  busy: boolean
  updatedAt: number
  model: string | null
  favorite: boolean
  favoritePinned: boolean
  favoriteOrder: number | null
  pinSlot: number | null
  // The thread this one was branched from, when it was: the sidebar marks it.
  parentId: string | null
}

// A conversation in Alma's recycle bin. Deleting a thread moves it here for 30 days; it can be
// restored to the directory or purged for good. Times are Alma's ISO stamps as milliseconds, or
// null when the row carries none.
export type AlmaTrashedThread = {
  id: string
  title: string
  messageCount: number
  deletedAt: number | null
  expiresAt: number | null
}

export type AlmaPart = {
  kind: 'text' | 'tool' | 'attachment'
  text: string
  state?: string
  // Position in Alma's raw `parts` array; only streamed messages carry it, so the panel can match a
  // `text_append` chunk's `partIndex` to the part it belongs to.
  index?: number
  // An attachment's own metadata. `image` is Alma's gallery-cache path (`/api/gallery/cache/<file>`)
  // when the part is an image; the panel asks `alma.attachment.image` for bytes it can draw, because
  // the frame's CSP renders only `data:` images.
  mediaType?: string
  image?: string
}

// A local file the composer will attach. The frame cannot read or send file bytes (its request lane
// is 64 KiB and it has no file dialog), so it sends paths: the worker reads the bytes and hands them
// to Alma's own attachment endpoints.
export type AlmaAttachment = {
  path: string
  name: string
  mediaType: string
  kind: 'image' | 'file'
  size: number
}
// One path that cannot be attached, with the reason, so the composer can show it on a chip instead of
// failing the whole batch.
export type AlmaAttachmentProblem = { path: string; error: string }
export type AlmaAttachmentInspection = { attachments: AlmaAttachment[]; problems: AlmaAttachmentProblem[] }

// `versionIndex`/`versionCount` describe Alma's version slot for the message: a regenerate, an edit or
// a retry stores the alternative beside the original, and only one of them sits on the active path.
// They are present only when Alma supplies them (history rows and streamed `message_added` frames do).
export type AlmaMessage = {
  id: string
  role: string
  parts: AlmaPart[]
  at: number
  versionIndex?: number
  versionCount?: number
}
// A project's card: what the project is, what it is focused on right now, and the objects Alma's own
// window offers to resume from (`alma://kind/id` links with a label and an optional note).
export type AlmaProjectResume = { uri: string; label: string; note: string }
export type AlmaProjectCard = {
  brief: string
  focus: string
  resume: AlmaProjectResume[]
  updatedAt: number | null
}
// A project's run configuration: the resident collaborators and skills, the default model, and the
// boundary Alma enforces (only the listed tools, models, agents and MCP servers are allowed).
export type AlmaProjectConfig = {
  preferredAgents: string[]
  preferredSkills: string[]
  defaultModel: string | null
  defaultReasoningEffort: string | null
  restricted: { tools: string[]; models: string[]; agents: string[]; mcpServers: string[] }
  completionTemplates: string[]
  updatedAt: number | null
}
export type AlmaProjectInfo = {
  id: string
  name: string
  path: string
  card: AlmaProjectCard | null
  config: AlmaProjectConfig | null
}
// An agent Alma's own runtime knows: a coding CLI it discovered on this machine, or a managed agent
// profile from Alma's settings (a saved prompt plus its model and execution lane).
export type AlmaAgentCli = { name: string; bin: string; kind: string; icon: string; installed: boolean; version: string | null }
export type AlmaAgentProfile = {
  id: string
  name: string
  summary: string
  focus: string[]
  model: string | null
  executionMode: string
  enabled: boolean
  builtIn: boolean
}
// One task in Alma's subagent runtime, as the running list reports it. `runMinutes` is Alma's own
// whole-minute count, 0 when it did not send one.
export type AlmaAgentTask = { id: string; description: string; status: string; model: string; type: string; runMinutes: number }
// One finished task from Alma's `recent` list: the 20 most recently updated tasks whose status is
// completed or failed. `success` is Alma's own flag and can be absent; `error` is its free-text
// reason, already flattened to one line by the worker.
export type AlmaAgentTaskRecent = {
  id: string; description: string; status: string; model: string; type: string
  success: boolean | null; createdAt: number | null; completedAt: number | null; error: string
}
export type AlmaAgents = {
  clis: AlmaAgentCli[]
  profiles: AlmaAgentProfile[]
  running: number
  runningTasks: AlmaAgentTask[]
  recentTasks: AlmaAgentTaskRecent[]
  completed: number
  failed: number
}
// The 总览 counters for the three background surfaces 编排 does not already own. Each source is read
// on its own, so one failing store leaves only that source `unknown` rather than zero. Subagent rows
// reuse the Agents view's bounded mapping; loops and MCP carry counters only, never a loop prompt or
// a server's connection config.
export type AlmaOverviewLoops = { known: true; count: number } | { known: false }
export type AlmaOverviewSubagents = { known: true; running: number; tasks: AlmaAgentTask[] } | { known: false }
export type AlmaOverviewMcp = { known: true; connected: number; configured: number } | { known: false }
export type AlmaOverview = {
  loops: AlmaOverviewLoops
  subagents: AlmaOverviewSubagents
  mcp: AlmaOverviewMcp
}
// One task's detail: its prompt, result and the last messages of its conversation. Alma already cuts
// the prompt to 1000 characters and each message to 2000; the worker bounds them again and keeps only
// the last 60 messages, so `truncated` says Alma sent more than that.
export type AlmaAgentTaskDetail = {
  task: {
    id: string; description: string; prompt: string; type: string; model: string
    status: string; result: string; createdAt: number | null; updatedAt: number | null
  }
  messages: { role: string; content: string; at: number | null }[]
  truncated: boolean
}
// One skill Alma's skill library holds: a folder with a SKILL.md, discovered from Alma's bundled
// collection, Claude Code's `~/.claude/skills`, or the person's own Alma skills folder.
export type AlmaSkill = {
  id: string
  name: string
  description: string
  source: string
  enabled: boolean
  path: string
  updatedAt: number | null
  alwaysInject: boolean
  allowedTools: string[]
}
// The same skill plus its markdown body, which only the detail endpoint returns.
export type AlmaSkillDetail = AlmaSkill & { body: string }
export type AlmaSkills = { skills: AlmaSkill[]; personalPath: string | null }
// A saved prompt template from Alma's prompt library: a name and its text. `content` is inserted into
// the composer as written; any `{{placeholder}}` is left for the person to fill in.
export type AlmaPrompt = {
  id: string
  name: string
  content: string
  sortOrder: number
  updatedAt: number | null
}
export type AlmaPrompts = { prompts: AlmaPrompt[] }
// One image Alma has cached for a conversation: enough to draw a tile and open its thread. The bytes
// are a second, cached request (alma.attachment.image); no absolute path or message id crosses.
export type AlmaGalleryImage = {
  id: string
  threadId: string
  threadTitle: string
  mediaType: string
  filename: string
  width: number
  height: number
  createdAt: number | null
  image: string
}
export type AlmaGallery = {
  images: AlmaGalleryImage[]
  total: number
  hasMore: boolean
  offset: number
}
// One background run of Alma's personal runtime: a scheduled routine, a task dispatched to it, or an
// inbound request. `threadId` is the run's own conversation; `status` is Alma's (`running`, `done`,
// `failed`, `stopped`, or `waiting` while an approval blocks it).
export type AlmaPersonalRun = {
  id: string
  kind: string
  status: string
  title: string
  startedAt: number | null
  completedAt: number | null
  threadId: string
  costUsd: number
  steps: number
  error: string
  lastStep: string
  summary: string
}
// An action a background run is waiting for the person to allow, beyond the per-thread handoff.
export type AlmaPersonalApproval = {
  id: string
  runId: string | null
  threadId: string
  category: string
  action: string
  summary: string
  createdAt: number | null
}
// One row of Alma's own daily ledger: what its personal runtime finished, and — in the attention
// list — what failed and why. The summary is Alma's readable sentence, never a prompt or output.
export type AlmaTodayEntry = {
  id: string
  kind: string
  title: string
  status: string
  at: number | null
  threadId: string
  failure: string
  retries: number
  summary: string
}
// Alma's own day: the window it answered for, its counters, and the three disjoint lists.
export type AlmaToday = {
  date: string
  days: number
  running: number
  attention: AlmaTodayEntry[]
  items: AlmaTodayEntry[]
  quiet: AlmaTodayEntry[]
}
// Alma's background orchestration as one read: budget for today, the recent runs, approvals, and
// what Alma's own runtime did today (the 今日 section).
export type AlmaOrchestration = {
  threadId: string
  budget: { spentUsd: number; budgetUsd: number; over: boolean }
  running: number
  pendingApprovals: number
  approvals: AlmaPersonalApproval[]
  runs: AlmaPersonalRun[]
  today: AlmaToday
}
// One of Alma's cron jobs (a scheduled agent). Only an isolated job's prompt (`payload.agentTurn`)
// travels with it, because the edit form prefills it; a main-mode job's payload holds the check-in's
// thread and system event and never leaves the worker, so its `prompt` is empty.
export type AlmaRoutine = {
  id: string
  name: string
  schedule: string
  scheduleType: string
  executionMode: string
  enabled: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  lastResult: string
  runCount: number
  prompt: string
}
// One past run of a routine. `error` carries Alma's own result label (such as `[Delivery Success]`
// or `[Failed after 3 retries] …`), shown as-is.
export type AlmaRoutineRun = {
  id: string
  startedAt: number | null
  completedAt: number | null
  result: string
  error: string
  threadId: string
}
export type AlmaRoutines = { jobs: AlmaRoutine[] }
// Alma's autonomous heartbeat: whether the service is alive, when it last ticked, and the schedule
// the person can change. Group patrol is drawn read-only and never written by the panel.
export type AlmaHeartbeat = {
  running: boolean
  lastAt: number | null
  enabled: boolean
  intervalMinutes: number
  activeHoursStart: number
  activeHoursEnd: number
  patrol: { enabled: boolean; cooldownMinutes: number; quietMinutes: number; maxGroupsPerTick: number }
}
// One row of Alma's integrations: whether it is configured, a short state word, a bounded detail
// line and a count when the surface has a list. No path, token, address or account id ever crosses.
export type AlmaConnection = {
  key: string
  label: string
  available: boolean
  ok: boolean | null
  state: string
  detail: string
  count: number | null
}
export type AlmaConnections = { items: AlmaConnection[] }
// One extension the panel lists: an Alma plugin or a prompt app. Only the display metadata crosses;
// a plugin's manifest, paths, settings, permissions and install URL and a prompt app's template,
// placeholders, tools and window configuration are dropped in the worker.
export type AlmaExtensionPlugin = {
  id: string
  name: string
  description: string
  version: string
  enabled: boolean
}
export type AlmaExtensionPromptApp = {
  id: string
  name: string
  description: string
  enabled: boolean
}
// One source's independent result: its own availability and message, never the other source's.
export type AlmaExtensionSource<T> = {
  available: boolean
  error: string
  items: T[]
}
export type AlmaExtensions = {
  plugins: AlmaExtensionSource<AlmaExtensionPlugin>
  promptApps: AlmaExtensionSource<AlmaExtensionPromptApp>
}
// One block of a project's task graph: what Alma's plan mode would claim, work and review. The panel
// draws it and offers the same writes, so the worker maps only what it shows and clamps the counters.
export type AlmaPlanBlock = {
  ref: string
  type: string        // 'implementation' | 'review' | as Alma sent it
  title: string
  status: string      // 'pending' | 'ready' | 'in_progress' | 'blocked' | 'done'
  runs: number
  cycles: number
  maxReviewCycles: number | null
  outcome: string | null
  blockedReason: string | null
}
export type AlmaPlanTask = {
  id: string
  title: string
  status: string
  deps: string[]
  blocks: AlmaPlanBlock[]
}
// A project's task graph as the panel draws it. `current` names the block in progress (`T1:B1`);
// `hasFeedback` says an open review note waits, without exposing its text. `progress` is clamped so
// a broken row cannot draw a bar past its total.
export type AlmaPlan = {
  exists: boolean
  title: string
  goal: string
  tasks: AlmaPlanTask[]
  current: string | null
  hasFeedback: boolean
  progress: { done: number; total: number }
  updatedAt: string | null
}
// What Alma handed out for "claim the next step". `kind` is `block` for an implementation or review
// block (then `ref` is set), `feedback` for an open review note (then `feedbackId` is set and `ref`
// is empty), or `none` when there is nothing claimable. `packet` is the work packet as plain text;
// `alreadyClaimed` says a previous claim for this block was reused. Alma's own result paths are not
// carried: the panel never shows or needs them.
export type AlmaPlanClaim = {
  kind: 'block' | 'feedback' | 'none'
  ref: string
  blockType: string
  feedbackId: string
  alreadyClaimed: boolean
  packet: string
  reason: string
}
// An implementation report handed to Alma. `next` is Alma's short hint for what to do next.
export type AlmaPlanSubmit = { ref: string; runId: string; status: string; next: string }
// A review verdict. `outcome` may be `max_cycles` when Alma stops the loop; `feedbackId` is set when
// `needs_changes` opened a review note. Alma's result path is not carried.
export type AlmaPlanReview = {
  ref: string
  verdict: string
  cycles: number
  status: string
  outcome: string | null
  feedbackId: string
  next: string
}
// A resolved review note: which note was closed and which review block it belonged to.
export type AlmaPlanResolve = { feedbackId: string; reviewRef: string; next: string }
// Archive result. Alma answers with the directory it archived into; the panel only learns whether
// the plan is gone, never a machine path.
export type AlmaPlanArchive = { archived: boolean }
// An Alma board: a task board whose cards each run in their own herdr chat. `counts` is Alma's own
// per-column tally plus the cards waiting on the person. The panel reads boards, adds a card, moves
// one between columns, starts or continues it, edits its title and body, and deletes it.
export type AlmaBoardCounts = { todo: number; doing: number; review: number; done: number; needsYou: number }
export type AlmaBoard = {
  id: string
  name: string
  parallel: number
  follow: boolean
  agent: string | null
  workspace: string | null
  updatedAt: string | null
  counts: AlmaBoardCounts
}
// The chat behind a card, when it has one: where it runs and what it is doing.
export type AlmaBoardCardChat = {
  paneId: string
  agent: string
  status: string
  title: string | null
}
export type AlmaBoardCard = {
  id: string
  title: string
  body: string
  column: string
  order: number
  agent: string | null
  needsYou: boolean
  error: string | null
  chat: AlmaBoardCardChat | null
}
export type AlmaBoards = { boards: AlmaBoard[] }
// The card Alma returns after a move or a start; `error` is why a start could not launch its chat.
export type AlmaBoardCardRun = { card: AlmaBoardCard; error: string | null }
// A card that took more work: Alma hands the text to its chat and puts the card back in progress,
// or, when the chat is gone, appends the text to the card and starts it.
export type AlmaBoardCardSend = { card: AlmaBoardCard; error: string | null }
// A deleted card; its chat stays open in herdr.
export type AlmaBoardCardRemove = { cardId: string }
// A deleted board. Its cards and attachment files go with it; the herdr chats those cards started
// are left running.
export type AlmaBoardRemove = { boardId: string }
// An Alma swarm: a herdr chat where one coordinator and several worker agents talk over a shared
// board. `counts` is Alma's own tally of the members by state. The panel reads swarms and may post
// one message as the person; adding, ending or killing a swarm belongs to Alma's own swarm surface.
export type AlmaSwarmCounts = {
  members: number
  workers: number
  working: number
  waiting: number
  blocked: number
  starting: number
  stopped: number
  done: number
}
export type AlmaSwarm = {
  id: string
  title: string
  done: boolean
  updatedAt: string | null
  counts: AlmaSwarmCounts
}
// One member of a swarm and the recent messages on its shared board. `state` is Alma's own member
// state (`working`, `waiting`, `blocked`, `done`, …); `activity` is what the member is doing now.
// The detail view is a read: no field here is ever sent back to Alma.
export type AlmaSwarmMember = {
  name: string
  role: string
  pane: string | null
  tab: string | null
  agent: string | null
  model: string | null
  parent: string | null
  group: string | null
  state: string
  done: boolean
  posts: number
  lastPostAt: string | null
  activity: string
  unread: number
  brief: string
  channels: string[]
  workdir: string | null
  joinedAt: string | null
}
// A board message. `agent` is who posted it (the panel shows it as `@agent`) and `text` what was
// said; `seq` is Alma's board order, kept ascending and capped to the newest 50 on the way out.
export type AlmaSwarmPost = {
  seq: number
  agent: string
  text: string
  time: string | null
  kind: string
  channel: string | null
  to: string | null
}
// One swarm read from `GET /api/herdr/swarm`. `total` is Alma's board total (or the rows it sent
// when no total is given), while `posts` holds at most the newest 50.
export type AlmaSwarmDetail = {
  id: string
  title: string
  createdAt: string | null
  updatedAt: string | null
  workspaceId: string | null
  done: boolean
  counts: AlmaSwarmCounts
  stalls: number
  members: AlmaSwarmMember[]
  posts: AlmaSwarmPost[]
  total: number
  channels: string[]
}
// `swarm:null` is Alma's answer when that id no longer names a swarm; it is a normal empty state.
export type AlmaSwarmDetailResult = { swarm: AlmaSwarmDetail | null }
// The message Alma added to the swarm's board after the person posted it. It is mapped like any
// other board row; Alma may leave out `channel` and `to` when the post went to the whole swarm.
export type AlmaSwarmPostResult = { post: AlmaSwarmPost }
// Herdr is the terminal layer Alma runs swarms and board cards in. `online` says whether it is
// reachable from this Alma; `agents` are the coding CLIs it can start.
export type AlmaSwarms = {
  online: boolean
  agents: string[]
  swarms: AlmaSwarm[]
}
// A herdr workspace and the chats (panes) open in it. `agent` is null for a bare shell or a chat
// whose agent exited; `tab` is the pane's name and `title` what the agent calls itself.
export type AlmaHerdrChat = {
  paneId: string
  tab: string
  agent: string | null
  status: string
  title: string
  cwd: string | null
  followed: boolean
}
export type AlmaHerdrWorkspace = {
  id: string
  label: string
  folder: string
  chats: AlmaHerdrChat[]
}
export type AlmaHerdrWorkspaces = {
  workspaces: AlmaHerdrWorkspace[]
}
// One herdr pane that is asleep: enough to name it and wake it. `sleptAt` is Alma's epoch ms.
export type AlmaHerdrSleeping = {
  paneId: string
  agent: string
  title: string
  cwd: string
  sleptAt: number | null
}
// What Alma reports after opening a chat or handing a task to one. `reused` means a free pane in
// the workspace took the task instead of a new one being opened. `followed` says Alma's personal
// agent is now watching the chat; `notFollowed` is the reason when a thread was offered but Alma
// refused it, or null when no follow was asked for (or it succeeded).
export type AlmaHerdrLaunch = {
  paneId: string | null
  workspaceId: string | null
  workspace: string | null
  agent: string | null
  reused: boolean
  followed: boolean
  notFollowed: string | null
}
// One pane's current screen, as herdr reports it (the panel strips terminal escapes before drawing).
export type AlmaHerdrScreen = {
  paneId: string
  text: string
}
// What Alma reports after a task is handed to a chat that is already open.
export type AlmaHerdrSend = {
  paneId: string
  workspaceId: string | null
  workspace: string | null
  agent: string | null
}
// A single key or a short sequence typed into an existing pane. `keys` are herdr's lowercase
// names (enter, esc, tab, up, down, left, right, space, backspace, ctrl+c), never free text.
export type AlmaHerdrKeys = {
  paneId: string
  keys: string[]
}
// One command run in a bare shell: the text is typed, then Enter is sent after a short pause.
export type AlmaHerdrRun = {
  paneId: string
  text: string
}
// What Alma reports after closing a chat: whether the workspace closed with it, and why it stayed.
export type AlmaHerdrClose = {
  paneId: string
  closedWorkspace: boolean
  workspace: string | null
  kept: string | null
}
// Whether Alma's personal agent is now following a chat until the task it was told about is done.
export type AlmaHerdrFollow = { paneId: string; followed: boolean }
// The Alma conversations that may follow a herdr chat. Eligibility is Alma's own rule: the personal
// assistant's main thread, or a personal-run thread whose parent is that main thread. The panel
// never offers another conversation, and the worker does not guess: `kind` is only a label.
export type AlmaHerdrFollowTarget = {
  threadId: string
  title: string
  kind: 'main' | 'run'
}
export type AlmaHerdrFollowTargets = { threads: AlmaHerdrFollowTarget[] }
// A choice waiting on a chat's screen, and what Alma answered. `checked` is the current mark on a
// multi-select choice, or null when the prompt is a single choice.
export type AlmaHerdrAnswerOption = { number: number; label: string; checked: boolean | null }
export type AlmaHerdrAnswerPrompt = { question: string | null; options: AlmaHerdrAnswerOption[] }
export type AlmaHerdrAnswer = { chosen: string | null; next: AlmaHerdrAnswerPrompt | null }
// One stored memory. `metadata` is Alma's own bag: the panel keeps the source, durability and tags it
// draws and drops the rest, so a later Alma field cannot leak into the frame. `score` is present only
// on a semantic search answer.
export type AlmaMemory = {
  id: string
  content: string
  source: string | null
  durability: string | null
  tags: string[]
  threadId: string | null
  createdAt: string | null
  updatedAt: string | null
  score: number | null
}
export type AlmaMemories = {
  items: AlmaMemory[]
  total: number
  limit: number
  offset: number
}
// Which embedding model Alma uses for memory search and writes. `null` means none is configured, so
// semantic search is unavailable; it is a state to report, not an error.
export type AlmaEmbeddingModel = { model: string | null }
// What the panel may change about a memory. Creation also stamps the source as `manual`; an edit
// leaves the source Alma already recorded. `tags` may arrive as the panel's comma-separated text.
export type AlmaMemoryEdit = {
  content: string
  tags?: string[] | string
  durability?: 'temporary' | 'permanent'
}
// How full the thread's context is for the model it would run with. `contextWindow` is the model's
// window, `outputReserve` the part Alma keeps for the reply.
export type AlmaContextUsage = {
  usagePercent: number
  totalTokens: number
  contextWindow: number
  outputReserve: number
}
// Alma's answer to a manual compaction: `success:false` with `code:"nothing_to_compact"` is a normal
// outcome, not an error.
export type AlmaCompactResult = {
  success: boolean
  compactedCount: number
  savedTokens: number
  code: string | null
  error: string | null
}

// A read-only view of what Alma is doing inside one thread: its run state and activity counters,
// the diff it produced, the files it wrote or edited (content stripped), the subagents still running,
// and the agent missions it has spun up. Every list is bounded by the worker; `truncated` says a
// source had more than the bound. `files` is newest first.
export type AlmaThreadActivityFile = { type: 'write' | 'edit'; filePath: string; bytes: number | null; at: number | null }
export type AlmaThreadSubagent = { taskId: string; lastSeq: number | null; preview: string }
export type AlmaThreadMission = {
  id: string; title: string; status: string
  totalRuns: number; completedRuns: number; failedRuns: number; activeRuns: number
  latestAgent: string; latestStatus: string; updatedAt: number | null
}
// A goal Alma is pursuing inside a thread. `active` is Alma's own answer: a paused goal still reports
// active, so the panel reads `paused` and `achieved` to say which state it is really in.
export type AlmaThreadGoal = {
  condition: string
  active: boolean
  paused: boolean
  achieved: boolean
  setAt: number | null
  turnsEvaluated: number
  tokensSpent: number
  lastReason: string
  achievedAt: number | null
  pausedAt: number | null
}
// A recurring loop Alma's timer runs for a thread: its prompt, how often it fires and how many times
// it has. `active` means the timer is running it now.
export type AlmaThreadLoop = {
  prompt: string
  active: boolean
  intervalMs: number
  interval: string
  startedAt: number | null
  lastFiredAt: number | null
  iterations: number
  stoppedAt: number | null
  stopReason: string
}
// One running loop from Alma's own list across every thread: the conversation it belongs to, its
// prompt, how often it fires and when it fires next. Alma lists only loops whose timer is running.
export type AlmaLoop = {
  threadId: string
  title: string
  prompt: string
  intervalMs: number
  interval: string
  iterations: number
  startedAt: number | null
  lastFiredAt: number | null
  nextAt: number | null
}
// One MCP server Alma has configured: its transport word and live counters, never its config.
export type AlmaMcpServer = {
  id: string; name: string; transport: string; connected: boolean; status: string
  tools: number; resources: number; error: string; updatedAt: number | null
}
// One tool an MCP server exposes: its name and one-line description only.
export type AlmaMcpTool = { server: string; name: string; description: string }
// One resource an MCP server exposes: its address and metadata only. Reading it is a second request.
export type AlmaMcpResource = {
  server: string; uri: string; name: string; title: string; description: string
  mimeType: string; size: number | null
}
// One resource's content: text when the server sent text, otherwise a note that it is binary. The
// blob itself never crosses; only its size does.
export type AlmaMcpResourceContent = {
  uri: string; mimeType: string; text: string; binary: boolean; size: number | null
}
// One model a provider offers, with only what a chooser shows: its identity, whether Alma has it
// enabled, and the capabilities that usually decide a fit. Pricing stays in the worker.
export type AlmaProviderModel = {
  id: string; name: string; enabled: boolean; contextWindow: number | null
  vision: boolean; functionCalling: boolean; reasoning: boolean
}
// One model provider Alma has configured. Its api key, base URL, headers, ACP command and account
// ids never cross; only whether a key is present.
export type AlmaProvider = {
  id: string; name: string; type: string; enabled: boolean; keyConfigured: boolean
  models: AlmaProviderModel[]; updatedAt: number | null
}
// Alma's rearview bookkeeping: how many turns the ledger holds and where its milestones are.
export type AlmaRearviewStatus = {
  count: number; lastMilestone: number; nextMilestone: number | null; pendingAck: boolean
}
// The whole ledger's totals, not just the rows the dialog shows. `byWaypoint` is sorted by count.
export type AlmaRearviewStats = {
  total: number; ok: number; fail: number; unknown: number; averageChain: number
  byWaypoint: { key: string; count: number }[]
}
// One recorded turn: when, how it ended, the waypoints it passed (with each one's own worst mark)
// and the thread it belongs to. The ledger holds no text from the turn itself.
export type AlmaRearviewStep = { waypoint: string; mark: string }
export type AlmaRearviewEntry = {
  id: string; at: number | null; mark: string; chain: AlmaRearviewStep[]; threadId: string
}
// One row of Alma's own TodoWrite list for a thread. The list belongs to the tool and is rewritten
// during a turn; the panel only reads it. An unrecognised status is mapped to `other`.
export type AlmaThreadTodo = { content: string; status: 'pending' | 'in_progress' | 'completed' | 'other' }
export type AlmaThreadActivity = {
  threadId: string
  busy: boolean
  state: string
  generating: boolean
  backgroundShells: number
  backgroundTasks: number
  queuedSteers: number
  pendingResumes: number
  goalRunning: boolean
  endedAt: string | null
  diff: { additions: number; deletions: number; filesChanged: number }
  files: AlmaThreadActivityFile[]
  subagents: AlmaThreadSubagent[]
  missions: AlmaThreadMission[]
  goal: AlmaThreadGoal | null
  loop: AlmaThreadLoop | null
  truncated: { files: boolean; subagents: boolean; missions: boolean }
}

// One turn of Alma's model loop for a chat: its aggregate counters, not the step detail. Alma records
// one row per turn and returns them oldest first; the worker reverses them so the panel draws newest
// first. `endReason` is Alma's normalized turn-end reason, and `error` is empty when the turn had none.
export type AlmaThreadTrace = {
  id: string; messageId: string; model: string; status: string; endReason: string
  steps: number; durationMs: number
  inputTokens: number; outputTokens: number; cachedTokens: number; totalTokens: number; contextTokens: number
  error: string; startedAt: number | null; endedAt: number | null
}
// One step inside a turn: what the model did and what tools it called.
export type AlmaTraceStep = {
  seq: number; type: string; finishReason: string; durationMs: number
  inputTokens: number; outputTokens: number; cachedTokens: number; totalTokens: number
  toolCalls: number; tools: string[]; preview: string
}

// What Alma's own usage screen totals for one period. `unknownPricingModelCount` counts the models
// Alma has no price for, so a cost of zero is never mistaken for a free run.
export type AlmaUsagePeriod = 'day' | 'week' | 'month' | 'year'
export type AlmaUsageSummary = {
  totalTokens: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  cost: number
  messages: number
  unknownPricingModelCount: number
}
// One provider or one model within the period; `name` is what Alma labels it with.
export type AlmaUsageSlice = { id: string; name: string; tokens: number; cost: number; messages: number }
// A day Alma recorded usage on (`YYYY-MM-DD`), which is what the period's columns are drawn from.
export type AlmaUsageDay = { date: string; tokens: number; cost: number; messages: number }
export type AlmaUsage = {
  period: AlmaUsagePeriod
  summary: AlmaUsageSummary
  providers: AlmaUsageSlice[]
  models: AlmaUsageSlice[]
  days: AlmaUsageDay[]
  // Alma prices models from a catalogue it refreshes in the background; false means the costs shown
  // may still be incomplete.
  pricingReady: boolean
}

// Alma's prompt-compression totals: tokens it saved by compacting tool results before the model saw
// them, over the whole ledger. `available` is false when Alma's stats store is not running.
export type AlmaPromptSavings = {
  available: boolean; savedTokens: number; runs: number; toolCalls: number
}
// Alma's command-output compression totals, over the whole ledger.
export type AlmaRuntimeSavings = {
  available: boolean; savedTokens: number; commands: number; averagePercent: number
}

// Alma's local data footprint and whether its cloud sync is on. The sync directory is a machine
// path and never crosses; only the byte count, the switch and the last snapshot moment do.
export type AlmaStorage = {
  bytes: number
  sync: { available: boolean; enabled: boolean; lastSnapshotAt: number | null }
}

// Alma's own state as `GET /api/alma/vitals` reports it. `fatigue` is its 0–100 counter and `level`
// the word it derives from it; `isNight` is its clock's day/night answer. The rest comes from the
// emotion base file: a free-text mood and the documented 0–10 energy (Alma's valence is dropped —
// no row needs it). Alma itself answers nulls for the emotion side when that file is missing or
// older than six hours, so every field is nullable. `available` is false when the endpoint did not
// answer a readable object at all. `updated` is the emotion file's own stamp as epoch milliseconds,
// only when it can be a real past moment.
export type AlmaVitals = {
  available: boolean
  fatigue: number | null
  level: 'awake' | 'tired' | 'sleepy' | 'sleeping' | null
  isNight: boolean | null
  mood: string | null
  energy: number | null
  updated: number | null
}

export type AlmaModel = { key: string; name: string; provider: string }
export type AlmaRun = {
  busy: boolean
  state: string
  error?: string
  endedAt?: string
}
export type AlmaCatalog = { workspaces: AlmaWorkspace[]; threads: AlmaThread[] }
export type AlmaHistory = { thread: AlmaThread; messages: AlmaMessage[]; before: string | null }
export type AlmaSend = { model: string | null; steered: boolean }
export type AlmaDispatchResult = {
  id: string
  kind: 'project' | 'personal'
  threadId: string
  title: string
  status: 'done' | 'failed' | 'stopped' | 'unavailable'
  error: string
  completedAt: number
}

// One thread Alma's full-text index matched, narrowed to what the sidebar draws: metadata, how many
// messages matched, and up to a few short snippets around the best matches.
export type AlmaSearchHit = {
  id: string
  title: string
  workspaceId: string | null
  workspaceName: string | null
  model: string | null
  updatedAt: number
  busy: boolean
  matchCount: number
  hits: { messageId: string; role: string; snippet: string }[]
}
export type AlmaStreamDelta = { threadId: string; messageId: string; seq: number; partIndex: number; text: string }
export type AlmaStreamAdded = { threadId: string; message: AlmaMessage }

// One tool waiting for the user: Alma's `/api/handoff/tool-approvals` request, narrowed to what the
// panel draws. `tool` is the best one-line label Alma offers (a tool name, a command, or the source).
export type AlmaApproval = {
  requestId: string
  threadId: string | null
  source: string
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  type: 'warning' | 'danger'
  tool: string
  // The exact command text when this request may be remembered as a project command rule, else null.
  // The worker re-reads the request from Alma and re-checks every condition before saving anything.
  rememberCommand: string | null
}

export type AlmaApprovalAction = 'allow_once' | 'allow_always' | 'deny' | 'deny_with_reason'

// What Alma broadcasts once a request is settled — in this panel, in Alma's own window, or by timeout.
export type AlmaApprovalDecision = {
  requestId: string
  approved: boolean
  action: string
  reason?: string
}

// A project-level rule this plugin keeps itself. Alma's own `allow_always` grant is scoped to one
// thread and one exact command/tool, so it cannot express "this project's threads". The plugin's rule
// set is a closed catalog of fixed, read-only commands whose operand is the project's verified
// absolute path: no prefix, regex or free-form shell text is ever matched, and a match answers
// `allow_once` for that one request (never `allow_always`, so Alma's grants and settings are
// untouched). `service` is the normalized Alma address the rule was created against and
// `workspaceId` is Alma's own project id for the thread; together they select the rule set. The
// path is never inferred from the thread or from the approval payload: it comes from Alma's
// workspace row, is embedded in the command as a safely quoted operand, and is re-read before every
// answer, so moving or changing the project directory invalidates the old rule.
export type AlmaApprovalOperation = {
  id: string
  label: string
  // The full command with the project's current verified absolute path already quoted for the shell.
  command: string
  description: string
  // True when the operation's meaning depends on the working directory. All current operations carry
  // an absolute path operand, so this is false; it stays so an operation that needs a cwd can be
  // shown as unavailable instead of silently offered.
  needsCwd: boolean
}

export type AlmaApprovalRule = {
  id: string
  // `operation` is one of the fixed catalog commands; `command` is one exact bash command a person
  // remembered from a real pending request. Operation rules are bound to the project directory they
  // were created for; command rules keep that path for display but match on the exact text alone.
  kind: 'operation' | 'command'
  operation: string | null
  label: string
  command: string
  // The absolute project path the rule was created for, and whether Alma still reports that path.
  // An operation rule whose path no longer matches is displayed but never matched. A command rule
  // keeps matching its exact text after the project directory changes.
  path: string
  pathMatches: boolean
  createdAt: number
}

// How much a project's automatic approval covers. `rules` is the default: only the rules listed
// below are matched. `readonly` additionally answers any request that passes every safety gate
// (local origin, bash, warning, medium risk, explicit non-write, authoritative re-read) even when its
// exact command text was never saved. It is opt-in with an explicit confirmation and still only ever
// posts `allow_once`.
export type AlmaApprovalScope = 'rules' | 'readonly'

// One automatic approval this project's policy performed, kept as a bounded, display-only receipt.
// `command` is already flattened to one line and truncated by the worker; the full request body and
// message are never stored.
export type AlmaApprovalAutoRecord = {
  at: number
  // A catalog operation id, `stored-command`, or `safe-readonly` for the broader scope.
  operation: string
  command: string
}

export type AlmaApprovalRules = {
  // Normalized service address (`scheme://host[:port][/prefix]`) this state belongs to.
  service: string
  workspaceId: string
  workspaceName: string
  // Alma's current verified absolute path for the project; every operation command embeds it.
  workspacePath: string
  enabled: boolean
  // Which requests the switch covers; defaults to `rules` (the stored rules only).
  scope: AlmaApprovalScope
  // Total automatic approvals this project's policy has performed, and the most recent receipts
  // (bounded by the worker, newest first).
  autoCount: number
  recentAuto: AlmaApprovalAutoRecord[]
  rules: AlmaApprovalRule[]
  operations: AlmaApprovalOperation[]
  updatedAt: number | null
}

// What remembering one pending request returns: the project's new rule state, and whether the same
// explicit action also answered that one request (`allow_once`). `error` is set when the rule was
// saved but the optional one-time allow could not be completed; the request then stays with the
// person and the card must remain.
export type AlmaApprovalRemember = {
  rules: AlmaApprovalRules
  approved: boolean
  error?: string
}

// Posted when a pending request matched a rule: `ok` says whether Alma accepted the one-time allow.
// `ruleId` is null for the broader read-only scope, which matches without a stored rule.
export type AlmaApprovalAuto = {
  service: string
  requestId: string
  workspaceId: string
  ruleId: string | null
  operation: string
  command: string
  ok: boolean
  error?: string
}

// One `AskUserQuestion` request: Alma holds the turn until the user picks options and/or types a
// custom answer. `answers` in a response line up with `questions` by index.
export type AlmaQuestionOption = { label: string; description?: string }
export type AlmaQuestion = {
  header: string
  question: string
  multiSelect: boolean
  allowCustom: boolean
  secret: boolean
  options: AlmaQuestionOption[]
}
export type AlmaQuestionRequest = {
  requestId: string
  threadId: string | null
  source: string
  title: string
  questions: AlmaQuestion[]
}
export type AlmaQuestionAnswer = { selected: string[]; custom?: string }
export type AlmaQuestionAction = 'accept' | 'decline' | 'cancel'
export type AlmaQuestionDecision = { requestId: string; action: string; reason?: string }

export type AlmaReviewFile = {
  revision: string
  path: string
  staged: boolean
  additions: number
  deletions: number
  hunks: { line: number; endLine: number; patch: string }[]
  canOpen: boolean
  canDiff: boolean
}

export type AlmaReview = {
  scope: 'turn' | 'workspace'
  branch: string
  root: string
  workspaceId: string
  notice?: string
  files: AlmaReviewFile[]
}

export type AlmaRequests = import('./worktrees').TreeRequests & {
  'alma.catalog': { input: Record<string, never>; output: AlmaCatalog }
  'alma.models': { input: Record<string, never>; output: AlmaModel[] }
  'alma.history': { input: { threadId: string; before?: string }; output: AlmaHistory }
  'alma.search': { input: { query: string; limit?: number; workspaceId?: string }; output: AlmaSearchHit[] }
  'alma.status': { input: { threadId: string }; output: AlmaRun }
  'alma.thread.create': { input: { title: string; workspaceId?: string; model?: string }; output: AlmaThread }
  'alma.send': { input: { threadId: string; prompt: string; model?: string; attachments?: string[]; stagedAttachments?: string[]; projectTaskTitle?: string; tree?: import('./worktrees').Selection }; output: AlmaSend }
  'alma.dispatch.results': { input: Record<string, never>; output: AlmaDispatchResult[] }
  // Inspect local paths before sending: the composer shows a chip per file with its size and whether
  // it will go as an image or a file, and drops the ones that cannot be attached.
  'alma.attachment.inspect': { input: { paths: string[] }; output: AlmaAttachmentInspection }
  // The bytes of one gallery-cache image, as a `data:` URL the frame may draw (bounded; `null` when
  // the file is missing or too large to carry through the bridge).
  'alma.attachment.image': { input: { image: string }; output: { dataUrl: string | null } }
  'alma.stop': { input: { threadId: string }; output: { accepted: boolean } }
  'alma.thread.update': { input: { threadId: string; title?: string; workspaceId?: string }; output: AlmaThread }
  // Ask Alma to title the thread from its own messages with its tool model. Alma changes the title
  // itself and answers it; the panel merges it into the row it already has.
  'alma.thread.retitle': { input: { threadId: string }; output: { title: string } }
  'alma.thread.favorite': { input: { threadId: string; favorite: boolean }; output: AlmaThread }
  'alma.thread.favoritePin': { input: { threadId: string; pinned: boolean; order: number | null }; output: AlmaThread }
  'alma.thread.sidebarPin': { input: { threadId: string; slot: number | null }; output: AlmaThread }
  'alma.review.get': { input: { threadId: string; messageId?: string; path?: string }; output: AlmaReview }
  'alma.review.open': {
    input: { threadId: string; workspaceId: string; path: string; kind: 'source' | 'diff' | 'workspace'; line?: number; staged?: boolean; branch: string; revision?: string }
    output: { opened: boolean }
  }
  'alma.thread.open': { input: { threadId: string }; output: { opened: boolean } }
  // Deleting a conversation is Alma's own soft delete: the thread leaves the directory and waits in
  // its recycle bin. Nothing is erased until the person purges it from `alma.trash.purge`.
  'alma.thread.delete': { input: { threadId: string }; output: { threadId: string } }
  // Alma's recycle bin: the conversations deleted in the last 30 days, newest first.
  'alma.trash.list': { input: Record<string, never>; output: { threads: AlmaTrashedThread[] } }
  // Put a recycled conversation back into the directory. Alma answers with the restored thread, so
  // the panel can tell whether its project still lets the thread be listed.
  'alma.trash.restore': {
    input: { threadId: string }
    output: { threadId: string; thread: AlmaThread }
  }
  // Permanently erase one recycled conversation. This cannot be undone.
  'alma.trash.purge': { input: { threadId: string }; output: { threadId: string } }
  // Branch a thread at a message: Alma copies the conversation up to and including it into a new
  // thread, and that thread is the reply.
  'alma.message.branch': { input: { threadId: string; messageId: string }; output: AlmaThread }
  // Move along the versions of one message slot; Alma answers with the thread's new active path.
  'alma.message.version': {
    input: { threadId: string; messageId: string; direction: 'prev' | 'next' }
    output: { changed: boolean }
  }
  // Replay the turn that produced a message: Alma replaces that reply (or retries from a user
  // message) in place. Without a message the thread's trailing reply is regenerated.
  'alma.message.regenerate': {
    input: { threadId: string; messageId?: string; model?: string }
    output: AlmaSend
  }
  'alma.project.create': { input: { name: string; path?: string }; output: AlmaWorkspace }
  // The project's card and run configuration, read together as Alma's own sidebar shows them.
  'alma.project.info': { input: { workspaceId: string }; output: AlmaProjectInfo }
  // The project's task graph and its read route; the write requests below act on the same graph.
  'alma.plan': { input: { workspaceId: string }; output: AlmaPlan }
  // Write operations on that graph, each mapped to Alma's own plan route. They act on whatever block
  // the ref names, so the panel confirms the plan is still the one it drew before offering them.
  'alma.plan.claim': { input: { workspaceId: string }; output: AlmaPlanClaim }
  'alma.plan.submit': {
    input: { workspaceId: string; ref: string; report: string }
    output: AlmaPlanSubmit
  }
  'alma.plan.review': {
    input: { workspaceId: string; ref: string; verdict: 'passed' | 'needs_changes'; notes?: string }
    output: AlmaPlanReview
  }
  'alma.plan.blocked': {
    input: { workspaceId: string; ref: string; blocked: boolean; reason?: string }
    output: AlmaPlan
  }
  'alma.plan.resolve': { input: { workspaceId: string; report: string }; output: AlmaPlanResolve }
  'alma.plan.reset': { input: { workspaceId: string }; output: AlmaPlan }
  'alma.plan.archive': { input: { workspaceId: string }; output: AlmaPlanArchive }
  // A confirmed card write: the same PUT Alma's own card UI makes, so the next thread reads it.
  'alma.project.card.save': {
    input: { workspaceId: string; brief: string; focus: string; resume?: AlmaProjectResume[] }
    output: AlmaProjectInfo
  }
  // A run-configuration write. The whole configuration is replaced, as Alma's own editor does.
  'alma.project.config.save': {
    input: {
      workspaceId: string
      preferredAgents?: string[]
      preferredSkills?: string[]
      defaultModel?: string
      defaultReasoningEffort?: string
      restricted?: { tools?: string[]; models?: string[]; agents?: string[]; mcpServers?: string[] }
    }
    output: AlmaProjectInfo
  }
  // Alma's own agent runtime: the coding CLIs it found, its managed agent profiles, and its task counts.
  'alma.agents': { input: Record<string, never>; output: AlmaAgents }
  // One subagent task's full detail, and the write that starts a new run of it in its parent thread.
  'alma.agents.task': { input: { taskId: string }; output: AlmaAgentTaskDetail }
  'alma.agents.resume': { input: { taskId: string }; output: { task: AlmaAgentTaskDetail['task'] } }
  // Alma's skill library, optionally scanned with a project's folder in scope.
  'alma.skills': { input: { workspacePath?: string }; output: AlmaSkills }
  'alma.skill': { input: { id: string }; output: AlmaSkillDetail }
  // The one field Alma's own skills screen writes: whether a skill is offered to a run.
  'alma.skill.toggle': { input: { id: string; enabled: boolean }; output: AlmaSkill }
  // Re-scan the skill folders, as Alma's own refresh does after files change on disk.
  'alma.skills.refresh': { input: { workspacePath?: string }; output: AlmaSkill[] }
  // Alma's prompt library, and the writes its own prompt screen makes.
  'alma.prompts': { input: Record<string, never>; output: AlmaPrompts }
  'alma.prompt.save': { input: { id?: string; name: string; content: string }; output: AlmaPrompt }
  'alma.prompt.delete': { input: { id: string }; output: { deleted: true } }
  // Alma's gallery cache, one page at a time. Read-only: the panel draws thumbnails from
  // alma.attachment.image and opens a row's conversation through alma.thread.open.
  'alma.gallery': { input: { limit?: number; offset?: number }; output: AlmaGallery }
  // Alma as a background agent: what it is running, what it waits to be allowed, and how much of
  // today's budget it has used.
  'alma.orchestration': { input: Record<string, never>; output: AlmaOrchestration }
  // Read-only: the three independent 总览 counters. Each source is its own GET; a failed or
  // unmappable source answers `known: false`, never a zero. No loop prompt, subagent conversation or
  // MCP connection config crosses.
  'alma.overview': { input: Record<string, never>; output: AlmaOverview }
  // Hand a task to Alma's personal runtime; it runs in the background and reports to its own thread.
  'alma.personal.dispatch': { input: { title?: string; task: string; model?: string }; output: AlmaPersonalRun }
  // Stop one running run (Alma also has a stop-all, which the panel does not offer).
  'alma.personal.stop': { input: { runId: string }; output: { stopped: boolean } }
  // Send guidance into a run that is already going; Alma delivers it to that run's conversation.
  'alma.personal.steer': { input: { runId: string; text: string }; output: { ok: boolean } }
  // Allow or decline an action a run is waiting on.
  'alma.personal.decide': { input: { id: string; approve: boolean }; output: { ok: boolean } }

  // Alma's cron jobs: list them, switch one on or off, start one now, read its past runs, and create,
  // edit or delete one. A create is always an isolated agent run; an edit carries only the fields the
  // person changed, and a main-mode job's payload is never written.
  'alma.routines': { input: Record<string, never>; output: AlmaRoutines }
  'alma.routine.toggle': { input: { id: string; enabled: boolean }; output: AlmaRoutine }
  'alma.routine.run': { input: { id: string }; output: { ok: true } }
  'alma.routine.runs': { input: { id: string; limit?: number }; output: AlmaRoutineRun[] }
  'alma.routine.create': { input: { name: string; scheduleType: string; schedule: string; prompt: string; enabled?: boolean }; output: AlmaRoutine }
  'alma.routine.update': { input: { id: string; name?: string; scheduleType?: string; schedule?: string; prompt?: string; enabled?: boolean }; output: AlmaRoutine }
  'alma.routine.delete': { input: { id: string }; output: { id: string } }

  // Alma's autonomous heartbeat. It loads on its own schedule — never from the four-second poll —
  // so a refresh cannot overwrite a form the person is typing into. The write carries only the
  // fields the person changed and never `groupPatrol`, which is Alma's own knob.
  'alma.heartbeat': { input: Record<string, never>; output: AlmaHeartbeat }
  'alma.heartbeat.set': { input: { enabled?: boolean; intervalMinutes?: number; activeHoursStart?: number; activeHoursEnd?: number }; output: AlmaHeartbeat }

  // Alma's integrations, one best-effort fan-out: a missing service never fails the whole read.
  'alma.connections': { input: Record<string, never>; output: AlmaConnections }

  // Read-only: Alma's installed plugins and its prompt apps as two independently read sources. One
  // failing source leaves the other usable; no prompt body, path, setting, permission or config crosses.
  'alma.extensions': { input: Record<string, never>; output: AlmaExtensions }

  // Alma's task boards: the list with per-column counts, then one board's cards. A card can be
  // added to To do, moved between columns or started; its chat screen is read through alma.herdr.read.
  'alma.boards': { input: Record<string, never>; output: AlmaBoards }
  // A new board for the panel's current project. `cwd` is that project's folder, never a herdr
  // workspace: Alma opens or reuses a herdr workspace in that folder when a card starts. The board
  // is created with parallel 0, so it never starts its To-do cards by itself.
  'alma.board.create': { input: { name: string; cwd?: string }; output: AlmaBoard }
  // A rename sends only the name. Alma re-runs its auto-start after any board save, so a board with
  // parallel > 0 and herdr online can start its To-do cards from this write.
  'alma.board.rename': { input: { boardId: string; name: string }; output: AlmaBoard }
  // Deleting a board deletes its cards and attachment files. Its herdr chats are left running.
  'alma.board.delete': { input: { boardId: string }; output: AlmaBoardRemove }
  'alma.board.cards': { input: { boardId: string }; output: AlmaBoardCard[] }
  'alma.board.move': { input: { cardId: string; column: string }; output: AlmaBoardCard }
  'alma.board.run': { input: { cardId: string }; output: AlmaBoardCardRun }
  'alma.board.send': { input: { cardId: string; text: string }; output: AlmaBoardCardSend }
  'alma.board.remove': { input: { cardId: string }; output: AlmaBoardCardRemove }
  // An edit carries only the fields the person changed; neither a column nor an agent is ever sent.
  'alma.board.edit': { input: { cardId: string; title?: string; body?: string }; output: AlmaBoardCard }
  'alma.board.add': { input: { boardId: string; title: string; body?: string }; output: AlmaBoardCard }
  // Alma's swarms and the herdr layer they run in.
  'alma.swarms': { input: Record<string, never>; output: AlmaSwarms }
  // One swarm's members and recent board messages, read-only and loaded only when a row expands.
  'alma.swarm.detail': { input: { swarmId: string }; output: AlmaSwarmDetailResult }
  // One message posted to the swarm's board as the person. Only the id, text and optional channel
  // are sent; a name in the text (`@member`) is what wakes that member.
  'alma.swarm.post': { input: { swarmId: string; text: string; channel?: string }; output: AlmaSwarmPostResult }
  'alma.herdr.workspaces': { input: Record<string, never>; output: AlmaHerdrWorkspaces }
  // Asleep herdr panes; waking one resumes its agent. The panel reads the list and sends one wake.
  'alma.herdr.sleeping': { input: Record<string, never>; output: { panes: AlmaHerdrSleeping[] } }
  'alma.herdr.wake': { input: { paneId: string }; output: { woken: boolean } }
  // The conversations Alma will accept as the follower for a chat: its personal assistant's main
  // thread and the personal runs parented to it. Read before a follow is offered or sent.
  'alma.herdr.followTargets': { input: Record<string, never>; output: AlmaHerdrFollowTargets }
  'alma.herdr.new': {
    input: { workspace: string; text: string; agent?: string; title?: string; threadId?: string }
    output: AlmaHerdrLaunch
  }
  'alma.herdr.read': { input: { paneId: string }; output: AlmaHerdrScreen }
  // Only the fixed key names below reach herdr, at most four per call. A real key press cannot be
  // undone, so the panel asks for a second click before sending one.
  'alma.herdr.keys': { input: { paneId: string; keys: string[] }; output: AlmaHerdrKeys }
  // Runs one short command in a bare shell (a pane the roster reports without an agent): the worker
  // proves that from the roster, types the text and then presses Enter. Not for agent chats.
  'alma.herdr.run': { input: { paneId: string; text: string }; output: AlmaHerdrRun }
  'alma.herdr.send': { input: { paneId: string; text: string }; output: AlmaHerdrSend }
  'alma.herdr.answer': {
    input: { paneId: string; option?: number; text?: string; submit?: boolean }
    output: AlmaHerdrAnswer
  }
  'alma.herdr.close': { input: { paneId: string }; output: AlmaHerdrClose }
  'alma.herdr.follow': {
    // `threadId` is the Alma conversation the person picked; stopping needs only the pane.
    input: { paneId: string; threadId?: string; task?: string; stop?: boolean }
    output: AlmaHerdrFollow
  }
  // Alma's memory store: one page, or a semantic search over it. Both read-only.
  'alma.memories': { input: { limit?: number; offset?: number }; output: AlmaMemories }
  'alma.memories.search': { input: { query: string; limit?: number }; output: AlmaMemories }
  // Read-only: the embedding model Alma's memory search and writes use, or null when none is set.
  'alma.memory.embedding': { input: Record<string, never>; output: AlmaEmbeddingModel }
  'alma.memory.create': { input: AlmaMemoryEdit; output: AlmaMemory }
  'alma.memory.update': { input: AlmaMemoryEdit & { id: string }; output: AlmaMemory }
  'alma.memory.delete': { input: { id: string }; output: { deleted: boolean } }
  // The thread's context usage for the model it would run with (the draft's choice, else its own).
  'alma.thread.context': { input: { threadId: string; model?: string }; output: AlmaContextUsage }
  // Summarise the earlier messages in place; Alma archives the originals to a new thread.
  'alma.thread.compact': { input: { threadId: string }; output: AlmaCompactResult }
  // Read-only: what Alma is doing inside the thread right now (run state, diff, file writes,
  // subagents, missions, its goal and its loop). Run status and diff are required; the rest degrade.
  'alma.thread.activity': { input: { threadId: string }; output: AlmaThreadActivity }
  // Read-only: the model-loop turns Alma recorded for a thread, newest first and bounded by the
  // worker. A thread with no traces answers an empty list, not an error.
  'alma.thread.traces': { input: { threadId: string; limit?: number }; output: { traces: AlmaThreadTrace[] } }
  // Read-only: the steps inside one turn, addressed by its trace id or message id. A missing trace
  // is Alma's own 404, which the worker names in Chinese.
  'alma.trace.steps': { input: { traceId: string }; output: { steps: AlmaTraceStep[] } }
  // Read-only: every loop timer Alma is running, across all threads, newest state first as Alma
  // lists them. The worker bounds the list and maps each row; an empty list is not an error.
  'alma.loops': { input: Record<string, never>; output: { loops: AlmaLoop[] } }
  // Read-only: Alma's configured MCP servers and the tools and resources they expose, with their
  // live runtime counters. The worker never carries a server's config (command, args, url, headers,
  // env), a tool's input schema or a resource's id and annotations: those can hold a token.
  'alma.mcp.servers': { input: Record<string, never>; output: { servers: AlmaMcpServer[]; tools: AlmaMcpTool[]; resources: AlmaMcpResource[] } }
  // Read-only: one MCP resource's content, addressed by its server and uri. Text crosses with its
  // newlines; a binary resource crosses as its size alone, never its blob.
  'alma.mcp.resource': { input: { server: string; uri: string }; output: AlmaMcpResourceContent }
  // Read-only: Alma's model providers and the models each offers, with Alma's enabled set marked.
  // Keys, base URLs, headers, ACP commands and account ids never cross.
  'alma.providers': { input: Record<string, never>; output: { providers: AlmaProvider[] } }
  // Read-only: Alma's rearview ledger — the counts and milestones behind it, the whole ledger's
  // totals, and its newest turns. The ledger records fixed waypoints and marks only: no prompt,
  // output, argument or identity crosses.
  'alma.rearview': { input: Record<string, never>; output: { status: AlmaRearviewStatus; stats: AlmaRearviewStats; entries: AlmaRearviewEntry[] } }
  // Pause or resume the thread's existing goal. Alma requires the condition on every write, so the
  // worker re-reads the goal first; there is no creation here.
  'alma.thread.goal.paused': { input: { threadId: string; paused: boolean }; output: { goal: AlmaThreadGoal | null } }
  // Clear the thread's goal. Alma answers with the condition it removed, or null when there was none.
  'alma.thread.goal.clear': { input: { threadId: string }; output: { cleared: string | null } }
  // Stop the thread's loop timer. Alma answers with the prompt it stopped, or null when none ran.
  'alma.thread.loop.stop': { input: { threadId: string }; output: { stopped: string | null } }
  // Set a goal condition. With no active goal Alma creates the goal and starts a turn immediately;
  // `edit` replaces the condition of an existing goal and starts no turn.
  'alma.thread.goal.set': {
    input: { threadId: string; condition: string; edit?: boolean }
    output: { goal: AlmaThreadGoal | null; started: boolean }
  }
  // Start or overwrite the thread's loop. Alma clamps the interval to whole minutes between one
  // minute and one day, and fires the first time one interval later.
  'alma.thread.loop.start': {
    input: { threadId: string; prompt: string; intervalMs: number }
    output: { loop: AlmaThreadLoop | null; interval: string }
  }
  // Read-only: the rows of Alma's TodoWrite list for a thread, bounded and counted by the worker.
  'alma.thread.todos': {
    input: { threadId: string }
    output: { todos: AlmaThreadTodo[]; total: number; completed: number; active: number }
  }
  // What Alma's own usage screen totals for a period, narrowed to the numbers the panel draws.
  'alma.usage': { input: { period: AlmaUsagePeriod }; output: AlmaUsage }
  // Alma's lifetime compression savings: prompt compression and command-output compression, each
  // best-effort and unavailable when its stats store is not running.
  'alma.savings': { input: Record<string, never>; output: { prompt: AlmaPromptSavings; runtime: AlmaRuntimeSavings } }
  // Alma's storage total and cloud-sync state; read once per usage open, not per period.
  'alma.storage': { input: Record<string, never>; output: AlmaStorage }
  // Read-only: Alma's own current state — fatigue and its level word, day/night, and the emotion
  // base file's mood and energy. Every field may be missing; the panel draws what it has.
  'alma.vitals': { input: Record<string, never>; output: AlmaVitals }
  'alma.approvals': { input: Record<string, never>; output: AlmaApproval[] }
  'alma.approval.respond': {
    input: { requestId: string; action: AlmaApprovalAction; reason?: string }
    output: { ok: boolean }
  }
  // The plugin's own project-level approval rules. Every write proves the workspace with Alma first.
  // `rule.add` takes one id from the fixed catalog; no command text crosses the bridge. Every call may
  // carry the normalized `service` the panel loaded the state from; a write naming a service that is
  // no longer configured is refused rather than applied to the new one.
  'alma.approval.rules': { input: { workspaceId: string; service?: string }; output: AlmaApprovalRules }
  'alma.approval.rule.add': { input: { workspaceId: string; operation: string; service?: string }; output: AlmaApprovalRules }
  // Remember one real pending bash request (must still be in Alma's pending list) as a stored command
  // rule for the request's own project. Nothing is approved unless `approveRequest` is explicitly
  // true, in which case that one request also gets `allow_once` — never `allow_always`.
  'alma.approval.rule.remember': {
    input: { requestId: string; approveRequest?: boolean; service?: string }
    output: AlmaApprovalRemember
  }
  'alma.approval.rule.remove': { input: { workspaceId: string; ruleId: string; service?: string }; output: AlmaApprovalRules }
  'alma.approval.rules.enable': { input: { workspaceId: string; enabled: boolean; service?: string }; output: AlmaApprovalRules }
  // Change what the switch covers. Turning `readonly` on must carry `confirmReadOnly: true` from the
  // panel's second confirmation; turning it back to `rules` needs no confirmation and takes effect
  // immediately. Enabling `readonly` also turns the project's switch on.
  'alma.approval.rules.scope': {
    input: { workspaceId: string; scope: AlmaApprovalScope; confirmReadOnly?: boolean; service?: string }
    output: AlmaApprovalRules
  }
  'alma.approval.rules.clear': { input: { workspaceId: string; service?: string }; output: AlmaApprovalRules }
  'alma.questions': { input: Record<string, never>; output: AlmaQuestionRequest[] }
  'alma.question.respond': {
    input: { requestId: string; action: AlmaQuestionAction; answers?: AlmaQuestionAnswer[] }
    output: { ok: boolean }
  }
  // Optional @ reference search backed by Alma /api/refs/search; degrades cleanly when unsupported.
  'alma.refs.search': {
    input: { query: string; workspaceId?: string }
    output: AlmaRefSearch
  }
  // Transient in-memory staging for validated clipboard/dropped images when host lacks local paths.
  // Supports chunked uploads under Orca's 64 KiB frame request limit.
  'alma.attachment.stage': {
    input: { name: string; mediaType: string; base64: string; token?: string; chunkIndex?: number; chunkCount?: number }
    output: AlmaStagedAttachment | { token: string; partial: true; received: number; total: number }
  }
  'alma.attachment.unstage': {
    input: { token: string }
    output: { removed: boolean }
  }
  // Strictly read-only compatibility self-check; never writes data or sends messages.
  'alma.compat.check': {
    input: Record<string, never>
    output: AlmaCompatReport
  }
}

export type AlmaRefItem = { uri: string; kind: string; id: string; label: string; detail: string }
export type AlmaRefSearch = { available: boolean; items: AlmaRefItem[] }
export type AlmaStagedAttachment = { token: string; name: string; mediaType: string; size: number; kind: 'image' }
export type AlmaCompatItem = { key: string; label: string; required: boolean; status: 'ok' | 'degraded' | 'unavailable'; detail: string }
export type AlmaCompatReport = { baseUrl: string; checkedAt: number; items: AlmaCompatItem[] }

export type AlmaEvents = {
  'alma.catalog.changed': AlmaCatalog
  'alma.connection': { online: boolean; error?: string }
  'alma.thread.changed': { threadId: string }
  'alma.dispatch.results': AlmaDispatchResult[]
  'alma.model.changed': Record<string, never>
  'alma.stream.added': AlmaStreamAdded
  'alma.stream.delta': AlmaStreamDelta
  'alma.approval.show': AlmaApproval
  'alma.approval.resolved': AlmaApprovalDecision
  'alma.approval.list': AlmaApproval[]
  'alma.approval.auto': AlmaApprovalAuto
  'alma.approval.rules.changed': AlmaApprovalRules
  'alma.question.show': AlmaQuestionRequest
  'alma.question.resolved': AlmaQuestionDecision
  'alma.question.list': AlmaQuestionRequest[]
}

declare module 'orca' {
  interface PluginRequests extends AlmaRequests {}
  interface PluginPanelEvents extends AlmaEvents {}
}
