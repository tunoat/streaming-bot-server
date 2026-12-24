import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config/index.js'
import type { ManualProfiles } from '../database/manual.js'
import { uuid } from '../middleware/validation.js'
import { AppError, conflict } from '../utils/errors.js'
import type { NetflixLauncher } from './netflix.js'

type Saved = {
  id: string
  email: string
  scope: string
}
const named = /^(Default|Profile [1-9][0-9]*)$/
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const destinations = {
  chrome: 'chrome://newtab/',
  gmail: 'https://mail.google.com/mail/#inbox',
  netflix: 'https://www.netflix.com/',
  disney: 'https://www.disneyplus.com/',
}

// Discovery must not create an empty replacement for a missing profile.
function directory(root: string, ...parts: string[]) {
  let current = root
  try {
    for (const part of parts) {
      current = join(current, part)
      const stat = lstatSync(current)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return
    }
    return current
  } catch {
    return
  }
}
function initialized(root: string, profile = 'Default') {
  const dir = directory(root, profile)
  if (!dir) return false
  try {
    return lstatSync(join(dir, 'Preferences')).isFile()
  } catch {
    return false
  }
}
function chromeAccounts(root: string): Record<string, { user_name?: string }> {
  try {
    const file = join(root, 'Local State')
    if (lstatSync(file).isFile()) return JSON.parse(readFileSync(file, 'utf8')).profile?.info_cache ?? {}
  } catch {
    // Chrome may be updating the file. Skip it until the next refresh.
  }
  return {}
}

export class SavedProfiles {
  constructor(
    private config: Config,
    private profiles: ManualProfiles,
    private chrome: NetflixLauncher,
  ) {
    // Older paired launches predate chrome_links. Import only the explicit
    // shop overrides whose current Chrome account is confirmed by this store.
    const link = config.staff
    if (link?.mode !== 'local' || !config.localAppData || !config.chromeOverrides) return
    const native = directory(config.localAppData, 'Google', 'Chrome', 'User Data')
    if (!native) return
    const cache = chromeAccounts(native)
    const accounts = profiles.list(link.store)
    const existing = profiles.chromeLinks(link.store, link.saasStore)
    let overrides: unknown
    try {
      overrides = JSON.parse(config.chromeOverrides)
    } catch {
      return
    }
    if (!overrides || typeof overrides !== 'object') return
    for (const [key, name] of Object.entries(overrides)) {
      if (!key.startsWith(link.saasStore + '/') || typeof name !== 'string' || !named.test(name))
        continue
      const emailId = key.slice(link.saasStore.length + 1)
      if (!uuid.safeParse(emailId).success || existing.some((b) => b.emailId === emailId)) continue
      const address = cache[name]?.user_name
      if (typeof address !== 'string' || !address.trim()) continue
      const email = address.trim().toLowerCase()
      if (accounts.some((p) => p.status === 'CONFIRMED' && p.email?.toLowerCase() === email))
        profiles.linkChrome(link.store, link.saasStore, emailId, name, digest(email))
    }
  }

  // Called only for a successful, authenticated Gmail handoff from the local shop.
  rememberGmail(emailId: string, name: string) {
    const link = this.config.staff
    if (link?.mode !== 'local' || !this.config.localAppData || !named.test(name)) return
    const root = directory(this.config.localAppData, 'Google', 'Chrome', 'User Data')
    if (!root || !initialized(root, name)) return
    const address = chromeAccounts(root)[name]?.user_name
    if (typeof address === 'string' && address.trim())
      this.profiles.linkChrome(
        link.store,
        link.saasStore,
        emailId,
        name,
        digest(address.trim().toLowerCase()),
      )
  }

  private discover(store: string) {
    const entries = new Map<string, Saved>()
    const link = this.config.staff
    const local = this.config.localAppData
    if (!local || link?.mode !== 'local' || link.store !== store) return entries

    // Only the shop's authenticated email mappings can supply a launch scope.
    // A previous Gmail or Netflix window is not evidence of an email binding.
    const bindings = this.profiles.chromeLinks(store, link.saasStore)
    const native = directory(local, 'Google', 'Chrome', 'User Data')
    const namedEmails = new Set(bindings.filter((b) => b.profile !== null).map((b) => b.emailHash))
    const cache = native && namedEmails.size ? chromeAccounts(native) : {}
    const confirmed = new Map<string, string>()
    for (const account of this.profiles.list(store)) {
      const email = account.email?.trim().toLowerCase()
      if (account.status === 'CONFIRMED' && email) confirmed.set(digest(email), email)
    }
    const seen = new Set<string>()
    for (const { emailId, profile, emailHash } of bindings) {
      if (seen.has(emailHash) || !uuid.safeParse(emailId).success) continue
      let address: string | undefined
      let scope: string
      if (profile !== null) {
        if (!native || !named.test(profile) || !initialized(native, profile)) continue
        address = cache[profile]?.user_name
        scope = '--profile-directory=' + profile
      } else {
        // A named link takes precedence, even when its Chrome account has changed.
        if (namedEmails.has(emailHash)) continue
        const dir = directory(local, 'StreamingRental', 'ChromeProfiles', link.saasStore, emailId)
        if (!dir || !initialized(dir)) continue
        address = chromeAccounts(dir).Default?.user_name || confirmed.get(emailHash)
        scope = '--user-data-dir=' + dir
      }
      if (typeof address !== 'string') continue
      const email = address.trim().toLowerCase()
      if (!z.email().max(254).safeParse(email).success || digest(email) !== emailHash) continue
      const id = digest(JSON.stringify([store, 'linked', scope, email]))
      entries.set(id, { id, email, scope })
      seen.add(emailHash)
    }
    return entries
  }

  list(store: string) {
    return [...this.discover(store).values()]
      .map(({ id, email }) => ({ id, kind: 'linked', label: email, email }))
      .sort((a, b) => a.email.localeCompare(b.email))
  }

  async open(store: string, id: string, destination: keyof typeof destinations) {
    if (this.profiles.claimInfo(store)) throw conflict('DESKTOP_BUSY')
    const entry = this.discover(store).get(id)
    if (!entry) throw new AppError(404, 'SAVED_PROFILE_MISSING')
    if (!this.chrome.executable) throw new AppError(503, 'CHROME_NOT_FOUND')
    const url = new URL(destinations[destination])
    if (destination === 'gmail') url.searchParams.set('authuser', entry.email)
    try {
      await this.chrome.launch(this.chrome.executable, [
        entry.scope,
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        url.href,
      ])
    } catch {
      throw new AppError(503, 'CHROME_LAUNCH_FAILED')
    }
  }
}
