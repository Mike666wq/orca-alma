/** A message part as `alma.stream.added` carries it: `index` is the part's position in Alma's raw array. */
export type StreamPart = { kind: string; text: string; state?: string; index?: number }
export type StreamDelta = { threadId: string; messageId: string; seq: number; partIndex: number; text: string }
export type StreamOverlay = {
  threadId: string
  id: string
  role: string
  at: number
  parts: Record<number, { kind: string; text: string; state?: string }>
  seqs: Record<number, number>
}
export type StreamedMessage = { id: string; role: string; at: number; parts: { kind: string; text: string; state?: string }[]; streaming: true }

/** Starts an overlay for a message, keeping each part at its raw `index` (or its position when absent). */
export function startOverlay(threadId: string, message: { id: string; role?: string; at?: number; parts?: StreamPart[] }): StreamOverlay
/** Appends a text chunk unless it is stale; returns whether anything changed. */
export function applyDelta(overlay: StreamOverlay, delta: StreamDelta): boolean
/** The overlay as a message the transcript can render, parts ordered by `partIndex`. */
export function overlayMessage(overlay: StreamOverlay | null): StreamedMessage | null
