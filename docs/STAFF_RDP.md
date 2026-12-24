# Staff verification on a dedicated Windows desktop

This guide covers `STAFF_MODE=remote`. For Windows Home on one computer, see [local staff simulation](LOCAL_STAFF.md).

## What runs where

- The SaaS web app authenticates each staff member, checks store membership and obtains a task claim from the Bot Server. The staff member downloads an RDP connection file in their own browser.
- The target is a separate Windows Pro or Windows Server machine. Chrome, the bot process and its profile data belong on that host. Run the bot in the same interactive Windows session the assigned person will reach. A service in Session 0 or a second Windows session will not expose the intended Chrome window.
- Windows handles remote authentication and desktop permissions independently. The file asks for credentials, requires server authentication and disables drive and clipboard redirection. The RDP client still gives access to the entire permitted Windows desktop. Use an isolated, least-privilege workspace with no unrelated data. A task claim cannot revoke Windows access or terminate an established RDP session.
- In remote mode the development Windows Home machine is a client only. No network sharing or RDP setting is changed by this project.

## Deployment

1. Have the administrator prepare the target under the organization's remote access policy. Use a private connection such as a VPN or an approved gateway with trusted certificates. Do not expose port 3389, the dashboard or a debugging port directly to the Internet. Verify an authorized operator can reach the correct Windows desktop first.
2. Extract the bot bundle to its own directory on the target. Install Google Chrome and Node.js 26 or newer. Run `npm.cmd ci --include=dev` and `npm.cmd run build`. Run the launcher once to generate local credentials, then stop with `npm.cmd run stop`. Create new profiles on this computer. Never copy .env, session directories or the local database between machines.
3. Choose one SaaS store UUID. Generate an independent bridge secret in a private terminal using `node.exe -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` and store it in the secret manager. Use a separate secret per host. The local operator password and the primary service token are unrelated.
4. Configure the following settings on both backends. The SaaS process reads environment variables at startup. Keep all tokens server-side.

| Variable | Target bot .env | SaaS backend environment |
| --- | --- | --- |
| STAFF_SAAS_STORE_ID | The selected SaaS store UUID | The same UUID |
| STAFF_BRIDGE_TOKEN | New private secret | The same secret |
| STAFF_BOT_ORIGIN | Omit | A trusted private HTTPS origin exposing only POST /staff-assist, or an authenticated private tunnel ending on the SaaS host at http://127.0.0.1 with a dedicated port |
| STAFF_RDP_HOST | Omit | Fixed DNS name or IPv4 address of the approved Windows target, without scheme, port, slash or credentials |
| STAFF_RDP_USER_IDS | Omit | Optional comma-separated list of approved SaaS staff UUIDs. If omitted, all active STAFF and HEAD_STAFF members of the mapped store can claim |

5. The bot stays on 127.0.0.1. Provide the private HTTPS proxy or tunnel separately. The SaaS must also be reachable by the staff browser via an approved private HTTPS deployment. Loopback on the staff PC will not reach the server. Only the bot's primary store is mapped. Use one dedicated instance per Windows desktop.
6. Deploy the updated SaaS modules in `apps/api` and `apps/admin-web` alongside their existing server and UI entry points. Restart the SaaS backend and the bot on the target. The existing demo SaaS runtime remains subject to its deployment restrictions. The bot bundle does not contain the SaaS or its secrets.
7. In the bot console, choose Netflix and submit a task. Chrome stays closed until the assigned staff member claims it, connects to Windows and explicitly requests the open action. Access the staff menu from the selected store. Confirm only after finishing on Netflix. See [Thai steps](QUICK_START_TH.md).

## Operational limits

The bot reserves one desktop using SQLite and checks a fresh claim UUID for each assignment. Claims survive restart. If a user leaves unexpectedly, restore access to the original staff account and release the claim after reviewing the remote session. A downloaded file is a connection descriptor with a fixed hostname, not an expiring Windows credential. Changing a SaaS role or releasing a job does not delete the descriptor. Restrict Windows logon rights separately.

Only the email label is eligible for automatic entry. Locked, minimized or disconnected Windows sessions, an unexpected URL, an unrecognized language or an occupied field can require manual entry. The bot never submits the form or confirms authentication itself.

## Verification before rollout

Run `npm.cmd run build`, `npm.cmd run test` and `npm.cmd run test:e2e`. On a development machine with both checkouts, run `node.exe scripts/verify-staff.mjs C:\projects\streaming-rental-saas`. This uses local mock membership responses, temporary SQLite, the actual staff UI and API handlers, and a simulated Chrome handoff. Verify real RDP connectivity separately on the authorized target.

[Microsoft documents the supported Windows host editions](https://learn.microsoft.com/en-us/windows-server/remote/remote-desktop-services/remotepc/remote-desktop-allow-access) and [RDP file properties](https://learn.microsoft.com/en-us/azure/virtual-desktop/rdp-properties).
