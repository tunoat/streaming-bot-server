import { initEnvironment, loadConfig, safeDir } from './config/index.js'
import { buildServer } from './api/app.js'
import { existsSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

async function main() {
  const config = loadConfig(initEnvironment())
  const server = await buildServer(config)
  const data = safeDir(config.root, 'data')
  const runtime = join(data, 'runtime.json')
  const id = randomUUID(),
    signal = join(data, 'stop-' + id)
  try {
    await server.listen()
    writeFileSync(runtime, JSON.stringify({ id, pid: process.pid, port: config.port }), { mode: 0o600 })
  } catch (error) {
    await server.close()
    throw error
  }
  console.log(config.botName + ' ready at http://localhost:' + config.port + '/dashboard')
  console.log('Run npm.cmd run dashboard for local sign-in. Press Ctrl+C to stop.')
  if (!server.browsers.executable) console.warn('Google Chrome not detected. Set CHROME_PATH in .env.')
  let stopping = false
  async function stop() {
    if (stopping) return
    stopping = true
    clearInterval(timer)
    try {
      await server.close()
      if (existsSync(runtime) && JSON.parse(readFileSync(runtime, 'utf8')).id === id) unlinkSync(runtime)
      if (existsSync(signal)) unlinkSync(signal)
    } catch {
      console.error('Shutdown interrupted. Review pending jobs on restart.')
      process.exitCode = 1
    }
  }
  const timer = setInterval(() => {
    if (existsSync(signal)) void stop()
  }, 500)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
main().catch((error: Error & { code?: string }) => {
  console.error(
    'Startup failed.',
    error.code ??
      (error.message.startsWith('Invalid')
        ? error.message
        : 'Check local configuration, files and permissions.'),
  )
  process.exitCode = 1
})
