import { it, expect, vi } from 'vitest'
import { chromium } from 'playwright'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fixture, secret, temp } from '../support.js'

it('shows only bound emails and launches all four services in the same selected Chrome profile', async () => {
  const local = temp()
  const saas = randomUUID()
  const f = await fixture({
    STAFF_MODE: 'local',
    STAFF_BRIDGE_TOKEN: secret(),
    STAFF_SAAS_STORE_ID: saas,
    LOCALAPPDATA: local.dir,
  })
  const launch = vi.spyOn(f.netflix, 'launch').mockResolvedValue()
  const browser = await chromium.launch({ executablePath: f.browsers.executable, headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(7000)
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto(f.config.origin + '/dashboard#browsers')
    await page.locator('[name=password]').fill(f.a.password)
    await page.locator('#signin button').click()
    await page.locator('#nav [data-id="2"].active').waitFor()
    await page.getByText('ยังไม่มี Chrome ที่ผูกกับอีเมล', { exact: false }).waitFor()
    const email = 'operator@example.invalid'
    const account = f.db.manual.create(f.a.storeId, 'Netflix-01', email)
    f.db.manual.opened(f.a.storeId, account.accountId)
    f.db.manual.finish(f.a.storeId, account.accountId, true)
    const gmail = join(local.dir, 'StreamingRental', 'ChromeProfiles', saas, randomUUID())
    const netflix = join(f.config.profileRoot, 'manual-netflix', f.a.storeId, account.accountId)
    for (const dir of [gmail, netflix]) {
      mkdirSync(join(dir, 'Default'), { recursive: true })
      writeFileSync(join(dir, 'Default', 'Preferences'), '{}')
    }
    writeFileSync(
      join(gmail, 'Local State'),
      JSON.stringify({ profile: { info_cache: { Default: { user_name: email } } } }),
    )
    const native = join(local.dir, 'Google', 'Chrome', 'User Data')
    const emails = ['first@example.invalid', 'second@example.invalid']
    const info: Record<string, { user_name: string }> = {}
    for (const [i, address] of emails.entries()) {
      const name = 'Profile ' + (i + 1)
      mkdirSync(join(native, name), { recursive: true })
      writeFileSync(join(native, name, 'Preferences'), '{}')
      info[name] = { user_name: address }
      f.db.manual.linkChrome(
        f.a.storeId,
        saas,
        randomUUID(),
        name,
        createHash('sha256').update(address).digest('hex'),
      )
    }
    const writeCache = () =>
      writeFileSync(join(native, 'Local State'), JSON.stringify({ profile: { info_cache: info } }))
    writeCache()
    const refresh = page.getByRole('button', { name: 'รีเฟรชรายการ' })
    await refresh.click()
    const select = page.getByLabel('เลือกอีเมล')
    await select.waitFor()
    expect(await select.locator('option').allTextContents()).toEqual(emails)
    await select.selectOption({ label: emails[1]! })
    const selected = await select.inputValue()
    await refresh.click()
    await page.getByText('อัปเดตสถานะแล้ว').waitFor()
    expect(await select.inputValue()).toBe(selected)
    const buttons = page.locator('[data-action=open-profile]')
    expect(await buttons.allTextContents()).toEqual([
      'เปิด Gmail',
      'เปิด Netflix',
      'เปิด Chrome',
      'เปิด Disney+',
    ])
    const box = await select.boundingBox()
    for (const button of await buttons.all()) {
      const rect = await button.boundingBox()
      expect(rect!.x).toBeGreaterThan(box!.x + box!.width)
      expect(Math.abs(rect!.y - box!.y)).toBeLessThan(3)
    }
    await page.screenshot({ path: 'test-results/saved-profiles.png' })
    for (const [i, button] of (await buttons.all()).entries()) {
      await button.click()
      await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(i + 1))
      expect(launch.mock.calls[i]?.[1][0]).toBe('--profile-directory=Profile 2')
    }
    expect(launch.mock.calls[0]?.[1].at(-1)).toBe(
      'https://mail.google.com/mail/?authuser=second%40example.invalid#inbox',
    )
    expect(launch.mock.calls[3]?.[1].at(-1)).toBe('https://www.disneyplus.com/')
    await page.setViewportSize({ width: 375, height: 812 })
    await select.selectOption({ index: 0 })
    await page.getByRole('button', { name: 'เปิด Gmail', exact: true }).click()
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(5))
    expect(launch.mock.calls[4]?.[1][0]).toBe('--profile-directory=Profile 1')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
    await page.screenshot({ path: 'test-results/saved-profiles-mobile.png' })
    delete info['Profile 1']
    writeCache()
    await refresh.click()
    await page.locator('#savedProfile option[value=""]').waitFor({ state: 'attached' })
    expect(await select.inputValue()).toBe('')
    expect(await page.locator('[data-action=open-profile]:enabled').count()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    await browser.close()
    await f.finish()
    local.remove()
  }
})
