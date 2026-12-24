import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { AppError, conflict } from '../utils/errors.js'

export type ManualProfile = {
  accountId: string
  reference: string
  email: string | null
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED'
  openedAt: number | null
  confirmedAt: number | null
}
const fields = 'id AS accountId, reference, email, status, opened AS openedAt, confirmed AS confirmedAt'

export class ManualProfiles {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS netflix_profiles(
      id TEXT PRIMARY KEY,store TEXT NOT NULL,reference TEXT NOT NULL COLLATE NOCASE,
      email TEXT COLLATE NOCASE,status TEXT NOT NULL,opened INTEGER,confirmed INTEGER,
      UNIQUE(store,reference),UNIQUE(store,email)
    );
    CREATE TABLE IF NOT EXISTS chrome_links (
      store TEXT NOT NULL, saas TEXT NOT NULL, email_id TEXT NOT NULL, profile TEXT, email_hash TEXT NOT NULL,
      PRIMARY KEY(store,saas,email_id)
    );
    CREATE TABLE IF NOT EXISTS staff_claim (
      slot INTEGER PRIMARY KEY CHECK(slot=1), store TEXT NOT NULL, profile TEXT NOT NULL,
      actor TEXT NOT NULL, claim_id TEXT NOT NULL, claimed INTEGER NOT NULL, opened INTEGER
    );
    CREATE TABLE IF NOT EXISTS staff_history (
      seq INTEGER PRIMARY KEY,store TEXT NOT NULL,profile TEXT NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL
    )`)
  }
  chromeLinks(store: string, saas: string) {
    return this.db
      .prepare(
        'SELECT email_id AS emailId,profile,email_hash AS emailHash FROM chrome_links WHERE store=? AND saas=? ORDER BY rowid DESC',
      )
      .all(store, saas) as { emailId: string; profile: string | null; emailHash: string }[]
  }
  linkChrome(
    store: string,
    saas: string,
    emailId: string,
    profile: string | undefined,
    emailHash: string,
  ) {
    this.db
      .prepare(
        'INSERT INTO chrome_links(store,saas,email_id,profile,email_hash) VALUES(?,?,?,?,?) ON CONFLICT(store,saas,email_id) DO UPDATE SET profile=excluded.profile,email_hash=excluded.email_hash',
      )
      .run(store, saas, emailId, profile ?? null, emailHash)
  }
  claimInfo(store: string) {
    const row = this.db
      .prepare(
        'SELECT store,profile,actor,claim_id,claimed,opened FROM staff_claim WHERE slot=1 AND store=?',
      )
      .get(store)
    return row as
      | {
          store: string
          profile: string
          actor: string
          claim_id: string
          claimed: number
          opened: number | null
        }
      | undefined
  }
  claim(store: string, id: string, actor: string) {
    if (this.get(store, id).status !== 'PENDING') throw conflict('INVALID_STATE')
    const current = this.claimInfo(store)
    if (current?.profile === id && current.actor === actor) return current
    const changed = this.db
      .prepare('INSERT OR IGNORE INTO staff_claim VALUES(1,?,?,?,?,?,NULL)')
      .run(store, id, actor, randomUUID(), Date.now())
    if (!changed.changes) throw conflict('DESKTOP_BUSY')
    this.logStaff(store, id, actor, 'claim')
    return this.claimInfo(store)!
  }
  checkClaim(store: string, id: string, actor: string, claimId: string) {
    const claim = this.claimInfo(store)
    if (!claim || claim.actor !== actor || claim.profile !== id || claim.claim_id !== claimId)
      throw new AppError(403, 'CLAIM_REQUIRED')
    if (this.get(store, id).status !== 'PENDING') throw conflict('INVALID_STATE')
    return claim
  }
  staffOpened(store: string, id: string, actor: string, claimId: string) {
    this.checkClaim(store, id, actor, claimId)
    this.opened(store, id)
    this.db.prepare('UPDATE staff_claim SET opened=? WHERE claim_id=?').run(Date.now(), claimId)
    this.logStaff(store, id, actor, 'open')
  }
  logStaff(store: string, id: string, actor: string, action: string) {
    this.db
      .prepare('INSERT INTO staff_history(store,profile,actor,action,at) VALUES(?,?,?,?,?)')
      .run(store, id, actor, action, Date.now())
  }
  finishClaim(store: string, id: string, actor: string, claimId: string, done: boolean) {
    const claim = this.checkClaim(store, id, actor, claimId)
    if (done && !claim.opened) throw conflict('OPEN_REQUIRED')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (done) this.finish(store, id, true)
      this.db.prepare('DELETE FROM staff_claim WHERE claim_id=?').run(claimId)
      this.logStaff(store, id, actor, done ? 'complete' : 'release')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  list(store: string) {
    return this.db
      .prepare(
        'SELECT ' + fields + ' FROM netflix_profiles WHERE store=? ORDER BY opened DESC,rowid DESC',
      )
      .all(store) as unknown as ManualProfile[]
  }
  get(store: string, accountId: string) {
    const record = this.db
      .prepare('SELECT ' + fields + ' FROM netflix_profiles WHERE store=? AND id=?')
      .get(store, accountId)
    if (!record) throw new AppError(404, 'PROFILE_NOT_FOUND')
    return record as unknown as ManualProfile
  }
  create(store: string, reference: string, email?: string) {
    const id = randomUUID()
    const inserted = this.db
      .prepare(
        "INSERT INTO netflix_profiles(id,store,reference,email,status) VALUES(?,?,?,?,'PENDING') ON CONFLICT DO NOTHING",
      )
      .run(id, store, reference, email ?? null)
    if (!inserted.changes) throw conflict('NETFLIX_PROFILE_EXISTS')
    return this.get(store, id)
  }
  opened(store: string, id: string) {
    this.db
      .prepare(
        "UPDATE netflix_profiles SET opened=?,status=CASE WHEN status='CANCELLED' THEN 'PENDING' ELSE status END WHERE store=? AND id=?",
      )
      .run(Date.now(), store, id)
    return this.get(store, id)
  }
  discardUnopened(store: string, id: string) {
    this.db
      .prepare('DELETE FROM netflix_profiles WHERE store=? AND id=? AND opened IS NULL')
      .run(store, id)
  }
  setEmail(store: string, id: string, email: string | null) {
    const profile = this.get(store, id)
    if (profile.status !== 'PENDING') throw conflict('INVALID_STATE')
    const result = this.db
      .prepare(
        "UPDATE OR IGNORE netflix_profiles SET email=? WHERE store=? AND id=? AND status='PENDING'",
      )
      .run(email, store, id)
    if (!result.changes) throw conflict('NETFLIX_PROFILE_EXISTS')
    return this.get(store, id)
  }
  finish(store: string, id: string, confirm: boolean, email?: string) {
    const profile = this.get(store, id)
    if (profile.status !== 'PENDING' || !profile.openedAt) throw conflict('INVALID_STATE')
    if (confirm) {
      const updated = this.db
        .prepare(
          "UPDATE OR IGNORE netflix_profiles SET status='CONFIRMED',confirmed=?,email=? WHERE store=? AND id=?",
        )
        .run(Date.now(), email ?? profile.email, store, id)
      if (!updated.changes) throw conflict('NETFLIX_PROFILE_EXISTS')
    } else {
      this.db
        .prepare("UPDATE netflix_profiles SET status='CANCELLED' WHERE store=? AND id=?")
        .run(store, id)
    }
    return this.get(store, id)
  }
}
