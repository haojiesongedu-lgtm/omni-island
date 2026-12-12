import { describe, expect, it } from 'vitest'
import {
  buildWeekGrid,
  computeUpcomingReminders,
  dateKey,
  formatReminderCountdown,
  stepWeek,
} from '../calendarDates'
import { cityLabel, summarizeHourlyTrend } from '../weatherCities'

describe('calendar week view, DST/cross-month stepping, and reminders', () => {
  it('builds a 7-day Monday-Sunday week grid across month and year boundaries', () => {
    // 2026-12-31 is Thursday -> week spans 2026-12-28 (Mon) to 2027-01-03 (Sun)
    const grid = buildWeekGrid('2026-12-31')
    expect(grid.cells).toHaveLength(7)
    expect(grid.cells[0]?.key).toBe('2026-12-28')
    expect(grid.cells[6]?.key).toBe('2027-01-03')
    expect(grid.range.startMs).toBe(new Date(2026, 11, 28).getTime())
    expect(grid.range.endMs).toBe(new Date(2027, 0, 4).getTime())
  })

  it('steps weeks cleanly across DST and month transitions', () => {
    expect(stepWeek('2026-03-08', 1)).toBe('2026-03-15')
    expect(stepWeek('2026-03-08', -1)).toBe('2026-03-01')
    const dstWeek = buildWeekGrid('2026-03-08')
    expect(dateKey(new Date(dstWeek.range.startMs))).toBe('2026-03-02')
    expect(dateKey(new Date(dstWeek.range.endMs))).toBe('2026-03-09')
  })

  it('computes upcoming and in-progress reminders while skipping all-day and muted events', () => {
    const now = new Date(2026, 11, 12, 10, 0, 0).getTime()
    const reminders = computeUpcomingReminders([
      { id: 'allday', title: 'Holiday', startMs: now, endMs: now + 86_400_000, allDay: true },
      { id: 'muted', title: 'Silent', startMs: now + 5 * 60_000, endMs: now + 35 * 60_000, allDay: false, reminderMinutes: null },
      { id: 'soon', title: 'Design Sync', startMs: now + 10 * 60_000, endMs: now + 40 * 60_000, allDay: false, reminderMinutes: 15 },
      { id: 'live', title: 'Standup', startMs: now - 5 * 60_000, endMs: now + 10 * 60_000, allDay: false },
      { id: 'later', title: 'Later', startMs: now + 60 * 60_000, endMs: now + 90 * 60_000, allDay: false, reminderMinutes: 15 },
    ], now, 15)

    expect(reminders.map(r => r.id)).toEqual(['live', 'soon'])
    expect(reminders[0]?.status).toBe('in_progress')
    expect(reminders[1]?.status).toBe('upcoming')
    expect(formatReminderCountdown(0, 'in_progress', 'zh-CN')).toBe('进行中')
    expect(formatReminderCountdown(0, 'in_progress', 'en-US')).toBe('Now')
    expect(formatReminderCountdown(10 * 60_000, 'upcoming', 'zh-CN')).toBe('10 分钟后')
    expect(formatReminderCountdown(10 * 60_000, 'upcoming', 'en-US')).toBe('in 10m')
  })
})

describe('weather hourly trend summary and bilingual city label', () => {
  it('summarizes warming, cooling, steady trends and peak precipitation', () => {
    const warming = summarizeHourlyTrend([
      { time: '08:00', tempC: 10, precipProb: 10 },
      { time: '11:00', tempC: 14, precipProb: 65 },
      { time: '14:00', tempC: 16, precipProb: 20 },
    ], 'C', 'zh-CN')
    expect(warming?.deltaText).toBe('升温 +6°C')
    expect(warming?.peakRainText).toBe('11:00 最高降水 65%')

    const coolingEn = summarizeHourlyTrend([
      { time: '18:00', tempC: 20, precipProb: 5 },
      { time: '22:00', tempC: 15, precipProb: 10 },
    ], 'C', 'en-US')
    expect(coolingEn?.deltaText).toBe('Cooling -5°C')
    expect(coolingEn?.peakRainText).toBe('Low rain risk')
  })

  it('supports bilingual fallback for automatic location label', () => {
    expect(cityLabel('', {}, 'Auto')).toBe('Auto')
    expect(cityLabel('', {})).toBe('自动定位')
  })
})
