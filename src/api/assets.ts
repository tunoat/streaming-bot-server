import { readFileSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
export function assets(app: FastifyInstance) {
  const files: Record<string, string> = {
    '/dashboard': 'src/dashboard/index.html',
    '/assets/app.js': 'src/dashboard/app.js',
    '/assets/app.css': 'src/dashboard/app.css',
    '/assets/icons.js': 'node_modules/lucide/dist/umd/lucide.min.js',
    '/assets/socket.js': 'node_modules/socket.io/client-dist/socket.io.min.js',
    '/mock': 'src/mock-provider/index.html',
    '/mock/site.js': 'src/mock-provider/site.js',
    '/mock/site.css': 'src/mock-provider/site.css',
  }
  app.get('/', (_, reply) => reply.redirect('/dashboard'))
  for (const [route, path] of Object.entries(files)) {
    const content = readFileSync(path)
    const mime = path.endsWith('css')
      ? 'text/css'
      : path.endsWith('js')
        ? 'application/javascript'
        : 'text/html'
    app.get(route, (_, reply) => reply.type(mime + '; charset=utf-8').send(content))
  }
}
