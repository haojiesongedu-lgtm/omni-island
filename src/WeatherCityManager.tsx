import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Icon } from './icons'
import type { Preferences } from './interaction'
import { useI18n } from './locale'
import { message, native } from './native'
import type { WeatherCityCandidate } from './native'
import { cityLabel, latestRequest } from './weatherCities'
import type { CityAction } from './weatherCities'

export function WeatherCityManager({ prefs, onChange, onClose }: {
  prefs: Preferences
  onChange: (action: CityAction) => void
  onClose?: () => void
}) {
  const { t } = useI18n()
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<WeatherCityCandidate[]>([])
  const [state, setState] = useState<'idle' | 'searching' | 'done' | 'error'>('idle')
  const [error, setError] = useState('')
  const [requests] = useState(latestRequest)
  useEffect(() => () => requests.invalidate(), [requests])

  async function runSearch(event: FormEvent) {
    event.preventDefault()
    const query = search.trim()
    if (!query || !native) return
    const current = requests.begin()
    setState('searching')
    setResults([])
    setError('')
    try {
      const candidates = await invoke<WeatherCityCandidate[]>('weather_search_city', { query })
      if (!current()) return
      setResults([...new Map(candidates.map(candidate => [candidate.id, candidate])).values()])
      setState('done')
    } catch (err) {
      if (!current()) return
      setError(message(err))
      setState('error')
    }
  }

  function update(action: CityAction) {
    try {
      onChange(action)
      setError('')
      if (action.type === 'remove') return
      requests.invalidate()
      setSearch('')
      setResults([])
      setState('idle')
      onClose?.()
    } catch (err) {
      setError(message(err))
    }
  }

  return <div className="weather-city-mgr" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && onClose) {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }}>
    <div className="weather-mgr-head">
      <strong>{t('weather.city.manage')}</strong>
      {onClose && <button className="icon-btn" onClick={onClose} title={t('weather.city.back')} aria-label={t('weather.city.back')}><Icon name="close" size={14} /></button>}
    </div>
    <form className="weather-search-row" onSubmit={event => void runSearch(event)}>
      <input className="island-input" aria-label={t('weather.city.searchLabel')} placeholder={t('weather.city.searchPlaceholder')}
        value={search} onChange={event => {
          requests.invalidate()
          setSearch(event.target.value)
          setResults([])
          setState('idle')
          setError('')
        }} autoFocus={Boolean(onClose)} />
      <button className="pill-btn small primary" disabled={!search.trim() || state === 'searching'}>
        {state === 'searching' ? t('weather.city.searching') : state === 'error' ? t('weather.city.retry') : t('weather.city.search')}
      </button>
    </form>
    {(error || (state === 'done' && results.length === 0)) &&
      <small className="city-search-message" role="status">{error || t('weather.city.noMatch')}</small>}
    {results.length > 0 && <div className="city-chips">
      {results.map(location => <button className="city-pill result" key={location.id}
        onClick={() => update({ type: 'pick', location })}>
        <span>+ {location.name}</span><small>{location.region}</small>
      </button>)}
    </div>}
    <div className="city-chips">
      {prefs.weatherCities.map(city => {
        const label = city ? cityLabel(city, prefs.weatherLocations) : t('weather.city.auto')
        const selected = city === prefs.weatherCity
        const region = prefs.weatherLocations[city]?.region
        return <div className={`city-pill ${selected ? 'active' : ''}`} key={city || '__auto__'}>
          <button title={region} aria-pressed={selected}
            onClick={() => update({ type: 'select', city })}>{label}{region ? ` · ${region}` : ''}</button>
          {city && <button className="city-del" aria-label={t('weather.city.remove', { name: label })}
            onClick={() => update({ type: 'remove', city })}>×</button>}
        </div>
      })}
    </div>
  </div>
}
