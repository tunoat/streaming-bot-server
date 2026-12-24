export const backoff = (attempt: number) => Math.min(60_000, 1000 * 2 ** (attempt - 1))
export const workerHeartbeatMs = 5000
export const workerStaleMs = 30000
