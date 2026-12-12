import type { Preferences } from './interaction'
import type { WeatherCityCandidate } from './native'

const MAX_CITIES = 12

export function cityLabel(city: string, locations: Preferences['weatherLocations']) {
  return city ? locations[city]?.name ?? city : '自动定位'
}

function cityKey(city: string) {
  return city.normalize('NFKC').toLowerCase()
}

export function normalizeWeatherCities(value: Partial<Preferences>) {
  const weatherLocations: Preferences['weatherLocations'] = {}
  const locations = value.weatherLocations ?? {}
  const requested = typeof value.weatherCity === 'string' ? value.weatherCity.trim().slice(0, 80) : ''
  const saved = Array.isArray(value.weatherCities) ? value.weatherCities : []
  const weatherCities = ['']
  const byKey = new Map([['', '']])
  for (const entry of [...saved, requested]) {
    if (typeof entry !== 'string') continue
    const city = entry.trim().slice(0, 80)
    const key = cityKey(city)
    if (byKey.has(key)) continue
    const location = Object.hasOwn(locations, city) ? locations[city] : undefined
    if (city.startsWith('open-meteo:') && !validLocation(location, city)) continue
    if (weatherCities.length >= MAX_CITIES) {
      if (city !== requested) continue
      const removed = weatherCities.pop()!
      byKey.delete(cityKey(removed))
      delete weatherLocations[removed]
    }
    if (location && validLocation(location, city)) weatherLocations[city] = location
    weatherCities.push(city)
    byKey.set(key, city)
  }
  return { weatherCities, weatherLocations, weatherCity: byKey.get(cityKey(requested)) ?? '' }
}

function validLocation(location: WeatherCityCandidate | undefined, key: string) {
  return location && Number.isSafeInteger(location.id) && location.id > 0 &&
    key === `open-meteo:${location.id}` &&
    typeof location.name === 'string' && !!location.name.trim() && typeof location.region === 'string' &&
    Number.isFinite(location.latitude) && Math.abs(location.latitude) <= 90 &&
    Number.isFinite(location.longitude) && Math.abs(location.longitude) <= 180
}

export type CityAction =
  | { type: 'pick'; location: WeatherCityCandidate }
  | { type: 'select' | 'remove'; city: string }

export function changeWeatherCity(prefs: Preferences, action: CityAction): Preferences {
  if (action.type === 'pick') {
    const { location } = action
    const key = `open-meteo:${location.id}`
    const saved = prefs.weatherCities
    const legacyIndex = saved.findIndex(city => !prefs.weatherLocations[city] && cityKey(city) === cityKey(location.name))
    if (!saved.includes(key) && legacyIndex < 0 && saved.length >= MAX_CITIES) {
      throw new Error('已达城市数量上限，请先移除一座城市。')
    }
    const updated = saved.filter((_, index) => index !== legacyIndex)
    const weatherCities = updated.includes(key) ? updated : [...updated, key]
    return { ...prefs, weatherCities, weatherCity: key, weatherLocations: { ...prefs.weatherLocations, [key]: location } }
  }
  if (!prefs.weatherCities.includes(action.city)) return prefs
  if (action.type === 'select') return { ...prefs, weatherCity: action.city }
  if (!action.city) return prefs
  const weatherCities = prefs.weatherCities.filter(city => city !== action.city)
  const weatherLocations = { ...prefs.weatherLocations }
  delete weatherLocations[action.city]
  const weatherCity = prefs.weatherCity === action.city ? weatherCities[1] ?? '' : prefs.weatherCity
  return { ...prefs, weatherCities, weatherCity, weatherLocations }
}

// Only the latest input/search may update visible results or errors.
export function latestRequest() {
  let version = 0
  function invalidate() { version += 1 }
  return {
    invalidate,
    begin() {
      invalidate()
      const started = version
      return () => started === version
    },
  }
}
