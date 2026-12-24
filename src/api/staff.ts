import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { parse, uuid } from '../middleware/validation.js'
import { AppError, conflict } from '../utils/errors.js'
import { digest } from '../security/identity.js'
import type { Notify } from '../types/index.js'
import type { Config } from '../config/index.js'
import type { NetflixLauncher } from '../browser/netflix.js'
import type { ManualProfiles } from '../database/manual.js'
import type { SavedProfiles } from '../browser/saved-profiles.js'

type Command = (
  store: string,
  key: string,
  body: unknown,
  fn: () => Promise<unknown>,
) => Promise<unknown>
const principal = z.object({ storeId: uuid, actorId: uuid }).strict()
const account = principal.extend({ accountId: uuid })
const claimed = account.extend({ claimId: uuid })
const chromeProfile = z
  .string()
  .regex(/^(Default|Profile [1-9][0-9]*)$/)
  .optional()
const mailbox = z
  .object({
    emailId: uuid,
    emailDigest: z.string().regex(/^[0-9a-f]{64}$/),
    profile: chromeProfile,
  })
  .strict()
const emailDigest = (address: string) =>
  createHash('sha256').update(address.trim().toLowerCase()).digest('hex')
const schema = z.discriminatedUnion('action', [
  principal.extend({ action: z.literal('list') }),
  principal.extend({ action: z.literal('gmail-test'), ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  principal.extend({
    action: z.literal('gmail'),
    emailId: uuid,
    ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    profile: chromeProfile,
  }),
  principal.extend({
    action: z.literal('bind'),
    mailbox: mailbox.optional(),
    requestId: uuid,
    reference: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{M}\p{N}_.-]{1,64}$/u),
    email: z.email().max(254).toLowerCase().optional(),
  }),
  account.extend({ action: z.literal('start'), requestId: uuid, mailbox: mailbox.optional() }),
  account.extend({ action: z.literal('claim') }),
  claimed.extend({ action: z.literal('rdp') }),
  claimed.extend({ action: z.literal('open'), mailbox: mailbox.optional() }),
  claimed.extend({ action: z.literal('inbox'), mailbox }),
  claimed.extend({ action: z.literal('release') }),
  claimed.extend({
    action: z.literal('complete'),
    confirmed: z.literal(true),
    inventory: z.literal(true).optional(),
  }),
])

// Only the SaaS backend can use this restricted, single-store API. No browser URL,
// desktop password, Netflix credentials, session cookies or bot control are accepted.
export function staffRoutes(
  app: FastifyInstance,
  config: Config,
  profiles: ManualProfiles,
  chrome: NetflixLauncher,
  saved: SavedProfiles,
  notify: Notify,
  command: Command,
) {
  const link = config.staff
  if (!link) return
  app.post('/staff-assist', async (req) => {
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), digest('Bearer ' + link.key)))
      throw new AppError(401, 'UNAUTHORIZED')
    const data = parse(schema, req.body)
    if (data.storeId !== link.saasStore) throw new AppError(403, 'WRONG_TENANT')
    const { actorId, action } = data,
      store = link.store
    const local = link.mode === 'local'
    if (local && req.ip !== '127.0.0.1') throw new AppError(403, 'LOCAL_ONLY')
    if (local && action === 'rdp') throw new AppError(403, 'LOCAL_ONLY')
    if (data.action === 'gmail' || data.action === 'gmail-test') {
      if (!local) throw new AppError(403, 'LOCAL_ONLY')
      if (profiles.claimInfo(store)) throw conflict('DESKTOP_BUSY')
      const runId = createHash('sha256').update(data.ticket).digest('hex').slice(0, 12)
      const test = data.action === 'gmail-test'
      await chrome.openGmail(
        data.storeId,
        test ? undefined : data.emailId,
        data.ticket,
        test ? undefined : data.profile,
      )
      if (data.action === 'gmail' && data.profile) saved.rememberGmail(data.emailId, data.profile)
      const launch = { runId, bot: config.botName, launchedAt: new Date().toISOString() }
      app.log.info({ ...launch, action: data.action }, 'Chrome launch requested')
      return { success: true, ...launch }
    }
    const mail = 'mailbox' in data ? data.mailbox : undefined
    if (mail && !local) throw new AppError(403, 'LOCAL_ONLY')
    function mailScope(email?: string | null) {
      if (!mail) return undefined
      if (!email || emailDigest(email) !== mail.emailDigest) throw conflict('MAILBOX_MISMATCH')
      return { storeId: data.storeId, emailId: mail.emailId, profile: mail.profile }
    }
    function rememberMailbox() {
      if (mail) profiles.linkChrome(store, data.storeId, mail.emailId, mail.profile, mail.emailDigest)
    }
    if (data.action === 'bind' || data.action === 'start') {
      if (!local) throw new AppError(403, 'LOCAL_ONLY')
      return command(store, 'local.' + data.requestId, data, async () => {
        if (profiles.claimInfo(store)) throw conflict('DESKTOP_BUSY')
        if (data.action === 'bind') mailScope(data.email)
        const profile =
          data.action === 'bind'
            ? profiles.create(store, data.reference, data.email)
            : profiles.get(store, data.accountId)
        const scope = mailScope(profile.email)
        const accountId = profile.accountId
        const claim = profiles.claim(store, accountId, actorId)
        notify(store, 'manual.changed', {})
        // Keep the same task assigned on launch failure. The operator can retry the open action.
        const emailFill = await chrome.open(store, profile, scope)
        rememberMailbox()
        profiles.staffOpened(store, accountId, actorId, claim.claim_id)
        notify(store, 'manual.changed', {})
        return { success: true, accountId, emailFill }
      })
    }
    if (data.action === 'list') {
      const current = profiles.claimInfo(store)
      const tasks = profiles
        .list(store)
        .filter((p) => p.status === 'PENDING')
        .map((p) => {
          const claimed = current?.profile === p.accountId
          const mine = claimed && current.actor === actorId
          return {
            accountId: p.accountId,
            reference: p.reference,
            // Server-only matching key. The shop never forwards it to the browser.
            ...(local && p.email && (!claimed || mine) ? { emailDigest: emailDigest(p.email) } : {}),
            claimed,
            mine,
            ...(mine ? { claimId: current.claim_id, opened: !!current.opened } : {}),
          }
        })
      const completed = local
        ? profiles
            .list(store)
            .filter((p) => p.status === 'CONFIRMED')
            .sort((a, b) => (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0))
            .slice(0, 5)
            .map(({ reference, confirmedAt }) => ({ reference, confirmedAt }))
        : undefined
      return { success: true, mode: link.mode, busy: !!current, tasks, completed }
    }
    const { accountId } = data
    if (chrome.busy(store, accountId)) throw conflict('OPERATION_BUSY')
    if (data.action === 'claim') {
      const claimed = profiles.claim(store, accountId, actorId)
      notify(store, 'manual.changed', {})
      return { success: true, claimId: claimed.claim_id }
    }
    const { claimId } = data
    if (data.action === 'complete' && data.inventory) {
      if (!local) throw new AppError(403, 'LOCAL_ONLY')
      // A retry may arrive after the shop lost our response. Reuse only an exact
      // match for this claim, actor, store and account, even after a bot restart.
      return command(store, 'confirm.' + claimId, data, async () => {
        profiles.checkClaim(store, accountId, actorId, claimId)
        const { email } = profiles.get(store, accountId)
        if (!email) throw conflict('MAILBOX_MISMATCH')
        profiles.finishClaim(store, accountId, actorId, claimId, true)
        notify(store, 'manual.changed', {})
        return { success: true, emailDigest: emailDigest(email) }
      })
    }
    profiles.checkClaim(store, accountId, actorId, claimId)
    if (action === 'rdp') {
      profiles.logStaff(store, accountId, actorId, 'rdp')
      return { success: true }
    }
    if (action === 'inbox' || action === 'open') {
      const profile = profiles.get(store, accountId)
      const emailFill = await chrome.open(store, profile, mailScope(profile.email), action === 'inbox')
      rememberMailbox()
      if (action === 'inbox') {
        profiles.logStaff(store, accountId, actorId, 'inbox')
        return { success: true }
      }
      profiles.staffOpened(store, accountId, actorId, claimId)
      notify(store, 'manual.changed', {})
      return { success: true, emailFill }
    }
    profiles.finishClaim(store, accountId, actorId, claimId, action === 'complete')
    notify(store, 'manual.changed', {})
    return { success: true }
  })
}
