export const states = [
  'QUEUED',
  'STARTING_BROWSER',
  'RUNNING',
  'WAITING_FOR_STAFF',
  'VERIFYING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'RECOVERY_REQUIRED',
] as const
export type State = (typeof states)[number]
export const terminal = (state: State) => ['COMPLETED', 'FAILED', 'CANCELLED'].includes(state)
export type Checkpoint = 'EMAIL' | 'PROFILE'
export interface Tenant {
  storeId: string
  token: string
  password: string
}
export interface JobInput {
  requestId: string
  storeId: string
  accountId: string
  email: string
  provider: 'MOCK'
  priority: number
  type: 'BIND_ACCOUNT'
  reference?: string
}
export interface Job extends JobInput {
  jobId: string
  workerId: string | null
  status: State
  progress: number
  step: string
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  updatedAt: number
  heartbeatAt: number | null
  attempt: number
  runAt: number
  fence: number
  error: string | null
  result: { profile: string; provider: 'MOCK' } | null
  checkpoint: Checkpoint | null
  waitingSince: number | null
  acknowledgedAt: number | null
  stalled: boolean
}
export type History = {
  at: number
  status: State
  progress: number
  step: string
  event: string
  attempt: number
}
export interface Lease {
  jobId: string
  storeId: string
  accountId: string
  fence: number
  workerId: string
}
export type Notify = (storeId: string, event: string, data: unknown) => void
export const publicJob = (job: Job) => {
  const { fence, ...safe } = job
  void fence
  return safe
}
