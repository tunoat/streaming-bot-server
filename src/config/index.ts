import { existsSync, readFileSync, writeFileSync, mkdirSync, lstatSync } from 'node:fs'
import { join, resolve, relative, isAbsolute } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { parseEnv } from 'node:util'
import { z } from 'zod'

const secret = () => randomBytes(32).toString('base64url')
export function initEnvironment(root = process.cwd()) {
  const file = join(root, '.env')
  let body = readFileSync(existsSync(file) ? file : join(root, '.env.example'), 'utf8')
  const original = body
  const env = parseEnv(body)
  for (const [key, value] of Object.entries({
    STORE_ID: randomUUID(),
    BOT_API_TOKEN: secret(),
    OPERATOR_PASSWORD: secret(),
  })) {
    if (!env[key]) {
      body = body.replace(new RegExp('^' + key + '\\s*=.*$', 'gm'), '')
      body += '\n' + key + '=' + value + '\n'
    }
  }
  if (!existsSync(file) || body !== original) writeFileSync(file, body, { mode: 0o600 })
  return { ...parseEnv(body), ...process.env }
}
const credential = z.string().regex(/^[a-zA-Z0-9_-]{32,128}$/)
const integer = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback)
const tenantSchema = z.object({ storeId: z.uuid(), token: credential, password: credential }).strict()
const schema = z.object({
  HOST: z.literal('127.0.0.1').default('127.0.0.1'),
  PORT: integer(1, 65535, 4001),
  BOT_NAME: z.string().trim().min(1).max(48).default('BOT-01'),
  HEADLESS: z.enum(['true', 'false']).default('false'),
  MAX_CONCURRENT_JOBS: integer(1, 8, 1),
  PROFILE_ROOT: z.string().default('./profiles'),
  DATABASE_PATH: z.string().default('./data/bot.sqlite'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  PROVIDER_MODE: z.literal('mock').default('mock'),
  MAIN_API_URL: z.url().default('http://localhost:3000'),
  STORE_ID: z.uuid(),
  BOT_API_TOKEN: credential,
  OPERATOR_PASSWORD: credential,
  CHROME_PATH: z.string().optional(),
  STAFF_MODE: z.enum(['remote', 'local']).default('remote'),
  STAFF_SAAS_STORE_ID: z.uuid().optional(),
  STAFF_BRIDGE_TOKEN: credential.optional(),
  EXTRA_TENANTS: z.string().default('[]'),
  JOB_TIMEOUT_MS: integer(1000, 86400000, 900000),
  STAFF_STALL_MS: integer(1000, 86400000, 300000),
  OPERATOR_GRACE_MS: integer(1000, 86400000, 60000),
  MAX_RETRIES: integer(0, 5, 2),
})
export function safeDir(base: string, path: string) {
  const full = resolve(base, path),
    rel = relative(base, full)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw Error('UNSAFE_DIRECTORY')
  let current = base
  for (const part of rel.split(/[\\/]/)) {
    current = join(current, part)
    if (!existsSync(current)) mkdirSync(current, { mode: 0o700 })
    const stat = lstatSync(current)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('UNSAFE_DIRECTORY')
  }
  return full
}
export function loadConfig(env: NodeJS.ProcessEnv, root = process.cwd()) {
  const checked = schema.safeParse(env)
  if (!checked.success)
    throw Error(
      'Invalid configuration in ' + checked.error.issues.map((i) => i.path.join('.')).join(', '),
    )
  const e = checked.data
  const tenants = [{ storeId: e.STORE_ID, token: e.BOT_API_TOKEN, password: e.OPERATOR_PASSWORD }]
  try {
    tenants.push(...z.array(tenantSchema).parse(JSON.parse(e.EXTRA_TENANTS)))
  } catch {
    throw Error('Invalid EXTRA_TENANTS')
  }
  if (
    (e.STAFF_MODE === 'local' && !e.STAFF_SAAS_STORE_ID) ||
    !!e.STAFF_SAAS_STORE_ID !== !!e.STAFF_BRIDGE_TOKEN
  )
    throw Error('Invalid staff bridge configuration')
  const keys = tenants.flatMap((t) => [t.token, t.password])
  if (e.STAFF_BRIDGE_TOKEN) keys.push(e.STAFF_BRIDGE_TOKEN)
  if (
    new Set(keys).size !== keys.length ||
    new Set(tenants.map((t) => t.storeId.toLowerCase())).size !== tenants.length
  )
    throw Error('Duplicate tenant credentials')
  for (const t of tenants) t.storeId = t.storeId.toLowerCase()
  const profileRoot = safeDir(root, e.PROFILE_ROOT)
  const database = resolve(root, e.DATABASE_PATH)
  if (
    !database.endsWith('.sqlite') ||
    !relative(root, database) ||
    relative(root, database).startsWith('..') ||
    isAbsolute(relative(root, database))
  )
    throw Error('Invalid DATABASE_PATH')
  safeDir(root, relative(root, resolve(database, '..')))
  if (existsSync(database) && lstatSync(database).isSymbolicLink()) throw Error('Invalid database link')
  return {
    root,
    tenants,
    host: e.HOST,
    port: e.PORT,
    botName: e.BOT_NAME,
    headless: e.HEADLESS === 'true',
    maxJobs: e.MAX_CONCURRENT_JOBS,
    profileRoot,
    database,
    logDir: safeDir(root, 'logs'),
    logLevel: e.LOG_LEVEL,
    chromePath: e.CHROME_PATH,
    localAppData: env.LOCALAPPDATA,
    chromeOverrides: env.NETFLIX_CHROME_PROFILE_OVERRIDES,
    staff:
      e.STAFF_SAAS_STORE_ID && e.STAFF_BRIDGE_TOKEN
        ? {
            saasStore: e.STAFF_SAAS_STORE_ID.toLowerCase(),
            mode: e.STAFF_MODE,
            key: e.STAFF_BRIDGE_TOKEN,
            store: e.STORE_ID.toLowerCase(),
          }
        : undefined,
    timeout: e.JOB_TIMEOUT_MS,
    stall: e.STAFF_STALL_MS,
    grace: e.OPERATOR_GRACE_MS,
    retries: e.MAX_RETRIES,
    origin: 'http://' + e.HOST + ':' + e.PORT,
  }
}
export type Config = ReturnType<typeof loadConfig>
