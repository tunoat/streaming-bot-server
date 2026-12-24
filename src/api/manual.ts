import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { NetflixLauncher } from '../browser/netflix.js'
import type { ManualProfiles } from '../database/manual.js'
import type { Principal } from '../security/identity.js'
import type { Notify } from '../types/index.js'
import { AppError, conflict } from '../utils/errors.js'
import { uuid, parse, commandKey } from '../middleware/validation.js'

const address = z.email().max(254).toLowerCase().optional()
const openSchema = z
  .object({
    requestId: uuid,
    reference: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{M}\p{N}_.-]{1,64}$/u),
    email: address,
  })
  .strict()
const base = z.object({ requestId: uuid }).strict()
const emailSchema = base.extend({ email: z.email().max(254).toLowerCase().nullable() })
const confirmSchema = base.extend({ confirmed: z.literal(true), email: address })
type Command = (
  store: string,
  key: string,
  body: unknown,
  fn: () => Promise<unknown>,
) => Promise<unknown>

export function manualRoutes(
  app: FastifyInstance,
  profiles: ManualProfiles,
  chrome: NetflixLauncher,
  identify: (req: FastifyRequest) => Principal,
  command: Command,
  notify: Notify,
  staffStore?: string,
  staffMode?: 'local' | 'remote',
) {
  const operator = (req: FastifyRequest) => {
    const actor = identify(req)
    if (actor.kind !== 'operator') throw new AppError(403, 'OPERATOR_REQUIRED')
    return actor.storeId
  }
  const prefix = '/manual/netflix'
  const throttle = { config: { rateLimit: { max: 20, timeWindow: 60_000 } } }
  app.get(prefix, async (req) => {
    const store = operator(req)
    return {
      success: true,
      profiles: profiles.list(store),
      delegated: store === staffStore,
      mode: store === staffStore ? staffMode : 'standalone',
      claimedId: profiles.claimInfo(store)?.profile ?? null,
    }
  })
  app.post(prefix + '/open', throttle, async (req) => {
    const store = operator(req),
      body = parse(openSchema, req.body)
    return command(
      store,
      commandKey(req.headers['idempotency-key'], body.requestId),
      { op: 'netflix.open', ...body },
      async () => {
        const profile = profiles.create(store, body.reference, body.email)
        if (store === staffStore) {
          notify(store, 'manual.changed', {})
          return { success: true, profile, delegated: true }
        }
        let emailFill
        try {
          emailFill = await chrome.open(store, profile)
        } catch (error) {
          profiles.discardUnopened(store, profile.accountId)
          throw error
        }
        const opened = profiles.opened(store, profile.accountId)
        notify(store, 'manual.changed', {})
        return { success: true, profile: opened, emailFill }
      },
    )
  })
  for (const action of ['confirm', 'cancel', 'reopen', 'email'] as const) {
    app.post(prefix + '/:accountId/' + action, throttle, async (req) => {
      const store = operator(req),
        { accountId } = parse(z.object({ accountId: uuid }).strict(), req.params)
      const body =
        action === 'email'
          ? parse(emailSchema, req.body)
          : action === 'confirm'
            ? parse(confirmSchema, req.body)
            : parse(base, req.body)
      return command(
        store,
        commandKey(req.headers['idempotency-key'], body.requestId),
        { op: 'netflix.' + action, accountId, ...body },
        async () => {
          let profile = profiles.get(store, accountId)
          if (
            profiles.claimInfo(store)?.profile === accountId ||
            (store === staffStore && action !== 'email')
          )
            throw new AppError(403, 'STAFF_HANDOFF')
          if (chrome.busy(store, accountId)) throw conflict('OPERATION_BUSY')
          let emailFill
          if (action === 'email') {
            const input = parse(emailSchema, body)
            profile = profiles.setEmail(store, accountId, input.email)
          } else if (action === 'reopen') {
            emailFill = await chrome.open(store, profile)
            profile = profiles.opened(store, accountId)
          } else {
            profile = profiles.finish(
              store,
              accountId,
              action === 'confirm',
              'email' in body && typeof body.email === 'string' ? body.email : undefined,
            )
          }
          notify(store, 'manual.changed', {})
          return { success: true, profile, emailFill }
        },
      )
    })
  }
}
