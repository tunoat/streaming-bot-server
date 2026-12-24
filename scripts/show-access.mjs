import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
if (!process.stdout.isTTY) {
  console.error('Open an interactive local terminal to display the operator password.')
  process.exitCode = 1
} else {
  try {
    const value = parseEnv(readFileSync('.env', 'utf8')).OPERATOR_PASSWORD
    if (!value) throw Error()
    console.log('Local operator password (keep private)\n' + value)
  } catch {
    console.error('Start the Bot Server once to generate .env.')
    process.exitCode = 1
  }
}
