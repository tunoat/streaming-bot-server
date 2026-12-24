import type { FastifyInstance } from 'fastify'
import { Server } from 'socket.io'
import type { Identity } from '../security/identity.js'
import type { Engine } from '../workers/engine.js'
import type { Config } from '../config/index.js'

export function realtime(
  app: FastifyInstance,
  cfg: Config,
  auth: Identity,
  engine: Engine,
  hosts: Set<string>,
) {
  const io = new Server(app.server, {
    serveClient: false,
    maxHttpBufferSize: 8192,
    allowRequest(req, cb) {
      const host = req.headers.host
      cb(
        null,
        !!host && hosts.has(host) && (!req.headers.origin || req.headers.origin === 'http://' + host),
      )
    },
  })
  const identify = (headers: { cookie?: string; authorization?: string }) =>
    auth.identify(headers.authorization, app.parseCookie(headers.cookie ?? '').bot_session)
  const beat = () => ({ botName: cfg.botName, at: Date.now() })
  io.use((socket, next) => {
    if (!identify(socket.request.headers)) return next(new Error('UNAUTHORIZED'))
    next()
  })
  io.on('connection', (socket) => {
    const principal = identify(socket.request.headers)
    if (!principal) {
      socket.disconnect(true)
      return
    }
    const { storeId, kind } = principal
    void socket.join(storeId)
    if (kind === 'operator') engine.presence.online(storeId, socket.id)
    socket.emit('bot.connected', beat())
    socket.on('disconnect', () => engine.presence.offline(storeId, socket.id))
  })
  function prune() {
    for (const socket of io.sockets.sockets.values())
      if (!identify(socket.request.headers)) socket.disconnect(true)
  }
  const heartbeat = setInterval(() => {
    prune()
    io.emit('bot.heartbeat', beat())
  }, 5000)
  return {
    prune,
    emit: (store: string, event: string, data: unknown) => io.to(store).emit(event, data),
    async stop() {
      clearInterval(heartbeat)
      await io.close()
    },
  }
}
