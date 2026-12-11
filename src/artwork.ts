export const DEFAULT_ACCENT = '#e86f4a'

interface ColorBucket { weight: number; r: number; g: number; b: number }

export function artworkAccent(pixels: ArrayLike<number>) {
  const buckets = new Map<number, ColorBucket>()
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const r = pixels[i] ?? 0
    const g = pixels[i + 1] ?? 0
    const b = pixels[i + 2] ?? 0
    const high = Math.max(r, g, b)
    const low = Math.min(r, g, b)
    if ((pixels[i + 3] ?? 0) < 200 || high < 36 || high - low < 22) continue
    const code = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)
    const bucket = buckets.get(code) || { weight: 0, r: 0, g: 0, b: 0 }
    const weight = high - low
    bucket.r += r * weight
    bucket.g += g * weight
    bucket.b += b * weight
    bucket.weight += weight
    buckets.set(code, bucket)
  }
  const strongest = [...buckets.values()].reduce<ColorBucket | undefined>(
    (best, next) => !best || next.weight > best.weight ? next : best, undefined,
  )
  if (!strongest) return DEFAULT_ACCENT
  const channels = [strongest.r, strongest.g, strongest.b].map(value => Math.round(value / strongest.weight))
  // Add white as needed so dark or pure blue covers keep text readable on black.
  const luminance = (channels[0] ?? 0) * .2126 + (channels[1] ?? 0) * .7152 + (channels[2] ?? 0) * .0722
  const lift = luminance < 125 ? (125 - luminance) / (255 - luminance) : 0
  return `rgb(${channels.map(channel => Math.round(channel + (255 - channel) * lift)).join(' ')})`
}
