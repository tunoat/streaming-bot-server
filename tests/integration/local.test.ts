import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { fixture, secret } from '../support.js'
it('binds locally once with the supplied email, no RDP, then waits for staff and updates both views', async () => {
  const storeId = randomUUID(),
    actorId = randomUUID(),
    token = secret()
  const f = await fixture(
    { STAFF_MODE: 'local', STAFF_BRIDGE_TOKEN: token, STAFF_SAAS_STORE_ID: storeId },
    false,
  )
  try {
    const launch = vi.spyOn(f.netflix, 'launch').mockResolvedValue()
    const fill = vi.spyOn(f.netflix, 'fillEmail').mockResolvedValue('FILLED')
    const post = (action: string, params: Record<string, unknown> = {}) =>
      f.call('/staff-assist', { storeId, actorId, action, ...params }, token)
    const input = { requestId: randomUUID(), reference: 'Local-01', email: 'local@domain.test' }
    for (const extra of [
      { password: 'ignored' },
      { otp: 'ignored' },
      { url: 'https://invalid.test' },
      { reference: '../other' },
    ]) {
      expect((await post('bind', { ...input, ...extra })).statusCode).toBe(400)
    }
    const first = await post('bind', input)
    expect(first.statusCode).toBe(200)
    expect((await post('bind', input)).json()).toEqual(first.json())
    expect(launch).toHaveBeenCalledTimes(1)
    expect(fill.mock.calls[0]?.[2]).toBe(input.email)
    const list = (await post('list')).json()
    expect(list.mode).toBe('local')
    expect(list.tasks[0].opened).toBe(true)
    expect(JSON.stringify(list)).not.toContain(input.email)
    const { claimId, accountId } = list.tasks[0]
    expect((await post('rdp', { claimId, accountId })).statusCode).toBe(403)
    expect((await post('bind', { requestId: randomUUID(), reference: 'second' })).statusCode).toBe(409)
    expect(f.db.manual.list(f.a.storeId)).toHaveLength(1)
    expect(
      (await post('complete', { claimId, accountId, confirmed: true, actorId: randomUUID() }))
        .statusCode,
    ).toBe(403)
    expect((await post('complete', { claimId, accountId, confirmed: true })).statusCode).toBe(200)
    expect((await post('list')).json().completed[0].reference).toBe('Local-01')
    expect(f.db.manual.get(f.a.storeId, accountId).status).toBe('CONFIRMED')
    const other = f.db.manual.create(f.a.storeId, 'existing')
    const start = await post('start', { accountId: other.accountId, requestId: randomUUID() })
    expect(start.json().accountId).toBe(other.accountId)
    expect(launch).toHaveBeenCalledTimes(2)
    expect(fill).toHaveBeenCalledTimes(1)
  } finally {
    await f.finish()
  }
})
it('rejects local start and bind actions on a remote installation', async () => {
  const storeId = randomUUID(),
    actorId = randomUUID(),
    token = secret()
  const f = await fixture({ STAFF_BRIDGE_TOKEN: token, STAFF_SAAS_STORE_ID: storeId }, false)
  try {
    for (const command of [
      { action: 'bind', reference: 'local' },
      { action: 'start', accountId: randomUUID() },
    ])
      expect(
        (await f.call('/staff-assist', { ...command, actorId, storeId, requestId: randomUUID() }, token))
          .statusCode,
      ).toBe(403)
    expect(f.db.manual.list(f.a.storeId)).toEqual([])
  } finally {
    await f.finish()
  }
})
