# Troubleshooting

| Symptom | Check and resolution |
| --- | --- |
| PowerShell refuses npm.ps1 | Use `npm.cmd` and `npx.cmd` or double-click start-bot.bat. No policy change is needed |
| Node or SQLite fails to load | Run `node.exe --version`. Install Node 26 or later and run `npm.cmd ci --include=dev` in the project directory |
| EADDRINUSE | Check `Get-NetTCPConnection -LocalPort 4001 -State Listen`. If it is this server, run `npm.cmd run dashboard`. Otherwise choose another PORT in .env |
| Dashboard prompts for a password | Run `npm.cmd run dashboard` again for a fresh link. An interactive terminal can display the operator password with `npm.cmd run show-access`. Cookies are specific to localhost or 127.0.0.1 |
| Dashboard appears offline | Check /health, use the configured host and port, and allow local WebSocket connections. Sign in again after a restart |
| CHROME_NOT_FOUND | Set CHROME_PATH to the installed Google Chrome executable and restart. Keep HEADLESS=false for hands-on use |
| BROWSER_LIMIT or jobs stay queued | Close the dedicated test window using the dashboard. Check waiting and recovery jobs. They may still occupy slots |
| ACCOUNT_BUSY | Inspect the existing account and email job in this store. Complete, cancel or recover it before creating a new job |
| VERIFICATION_REQUIRED | Check the visible mock window and complete the correct step. Select Luna if choosing manually. If acknowledged, click Resume on the dashboard |
| Lost Chrome, timeout or restart | Verify that the original browser for this account has closed. Use the recovery prompt to start over or cancel. Keep the database and profile directory intact |
| Lost operator connection | Reconnect and inspect the live checkpoint. Click the confirmation in Chrome and manually resume. If the screen cannot be verified, cancel the tracked job and submit a fresh mock request |
| Launcher reports an error | Read the console and logs/bot.log. Check write access to the project and generated directories. Run build and start in the project root to see the specific failure |
| Tests fail after Chrome updates | Run `npm.cmd run typecheck`, `npm.cmd run test` and `npm.cmd run test:e2e`. Check test-results for local screenshots and verify the executable path |

To back up state, stop the server first. Preserve the data directory, tenant IDs and relevant bot profiles together in secure local storage. Never share .env, browser data, session links or unsanitized local database files.
