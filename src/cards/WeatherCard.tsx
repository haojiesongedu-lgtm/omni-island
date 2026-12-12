import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { WeatherCityManager } from '../WeatherCityManager'
import type { Preferences } from '../interaction'
import { cityLabel, latestRequest, summarizeHourlyTrend } from '../weatherCities'
import type { CityAction } from '../weatherCities'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { message, native } from '../native'
import type { WeatherCityCandidate, WeatherSnapshot } from '../native'
import './calendar-weather.css'

export interface WeatherAlertItem {
  source: string
  level: 'advisory' | 'watch' | 'warning' | string
  title: string
  description: string
  effectiveUntil?: string | null
}

export type WeatherSnapshotExtended = WeatherSnapshot & {
  authoritativeAlertsAvailable?: boolean
  authoritativeAlertsSource?: string | null
  authoritativeAlertsNote?: string | null
  authoritativeAlerts?: WeatherAlertItem[]
  localAdvisories?: WeatherAlertItem[]
}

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
  const [snapshot, setSnapshot] = useState<{ city: string; data: WeatherSnapshotExtended }>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [requests] = useState(latestRequest)
  const data = snapshot?.city === city ? snapshot.data : null

  const refresh = useCallback(async () => {
    if (!native || !enabled) return
    const current = requests.begin()
    setLoading(true)
    setError('')
    try {
      const pinned = id !== undefined && name !== undefined && region !== undefined &&
        latitude !== undefined && longitude !== undefined
        ? { id, name, region, latitude, longitude }
        : undefined
      const res = await invoke<WeatherSnapshotExtended>('weather_fetch', {
        city: city || undefined,
        location: pinned,
      })
      if (current()) setSnapshot({ city, data: res })
    } catch (err) {
      if (current()) setError(message(err))
    } finally {
      if (current()) setLoading(false)
    }
  }, [city, id, name, region, latitude, longitude, enabled, requests])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), 20 * 60_000)
    return () => {
      requests.invalidate()
      window.clearInterval(timer)
    }
  }, [refresh, enabled, requests])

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
  const { locale, t } = useI18n()
  const zh = locale === 'zh-CN'
  const { data, loading, error, refresh } = weather
  const { weatherUnit: unit } = prefs
  const [subTab, setSubTab] = useState<'hourly' | 'daily' | 'alerts' | 'details'>('hourly')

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

  // Build SVG polyline & subtle area for hourly temperature trend
  const temps = data.hourly.map(s => (unit === 'F' ? s.tempC * 9 / 5 + 32 : s.tempC))
  const minT = Math.min(...temps)
  const maxT = Math.max(...temps)
  const spanT = Math.max(2, maxT - minT)
  const count = Math.max(1, data.hourly.length)
  const svgW = 312
  const svgH = 58
  const pts = data.hourly.map((slot, idx) => {
    const val = unit === 'F' ? slot.tempC * 9 / 5 + 32 : slot.tempC
    const x = count === 1 ? svgW / 2 : 16 + (idx / (count - 1)) * (svgW - 32)
    const y = 42 - ((val - minT) / spanT) * 22
    return { x, y, slot }
  })
  const polyline = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const areaPath = pts.length > 1
    ? `M ${pts[0]!.x.toFixed(1)},52 L ${pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' L ')} L ${pts[pts.length - 1]!.x.toFixed(1)},52 Z`
    : ''

  const trend = summarizeHourlyTrend(data.hourly, unit, locale)
  const officialAvailable = data.authoritativeAlertsAvailable === true
  const officialAlerts = data.authoritativeAlerts ?? []
  const localAdvisories = data.localAdvisories ?? []
  const hasSevere = officialAlerts.some(a => a.level === 'warning') || localAdvisories.some(a => a.level === 'warning')
  const totalAlertCount = officialAlerts.length + localAdvisories.length

  return <div className="weather-pro">
    {/* Left Column: Current Condition, Quick Multi-City Strip & Metrics */}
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

      {prefs.weatherCities.length > 1 && <div className="weather-quick-cities" role="group" aria-label={zh ? '快速切换城市' : 'Quick city switch'}>
        {prefs.weatherCities.map(city => {
          const label = cityLabel(city, prefs.weatherLocations, t('weather.city.auto'))
          const active = city === prefs.weatherCity
          return <button key={city || '__auto__'} className={`weather-quick-pill ${active ? 'active' : ''}`}
            aria-pressed={active} onClick={() => onCityChange({ type: 'select', city })}>{label}</button>
        })}
      </div>}

      <div className="weather-hero-row">
        <span className="weather-big-temp">{formatTemp(data.tempC, unit)}</span>
        <div className="weather-hero-cond">
          <strong>{data.condition}</strong>
          <span>{formatTemp(data.lowC, unit)} ~ {formatTemp(data.highC, unit)}</span>
        </div>
      </div>

      <p className="weather-precip-note" role={error ? 'status' : undefined}>{error || data.precipHint}</p>

      <div className="weather-metrics-4">
        <div><small>{t('weather.metric.feelsLike')}</small><strong>{formatTemp(data.feelsLikeC, unit)}</strong></div>
        <div><small>{t('weather.metric.humidity')}</small><strong>{data.humidity}%</strong></div>
        <div><small>{t('weather.metric.wind')}</small><strong>{data.windDir} {Math.round(data.windKmh)}</strong></div>
        <div><small>{t('weather.metric.air')}</small><strong>{data.aqi !== null ? `${data.aqi}` : '–'}</strong></div>
      </div>
    </div>

    {/* Right Column: Hourly Trend / Daily / Alerts / Details */}
    <div className="weather-right">
      <div className="weather-right-head">
        <span className="weather-date-label">{t('weather.forecast.label')}</span>
        <div className="seg-tabs">
          <button className={subTab === 'hourly' ? 'active' : ''} onClick={() => setSubTab('hourly')}>{t('weather.forecast.hourly')}</button>
          <button className={subTab === 'daily' ? 'active' : ''} onClick={() => setSubTab('daily')}>{t('weather.forecast.daily')}</button>
          <button className={subTab === 'alerts' ? 'active' : ''} onClick={() => setSubTab('alerts')}>
            {zh ? '预警' : 'Alerts'}
            {totalAlertCount > 0 && <i className={`weather-alert-dot ${hasSevere ? 'warning' : ''}`} aria-hidden="true" />}
          </button>
          <button className={subTab === 'details' ? 'active' : ''} onClick={() => setSubTab('details')}>{t('weather.forecast.details')}</button>
        </div>
      </div>

      {subTab === 'hourly' && <div className="hourly-chart-wrap">
        {trend && <div className="weather-trend-strip">
          <strong>{trend.deltaText}</strong>
          <span>{trend.peakRainText}</span>
        </div>}
        <svg className="hourly-svg" viewBox={`0 0 ${svgW} ${svgH}`} preserveAspectRatio="none">
          {areaPath && <path d={areaPath} fill="var(--surface-hover)" opacity="0.55" />}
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

      {subTab === 'alerts' && <div className="weather-alerts-panel" aria-label={zh ? '天气预警与提示' : 'Weather alerts and advisories'}>
        <div className="alert-group-head">
          <span>{zh ? '权威气象预警' : 'Authoritative Alerts'}</span>
          <span>{officialAvailable ? (data.authoritativeAlertsSource || 'Official') : (zh ? '不可用' : 'Unavailable')}</span>
        </div>
        {!officialAvailable ? (
          <div className="alert-unavailable" role="status">
            {data.authoritativeAlertsNote || (zh ? '当前地区暂未接入权威气象预警源，仅展示下方本地阈值提示。' : 'No authoritative alert feed is available for this region.')}
          </div>
        ) : officialAlerts.length === 0 ? (
          <div className="alert-unavailable">{zh ? '当前无生效的权威气象预警。' : 'No active authoritative alerts.'}</div>
        ) : officialAlerts.map((alert, idx) => (
          <div className={`alert-item ${alert.level}`} key={`official-${idx}`}>
            <div className="alert-item-top">
              <strong>{alert.title}</strong>
              <span className="alert-tag official">{alert.source}</span>
            </div>
            {alert.description && <p className="alert-desc">{alert.description}</p>}
          </div>
        ))}

        <div className="alert-group-head">
          <span>{zh ? '本地阈值提示（非官方预警）' : 'Local Threshold Advisories'}</span>
          <span>{localAdvisories.length}</span>
        </div>
        {localAdvisories.length === 0 ? (
          <div className="alert-unavailable">{zh ? '当前各项指标未触发本地异常阈值。' : 'No local threshold advisories.'}</div>
        ) : localAdvisories.map((item, idx) => (
          <div className={`alert-item ${item.level}`} key={`local-${idx}`}>
            <div className="alert-item-top">
              <strong>{item.title}</strong>
              <span className="alert-tag local">{zh ? '本地阈值' : 'Local'}</span>
            </div>
            <p className="alert-desc">{item.description}</p>
          </div>
        ))}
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
