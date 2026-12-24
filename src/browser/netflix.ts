import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { safeDir, type Config } from '../config/index.js'
import { parse, uuid } from '../middleware/validation.js'
import { AppError, conflict } from '../utils/errors.js'
import type { ManualProfile } from '../database/manual.js'

import { fillLoginEmail, type FillStatus } from './email.js'

export type MailScope = { storeId: string; emailId: string; profile?: string }

function chromeScope(store: string, emailId?: string, profile?: string) {
  if (profile !== undefined) {
    if (!/^(Default|Profile [1-9][0-9]*)$/.test(profile)) throw Error('Invalid Chrome profile')
    return '--profile-directory=' + profile
  }
  if (!process.env.LOCALAPPDATA) throw Error('Chrome profile storage unavailable')
  const folder =
    emailId === undefined
      ? join('StreamingRental', 'ChromeChecks', parse(uuid, store))
      : join('StreamingRental', 'ChromeProfiles', parse(uuid, store), parse(uuid, emailId))
  return '--user-data-dir=' + safeDir(process.env.LOCALAPPDATA, folder)
}

// The browser remains independent. A one-shot helper can fill the pending email field only.
export class NetflixLauncher {
  private opening = new Set<string>()
  fillEmail = fillLoginEmail
  busy(store: string, accountId: string) {
    return this.opening.has(join('manual-netflix', store, accountId))
  }
  constructor(
    private config: Config,
    readonly executable?: string,
  ) {}

  async open(
    store: string,
    profile: ManualProfile,
    mail?: MailScope,
    inboxOnly = false,
  ): Promise<FillStatus> {
    if (!this.executable) throw new AppError(503, 'CHROME_NOT_FOUND')
    const key = join('manual-netflix', parse(uuid, store), parse(uuid, profile.accountId))
    if (this.opening.has(key)) throw conflict('OPERATION_BUSY')
    this.opening.add(key)
    try {
      const url =
        profile.status === 'CONFIRMED' ? 'https://www.netflix.com/' : 'https://www.netflix.com/login'
      let dir: string
      if (mail) {
        if (!profile.email) throw Error('Missing account email')
        const scope = chromeScope(mail.storeId, mail.emailId, mail.profile)
        const inbox = new URL('https://mail.google.com/mail/#inbox')
        inbox.searchParams.set('authuser', profile.email)
        // One Chrome invocation keeps both tabs in the exact same Gmail profile.
        await this.launch(this.executable, [
          scope,
          '--no-first-run',
          '--no-default-browser-check',
          ...(inboxOnly ? ['--new-tab'] : ['--new-window', url]),
          inbox.href,
        ])
        if (inboxOnly || mail.profile) return 'NOT_REQUESTED'
        dir = scope.slice('--user-data-dir='.length)
      } else {
        if (inboxOnly) throw Error('Missing mailbox mapping')
        dir = safeDir(this.config.profileRoot, key)
        await this.launch(this.executable, [
          '--user-data-dir=' + dir,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-sync',
          '--disable-extensions',
          '--new-window',
          url,
        ])
      }
      if (profile.status === 'CONFIRMED' || !profile.email) return 'NOT_REQUESTED'
      try {
        return await this.fillEmail(this.executable, dir, profile.email)
      } catch {
        return 'UNVERIFIED'
      }
    } catch {
      throw new AppError(503, 'CHROME_LAUNCH_FAILED')
    } finally {
      this.opening.delete(key)
    }
  }

  // The local SaaS redeems the one-use fragment in the correct browser before going to Google.
  // Never send browser cookies, OAuth credentials or arbitrary navigation targets to this service.
  async openGmail(store: string, emailId: string | undefined, ticket: string, profile?: string) {
    if (!this.executable || !process.env.LOCALAPPDATA) throw new AppError(503, 'CHROME_NOT_FOUND')
    try {
      const scope = chromeScope(store, emailId, profile)
      await this.launch(this.executable, [
        scope,
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        'http://127.0.0.1:3000/v1/oauth/google/start#' + ticket,
      ])
    } catch {
      throw new AppError(503, 'CHROME_LAUNCH_FAILED')
    }
  }

  launch(executable: string, args: string[]) {
    return new Promise<void>((resolve, reject) => {
      const child = spawn(executable, args, { detached: true, shell: false, stdio: 'ignore' })
      child.once('error', reject)
      child.once('spawn', () => {
        child.unref()
        resolve()
      })
    })
  }
}
