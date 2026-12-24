import { beforeEach, afterEach, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { fixture, input } from '../support.js'
let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  f = await fixture({}, false)
})
afterEach(async () => {
  await f.finish()
})
it('protects APIs, validates origins and gives correlated errors', async () => {
  const id = randomUUID()
  expect((await f.call('/health', undefined, '')).json().status).toBe('ok')
  for (const path of ['/status', '/jobs', '/jobs/' + id]) {
    const response = await f.call(path, undefined, 'wrong', { 'x-request-id': id })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({
      success: false,
      requestId: id,
      error: { code: 'UNAUTHORIZED' },
    })
  }
  expect(
    (await f.call('/status', undefined, f.a.token, { origin: 'https://wrong.invalid' })).statusCode,
  ).toBe(403)
  expect(
    (await f.call('/jobs', input(f.a.storeId), f.a.token, { host: 'evil.invalid' })).statusCode,
  ).toBe(403)
  expect((await f.call('/jobs/not-uuid')).statusCode).toBe(400)
  expect((await f.call('/jobs', { ...input(f.a.storeId), email: 'demo@real.dev' })).statusCode).toBe(400)
  expect((await f.call('/jobs', { ...input(f.a.storeId), url: 'file:///secret' })).statusCode).toBe(400)
  expect((await f.call('/.env')).statusCode).toBe(404)
})
it('uses one-use local login, HttpOnly cookies and revocable sessions', async () => {
  const link = await f.call('/session/launch', {}),
    path = '/session/open?code=' + link.json().code
  const login = await f.call(path, undefined, '')
  expect(login.statusCode).toBe(302)
  expect(login.headers['set-cookie']).toContain('HttpOnly')
  expect((await f.call(path, undefined, '')).statusCode).toBe(401)
  const headers = { cookie: 'bot_session=' + login.cookies[0]!.value }
  expect((await f.call('/status', undefined, '', headers)).json().storeId).toBe(f.a.storeId)
  expect((await f.call('/session/launch', {}, '', headers)).statusCode).toBe(403)
  await f.call('/session/logout', {}, '', headers)
  expect((await f.call('/status', undefined, '', headers)).statusCode).toBe(401)
  for (const path of ['/dashboard', '/assets/app.js', '/mock']) {
    const response = await f.call(path, undefined, '')
    expect(response.body).not.toContain(f.a.token)
    expect(response.body).not.toContain(f.a.password)
  }
})
it('rate limits failed logins', async () => {
  for (let i = 0; i < 10; i++)
    expect((await f.call('/session', { password: 'bad' }, '')).statusCode).toBe(401)
  expect((await f.call('/session', { password: 'bad' }, '')).statusCode).toBe(429)
})
it('scopes create, list, read, status, retries and cancellations by tenant', async () => {
  const payload = input(f.a.storeId)
  const first = await f.call('/bindAccount', payload)
  expect(first.statusCode).toBe(202)
  const id = first.json().jobId
  expect((await f.call('/jobs', payload)).json().jobId).toBe(id)
  expect((await f.call('/jobs', { ...payload, email: 'other@example.com' })).statusCode).toBe(409)
  expect((await f.call('/bindAccount', payload, f.b.token)).statusCode).toBe(403)
  expect((await f.call('/jobs', undefined, f.b.token)).json().jobs).toEqual([])
  expect((await f.call('/status', undefined, f.b.token)).json().counts.QUEUED).toBe(0)
  const url = '/jobs/' + id
  expect((await f.call(url, undefined, f.b.token)).statusCode).toBe(404)
  const body = { requestId: randomUUID() }
  for (const action of ['cancel', 'resume', 'assist'])
    expect((await f.call(url + '/' + action, body, f.b.token)).statusCode).toBe(404)
  expect((await f.call(url + '/cancel', body)).json().status).toBe('CANCELLED')
  expect((await f.call(url + '/cancel', body)).json().status).toBe('CANCELLED')
  expect((await f.call(url + '/resume', body)).statusCode).toBe(409)
  expect((await f.call(url)).json().history).toHaveLength(2)
})
