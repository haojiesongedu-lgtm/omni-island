export interface ExtensionItem {
  id: string
  title: string
  subtitle: string
  value: string
  badge: string
}

export function extensionItems(input: unknown): ExtensionItem[] {
  const seen = new Set<string>()
  const items: ExtensionItem[] = []
  if (!Array.isArray(input)) return items
  const clean = (s: unknown) => typeof s === 'string'
    ? s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim() : ''
  for (const row of input) {
    const id = clean(row?.id)
    const title = clean(row?.title)
    if (!id || id.length > 128 || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title: title.slice(0, 128), subtitle: clean(row.subtitle).slice(0, 256),
      value: clean(row.value).slice(0, 128), badge: clean(row.badge).slice(0, 48) })
    if (items.length === 16) break
  }
  return items
}

export function hiddenIds(raw: string | null): string[] {
  try {
    const ids = JSON.parse(raw ?? '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
  } catch { return [] }
}
