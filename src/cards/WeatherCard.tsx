import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../icons'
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

export function useWeather(city: string) {
  const [data, setData] = useState<WeatherSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    if (!native) return
    setLoading(true)
    setError('')
    try {
      const res = await invoke<WeatherSnapshot>('weather_fetch', { city: city.trim() || null })
      setData(res)
    } catch (err) {
      setError(message(err))
    } finally {
      setLoading(false)
    }
  }, [city])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 20 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [refresh])

  return { data, loading, error, refresh }
}

export function WeatherCard({
  weather,
  unit,
  activeCity,
  cities,
  onSelectCity,
  onAddCity,
  onRemoveCity,
  onBusyChange,
}: {
  weather: ReturnType<typeof useWeather>
  unit: 'C' | 'F'
  activeCity: string
  cities: string[]
  onSelectCity: (city: string) => void
  onAddCity: (city: string) => void
  onRemoveCity: (city: string) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const { data, loading, error, refresh } = weather
  const [subTab, setSubTab] = useState<'hourly' | 'daily' | 'details'>('hourly')
  const [cityPicker, setCityPicker] = useState(false)
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<WeatherCityCandidate[]>([])
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    onBusyChange?.(cityPicker)
  }, [cityPicker, onBusyChange])

  async function runSearch() {
    const q = search.trim()
    if (!q || !native) return
    setSearching(true)
    try {
      const list = await invoke<WeatherCityCandidate[]>('weather_search_city', { query: q })
      setResults(list)
    } catch {
      setResults([])
    } finally {
      setSearching(false)
    }
  }

  function pickNewCity(name: string) {
    onAddCity(name)
    onSelectCity(name)
    setSearch('')
    setResults([])
    setCityPicker(false)
  }

  if (cityPicker) {
    return <div className="weather-city-mgr">
      <div className="weather-mgr-head">
        <strong>管理天气城市</strong>
        <button className="icon-btn" onClick={() => setCityPicker(false)} title="返回"><Icon name="close" size={14} /></button>
      </div>
      <div className="weather-search-row">
        <input className="island-input" placeholder="搜索城市名（如 北京、Tokyo、New York）"
          value={search} onChange={e => setSearch(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void runSearch() }} autoFocus />
        <button className="pill-btn small primary" disabled={searching} onClick={() => void runSearch()}>
          {searching ? '搜索中' : '搜索'}
        </button>
      </div>
      {results.length > 0 ? <div className="city-chips">
        {results.map(item => <button className="city-pill result" key={`${item.name}-${item.latitude}`}
          onClick={() => pickNewCity(item.name)}>
          <span>+ {item.name}</span>
          <small>{item.region}</small>
        </button>)}
      </div> : <div className="city-chips">
        {cities.map(c => {
          const label = c === '' ? '自动定位' : c
          const isSelected = c === activeCity
          return <div className={`city-pill ${isSelected ? 'active' : ''}`} key={c || '__auto__'}>
            <button onClick={() => { onSelectCity(c); setCityPicker(false) }}>{label}</button>
            {c !== '' && <button className="city-del" title="移除城市" onClick={() => onRemoveCity(c)}>×</button>}
          </div>
        })}
      </div>}
    </div>
  }

  if (!data) {
    return <div className="module-empty">
      <Icon name="weather" size={26} />
      <div>
        <strong>{loading ? '正在获取当地天气…' : '天气数据暂不可用'}</strong>
        <p>{error || '支持自动定位或手动添加多座关注城市。'}</p>
      </div>
      <div className="module-empty-actions">
        <button className="pill-btn small primary" disabled={loading} onClick={() => void refresh()}>
          {loading ? '刷新中' : '重新获取'}
        </button>
        <button className="pill-btn small" onClick={() => setCityPicker(true)}>添加城市</button>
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
        <button className="city-switch-btn" onClick={() => setCityPicker(true)} title="切换或添加城市">
          <span>{data.city}</span>
          <Icon name="down" size={12} />
        </button>
        <button className="icon-btn" title="刷新天气" aria-label="刷新天气" onClick={() => void refresh()}>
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

      <p className="weather-precip-note">{data.precipHint}</p>

      <div className="weather-metrics-4">
        <div><small>体感</small><strong>{formatTemp(data.feelsLikeC, unit)}</strong></div>
        <div><small>湿度</small><strong>{data.humidity}%</strong></div>
        <div><small>风向</small><strong>{data.windDir} {Math.round(data.windKmh)}</strong></div>
        <div><small>空气</small><strong>{data.aqi !== null ? `${data.aqi}` : '–'}</strong></div>
      </div>
    </div>

    {/* Right Column: Hourly Curve / Daily Forecast / Details */}
    <div className="weather-right">
      <div className="weather-right-head">
        <span className="weather-date-label">预报详情</span>
        <div className="seg-tabs">
          <button className={subTab === 'hourly' ? 'active' : ''} onClick={() => setSubTab('hourly')}>小时</button>
          <button className={subTab === 'daily' ? 'active' : ''} onClick={() => setSubTab('daily')}>多日</button>
          <button className={subTab === 'details' ? 'active' : ''} onClick={() => setSubTab('details')}>详情</button>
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
            <span className="hourly-clock">{slot.time.slice(0, 2)}时</span>
          </div>)}
        </div>
      </div>}

      {subTab === 'daily' && <div className="daily-list">
        {data.daily.map((d, idx) => <div className="daily-row" key={d.date}>
          <span className="daily-date">{formatDayLabel(d.date, idx)}</span>
          <Icon name={d.code <= 1 ? 'sun' : 'weather'} size={14} />
          <span className="daily-cond">{d.condition}</span>
          <strong className="daily-range">{formatTemp(d.lowC, unit)} ~ {formatTemp(d.highC, unit)}</strong>
        </div>)}
      </div>}

      {subTab === 'details' && <div className="details-grid">
        <div><small>空气质量 (EU AQI)</small><strong>{data.aqi !== null ? `${data.aqi}` : '暂无'}</strong></div>
        <div><small>紫外线指数</small><strong>{data.uvIndex !== null ? data.uvIndex.toFixed(1) : '–'}</strong></div>
        <div><small>气压</small><strong>{data.pressureHpa} hPa</strong></div>
        <div><small>日出 / 日落</small><strong>{data.sunrise} · {data.sunset}</strong></div>
      </div>}
    </div>
  </div>
}

export function WeatherCompanion({ weather, unit, onOpen }: {
  weather: ReturnType<typeof useWeather>
  unit: 'C' | 'F'
  onOpen: () => void
}) {
  const { data, loading } = weather
  return <button className="companion-card" onClick={onOpen} aria-label="打开天气详情">
    <div className="companion-head">
      <Icon name={data && data.code <= 1 ? 'sun' : 'weather'} size={17} />
      <span>{data ? data.city : loading ? '定位中…' : '天气'}</span>
    </div>
    <strong>{data ? formatTemp(data.tempC, unit) : '–°'}</strong>
    <small>{data ? `${data.condition} · ${formatTemp(data.lowC, unit)}~${formatTemp(data.highC, unit)}` : '点击查看详情'}</small>
  </button>
}
