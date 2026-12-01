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
}

export type AlmaApprovalAction = 'allow_once' | 'allow_always' | 'deny' | 'deny_with_reason'

// What Alma broadcasts once a request is settled — in this panel, in Alma's own window, or by timeout.
export type AlmaApprovalDecision = {
  requestId: string
  approved: boolean
  action: string
  reason?: string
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

export type AlmaRequests = {
  'alma.catalog': { input: Record<string, never>; output: AlmaCatalog }
  'alma.models': { input: Record<string, never>; output: AlmaModel[] }
  'alma.history': { input: { threadId: string; before?: string }; output: AlmaHistory }
  'alma.search': { input: { query: string; limit?: number; workspaceId?: string }; output: AlmaSearchHit[] }
  'alma.status': { input: { threadId: string }; output: AlmaRun }
  'alma.thread.create': { input: { title: string; workspaceId?: string; model?: string }; output: AlmaThread }
  'alma.send': { input: { threadId: string; prompt: string; model?: string; attachments?: string[] }; output: AlmaSend }
  // Inspect local paths before sending: the composer shows a chip per file with its size and whether
  // it will go as an image or a file, and drops the ones that cannot be attached.
  'alma.attachment.inspect': { input: { paths: string[] }; output: AlmaAttachmentInspection }
  // The bytes of one gallery-cache image, as a `data:` URL the frame may draw (bounded; `null` when
  // the file is missing or too large to carry through the bridge).
  'alma.attachment.image': { input: { image: string }; output: { dataUrl: string | null } }
  'alma.stop': { input: { threadId: string }; output: { accepted: boolean } }
  'alma.thread.update': { input: { threadId: string; title?: string; workspaceId?: string }; output: AlmaThread }
  'alma.thread.favorite': { input: { threadId: string; favorite: boolean }; output: AlmaThread }
  'alma.thread.favoritePin': { input: { threadId: string; pinned: boolean; order: number | null }; output: AlmaThread }
  'alma.thread.sidebarPin': { input: { threadId: string; slot: number | null }; output: AlmaThread }
  'alma.thread.open': { input: { threadId: string }; output: { opened: boolean } }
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
  'alma.approvals': { input: Record<string, never>; output: AlmaApproval[] }
  'alma.approval.respond': {
    input: { requestId: string; action: AlmaApprovalAction; reason?: string }
    output: { ok: boolean }
  }
  'alma.questions': { input: Record<string, never>; output: AlmaQuestionRequest[] }
  'alma.question.respond': {
    input: { requestId: string; action: AlmaQuestionAction; answers?: AlmaQuestionAnswer[] }
    output: { ok: boolean }
  }
}

export type AlmaEvents = {
  'alma.catalog.changed': AlmaCatalog
  'alma.connection': { online: boolean; error?: string }
  'alma.thread.changed': { threadId: string }
  'alma.model.changed': Record<string, never>
  'alma.stream.added': AlmaStreamAdded
  'alma.stream.delta': AlmaStreamDelta
  'alma.approval.show': AlmaApproval
  'alma.approval.resolved': AlmaApprovalDecision
  'alma.approval.list': AlmaApproval[]
  'alma.question.show': AlmaQuestionRequest
  'alma.question.resolved': AlmaQuestionDecision
  'alma.question.list': AlmaQuestionRequest[]
}

declare module 'orca' {
  interface PluginRequests extends AlmaRequests {}
  interface PluginPanelEvents extends AlmaEvents {}
}
