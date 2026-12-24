# Windows setup

Use a normal Windows account. Install Node.js 26 or later with npm and Google Chrome. PowerShell can keep its Restricted execution policy. Run the .cmd launchers explicitly.

```powershell
Set-Location -LiteralPath 'C:\streaming-bot-server'
node.exe --version
npm.cmd --version
npm.cmd ci --include=dev
npm.cmd run build
npm.cmd run start
```

Alternatively, run `.\start-bot.bat`. The launcher checks the Node version, required packages, and port readiness. It opens an existing instance when available and keeps its console available for errors. Open a new terminal at the project root to run `npm.cmd run dashboard` or `npm.cmd run stop`. Ctrl+C works in the foreground server console.

## Configuration

First boot derives `.env` from `.env.example`. Missing credentials are generated locally. Restart after edits. Keep the file in this directory and restrict access to trusted operators.

| Variable | Default or behavior |
| --- | --- |
| HOST, PORT | 127.0.0.1 and 4001. The listener accepts IPv4 loopback only |
| BOT_NAME | BOT-01 |
| HEADLESS | false. Keep visible for interactive checkpoints |
| MAX_CONCURRENT_JOBS | 1, allowed range 1–8, including test Chrome |
| PROFILE_ROOT | ./profiles beneath the project root |
| DATABASE_PATH | ./data/bot.sqlite in a project subdirectory |
| LOG_LEVEL | info, sanitized Pino records in logs/bot.log |
| PROVIDER_MODE | mock |
| MAIN_API_URL | http://localhost:3000, reserved and unused |
| CHROME_PATH | Optional absolute path to a trusted chrome.exe. By default the manager checks Program Files, Program Files (x86) and LocalAppData |
| STORE_ID | A generated UUID |
| BOT_API_TOKEN | Random service credential. Keep on the backend |
| OPERATOR_PASSWORD | Separate random local console password |
| EXTRA_TENANTS | JSON array with unique storeId, token and password values |
| JOB_TIMEOUT_MS | 900000 per attempt, including waiting time |
| STAFF_STALL_MS | 300000 since the last checkpoint or acknowledgement |
| OPERATOR_GRACE_MS | 60000 without a connected operator during a checkpoint |
| MAX_RETRIES | 2 transient retries after the original attempt |

For a second store use a unique UUID plus two independent random base64url strings. Generate them privately with `node.exe -e "const c=require('node:crypto');console.log(JSON.stringify([{storeId:c.randomUUID(),token:c.randomBytes(32).toString('base64url'),password:c.randomBytes(32).toString('base64url')}]))"`. Place that JSON array on the EXTRA_TENANTS line. Every token and password must be unique. Preserve the store UUID when rotating credentials.

Run `npm.cmd run test` and `npm.cmd run test:e2e` after installing or updating Chrome. Browser tests use the installed executable. No Playwright browser download or administrator shell is needed.
