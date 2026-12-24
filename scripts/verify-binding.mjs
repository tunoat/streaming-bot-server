// Full local owner/staff confirmation check. Use a disposable migrated database.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { buildServer } from '../dist/api/app.js'
import { loadConfig } from '../dist/config/index.js'

const shop = resolve(process.argv[2] ?? '../projects/streaming-rental-saas')
const database = new URL(process.env.TEST_DATABASE_URL)
const target = new URL(process.env.DATABASE_URL)
assert.equal(process.env.NODE_ENV, 'test')
assert.equal(database.hostname, '127.0.0.1')
assert.equal(database.pathname, '/gmail_fixture')
assert.equal(database.port, process.env.FIXTURE_PORT)
assert.notEqual(database.port, '55432')
assert.equal(target.host, database.host)
assert.equal(target.pathname, database.pathname)
const { Pool } = createRequire(join(shop, 'package.json'))('pg')
const db = new Pool({ connectionString: database.href })
const portServer = createServer()
await new Promise((resolve) => portServer.listen(0, '127.0.0.1', resolve))
const port = portServer.address().port
await new Promise((resolve) => portServer.close(resolve))
const out = fileURLToPath(new URL('../test-results/', import.meta.url))
mkdirSync(out, { recursive: true })
const tmp = mkdtempSync(join(out, 'bind-'))
const secret = () => randomBytes(32).toString('base64url')
const storeId = randomUUID()
const botStore = randomUUID()
const shared = { STAFF_MODE: 'local', STAFF_SAAS_STORE_ID: storeId, STAFF_BRIDGE_TOKEN: secret() }
const cfg = loadConfig(
  {
    ...shared,
    HEADLESS: 'true',
    STORE_ID: botStore,
    PORT: String(port),
    BOT_API_TOKEN: secret(),
    OPERATOR_PASSWORD: secret(),
    LOG_LEVEL: 'silent',
  },
  tmp,
)
Object.assign(process.env, shared, {
  HOST: '127.0.0.1',
  PORT: '3000',
  GMAIL_ADAPTER: 'browser',
  LOCALAPPDATA: tmp,
  NETFLIX_CHROME_PROFILE_OVERRIDES: '{}',
  STAFF_BOT_ORIGIN: cfg.origin,
  PROFILE_PIN_KEY: randomBytes(32).toString('hex'),
})
const api = (name) => import(pathToFileURL(join(shop, 'apps/api/' + name + '.mjs')).href)
const { appServer } = await api('server')
const { pool, passwordHash } = await api('db')
const bot = await buildServer(cfg)
const app = await appServer()
let browser
try {
  await bot.listen()
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const launches = []
  bot.netflix.launch = async (_exe, args) => {
    launches.push(args)
  }
  bot.netflix.fillEmail = async () => 'FILLED'
  browser = await chromium.launch({ headless: true, executablePath: bot.browsers.executable })
  await db.query("INSERT INTO stores(id,name) VALUES($1,'Automatic inventory test')", [storeId])
  for (const role of ['OWNER', 'STAFF']) {
    const username = 'operator-' + randomUUID()
    const password = secret()
    const email = role.toLowerCase() + '@example.invalid'
    const user = randomUUID()
    await db.query('INSERT INTO users(id,username,password_hash) VALUES($1,$2,$3)', [
      user,
      username,
      await passwordHash(password),
    ])
    await db.query('INSERT INTO memberships VALUES($1,$2,$3)', [storeId, user, role])
    await db.query(
      'INSERT INTO streaming_email_addresses(store_id,email,gmail_browser_confirmed_at) VALUES($1,$2,now())',
      [storeId, email],
    )
    const task = bot.db.manual.create(botStore, 'Verify-' + role, email)
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    await page.route('**/*', (r) =>
      new URL(r.request().url()).origin === base ? r.continue() : r.abort(),
    )
    page.on('pageerror', (e) => console.error('UI error', e.name))
    page.on('response', (r) => {
      if (r.status() >= 400) console.error('HTTP', r.status(), new URL(r.url()).pathname)
    })
    page.on('dialog', (d) => d.accept())
    await page.goto(base)
    await page.fill('#credentials [name=username]', username)
    await page.fill('#credentials [name=password]', password)
    await page.click('#credentials button')
    await page.locator('#navigation').getByRole('button', { name: 'บัญชีสตรีมมิง', exact: true }).click()
    await page.getByText('งานที่ส่งมาจากบอท', { exact: true }).click()
    await page.locator('[data-action=complete]:enabled').click()
    await page.getByText('ผูกบัญชี Netflix และสร้าง 5 โปรไฟล์ในร้านแล้ว', { exact: true }).waitFor()
    assert.ok((await page.locator('#view h1').innerText()).includes(email))
    assert.equal(await page.locator('.inventory-profile').count(), 5)
    assert.equal(await page.locator('.inventory-profile .ready').count(), 4)
    assert.equal(bot.db.manual.get(botStore, task.accountId).status, 'CONFIRMED')
    assert.equal(bot.db.manual.claimInfo(botStore), undefined)
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM accounts WHERE store_id=$1 AND email=$2 AND platform='netflix'",
          [storeId, email],
        )
      ).rows[0].n,
      1,
    )
    console.log(role, 'one click created one account and five profiles and navigated to the account.')
    await page.close()
  }
  assert.equal(launches.length, 2)
} finally {
  await browser?.close()
  await app.close()
  await bot.close()
  await pool.end()
  await db.end()
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
}
