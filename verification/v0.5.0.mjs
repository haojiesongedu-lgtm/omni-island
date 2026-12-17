import assert from 'node:assert/strict'
const { chromium } = await import(
  process.env.PLAYWRIGHT_CORE || 'playwright-core'
)
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH })
try {
  for (const [locale, width] of [
    ['en-US', 950],
    ['zh-CN', 360],
    ['en-US', 360],
    ['zh-CN', 950],
  ]) {
    const p = await b.newPage({ viewport: { width, height: 480 }, locale })
    p.setDefaultTimeout(3000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    await p.route('http://127.0.0.1:15807/', async (r) => {
      const response = await r.fetch()
      await r.fulfill({
        response,
        body: (await response.text()).replace(
          /src="[^"]*main\.tsx[^"]*">/,
          `>
 import {mockIPC,mockWindows} from '/node_modules/@tauri-apps/api/mocks.js'
 mockWindows('main')
 window.pct=80
 localStorage.setItem('omni-island.preferences',JSON.stringify({trigger:'click',autoCheckUpdate:true}))
 localStorage.setItem('omni-island.notifications.dnd','1')
 mockIPC(async cmd=>{
 if(cmd==='window_mode')return {mode:'mac_top',notchWidth:190}
 if(cmd==='plugin:updater|check')return {version:'9.0.1'}
 if(cmd==='clipboard_status')return {entries:[],active:true}
 if(cmd==='agents_usage_snapshot'){
 if(window.pct<0)throw Error('offline')
 const q={expiresAtMs:Date.now()+60000,remainingPercent:window.pct,resetAtMs:2000000000000}
 return {agents:['Codex','Claude','Gemini','Cursor'].map(name=>({id:name.toLowerCase(),name,installed:true,sourceKind:'desktop',quotaScope:'test',primaryQuota:{...q,label:'5h 额度'},secondaryQuota:{...q,label:'周额度',remainingPercent:100},totalTokens:12345678,todaySessions:55}))}}
 if(cmd==='window_engage'||cmd==='window_release'||cmd==='configure_shortcut')return true; throw Error(cmd)
 },{shouldMockEvents:true})
 await import('/src/main.tsx')
 `,
        ),
      })
    })
    await p.goto('http://127.0.0.1:15807/')
    const click = (s) => p.locator(s).click()
    const emit = (event, payload) =>
      p.evaluate(
        ([event, payload]) =>
          window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
            event,
            payload,
          }),
        [event, payload],
      )
    await p.waitForTimeout(200)
    await emit('omni:update-status', { version: '9.0.1' })
    await p.waitForTimeout(90)
    assert.equal(await p.locator('main').getAttribute('data-state'), 'silent')
    assert.equal(await p.locator('.update-dot').count(), 0)
    await emit('island-system-hud', {
      label: '音量',
      icon: 'volume',
      percent: 60,
    })
    await p.locator('main[data-state=hud]').waitFor()
    await click('.hud-view')
    await emit('island-system-hud', { label: '亮度', icon: 'sun', percent: 40 })
    await p.locator('main[data-state=hud]').waitFor()
    await click('.hud-view')
    await click('.compact-expand')
    await click('#tab-agents')
    await p.waitForTimeout(400)
    const sizes = await p
      .locator('.agents-brim-columns')
      .evaluate((e) => [
        e.clientHeight,
        e.scrollHeight,
        e.firstChild.scrollHeight,
        e.firstChild.clientHeight,
        e.querySelector('.agent-col-foot').getBoundingClientRect().bottom -
          e.getBoundingClientRect().bottom,
      ])
    console.log(locale, width, sizes)
    assert(sizes[4] <= 1 && sizes[2] <= sizes[3] + 1)
    await p.evaluate(() => (window.pct = 25))
    await click('.agents-toolbar button.icon-btn')
    await p.waitForTimeout(80)
    assert.equal(await p.locator('.inline-hud,.update-dot').count(), 0)
    await p.evaluate(() => (window.pct = -1))
    await click('.agents-toolbar button.icon-btn')
    await p.locator('.agent-col-empty').first().waitFor()
    await click('#tab-clipboard')
    const q = p.locator('.clip-search-input')
    await q.pressSequentially('ds 12345')
    assert.equal(await q.inputValue(), 'ds 12345')
    assert.equal(await p.evaluate(() => localStorage.getItem('omni-island.notifications.dnd')), '1')
    await q.fill('你好')
    await emit('omni:update-status', { version: '9.0.2' })
    await p.waitForTimeout(100)
    assert(await q.evaluate((e) => document.activeElement === e))
    assert.equal(await p.locator('.inline-hud,.update-dot').count(), 0)
    await q.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    assert.equal(await q.inputValue(), '你好')
    await q.press('Escape')
    assert.equal(await q.inputValue(), '')
    assert(await q.evaluate((e) => document.activeElement === e))
    await q.press('Escape')
    await p.waitForTimeout(110)
    assert.equal(
      await p.evaluate(() => document.activeElement.id),
      'tab-clipboard',
    )
    await click('#tab-notifications')
    await click('.notice-options button:nth-child(5)')
    assert.equal(await p.locator('.inline-hud').count(), 0)
    assert.equal(await p.locator('.notice-list .reading-line').count(), 5)
    assert.deepEqual(errors, [])
    await p.close()
  }
} finally {
  await b.close()
}
