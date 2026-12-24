# Connecting a future SaaS backend

The current project is standalone. No SaaS source, database or credentials are used. MAIN_API_URL is reserved. The supported integration direction is a trusted backend on this Windows host calling the local API. A browser on a different computer resolves localhost to its own device. A remote deployment would need a separately designed authenticated transport.

## Backend flow

1. Keep store-to-token mappings in backend secret storage. Derive a store from the authenticated business user. Reject unrecognized accounts and authorize each requested operation. Never send the service token or operator password to frontend code.
2. Map each synthetic account to a stable UUID. Persist the request UUID and account UUID before sending. Retry with the original body and key after transport failures.
3. Save the accepted jobId. Subscribe to the tenant event stream or poll the detail route with backoff. Persist history or results according to the parent application's policy.
4. Direct a local operator to the console when a job waits. Acknowledge, complete the displayed mock checkpoint and resume. Never mark a binding complete solely because a POST returned 202.
5. On recovery, visually check the local context. Send confirmClosed only after the original window has been closed. Avoid automatic retry for a conflicting account or stale operator session.

## Example server-side JavaScript

Supply the secret and store ID through the backend's environment. This function can be called again with the same saved operation after a network timeout.

```js
export async function submitDemo({ requestId, accountId }) {
  const origin = 'http://127.0.0.1:4001'
  const headers = {
    Authorization: 'Bearer ' + process.env.BOT_API_TOKEN,
    'Content-Type': 'application/json',
    'Idempotency-Key': requestId,
  }
  const response = await fetch(origin + '/bindAccount', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers,
    body: JSON.stringify({
      requestId,
      storeId: process.env.STORE_ID,
      accountId,
      provider: 'MOCK',
      email: 'demo@example.com',
    }),
  })
  const json = await response.json()
  if (response.status !== 202) throw new Error(json.error.code)
  return json.jobId
}
```

Read the same tenant's `GET /jobs/{jobId}` using its Authorization header. Each action requires its own UUID. Use `socket.io-client` with `extraHeaders.Authorization` in the backend, subscribe to the events in [API.md](API.md), and reconcile after any disconnect. Keep remote clients outside the bot's local trust boundary.
