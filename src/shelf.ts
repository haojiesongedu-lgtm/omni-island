export const SHELF_CAPACITY = 24

export function addPaths(existing: readonly string[], incoming: readonly string[]) {
  const valid = incoming.filter(path => path.length > 0 && path.length <= 16384)
  return [...new Set([...valid, ...existing])].slice(0, SHELF_CAPACITY)
}

export function fileName(path: string) {
  // Backslash is a valid name character outside Windows paths.
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(path)
  return path.split(windows ? /[\\/]/ : '/').filter(Boolean).at(-1) ?? path
}

export const PIN_KEY = 'omni-island.shelf.pinned'
export function readPins() {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PIN_KEY) ?? '[]')
    return Array.isArray(raw) ? addPaths([], raw.filter((p): p is string => typeof p === 'string')) : []
  } catch { return [] }
}

export function stagePaths(paths: string[], incoming: string[], pins: string[]) {
  return addPaths(addPaths(paths, incoming), pins)
}
