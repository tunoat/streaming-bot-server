import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
const probe = process.argv.includes('--probe')
async function open() {
  for (let i = 0; i < (probe ? 1 : 90); i++) {
    try {
      const state = JSON.parse(readFileSync('data/runtime.json', 'utf8'))
      const env = { ...parseEnv(readFileSync('.env', 'utf8')), ...process.env }
      const port = Number(env.PORT ?? 4001)
      if (!Number.isInteger(port) || port !== state.port || !env.BOT_API_TOKEN) throw Error()
      const origin = 'http://127.0.0.1:' + port
      const check = await fetch(origin + '/health', {
        redirect: 'error',
        signal: AbortSignal.timeout(1500),
      })
      if ((await check.json()).service !== 'streaming-bot-server') throw Error()
      if (probe) return
      const response = await fetch(origin + '/session/launch', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
        headers: { authorization: 'Bearer ' + env.BOT_API_TOKEN, 'content-type': 'application/json' },
        body: '{}',
      })
      const { code } = await response.json()
      if (!response.ok || !/^[\w-]{43}$/.test(code)) throw Error()
      const url = 'http://localhost:' + port + '/session/open?code=' + code
      const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        windowsHide: true,
        stdio: 'ignore',
      })
      await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (exit) => (exit === 0 ? resolve() : reject(Error())))
      })
      console.log('Dashboard opened. The sign-in link works once.')
      return
    } catch {
      if (!probe) await sleep(500)
    }
  }
  if (!probe)
    console.error(
      'Could not open the dashboard. Check the server console and run npm.cmd run dashboard once it is ready.',
    )
  process.exitCode = 1
}
await open()
