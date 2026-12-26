import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectModelFamily, groupModels } from './model-picker.mjs'
import { classifyToolState, segmentMessageParts, summarizeToolGroup } from './tool-groups.mjs'
import { detectTrigger, isValidAlmaRefUri, formatAlmaRefLink, isTrustedAbsolutePath, extractDroppedPaths, validateClipboardImage, createComposerUI } from './composer-ui.mjs'
import { parseFileReference } from './review-ui.mjs'

test('model-picker groups models by provider and detects model families', () => {
  assert.equal(detectModelFamily({ name: 'Claude 3.7 Sonnet', key: 'anthropic/claude-3.7-sonnet' }), 'Claude')
  assert.equal(detectModelFamily({ name: 'GPT-5', key: 'openai/gpt-5' }), 'GPT / o-series')
  assert.equal(detectModelFamily({ name: 'Gemini 2.5 Pro', key: 'google/gemini-2.5-pro' }), 'Gemini')

  const groups = groupModels([
    { key: 'a/claude', name: 'Claude Sonnet', provider: 'Anthropic' },
    { key: 'a/haiku', name: 'Claude Haiku', provider: 'Anthropic' },
    { key: 'o/gpt5', name: 'GPT-5', provider: 'OpenAI' }
  ], 'claude')
  assert.equal(groups.length, 1)
  assert.equal(groups[0].provider, 'Anthropic')
  assert.equal(groups[0].items.length, 2)
})

test('tool-groups collapses consecutive tool parts and surfaces running/failed/approval badges', () => {
  assert.equal(classifyToolState('input-available').tone, 'running')
  assert.equal(classifyToolState('output-error').tone, 'failed')
  assert.equal(classifyToolState('approval-requested').tone, 'approval')
  assert.equal(classifyToolState('output-available').tone, 'done')

  const segments = segmentMessageParts([
    { kind: 'text', text: 'before' },
    { kind: 'tool', text: 'read_file', state: 'output-available' },
    { kind: 'tool', text: 'run_cmd', state: 'approval-requested' },
    { kind: 'tool', text: 'write_file', state: 'output-error' },
    { kind: 'text', text: 'after' }
  ])
  assert.equal(segments.length, 3)
  assert.equal(segments[0].kind, 'single')
  assert.equal(segments[0].part.kind, 'text')
  assert.equal(segments[1].kind, 'tool-group')
  assert.equal(segments[1].items.length, 3)
  assert.equal(segments[2].kind, 'single')
  assert.equal(segments[2].part.kind, 'text')

  const summary = summarizeToolGroup(segments[1].items)
  assert.equal(summary.total, 3)
  assert.equal(summary.approval, 1)
  assert.equal(summary.failed, 1)
  assert.equal(summary.done, 1)
})

test('composer-ui detects @ and / triggers and formats @[label](alma://kind/id) strictly', () => {
  assert.deepEqual(detectTrigger('check @src/app', 14), { kind: 'at', start: 6, end: 14, query: 'src/app' })
  assert.equal(detectTrigger('mail user@domain.local', 22), null)
  assert.deepEqual(detectTrigger('/review', 7), { kind: 'slash', start: 0, end: 7, query: 'review' })
  assert.equal(detectTrigger('foo/bar/baz', 11), null)

  const validUri = 'alma://' + 'file/src/app.ts'
  assert.equal(isValidAlmaRefUri(validUri), true)
  assert.equal(isValidAlmaRefUri('alma://' + 'file/bad space'), false)
  assert.equal(isValidAlmaRefUri('alma://' + 'file/bad(paren)'), false)
  assert.equal(isValidAlmaRefUri('https://' + 'example.invalid/a'), false)

  assert.equal(formatAlmaRefLink({ uri: validUri, kind: 'file', id: 'src/app.ts', label: 'app.ts' }), `@[app.ts](${validUri})`)
  // Must never guess a URI from id when uri is missing or invalid
  assert.equal(formatAlmaRefLink({ kind: 'file', id: 'src/app.ts', label: 'app.ts' }), '')
  assert.equal(formatAlmaRefLink({ uri: 'alma://' + 'file/bad(paren)', label: 'bad' }), '')
})

test('composer-ui validates 4 MiB clipboard images and strictly trusts only absolute File.path', () => {
  assert.equal(validateClipboardImage({ type: 'image/png', size: 1024 }).ok, true)
  assert.equal(validateClipboardImage({ type: 'application/pdf', size: 1024 }).ok, false)
  assert.equal(validateClipboardImage({ type: 'image/png', size: 5 * 1024 * 1024 }).ok, false)

  // Real absolute File.path (POSIX and Windows drive letter) is accepted
  assert.equal(isTrustedAbsolutePath('/Users/demo/a.txt'), true)
  assert.equal(isTrustedAbsolutePath('C:\\Users\\demo\\a.txt'), true)
  assert.deepEqual(extractDroppedPaths({ files: [{ name: 'a.txt', path: '/Users/demo/a.txt' }, { name: 'b.txt', path: 'C:\\demo\\b.txt' }] }), ['/Users/demo/a.txt', 'C:\\demo\\b.txt'])

  // Relative, UNC, control-char, or empty File.path must be rejected
  for (const badPath of ['src/a.txt', './a.txt', '../a.txt', '//host/share/a.txt', '/tmp/bad\u0000.txt', '/tmp/bad\n.txt', '', '   ']) {
    assert.equal(isTrustedAbsolutePath(badPath), false)
    assert.deepEqual(extractDroppedPaths({ files: [{ name: 'a.txt', path: badPath }] }), [])
  }

  // Same-basename dual paths in text/uri-list must NEVER be inferred
  const dir1Uri = ['file:', '', '', 'dir1', 'a.txt'].join('/')
  const dir2Uri = ['file:', '', '', 'dir2', 'a.txt'].join('/')
  assert.deepEqual(extractDroppedPaths({
    files: [{ name: 'a.txt' }],
    getData: type => (type === 'text/uri-list' ? [dir1Uri, dir2Uri].join('\n') : '')
  }), [])

  // Forged text/uri-list (with or without matching File names) must NEVER be trusted
  assert.deepEqual(extractDroppedPaths({
    files: [{ name: 'a.txt' }],
    getData: type => (type === 'text/uri-list' ? dir1Uri : '')
  }), [])
  assert.deepEqual(extractDroppedPaths({
    files: [],
    getData: type => (type === 'text/uri-list' ? dir1Uri : '')
  }), [])
})

test('composer-ui captures draft context before delayed FileReader and recovers @ ref availability', async () => {
  const listeners = new Map()
  let focused = 0
  const draft = {
    value: '',
    selectionStart: 0,
    disabled: false,
    addEventListener(type, fn) { listeners.set(type, fn) },
    focus() { focused += 1 },
    setSelectionRange() {},
    setAttribute() {},
    removeAttribute() {}
  }
  const menuEl = {
    hidden: true,
    replaceChildren() {},
    querySelector() { return null }
  }
  const composerBox = {
    classList: { add() {}, remove() {} },
    contains() { return false },
    addEventListener() {}
  }
  let currentContext = { draftKey: 'thread:a', selectionVersion: 1 }
  const events = []
  let stagedCalls = 0
  let feedbackCalls = 0

  const origFileReader = globalThis.FileReader
  let finishRead = null
  globalThis.FileReader = class MockFileReader {
    readAsDataURL() {
      this.result = 'data:image/png;base64,AAAA'
      finishRead = () => { this.onload?.() }
    }
  }

  let refCalls = 0
  let refMode = 'error'
  try {
    const ui = createComposerUI({
      draft,
      composerBox,
      menuEl,
      make: (tag, text) => ({ tag, text, append() {} }),
      button: (text) => ({ text, setAttribute() {}, append() {} }),
      call: async (name) => {
        if (name === 'alma.refs.search') {
          refCalls += 1
          if (refMode === 'error') throw new Error('temporary network error')
          if (refMode === 'unavailable') return { available: false, items: [] }
          return { available: true, items: [{ uri: 'alma://file/src/a.ts', kind: 'file', id: 'src/a.ts', label: 'a.ts' }] }
        }
        return {}
      },
      getWorkspaceId: () => 'w1',
      getDraftKey: () => currentContext.draftKey,
      getSelectionVersion: () => currentContext.selectionVersion,
      onBeginAttachmentWork: ctx => events.push(['begin', ctx.draftKey, ctx.selectionVersion]),
      onEndAttachmentWork: ctx => events.push(['end', ctx.draftKey, ctx.selectionVersion]),
      onAttachPaths: async () => {},
      onStageImage: async () => { stagedCalls += 1; return true },
      onOpenAttachFallback: () => {},
      onDraftChanged: () => {},
      showFeedback: () => { feedbackCalls += 1 }
    })

    // Trigger paste with an image while on thread:a (v1)
    let prevented = false
    const pasteHandler = listeners.get('paste')
    pasteHandler({
      clipboardData: {
        files: [{ name: 'clip.png', type: 'image/png', size: 16 }]
      },
      preventDefault() { prevented = true }
    })
    assert.equal(prevented, true)
    assert.deepEqual(events, [['begin', 'thread:a', 1]])
    assert.equal(typeof finishRead, 'function')

    // Switch session BEFORE FileReader completes
    currentContext = { draftKey: 'thread:b', selectionVersion: 2 }
    finishRead()
    await new Promise(resolve => setTimeout(resolve, 10))

    assert.deepEqual(events, [['begin', 'thread:a', 1], ['end', 'thread:a', 1]])
    assert.equal(stagedCalls, 0)
    assert.equal(feedbackCalls, 0)
    assert.equal(focused, 0)

    // Transient @ ref error must NOT permanently disable lookup, and resetAvailability clears unavailable backoff
    const inputHandler = listeners.get('input')
    draft.value = '@app'
    draft.selectionStart = 4
    inputHandler()
    await new Promise(resolve => setTimeout(resolve, 220))
    assert.equal(refCalls, 1)

    refMode = 'unavailable'
    draft.value = '@app2'
    draft.selectionStart = 5
    inputHandler()
    await new Promise(resolve => setTimeout(resolve, 220))
    assert.equal(refCalls, 2)

    // During backoff, @ search is suppressed
    draft.value = '@app3'
    draft.selectionStart = 5
    inputHandler()
    await new Promise(resolve => setTimeout(resolve, 220))
    assert.equal(refCalls, 2)

    // After reconnect resetAvailability(), @ search works again
    ui.resetAvailability()
    refMode = 'ok'
    draft.value = '@app4'
    draft.selectionStart = 5
    inputHandler()
    await new Promise(resolve => setTimeout(resolve, 220))
    assert.equal(refCalls, 3)
    assert.equal(menuEl.hidden, false)
    ui.closeMenu()
  } finally {
    globalThis.FileReader = origFileReader
  }
})

test('review-ui parseFileReference handles line numbers and line ranges', () => {
  assert.deepEqual(parseFileReference('src/worker.ts:42').map(({ path, line, endLine }) => ({ path, line, endLine })), [
    { path: 'src/worker.ts', line: 42, endLine: undefined }
  ])
  assert.deepEqual(parseFileReference('src/worker.ts:42-58').map(({ path, line, endLine }) => ({ path, line, endLine })), [
    { path: 'src/worker.ts', line: 42, endLine: 58 }
  ])
  assert.deepEqual(parseFileReference('src/worker.ts:42:5').map(({ path, line, endLine }) => ({ path, line, endLine })), [
    { path: 'src/worker.ts', line: 42, endLine: undefined }
  ])
  assert.deepEqual(parseFileReference('src/worker.ts#L10-L25').map(({ path, line, endLine }) => ({ path, line, endLine })), [
    { path: 'src/worker.ts', line: 10, endLine: 25 }
  ])
  assert.deepEqual(parseFileReference('src/worker.ts(12,4)').map(({ path, line, endLine }) => ({ path, line, endLine })), [
    { path: 'src/worker.ts', line: 12, endLine: undefined }
  ])
  assert.deepEqual(parseFileReference('plain text without paths'), [])
})

test('composer-ui drop of non-image without trusted File.path opens manual fallback without reading disk', async () => {
  const boxListeners = new Map()
  const draft = {
    value: '',
    selectionStart: 0,
    disabled: false,
    addEventListener() {},
    focus() {},
    setSelectionRange() {},
    setAttribute() {},
    removeAttribute() {}
  }
  const menuEl = { hidden: true, replaceChildren() {}, querySelector() { return null } }
  const composerBox = {
    classList: { add() {}, remove() {} },
    contains() { return false },
    addEventListener(type, fn) { boxListeners.set(type, fn) }
  }
  let attachPathCalls = 0
  let stageCalls = 0
  let fallbackCalls = 0
  createComposerUI({
    draft,
    composerBox,
    menuEl,
    make: () => ({}),
    button: () => ({}),
    call: async () => ({}),
    getWorkspaceId: () => 'w1',
    getDraftKey: () => 'thread:a',
    getSelectionVersion: () => 1,
    showFeedback() {},
    onAttachPaths: async () => { attachPathCalls += 1 },
    onStageImage: async () => { stageCalls += 1; return true },
    onOpenAttachFallback() { fallbackCalls += 1 },
    onDraftChanged() {}
  })

  const dropHandler = boxListeners.get('drop')
  const dir1Uri = ['file:', '', '', 'dir1', 'a.txt'].join('/')
  const dir2Uri = ['file:', '', '', 'dir2', 'a.txt'].join('/')
  dropHandler({
    dataTransfer: {
      files: [{ name: 'a.txt', type: 'text/plain', size: 10 }],
      getData: type => (type === 'text/uri-list' ? [dir1Uri, dir2Uri].join('\n') : '')
    },
    preventDefault() {}
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(attachPathCalls, 0)
  assert.equal(stageCalls, 0)
  assert.equal(fallbackCalls, 1)
})

test('build-local.mjs keeps top-level icon by default and strips top-level + contribution icons for ineligible 64x64 --alma-icon', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const tmpDir = mkdtempSync(join(tmpdir(), 'orca-alma-icon-test-'))
  const outDefault = '.local/_test-icon-default'
  const outIneligible = '.local/_test-icon-64'
  const outDefaultAbs = join(repoRoot, outDefault)
  const outIneligibleAbs = join(repoRoot, outIneligible)
  try {
    // Build minimal valid 64x64 PNG (signature + IHDR + IEND = 45 bytes) for size eligibility check
    const png64 = Buffer.alloc(45)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png64, 0)
    png64.writeUInt32BE(13, 8)
    png64.write('IHDR', 12, 'ascii')
    png64.writeUInt32BE(64, 16)
    png64.writeUInt32BE(64, 20)
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]).copy(png64, 33)
    const icon64Path = join(tmpDir, 'icon-64.png')
    writeFileSync(icon64Path, png64)

    execFileSync(process.execPath, [join(repoRoot, 'scripts/build-local.mjs'), '--without-mcp', '--out', outDefault], { cwd: repoRoot })
    const defaultManifest = JSON.parse(readFileSync(join(outDefaultAbs, 'orca-plugin.json'), 'utf8'))
    assert.equal(defaultManifest.icon, 'src/alma-brand.png')
    assert.equal(defaultManifest.contributes.newFiles[0].icon, 'src/alma-brand.png')
    assert.equal(defaultManifest.contributes.customEditors[0].icon, 'src/alma-brand.png')
    assert.equal(defaultManifest.contributes.panels[0].icon, 'bot')
    assert.equal(defaultManifest.contributes.statusBarItems[0].icon, 'bot')

    execFileSync(process.execPath, [join(repoRoot, 'scripts/build-local.mjs'), '--without-mcp', '--alma-icon', icon64Path, '--out', outIneligible], { cwd: repoRoot })
    const strippedManifest = JSON.parse(readFileSync(join(outIneligibleAbs, 'orca-plugin.json'), 'utf8'))
    assert.equal('icon' in strippedManifest, false)
    assert.equal('icon' in strippedManifest.contributes.newFiles[0], false)
    assert.equal('icon' in strippedManifest.contributes.customEditors[0], false)
    assert.equal(strippedManifest.contributes.panels[0].icon, 'bot')
    assert.equal(strippedManifest.contributes.statusBarItems[0].icon, 'bot')
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
    rmSync(outDefaultAbs, { recursive: true, force: true })
    rmSync(outIneligibleAbs, { recursive: true, force: true })
  }
})

test('manifest carries unofficial disclaimer and original icon distinct from removed upstream asset', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'plugin/orca-plugin.json'), 'utf8'))
  assert.equal(manifest.icon, 'src/alma-brand.png')
  assert.equal(manifest.contributes.newFiles[0].icon, 'src/alma-brand.png')
  assert.equal(manifest.contributes.customEditors[0].icon, 'src/alma-brand.png')
  assert.equal(manifest.contributes.panels[0].icon, 'bot')
  assert.equal(manifest.contributes.statusBarItems[0].icon, 'bot')
  assert.match(manifest.description, /^Unofficial community plugin for Alma in Orca\. Not affiliated with or endorsed by Alma or yetone\./)

  const png = readFileSync(join(repoRoot, 'plugin/src/alma-brand.png'))
  assert.ok(png.length >= 45 && png.length <= 256 * 1024, 'icon PNG must be <= 256 KiB')
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  assert.equal(png.toString('ascii', png.length - 8, png.length - 4), 'IEND')
  assert.equal(png.readUInt32BE(16), 512)
  assert.equal(png.readUInt32BE(20), 512)

  const sha256 = createHash('sha256').update(png).digest('hex')
  assert.notEqual(sha256, '153b2379e92cf9e6f1158b5baf7d22102b100028e7e04c4ca79dd009a3e1dc00')
  const gitBlobSha1 = createHash('sha1').update(`blob ${png.length}\0`).update(png).digest('hex')
  assert.notEqual(gitBlobSha1, '82f5d87cb7b00f7285dc6104940ecf68b490c067')
})
