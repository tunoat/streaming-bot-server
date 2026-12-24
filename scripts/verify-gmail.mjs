// Standalone Gmail integration smoke test. All user accounts and Google responses are fixtures.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:net'
import { randomBytes, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { chromium } from 'playwright'
import { buildServer } from '../dist/api/app.js'
import { loadConfig } from '../dist/config/index.js'
const root = resolve(process.argv[2] ?? '../projects/streaming-rental-saas')
const source = (name) => readFileSync(join(root, 'apps/admin-web', name))
const api = async (name) => import(pathToFileURL(join(root, 'apps/api', name + '.mjs')).href)
const { gmailLauncher } = await api('gmail-launch')
const { launchGmailBot } = await api('staff-assist')
const uuid = randomUUID,
  storeId = uuid(),
  actorId = uuid(),
  emailId = uuid()
const address = 'gmail-test@example.org',
  secret = () => randomBytes(32).toString('base64url')
const tmp = mkdtempSync(join(process.cwd(), 'test-results/gmail-'))
const sock = createServer()
await new Promise((ok) => sock.listen(0, '127.0.0.1', ok))
const port = sock.address().port
await new Promise((ok) => sock.close(ok))
const env = {
  STAFF_MODE: 'local',
  STAFF_SAAS_STORE_ID: storeId,
  STAFF_BRIDGE_TOKEN: secret(),
  STAFF_BOT_ORIGIN: 'http://127.0.0.1:' + port,
}
const cfg = loadConfig(
  {
    ...env,
    PORT: String(port),
    STORE_ID: uuid(),
    BOT_API_TOKEN: secret(),
    OPERATOR_PASSWORD: secret(),
    HEADLESS: 'true',
  },
  tmp,
)
const server = await buildServer(cfg)
const site = Fastify()
const browserMode = process.argv.includes('--browser')
const config = { mode: browserMode ? 'browser' : 'live', key: randomBytes(32) }
const launch = gmailLauncher(site, config, {
  launch: (req, id, ticket, profile) => launchGmailBot(req, id, ticket, profile, env),
})
site.get('/gmail-bot-start.js', (_, res) =>
  res.type('application/javascript').send(source('gmail-bot-start.js')),
)
const launches = []
const proofs = []
server.netflix.launch = async (exe, args) => {
  assert.equal(exe, server.browsers.executable)
  if (args[0].includes('ChromeChecks')) {
    const profile = join(tmp, 'StreamingRental', 'ChromeChecks', storeId)
    assert.equal(args[0], '--user-data-dir=' + profile)
    const ctx = await chromium.launchPersistentContext(profile, { headless: true, executablePath: exe })
    try {
      const probe = ctx.pages()[0] ?? (await ctx.newPage())
      await probe.route('**/*', (r) =>
        new URL(r.request().url()).origin === config.redirect.origin ? r.continue() : r.abort(),
      )
      await probe.goto(config.redirect.origin + '/v1/oauth/google/start' + new URL(args.at(-1)).hash)
      await probe.getByText(/Chrome ตอบกลับแล้ว/).waitFor({ timeout: 5000 })
      const proof = await probe.locator('body').innerText()
      assert.match(proof, proofs.length === 0 ? /บันทึกโปรไฟล์ทดสอบแล้ว/ : /พบโปรไฟล์ทดสอบเดิม/)
      proofs.push(proof.match(/[0-9a-f]{12}/)[0])
    } finally {
      await ctx.close()
    }
    return
  }
  launches.push(args)
}
let browser
const appData = process.env.LOCALAPPDATA
try {
  await server.listen()
  const base = await site.listen({ host: '127.0.0.1', port: 0 })
  config.redirect = new URL('/v1/oauth/google/callback', base)
  browser = await chromium.launch({ headless: true, executablePath: server.browsers.executable })
  Object.assign(process.env, env)
  process.env.LOCALAPPDATA = tmp
  const request = { params: { storeId, emailId }, ip: '127.0.0.1', headers: { host: '127.0.0.1:3000' } }
  for (const extra of [
    { ticket: 'bad' },
    { profile: '../escape' },
    { url: 'https://example.org/' },
    { emailId: '../escape' },
    { password: 'fixture' },
  ]) {
    const r = await server.app.inject({
      method: 'POST',
      url: '/staff-assist',
      headers: { host: '127.0.0.1:' + port, authorization: 'Bearer ' + env.STAFF_BRIDGE_TOKEN },
      payload: { action: 'gmail', actorId, storeId, emailId, ticket: secret(), ...extra },
    })
    assert.equal(r.statusCode, 400)
  }
  assert.equal(launches.length, 0)
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.name))
  let added = false,
    connected = false,
    authCount = 0
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname
    if (url.origin !== base) return route.abort()
    if (path === '/v1/oauth/google/start' || path === '/gmail-bot-start.js') return route.continue()
    if (path === '/')
      return route.fulfill({ body: source('index.html'), contentType: 'text/html; charset=utf-8' })
    if (/^\/[\w-]+\.(js|css)$/.test(path))
      return route.fulfill({
        body: source(path.slice(1)),
        contentType: path.endsWith('.js') ? 'application/javascript' : 'text/css',
      })
    const key = path.replace('/v1/stores/' + storeId + '/', '')
    const email = {
      id: emailId,
      email: address,
      gmail_verified: !browserMode && connected,
      gmail_browser_confirmed: browserMode && connected,
      password_set: false,
      bound_platforms: [],
    }
    let json
    if (path === '/v1/login') json = { token: secret() }
    else if (path === '/v1/me')
      json = {
        is_owner: true,
        stores: [
          {
            id: storeId,
            name: 'Owner 1 Demo',
            localStaffSimulation: true,
            gmailBot: true,
            gmailBrowser: browserMode,
            role: 'OWNER',
          },
        ],
      }
    else if (key === 'streaming-emails' && req.method() === 'POST') {
      assert.deepEqual(req.postDataJSON(), { email: address })
      added = true
      json = email
    } else if (key === 'gmail-bot/test') {
      assert.deepEqual(req.postDataJSON(), {})
      json = await launch.open({ req: { ...request, params: { storeId } }, actorId, kind: 'test' })
    } else if (key === 'streaming-emails') json = added ? [email] : []
    else if (key === 'streaming-emails/' + emailId) json = { ...email, accounts: [] }
    else if (key === 'email-addresses/' + emailId + '/connections/gmail/authorize') {
      assert.deepEqual(req.postDataJSON(), { launch: 'bot' })
      await launch.open({
        req: request,
        actorId,
        address,
        cookie: 'gmail_fixture=ok; HttpOnly; SameSite=Lax; Path=/v1/oauth/',
        url: 'https://accounts.google.com/o/oauth2/v2/auth?login_hint=' + encodeURIComponent(address),
      })
      authCount++
      json = { opened: true }
    } else if (key === 'email-addresses/' + emailId + '/connection/open-inbox') {
      json = await launch.open({ req: request, actorId, address, kind: 'inbox' })
    } else if (key === 'email-addresses/' + emailId + '/connection/confirm-browser') {
      assert.equal(browserMode, true)
      const run = launch.lastRun(request, actorId)
      assert.ok(run.browserAt)
      assert.deepEqual(req.postDataJSON(), { confirmed: true, run_id: run.runId })
      connected = true
      json = { confirmed: true }
    } else if (key === 'email-addresses/' + emailId + '/connection') {
      json = connected
        ? {
            mode: 'live',
            status: 'CONNECTED',
            evidence: { provenance: 'LIVE', identity_match: true, empty_inbox: true },
          }
        : { mode: 'live', status: 'AUTHORIZING' }
      if (browserMode)
        json = {
          mode: 'browser',
          status: connected ? 'BROWSER_CONFIRMED' : 'UNCONFIRMED',
          confirmed_at: connected ? new Date().toISOString() : null,
        }
      json.automation = launch.lastRun(request, actorId)
    } else if (['accounts', 'profiles'].includes(key)) json = []
    else if (key === 'bot-jobs') json = { items: [] }
    else if (key === 'staff-assist')
      json = { enabled: true, mode: 'local', tasks: [{ reference: 'Netflix-01', accountId: uuid() }] }
    else return route.fulfill({ status: 409, json: { code: 'FIXTURE' } })
    await route.fulfill({ json })
  })
  await page.goto(base)
  await page.fill('#credentials [name=username]', 'fixture')
  await page.fill('#credentials [name=password]', uuid())
  await page.click('#credentials button')
  const nav = (name) => page.locator('#navigation').getByRole('button', { name, exact: true })
  await nav('อีเมลบัญชีสตรีมมิง').click()
  assert.equal(await nav('งานยืนยันบัญชี').count(), 0)
  for (let n = 0; n < 2; n++) {
    await page.getByRole('button', { name: 'ทดสอบบอท', exact: true }).click()
    await page
      .locator('.gmail-bot-receipt')
      .filter({ hasText: n ? /พบโปรไฟล์เดิม/ : /บันทึกตัวระบุโปรไฟล์ครั้งแรก/ })
      .waitFor({ timeout: 16000 })
    assert.equal(proofs.length, n + 1)
    assert.ok((await page.locator('.gmail-bot-receipt').innerText()).includes(proofs[n]))
    assert.equal(added, false)
  }
  assert.notEqual(proofs[0], proofs[1])
  assert.ok(readFileSync(join(cfg.logDir, 'bot.log'), 'utf8').includes(proofs[1]))
  await page.getByLabel('อีเมล Gmail', { exact: true }).fill(address)
  assert.equal(await page.locator('#view [type=password]').count(), 0)
  await page.screenshot({ path: 'test-results/gmail-add.png', fullPage: true })
  await page.getByRole('button', { name: 'เพิ่มอีเมล', exact: true }).click()
  if (browserMode) {
    for (let n = 0; n < 100 && launches.length === 0; n++) await page.waitForTimeout(30)
    assert.equal(authCount, 0)
  } else {
    await page.getByText(/รออนุญาตใน Chrome/).waitFor()
    assert.equal(authCount, 1)
  }
  assert.equal(launches.length, 1)
  const args = launches[0]
  assert.equal(
    args[0],
    '--user-data-dir=' + join(tmp, 'StreamingRental', 'ChromeProfiles', storeId, emailId),
  )
  assert.match(args.at(-1), /^http:\/\/127\.0\.0\.1:3000\/v1\/oauth\/google\/start#[a-zA-Z0-9_-]{43}$/)
  const google = await browser.newPage()
  google.setDefaultTimeout(6500)
  await google.route('**/*', (route) => {
    const u = new URL(route.request().url())
    if (u.origin === base) return route.continue()
    if (u.origin === 'https://mail.google.com' && u.searchParams.get('authuser') === address)
      return route.fulfill({ contentType: 'text/html', body: '<h1>Fixture inbox</h1>' })
    if (
      u.origin === 'https://accounts.google.com' &&
      u.pathname === '/o/oauth2/v2/auth' &&
      u.searchParams.get('login_hint') === address
    )
      return route.fulfill({ contentType: 'text/html', body: '<h1>Fixture consent</h1>' })
    return route.abort()
  })
  const start = base + '/v1/oauth/google/start' + new URL(args.at(-1)).hash
  await google.goto(start, { waitUntil: 'commit' })
  const readyLabel = browserMode ? 'ยืนยันกล่องเมลแล้วโดยเจ้าของร้าน' : 'ผูก Gmail สำเร็จ'
  if (browserMode) {
    await google.getByText('Fixture inbox').waitFor()
    await page.getByText('รอยืนยันกล่องเมล', { exact: true }).waitFor()
    assert.equal(await page.getByText('ไปผูกบัญชีสตรีมมิง', { exact: true }).count(), 0)
    assert.equal(connected, false)
    await page.getByRole('button', { name: 'ยืนยันว่าเข้า Gmail แล้ว', exact: true }).click()
  } else {
    await google.getByText('Fixture consent').waitFor()
    assert.ok(
      (await google.context().cookies(base + '/v1/oauth/google/callback')).some(
        (c) => c.name === 'gmail_fixture' && c.httpOnly,
      ),
    )
    await google.goto(start)
    await google.getByText(/เปิด Google ไม่สำเร็จ/).waitFor()
    connected = true
  }
  await page.getByText(readyLabel, { exact: false }).waitFor()
  await page.getByRole('button', { name: 'เปิด Gmail ด้วยบอท', exact: true }).click()
  for (let n = 0; n < 100 && launches.length === 1; n++) await page.waitForTimeout(30)
  assert.equal(launches.length, 2)
  assert.equal(launches[0][0], launches[1][0])
  // Start a new navigation, as Chrome --new-window does, even after the expired-link check.
  await google.goto('about:blank')
  await google.goto(base + '/v1/oauth/google/start' + new URL(launches[1].at(-1)).hash, {
    waitUntil: 'commit',
  })
  await google.getByText('Fixture inbox').waitFor()
  await page
    .locator('.gmail-bot-receipt')
    .filter({ hasText: /พบโปรไฟล์เดิม/ })
    .waitFor()
  await page.getByText('ไปผูกบัญชีสตรีมมิง', { exact: true }).click()
  await page.locator('[name=bind_email_id]').waitFor()
  assert.equal(await page.inputValue('[name=bind_email_id]'), emailId)
  await page.getByText('งานที่ส่งมาจากบอท', { exact: true }).click()
  await page.getByText('Netflix-01', { exact: true }).waitFor()
  assert.equal(await page.locator('form.staff-local-form:visible').count(), 0)
  await page.getByRole('button', { name: 'ตั้งค่าอีเมลบัญชีสตรีมมิง', exact: true }).click()
  await page.getByLabel('อีเมล Gmail', { exact: true }).fill(address)
  await page.getByRole('button', { name: 'เพิ่มอีเมล', exact: true }).click()
  if (browserMode) {
    for (let n = 0; n < 100 && launches.length === 2; n++) await page.waitForTimeout(30)
    assert.equal(launches.length, 3)
    assert.equal(launches[0][0], launches[2][0])
    await google.goto(base + '/v1/oauth/google/start' + new URL(launches[2].at(-1)).hash, {
      waitUntil: 'commit',
    })
    await google.getByText('Fixture inbox').waitFor()
  }
  await page.getByText(readyLabel, { exact: false }).waitFor()
  assert.equal(authCount, browserMode ? 0 : 1)
  await page.setViewportSize({ width: 390, height: 840 })
  await page.screenshot({ path: 'test-results/gmail-connected.png', fullPage: true })
  assert.ok(
    await page.locator('html').evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  )
  assert.deepEqual(errors, [])
  console.log(
    browserMode
      ? 'Passed: direct inbox, owner confirmation, same profile, mobile, binding and zero OAuth requests.'
      : 'Passed: one-use consent, same inbox profile, duplicate prevention, mobile and inventory.',
  )
} finally {
  if (appData === undefined) delete process.env.LOCALAPPDATA
  else process.env.LOCALAPPDATA = appData
  await browser?.close()
  await site.close()
  await server.close()
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
}
