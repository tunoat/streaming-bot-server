import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const saas = resolve(root, '../projects/streaming-rental-saas')
const check = process.argv.includes('--check')
const api = 'http://127.0.0.1:3000'
const bot = 'http://127.0.0.1:4001'
const files = ['.env.local-pin', '.env.staff-local']
const read = (dir, name) => parseEnv(readFileSync(join(dir, name), 'utf8'))
const children = []
async function status(origin) {
  const get = (path) => fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(1800) })
  try {
    const res = await get('/health')
    if (!res.ok) return 'occupied'
    const data = await res.json()
    if (origin === bot) return data.service === 'streaming-bot-server' ? 'ready' : 'occupied'
    if (!data.ok) return 'occupied'
    if (!(await get('/ready')).ok) return 'database'
    const ui = await get('/staff-assist.js')
    const route = await get('/v1/stores/00000000-0000-4000-8000-000000000001/staff-assist')
    return ui.ok && route.status === 401 ? 'ready' : 'occupied'
  } catch (err) {
    return err.cause?.code === 'ECONNREFUSED' ? 'stopped' : 'unavailable'
  }
}
async function ensure(origin, dir, args, env = process.env) {
  let state = await status(origin)
  if (state === 'ready') return
  if (state === 'stopped' && !check) {
    const child = spawn(process.execPath, args, { cwd: dir, env, windowsHide: true, stdio: 'inherit' })
    children.push(child)
    child.once('error', () => {
      process.exitCode = 1
    })
    for (let i = 0; i < 45 && child.exitCode === null && !process.exitCode; i++) {
      await sleep(400)
      state = await status(origin)
      if (state === 'ready') return
      if (state === 'occupied') break
    }
  }
  throw Error(
    origin + ' is ' + state + '. Check local PostgreSQL, the configured ports and the running services.',
  )
}
async function run() {
  if (!existsSync(join(root, 'dist/server.js')))
    throw Error('Run npm.cmd run build in the bot project first.')
  const b = { ...read(root, '.env'), ...process.env }
  const local = { ...Object.assign({}, ...files.map((f) => read(saas, f))), ...process.env }
  const mode = local.GMAIL_ADAPTER ?? 'browser'
  const launchEnv = { ...process.env, GMAIL_ADAPTER: mode }
  if (mode === 'browser') {
    // Reuse existing Chrome mappings without loading Google API credentials into the server.
    const prior = existsSync(join(saas, '.env.gmail-live')) ? read(saas, '.env.gmail-live') : {}
    for (const key of ['NETFLIX_LOCAL_CHROME_ENABLED', 'NETFLIX_CHROME_PROFILE_OVERRIDES']) {
      if (!local[key] && prior[key]) launchEnv[key] = prior[key]
    }
  } else if (mode === 'live') files.unshift('.env.gmail-live')
  const s = { ...local, ...launchEnv }
  if (
    b.STAFF_MODE !== 'local' ||
    s.STAFF_MODE !== 'local' ||
    s.STAFF_BOT_ORIGIN !== bot ||
    b.PORT !== '4001' ||
    s.PORT !== '3000' ||
    b.HOST !== '127.0.0.1' ||
    s.HOST !== '127.0.0.1' ||
    !b.STAFF_SAAS_STORE_ID ||
    b.STAFF_SAAS_STORE_ID !== s.STAFF_SAAS_STORE_ID ||
    !b.STAFF_BRIDGE_TOKEN ||
    b.STAFF_BRIDGE_TOKEN !== s.STAFF_BRIDGE_TOKEN ||
    new URL(s.DATABASE_URL).hostname !== '127.0.0.1'
  )
    throw Error('Check the local-only staff link settings in both projects.')
  await ensure(bot, root, ['dist/server.js'], {
    ...process.env,
    NETFLIX_CHROME_PROFILE_OVERRIDES: s.NETFLIX_CHROME_PROFILE_OVERRIDES,
  })
  await ensure(api, saas, [...files.map((f) => '--env-file=' + f), 'apps/api/server.mjs'], launchEnv)
  console.log('Local staff page ready at ' + api + ' with bot at ' + bot)
  if (check || process.argv.includes('--no-open')) return
  if (children.length) console.log('Leave this window open while using the servers started here.')
  const opener = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', api + '/'], {
    windowsHide: true,
    stdio: 'ignore',
  })
  opener.once('error', () => console.log('Open ' + api + ' in Chrome.'))
}
run().catch((error) => {
  console.error(
    error.message.startsWith('Check ') ||
      error.message.startsWith('Run ') ||
      error.message.startsWith('http://127.0.0.1:')
      ? error.message
      : 'Check local configuration files and Node.js.',
  )
  process.exitCode = 1
})
