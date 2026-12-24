import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve, join } from 'node:path'
import { loadConfig } from '../src/config/index.js'
import { buildServer } from '../src/api/app.js'
import type { JobInput } from '../src/types/index.js'
export const secret = () => randomBytes(32).toString('base64url')
export const tenant = () => ({ storeId: randomUUID(), token: secret(), password: secret() })
export const input = (storeId: string, fields: Partial<JobInput> = {}): JobInput => ({
  storeId,
  requestId: randomUUID(),
  accountId: randomUUID(),
  email: randomUUID() + '@example.com',
  provider: 'MOCK',
  type: 'BIND_ACCOUNT',
  priority: 0,
  ...fields,
})
export function temp() {
  const root = resolve('test-results')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'case-'))
  return {
    dir,
    remove: () => {
      if (dir.startsWith(root + '\\case-') || dir.startsWith(root + '/case-'))
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
  }
}
async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('NO_PORT')
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return address.port
}
export async function fixture(options: NodeJS.ProcessEnv = {}, start = true) {
  const a = tenant(),
    b = tenant(),
    root = temp()
  const config = loadConfig(
    {
      PORT: String(await freePort()),
      LOG_LEVEL: 'silent',
      HEADLESS: 'true',
      STORE_ID: a.storeId,
      BOT_API_TOKEN: a.token,
      OPERATOR_PASSWORD: a.password,
      EXTRA_TENANTS: JSON.stringify([b]),
      ...options,
    },
    root.dir,
  )
  const bot = await buildServer(config)
  if (start) await bot.listen()
  else await bot.app.ready()
  const call = (path: string, body?: unknown, token = a.token, headers: Record<string, string> = {}) =>
    bot.app.inject({
      method: body === undefined ? 'GET' : 'POST',
      url: path,
      headers: {
        host: '127.0.0.1:' + config.port,
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    })
  async function finish() {
    await bot.close()
    root.remove()
  }
  return { ...bot, config, a, b, call, finish, root }
}
export async function until<T>(fn: () => T | Promise<T>, ms = 14000) {
  const end = Date.now() + ms
  do {
    const value = await fn()
    if (value) return value as NonNullable<T>
    await new Promise((resolve) => setTimeout(resolve, 80))
  } while (Date.now() < end)
  throw Error('Timed out waiting for condition')
}
