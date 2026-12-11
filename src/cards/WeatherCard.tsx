import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../icons'
import { message, native } from '../native'
import type { WeatherSnapshot } from '../native'

export function formatTemp(tempC: number, unit: 'C' | 'F') {
  const val = unit === 'F' ? tempC * 9 / 5 + 32 : tempC
  return `${Math.round(val)}°`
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

export function WeatherCard({ weather, unit, onOpenSettings }: {
  weather: ReturnType<typeof useWeather>
  unit: 'C' | 'F'
  onOpenSettings: () => void
}) {
  const { data, loading, error, refresh } = weather

  if (!data) {
    return <div className="module-empty">
      <Icon name="weather" size={26} />
      <div>
        <strong>{loading ? '正在获取当地天气…' : '天气数据暂不可用'}</strong>
        <p>{error || '自动定位所在城市并展示实时天气与未来预报。'}</p>
      </div>
      <div className="module-empty-actions">
        <button className="pill-btn small primary" disabled={loading} onClick={() => void refresh()}>
          {loading ? '刷新中' : '重新获取'}
        </button>
        <button className="pill-btn small" onClick={onOpenSettings}>设置城市</button>
      </div>
    </div>
  }

  return <div className="weather-layout">
    <div className="weather-main">
      <div className="weather-top-row">
        <span className="weather-city" title={data.city}>{data.city}</span>
        <button className="icon-btn" title="刷新天气" aria-label="刷新天气" onClick={() => void refresh()}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <div className="weather-temp-row">
        <span className="weather-temp">{formatTemp(data.tempC, unit)}</span>
        <div className="weather-cond">
          <strong>{data.condition}</strong>
          <span>{formatTemp(data.lowC, unit)} / {formatTemp(data.highC, unit)}</span>
        </div>
      </div>
      <div className="weather-meta">
        <span>体感 {formatTemp(data.feelsLikeC, unit)}</span>
        <span>湿度 {data.humidity}%</span>
        <span>风速 {Math.round(data.windKmh)} km/h</span>
      </div>
    </div>

    <div className="weather-hourly">
      {data.hourly.map(slot => <div className="weather-slot" key={slot.time}>
        <span className="slot-time">{slot.time}</span>
        <Icon name={slot.code <= 1 ? 'sun' : 'weather'} size={15} />
        <strong>{formatTemp(slot.tempC, unit)}</strong>
      </div>)}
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
