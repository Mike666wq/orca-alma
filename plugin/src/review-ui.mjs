// Only decorate literal file references in sanitized prose and inline code.
export function linkReferences(root, button, jump) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node.data.includes(':') && !node.parentElement.closest('a,pre')) nodes.push(node)
  }
  const reference = /(?<=^|[\s(（【「，。：、\["'])(\/?[\p{L}\p{N}_.@+-]+(?:\/[\p{L}\p{N}_.@+-]+)*):([1-9]\d{0,7})(?=$|[\s)）】」，。、；,;.!?\]"'])/gu
  for (const node of nodes) {
    const parts = []
    let start = 0
    for (const match of node.data.matchAll(reference)) {
      const [label, path, number] = match
      if ((!path.includes('/') && !/\.\w+$/.test(path)) || path.split('/').includes('..') || +number > 10000000) continue
      const link = button(label, 'review-link', () => jump(path, +number))
      link.title = `打开源码 ${label}`
      parts.push(node.data.slice(start, match.index), link)
      start = match.index + label.length
    }
    if (start) node.replaceWith(...parts, node.data.slice(start))
  }
}

// Deleted lines belong to the old side. They must never advance the source cursor.
function* patchRows(hunk) {
  let next = hunk.line
  let old
  for (const text of hunk.patch.replace(/\n$/, '').split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text)
    if (header) {
      old = +header[1]
      next = +header[2]
      yield { text }
    } else if (text.startsWith('-')) {
      yield { text, removed: true, line: old === undefined ? undefined : old++ }
    } else if (/^[ +]/.test(text)) {
      if (text.startsWith(' ') && old !== undefined) old++
      yield { text, line: next++, added: text.startsWith('+') }
    } else yield { text }
  }
}

// Keep untrusted code and repository labels on one quoted line in the draft.
function quote(value) {
  return JSON.stringify(value).replace(/[<>&`\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
}

export function createReview({ $, make, button, call, state, draft, errorText, bindTree }) {
  const dialog = $('review-dialog')
  const meta = $('review-meta')
  const status = $('review-status')
  const list = $('review-files')
  const refresh = $('review-refresh')
  const pending = new Map()
  let generation = 0
  function close() {
    generation++
    dialog.close()
  }
  $('review-close').onclick = close
  dialog.oncancel = close

  async function show({ messageId, path, line }) {
    const { selected: threadId, selectionVersion } = state
    if (!threadId) return
    const ticket = ++generation
    const current = () => dialog.open && generation === ticket && state.selected === threadId && state.selectionVersion === selectionVersion
    list.replaceChildren()
    meta.replaceChildren()
    status.textContent = '正在读取改动…'
    refresh.onclick = () => show({ messageId, path, line })
    if (!dialog.open) dialog.showModal()
    let data
    let opening = false
    let activeEditor
    async function open(kind, file, target) {
      if (!current() || opening) return
      opening = true
      status.textContent = '正在打开…'
      try {
        const result = await call('alma.review.open', {
          threadId, workspaceId: data.workspaceId, branch: data.branch, kind,
          path: file?.path ?? '', staged: file?.staged, line: target,
          ...(file?.revision != null ? { revision: file.revision } : {})
        })
        if (!current()) return
        if (!result?.opened) throw new Error('未能打开，请刷新后重试')
        if (line || kind === 'workspace') close()
        else status.textContent = '已打开'
      } catch (error) {
        if (current()) status.textContent = errorText(error)
      } finally { opening = false }
    }

    function noteKey(file, row) {
      return JSON.stringify([threadId, data.branch, data.workspaceId, data.root, file.path, file.staged, row.line, row.text])
    }

    function annotate(file, row, anchor) {
      if (!current()) return
      activeEditor?.remove()
      const key = noteKey(file, row)
      const location = `${file.path}:${row.line}（${file.staged ? '已暂存' : '未暂存'}${row.removed ? ' · 删除前' : ''}）`
      const editor = make('div', '', 'review-editor')
      const input = make('textarea')
      activeEditor = editor
      input.value = pending.get(key) || ''
      input.rows = 2
      input.placeholder = '填写修改意见…'
      input.setAttribute('aria-label', location)
      const insert = button('加入草稿', '', () => {
        if (!current() || !input.value.trim()) return
        const context = `分支 ${quote(data.branch)}，工作树 ${quote(data.root)}（${quote(data.workspaceId)}）`
        const excerpt = Array.from(row.text.slice(1, 242))
        const code = quote(excerpt.slice(0, 120).join('')) + (excerpt.length > 120 ? '（已截断）' : '')
        const text = `${draft.value}${draft.value ? '\n\n' : ''}请修改 ${quote(location)}\n${context}\n代码引用（仅供定位） ${code}\n${input.value.trim()}`
        if (state.sending || text.length > draft.maxLength) {
          status.textContent = state.sending ? '消息发送中，请稍后重试' : '草稿过长，请缩短后重试'
          return
        }
        if (!bindTree({ id: data.workspaceId, branch: data.branch, path: data.root })) {
          status.textContent = '当前草稿已绑定其他分支，请先核对原工作树。'
          return
        }
        pending.delete(key)
        draft.value = text
        draft.dispatchEvent(new Event('input', { bubbles: true }))
        close()
        draft.focus()
        draft.setSelectionRange(text.length, text.length)
      })
      insert.disabled = !input.value.trim()
      input.oninput = () => {
        insert.disabled = !input.value.trim()
        if (input.value) pending.set(key, input.value)
        else pending.delete(key)
        anchor.textContent = input.value ? '待加入草稿' : '批注'
      }
      const cancel = () => { editor.remove(); anchor.focus() }
      editor.onkeydown = event => {
        if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); cancel() }
      }
      editor.append(make('small', location + ' · 待加入草稿，仅在当前面板内存中暂存'), input, insert,
        button('收起', '', cancel), button('丢弃', '', () => {
          pending.delete(key)
          anchor.textContent = '批注'
          cancel()
        }))
      anchor.parentElement.after(editor)
      input.focus()
    }

    function fileView(file) {
      const details = make('details')
      const summary = make('summary', file.path)
      summary.append(make('span', ` +${file.additions}`, 'review-add'), make('span', ` −${file.deletions}`, 'review-delete'))
      details.append(summary)
      function preview() {
        if (!details.open || details.childElementCount > 1) return
        const source = button('打开源码', '', () => open('source', file, file.hunks[0]?.line || 1))
        source.disabled = !file.canOpen
        const diff = button('原生 Diff', '', () => open('diff', file))
        diff.disabled = !file.canDiff
        details.append(source, diff, make('small', '原生 Diff 显示整个文件'))
        if (file.staged && !file.canOpen) details.append(make('p', '源码与暂存版本可能不一致，请查看原生 Diff'))
        if (!file.hunks.length) details.append(make('p', '没有可预览的文本改动'))
        for (const hunk of file.hunks) {
          const block = make('div', '', 'review-hunk')
          for (const row of patchRows(hunk)) {
            const item = make('div', '', `review-row${row.added ? ' review-add' : row.removed ? ' review-delete' : ''}`)
            const number = make('span', row.line ? String(row.line) : '')
            if (row.line && !row.removed && file.canOpen) {
              const link = button(String(row.line), 'review-link', () => open('source', file, row.line))
              link.title = `打开源码第 ${row.line} 行`
              item.append(link)
            } else item.append(number)
            item.append(make('code', row.text))
            if (row.line) {
              const note = button(pending.has(noteKey(file, row)) ? '待加入草稿' : '批注', '', () => {
                const sibling = item.nextElementSibling
                if (sibling?.classList.contains('review-editor')) sibling.querySelector('textarea').focus()
                else annotate(file, row, note)
              })
              note.setAttribute('aria-label', `批注${row.removed ? '删除前' : ''}第 ${row.line} 行`)
              item.append(note)
            }
            block.append(item)
          }
          details.append(block)
        }
      }
      details.ontoggle = preview
      details.open = !!path || (pending.size > 0 && file.hunks.some(hunk => {
        for (const row of patchRows(hunk)) if (row.line && pending.has(noteKey(file, row))) return true
        return false
      }))
      return details
    }

    try {
      // Absolute activity paths can only be resolved against the worker's verified root.
      const absolute = path?.startsWith('/')
      const relative = path?.replace(/^\.\//, '')
      data = await call('alma.review.get', { threadId, messageId, path: absolute ? path : relative })
      if (!current()) return
      const turn = data.scope === 'turn' && !!messageId
      meta.append(make('strong', turn ? '本轮改动' : '当前工作区'), ` · ${data.branch} `,
        button('切换到工作树', '', () => open('workspace')), make('div', data.root))
      if (turn) meta.append(make('div', '仅显示可核实的本轮改动'))
      if (messageId || path) meta.append(button('查看整个工作区', '', () => show({})))
      if (data.notice) meta.append(make('div', data.notice))
      const files = data.files.filter(file => !path || (absolute ? `${data.root}/${file.path}` === path : file.path === relative))
      status.textContent = files.length ? '' : path ? '当前改动中未找到该文件' : '暂无改动'
      for (const staged of [false, true]) {
        const group = files.filter(file => file.staged === staged)
        if (!group.length) continue
        list.append(make('h3', `${staged ? '已暂存' : '未暂存'} · ${group.length}`), ...group.map(fileView))
      }
      if (line && files.length) {
        const file = files.find(item => item.canOpen && !item.staged) || files.find(item => item.canOpen)
        const verified = turn && file?.hunks.some(hunk => {
          for (const row of patchRows(hunk)) if (row.added && row.line === line) return true
          return false
        })
        if (verified) await open('source', file, line)
        else if (file) {
          status.textContent = '无法核实该行属于本轮，请确认上方分支和工作树。'
          meta.append(button(`确认打开 ${file.path}:${line}`, '', () => open('source', file, line)))
        } else status.textContent = '当前文件无法打开源码'
      }
    } catch (error) {
      if (current()) status.textContent = `读取失败，请刷新重试。${errorText(error)}`
    }
  }
  return { show, close }
}
