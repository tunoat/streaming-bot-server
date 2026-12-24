# API and events

Base URL `http://127.0.0.1:4001`. [OpenAPI contract](openapi.yaml). Use JSON for POST bodies with a maximum size of 8 KiB. Service clients supply `Authorization: Bearer <BOT_API_TOKEN>` in the header. The operator dashboard uses a same-origin, HttpOnly, SameSite=Strict session. Requests with a different host or origin are refused. The console never receives the service token.

## Resources

| Method | Route | Purpose |
| --- | --- | --- |
| GET | /health | Public liveness check |
| GET | /dashboard, /mock | Public operator shell and local simulation |
| POST | /session | Operator sign-in using the local password |
| POST | /session/launch | Service-only, single-use login ticket valid for 30 seconds |
| GET | /session/open?code=… | Redeem ticket, set cookie and redirect to dashboard |
| POST | /session/logout | Clear the session and disconnect its sockets |
| GET | /status | Tenant counters, active snapshots, local Chrome state and settings |
| POST | /bindAccount, /jobs | Submit a mock binding |
| GET | /jobs?limit=20&offset=0 | Newest first, maximum page size 200 |
| GET | /jobs/{jobId} | Snapshot and chronological history |
| POST | /jobs/{jobId}/assist | Acknowledge a waiting checkpoint and require manual resume |
| POST | /jobs/{jobId}/resume | Verify the visible checkpoint or confirm restart recovery |
| POST | /jobs/{jobId}/cancel | Cancel pending or running work |
| POST | /browsers/test/open, /browsers/test/close | Control the dedicated test profile |

## Create an operation

```json
{
  "requestId": "179f32e8-a96c-45ad-bbca-0504b35635ed",
  "storeId": "b0aad748-411e-4730-a54a-08a4bd41624b",
  "accountId": "ced32807-f36e-462a-b3b0-ad84c5117815",
  "provider": "MOCK",
  "email": "demo@example.com"
}
```

Use the store UUID belonging to the token. An initial request returns HTTP 202.

```json
{"success":true,"jobId":"befcbc5b-b74a-4f3a-bb61-438b7072cf3e","status":"QUEUED"}
```

Optional fields are `type` (BIND_ACCOUNT), `priority` (0 through 10, larger values first), and `reference` (1–64 letters, marks, digits, dots, hyphens or underscores). Use example.com, example.org, example.net or a test subdomain of .invalid. The reserved browser test account ends in 000000000001 with all other UUID digits zero apart from version 4 and variant 8.

Read `GET /jobs/{jobId}` for current state. The completed response includes `success: true`, `status: COMPLETED`, `progress: 100`, `result`, the account identifiers and the complete history. All timestamps are Unix milliseconds.

Supply a fresh UUID in `requestId` for each job or action. The optional `Idempotency-Key` header can supply the key for an action with an empty body. Create requests always require requestId. A key is scoped to the tenant. Repeat the same key and body after a transport failure. A changed payload under the same key gives 409. For a different action, use a new key. Commands are retained in the local database. Inspect current state after a crash because external browser operations and the SQLite reply cache are separate writes.

Action example, after the operator has checked that a former browser is closed, for a restart or cancellation in recovery only.

```json
{"requestId":"912d69a6-06a5-4ce5-9304-a166dd1c7753","confirmClosed":true}
```

## Failure handling

Send `X-Request-Id` as a UUID for correlation or use the server-generated response header. This is independent of command idempotency. Errors use `{"success":false,"requestId":"…","error":{"code":"…","message":"…"}}`. Expect 400 for validation, 401 for failed authentication, 403 for forbidden scope, 404 for unavailable jobs, 409 for state conflicts, 429 for rate limits and 503 for browser failures. The default limit is 600 HTTP requests per IP per minute. Sign-in accepts ten attempts per minute.

## Socket.IO

Connect on the same origin and default Socket.IO path. Use the operator cookie in a browser or a bearer header on server-side clients. Only operator sessions count for staff presence. Tenant events go to that store's room.

| Events | Payload |
| --- | --- |
| bot.connected, bot.heartbeat | botName and at in milliseconds, heartbeat every 5 seconds |
| browser.opened, browser.closed | accountId, jobId or null, status, openedAt, test, plus unexpected on close |
| job.created, job.started, job.progress | Job snapshot with current step, worker, status and progress |
| job.waiting_for_staff, job.resumed | Job snapshot including checkpoint, stalled and acknowledgedAt |
| job.completed, job.failed, job.cancelled | Terminal snapshot with result or error |

Recovery changes arrive as job.progress. Events are notifications. On connect and reconnect, fetch /status and /jobs, then fetch active details for any history gaps. A service socket cannot stand in for a human operator.

## Saved Chrome profiles

In **จัดการ Browser**, the operator selects an email address and opens Gmail, Netflix, Chrome or Disney+ in a new window of that same Chrome profile on the bot machine. The profile is still available after the window closes. Chrome can ask the operator to sign in again.

- `GET /browsers/profiles` returns one profile per linked email in the paired local store and a busy flag. The named Chrome profile takes precedence over any older folder for that email. Only explicit store bindings qualify.
- `POST /browsers/profiles/{profileId}/open` accepts a fresh UUID in `requestId` and one of `chrome`, `gmail`, `netflix` or `disney` in `destination`. The server checks the opaque profile ID again before launching. A missing or changed profile returns 404. A staff claim blocks the launch with 409.
- Both routes require a local operator session. The launch leaves queue and confirmation states unchanged. Start the paired services with `start-local-staff.bat` to import existing Chrome mappings for confirmed accounts.

## Operator-controlled Netflix login

These endpoints use an operator cookie. The store is derived from the session. All POST requests require a fresh requestId UUID and accept an optional Idempotency-Key. Credential, OTP, URL, script and profile-path parameters are rejected.

| Route | Effect |
| --- | --- |
| GET /manual/netflix | List local account labels, status and timestamps |
| POST /manual/netflix/open | Send reference and optional email. Open the official login URL with a new dedicated profile. A duplicate reference or email returns 409 |
| POST /manual/netflix/{accountId}/email | Set an email on a pending profile. Send null to disable future autofill |
| POST /manual/netflix/{accountId}/confirm | Send confirmed set to true and an optional email label after inspecting the actual account |
| POST /manual/netflix/{accountId}/reopen | Open the same Chrome directory. Reopening a cancelled handoff returns it to pending |
| POST /manual/netflix/{accountId}/cancel | Cancel local pending status. Chrome and the Netflix session remain under user control |

The manual.changed event contains no account data. Reload the manual list with an authorized session. PENDING means the profile awaits confirmation or a staff claim. An open or reopen response may contain emailFill. FILLED and ALREADY_FILLED indicate a matching field value, OCCUPIED preserves a different value, and SKIPPED or UNVERIFIED require a manual check. NOT_REQUESTED applies when no autofill was needed. CONFIRMED records an operator statement. Browser state and identity are never inferred from this flag. These profiles are separate from mock jobs, counters and automated browser limits.

## Staff handoff API

The optional POST /staff-assist endpoint authenticates a separate SaaS service token, limits access to the mapped store and accepts strict list, claim, open, complete and release payloads, plus mode-specific actions. The dashboard may queue a task and track its status. Delegation blocks local completion, cancellation or opening of the remote account. A claim token is valid only for its original staff member and account. [Remote setup and security](STAFF_RDP.md).

### Local mode

A local list response includes `mode`, `busy`, pending `tasks` and up to five `completed` references with confirmation timestamps. The SaaS backend derives actor and store from the authenticated request. Only the bot service receives the bridge key.

- `POST /v1/stores/:storeId/staff-assist/bind` accepts a UUID `requestId`, unique `reference` and optional `email`. It creates a pending profile and claims it for the caller.
- `POST /v1/stores/:storeId/staff-assist/:accountId/start` accepts a UUID `requestId` and claims an existing pending profile.
- Both open Chrome and wait for manual confirmation. For a transport retry reuse the same request ID and payload. A failed browser launch leaves the claim available for `open` or `release`. Only the holder can mark the opened task complete with an explicit `confirmed: true`.
- An owner can request `POST /v1/stores/:storeId/email-addresses/:emailId/connections/gmail/authorize` with `{"launch":"bot"}`. The local `gmail` command carries the store, actor, email ID, one-time launch ticket and optional validated Chrome profile name. The start URL is fixed to the local SaaS. The bot never receives the Google grant, the SaaS session or a password. A launch response only indicates that Chrome started. Read `GET /v1/stores/:storeId/email-addresses/:emailId/connection` for the verified result.
- Local mode rejects `rdp`. Remote mode rejects `bind`, `gmail` and `start`. See [local setup](LOCAL_STAFF.md).
