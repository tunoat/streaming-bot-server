import { it, expect, vi } from 'vitest'
import { fixture, input, until } from '../support.js'
import { AppError } from '../../src/utils/errors.js'
it('performs a transient retry, records failure and frees the reservation', async () => {
  const f = await fixture({ MAX_RETRIES: '1' })
  try {
    const open = vi
      .spyOn(f.browsers, 'open')
      .mockRejectedValue(new AppError(503, 'CHROME_LAUNCH_FAILED'))
    const job = f.db.create(input(f.a.storeId), 'failed')
    await until(() => f.db.get(job.storeId, job.jobId).status === 'FAILED')
    expect(open).toHaveBeenCalledTimes(2)
    const events = f.db.history(job.storeId, job.jobId)
    expect(events.at(-1)?.event).toBe('job.failed')
    expect(events.filter((e) => e.status === 'QUEUED')).toHaveLength(2)
    expect(f.db.create(input(job.storeId, { accountId: job.accountId }), 'again').status).toBe('QUEUED')
  } finally {
    await f.finish()
  }
})
it('refuses to auto-release an in-use profile', async () => {
  const f = await fixture()
  try {
    vi.spyOn(f.browsers, 'open').mockRejectedValue(new AppError(409, 'PROFILE_IN_USE'))
    const j = f.db.create(input(f.a.storeId), 'in-use')
    await until(() => f.db.get(j.storeId, j.jobId).status === 'RECOVERY_REQUIRED')
    expect(() => f.db.create(input(j.storeId, { accountId: j.accountId }), 'again')).toThrow(
      'ACCOUNT_BUSY',
    )
  } finally {
    await f.finish()
  }
})
