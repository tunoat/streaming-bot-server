import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { fixture, input, until } from '../support.js'
async function waiting(f: Awaited<ReturnType<typeof fixture>>) {
  const data = input(f.a.storeId)
  const { jobId } = (await f.call('/jobs', data)).json()
  await until(() => f.db.get(data.storeId, jobId).status === 'WAITING_FOR_STAFF')
  return f.db.get(data.storeId, jobId)
}
it('uses unique persistent profile data, enforces limits and rejects unsafe URLs', async () => {
  const f = await fixture({ MAX_CONCURRENT_JOBS: '2' })
  try {
    const a = f.a.storeId,
      b = f.b.storeId,
      account = randomUUID()
    const manager = f.browsers
    expect(() => manager.profile(a, '../bad')).toThrow()
    expect(manager.profile(a, account)).not.toBe(manager.profile(b, account))
    const first = await manager.open(a, account, null)
    await first.goto(f.config.origin + '/mock')
    await first.evaluate(() => localStorage.setItem('isolation', 'marker'))
    await expect(manager.open(a, account, null)).rejects.toThrow('PROFILE_IN_USE')
    const second = await manager.open(b, account, null)
    await second.goto(f.config.origin + '/mock')
    expect(await second.evaluate(() => localStorage.getItem('isolation'))).toBeNull()
    await expect(manager.open(a, randomUUID(), null)).rejects.toThrow('BROWSER_LIMIT')
    expect(manager.allowed('https://outside.invalid/mock')).toBe(false)
    expect(manager.allowed(f.config.origin + '/dashboard')).toBe(false)
    expect(
      await second.evaluate(() =>
        fetch('/health').then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(false)
    await manager.close(a, account)
    const reopened = await manager.open(a, account, null)
    await reopened.goto(f.config.origin + '/mock')
    expect(await reopened.evaluate(() => localStorage.getItem('isolation'))).toBe('marker')
  } finally {
    await f.finish()
  }
})
it('flags stalled staff, recovers a lost operator, checks the screen before resume and cancels in progress', async () => {
  const f = await fixture({ STAFF_STALL_MS: '1000', OPERATOR_GRACE_MS: '1000' })
  try {
    const store = f.a.storeId
    f.engine.presence.online(store, 'test')
    const j = await waiting(f)
    const read = () => f.db.get(store, j.jobId)
    const page = f.browsers.page(store, j.accountId)!
    await until(() => read().stalled)
    f.engine.presence.offline(store, 'test')
    await until(() => read().status === 'RECOVERY_REQUIRED')
    expect(f.browsers.count).toBe(1)
    expect(() => f.db.create(input(store, { accountId: j.accountId }), 'dup')).toThrow('ACCOUNT_BUSY')
    await expect(f.engine.action(store, j.jobId, 'resume')).rejects.toThrow('VERIFICATION_REQUIRED')
    f.engine.presence.online(store, 'test')
    await page.locator('#verify-email').click()
    expect((await f.engine.action(store, j.jobId, 'resume')).checkpoint).toBe('PROFILE')
    const response = await f.call('/jobs/' + j.jobId + '/cancel', { requestId: randomUUID() })
    expect(response.json().status).toBe('CANCELLED')
    expect(f.browsers.count).toBe(0)
    expect(page.isClosed()).toBe(true)
  } finally {
    await f.finish()
  }
})
it('retains an uncertain lock after Chrome exits and requires explicit confirmation', async () => {
  const f = await fixture()
  try {
    const j = await waiting(f)
    await f.browsers.page(j.storeId, j.accountId)!.context().close()
    await until(() => f.db.get(j.storeId, j.jobId).status === 'RECOVERY_REQUIRED')
    await expect(f.engine.action(j.storeId, j.jobId, 'cancel')).rejects.toThrow(
      'CONFIRM_CLOSED_REQUIRED',
    )
    expect((await f.engine.action(j.storeId, j.jobId, 'cancel', true)).status).toBe('CANCELLED')
  } finally {
    await f.finish()
  }
})
it('retains a timed-out profile lock and records heartbeat', async () => {
  const f = await fixture({ JOB_TIMEOUT_MS: '9500' })
  try {
    const j = await waiting(f)
    f.engine.tick(Date.now() + 6000)
    expect(f.db.get(j.storeId, j.jobId).heartbeatAt).toBeGreaterThan(j.heartbeatAt!)
    f.engine.tick(Date.now() + 11000)
    expect(f.db.get(j.storeId, j.jobId).error).toBe('TIMEOUT')
    expect(f.browsers.count).toBe(1)
    await f.engine.action(j.storeId, j.jobId, 'cancel', true)
  } finally {
    await f.finish()
  }
})
