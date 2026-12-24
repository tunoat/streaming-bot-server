import { randomUUID } from 'node:crypto'
import type { Config } from '../config/index.js'
import { Store } from '../database/store.js'
import { BrowserManager } from '../browser/manager.js'
import { MockProvider, type Provider } from '../providers/mock.js'
import { Presence } from '../assist/presence.js'
import { backoff, workerHeartbeatMs, workerStaleMs } from '../queue/policy.js'
import type { Checkpoint, Job, Lease } from '../types/index.js'
import { conflict, LostLease, safeError } from '../utils/errors.js'

type Run = {
  lease: Lease
  provider?: Provider
  busy: boolean
  stopped: boolean
  started: number
  beat: number
}
export class Engine {
  private runs = new Map<string, Run>()
  private interval?: NodeJS.Timeout
  private pending = new Set<Promise<unknown>>()
  private stopping = false
  readonly presence = new Presence()
  constructor(
    private cfg: Config,
    private db: Store,
    private browsers: BrowserManager,
  ) {
    browsers.onLost = (_store, id) => {
      const run = this.runs.get(id)
      if (run && !run.stopped) this.recovery(run, 'BROWSER_LOST')
    }
  }
  start() {
    this.db.recoverOrphans()
    this.interval = setInterval(() => this.tick(), 400)
    this.tick()
  }
  private track(p: Promise<unknown>) {
    this.pending.add(p)
    void p.finally(() => this.pending.delete(p)).catch(() => {})
  }
  private valid(r: Run) {
    return !r.stopped && !this.stopping && this.runs.get(r.lease.jobId) === r
  }
  private check(r: Run) {
    if (!this.valid(r)) throw new LostLease()
  }
  private read(r: Run) {
    return this.db.get(r.lease.storeId, r.lease.jobId)
  }
  private change(r: Run, patch: Parameters<Store['update']>[1], event = 'job.progress') {
    this.check(r)
    return this.db.update(r.lease, patch, event)
  }
  private drop(r: Run) {
    r.stopped = true
    if (this.runs.get(r.lease.jobId) === r) this.runs.delete(r.lease.jobId)
  }
  private recovery(r: Run, error: string) {
    if (!this.valid(r)) return
    const message: Record<string, string> = {
      OPERATOR_OFFLINE: 'ขาดการเชื่อมต่อกับเจ้าหน้าที่ ตรวจสอบขั้นตอนใน Chrome แล้วกดทำต่อ',
      TIMEOUT: 'งานเกินเวลา ตรวจสอบ Chrome ก่อนเริ่มใหม่',
      BROWSER_LOST: 'Chrome ปิดโดยไม่คาดคิด ตรวจสอบก่อนเริ่มใหม่',
      PROFILE_IN_USE: 'โปรไฟล์ถูกใช้งานอยู่ ตรวจสอบ Chrome เดิมก่อนเริ่มใหม่',
    }
    try {
      this.change(r, {
        status: 'RECOVERY_REQUIRED',
        error,
        step: message[error] ?? 'ต้องตรวจสอบสถานะ Chrome ก่อนทำต่อ',
      })
      if (error !== 'OPERATOR_OFFLINE') this.drop(r)
    } catch (e) {
      if (e instanceof LostLease) this.drop(r)
      else throw e
    }
  }
  tick(now = Date.now()) {
    if (this.stopping) return
    for (const r of this.runs.values()) {
      if (!this.valid(r)) continue
      const job = this.read(r)
      if (now - r.beat > workerStaleMs && job.status !== 'RECOVERY_REQUIRED') {
        this.recovery(r, 'WORKER_STALE')
        continue
      }
      if (now - r.beat >= workerHeartbeatMs) {
        try {
          this.db.update(r.lease, { heartbeatAt: now })
          r.beat = now
        } catch (e) {
          if (e instanceof LostLease) {
            this.drop(r)
            continue
          }
          throw e
        }
      }
      if (job.status === 'RECOVERY_REQUIRED') continue
      if (now - r.started >= this.cfg.timeout) {
        this.recovery(r, 'TIMEOUT')
        continue
      }
      if (job.status !== 'WAITING_FOR_STAFF' || r.busy) continue
      const since = job.acknowledgedAt ?? job.waitingSince ?? now
      if (this.presence.absent(job.storeId, since, now, this.cfg.grace)) {
        this.recovery(r, 'OPERATOR_OFFLINE')
        continue
      }
      if (!job.stalled && now - since >= this.cfg.stall)
        this.change(
          r,
          { stalled: true, step: 'รอนานเกินกำหนด กรุณาตรวจสอบและกดทำต่อ' },
          'job.waiting_for_staff',
        )
      else if (!job.stalled && !job.acknowledgedAt) this.track(this.advance(r, false))
    }
    while (this.browsers.count < this.cfg.maxJobs && this.runs.size < this.cfg.maxJobs) {
      const job = this.db.claim(randomUUID(), now)
      if (!job) break
      const { jobId, storeId, accountId, fence } = job
      const r: Run = {
        lease: { jobId, storeId, accountId, fence, workerId: job.workerId! },
        busy: true,
        stopped: false,
        started: now,
        beat: now,
      }
      this.runs.set(jobId, r)
      this.track(this.begin(r, job))
    }
  }
  private async begin(r: Run, job: Job) {
    try {
      const page = await this.browsers.open(job.storeId, job.accountId, job.jobId)
      this.change(r, { status: 'RUNNING', progress: 15, step: 'เปิด Chrome แล้ว กำลังเข้าสู่เว็บจำลอง' })
      const provider = (r.provider = new MockProvider(page, this.cfg.origin))
      await provider.open()
      this.change(r, { progress: 25, step: 'เปิดเว็บจำลองแล้ว กำลังกรอกอีเมลทดสอบ' })
      await provider.fill(job.email)
      this.change(r, { progress: 35, step: 'กรอกอีเมลแล้ว กำลังกดดำเนินการต่อ' })
      await provider.proceed()
      this.wait(r, 'EMAIL')
    } catch (e) {
      await this.failure(r, e)
    } finally {
      r.busy = false
    }
  }
  private wait(r: Run, checkpoint: Checkpoint) {
    return this.change(
      r,
      {
        status: 'WAITING_FOR_STAFF',
        checkpoint,
        waitingSince: Date.now(),
        acknowledgedAt: null,
        stalled: false,
        progress: checkpoint === 'EMAIL' ? 45 : 80,
        step: checkpoint === 'EMAIL' ? 'กด “ยืนยันอีเมลจำลอง” ใน Chrome' : 'กด “ยืนยันโปรไฟล์จำลอง” ใน Chrome',
      },
      'job.waiting_for_staff',
    )
  }
  private async advance(r: Run, manual: boolean) {
    if (r.busy) {
      if (manual) throw conflict('OPERATION_BUSY')
      return
    }
    r.busy = true
    const { checkpoint, status } = this.read(r)
    try {
      if (!r.provider || !checkpoint || !(await r.provider.verified(checkpoint))) {
        if (manual) throw conflict('VERIFICATION_REQUIRED')
        return
      }
      const current = this.read(r)
      if (current.status !== status || (!manual && (current.acknowledgedAt || current.stalled))) return
      this.change(
        r,
        {
          status: 'VERIFYING',
          progress: checkpoint === 'EMAIL' ? 55 : 90,
          error: null,
          step: checkpoint === 'EMAIL' ? 'ตรวจสอบอีเมลจำลองแล้ว' : 'ตรวจสอบโปรไฟล์แล้ว',
          stalled: false,
          acknowledgedAt: null,
          waitingSince: null,
        },
        'job.resumed',
      )
      if (checkpoint === 'EMAIL') {
        this.change(r, { status: 'RUNNING', progress: 65, step: 'กำลังเลือกโปรไฟล์แรก Luna' })
        await r.provider.selectFirst()
        this.wait(r, 'PROFILE')
      } else {
        const result = await r.provider.result()
        this.change(r, { progress: 95, step: 'ยืนยันผลสำเร็จแล้ว กำลังปิด Chrome' })
        await this.browsers.close(r.lease.storeId, r.lease.accountId)
        this.change(
          r,
          { status: 'COMPLETED', result, progress: 100, step: 'ผูกบัญชีจำลองสำเร็จและปลดล็อกแล้ว' },
          'job.completed',
        )
        this.drop(r)
      }
    } catch (e) {
      if (safeError(e) === 'VERIFICATION_REQUIRED') throw e
      await this.failure(r, e)
    } finally {
      r.busy = false
    }
  }
  private async failure(r: Run, e: unknown) {
    if (!this.valid(r) || e instanceof LostLease) return
    const error = safeError(e)
    if (['PROFILE_IN_USE', 'CLOSE_UNCERTAIN'].includes(error)) {
      this.recovery(r, error)
      return
    }
    try {
      await this.browsers.close(r.lease.storeId, r.lease.accountId)
    } catch {
      this.recovery(r, 'CLOSE_UNCERTAIN')
      return
    }
    if (!this.valid(r)) return
    const job = this.read(r)
    if (job.attempt <= this.cfg.retries && error !== 'CHROME_NOT_FOUND') {
      this.change(r, {
        status: 'QUEUED',
        runAt: Date.now() + backoff(job.attempt),
        error,
        step: 'รอลองใหม่อัตโนมัติ',
        progress: 0,
      })
    } else
      this.change(
        r,
        { status: 'FAILED', error, step: 'ทำงานไม่สำเร็จ ตรวจสอบ Chrome และลองใหม่' },
        'job.failed',
      )
    this.drop(r)
  }
  async action(store: string, id: string, action: 'assist' | 'resume' | 'cancel', confirmed = false) {
    const job = this.db.get(store, id)
    const r = this.runs.get(id)
    if (!r) {
      if (action === 'assist') throw conflict('INVALID_STATE')
      if (job.status === 'RECOVERY_REQUIRED' && confirmed)
        await this.browsers.close(store, job.accountId)
      return this.db.resolveInactive(store, id, action === 'cancel', confirmed)
    }
    if (action === 'cancel') {
      if (r.stopped) throw conflict('OPERATION_BUSY')
      r.stopped = true
      try {
        await this.browsers.close(store, job.accountId)
        const result = this.db.update(
          r.lease,
          { status: 'CANCELLED', step: 'ยกเลิกงานและปิด Chrome แล้ว', error: null },
          'job.cancelled',
        )
        this.drop(r)
        return result
      } catch {
        r.stopped = false
        this.recovery(r, 'CLOSE_UNCERTAIN')
        throw conflict('CLOSE_UNCERTAIN')
      }
    }
    if (!job.checkpoint || !['WAITING_FOR_STAFF', 'RECOVERY_REQUIRED'].includes(job.status))
      throw conflict('INVALID_STATE')
    if (action === 'assist') {
      return this.change(
        r,
        {
          acknowledgedAt: Date.now(),
          stalled: false,
          step:
            job.checkpoint === 'EMAIL'
              ? 'รับงานแล้ว ยืนยันอีเมลใน Chrome แล้วกดทำต่อ'
              : 'รับงานแล้ว ยืนยันโปรไฟล์ใน Chrome แล้วกดทำต่อ',
        },
        'job.progress',
      )
    }
    await this.advance(r, true)
    return this.db.get(store, id)
  }
  async stop() {
    this.stopping = true
    clearInterval(this.interval)
    await this.browsers.shutdown()
    await Promise.allSettled([...this.pending])
    this.runs.clear()
  }
}
