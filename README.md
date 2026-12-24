# Streaming Bot Server

A Windows operator console with a local Orbit Play simulator and a separate manual Netflix sign-in option. Automated jobs use synthetic MOCK accounts. Netflix opens in an independent Chrome profile controlled by the operator. On Windows a one-shot accessibility helper can populate an empty email field. Passwords, verification codes and the Continue button remain manual.

## Start

Use Node.js 26 or newer, npm.cmd, and an installed copy of Google Chrome. Open `C:\streaming-bot-server` in a terminal, or double-click `start-bot.bat`. The launcher checks dependencies, builds the server and opens the dashboard using a short-lived login link.

```powershell
Set-Location -LiteralPath 'C:\streaming-bot-server'
npm.cmd ci --include=dev
npm.cmd run dev
```

In a second terminal in the same directory, run `npm.cmd run dashboard`. The [dashboard](http://localhost:4001/dashboard) also accepts the local operator password shown by `npm.cmd run show-access` in an interactive terminal. The [health check](http://127.0.0.1:4001/health) is public on loopback.

## Sign in to Netflix manually

Choose Bind Account and select Netflix. Keep the suggested local reference or edit it. You may leave the email field blank. If supplied, the email is saved in SQLite and offered to the verified Netflix email field during pending sign-in. Edit or disable it from the pending account card. Enter your credentials and complete verification on the official Netflix site in the separate Chrome window. Return to the console, select the pending account and explicitly confirm. Reopen it under Browser management. The console records your confirmation and cannot check the live Netflix session. Close or sign out from that window directly. Protect the dedicated Chrome profile directory just like any signed-in browser.

## Optional SaaS staff handoff

Use [local staff simulation](docs/LOCAL_STAFF.md) to claim an existing task or start a new one from the SaaS on the same Windows computer. The real Netflix site opens in a dedicated Chrome profile. Staff sign in and confirm manually.

See [Windows Pro or Server handoff](docs/STAFF_RDP.md) for the private service link, staff claim workflow and remote access prerequisites. Handoff is off unless configured. The application does not enable Remote Desktop, manage Windows rights or publish network ports.

## Try the MOCK workflow

1. Test Chrome from the dashboard, then close the test window using its button. It takes one concurrency slot.
2. Select MOCK in Bind Account and start a mock binding with a stable account reference. Keep the dashboard connected.
3. Confirm the demo email in Chrome. The bot selects Luna. Confirm the profile in Chrome.
4. Inspect the job details for the event history and final progress. If you acknowledge the job in the console, click Resume after confirming in Chrome.

Stop with Ctrl+C or `npm.cmd run stop`. The stop command targets only this project's runtime marker. Pending work survives a restart. Check any interrupted browser before confirming recovery.

## Commands

| Command | Effect |
| --- | --- |
| `npm.cmd run dev` | Run TypeScript directly with tsx |
| `npm.cmd run build` | Compile into dist |
| `npm.cmd run start` | Run the compiled server from the project root |
| `npm.cmd run typecheck` | Check source and test types |
| `npm.cmd run lint` | Run ESLint |
| `npm.cmd run test` | Run unit, database, authentication, queue, API and contract tests |
| `npm.cmd run test:e2e` | Run Google Chrome workflows with temporary profiles |
| `node scripts/openapi.mjs` | Regenerate and validate the OpenAPI document |
| `node scripts/verify-local.mjs` | Check a running server after a build using an isolated headless dashboard |

Tests use temporary databases and profiles under `test-results`. Set `TEST_VISIBLE=1` in the test process to see the binding browser. Production assets are read from `src/dashboard` and `src/mock-provider` at runtime. Keep those directories and node_modules alongside dist.

## Data and security

The first launch generates a unique store UUID and independent random service and operator credentials in `.env`. Protect the project directory using the local Windows account. Keep `.env`, `profiles`, `logs`, `data` and `test-results` private. Treat local Chrome storage and SQLite as sensitive even with demonstration data. Use one server per database. The API listens only on IPv4 loopback.

## Guides

- [Thai quick start](docs/QUICK_START_TH.md)
- [Windows setup and configuration](docs/WINDOWS_SETUP.md)
- [REST and event contract](docs/API.md) and [OpenAPI](docs/openapi.yaml)
- [Architecture and recovery](docs/ARCHITECTURE.md)
- [Future backend integration](docs/WEB_INTEGRATION.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
