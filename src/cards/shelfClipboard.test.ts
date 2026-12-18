import { describe, expect, it } from 'vitest'

// The cards read `window` through ../native at module scope; the node test environment has none.
const scope = globalThis as unknown as { window?: unknown; navigator?: unknown }
scope.window ??= {}
scope.navigator ??= { language: 'zh-CN' }

const {
  dragPaths,
  OPEN_LIMIT,
  openTargets,
  orderPinned: orderShelfPaths,
  pruneSelection,
  rangeSelection,
  toggleSelection,
} = await import('./ShelfCard')
const {
  pasteOnce,
  categoryOf,
  clipboardNotices,
  filterEntries,
  imageLabel,
  orderPinned: orderClipEntries,
} = await import('./ClipboardCard')
type ClipEntryView = import('./ClipboardCard').ClipEntryView
type ClipboardView = import('./ClipboardCard').ClipboardView

const clipEntry = (over: Partial<ClipEntryView> = {}): ClipEntryView => ({
  id: 1,
  text: '',
  copiedAt: 0,
  pinned: false,
  kind: 'text',
  image: null,
  ...over,
})

const clipView = (over: Partial<ClipboardView> = {}): ClipboardView => ({
  active: true,
  entries: [],
  error: null,
  blocked: 0,
  dropped: 0,
  imageSkipped: 0,
  imageSupport: true,
  ...over,
})

describe('file shelf selection and pinning', () => {
  const paths = ['/tmp/a.txt', '/tmp/b.txt', '/tmp/c.txt', '/tmp/d.txt']

  it('toggles single paths and prunes paths that left the shelf', () => {
    expect(toggleSelection([], '/tmp/a.txt')).toEqual(['/tmp/a.txt'])
    expect(toggleSelection(['/tmp/a.txt', '/tmp/b.txt'], '/tmp/a.txt')).toEqual(['/tmp/b.txt'])
    expect(pruneSelection(['/tmp/a.txt', '/tmp/gone.txt'], paths)).toEqual(['/tmp/a.txt'])
  })

  it('selects an inclusive range in either direction and falls back without an anchor', () => {
    expect(rangeSelection(paths, '/tmp/a.txt', '/tmp/c.txt')).toEqual(['/tmp/a.txt', '/tmp/b.txt', '/tmp/c.txt'])
    expect(rangeSelection(paths, '/tmp/d.txt', '/tmp/b.txt')).toEqual(['/tmp/b.txt', '/tmp/c.txt', '/tmp/d.txt'])
    expect(rangeSelection(paths, null, '/tmp/c.txt')).toEqual(['/tmp/c.txt'])
    expect(rangeSelection(paths, '/tmp/missing.txt', '/tmp/c.txt')).toEqual(['/tmp/c.txt'])
  })

  it('floats pinned paths to the top while keeping stage order inside each group', () => {
    expect(orderShelfPaths(paths, new Set(['/tmp/c.txt', '/tmp/a.txt'])))
      .toEqual(['/tmp/a.txt', '/tmp/c.txt', '/tmp/b.txt', '/tmp/d.txt'])
    expect(orderShelfPaths(paths, new Set())).toEqual(paths)
  })

  it('opens at most OPEN_LIMIT files and reports how many were left out', () => {
    const many = Array.from({ length: OPEN_LIMIT + 3 }, (_, index) => `/tmp/${index}.txt`)
    const { opened, skipped } = openTargets(many)
    expect(opened).toHaveLength(OPEN_LIMIT)
    expect(skipped).toBe(3)
    expect(openTargets([])).toEqual({ opened: [], skipped: 0 })
  })
})

describe('clipboard pinning, search, and image degradation', () => {
  const entries = [
    clipEntry({ id: 1, text: 'Hello World' }),
    clipEntry({ id: 2, text: 'release notes', pinned: true }),
    clipEntry({ id: 3, text: 'tail -f log', pinned: true }),
  ]

  it('keeps pinned entries on top in their original order', () => {
    expect(orderClipEntries(entries).map(entry => entry.id)).toEqual([2, 3, 1])
    expect(orderClipEntries([...entries].reverse()).map(entry => entry.id)).toEqual([3, 2, 1])
  })

  it('filters case-insensitively and matches image labels', () => {
    expect(filterEntries(entries, 'hello').map(entry => entry.id)).toEqual([1])
    expect(filterEntries(entries, 'NOTES').map(entry => entry.id)).toEqual([2])
    expect(filterEntries(entries, '  ')).toHaveLength(3)
    expect(filterEntries(entries, 'nothing here')).toEqual([])
    const image = clipEntry({
      id: 4,
      kind: 'image',
      image: { width: 1024, height: 768, thumbnail: 'data:image/png;base64,AAAA' },
    })
    expect(imageLabel(image)).toBe('图片 1024×768')
    expect(filterEntries([image], '图片')).toHaveLength(1)
    expect(filterEntries([image], '1024')).toHaveLength(1)
  })

  it('reports sensitive, dropped, and unsupported-image states as visible notices', () => {
    expect(clipboardNotices(clipView())).toEqual([])
    expect(clipboardNotices(clipView({ blocked: 2 }))).toEqual(['已拦截 2 条敏感内容，未保存'])
    expect(clipboardNotices(clipView({ dropped: 1 }))).toEqual(['记录已满且全部固定，未记录 1 条'])
    expect(clipboardNotices(clipView({ imageSkipped: 3 }))).toEqual(['有 3 张图片超出限制，未记录'])
    expect(clipboardNotices(clipView({ imageSupport: false, blocked: 1 }))).toEqual([
      '当前构建不支持记录剪贴板图片，仅记录文本',
      '已拦截 1 条敏感内容，未保存',
    ])
  })
})

describe('explicit transfers', () => {
  it('drags exactly the selected group or just the unselected file', () => {
    const group = ['/a b', '/c']
    expect(dragPaths('/a b', group)).toEqual(group)
    expect(dragPaths('/other', group)).toEqual(['/other'])
  })

  it('classifies paths and URLs without launching handlers or examining files', () => {
    for (const text of ['/demo/1', 'C:/test', 'file:///demo']) expect(categoryOf(clipEntry({ text }))).toBe('path')
    expect(categoryOf(clipEntry({ text: 'https://example.invalid/' }))).toBe('link')
    expect(categoryOf(clipEntry({ text: 'https://example.invalid/ extra' }))).toBe('text')
    expect(categoryOf(clipEntry({ kind: 'image', image: { width: 1, height: 1, thumbnail: '' } }))).toBe('image')
  })

  it('searches notes without changing clipboard contents', () => {
    const item = clipEntry({ text: 'original', note: 'Demo' })
    expect(filterEntries([item], 'demo')).toEqual([item])
    expect(item.text).toBe('original')
  })
})

it('never commits a cancelled, composing, unsupported or stale paste', async () => {
  for (const scenario of ['cancelled', 'composing', 'unsupported', 'stale', 'changed', 'ok']) {
    const calls: string[] = []
    let current = scenario !== 'composing'
    const invoke = async <T,>(command: string, args?: unknown): Promise<T> => {
      calls.push(command)
      if (command === 'paste_begin') return 12 as T
      if (command === 'clipboard_prepare') {
        expect(args).toEqual({ ticket: 12, id: 42 })
        if (scenario === 'cancelled') current = false
        if (scenario === 'stale') throw new Error('stale')
        return (scenario !== 'unsupported') as T
      }
      return (scenario === 'ok') as T
    }
    const result = pasteOnce(42, () => current, invoke)
    if (scenario === 'stale') await expect(result).rejects.toThrow('stale')
    else expect(await result).toBe(scenario === 'ok' ? 'transfer.sent' : scenario === 'unsupported'
      ? 'transfer.fallback' : scenario === 'changed' ? 'transfer.changed' : undefined)
    expect(calls.filter(c => c === 'paste_finish')).toHaveLength(['ok', 'changed'].includes(scenario) ? 1 : 0)
    expect(calls.at(-1)).toBe('paste_cancel')
  }
})
