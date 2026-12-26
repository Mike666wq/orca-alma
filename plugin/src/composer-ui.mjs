// Enhanced composer interactions:
// 1. @ reference search via Alma /api/refs/search (alma:// URI validation, @[label](alma://kind/id), debounced, race-guarded, failure-isolated)
// 2. / slash menu integrating existing Alma skills & prompts (keyboard Arrow/Tab/Enter/Escape, IME-safe, no accidental send)
// 3. Clipboard image paste & drag-and-drop attachments (strict file:// local-only check, 4 MiB limit, chunked transient staging, path fallback)
// 4. Per-session client-side input history (Alt+ArrowUp / Alt+ArrowDown) preserving unsent draft text

const MAX_PASTE_IMAGE_BYTES = 4 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const VALID_ALMA_REF_URI = /^alma:\/\/[A-Za-z0-9_.-]+\/[^\s\u0000-\u001f\u007f()[\]]+$/

// Detect whether the caret sits right after a valid @ or / trigger token.
// @ must be at position 0 or preceded by whitespace / opening bracket (never inside emails or URLs).
// / must be at start of text or start of a line.
export function detectTrigger(value, caret) {
  if (typeof value !== 'string' || typeof caret !== 'number' || caret < 1 || caret > value.length) return null
  const before = value.slice(0, caret)
  const atMatch = /(^|[\s([{"'（【「])@([^\s@\[\]|()]{0,80})$/.exec(before)
  if (atMatch) {
    const start = before.length - atMatch[2].length - 1
    return { kind: 'at', start, end: caret, query: atMatch[2] }
  }
  const slashMatch = /(^|\n)\/([^\s/]{0,60})$/.exec(before)
  if (slashMatch) {
    const start = before.length - slashMatch[2].length - 1
    return { kind: 'slash', start, end: caret, query: slashMatch[2] }
  }
  return null
}

// Validate an alma:// URI from Alma's /api/refs/search without guessing URIs from id.
export function isValidAlmaRefUri(uri) {
  return typeof uri === 'string' && uri.length > 0 && uri.length <= 400 && VALID_ALMA_REF_URI.test(uri)
}

// Format a validated Alma reference into Alma's shared/lib/references/core.ts syntax: @[label](alma://kind/id)
export function formatAlmaRefLink(item) {
  const uri = typeof item?.uri === 'string' ? item.uri : ''
  if (!isValidAlmaRefUri(uri)) return ''
  const cleanLabel = String(item?.label ?? item?.title ?? item?.id ?? uri)
    .replace(/[\r\n\t\u0000-\u001f\u007f\[\]]/g, '')
    .trim()
    .slice(0, 160)
  const label = cleanLabel || uri.slice(7)
  return `@[${label}](${uri})`
}

// Check whether a host-supplied File.path is a trusted local absolute path.
// Rejects relative paths, UNC/network paths (//host/share), control characters, and null bytes.
export function isTrustedAbsolutePath(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || /[\u0000\r\n]/.test(trimmed)) return false
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true
  return false
}

// Extract local paths ONLY from host-provided absolute File.path on real dropped File objects.
// Never infers paths from external text/uri-list or handwritten strings (even if basenames match),
// preventing cross-directory misreads when multiple directories share the same filename.
export function extractDroppedPaths(dataTransfer) {
  const paths = []
  if (!dataTransfer) return paths
  const files = Array.from(dataTransfer.files || [])
  if (!files.length) return paths
  for (const file of files) {
    if (isTrustedAbsolutePath(file?.path)) {
      paths.push(file.path.trim())
    }
  }
  return [...new Set(paths)]
}

export function validateClipboardImage(file) {
  if (!file) return { ok: false, error: '未检测到可附加的图片' }
  const type = String(file.type || '').toLowerCase()
  if (!ALLOWED_IMAGE_TYPES.has(type)) {
    return { ok: false, error: `不支持的图片格式（${type || '未知'}），仅支持 PNG/JPEG/WebP/GIF` }
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: '图片内容为空' }
  }
  if (file.size > MAX_PASTE_IMAGE_BYTES) {
    return { ok: false, error: '剪贴板图片超过 4 MB 限制，请改用本地路径附件', fallback: true }
  }
  return { ok: true, type, size: file.size, name: file.name || `paste-${Date.now()}.${type.split('/')[1] || 'png'}` }
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取剪贴板图片'))
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : '')
    }
    reader.readAsDataURL(file)
  })
}

export function createComposerUI({
  draft,
  composerBox,
  menuEl,
  make,
  button,
  call,
  getWorkspaceId,
  getDraftKey,
  getSelectionVersion = () => 0,
  showFeedback,
  onAttachPaths,
  onStageImage,
  onBeginAttachmentWork,
  onEndAttachmentWork,
  onOpenAttachFallback,
  onDraftChanged
}) {
  let activeTrigger = null
  let activeDraftKey = ''
  let items = []
  let activeIndex = -1
  let menuLoading = false
  let composing = false
  let refSeq = 0
  let refTimer = 0
  let refUnavailableUntil = 0
  let slashCache = { at: 0, skills: [], prompts: [], loading: null }
  const historyByDraft = new Map()
  const historyCursor = new Map()
  const historyUnsent = new Map()
  const captureContext = () => ({ draftKey: getDraftKey(), selectionVersion: getSelectionVersion() })
  const isContextCurrent = ctx => Boolean(ctx) && getDraftKey() === ctx.draftKey && getSelectionVersion() === ctx.selectionVersion
  const isRefUnavailable = () => refUnavailableUntil > Date.now()

  function closeMenu() {
    clearTimeout(refTimer)
    refSeq++
    activeTrigger = null
    activeDraftKey = ''
    items = []
    activeIndex = -1
    menuLoading = false
    menuEl.hidden = true
    menuEl.replaceChildren()
    draft.setAttribute('aria-expanded', 'false')
    draft.removeAttribute('aria-activedescendant')
  }

  function renderMenu(emptyText = '') {
    if (!activeTrigger) {
      closeMenu()
      return
    }
    menuEl.hidden = false
    draft.setAttribute('aria-expanded', 'true')
    const nodes = []
    const head = make('div', activeTrigger.kind === 'at' ? '@ 引用（↑↓ 选，Tab/回车插入，Esc 关闭）' : '/ 技能与提示词（↑↓ 选，Tab/回车插入，Esc 关闭）', 'composer-menu-head')
    nodes.push(head)
    if (!items.length) {
      nodes.push(make('div', emptyText || (activeTrigger.kind === 'at' ? '没有匹配的引用' : '没有匹配的技能或提示词'), 'composer-menu-empty'))
    } else {
      items.forEach((item, index) => {
        const opt = button('', `composer-menu-item${index === activeIndex ? ' is-active' : ''}`, () => applyItem(item))
        opt.id = `composer-menu-opt-${index}`
        opt.setAttribute('role', 'option')
        opt.setAttribute('aria-selected', String(index === activeIndex))
        const row = make('span', '', 'composer-menu-main')
        row.append(
          make('span', item.badge, `composer-menu-badge composer-menu-badge-${item.kind}`),
          make('span', item.label, 'composer-menu-label')
        )
        opt.append(row)
        if (item.detail) opt.append(make('small', item.detail, 'composer-menu-detail'))
        nodes.push(opt)
      })
    }
    menuEl.replaceChildren(...nodes)
    if (activeIndex >= 0 && items[activeIndex]) {
      draft.setAttribute('aria-activedescendant', `composer-menu-opt-${activeIndex}`)
      menuEl.querySelector(`#composer-menu-opt-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' })
    } else {
      draft.removeAttribute('aria-activedescendant')
    }
  }

  function applyItem(item) {
    if (!activeTrigger || !item || activeDraftKey !== getDraftKey()) {
      closeMenu()
      return
    }
    const current = detectTrigger(draft.value, draft.selectionStart)
    if (!current || current.kind !== activeTrigger.kind || current.start !== activeTrigger.start) {
      closeMenu()
      return
    }
    const { start, end } = current
    const value = draft.value
    const insertText = item.insertText
    if (!insertText) {
      closeMenu()
      return
    }
    const nextValue = value.slice(0, start) + insertText + value.slice(end)
    const nextCaret = start + insertText.length
    draft.value = nextValue
    closeMenu()
    draft.focus()
    draft.setSelectionRange(nextCaret, nextCaret)
    onDraftChanged()
  }

  async function ensureSlashCatalog() {
    if (Date.now() - slashCache.at < 20000 && (slashCache.skills.length || slashCache.prompts.length)) {
      return slashCache
    }
    if (slashCache.loading) return slashCache.loading
    slashCache.loading = Promise.all([
      call('alma.skills', {}).catch(() => ({ skills: [] })),
      call('alma.prompts', {}).catch(() => ({ prompts: [] }))
    ]).then(([skillsRes, promptsRes]) => {
      slashCache = {
        at: Date.now(),
        skills: Array.isArray(skillsRes?.skills) ? skillsRes.skills.filter(s => s && s.enabled !== false) : [],
        prompts: Array.isArray(promptsRes?.prompts) ? promptsRes.prompts : [],
        loading: null
      }
      return slashCache
    }).catch(() => {
      slashCache.loading = null
      return slashCache
    })
    return slashCache.loading
  }

  async function updateSlashMenu(trigger, draftKeyAtStart) {
    const seq = ++refSeq
    const catalog = await ensureSlashCatalog()
    if (seq !== refSeq || !activeTrigger || activeTrigger.kind !== 'slash' || activeDraftKey !== getDraftKey() || draftKeyAtStart !== getDraftKey()) return
    const latest = detectTrigger(draft.value, draft.selectionStart)
    if (!latest || latest.kind !== 'slash' || latest.query !== trigger.query) return
    const q = trigger.query.trim().toLowerCase()
    const list = []
    for (const skill of catalog.skills) {
      const hay = `${skill.name} ${skill.description || ''}`.toLowerCase()
      if (q && !hay.includes(q)) continue
      list.push({
        kind: 'skill',
        badge: '技能',
        label: `/${skill.name}`,
        detail: skill.description || skill.source || '',
        insertText: `/${skill.name} `
      })
    }
    for (const prompt of catalog.prompts) {
      const hay = `${prompt.name} ${prompt.content || ''}`.toLowerCase()
      if (q && !hay.includes(q)) continue
      list.push({
        kind: 'prompt',
        badge: '提示词',
        label: prompt.name,
        detail: String(prompt.content || '').replace(/\s+/g, ' ').slice(0, 80),
        insertText: prompt.content
      })
    }
    menuLoading = false
    items = list.slice(0, 20)
    activeIndex = items.length ? 0 : -1
    renderMenu('没有匹配的技能或提示词')
  }

  function scheduleRefSearch(trigger, draftKeyAtStart) {
    clearTimeout(refTimer)
    if (isRefUnavailable()) {
      closeMenu()
      return
    }
    const seq = ++refSeq
    refTimer = setTimeout(async () => {
      try {
        const workspaceId = getWorkspaceId() || undefined
        const result = await call('alma.refs.search', { query: trigger.query, ...(workspaceId && { workspaceId }) })
        if (seq !== refSeq || !activeTrigger || activeTrigger.kind !== 'at' || activeDraftKey !== getDraftKey() || draftKeyAtStart !== getDraftKey()) return
        const latest = detectTrigger(draft.value, draft.selectionStart)
        if (!latest || latest.kind !== 'at' || latest.query !== trigger.query) return
        if (result?.available === false) {
          // Back off briefly rather than permanently disabling so reconnects or upgrades recover.
          refUnavailableUntil = Date.now() + 30000
          closeMenu()
          return
        }
        refUnavailableUntil = 0
        const rows = Array.isArray(result?.items) ? result.items : []
        const formatted = []
        for (const row of rows) {
          const link = formatAlmaRefLink(row)
          if (!link) continue
          formatted.push({
            kind: 'ref',
            badge: row.kind || '引用',
            label: row.label || row.id,
            detail: row.detail || row.uri,
            insertText: `${link} `
          })
        }
        menuLoading = false
        items = formatted
        activeIndex = items.length ? 0 : -1
        renderMenu(trigger.query ? '没有匹配的引用' : '输入关键词搜索文件或引用')
      } catch {
        // Failure isolation: never permanently disable or interrupt typing on transient ref errors.
        if (seq === refSeq) closeMenu()
      }
    }, 180)
  }

  function onInputOrCaret() {
    if (composing) return
    const key = getDraftKey()
    const list = historyByDraft.get(key)
    if (list) {
      historyCursor.set(key, list.length)
      historyUnsent.delete(key)
    }
    const trigger = detectTrigger(draft.value, draft.selectionStart)
    if (!trigger) {
      closeMenu()
      return
    }
    activeTrigger = trigger
    activeDraftKey = key
    // Clear stale candidates immediately so Enter cannot accidentally select an outdated item.
    items = []
    activeIndex = -1
    menuLoading = true
    if (trigger.kind === 'slash') {
      renderMenu('正在读取技能与提示词…')
      void updateSlashMenu(trigger, key)
    } else if (trigger.kind === 'at') {
      if (isRefUnavailable()) {
        closeMenu()
        return
      }
      renderMenu('搜索引用中…')
      scheduleRefSearch(trigger, key)
    }
  }

  function handleKeydown(event) {
    if (composing || event.isComposing || event.keyCode === 229) return false
    // Per-session input history recall with Alt+ArrowUp / Alt+ArrowDown when menu is closed.
    if (!activeTrigger && event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      const key = getDraftKey()
      const list = historyByDraft.get(key) || []
      if (!list.length) return false
      event.preventDefault()
      const cur = historyCursor.has(key) ? historyCursor.get(key) : list.length
      if (event.key === 'ArrowUp' && cur === list.length) {
        historyUnsent.set(key, draft.value)
      }
      const next = event.key === 'ArrowUp' ? Math.max(0, cur - 1) : Math.min(list.length, cur + 1)
      historyCursor.set(key, next)
      draft.value = next < list.length ? list[next] : (historyUnsent.get(key) ?? '')
      draft.setSelectionRange(draft.value.length, draft.value.length)
      onDraftChanged()
      return true
    }
    if (!activeTrigger || menuEl.hidden) return false
    if (event.key === 'Escape') {
      event.preventDefault()
      closeMenu()
      return true
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!items.length) {
        event.preventDefault()
        return true
      }
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      activeIndex = activeIndex < 0 ? (delta > 0 ? 0 : items.length - 1) : (activeIndex + delta + items.length) % items.length
      renderMenu()
      return true
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault()
      if (!menuLoading && items.length && activeIndex >= 0 && items[activeIndex]) {
        applyItem(items[activeIndex])
      } else if (event.key === 'Tab') {
        closeMenu()
      }
      return true
    }
    return false
  }

  async function handleFiles(fileList, _dataTransfer, ctx = captureContext()) {
    const files = Array.from(fileList || [])
    if (!files.length) return
    const trustedPaths = []
    const remainingFiles = []
    for (const file of files) {
      if (isTrustedAbsolutePath(file?.path)) {
        trustedPaths.push(file.path.trim())
      } else {
        remainingFiles.push(file)
      }
    }
    const uniquePaths = [...new Set(trustedPaths)]
    onBeginAttachmentWork?.(ctx)
    try {
      let handledAny = false
      if (uniquePaths.length) {
        await onAttachPaths(uniquePaths, ctx)
        if (!isContextCurrent(ctx)) return
        handledAny = true
      }
      for (const file of remainingFiles) {
        if (!isContextCurrent(ctx)) return
        if (String(file.type || '').startsWith('image/')) {
          const check = validateClipboardImage(file)
          if (!check.ok) {
            if (isContextCurrent(ctx)) {
              showFeedback(check.error, true)
              if (check.fallback) onOpenAttachFallback()
            }
            continue
          }
          try {
            const base64 = await readAsBase64(file)
            if (!isContextCurrent(ctx)) return
            if (!base64) {
              showFeedback('无法读取图片内容，请改用本地路径附件', true)
              continue
            }
            const staged = await onStageImage({ name: check.name, mediaType: check.type, size: check.size, base64, ctx })
            if (!isContextCurrent(ctx)) return
            if (staged !== false) handledAny = true
          } catch (error) {
            if (isContextCurrent(ctx)) showFeedback(error instanceof Error ? error.message : String(error), true)
          }
        } else {
          if (isContextCurrent(ctx)) {
            showFeedback('宿主沙箱无法直接获取拖放文件的本地路径，请在「附件」中填写路径。')
            onOpenAttachFallback()
          }
          return
        }
      }
      if (handledAny && isContextCurrent(ctx)) draft.focus()
    } finally {
      onEndAttachmentWork?.(ctx)
    }
  }

  draft.addEventListener('compositionstart', () => { composing = true })
  draft.addEventListener('compositionend', () => { composing = false; onInputOrCaret() })
  draft.addEventListener('input', onInputOrCaret)
  draft.addEventListener('click', onInputOrCaret)
  draft.addEventListener('keyup', event => {
    if (composing || event.isComposing || event.keyCode === 229) return
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      const trigger = detectTrigger(draft.value, draft.selectionStart)
      if (!trigger || (activeTrigger && (trigger.kind !== activeTrigger.kind || trigger.start !== activeTrigger.start))) {
        closeMenu()
      }
    }
  })
  draft.addEventListener('paste', event => {
    const files = Array.from(event.clipboardData?.files || [])
    const images = files.filter(f => String(f.type || '').startsWith('image/'))
    if (!images.length) return
    event.preventDefault()
    const ctx = captureContext()
    void handleFiles(images, event.clipboardData, ctx)
  })
  composerBox.addEventListener('dragover', event => {
    if (event.dataTransfer?.types?.includes('Files')) {
      event.preventDefault()
      composerBox.classList.add('is-dragover')
    }
  })
  composerBox.addEventListener('dragleave', event => {
    if (!composerBox.contains(event.relatedTarget)) composerBox.classList.remove('is-dragover')
  })
  composerBox.addEventListener('drop', event => {
    composerBox.classList.remove('is-dragover')
    if (!event.dataTransfer?.files?.length) return
    event.preventDefault()
    const ctx = captureContext()
    void handleFiles(event.dataTransfer.files, event.dataTransfer, ctx)
  })

  return {
    handleKeydown,
    closeMenu,
    resetAvailability() { refUnavailableUntil = 0 },
    recordSent(key, text) {
      const trimmed = String(text || '').trim()
      if (!trimmed) return
      const list = historyByDraft.get(key) || []
      if (list.at(-1) !== trimmed) list.push(trimmed)
      if (list.length > 30) list.shift()
      historyByDraft.set(key, list)
      historyCursor.set(key, list.length)
      historyUnsent.delete(key)
    },
    openSlashMenu() {
      const value = draft.value
      const insert = value && !value.endsWith('\n') ? '\n/' : '/'
      draft.value = value + insert
      draft.focus()
      draft.setSelectionRange(draft.value.length, draft.value.length)
      onDraftChanged()
      onInputOrCaret()
    }
  }
}
