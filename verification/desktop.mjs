import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
const { chromium } = await import(
  process.env.PLAYWRIGHT_CORE || 'playwright-core'
)
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
})
const root = 'http://127.0.0.1:15807/'
const out = 'verification/v05'
await mkdir(out, { recursive: true })
// Only the native bridge is simulated. Render the same entry point as the application.
function install(mockIPC, mockWindows, { mode, theme, settings }) {
  mockWindows(settings ? 'settings' : 'main')
  localStorage.setItem(
    'omni-island.preferences',
    JSON.stringify({ theme, trigger: 'click', autoCheckUpdate: false }),
  )
  window.calls = []
  window.pct = 82
  mockIPC(
    async (cmd, data) => {
      window.calls.push([cmd, data])
      if (cmd === 'window_mode')
        return { mode, notchWidth: mode === 'mac_top' ? 190 : 0 }
      if (cmd === 'app_platform_info')
        return { os: 'linux', version: '0.5.1', arch: 'x64' }
      if (cmd === 'clipboard_status') return { entries: [], active: true }
      if (cmd === 'agents_usage_snapshot') {
        const q = {
          expiresAtMs: Date.now() + 600000,
          resetAtMs: Math.floor(Date.now() / 86400000) * 86400000 + 172800000,
          remainingPercent: window.pct,
        }
        return {
          agents: ['Codex', 'Claude', 'Antigravity'].map((name, i) => ({
            id: name.toLowerCase(),
            name,
            installed: true,
            sourceKind: i === 1 ? 'cli' : 'desktop',
            quotaScope: 'test',
            primaryQuota: i ? null : { ...q, label: '5h 额度' },
            secondaryQuota: i
              ? null
              : { ...q, label: '周额度', remainingPercent: 65 },
            totalTokens: i ? null : 124500,
            todaySessions: 6 - i,
          })),
        }
      }
      if (cmd === 'media_snapshot')
        return [{
          id: 'test',
          title: 'Night Ferry',
          artist: 'Riverside',
          source: 'Local',
          playing: true,
          seconds: 102,
          duration: 243,
          seek: true,
          previous: true,
          toggle: true,
          next: true,
        }]
      if (cmd === 'media_artwork') {
        const c = document.createElement('canvas')
        c.width = c.height = 180
        const g = c.getContext('2d')
        const gradient = g.createLinearGradient(0, 0, 120, 180)
        gradient.addColorStop(0, '#0e375e')
        gradient.addColorStop(0.6, '#5085de')
        gradient.addColorStop(1, '#ff986d')
        g.fillStyle = gradient
        g.fillRect(0, 0, 180, 180)
        g.fillStyle = '#ffe7ce'
        g.beginPath()
        g.arc(111, 97, 28, 0, Math.PI * 2)
        g.fill()
        g.fillStyle = '#071832'
        g.fillRect(0, 116, 180, 64)
        g.fillStyle = 'white'
        g.font = 'bold 14px sans-serif'
        g.fillText('NIGHT FERRY', 14, 162)
        return c.toDataURL()
      }
      if (cmd === 'media_lyrics')
        return {
          available: true,
          synced: true,
          lines: [{ timeMs: 100000, text: 'Beyond the harbor lights' }],
        }
      if (
        cmd.startsWith('window_') ||
        [
          'configure_shortcut',
          'media_control',
          'open_settings',
          'close_settings',
        ].includes(cmd)
      )
        return true
      throw Error(cmd)
    },
    { shouldMockEvents: true },
  )
}
try {
  for (const [mode, theme, scale, settings] of [
    ['mac_top', 'dark', 1, false],
    ['win32', 'light', 1.25, false],
    ['x11', 'light', 1.5, false],
    ['layer_shell', 'dark', 2, false],
    ['x11', 'light', 1, true],
  ]) {
    const p = await browser.newPage({
      viewport: settings
        ? { width: 860, height: 600 }
        : { width: 732, height: 344 },
      deviceScaleFactor: scale,
      locale: 'zh-CN',
    })
    p.setDefaultTimeout(3500)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    const url = root + (settings ? '?view=settings&tab=appearance' : '')
    await p.route(url, async (r) => {
      const response = await r.fetch()
      const script = `>import {mockIPC,mockWindows} from '/node_modules/@tauri-apps/api/mocks.js'
  ;(${install.toString()})(mockIPC,mockWindows,${JSON.stringify({ mode, theme, settings })})
  await import('/src/main.tsx')`
      await r.fulfill({
        response,
        body: (await response.text()).replace(
          /src="[^"]*main\.tsx[^"]*">/,
          () => script,
        ),
      })
    })
    await p.goto(url)
    const click = (s) => p.locator(s).click()
    const press = (k) => p.keyboard.press(k)
    const state = (s) => p.locator('main[data-state=' + s + ']').waitFor()
    const shot = async (name) => {
      await p.waitForTimeout(400)
      await p.screenshot({
        path: out + '/' + name + '.png',
        omitBackground: true,
      })
    }
    if (settings) {
      await p.locator('.theme-card').first().waitFor()
      await shot('settings')
      const switches = p.locator('.settings-card input[type=checkbox]')
      await switches.nth(1).uncheck()
      await switches.nth(2).check()
      assert.equal(
        await p.evaluate(() =>
          localStorage.getItem('omni-island.notifications.dnd'),
        ),
        '1',
      )
      assert.equal(
        await p.evaluate(
          () =>
            JSON.parse(localStorage.getItem('omni-island.preferences'))
              .dualActivity,
        ),
        false,
      )
      await click('.theme-card:first-child')
      await p.locator('.settings-shell[data-theme=dark]').waitFor()
      await press('Escape')
      await p.waitForFunction(() => calls.some(([c]) => c === 'close_settings'))
    } else {
      await state('silent')
      if (mode === 'mac_top') await shot('silent')
      await p.locator('.compact-expand').focus()
      await press('Enter')
      await state('expanded')
      if (mode === 'layer_shell') await shot('fallback')
      await click('.side-actions button:first-child')
      await p.locator('.side-track img').waitFor()
      if (mode === 'mac_top') await shot('expanded')
      const margin = await p.evaluate(
        () =>
          document.querySelector('.island').getBoundingClientRect().bottom -
          document.querySelector('.agent-col-foot').getBoundingClientRect()
            .bottom,
      )
      assert(margin >= 16)
      await p.locator('#tab-agents').focus()
      for (
        let i = 0;
        i < 20 &&
        !(await p.evaluate(
          () => document.activeElement.dataset.agent === 'codex',
        ));
        i++
      )
        await press('Tab')
      assert.equal(
        await p.evaluate(() => document.activeElement.dataset.agent),
        'codex',
      )
      await press('Enter')
      await state('detail')
      if (mode === 'x11') await shot('detail')
      await press('Escape')
      await state('expanded')
      await p.waitForFunction(
        () => document.activeElement.dataset.agent === 'codex',
      )
      await press('ArrowRight')
      await p.locator('#panel-notifications:visible').waitFor()
      await press('ArrowLeft')
      await press('Space')
      await p.waitForFunction(() => calls.some(([c]) => c === 'media_control'))
      await press('s')
      await p.waitForFunction(() => calls.some(([c]) => c === 'open_settings'))
      await click('.side-actions button:last-child')
      await state('detail')
      await press('Escape')
      await state('expanded')
      await p.evaluate(() => (window.pct = 18))
      await click('.agents-toolbar button.icon-btn')
      await p.locator('.inline-hud').waitFor()
      await press('Escape')
      await state('activity')
      if (mode === 'win32') await shot('activity')
      if (mode === 'mac_top') {
        await p.evaluate(() => {
          const key = 'omni-island.preferences'
          localStorage.setItem(
            key,
            JSON.stringify({
              theme: 'light',
              trigger: 'click',
              autoCheckUpdate: false,
            }),
          )
          window.dispatchEvent(
            new StorageEvent('storage', {
              key,
              newValue: localStorage.getItem(key),
            }),
          )
        })
        await p.locator('main[data-theme=light]').waitFor()
        await shot('mac-activity')
      }
      for (let i = 0; i < 5; i++) {
        for (const [selector, tab] of [
          ['.compact-expand', 'media'],
          ['.quota-chip', 'agents'],
          ['.unread-chip', 'notifications'],
        ]) {
          await click(selector)
          await p.locator('#panel-' + tab + ':visible').waitFor()
          await press('Escape')
          await state('activity')
        }
      }
      await p.locator('.compact-expand').focus()
      await press('d')
      await p.locator('.quota-chip').waitFor({ state: 'detached' })
      assert.equal(await p.locator('.unread-chip').count(), 0)
      await p.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
          event: 'island-system-hud',
          payload: { label: '音量', icon: 'volume', percent: 61 },
        }),
      )
      await state('hud')
      if (mode === 'win32') await shot('hud')
      if (mode === 'layer_shell') await shot('dark-hud')
      console.log(mode, scale, '5 cycles, footer margin', margin)
    }
    assert.deepEqual(errors, [])
    await p.close()
  }
} finally {
  await browser.close()
}
