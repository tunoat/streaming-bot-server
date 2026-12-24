import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
try {
  const runtime = 'data/runtime.json'
  const { id } = JSON.parse(readFileSync(runtime, 'utf8'))
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error()
  writeFileSync('data/stop-' + id, '', { flag: 'wx' })
  for (let i = 0; i < 80 && existsSync(runtime); i++) await sleep(500)
  if (existsSync(runtime)) throw Error()
  console.log('Bot Server stopped.')
} catch {
  console.error('No confirmed shutdown. Check the server console and use Ctrl+C if it is running.')
  process.exitCode = 1
}
