import { it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fixture, secret } from '../support.js'
it('keeps the staff bridge disabled by default', async () => {
  const f = await fixture({}, false)
  try {
    expect((await f.call('/staff-assist', {})).statusCode).toBe(404)
  } finally {
    await f.finish()
  }
})
it('assigns one desktop per bot, rejects old claim IDs and trusts only explicit staff confirmation', async () => {
  const storeId = randomUUID(),
    actorId = randomUUID(),
    other = randomUUID(),
    key = secret()
  const f = await fixture({ STAFF_SAAS_STORE_ID: storeId, STAFF_BRIDGE_TOKEN: key }, false)
  try {
    const chrome = vi.spyOn(f.netflix, 'launch').mockResolvedValue()
    const email = vi.spyOn(f.netflix, 'fillEmail').mockResolvedValue('FILLED')
    const session = await f.call('/session', { password: f.a.password }, '')
    const local = (path: string, body?: unknown) =>
      f.call('/manual/netflix' + path, body, '', { cookie: 'bot_session=' + session.cookies[0]!.value })
    const create = async (reference: string) =>
      (
        await local('/open', { requestId: randomUUID(), reference, email: reference + '@example.org' })
      ).json()
    const one = await create('real-one'),
      two = await create('real-two')
    const accountId = one.profile.accountId
    expect(one.delegated).toBe(true)
    expect(one.profile.openedAt).toBeNull()
    expect(chrome).not.toHaveBeenCalled()
    const post = (action: string, payload: Record<string, unknown> = {}, token = key) =>
      f.call('/staff-assist', { action, actorId, storeId, ...payload }, token)
    expect((await post('list', {}, f.a.token)).statusCode).toBe(401)
    expect((await post('list', { storeId: randomUUID() })).statusCode).toBe(403)
    const initial = (await post('list')).json()
    expect(initial.tasks).toHaveLength(2)
    expect(JSON.stringify(initial)).not.toContain('@')
    const first = (await post('claim', { accountId })).json()
    expect(first.claimId).toBeTruthy()
    expect((await post('claim', { accountId: two.profile.accountId, actorId: other })).statusCode).toBe(
      409,
    )
    const task = { accountId, claimId: first.claimId }
    expect((await post('rdp', task)).statusCode).toBe(200)
    expect((await post('complete', { ...task, inventory: true, confirmed: true })).statusCode).toBe(403)
    expect((await post('open', { ...task, actorId: other })).statusCode).toBe(403)
    expect((await post('open', { ...task, url: 'https://example.org' })).statusCode).toBe(400)
    expect((await post('list', { actorId: other })).body).not.toContain(first.claimId)
    expect(
      (await local('/' + accountId + '/confirm', { requestId: randomUUID(), confirmed: true }))
        .statusCode,
    ).toBe(403)
    expect(
      (await local('/' + accountId + '/email', { requestId: randomUUID(), email: null })).statusCode,
    ).toBe(403)
    expect((await post('complete', { ...task, confirmed: true })).statusCode).toBe(409)
    expect((await post('release', task)).statusCode).toBe(200)
    const fresh = (await post('claim', { accountId })).json()
    expect(fresh.claimId).not.toBe(first.claimId)
    expect((await post('rdp', task)).statusCode).toBe(403)
    task.claimId = fresh.claimId
    expect((await post('open', task)).json().emailFill).toBe('FILLED')
    expect(chrome).toHaveBeenCalledTimes(1)
    expect(email.mock.calls[0]![2]).toBe('real-one@example.org')
    expect((await post('complete', task)).statusCode).toBe(400)
    expect((await post('complete', { ...task, confirmed: true })).json().success).toBe(true)
    expect(f.db.manual.get(f.a.storeId, accountId).status).toBe('CONFIRMED')
    expect((await post('rdp', task)).statusCode).toBe(403)
    expect((await post('list')).json().tasks).toHaveLength(1)
  } finally {
    await f.finish()
  }
})

it('uses the linked Gmail scope for both tabs and refuses stale account or claim substitutions', async () => {
  const storeId = randomUUID(),
    actorId = randomUUID(),
    emailId = randomUUID(),
    key = secret()
  const f = await fixture(
    { STAFF_MODE: 'local', STAFF_SAAS_STORE_ID: storeId, STAFF_BRIDGE_TOKEN: key },
    false,
  )
  try {
    vi.stubEnv('LOCALAPPDATA', f.config.root)
    const launch = vi.spyOn(f.netflix, 'launch').mockResolvedValue()
    vi.spyOn(f.netflix, 'fillEmail').mockResolvedValue('FILLED')
    const post = (action: string, data: Record<string, unknown> = {}) =>
      f.call('/staff-assist', { actorId, storeId, action, ...data }, key)
    const address = 'viewer+two@example.org'
    const { accountId } = f.db.manual.create(f.a.storeId, 'Netflix-1', address)
    const listed = (await post('list')).json().tasks[0]
    const mailbox = { emailId, emailDigest: listed.emailDigest }
    expect(listed.emailDigest).toMatch(/^[a-f0-9]{64}$/)
    const start = (mailbox: unknown) => post('start', { requestId: randomUUID(), accountId, mailbox })
    expect((await start({ ...mailbox, profile: '../bad' })).statusCode).toBe(400)
    expect((await start({ ...mailbox, emailDigest: '0'.repeat(64) })).statusCode).toBe(409)
    expect(f.db.manual.claimInfo(f.a.storeId)).toBeUndefined()
    expect(launch).not.toHaveBeenCalled()
    expect((await start(mailbox)).statusCode).toBe(200)
    const scope =
      '--user-data-dir=' + join(f.config.root, 'StreamingRental', 'ChromeProfiles', storeId, emailId)
    const args = launch.mock.calls[0]![1]
    expect(args[0]).toBe(scope)
    expect(args.slice(-3, -1)).toEqual(['--new-window', 'https://www.netflix.com/login'])
    const inbox = new URL(args.at(-1)!)
    expect(inbox.origin).toBe('https://mail.google.com')
    expect(inbox.searchParams.get('authuser')).toBe(address)
    const { claimId } = (await post('list')).json().tasks[0]
    const owned = { accountId, claimId, mailbox }
    expect((await post('inbox', { ...owned, actorId: randomUUID() })).statusCode).toBe(403)
    expect((await post('inbox', { ...owned, claimId: randomUUID() })).statusCode).toBe(403)
    expect(launch).toHaveBeenCalledTimes(1)
    expect((await post('inbox', owned)).statusCode).toBe(200)
    const only = launch.mock.calls[1]![1]
    expect(only[0]).toBe(scope)
    expect(only.slice(-2)).toEqual(['--new-tab', inbox.href])
    expect(only).not.toContain('https://www.netflix.com/login')
    expect(
      (await post('open', { ...owned, mailbox: { ...mailbox, profile: 'Profile 2' } })).statusCode,
    ).toBe(200)
    expect(f.db.manual.chromeLinks(f.a.storeId, storeId)).toEqual([
      { emailId, profile: 'Profile 2', emailHash: mailbox.emailDigest },
    ])
    const mapped = launch.mock.calls[2]![1]
    expect(mapped[0]).toBe('--profile-directory=Profile 2')
    expect(mapped.slice(-2)).toEqual(['https://www.netflix.com/login', inbox.href])
    expect(f.db.manual.get(f.a.storeId, accountId).status).toBe('PENDING')
    expect((await post('release', { accountId, claimId })).statusCode).toBe(200)
    expect((await post('inbox', owned)).statusCode).toBe(403)
    const stale = { accountId, claimId, confirmed: true, inventory: true }
    expect((await post('complete', stale)).statusCode).toBe(403)
    const fresh = (await post('claim', { accountId })).json()
    const confirm = { ...stale, claimId: fresh.claimId }
    expect((await post('complete', confirm)).statusCode).toBe(409)
    expect((await post('open', { ...owned, claimId: fresh.claimId })).statusCode).toBe(200)
    const [first, retry] = await Promise.all([post('complete', confirm), post('complete', confirm)])
    expect(first.json()).toEqual({ success: true, emailDigest: listed.emailDigest })
    expect(retry.json()).toEqual(first.json())
    expect(f.db.manual.get(f.a.storeId, accountId).status).toBe('CONFIRMED')
    expect(f.db.manual.claimInfo(f.a.storeId)).toBeUndefined()
    expect((await post('complete', { ...confirm, actorId: randomUUID() })).statusCode).toBe(409)
    expect((await post('complete', { ...confirm, accountId: randomUUID() })).statusCode).toBe(409)
  } finally {
    vi.unstubAllEnvs()
    await f.finish()
  }
})
