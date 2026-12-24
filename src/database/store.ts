import { ManualProfiles } from './manual.js'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import {
  states,
  terminal,
  publicJob,
  type History,
  type Job,
  type JobInput,
  type Lease,
  type State,
  type Notify,
} from '../types/index.js'
import { AppError, conflict, LostLease } from '../utils/errors.js'
import { digest } from '../security/identity.js'

const read = (row: Record<string, unknown>) => JSON.parse(String(row.body)) as Job
const active = "status NOT IN ('COMPLETED','FAILED','CANCELLED')"
export const signature = (value: unknown) => digest(JSON.stringify(value)).toString('hex')
export class Store {
  readonly manual: ManualProfiles
  private db: DatabaseSync
  private events: [string, string, unknown][] = []
  constructor(
    path: string,
    private notify: Notify = () => {},
  ) {
    this.db = new DatabaseSync(path)
    this.manual = new ManualProfiles(this.db)
    this.db.exec(
      `PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS jobs(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,store TEXT,account TEXT,email TEXT,
        request TEXT,signature TEXT,status TEXT,priority INTEGER,due INTEGER,body TEXT,UNIQUE(store,request));
      CREATE UNIQUE INDEX IF NOT EXISTS live ON jobs(store,account) WHERE ` +
        active +
        `;
      CREATE UNIQUE INDEX IF NOT EXISTS one_email ON jobs(store,email) WHERE ` +
        active +
        `;
      CREATE INDEX IF NOT EXISTS queue_order ON jobs(status,priority DESC,seq);
      CREATE INDEX IF NOT EXISTS by_store ON jobs(store,seq);
      CREATE TABLE IF NOT EXISTS leases(store TEXT,account TEXT,job TEXT,worker TEXT,fence INTEGER NOT NULL,PRIMARY KEY(store,account));
      CREATE TABLE IF NOT EXISTS commands(store TEXT,key TEXT,sig TEXT,reply TEXT,PRIMARY KEY(store,key));
      CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY AUTOINCREMENT,job TEXT REFERENCES jobs(id),data TEXT);
      CREATE INDEX IF NOT EXISTS timeline ON history(job,seq);`,
    )
  }
  close() {
    this.db.close()
  }
  private tx<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    let result: T
    try {
      result = fn()
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      this.events = []
      throw e
    }
    for (const [store, event, data] of this.events.splice(0)) this.notify(store, event, data)
    return result
  }
  get(store: string, id: string) {
    const row = this.db.prepare('SELECT body FROM jobs WHERE store=? AND id=?').get(store, id)
    if (!row) throw new AppError(404, 'JOB_NOT_FOUND')
    return read(row)
  }
  list(store: string, limit = 100, offset = 0) {
    return this.db
      .prepare('SELECT body FROM jobs WHERE store=? ORDER BY seq DESC LIMIT ? OFFSET ?')
      .all(store, limit, offset)
      .map(read)
  }
  openJobs() {
    return this.db
      .prepare('SELECT body FROM jobs WHERE ' + active + " AND status!='QUEUED'")
      .all()
      .map(read)
  }
  counts(store: string) {
    const counts = Object.fromEntries(states.map((s) => [s, 0])) as Record<State, number>
    for (const row of this.db
      .prepare('SELECT status,count(*) AS n FROM jobs WHERE store=? GROUP BY status')
      .all(store))
      counts[row.status as State] = Number(row.n)
    return counts
  }
  history(store: string, id: string) {
    this.get(store, id)
    return this.db
      .prepare('SELECT data FROM history WHERE job=? ORDER BY seq')
      .all(id)
      .map((r) => JSON.parse(String(r.data)) as History)
  }
  recall<T>(store: string, key: string, sig: string): T | undefined {
    const row = this.db.prepare('SELECT sig,reply FROM commands WHERE store=? AND key=?').get(store, key)
    if (!row) return
    if (row.sig !== sig) throw conflict('IDEMPOTENCY_CONFLICT')
    return JSON.parse(String(row.reply)) as T
  }
  remember<T>(store: string, key: string, sig: string, reply: T) {
    this.db.prepare('INSERT INTO commands VALUES(?,?,?,?)').run(store, key, sig, JSON.stringify(reply))
    return reply
  }
  create(input: JobInput, key: string) {
    const sig = signature(input),
      { storeId, accountId, requestId, email, priority } = input
    return this.tx(() => {
      const cached = this.recall<Job>(storeId, key, sig)
      if (cached) return cached
      const dup = this.db
        .prepare('SELECT signature,body FROM jobs WHERE store=? AND request=?')
        .get(storeId, requestId)
      if (dup) {
        if (dup.signature !== sig) throw conflict('IDEMPOTENCY_CONFLICT')
        return this.remember(storeId, key, sig, read(dup))
      }
      if (
        this.db
          .prepare('SELECT 1 FROM jobs WHERE store=? AND (account=? OR email=?) AND ' + active)
          .get(storeId, accountId, email)
      )
        throw conflict('ACCOUNT_BUSY')
      const now = Date.now()
      const job: Job = {
        ...input,
        jobId: randomUUID(),
        workerId: null,
        status: 'QUEUED',
        progress: 0,
        step: 'รอเข้าคิว',
        createdAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
        heartbeatAt: null,
        attempt: 0,
        runAt: now,
        fence: 0,
        error: null,
        result: null,
        checkpoint: null,
        waitingSince: null,
        acknowledgedAt: null,
        stalled: false,
      }
      this.db
        .prepare(
          'INSERT INTO jobs(id,store,account,email,request,signature,status,priority,due,body) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          job.jobId,
          storeId,
          accountId,
          email,
          requestId,
          sig,
          job.status,
          priority,
          now,
          JSON.stringify(job),
        )
      this.save(job, 'job.created')
      return this.remember(storeId, key, sig, job)
    })
  }
  private save(job: Job, event?: string) {
    if (event) job.updatedAt = Date.now()
    this.db
      .prepare('UPDATE jobs SET status=?,due=?,body=? WHERE store=? AND id=?')
      .run(job.status, job.runAt, JSON.stringify(job), job.storeId, job.jobId)
    if (event) {
      const { status, progress, step, attempt, updatedAt: at } = job
      this.db
        .prepare('INSERT INTO history(job,data) VALUES(?,?)')
        .run(job.jobId, JSON.stringify({ at, status, progress, step, event, attempt }))
      this.events.push([job.storeId, event, publicJob(job)])
    }
    return job
  }
  claim(worker: string, now = Date.now()) {
    return this.tx(() => {
      const row = this.db
        .prepare(
          `SELECT j.body FROM jobs j LEFT JOIN leases l ON j.store=l.store AND j.account=l.account
        WHERE j.status='QUEUED' AND j.due<=? AND (l.job IS NULL OR l.job=j.id)
        ORDER BY j.priority DESC,j.seq LIMIT 1`,
        )
        .get(now)
      if (!row) return
      const job = read(row)
      const lease = this.db
        .prepare(
          `INSERT INTO leases VALUES(?,?,?,?,1) ON CONFLICT(store,account) DO UPDATE SET
        job=excluded.job,worker=excluded.worker,fence=leases.fence+1 RETURNING fence`,
        )
        .get(job.storeId, job.accountId, job.jobId, worker)!
      job.fence = Number(lease.fence)
      job.workerId = worker
      job.attempt++
      job.startedAt ??= now
      job.heartbeatAt = now
      job.status = 'STARTING_BROWSER'
      job.progress = 5
      job.step = 'ล็อกบัญชีและกำลังเปิด Chrome'
      job.error = null
      return this.save(job, 'job.started')
    })
  }
  private release(job: Job) {
    this.db
      .prepare('UPDATE leases SET job=NULL,worker=NULL WHERE store=? AND account=? AND job=?')
      .run(job.storeId, job.accountId, job.jobId)
  }
  update(
    lease: Lease,
    patch: Partial<
      Pick<
        Job,
        | 'progress'
        | 'status'
        | 'step'
        | 'error'
        | 'result'
        | 'checkpoint'
        | 'waitingSince'
        | 'acknowledgedAt'
        | 'stalled'
        | 'runAt'
        | 'heartbeatAt'
      >
    >,
    event?: string,
  ) {
    return this.tx(() => {
      const { storeId, accountId, jobId, workerId, fence } = lease
      const valid = this.db
        .prepare('SELECT 1 FROM leases WHERE store=? AND account=? AND job=? AND worker=? AND fence=?')
        .get(storeId, accountId, jobId, workerId, fence)
      if (!valid) throw new LostLease()
      const job = this.get(storeId, jobId)
      Object.assign(job, patch)
      if (terminal(job.status) || job.status === 'QUEUED') {
        this.release(job)
        if (terminal(job.status)) job.completedAt = Date.now()
        job.checkpoint = null
        job.stalled = false
        job.waitingSince = null
        job.acknowledgedAt = null
      }
      return this.save(job, event)
    })
  }
  recoverOrphans() {
    this.tx(() => {
      for (const job of this.openJobs()) {
        this.db
          .prepare('UPDATE leases SET worker=NULL,fence=fence+1 WHERE store=? AND account=? AND job=?')
          .run(job.storeId, job.accountId, job.jobId)
        job.fence++
        job.workerId = null
        job.status = 'RECOVERY_REQUIRED'
        job.error = 'SERVER_RESTART'
        job.step = 'เซิร์ฟเวอร์เริ่มใหม่ ตรวจสอบว่า Chrome เดิมปิดแล้วก่อนดำเนินการ'
        this.save(job, 'job.progress')
      }
    })
  }
  resolveInactive(store: string, id: string, cancel: boolean, confirmClosed = false) {
    return this.tx(() => {
      const job = this.get(store, id)
      if (job.status === 'RECOVERY_REQUIRED') {
        if (!confirmClosed) throw conflict('CONFIRM_CLOSED_REQUIRED')
      } else if (job.status !== 'QUEUED' || !cancel) throw conflict('INVALID_STATE')
      if (cancel) {
        this.release(job)
        job.completedAt = Date.now()
        job.status = 'CANCELLED'
        job.step = 'ยกเลิกงานแล้ว'
      } else {
        // Keep the reservation. Only a new claim for this job can take it.
        this.db
          .prepare('UPDATE leases SET worker=NULL,fence=fence+1 WHERE store=? AND account=? AND job=?')
          .run(store, job.accountId, id)
        job.status = 'QUEUED'
        job.progress = 0
        job.runAt = Date.now()
        job.step = 'ยืนยันปิด Chrome แล้ว รอเริ่มใหม่'
      }
      job.workerId = null
      job.stalled = false
      job.checkpoint = null
      job.waitingSince = null
      job.acknowledgedAt = null
      job.error = null
      return this.save(job, cancel ? 'job.cancelled' : 'job.resumed')
    })
  }
}
