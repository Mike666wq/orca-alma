// Grouped model picker by provider & model family with keyboard navigation and search.

const FAMILY_RULES = [
  [/\bclaude\b/i, 'Claude'],
  [/\b(gpt|o1|o3|o4|chatgpt)\b/i, 'GPT / o-series'],
  [/\bgemini\b/i, 'Gemini'],
  [/\bdeepseek\b/i, 'DeepSeek'],
  [/\bqwen\b/i, 'Qwen'],
  [/\bllama\b/i, 'Llama'],
  [/\bmistral|codestral|pixtral\b/i, 'Mistral'],
  [/\bglm|chatglm\b/i, 'GLM'],
  [/\bkimi|moonshot\b/i, 'Kimi'],
  [/\bminimax\b/i, 'MiniMax'],
  [/\bdoubao|seed\b/i, 'Doubao'],
  [/\bgrok\b/i, 'Grok']
]

export function detectModelFamily(model) {
  const haystack = `${model?.name || ''} ${model?.key || ''}`
  for (const [pattern, label] of FAMILY_RULES) {
    if (pattern.test(haystack)) return label
  }
  return ''
}

export function groupModels(models, query = '') {
  const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = item => {
    if (!terms.length) return true
    const family = detectModelFamily(item)
    const text = `${item.name || ''} ${item.provider || ''} ${item.key || ''} ${family}`.toLowerCase()
    return terms.every(term => text.includes(term))
  }
  const byProvider = new Map()
  for (const model of Array.isArray(models) ? models : []) {
    if (!model?.key || !matches(model)) continue
    const provider = String(model.provider || '其他供应商').trim() || '其他供应商'
    const family = detectModelFamily(model)
    if (!byProvider.has(provider)) byProvider.set(provider, [])
    byProvider.get(provider).push({ ...model, family })
  }
  return [...byProvider.entries()].map(([provider, items]) => ({
    provider,
    items: items.sort((a, b) => {
      const f = (a.family || '~').localeCompare(b.family || '~')
      if (f !== 0) return f
      return String(a.name || a.key).localeCompare(String(b.name || b.key))
    })
  }))
}

export function renderGroupedModels({ container, models, choice, selectedModel, modelName, query, error, make, button, onSelect }) {
  const nodes = []
  const option = (key, label, description, badge = '') => {
    const item = button('', 'model-option', () => onSelect(key))
    item.dataset.modelKey = key
    item.setAttribute('role', 'option')
    item.setAttribute('aria-pressed', String(choice === key))
    item.setAttribute('aria-selected', String(choice === key))
    const head = make('span', '', 'model-option-head')
    head.append(make('span', label, 'model-option-name'))
    if (badge) head.append(make('span', badge, 'model-family-badge'))
    item.append(head, make('small', description))
    return item
  }

  const trimmed = String(query || '').trim()
  if (!trimmed) {
    nodes.push(option(
      '',
      selectedModel ? '沿用会话模型' : 'Alma 默认模型',
      selectedModel ? modelName(selectedModel) : '由 Alma 根据项目和设置选择'
    ))
  }

  const groups = groupModels(models, trimmed)
  for (const group of groups) {
    const section = make('div', '', 'model-group')
    section.setAttribute('role', 'group')
    section.setAttribute('aria-label', group.provider)
    const heading = make('div', '', 'model-group-head')
    heading.append(
      make('span', group.provider, 'model-group-name'),
      make('span', String(group.items.length), 'model-group-count')
    )
    section.append(heading)
    for (const model of group.items) {
      section.append(option(model.key, model.name || model.key, model.key, model.family))
    }
    nodes.push(section)
  }

  if (error || (!groups.length && trimmed) || (!groups.length && !nodes.length)) {
    nodes.push(make('div', error || '没有匹配的模型', 'nav-empty'))
  }
  container.replaceChildren(...nodes)
}

export function bindModelPickerKeyboard({ searchInput, listEl, onClose }) {
  searchInput.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    const options = Array.from(listEl.querySelectorAll('.model-option'))
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (!options.length) return
    const currentIndex = options.findIndex(el => el.classList.contains('is-active'))
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = currentIndex < 0
        ? (delta > 0 ? 0 : options.length - 1)
        : (currentIndex + delta + options.length) % options.length
      options.forEach((el, idx) => el.classList.toggle('is-active', idx === next))
      options[next].scrollIntoView?.({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      const target = options[currentIndex >= 0 ? currentIndex : 0]
      if (!target) return
      event.preventDefault()
      target.click()
    }
  })
}
