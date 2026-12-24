# Local staff simulation on one Windows computer

Use the same interactive Windows desktop for the bot, Chrome and the SaaS browser. This setup needs no remote desktop service. The staff simulation uses the real Netflix sign-in page. Automated UI tests use isolated test records and intercept the final browser launch.

## Start this installation

Run the local SaaS PostgreSQL instance first. Double-click `start-local-staff.bat` in the bot folder. The launcher expects the adjacent SaaS checkout at `..\projects\streaming-rental-saas`, the existing Node dependencies, a built bot, the configured local files below and an interactive desktop with Chrome. It checks the services before starting them and opens [the SaaS application](http://127.0.0.1:3000/). Keep the console open if it started a service. Existing services keep their own lifecycle. Run `node.exe scripts/start-local-staff.mjs --check` to inspect configuration and readiness without starting processes or opening a browser.

The launcher uses browser mode by default. Apply SaaS migration V037 first. The SaaS starts with `.env.local-pin` and `.env.staff-local` in that order. The last file is private and ignored by Git. It supplies the development database URL and loopback settings for this installation. Existing local demo credentials are supported by the optional `ALLOW_SHORT_DEMO_LOGIN=yes` setting only on loopback. It does not reset any passwords. Keep it out of production.

| Setting | Bot .env | SaaS .env.staff-local |
| --- | --- | --- |
| STAFF_MODE | local | local |
| STAFF_SAAS_STORE_ID | UUID of one active demo store | same UUID |
| STAFF_BRIDGE_TOKEN | independent random 32-byte base64url secret | same secret |
| STAFF_BOT_ORIGIN | omit | http://127.0.0.1:4001 |
| HOST | 127.0.0.1 | 127.0.0.1 |
| PORT | 4001 | 3000 |

Keep both environment files, database files and Chrome profile directories private. Never put service secrets in browser code, screenshots or support messages. The bridge maps one SaaS store to the primary bot store. A local owner, staff member or head staff member of that store can use the page. The owner keeps the same membership. Local requests must come directly from the loopback browser. Forwarded requests are rejected.

## Open Gmail in Chrome and bind an account

The local launcher defaults to `GMAIL_ADAPTER=browser`. No Google client, consent screen or API token is required. Configure `NETFLIX_LOCAL_CHROME_ENABLED=yes` and any existing Chrome mappings in `.env.staff-local` for Netflix assistance. The launcher also recognizes these two settings from an existing `.env.gmail-live` file.

In the mapped store the owner enters an address under **อีเมลบัญชีสตรีมมิง** and selects **เพิ่มอีเมล**. Sign in directly on Google in the Chrome window opened by the bot. Check the full inbox address. Within ten minutes of the launch, select **ยืนยันว่าเข้า Gmail แล้ว** and **ไปผูกบัญชีสตรีมมิง**. Use **เปิด Gmail ด้วยบอท** to retry. The application records the owner's confirmation. Chrome retains the Google session. Clearing the confirmation only clears the local status. It leaves Chrome sessions and any earlier API grants untouched. Browser mode has no automatic mail watch.

### Tasks sent from the bot dashboard

Use **บัญชีสตรีมมิง → งานที่ส่งมาจากบอท**. Expanding the queue claims and opens a single available task or reopens your own task. With multiple tasks choose one explicitly. Polling never launches Chrome. The task email must match an active address that the owner has confirmed in this store. The bot checks the match again before it opens the Netflix login and the corresponding Gmail inbox in one Chrome window. Both tabs use the existing Gmail profile mapping. The **เปิดเฉพาะ Gmail** button reopens the mailbox without restarting Netflix sign-in. Only the assigned operator can reopen, release or confirm. Complete verification in Netflix before confirming in the store app.

In local browser mode, **ยืนยันว่าเข้าแล้ว** binds the verified address to Netflix and opens the account details in the shop. An existing active account retains all profiles and settings. A new account gets five local inventory profiles with the first marked primary. This action does not modify profiles on Netflix or assert a subscription expiry. The bot validates the assigned operator and records a receipt scoped to this claim. Retries use the same receipt. A quota or mailbox error leaves the task pending. Releasing the task creates no account.

Run `node.exe scripts/verify-staff.mjs C:\projects\streaming-rental-saas --local` to exercise this flow using simulated browser launches.

## Optional Gmail API mode

For installations using the previous read-only adapter, explicitly set `GMAIL_ADAPTER=live` in `.env.staff-local`, supply `.env.gmail-live` and restart the SaaS server.

In the mapped store, the owner selects **อีเมลบัญชีสตรีมมิง** (Streaming emails), enters the address and selects **เพิ่มอีเมล** (Add email). Chrome opens on the bot computer. Complete sign-in and consent directly with Google. The SaaS uses its configured loopback callback at `http://127.0.0.1:3000/v1/oauth/google/callback`. A one-time launch expires after 90 seconds and the consent state expires after five minutes. Use **เชื่อม Gmail** in the saved address to retry.

For a live local launch the server verifies the Google identity, checks the Gmail inbox with the existing read-only adapter and stores the encrypted grant before marking the address connected. No separate Gmail worker is required for this path. Chrome keeps the interactive session in its own profile. Google may ask for sign-in again. Disconnecting the grant in SaaS does not sign the browser out.

Select **ไปผูกบัญชีสตรีมมิง** to continue with the verified email in Streaming accounts. For work already sent from the bot dashboard, open **บัญชีสตรีมมิง** → **งานที่ส่งมาจากบอท**. Only the person who claimed a task can confirm or release it. Close the Chrome window before releasing the task. The legacy API mode still uses the separate account binding action.

## Change modes

Finish or release the current claim first. For [remote handoff](STAFF_RDP.md), reconfigure both sides for `STAFF_MODE=remote` and follow the remote setup guide. Use an independent bridge secret on the target installation. For standalone operation, remove the three bridge settings from the bot environment and start SaaS without the local staff link, retaining its normal database configuration. Restart the services and sign in again. The local launcher is only for local mode.

## Check a launch

In Streaming emails choose **ทดสอบบอท** without entering an address. Compare the run ID in the newly opened window with the receipt in the app and the matching `runId` in `logs/bot.log`. The log records a launch request. The browser must redeem a one-use request before the app shows a browser response. Close the new window and run the check again. A new run ID and a recognized profile marker demonstrate reuse of the isolated test profile.

Test profiles are under `%LOCALAPPDATA%\StreamingRental\ChromeChecks` on the bot computer. Email profiles use `%LOCALAPPDATA%\StreamingRental\ChromeProfiles` scoped to the store and email ID, except for existing explicitly configured Chrome profile mappings. Use **เปิด Gmail ด้วยบอท** on a verified email to reopen its inbox. The browser marker only verifies continuity of this site's local profile. It cannot prove that Google still accepts a sign-in, that no one is at the keyboard or that a password challenge was completed automatically. The latest launch receipt is held in memory for ten minutes. No password, OAuth ticket, Google cookie or mailbox content is written to the bot receipt.

## Verify changes

Run `node.exe scripts/verify-gmail.mjs C:\projects\streaming-rental-saas --browser` for the direct inbox flow with synthetic identities. Omit `--browser` to test API mode. The browser test intercepts Google navigation.

After `npm.cmd run build` in the bot project, run `node.exe scripts/verify-staff.mjs C:\projects\streaming-rental-saas --local` for the local flow. Omit `--local` for remote handoff tests. Both use a disposable bot database and a simulated SaaS identity. No real accounts are signed in or confirmed.
