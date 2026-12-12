import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { WeatherCityManager } from '../WeatherCityManager'
import type { Preferences } from '../interaction'
import { latestRequest } from '../weatherCities'
import type { CityAction } from '../weatherCities'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { message, native } from '../native'
import type { WeatherCityCandidate, WeatherSnapshot } from '../native'

export function formatTemp(tempC: number, unit: 'C' | 'F') {
  const val = unit === 'F' ? tempC * 9 / 5 + 32 : tempC
  return `${Math.round(val)}°`
}

function formatDayLabel(iso: string, idx: number) {
  if (idx === 0) return '今天'
  if (idx === 1) return '明天'
  const [, m, d] = iso.split('-')
  return `${Number(m)}/${Number(d)}`
}

export function useWeather(city: string, location: WeatherCityCandidate | undefined, enabled: boolean) {
  const { id, name, region, latitude, longitude } = location ?? {}
  const [snapshot, setSnapshot] = useState<{ city: string; data: WeatherSnapshot }>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [requests] = useState(latestRequest)

  const refresh = useCallback(async () => {
    if (!native || !enabled) return
    const current = requests.begin()
    setLoading(true)
    setError('')
    try {
      const pinned = id === undefined ? undefined : { id, name, region, latitude, longitude }
      const data = await invoke<WeatherSnapshot>('weather_fetch', { city: city.trim() || null, location: pinned })
      if (current()) setSnapshot({ city, data })
    } catch (err) {
      if (current()) setError(message(err))
    } finally {
      if (current()) setLoading(false)
    }
  }, [city, enabled, id, name, region, latitude, longitude, requests])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), 20 * 60 * 1000)
    return () => {
      requests.invalidate()
      window.clearInterval(timer)
    }
  }, [enabled, refresh, requests])

  const data = snapshot?.city === city ? snapshot.data : null
  return { data, loading, error, refresh }
}

export function WeatherCard({
  weather,
  prefs,
  cityPicker,
  onPickerChange,
  onCityChange,
}: {
  weather: ReturnType<typeof useWeather>
  prefs: Preferences
  cityPicker: boolean
  onPickerChange: (active: boolean) => void
  onCityChange: (action: CityAction) => void
}) {
  const { t } = useI18n()
  const { data, loading, error, refresh } = weather
  const { weatherUnit: unit } = prefs
  const [subTab, setSubTab] = useState<'hourly' | 'daily' | 'details'>('hourly')

  if (cityPicker) {
    return <WeatherCityManager prefs={prefs} onChange={onCityChange} onClose={() => onPickerChange(false)} />
  }

  if (!data) {
    return <div className="module-empty">
      <Icon name="weather" size={26} />
      <div>
        <strong>{loading ? t('weather.empty.loading') : t('weather.empty.unavailable')}</strong>
        <p>{error || t('weather.empty.hint')}</p>
      </div>
      <div className="module-empty-actions">
        <button className="pill-btn small primary" disabled={loading} onClick={() => void refresh()}>
          {loading ? t('weather.empty.refreshing') : t('weather.empty.refresh')}
        </button>
        <button className="pill-btn small" data-weather-picker-trigger onClick={() => onPickerChange(true)}>{t('weather.empty.addCity')}</button>
      </div>
    </div>
  }

  // Build SVG polyline for hourly temp chart
  const temps = data.hourly.map(s => (unit === 'F' ? s.tempC * 9 / 5 + 32 : s.tempC))
  const minT = Math.min(...temps)
  const maxT = Math.max(...temps)
  const spanT = Math.max(2, maxT - minT)
  const count = Math.max(1, data.hourly.length)
  const svgW = 312
  const svgH = 62
  const pts = data.hourly.map((slot, idx) => {
    const val = unit === 'F' ? slot.tempC * 9 / 5 + 32 : slot.tempC
    const x = count === 1 ? svgW / 2 : 16 + (idx / (count - 1)) * (svgW - 32)
    const y = 44 - ((val - minT) / spanT) * 24
    return { x, y, slot }
  })
  const polyline = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return <div className="weather-pro">
    {/* Left Column: Current Condition & Metrics */}
    <div className="weather-left">
      <div className="weather-left-head">
        <button className="city-switch-btn" data-weather-picker-trigger onClick={() => onPickerChange(true)} title={t('weather.card.switchCity')} aria-label={t('weather.card.switchCity')}>
          <span>{data.city}</span>
          <Icon name="down" size={12} />
        </button>
        <button className="icon-btn" title={t('weather.card.refresh')} aria-label={t('weather.card.refresh')} onClick={() => void refresh()}>
          <Icon name="refresh" size={13} />
        </button>
      </div>

      <div className="weather-hero-row">
        <span className="weather-big-temp">{formatTemp(data.tempC, unit)}</span>
        <div className="weather-hero-cond">
          <strong>{data.condition}</strong>
          <span>{formatTemp(data.lowC, unit)} ~ {formatTemp(data.highC, unit)}</span>
        </div>
      </div>

      <p className="weather-precip-note" role={error ? "status" : undefined}>{error || data.precipHint}</p>

      <div className="weather-metrics-4">
        <div><small>{t('weather.metric.feelsLike')}</small><strong>{formatTemp(data.feelsLikeC, unit)}</strong></div>
        <div><small>{t('weather.metric.humidity')}</small><strong>{data.humidity}%</strong></div>
        <div><small>{t('weather.metric.wind')}</small><strong>{data.windDir} {Math.round(data.windKmh)}</strong></div>
        <div><small>{t('weather.metric.air')}</small><strong>{data.aqi !== null ? `${data.aqi}` : '–'}</strong></div>
      </div>
    </div>

    {/* Right Column: Hourly Curve / Daily Forecast / Details */}
    <div className="weather-right">
      <div className="weather-right-head">
        <span className="weather-date-label">{t('weather.forecast.label')}</span>
        <div className="seg-tabs">
          <button className={subTab === 'hourly' ? 'active' : ''} onClick={() => setSubTab('hourly')}>{t('weather.forecast.hourly')}</button>
          <button className={subTab === 'daily' ? 'active' : ''} onClick={() => setSubTab('daily')}>{t('weather.forecast.daily')}</button>
          <button className={subTab === 'details' ? 'active' : ''} onClick={() => setSubTab('details')}>{t('weather.forecast.details')}</button>
        </div>
      </div>

      {subTab === 'hourly' && <div className="hourly-chart-wrap">
        <svg className="hourly-svg" viewBox={`0 0 ${svgW} ${svgH}`} preserveAspectRatio="none">
          {pts.length > 1 && <polyline fill="none" stroke="var(--text)" strokeWidth="1.8" points={polyline} />}
          {pts.map(p => <g key={p.slot.time}>
            <circle cx={p.x} cy={p.y} r="2.6" fill="var(--bg)" stroke="var(--text)" strokeWidth="1.5" />
            <text x={p.x} y={Math.max(10, p.y - 7)} textAnchor="middle" fill="var(--text)" fontSize="9.5" fontWeight="600">
              {formatTemp(p.slot.tempC, unit)}
            </text>
          </g>)}
        </svg>
        <div className="hourly-precip-row">
          {data.hourly.map(slot => <div className="hourly-col" key={slot.time}>
            <div className="precip-bar-wrap">
              <span className="precip-pct">{slot.precipProb > 0 ? `${slot.precipProb}%` : ''}</span>
              <div className="precip-bar" style={{ height: `${Math.max(2, Math.round(slot.precipProb * 0.22))}px` }} />
            </div>
            <span className="hourly-clock">{t('weather.hour.clock', { hour: slot.time.slice(0, 2) })}</span>
          </div>)}
        </div>
      </div>}

      {subTab === 'daily' && <div className="daily-list">
        {data.daily.map((d, idx) => <div className="daily-row" key={d.date}>
          <span className="daily-date">{idx === 0 ? t('weather.day.today') : idx === 1 ? t('weather.day.tomorrow') : formatDayLabel(d.date, idx)}</span>
          <Icon name={d.code <= 1 ? 'sun' : 'weather'} size={14} />
          <span className="daily-cond">{d.condition}</span>
          <strong className="daily-range">{formatTemp(d.lowC, unit)} ~ {formatTemp(d.highC, unit)}</strong>
        </div>)}
      </div>}

      {subTab === 'details' && <div className="details-grid">
        <div><small>{t('weather.details.aqi')}</small><strong>{data.aqi !== null ? `${data.aqi}` : t('weather.details.none')}</strong></div>
        <div><small>{t('weather.details.uv')}</small><strong>{data.uvIndex !== null ? data.uvIndex.toFixed(1) : '–'}</strong></div>
        <div><small>{t('weather.details.pressure')}</small><strong>{data.pressureHpa} hPa</strong></div>
        <div><small>{t('weather.details.sun')}</small><strong>{data.sunrise} · {data.sunset}</strong></div>
      </div>}
    </div>
  </div>
}

export function WeatherCompanion({ weather, unit, onOpen }: {
  weather: ReturnType<typeof useWeather>
  unit: 'C' | 'F'
  onOpen: () => void
}) {
  const { t } = useI18n()
  const { data, loading } = weather
  return <button className="companion-card" onClick={onOpen} aria-label={t('weather.companion.open')}>
    <div className="companion-head">
      <Icon name={data && data.code <= 1 ? 'sun' : 'weather'} size={17} />
      <span>{data ? data.city : loading ? t('weather.companion.locating') : t('app.card.weather')}</span>
    </div>
    <strong>{data ? formatTemp(data.tempC, unit) : '–°'}</strong>
    <small>{data ? `${data.condition} · ${formatTemp(data.lowC, unit)}~${formatTemp(data.highC, unit)}` : t('weather.companion.hint')}</small>
  </button>
}
