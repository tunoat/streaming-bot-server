import { it, expect } from 'vitest'
import { chromium } from 'playwright'
import { io } from 'socket.io-client'
import { fixture, until } from '../support.js'
import { testAccount } from '../../src/browser/manager.js'
it('opens and closes Chrome, binds from Thai dashboard with both checkpoints, receives isolated events and resyncs', async () => {
  const f = await fixture({ HEADLESS: process.env.TEST_VISIBLE === '1' ? 'false' : 'true' })
  const browser = await chromium.launch({ executablePath: f.browsers.executable, headless: true })
  const socket = (token: string) =>
    io(f.config.origin, {
      transports: ['websocket'],
      extraHeaders: { authorization: 'Bearer ' + token },
      reconnection: false,
    })
  const a = socket(f.a.token),
    b = socket(f.b.token),
    bad = socket('bad')
  const events: string[] = [],
    alien: string[] = [],
    errors: string[] = []
  let denied = false
  bad.on('connect_error', () => {
    denied = true
  })
  a.onAny((event) => events.push(event))
  b.onAny((event) => alien.push(event))
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto(f.config.origin + '/dashboard')
    await page.locator('[name=password]').fill(f.a.password)
    await page.locator('#signin button').click()
    await page.getByText('เชื่อมต่อแล้ว', { exact: true }).waitFor()
    await page.screenshot({ path: 'test-results/overview.png', fullPage: true })
    await page.getByText('ทดสอบการเชื่อมต่อ', { exact: true }).click()
    await page.locator('#notice').filter({ hasText: 'เชื่อมต่อสำเร็จ' }).waitFor()
    await page.locator('#test').click()
    await page.locator('#test').filter({ hasText: 'ปิด Chrome' }).waitFor()
    const test = await until(() => f.browsers.page(f.a.storeId, testAccount))
    await test.locator('#email').waitFor()
    await test.setViewportSize({ width: 1280, height: 800 })
    await test.screenshot({ path: 'test-results/mock.png' })
    await page.locator('#test').click()
    await until(() => f.browsers.count === 0)
    await page.locator('#bind').click()
    await page.locator('#provider').selectOption('MOCK')
    await page.locator('#start').click()
    await page.locator('.prompt').filter({ hasText: 'ยืนยันอีเมลจำลอง' }).waitFor()
    const job = f.db.list(f.a.storeId)[0]!
    const mock = f.browsers.page(job.storeId, job.accountId)!
    expect(await mock.locator('main').innerText()).toContain('demo@example.com')
    await page.locator('[data-action=assist]').first().click()
    await until(() => f.db.get(job.storeId, job.jobId).acknowledgedAt)
    await page.locator('[data-action=resume]').first().click()
    await page.locator('#notice').filter({ hasText: 'กรุณายืนยัน' }).waitFor()
    expect(f.db.get(job.storeId, job.jobId).status).toBe('WAITING_FOR_STAFF')
    await mock.locator('#verify-email').click()
    await page.locator('[data-action=resume]').first().click()
    await mock.locator('#verify-profile').waitFor()
    await page.locator('.prompt').filter({ hasText: 'ยืนยันโปรไฟล์จำลอง' }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => document.getElementById('notice')?.hidePopover())
    await page.screenshot({ path: 'test-results/mobile.png', fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await mock.locator('#verify-profile').click()
    await page.locator('td .tag').filter({ hasText: 'สำเร็จ' }).waitFor()
    await until(() => f.browsers.count === 0)
    const result = (await f.call('/jobs/' + job.jobId)).json()
    expect(result).toMatchObject({
      success: true,
      status: 'COMPLETED',
      progress: 100,
      result: { profile: 'Luna', provider: 'MOCK' },
    })
    expect(result.history.length).toBeGreaterThan(10)
    await page.reload()
    await page.locator('td .tag').filter({ hasText: 'สำเร็จ' }).waitFor()
    await page.locator('[data-action=detail]').click()
    await page.locator('.timeline').waitFor()
    await until(() => events.includes('bot.heartbeat'))
    expect(events).toEqual(
      expect.arrayContaining([
        'bot.connected',
        'browser.opened',
        'browser.closed',
        'job.created',
        'job.started',
        'job.progress',
        'job.waiting_for_staff',
        'job.resumed',
        'job.completed',
      ]),
    )
    expect(alien.filter((name) => !name.startsWith('bot.'))).toEqual([])
    expect(denied).toBe(true)
    expect(errors).toEqual([])
  } finally {
    a.close()
    b.close()
    bad.close()
    await browser.close()
    await f.finish()
  }
})
