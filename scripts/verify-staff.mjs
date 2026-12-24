// Optional integration check against an adjacent SaaS checkout. No live database or remote host.
import { readFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { buildServer } from '../dist/api/app.js'
import { loadConfig } from '../dist/config/index.js'
const localMode = process.argv.includes('--local')
const mode = localMode ? 'local' : 'remote'
const root = resolve(process.argv[2] ?? '../projects/streaming-rental-saas')
const { registerStaffAssist } = await import(pathToFileURL(join(root, 'apps/api/staff-assist.mjs')).href)
const sock = createServer()
await new Promise((ok) => sock.listen(0, '127.0.0.1', ok))
const port = sock.address().port
await new Promise((ok) => sock.close(ok))
const secret = () => randomBytes(32).toString('base64url')
const storeId = randomUUID(),
  actorId = randomUUID()
const out = resolve('test-results')
mkdirSync(out, { recursive: true })
const dir = mkdtempSync(join(out, 'staff-'))
const cfg = loadConfig(
  {
    PORT: String(port),
    STAFF_MODE: mode,
    HEADLESS: 'true',
    BOT_API_TOKEN: secret(),
    OPERATOR_PASSWORD: secret(),
    STORE_ID: randomUUID(),
    STAFF_SAAS_STORE_ID: storeId,
    STAFF_BRIDGE_TOKEN: secret(),
  },
  dir,
)
const server = await buildServer(cfg)
let launched = 0
server.netflix.launch = async (exe, args) => {
  assert.equal(exe, server.browsers.executable)
  assert.equal(args.at(-1), 'https://www.netflix.com/login')
  assert.ok(args[0].startsWith('--user-data-dir=' + dir))
  launched++
}
let fills = 0
server.netflix.fillEmail = async (_exe, _dir, address) => {
  assert.equal(address, 'test@example.org')
  fills++
  return 'FILLED'
}
const routes = new Map()
const pairedEmail = 'viewer+paired@example.org'
const pairedId = randomUUID()
let verified = false
const previousLocalData = process.env.LOCALAPPDATA
const options = {
  STAFF_MODE: mode,
  STAFF_BOT_ORIGIN: cfg.origin,
  STAFF_SAAS_STORE_ID: storeId,
  STAFF_RDP_HOST: 'bot01.corp.test',
  STAFF_BRIDGE_TOKEN: cfg.staff.key,
}
registerStaffAssist((method, path, handler) => routes.set(method + ' ' + path, handler), options)
async function call(path, body, role = localMode ? 'OWNER' : 'STAFF', client = {}, actingId = actorId) {
  const [base, accountId, action] = path.split('/')
  assert.equal(base, 'staff-assist')
  const fn = routes.get(
    (body ? 'POST' : 'GET') +
      ' /v1/stores/:storeId/staff-assist' +
      (accountId === 'bind' ? '/bind' : action ? '/:accountId/' + action : ''),
  )
  assert.ok(fn)
  const q = async (sql, values) => {
    if (sql.includes('FROM streaming_email_addresses')) {
      assert.deepEqual(values, [storeId, createHash('sha256').update(pairedEmail).digest('hex')])
      return {
        rows: [
          { id: pairedId, email: pairedEmail, gmail_browser_confirmed_at: verified ? new Date() : null },
        ],
      }
    }
    return { rows: sql.includes('FROM memberships') ? [{ role }] : [{ ok: 1 }] }
  }
  return fn(
    q,
    { id: actingId },
    {
      params: { storeId, accountId },
      body,
      ip: '127.0.0.1',
      headers: { host: '127.0.0.1:3000' },
      ...client,
    },
  )
}
let browser
try {
  await server.listen()
  if (localMode) {
    assert.equal((await call('staff-assist')).mode, 'local')
    for (const client of [
      { ip: '192.0.2.2' },
      { headers: { host: 'bad.test' } },
      { headers: { host: 'localhost', 'x-forwarded-for': '127.0.0.1' } },
      { headers: { host: 'localhost', origin: 'http://bad.test' } },
    ]) {
      await assert.rejects(call('staff-assist', undefined, 'OWNER', client), (e) => e.statusCode === 403)
    }
  } else await assert.rejects(call('staff-assist', undefined, 'OWNER'), (e) => e.statusCode === 403)
  await assert.rejects(call('staff-assist', undefined, 'UNRELATED'), (e) => e.statusCode === 403)
  assert.equal((await call('staff-assist', undefined, 'HEAD_STAFF')).enabled, true)
  options.STAFF_RDP_HOST = 'bad.test\r\nusername:s:other'
  assert.equal((await call('staff-assist')).enabled, localMode)
  options.STAFF_RDP_HOST = 'bot01.corp.test'
  browser = await chromium.launch({ headless: true, executablePath: server.browsers.executable })
  const local = await browser.newPage()
  local.setDefaultTimeout(8000)
  await local.goto(cfg.origin + '/dashboard')
  await local.locator('[name=password]').fill(cfg.tenants[0].password)
  await local.locator('#signin button').click()
  await local.locator('#bind').click()
  await local.locator('#start').click()
  await local.getByText('รอรับงาน', { exact: true }).waitFor()
  assert.equal(await local.locator('[data-action=nf-confirm]').count(), 0)
  assert.equal(launched, 0)
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  await page.route('https://staff.test/**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname
    if (path.startsWith('/staff-assist/') || path === '/staff-assist') {
      const result = await call(path.slice(1), req.method() === 'POST' ? req.postDataJSON() : undefined)
      await route.fulfill({ json: result })
      return
    }
    if (path === '/staff-assist.js' || path === '/i18n.js') {
      await route.fulfill({
        contentType: 'application/javascript',
        body: readFileSync(join(root, 'apps/admin-web', path.slice(1))),
      })
      return
    }
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><main></main><script type="module">import {staffAssist} from "./staff-assist.js";const view=document.querySelector("main");const element=(tag,text,parent)=>{const node=document.createElement(tag);node.textContent=text??"";parent.append(node);return node};const shop=(path,body)=>fetch("/"+path,body?{method:"POST",body:JSON.stringify(body)}:{}).then(r=>r.json());await staffAssist({view,element,shop,current:()=>true,embedded:location.search.includes("paired"),schedule:fn=>{globalThis.poll=fn}})</script>',
    })
  })
  page.on('dialog', (dialog) => dialog.accept())
  await page.goto('https://staff.test/')
  if (localMode) {
    await page.getByRole('heading', { name: 'งานยืนยันบัญชี', exact: true }).waitFor()
    const staffId = randomUUID()
    const asStaff = (path, body) => call(path, body, 'STAFF', {}, staffId)
    const pending = (await asStaff('staff-assist')).tasks[0]
    const prefix = 'staff-assist/' + pending.accountId + '/'
    await asStaff(prefix + 'claim', {})
    const staffTask = (await asStaff('staff-assist')).tasks[0]
    const ownerView = (await call('staff-assist')).tasks[0]
    assert.equal(ownerView.claimed, true)
    assert.equal(ownerView.mine, false)
    assert.equal(ownerView.claimId, undefined)
    await page.reload()
    await page.getByText(/มีคนรับงานนี้แล้ว/).waitFor()
    assert.equal(await page.locator('[data-action]').count(), 0)
    await assert.rejects(
      call(prefix + 'start', { requestId: randomUUID() }),
      (e) => e.errorCode === 'DESKTOP_BUSY',
    )
    for (const action of ['release', 'complete']) {
      await assert.rejects(
        call(prefix + action, {
          claimId: staffTask.claimId,
          ...(action === 'complete' ? { confirmed: true } : {}),
        }),
        (e) => e.errorCode === 'CLAIM_REQUIRED',
      )
    }
    await asStaff(prefix + 'release', { claimId: staffTask.claimId })
    await page.reload()
    await page.locator('[data-action=start]').click()
    await page.locator('[data-action=complete]').waitFor()
    assert.equal(await page.locator('[data-action=rdp]').count(), 0)
    assert.equal((await call('staff-assist')).tasks[0].mine, true)
    assert.equal((await asStaff('staff-assist')).tasks[0].claimId, undefined)
    assert.equal(launched, 1)
    await page.locator('[data-action=complete]').click()
    await page.getByText('ยังไม่มีงานรอยืนยัน', { exact: true }).waitFor()
    await page.locator('[name=reference]').fill('Local-02')
    await page.locator('[name=email]').fill('test@example.org')
    await page.locator('form button[type=submit]').click()
    await page.locator('[data-action=complete]').waitFor()
    await page.getByText(/กรอกอีเมลแล้ว/).waitFor()
    assert.equal(launched, 2)
    assert.equal(fills, 1)
    assert.equal((await call('staff-assist')).completed.length, 1)
    await page.locator('[data-action=complete]').click()
    await page.getByText('ยังไม่มีงานรอยืนยัน', { exact: true }).waitFor()
    await page.getByText(/Local-02 · /).waitFor()
    assert.equal((await call('staff-assist')).completed.length, 2)
    options.GMAIL_ADAPTER = 'browser'
    options.LOCALAPPDATA = dir
    process.env.LOCALAPPDATA = dir
    const task = server.db.manual.create(cfg.tenants[0].storeId, 'Paired-01', pairedEmail)
    const callPath = 'staff-assist/' + task.accountId + '/'
    const pairedArgs = []
    server.netflix.launch = async (_exe, args) => {
      pairedArgs.push(args)
    }
    server.netflix.fillEmail = async (_exe, _dir, email) => {
      assert.equal(email, pairedEmail)
      return 'FILLED'
    }
    await assert.rejects(
      call(callPath + 'start', { requestId: randomUUID() }),
      (e) => e.errorCode === 'MAILBOX_UNCONFIRMED',
    )
    assert.equal((await call('staff-assist')).busy, false)
    assert.equal(pairedArgs.length, 0)
    verified = true
    await page.goto('https://staff.test/?paired')
    await page.locator('[data-action=inbox]').waitFor()
    assert.equal(pairedArgs.length, 1)
    const chromeScope =
      '--user-data-dir=' + join(dir, 'StreamingRental', 'ChromeProfiles', storeId, pairedId)
    assert.equal(pairedArgs[0][0], chromeScope)
    assert.equal(pairedArgs[0].at(-2), 'https://www.netflix.com/login')
    const gmail = new URL(pairedArgs[0].at(-1))
    assert.equal(gmail.origin, 'https://mail.google.com')
    assert.equal(gmail.searchParams.get('authuser'), pairedEmail)
    const owned = (await call('staff-assist')).tasks[0]
    assert.ok(owned.mine && owned.opened)
    assert.equal(owned.emailDigest, undefined)
    await assert.rejects(
      asStaff(callPath + 'inbox', { claimId: owned.claimId }),
      (e) => e.errorCode === 'CLAIM_REQUIRED',
    )
    await assert.rejects(
      call(callPath + 'inbox', { claimId: owned.claimId, profile: 'Default' }),
      (e) => e.errorCode === 'INVALID_REQUEST',
    )
    await page.evaluate(async () => {
      await globalThis.poll()
      await globalThis.poll()
    })
    assert.equal(pairedArgs.length, 1)
    await page.locator('[data-action=inbox]').click()
    await page.getByText(/สั่งเปิด Gmail ในโปรไฟล์เดิม/).waitFor()
    assert.equal(pairedArgs.length, 2)
    assert.equal(pairedArgs[1][0], chromeScope)
    assert.deepEqual(pairedArgs[1].slice(-2), ['--new-tab', gmail.href])
    assert.ok(!pairedArgs[1].includes('https://www.netflix.com/login'))
    await page.locator('[data-action=open]').click()
    await page.getByText(/สั่งเปิด Netflix และ Gmail/).waitFor()
    assert.deepEqual(pairedArgs[2], pairedArgs[0])
    await call(callPath + 'release', { claimId: owned.claimId })
    server.db.manual.create(cfg.tenants[0].storeId, 'Paired-02', 'other@example.org')
    await page.reload()
    await page.getByText('Paired-02', { exact: true }).waitFor()
    assert.equal(await page.locator('[data-action=start]').count(), 2)
    assert.equal((await call('staff-assist')).busy, false)
    assert.equal(pairedArgs.length, 3)
    console.log(
      'Passed: paired launch, Gmail-only, manual selection, no repeat on poll, actor and mailbox checks.',
    )
    console.log(
      'Passed: local owner and staff handoff, claim isolation, existing and new tasks, simulated Chrome and email handoff, confirmation history.',
    )
  } else {
    await page.getByText('รับงาน', { exact: true }).click()
    await local.getByText('มีผู้รับงานแล้ว', { exact: true }).waitFor()
    const pending = page.waitForEvent('download')
    await page.getByText('1. ดาวน์โหลด Remote Desktop', { exact: true }).click()
    const download = await pending
    const file = readFileSync(await download.path(), 'utf16le')
    assert.match(file, /full address:s:bot01\.corp\.test\r\n/)
    assert.match(file, /prompt for credentials:i:1/)
    assert.doesNotMatch(file, /password|username|token|@/i)
    await page.getByText('2. เปิด Netflix บนเครื่องบอท', { exact: true }).click()
    await page.getByText('3. ยืนยันว่าเข้าแล้ว', { exact: true }).click()
    await page.getByText('ยังไม่มีงานรอยืนยัน', { exact: true }).waitFor()
    assert.equal(launched, 1)
    assert.equal(server.db.manual.list(cfg.tenants[0].storeId)[0].status, 'CONFIRMED')
    console.log(
      'Passed: SaaS role and host checks, staff-only claim, RDP download, simulated Chrome handoff, completion.',
    )
  }
} finally {
  if (previousLocalData === undefined) delete process.env.LOCALAPPDATA
  else process.env.LOCALAPPDATA = previousLocalData
  await browser?.close()
  await server.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
