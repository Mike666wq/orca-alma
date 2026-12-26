#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { createAgent } from './agent.mjs'

const write = packet => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
const agent = createAgent({ base: process.env.ALMA_BASE_URL, write })
const pending = new Set()
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', async line => {
  let msg
  try { msg = JSON.parse(line) } catch { return write({ id: null, error: { code: -32700, message: 'Parse error' } }) }
  const id = msg?.id
  if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string' || (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))) {
    return write({ id: null, error: { code: -32600, message: 'Invalid request' } })
  }
  if (id === undefined && msg.method !== 'session/cancel') return
  if (id !== undefined && pending.has(id)) return write({ id, error: { code: -32600, message: 'Duplicate request id' } })
  pending.add(id)
  try {
    const params = msg.params ?? {}
    if (typeof params !== 'object' || Array.isArray(params)) {
      if (id !== undefined) write({ id, error: { code: -32602, message: 'Expected object params' } })
      return
    }
    const result = await agent.dispatch(msg.method, params)
    if (id !== undefined) write({ id, result })
  } catch (error) {
    const known = Number.isInteger(error.code)
    if (id !== undefined) write({ id, error: { code: known ? error.code : -32603, message: known ? error.message : 'Internal error' } })
  } finally { pending.delete(id) }
})
lines.on('close', () => agent.close())
process.stdout.on('error', () => lines.close())
