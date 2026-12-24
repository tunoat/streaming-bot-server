import { writeFileSync, mkdirSync } from 'node:fs'
import { stringify } from 'yaml'
import SwaggerParser from '@apidevtools/swagger-parser'
const ref = (name) => ({ $ref: '#/components/schemas/' + name })
const str = { type: 'string' },
  bool = { type: 'boolean' },
  uuid = { ...str, format: 'uuid' },
  time = { type: 'integer', format: 'int64', description: 'Unix epoch milliseconds' }
const int = { type: 'integer', minimum: 0 },
  nullable = (field) => ({ ...field, nullable: true })
const array = (items) => ({ type: 'array', items })
const one = (...values) => ({ ...str, enum: values })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  ...(required.length ? { required } : {}),
})
const success = { type: 'boolean', enum: [true] },
  provider = one('MOCK')
const state = one(
  'QUEUED',
  'STARTING_BROWSER',
  'RUNNING',
  'WAITING_FOR_STAFF',
  'VERIFYING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'RECOVERY_REQUIRED',
)
const progress = { ...int, maximum: 100 }
const inputs = {
  requestId: uuid,
  storeId: uuid,
  accountId: uuid,
  provider,
  email: {
    ...str,
    format: 'email',
    maxLength: 180,
    description: 'Use example.com, example.org, example.net or a subdomain of .invalid.',
    example: 'demo@example.com',
  },
  priority: { ...int, maximum: 10, default: 0 },
  type: { ...one('BIND_ACCOUNT'), default: 'BIND_ACCOUNT' },
  reference: {
    ...str,
    maxLength: 64,
    minLength: 1,
    description: 'Letters, marks, digits, dot, underscore or hyphen.',
  },
}
const job = {
  ...inputs,
  jobId: uuid,
  workerId: nullable(uuid),
  status: state,
  progress,
  step: str,
  createdAt: time,
  startedAt: nullable(time),
  completedAt: nullable(time),
  updatedAt: time,
  heartbeatAt: nullable(time),
  attempt: int,
  runAt: time,
  error: nullable(str),
  result: nullable(object({ profile: str, provider })),
  checkpoint: { ...nullable(str), enum: ['EMAIL', 'PROFILE', null] },
  waitingSince: nullable(time),
  acknowledgedAt: nullable(time),
  stalled: bool,
}
const output = (fields) =>
  object(
    fields,
    Object.keys(fields).filter((key) => key !== 'reference'),
  )
const schemas = {
  Error: object({
    success: { type: 'boolean', enum: [false] },
    requestId: uuid,
    error: object({ code: str, message: str }),
  }),
  Ok: object({ success }),
  Health: object({ success, status: one('ok'), service: one('streaming-bot-server') }),
  Create: object(inputs, ['requestId', 'storeId', 'accountId', 'provider', 'email']),
  Accepted: object({ success, jobId: uuid, status: state }),
  Job: output(job),
  JobResponse: output({ success, ...job }),
  History: object({ at: time, status: state, progress, step: str, event: str, attempt: int }),
  Detail: output({ success, ...job, history: array(ref('History')) }),
  List: object({ success, jobs: array(ref('Job')), total: int }),
  Command: object(
    {
      requestId: uuid,
      confirmClosed: {
        ...bool,
        description: 'Only after an operator has checked that the old browser is closed.',
      },
    },
    [],
  ),
  BrowserCommand: object({ requestId: uuid }, []),
  Browser: object({
    accountId: uuid,
    jobId: nullable(uuid),
    openedAt: time,
    status: one('STARTING', 'OPEN', 'CLOSING'),
    test: bool,
  }),
  BrowserOpened: object({ success, browser: ref('Browser') }),
  Status: object({
    success,
    storeId: uuid,
    botName: str,
    online: bool,
    provider,
    headless: bool,
    chromeInstalled: bool,
    maxConcurrentJobs: int,
    browsers: array(ref('Browser')),
    counts: object(Object.fromEntries(state.enum.map((s) => [s, int]))),
    uptime: int,
    staffStallMs: int,
    graceMs: int,
    timeoutMs: int,
    active: array(ref('Job')),
  }),
  Login: object({
    password: { ...str, format: 'password', minLength: 1, maxLength: 128, writeOnly: true },
  }),
  Ticket: object({ success, code: { ...str, minLength: 43, maxLength: 43 } }),

  SavedProfiles: object({
    success,
    busy: bool,
    profiles: array(
      object({
        id: { ...str, pattern: '^[a-f0-9]{64}$' },
        kind: one('linked'),
        label: str,
        email: { ...str, format: 'email' },
      }),
    ),
  }),
  SavedOpen: object({ requestId: uuid, destination: one('chrome', 'gmail', 'netflix', 'disney') }),
  ManualProfile: object({
    accountId: uuid,
    reference: str,
    email: nullable({ ...str, format: 'email' }),
    status: one('PENDING', 'CONFIRMED', 'CANCELLED'),
    openedAt: nullable(time),
    confirmedAt: nullable(time),
  }),
  ManualProfiles: object({
    success,
    profiles: array(ref('ManualProfile')),
    delegated: bool,
    mode: one('standalone', 'local', 'remote'),
    claimedId: nullable(uuid),
  }),
  StaffRequest: {
    oneOf: [
      object({ action: one('list'), actorId: uuid, storeId: uuid }),
      object({
        action: one('gmail-test'),
        actorId: uuid,
        storeId: uuid,
        ticket: { ...str, pattern: '^[A-Za-z0-9_-]{43}$' },
      }),
      object(
        {
          action: one('gmail'),
          actorId: uuid,
          storeId: uuid,
          emailId: uuid,
          ticket: { ...str, pattern: '^[A-Za-z0-9_-]{43}$' },
          profile: { ...str, pattern: '^(Default|Profile [1-9][0-9]*)$' },
        },
        ['action', 'actorId', 'storeId', 'emailId', 'ticket'],
      ),
      object(
        {
          action: one('bind'),
          actorId: uuid,
          storeId: uuid,
          requestId: uuid,
          reference: { ...str, minLength: 1, maxLength: 64 },
          email: { ...str, format: 'email', maxLength: 254 },
        },
        ['action', 'actorId', 'storeId', 'requestId', 'reference'],
      ),
      object({ action: one('start'), actorId: uuid, storeId: uuid, requestId: uuid, accountId: uuid }),
      object({ action: one('claim'), actorId: uuid, storeId: uuid, accountId: uuid }),
      object({
        action: one('rdp', 'open', 'release'),
        actorId: uuid,
        storeId: uuid,
        accountId: uuid,
        claimId: uuid,
      }),
      object({
        action: one('complete'),
        actorId: uuid,
        storeId: uuid,
        accountId: uuid,
        claimId: uuid,
        confirmed: success,
      }),
    ],
  },
  StaffResponse: object(
    {
      success,
      runId: { ...str, pattern: '^[0-9a-f]{12}$' },
      bot: str,
      launchedAt: { ...str, format: 'date-time' },
      claimId: uuid,
      accountId: uuid,
      mode: one('local', 'remote'),
      completed: array(object({ reference: str, confirmedAt: nullable(time) })),
      busy: bool,
      emailFill: str,
      tasks: array(
        object(
          { reference: str, accountId: uuid, claimed: bool, mine: bool, claimId: uuid, opened: bool },
          ['accountId', 'reference', 'claimed', 'mine'],
        ),
      ),
    },
    ['success'],
  ),
  ManualResponse: object(
    {
      success,
      profile: ref('ManualProfile'),
      delegated: bool,
      emailFill: one('FILLED', 'ALREADY_FILLED', 'OCCUPIED', 'SKIPPED', 'UNVERIFIED', 'NOT_REQUESTED'),
    },
    ['success', 'profile'],
  ),
  ManualEmail: object({ requestId: uuid, email: nullable({ ...str, format: 'email', maxLength: 254 }) }),
  ManualOpen: object(
    {
      requestId: uuid,
      reference: { ...str, minLength: 1, maxLength: 64 },
      email: { ...str, format: 'email', maxLength: 254 },
    },
    ['requestId', 'reference'],
  ),
  ManualConfirm: object(
    {
      requestId: uuid,
      confirmed: { ...bool, enum: [true] },
      email: { ...str, format: 'email', maxLength: 254 },
    },
    ['requestId', 'confirmed'],
  ),
  ManualCommand: object({ requestId: uuid }),
  Empty: object({}),
}
const json = (schema) => ({ 'application/json': { schema: ref(schema) } })
const correlation = {
  name: 'X-Request-Id',
  in: 'header',
  schema: uuid,
  description: 'A UUID, otherwise the server generates one.',
}
const key = {
  name: 'Idempotency-Key',
  in: 'header',
  schema: { ...str, pattern: '^[a-zA-Z0-9._:-]{8,128}$' },
  description: 'Defaults to body.requestId. Supply at least one for a job or browser command.',
}
const pathId = { name: 'jobId', in: 'path', required: true, schema: uuid }
const responseId = { 'X-Request-Id': { schema: uuid } }
const response = (name, description = 'Success') => ({
  description,
  headers: responseId,
  content: json(name),
})
const errors = Object.fromEntries(
  [
    [400, 'Invalid input or missing command key'],
    [401, 'Authentication required'],
    [403, 'Origin, role or store forbidden'],
    [404, 'Resource unavailable in this tenant'],
    [409, 'Conflicting state, duplicate job or key'],
    [413, 'Body exceeds 8 KiB'],
    [415, 'Unsupported content type'],
    [429, 'Rate limited'],
    [500, 'Internal error'],
    [503, 'Browser unavailable'],
  ].map(([code, message]) => [code, response('Error', message)]),
)
function operation(operationId, summary, result, params = [], body, code = 200) {
  return {
    operationId,
    summary,
    parameters: [correlation, ...params],
    ...(body
      ? {
          requestBody: {
            required: !['Empty', 'Command', 'BrowserCommand'].includes(body),
            content: json(body),
          },
        }
      : {}),
    responses: {
      [code]: response(result, code === 202 ? 'Accepted for asynchronous execution' : 'Success'),
      ...errors,
    },
  }
}
const pub = (op) => ({ ...op, security: [] })
const view = (id, summary, mime = 'text/html') =>
  pub({
    operationId: id,
    summary,
    responses: { 200: { description: 'Local asset', content: { [mime]: { schema: str } } }, ...errors },
  })
const paths = {
  '/health': { get: pub(operation('health', 'Check loopback liveness', 'Health')) },
  '/status': {
    get: operation('status', 'Read tenant counters, active jobs and Chrome status', 'Status'),
  },
  '/dashboard': { get: view('dashboard', 'Thai operator console and sign-in') },
  '/mock': { get: view('mockProvider', 'Six-screen local simulation') },
  '/bindAccount': {
    post: operation('bindAccount', 'Queue one mock account binding', 'Accepted', [key], 'Create', 202),
  },
  '/jobs': {
    post: operation('createJob', 'Queue a BIND_ACCOUNT job', 'Accepted', [key], 'Create', 202),
    get: operation('listJobs', 'List newest jobs first', 'List', [
      { name: 'limit', in: 'query', schema: { ...int, minimum: 1, maximum: 200, default: 100 } },
      { name: 'offset', in: 'query', schema: { ...int, maximum: 1000000, default: 0 } },
    ]),
  },
  '/jobs/{jobId}': {
    get: operation('getJob', 'Read a job and ordered execution history', 'Detail', [pathId]),
  },
  '/session': {
    post: pub(operation('signIn', 'Create an eight-hour operator session', 'Ok', [], 'Login')),
  },
  '/session/launch': {
    post: {
      ...operation(
        'createTicket',
        'Issue a one-time 30-second local launch code',
        'Ticket',
        [],
        'Empty',
      ),
      security: [{ service: [] }],
    },
  },
  '/session/logout': {
    post: operation('logout', 'Invalidate the current browser session', 'Ok', [], 'Empty'),
  },
  '/session/open': {
    get: pub({
      operationId: 'redeemTicket',
      summary: 'Consume a one-time launch code',
      parameters: [
        {
          name: 'code',
          in: 'query',
          required: true,
          schema: { ...str, pattern: '^[A-Za-z0-9_-]{43}$' },
        },
      ],
      responses: {
        302: {
          description: 'Session set, redirect to /dashboard',
          headers: { Location: { schema: str }, 'Set-Cookie': { schema: str } },
        },
        ...errors,
      },
    }),
  },
  '/': {
    get: pub({
      operationId: 'home',
      summary: 'Open the dashboard',
      responses: { 302: { description: 'Redirect to /dashboard' }, ...errors },
    }),
  },
}
paths['/session'].post.responses[200].headers = {
  ...responseId,
  'Set-Cookie': { schema: str, description: 'HttpOnly SameSite=Strict operator cookie' },
}
for (const [cmd, description] of Object.entries({
  cancel: 'Close the job browser and cancel safely',
  resume: 'Verify a manual checkpoint or confirm recovery and requeue',
  assist: 'Acknowledge and switch to manual resume',
}))
  paths['/jobs/{jobId}/' + cmd] = {
    post: operation(cmd + 'Job', description, 'JobResponse', [pathId, key], 'Command'),
  }
for (const cmd of ['open', 'close'])
  paths['/browsers/test/' + cmd] = {
    post: operation(
      cmd + 'TestBrowser',
      cmd === 'open' ? 'Open a dedicated test Chrome' : 'Close this tenant’s test Chrome',
      cmd === 'open' ? 'BrowserOpened' : 'Ok',
      [key],
      'BrowserCommand',
    ),
  }
for (const [i, path] of [
  '/assets/icons.js',
  '/assets/app.js',
  '/assets/socket.js',
  '/assets/app.css',
  '/mock/site.css',
  '/mock/site.js',
].entries())
  paths[path] = {
    get: view(
      'asset' + i,
      'Local static asset',
      path.endsWith('.css') ? 'text/css' : 'application/javascript',
    ),
  }

const operatorOnly = (op) => ({ ...op, security: [{ operator: [] }] })
const manualId = { name: 'accountId', in: 'path', required: true, schema: uuid }
paths['/browsers/profiles'] = {
  get: operatorOnly(
    operation(
      'listSavedProfiles',
      'List Chrome profiles linked to email addresses in this store',
      'SavedProfiles',
    ),
  ),
}
paths['/browsers/profiles/{profileId}/open'] = {
  post: operatorOnly(
    operation(
      'openSavedProfile',
      'Launch a saved Chrome profile without changing the job status',
      'Ok',
      [
        { name: 'profileId', in: 'path', required: true, schema: { ...str, pattern: '^[a-f0-9]{64}$' } },
        key,
      ],
      'SavedOpen',
    ),
  ),
}
paths['/manual/netflix'] = {
  get: operatorOnly(
    operation('listManual', 'List local Netflix profile labels for this store', 'ManualProfiles'),
  ),
}
paths['/manual/netflix/open'] = {
  post: operatorOnly(
    operation(
      'openNetflix',
      'Hand off to visible Chrome at the official login page',
      'ManualResponse',
      [key],
      'ManualOpen',
    ),
  ),
}
for (const [action, summary] of Object.entries({
  email: 'Set or clear email autofill for a pending profile',
  reopen: 'Reuse a dedicated local profile',
  confirm: 'Record an operator attestation after manual login',
  cancel: 'Cancel local tracking of a pending sign-in without signing out',
})) {
  paths['/manual/netflix/{accountId}/' + action] = {
    post: operatorOnly(
      operation(
        'netflix_' + action,
        summary,
        'ManualResponse',
        [manualId, key],
        action === 'email' ? 'ManualEmail' : action === 'confirm' ? 'ManualConfirm' : 'ManualCommand',
      ),
    ),
  }
}
paths['/staff-assist'] = {
  post: {
    ...operation(
      'staffAssist',
      'Optional private staff bridge for one SaaS store',
      'StaffResponse',
      [],
      'StaffRequest',
    ),
    security: [{ staffBridge: [] }],
  },
}
const doc = {
  openapi: '3.0.3',
  info: {
    title: 'Streaming Bot Server',
    version: '1.0.0',
    description:
      'Local mock automation and operator-initiated Netflix handoff. See API.md for the Socket.IO event contract and idempotency rules.',
  },
  servers: [{ url: 'http://127.0.0.1:4001' }, { url: 'http://localhost:4001' }],
  security: [{ service: [] }, { operator: [] }],
  paths,
  components: {
    securitySchemes: {
      service: { type: 'http', scheme: 'bearer' },
      staffBridge: {
        type: 'http',
        scheme: 'bearer',
        description: 'Independent STAFF_BRIDGE_TOKEN known to the SaaS backend and bot only',
      },
      operator: { type: 'apiKey', in: 'cookie', name: 'bot_session' },
    },
    schemas,
  },
}
mkdirSync('docs', { recursive: true })
writeFileSync('docs/openapi.yaml', stringify(doc, { aliasDuplicateObjects: false, lineWidth: 110 }))
await SwaggerParser.validate('docs/openapi.yaml')
console.log('Validated ' + Object.keys(paths).length + ' OpenAPI paths.')
