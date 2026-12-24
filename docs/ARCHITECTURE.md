# Architecture

Fastify serves a Thai console, JSON API, local assets and Orbit Play on one loopback port. Socket.IO shares the listener. The dashboard and the managed browser are separate clients. No request is sent to MAIN_API_URL.

## Boundaries

- `src/config` prepares the local environment. `src/security` issues opaque eight-hour operator sessions and single-use launch links. `src/middleware` validates strictly typed payloads with Zod.
- `src/api` authenticates each request, derives the tenant and serializes safe fields. `src/services` authenticates sockets, routes events by store and tracks operator presence. Anonymous clients can view the sign-in shell and mock screens.
- `src/database` owns SQLite WAL, synchronous transactions, queue ordering, leases, job snapshots, idempotent command replies and append-only history. Tuples of store and account, and store and email, are unique for all nonterminal jobs.
- `src/workers` drives the provider. `src/queue` contains backoff and heartbeat policy. `src/assist` counts live operator tabs per store.
- `src/browser` launches installed Chrome with a dedicated persistent context. `src/providers` contains the adapter contract and MOCK implementation. `src/mock-provider` supplies six local screens with visible checkpoints and synthetic profiles.

## Execution

1. A validated request creates a QUEUED row and a history entry inside BEGIN IMMEDIATE. Duplicate keys replay an existing response. A scheduler chooses eligible jobs by descending priority and then insertion sequence.
2. A claim reserves a lease, increments its fencing token, records a worker UUID and changes the job to STARTING_BROWSER. Every worker write checks store, account, job, worker and generation in the same database transaction. Observers receive events after commit.
3. The worker opens the managed context, enters RUNNING, types the synthetic email and advances to WAITING_FOR_STAFF. Chrome stays open and occupies a slot.
4. The operator confirms in the mock browser. A verified transition resumes the job. Explicit acknowledgement or a stalled job requires a manual resume. The first mock profile is selected, followed by the second checkpoint. Only Luna's success screen on the local origin permits completion.
5. VERIFYING records the result, closes Chrome and commits COMPLETED with progress 100 and lease release. Confirmed cancellation follows the same close-before-release rule. Known transient failures use delays of 1, 2, 4 seconds and so on, capped at 60 seconds. Exhaustion results in FAILED.

## Recovery

Workers heartbeat every five seconds. A heartbeat gap over 30 seconds, unexpected browser closure, a timeout or a suspected profile conflict leaves RECOVERY_REQUIRED. A live checkpoint without any operator for 60 seconds enters recovery with its browser intact. Reconnect, verify the open screen and manually resume. Five minutes without action on a connected checkpoint produces a stalled flag.

On restart, the server invalidates pre-restart leases and retains reservations. Verify the former Chrome process has closed before confirming restart or cancellation. Requeue keeps the reservation until the new claim raises the fence again. No uncertain lease expires automatically. Jobs already in the queue keep their due time. A single process must own each database. No distributed scheduling or remote browser attachment is implemented.

## Isolation and extension

The manager accepts UUID identifiers and creates `profiles/{storeId}/{accountId}`. Existing links and paths outside the configured project are rejected. Playwright communicates using its pipe. It blocks downloads, service workers, additional pages, web sockets and requests outside the local mock allowlist. Treat the host and its human operator as trusted. Browser routing is an application guard and does not replace OS network isolation.

To add a future approved simulator, implement the Provider contract with fixed navigation and verified checkpoints, add explicit schemas, define test fixtures, update the allowed routes, and rerun isolation and recovery tests. The automated queue accepts only MOCK.

## Manual Netflix handoff

The dashboard can independently launch installed Chrome using a fixed official Netflix URL and a dedicated directory under `profiles/manual-netflix/{storeId}/{accountId}`. The OS launches Chrome without Playwright or a debugging endpoint. A one-shot Windows UI Automation helper matches the executable, profile path, official HTTPS login document, and a unique visible non-password email control. Input travels on stdin. The helper skips nonempty fields and never clicks or submits. The browser remains independent when the bot stops. The human operator handles authentication and verification on the provider page. In [delegated mode](STAFF_RDP.md) the staff member claims the task and requests launch from the SaaS after connecting to the bot desktop. SQLite records a local reference, optional email label, timestamps and the operator's confirmation. Keep profile storage private. Closing a window or cancelling a pending entry does not sign out of Netflix.
