import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyRequest,
  type FastifyReply,
} from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import { z } from 'zod'
import { pino } from 'pino'
import { Identity } from '../security/identity.js'
import { type Config } from '../config/index.js'
import { Store, signature } from '../database/store.js'
import { publicJob, type Notify } from '../types/index.js'
import { BrowserManager, testAccount } from '../browser/manager.js'
import { Engine } from '../workers/engine.js'
import { AppError, conflict } from '../utils/errors.js'
import {
  actionSchema,
  commandKey,
  jobSchema,
  listSchema,
  parse,
  testSchema,
  uuid,
} from '../middleware/validation.js'
import { realtime } from '../services/realtime.js'
import { staffRoutes } from './staff.js'
import { manualRoutes } from './manual.js'
import { NetflixLauncher } from '../browser/netflix.js'
import { assets } from './assets.js'
import { SavedProfiles } from '../browser/saved-profiles.js'

export async function buildServer(cfg: Config) {
  const hosts = new Set(['localhost:' + cfg.port, cfg.host + ':' + cfg.port])
  const stream = pino.destination({ dest: join(cfg.logDir, 'bot.log'), sync: true })
  const logger = pino(
    {
      level: cfg.logLevel,
      base: { service: cfg.botName },
      redact: {
        paths: [
          'req',
          'res',
          'body',
          'headers',
          'cookie',
          'authorization',
          'password',
          'token',
          'email',
          '*.password',
          '*.token',
          '*.email',
        ],
        remove: true,
      },
    },
    stream,
  )
  const app = Fastify({
    bodyLimit: 8192,
    loggerInstance: logger as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: (req) => {
      const id = req.headers['x-request-id']
      return typeof id === 'string' && z.uuid().safeParse(id).success ? id : randomUUID()
    },
  })
  const auth = new Identity(cfg.tenants)
  const notify: Notify = (store, event, data) => sockets.emit(store, event, data)
  const db = new Store(cfg.database, notify)
  const browsers = new BrowserManager(cfg, notify)
  const netflix = new NetflixLauncher(cfg, browsers.executable)
  const engine = new Engine(cfg, db, browsers)
  await app.register(cookie)
  const sockets = realtime(app, cfg, auth, engine, hosts)
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('X-Request-Id', req.id)
      .header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'DENY')
      .header(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws://127.0.0.1:" +
          cfg.port +
          ' ws://localhost:' +
          cfg.port +
          "; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      )
    if (
      !hosts.has(req.headers.host ?? '') ||
      (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
    )
      throw new AppError(403, 'FORBIDDEN_ORIGIN')
    if (req.method === 'POST' && req.headers['sec-fetch-site'] === 'cross-site')
      throw new AppError(403, 'FORBIDDEN_ORIGIN')
  })
  await app.register(rateLimit, {
    max: 600,
    timeWindow: 60_000,
    errorResponseBuilder: () => new AppError(429, 'RATE_LIMITED'),
  })
  app.setErrorHandler((error, req, reply) => {
    const status =
      error instanceof AppError ? error.status : ((error as { statusCode?: number }).statusCode ?? 500)
    const code =
      error instanceof AppError
        ? error.code
        : status >= 500
          ? 'INTERNAL_ERROR'
          : status === 429
            ? 'RATE_LIMITED'
            : 'INVALID_REQUEST'
    if (status >= 500) logger.error({ requestId: req.id, code }, 'Request failed')
    return reply.status(status).send({
      success: false,
      requestId: req.id,
      error: { code, message: error instanceof AppError ? (error.detail ?? code) : code },
    })
  })
  app.setNotFoundHandler(() => {
    throw new AppError(404, 'NOT_FOUND')
  })
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'POST')
      logger.info(
        { requestId: req.id, route: req.routeOptions.url, status: reply.statusCode },
        'Command',
      )
  })
  function identify(req: FastifyRequest) {
    const principal = auth.identify(req.headers.authorization, req.cookies.bot_session)
    if (!principal) throw new AppError(401, 'UNAUTHORIZED')
    return principal
  }
  const session = (reply: FastifyReply, token: string) =>
    reply.setCookie('bot_session', token, {
      path: '/',
      sameSite: 'strict',
      httpOnly: true,
      maxAge: 28800,
    })
  assets(app)
  app.get('/health', async () => ({ success: true, status: 'ok', service: 'streaming-bot-server' }))
  app.post('/session', { config: { rateLimit: { max: 10, timeWindow: 60000 } } }, async (req, reply) => {
    const { password } = parse(z.object({ password: z.string().min(1).max(128) }).strict(), req.body)
    session(reply, auth.signIn(password))
    return { success: true }
  })
  app.post('/session/launch', async (req) => {
    const principal = identify(req)
    if (principal.kind !== 'service') throw new AppError(403, 'SERVICE_REQUIRED')
    parse(z.object({}).strict(), req.body ?? {})
    return { success: true, code: auth.launch(principal.storeId) }
  })
  app.get('/session/open', async (req, reply) => {
    const { code } = parse(z.object({ code: z.string().regex(/^[\w-]{43}$/) }).strict(), req.query)
    session(reply, auth.redeem(code))
    return reply.redirect('/dashboard')
  })
  app.post('/session/logout', async (req, reply) => {
    identify(req)
    parse(z.object({}).strict(), req.body ?? {})
    auth.logout(req.cookies.bot_session ?? '')
    sockets.prune()
    reply.clearCookie('bot_session', { path: '/' })
    return { success: true }
  })
  app.get('/status', async (req) => {
    const { storeId } = identify(req)
    return {
      success: true,
      storeId,
      botName: cfg.botName,
      online: true,
      provider: 'MOCK',
      headless: cfg.headless,
      chromeInstalled: !!browsers.executable,
      maxConcurrentJobs: cfg.maxJobs,
      browsers: browsers.list(storeId),
      counts: db.counts(storeId),
      uptime: Math.floor(process.uptime()),
      staffStallMs: cfg.stall,
      graceMs: cfg.grace,
      timeoutMs: cfg.timeout,
      active: db
        .openJobs()
        .filter((j) => j.storeId === storeId)
        .map(publicJob),
    }
  })
  for (const route of ['/jobs', '/bindAccount'])
    app.post(route, async (req, reply) => {
      const { storeId } = identify(req)
      const input = parse(jobSchema, req.body)
      if (input.storeId !== storeId) throw new AppError(403, 'WRONG_TENANT')
      if (input.accountId === testAccount) throw new AppError(400, 'RESERVED_ACCOUNT')
      const job = db.create(input, commandKey(req.headers['idempotency-key'], input.requestId))
      return reply.status(202).send({ success: true, jobId: job.jobId, status: job.status })
    })
  app.get('/jobs', async (req) => {
    const { storeId } = identify(req)
    const { limit, offset } = parse(listSchema, req.query)
    return {
      success: true,
      jobs: db.list(storeId, limit, offset).map(publicJob),
      total: Object.values(db.counts(storeId)).reduce((a, b) => a + b, 0),
    }
  })
  const idOf = (req: FastifyRequest) => parse(z.object({ jobId: uuid }).strict(), req.params).jobId
  app.get('/jobs/:jobId', async (req) => {
    const { storeId } = identify(req),
      id = idOf(req)
    return { success: true, ...publicJob(db.get(storeId, id)), history: db.history(storeId, id) }
  })
  const pending = new Map<string, { sig: string; promise: Promise<unknown> }>()
  async function command(store: string, key: string, body: unknown, fn: () => Promise<unknown>) {
    const sig = signature(body)
    const cache = db.recall<unknown>(store, key, sig)
    if (cache) return cache
    const id = store + '/' + key
    const current = pending.get(id)
    if (current) {
      if (current.sig !== sig) throw conflict('IDEMPOTENCY_CONFLICT')
      return current.promise
    }
    const promise = fn()
      .then((result) => db.remember(store, key, sig, result))
      .finally(() => pending.delete(id))
    pending.set(id, { sig, promise })
    return promise
  }
  for (const action of ['assist', 'resume', 'cancel'] as const)
    app.post('/jobs/:jobId/' + action, async (req) => {
      const { storeId } = identify(req),
        id = idOf(req)
      const body = parse(actionSchema, req.body ?? {})
      return command(
        storeId,
        commandKey(req.headers['idempotency-key'], body.requestId),
        { id, action, ...body },
        async () => ({
          success: true,
          ...publicJob(await engine.action(storeId, id, action, body.confirmClosed)),
        }),
      )
    })
  for (const action of ['open', 'close'])
    app.post('/browsers/test/' + action, async (req) => {
      const { storeId } = identify(req)
      const body = parse(testSchema, req.body ?? {})
      return command(
        storeId,
        commandKey(req.headers['idempotency-key'], body.requestId),
        { action, ...body },
        async () => {
          if (action === 'open') return { success: true, browser: await browsers.openTest(storeId) }
          await browsers.close(storeId, testAccount)
          return { success: true }
        },
      )
    })
  const saved = new SavedProfiles(cfg, db.manual, netflix)
  function operatorStore(req: FastifyRequest) {
    const actor = identify(req)
    if (actor.kind !== 'operator') throw new AppError(403, 'OPERATOR_REQUIRED')
    if (req.ip !== '127.0.0.1') throw new AppError(403, 'LOCAL_ONLY')
    return actor.storeId
  }
  app.get('/browsers/profiles', async (req) => {
    const store = operatorStore(req)
    return { success: true, profiles: saved.list(store), busy: !!db.manual.claimInfo(store) }
  })
  app.post(
    '/browsers/profiles/:profileId/open',
    { config: { rateLimit: { max: 20, timeWindow: 60000 } } },
    async (req) => {
      const store = operatorStore(req)
      const { profileId } = parse(
        z.object({ profileId: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
        req.params,
      )
      const body = parse(
        z
          .object({ requestId: uuid, destination: z.enum(['chrome', 'netflix', 'gmail', 'disney']) })
          .strict(),
        req.body,
      )
      return command(
        store,
        commandKey(req.headers['idempotency-key'], body.requestId),
        { op: 'profile.open', profileId, ...body },
        async () => {
          await saved.open(store, profileId, body.destination)
          return { success: true }
        },
      )
    },
  )
  manualRoutes(app, db.manual, netflix, identify, command, notify, cfg.staff?.store, cfg.staff?.mode)
  staffRoutes(app, cfg, db.manual, netflix, saved, notify, command)
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await engine.stop()
    await sockets.stop()
    await app.close()
    db.close()
    stream.end()
  }
  async function listen() {
    await app.listen({ host: cfg.host, port: cfg.port })
    engine.start()
    logger.info({ port: cfg.port }, 'Server ready')
  }
  return { app, db, browsers, netflix, engine, listen, close }
}
