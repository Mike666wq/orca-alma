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
}

export type AlmaPart = {
  kind: 'text' | 'tool' | 'attachment'
  text: string
  state?: string
  // Position in Alma's raw `parts` array; only streamed messages carry it, so the panel can match a
  // `text_append` chunk's `partIndex` to the part it belongs to.
  index?: number
}

export type AlmaMessage = { id: string; role: string; parts: AlmaPart[]; at: number }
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
export type AlmaStreamDelta = { threadId: string; messageId: string; seq: number; partIndex: number; text: string }
export type AlmaStreamAdded = { threadId: string; message: AlmaMessage }

export type AlmaRequests = {
  'alma.catalog': { input: Record<string, never>; output: AlmaCatalog }
  'alma.models': { input: Record<string, never>; output: AlmaModel[] }
  'alma.history': { input: { threadId: string; before?: string }; output: AlmaHistory }
  'alma.status': { input: { threadId: string }; output: AlmaRun }
  'alma.thread.create': { input: { title: string; workspaceId?: string; model?: string }; output: AlmaThread }
  'alma.send': { input: { threadId: string; prompt: string; model?: string }; output: AlmaSend }
  'alma.stop': { input: { threadId: string }; output: { accepted: boolean } }
  'alma.thread.update': { input: { threadId: string; title?: string; workspaceId?: string }; output: AlmaThread }
  'alma.thread.open': { input: { threadId: string }; output: { opened: boolean } }
  'alma.project.create': { input: { name: string; path?: string }; output: AlmaWorkspace }
}

export type AlmaEvents = {
  'alma.catalog.changed': AlmaCatalog
  'alma.connection': { online: boolean; error?: string }
  'alma.thread.changed': { threadId: string }
  'alma.model.changed': Record<string, never>
  'alma.stream.added': AlmaStreamAdded
  'alma.stream.delta': AlmaStreamDelta
}

declare module 'orca' {
  interface PluginRequests extends AlmaRequests {}
  interface PluginPanelEvents extends AlmaEvents {}
}
