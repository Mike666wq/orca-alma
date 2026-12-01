// The streaming overlay: the assistant message as Alma is still generating it. The worker forwards
// `alma.stream.added` (the message as Alma added it) and `alma.stream.delta` (text chunks), and this
// module folds them into one message the transcript can render. It is pure data, no DOM, so the merge
// rules are testable on their own; chat.mjs only draws the result.
//
// Parts are keyed by Alma's `partIndex` — the position in the message's raw `parts` array, which the
// worker keeps on `alma.stream.added` parts as `index`. A chunk whose `seq` is not newer than the last
// one applied for that part is stale (a replay after reconnect) and is ignored.

export function startOverlay(threadId, message) {
  const overlay = {
    threadId: String(threadId),
    id: String(message.id),
    role: message.role || 'assistant',
    at: Number(message.at) || 0,
    parts: {},
    seqs: {}
  }
  const parts = Array.isArray(message.parts) ? message.parts : []
  parts.forEach((part, position) => {
    if (!part || typeof part !== 'object') return
    const index = Number.isInteger(part.index) ? part.index : position
    // An attachment keeps what the transcript draws it from: an image's gallery path, and its type.
    const meta = {
      ...(typeof part.mediaType === 'string' && part.mediaType && { mediaType: part.mediaType }),
      ...(typeof part.image === 'string' && part.image && { image: part.image })
    }
    overlay.parts[index] = part.kind === 'text'
      ? { kind: 'text', text: typeof part.text === 'string' ? part.text : '' }
      : { kind: part.kind, text: typeof part.text === 'string' ? part.text : '', ...(part.state && { state: part.state }), ...meta }
  })
  return overlay
}

export function applyDelta(overlay, delta) {
  if (!overlay || !delta) return false
  const seq = Number(delta.seq)
  const index = Number(delta.partIndex)
  if (!Number.isFinite(seq) || !Number.isInteger(index) || index < 0) return false
  const last = overlay.seqs[index]
  if (last !== undefined && seq <= last) return false
  overlay.seqs[index] = seq
  const text = typeof delta.text === 'string' ? delta.text : ''
  const part = overlay.parts[index]
  if (part?.kind === 'text') part.text += text
  else if (!part && text) overlay.parts[index] = { kind: 'text', text }
  // A part of another kind at this index is left alone: `partType: "text"` for it would be a protocol
  // mismatch, and rewriting a tool part as text would lose what the message already showed.
  return true
}

// What the transcript draws: the parts in Alma's own order, with empty text dropped.
export function overlayMessage(overlay) {
  if (!overlay) return null
  const parts = Object.keys(overlay.parts)
    .map(Number)
    .sort((a, b) => a - b)
    .map(index => overlay.parts[index])
    .filter(part => part.kind !== 'text' || part.text.length)
  return { id: overlay.id, role: overlay.role, at: overlay.at, parts, streaming: true }
}
