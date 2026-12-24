export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    public detail?: string,
  ) {
    super(code)
  }
}
export const conflict = (code: string) => new AppError(409, code)
export class LostLease extends Error {
  constructor() {
    super('STALE_WORKER')
  }
}
export const safeError = (error: unknown) =>
  error instanceof AppError ? error.code : 'BROWSER_OPERATION_FAILED'
