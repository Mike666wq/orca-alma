// The panel's bridge-call normalizer (chat.mjs sends every `plugin.request` and storage write through it).
// Orca's host validates those as `z.json()`: one `undefined` member refuses the whole call.
import { assert, test } from 'orca/testing'
import { json } from './json.mjs'
import { applyDelta, overlayMessage, startOverlay } from './stream.mjs'

const undefinedMembers = (value: unknown, path = '$'): string[] => {
  if (value === undefined) return [path]
  if (Array.isArray(value)) return value.flatMap((item, index) => undefinedMembers(item, `${path}[${index}]`))
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => undefinedMembers(item, `${path}.${key}`))
  return []
}

test('json() drops undefined members at every depth, including inside arrays', () => {
  const input = {
    threadId: 't1', prompt: 'hello', model: undefined,
    nested: { keep: 1, drop: undefined, list: [undefined, 'a', { drop: undefined }] },
    nothing: undefined, zero: 0, no: false, empty: '', nil: null
  }
  const output = json(input)
  assert.deepEqual(output, {
    threadId: 't1', prompt: 'hello',
    nested: { keep: 1, list: [null, 'a', {}] },
    zero: 0, no: false, empty: '', nil: null
  })
  assert.deepEqual(undefinedMembers(output), [])
  assert.deepEqual(undefinedMembers(input), ['$.model', '$.nested.drop', '$.nested.list[0]', '$.nested.list[2].drop', '$.nothing'])
})

test("json() keeps what a send carries, so Alma sees the same body the panel meant", () => {
  // The panel's own shape (chat.mjs sendMessage): the model member exists only when one was picked.
  const model: string | undefined = undefined
  const picked: string | undefined = 'p:m1'
  assert.deepEqual(json({ threadId: 't1', prompt: 'hi', ...(model ? { model } : {}) }), { threadId: 't1', prompt: 'hi' })
  assert.deepEqual(json({ threadId: 't1', prompt: 'hi', ...(picked && { model: picked }) }), { threadId: 't1', prompt: 'hi', model: 'p:m1' })
  // Falsy JSON values survive; only `undefined` is removed.
  assert.deepEqual(json({ a: 0, b: false, c: '', d: null }), { a: 0, b: false, c: '', d: null })
  assert.deepEqual(json([1, undefined, [undefined]]), [1, null, [null]])
})

test('json() does not mutate its input and is a no-op on values that are already JSON', () => {
  const input = { a: { b: undefined, c: [1, undefined] } }
  const copy = json(input)
  assert.ok('b' in input.a)
  assert.equal(input.a.c[1], undefined)
  assert.deepEqual(copy, { a: { c: [1, null] } })
  const pure = { x: 1, y: [true, 'z', { w: null }] }
  assert.deepEqual(json(pure), pure)
  assert.equal(json('s'), 's')
  assert.equal(json(3), 3)
  assert.equal(json(null), null)
  assert.equal(json(undefined), undefined)
})

test('stream overlay starts from the added message and appends chunks by partIndex', () => {
  // `alma.stream.added` parts keep their raw index (the worker's `index`), so a chunk's partIndex
  // lands on the part it belongs to even when earlier parts were dropped from the display.
  const overlay = startOverlay('t1', {
    id: 'm1', role: 'assistant', at: 5,
    parts: [
      { kind: 'tool', text: 'Read', state: 'input-available', index: 0 },
      { kind: 'text', text: 'Hi', index: 2 }
    ]
  })
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm1', seq: 1, partIndex: 2, text: ' there' }), true)
  // A replayed or out-of-order chunk for the same part changes nothing.
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm1', seq: 1, partIndex: 2, text: ' again' }), false)
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm1', seq: 2, partIndex: 3, text: '!' }), true)
  assert.deepEqual(overlayMessage(overlay), {
    id: 'm1', role: 'assistant', at: 5, streaming: true,
    parts: [
      { kind: 'tool', text: 'Read', state: 'input-available' },
      { kind: 'text', text: 'Hi there' },
      { kind: 'text', text: '!' }
    ]
  })
})

test('stream overlay orders parts by partIndex, ignores bad chunks, and keeps seq through empty text', () => {
  const overlay = startOverlay('t1', { id: 'm2', parts: [] })
  assert.equal(overlay.role, 'assistant')
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm2', seq: 1, partIndex: 1, text: 'second' }), true)
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm2', seq: 1, partIndex: 0, text: 'first ' }), true)
  assert.deepEqual(overlayMessage(overlay)!.parts, [{ kind: 'text', text: 'first ' }, { kind: 'text', text: 'second' }])
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm2', seq: Number.NaN, partIndex: 0, text: 'no' }), false)
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm2', seq: 4, partIndex: -1, text: 'no' }), false)
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm2', seq: 4, partIndex: 1.5, text: 'no' }), false)
  const drawn = overlayMessage(overlay)
  // An empty chunk advances the part's seq (so a replay is still caught) without adding a part.
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm2', seq: 3, partIndex: 2, text: '' }), true)
  assert.deepEqual(overlayMessage(overlay), drawn)
  assert.equal(applyDelta(overlay, { threadId: 't1', messageId: 'm2', seq: 2, partIndex: 2, text: 'late' }), false)
  assert.equal(overlayMessage(null), null)
})
