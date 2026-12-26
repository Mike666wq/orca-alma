// Collapse consecutive tool parts inside one message into expandable groups while preserving
// exact message order, text/attachment attribution, and prominent running/failed/approval badges.

const TOOL_STATES = {
  'output-available': { label: '完成', tone: 'done' },
  'output-error': { label: '失败', tone: 'failed' },
  'output-denied': { label: '已拒绝', tone: 'failed' },
  'input-available': { label: '执行中', tone: 'running' },
  'input-streaming': { label: '准备中', tone: 'running' },
  'approval-requested': { label: '待审批', tone: 'approval' }
}

export function classifyToolState(state) {
  return TOOL_STATES[state] || { label: state ? String(state) : '已调用', tone: 'neutral' }
}

// Partition a message's parts into ordered segments so consecutive tool parts collapse together
// without ever reordering text or attachment parts.
export function segmentMessageParts(parts) {
  const segments = []
  let run = null
  for (const part of Array.isArray(parts) ? parts : []) {
    if (part?.kind === 'tool') {
      if (!run) {
        run = { kind: 'tool-group', items: [] }
        segments.push(run)
      }
      run.items.push(part)
    } else {
      run = null
      segments.push({ kind: 'single', part })
    }
  }
  return segments
}

export function summarizeToolGroup(items) {
  let running = 0
  let failed = 0
  let approval = 0
  let done = 0
  const names = []
  for (const item of items) {
    const info = classifyToolState(item.state)
    if (info.tone === 'running') running++
    else if (info.tone === 'failed') failed++
    else if (info.tone === 'approval') approval++
    else if (info.tone === 'done') done++
    if (item.text && !names.includes(item.text)) names.push(item.text)
  }
  const hasRisk = failed > 0 || approval > 0
  const active = running > 0 || hasRisk
  return { total: items.length, running, failed, approval, done, names, hasRisk, active }
}

export function renderToolGroup(items, { make, openByDefault = false }) {
  const stats = summarizeToolGroup(items)
  const details = make('details', '', `tool-group${stats.approval ? ' has-approval' : ''}${stats.failed ? ' has-failed' : ''}${stats.running ? ' has-running' : ''}`)
  // Never hide risks: auto-open groups containing pending approvals or failures.
  if (openByDefault || stats.hasRisk) details.open = true

  const summary = make('summary', '', 'tool-group-summary')
  const titleText = stats.total === 1
    ? `工具 · ${items[0].text || '工具'}`
    : `${stats.total} 个工具步骤${stats.names.length ? `（${stats.names.slice(0, 3).join('、')}${stats.names.length > 3 ? '…' : ''}）` : ''}`
  summary.append(make('span', titleText, 'tool-group-title'))

  const badges = make('span', '', 'tool-group-badges')
  if (stats.approval) badges.append(make('span', `待审批 ${stats.approval}`, 'tool-badge tool-badge-approval'))
  if (stats.failed) badges.append(make('span', `失败 ${stats.failed}`, 'tool-badge tool-badge-failed'))
  if (stats.running) badges.append(make('span', `执行中 ${stats.running}`, 'tool-badge tool-badge-running'))
  if (!stats.approval && !stats.failed && !stats.running && stats.done) {
    badges.append(make('span', stats.total === 1 ? '完成' : `全部完成 ${stats.done}`, 'tool-badge tool-badge-done'))
  }
  summary.append(badges)
  details.append(summary)

  const list = make('ul', '', 'tool-group-list')
  for (const item of items) {
    const info = classifyToolState(item.state)
    const row = make('li', '', `tool-step tool-tone-${info.tone}`)
    row.append(
      make('span', item.text || '工具', 'tool-step-name'),
      make('span', info.label, `tool-badge tool-badge-${info.tone}`)
    )
    list.append(row)
  }
  details.append(list)
  return details
}
