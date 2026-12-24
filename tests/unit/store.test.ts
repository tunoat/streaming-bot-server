import { it, expect, describe, afterEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Store } from '../../src/database/store.js'
import { Presence } from '../../src/assist/presence.js'
import { backoff } from '../../src/queue/policy.js'
import { jobSchema, parse } from '../../src/middleware/validation.js'
import { loadConfig, safeDir } from '../../src/config/index.js'
import { temp, input, tenant } from '../support.js'
import type { Job, Lease } from '../../src/types/index.js'
const sid = randomUUID()
const lease = (job: Job): Lease => ({ ...job, workerId: job.workerId! })
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})
function setup() {
  const root = temp(),
    path = join(root.dir, 'bot.sqlite')
  const db = new Store(path)
  cleanup.push(root.remove, () => db.close())
  return db
}
describe('SQLite queue', () => {
  it('prioritizes due jobs and preserves FIFO within a priority', () => {
    const db = setup()
    const a = db.create(input(sid), 'a'),
      b = db.create(input(sid, { priority: 9 }), 'b'),
      c = db.create(input(sid), 'c')
    expect([1, 2, 3].map(() => db.claim(randomUUID())?.jobId)).toEqual([b.jobId, a.jobId, c.jobId])
    expect(db.claim('empty')).toBeUndefined()
  })
  it('deduplicates requests, email and references while allowing tenant isolation', () => {
    const db = setup(),
      a = input(sid),
      j = db.create(a, 'idempotent')
    expect(db.create(a, 'idempotent').jobId).toBe(j.jobId)
    expect(db.create(a, 'secondkey').jobId).toBe(j.jobId)
    expect(() => db.create(input(sid), 'idempotent')).toThrow('IDEMPOTENCY_CONFLICT')
    expect(() => db.create(input(sid, { accountId: a.accountId }), 'other')).toThrow('ACCOUNT_BUSY')
    expect(() => db.create(input(sid, { email: a.email }), 'other')).toThrow('ACCOUNT_BUSY')
    expect(db.create({ ...a, storeId: randomUUID() }, 'idempotent').jobId).not.toBe(j.jobId)
  })
  it('recovers a restarted worker with a retained lock, explicit resolution and a new fence', () => {
    const root = temp(),
      path = join(root.dir, 'queue.sqlite')
    const first = new Store(path)
    const j = first.create(input(sid), 'persist')
    const old = lease(first.claim('same-worker')!)
    first.close()
    const db = new Store(path)
    cleanup.push(root.remove, () => db.close())
    db.recoverOrphans()
    expect(db.get(sid, j.jobId).status).toBe('RECOVERY_REQUIRED')
    expect(db.claim('next')).toBeUndefined()
    expect(() => db.resolveInactive(sid, j.jobId, false)).toThrow('CONFIRM_CLOSED_REQUIRED')
    db.resolveInactive(sid, j.jobId, false, true)
    const fresh = lease(db.claim('same-worker')!)
    expect(fresh.fence).toBeGreaterThan(old.fence)
    expect(() => db.update(old, { status: 'COMPLETED' })).toThrow('STALE_WORKER')
    db.update(fresh, { status: 'COMPLETED', progress: 100 }, 'job.completed')
    expect(db.history(sid, j.jobId).at(-1)?.event).toBe('job.completed')
    expect(db.create(input(sid, { accountId: j.accountId }), 'after').status).toBe('QUEUED')
  })
  it('respects retry time and increases backoff', () => {
    const db = setup(),
      j = db.create(input(sid), 'retry')
    const first = lease(db.claim('first')!),
      due = Date.now() + backoff(1)
    db.update(first, { runAt: due, status: 'QUEUED' }, 'job.progress')
    expect(db.claim('early', due - 1)).toBeUndefined()
    expect(db.claim('late', due)?.jobId).toBe(j.jobId)
    expect(backoff(2)).toBe(2000)
    expect(backoff(30)).toBe(60000)
  })
})
it('tracks all operator connections and applies the disconnect grace period', () => {
  const p = new Presence()
  p.online(sid, 'tab1')
  p.online(sid, 'tab2')
  p.offline(sid, 'tab1', 1)
  expect(p.absent(sid, 0, 70000, 60000)).toBe(false)
  p.offline(sid, 'tab2', 70000)
  expect(p.absent(sid, 0, 129999, 60000)).toBe(false)
  expect(p.absent(sid, 0, 130000, 60000)).toBe(true)
})
it('allows only mock test data, rejects path traversal and extra payloads', () => {
  const root = temp(),
    t = tenant()
  cleanup.push(root.remove)
  expect(() => safeDir(root.dir, '../other')).toThrow('UNSAFE_DIRECTORY')
  expect(() =>
    loadConfig(
      { STORE_ID: t.storeId, BOT_API_TOKEN: t.token, OPERATOR_PASSWORD: t.password, HOST: '0.0.0.0' },
      root.dir,
    ),
  ).toThrow('Invalid')
  for (const fields of [
    { email: 'real@company.co.th' },
    { accountId: '..' },
    { provider: 'OTHER' },
    { javascript: 'alert(1)' },
  ])
    expect(() => parse(jobSchema, { ...input(sid), ...fields })).toThrow('VALIDATION_ERROR')
})
