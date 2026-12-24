import { it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fixture } from '../support.js'
const fresh = () => ({ requestId: randomUUID() })
const root = '/manual/netflix'
it('restricts real handoff to operators, fixed destinations and a dedicated tenant-specific Chrome profile', async () => {
  const f = await fixture({}, false)
  try {
    const launch = vi.spyOn(f.netflix, 'launch').mockResolvedValue()
    const autofill = vi.spyOn(f.netflix, 'fillEmail').mockResolvedValue('FILLED')
    const login = async (password: string) => {
      const response = await f.call('/session', { password }, '')
      return { cookie: 'bot_session=' + response.cookies[0]!.value }
    }
    const a = await login(f.a.password),
      b = await login(f.b.password)
    const operator = (path: string, body?: unknown, headers = a) =>
      f.call(root + path, body, '', headers)
    const data = { ...fresh(), reference: 'เช่าร้าน-01', email: 'owner@domain.test' }
    expect((await f.call(root)).statusCode).toBe(403)
    expect((await f.call(root + '/open', data)).statusCode).toBe(403)
    expect((await f.call(root + '/open', data, '')).statusCode).toBe(401)
    for (const invalid of [
      { url: 'https://untrusted.invalid' },
      { storeId: f.b.storeId },
      { password: 'ignored' },
      { otp: 'ignored' },
      { reference: '../profile' },
      { email: 'bad' },
    ]) {
      expect((await operator('/open', { ...data, ...invalid })).statusCode).toBe(400)
    }
    expect(launch).not.toHaveBeenCalled()
    const res = await operator('/open', data)
    expect(res.statusCode).toBe(200)
    const account = res.json().profile
    const path = '/' + account.accountId
    expect(account).toMatchObject({ status: 'PENDING', confirmedAt: null, reference: data.reference })
    expect((await operator('/open', data)).json().profile.accountId).toBe(account.accountId)
    expect((await operator('/open', { ...data, ...fresh() })).statusCode).toBe(409)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(res.json().emailFill).toBe('FILLED')
    expect(autofill).toHaveBeenCalledTimes(1)
    expect(autofill.mock.calls[0]![2]).toBe(data.email)
    const args = launch.mock.calls[0]![1]
    expect(args).toContain(
      '--user-data-dir=' + join(f.config.profileRoot, 'manual-netflix', f.a.storeId, account.accountId),
    )
    expect(args.at(-1)).toBe('https://www.netflix.com/login')
    expect(args.join(' ')).not.toMatch(/owner@|remote-debugging|เช่าร้าน/)
    expect((await operator('', undefined, b)).json().profiles).toEqual([])
    for (const act of ['reopen', 'cancel', 'confirm']) {
      expect(
        (
          await operator(
            path + '/' + act,
            { ...fresh(), ...(act === 'confirm' ? { confirmed: true } : {}) },
            b,
          )
        ).statusCode,
      ).toBe(404)
    }
    expect((await operator(path + '/confirm', fresh())).statusCode).toBe(400)
    expect(
      (await operator(path + '/confirm', { ...fresh(), confirmed: true })).json().profile.status,
    ).toBe('CONFIRMED')
    await operator(path + '/reopen', fresh())
    expect(autofill).toHaveBeenCalledTimes(1)
    const reopened = launch.mock.calls.at(-1)![1]
    expect(reopened[0]).toBe(args[0])
    expect(reopened.at(-1)).toBe('https://www.netflix.com/')
    expect((await operator('/open', data, b)).statusCode).toBe(200)
    expect(launch.mock.calls.at(-1)![1][0]).not.toBe(args[0])
    expect(f.db.list(f.a.storeId)).toEqual([])
    expect(f.browsers.count).toBe(0)
  } finally {
    await f.finish()
  }
})
it('allows a private handoff without email, handles failure and cancellation without reporting sign-in', async () => {
  const f = await fixture({}, false)
  try {
    const launch = vi
      .spyOn(f.netflix, 'launch')
      .mockRejectedValueOnce(Error('launch failed'))
      .mockResolvedValue()
    const session = await f.call('/session', { password: f.a.password }, '')
    const call = (path: string, body: unknown) =>
      f.call(root + path, body, '', { cookie: 'bot_session=' + session.cookies[0]!.value })
    const payload = { ...fresh(), reference: 'Netflix-01' }
    expect((await call('/open', payload)).statusCode).toBe(503)
    expect(f.db.manual.list(f.a.storeId)).toEqual([])
    const { profile } = (await call('/open', payload)).json()
    expect(profile.email).toBeNull()
    const path = '/' + profile.accountId
    expect((await call(path + '/cancel', fresh())).json().profile.status).toBe('CANCELLED')
    expect((await call(path + '/reopen', fresh())).json().profile.status).toBe('PENDING')
    const confirmed = (
      await call(path + '/confirm', { ...fresh(), confirmed: true, email: 'local@domain.test' })
    ).json().profile
    expect(confirmed.email).toBe('local@domain.test')
    expect(launch).toHaveBeenCalledTimes(3)
    expect(confirmed.confirmedAt).toBeTypeOf('number')
  } finally {
    await f.finish()
  }
})

it('saves only an email for pending accounts and attempts autofill on the correct next open', async () => {
  const f = await fixture({}, false)
  try {
    vi.spyOn(f.netflix, 'launch').mockResolvedValue()
    const fill = vi.spyOn(f.netflix, 'fillEmail').mockResolvedValue('OCCUPIED')
    const call = async (password: string) => {
      const login = await f.call('/session', { password }, '')
      const headers = { cookie: 'bot_session=' + login.cookies[0]!.value }
      return (p: string, body: unknown) => f.call(root + p, body, '', headers)
    }
    const a = await call(f.a.password),
      b = await call(f.b.password)
    const profile = (await a('/open', { ...fresh(), reference: 'net-1' })).json().profile
    const path = '/' + profile.accountId
    expect(fill).not.toHaveBeenCalled()
    const payload = { ...fresh(), email: 'sample@domain.test' }
    expect((await b(path + '/email', payload)).statusCode).toBe(404)
    expect((await a(path + '/email', { ...payload, password: 'not-supported' })).statusCode).toBe(400)
    expect((await a(path + '/email', payload)).json().profile.email).toBe(payload.email)
    const reopened = (await a(path + '/reopen', fresh())).json()
    expect(reopened.emailFill).toBe('OCCUPIED')
    expect(reopened.profile.status).toBe('PENDING')
    expect(fill.mock.calls.at(-1)?.[2]).toBe(payload.email)
    await a(path + '/email', { ...fresh(), email: null })
    expect((await a(path + '/reopen', fresh())).json().emailFill).toBe('NOT_REQUESTED')
    expect(fill).toHaveBeenCalledTimes(1)
  } finally {
    await f.finish()
  }
})
