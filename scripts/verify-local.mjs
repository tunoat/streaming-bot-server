import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { chromium } from 'playwright'
import { detectChrome } from '../dist/browser/manager.js'
import assert from 'node:assert/strict'
const cfg = parseEnv(readFileSync('.env', 'utf8'))
const origin = 'http://127.0.0.1:' + Number(cfg.PORT)
const health = await fetch(origin + '/health')
assert.equal(health.status, 200)
assert.equal((await health.json()).service, 'streaming-bot-server')
const browser = await chromium.launch({ headless: true, executablePath: detectChrome(cfg.CHROME_PATH) })
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  const ticket = await fetch(origin + '/session/launch', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + cfg.BOT_API_TOKEN, 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(ticket.status, 200)
  const code = (await ticket.json()).code
  const base = 'http://localhost:' + cfg.PORT
  await page.goto(base + '/session/open?code=' + encodeURIComponent(code))
  await page.waitForURL(base + '/dashboard')
  await page.getByText('เชื่อมต่อแล้ว', { exact: true }).waitFor()
  assert.equal(await page.locator('#bot').textContent(), cfg.BOT_NAME)
  await page.locator('#test').waitFor()
  await page.locator('#bind').click()
  await page.locator('#formDialog[open]').waitFor()
  await page.locator('#formDialog [data-close]').first().click()
  for (const id of [1, 2, 3, 4, 5, 0]) {
    await page.locator('#nav [data-id="' + id + '"]').click()
    await page.locator('#nav [data-id="' + id + '"].active').waitFor()
  }
  await page.locator('#logout').click()
  await page.locator('#signin').waitFor()
  console.log(
    'Health, one-time launch, authenticated dashboard, real-time connection, six menus and logout verified.',
  )
} finally {
  await browser.close()
}
