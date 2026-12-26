// Read-only compatibility self-check dialog renderer. Never writes data or sends messages.

export function renderCompatCheck({ listEl, summaryEl, result, error, make }) {
  if (error) {
    summaryEl.textContent = '自检失败'
    listEl.replaceChildren(make('div', error, 'nav-empty'))
    return
  }
  const items = Array.isArray(result?.items) ? result.items : []
  const okCount = items.filter(i => i.status === 'ok').length
  const degradedCount = items.filter(i => i.status === 'degraded').length
  const failedCount = items.filter(i => i.status === 'unavailable').length
  summaryEl.textContent = `只读检测 · ${okCount} 可用 · ${degradedCount} 降级 · ${failedCount} 不可用`
  if (!items.length) {
    listEl.replaceChildren(make('div', '未返回检测项', 'nav-empty'))
    return
  }
  const labels = { ok: '可用', degraded: '可选降级', unavailable: '不可用' }
  const rows = items.map(item => {
    const row = make('div', '', `compat-row compat-${item.status}`)
    row.setAttribute('role', 'listitem')
    const head = make('div', '', 'compat-row-head')
    head.append(
      make('span', item.label || item.key, 'compat-name'),
      make('span', labels[item.status] || item.status, `compat-badge compat-badge-${item.status}`)
    )
    row.append(head)
    if (item.detail) row.append(make('small', item.detail, 'compat-detail'))
    return row
  })
  listEl.replaceChildren(...rows)
}
