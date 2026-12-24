import { z } from 'zod'
import { AppError } from '../utils/errors.js'
export const uuid = z.uuid().transform((x) => x.toLowerCase())
export const email = z
  .email()
  .max(180)
  .toLowerCase()
  .refine((value) => /@(?:example\.(?:com|org|net)|[a-z\d.-]+\.invalid)$/.test(value))
export const jobSchema = z
  .object({
    requestId: uuid,
    storeId: uuid,
    accountId: uuid,
    provider: z.literal('MOCK'),
    email,
    priority: z.number().int().min(0).max(10).default(0),
    type: z.literal('BIND_ACCOUNT').default('BIND_ACCOUNT'),
    reference: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{M}\p{N}_.-]{1,64}$/u)
      .optional(),
  })
  .strict()
export const actionSchema = z
  .object({ requestId: uuid.optional(), confirmClosed: z.boolean().optional() })
  .strict()
export const testSchema = z.object({ requestId: uuid.optional() }).strict()
export const listSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict()
export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body)
  if (!result.success)
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      result.error.issues
        .map((i) => i.path.join('.') || 'body')
        .slice(0, 6)
        .join(', '),
    )
  return result.data
}
export function commandKey(header: unknown, requestId?: string) {
  const key = header ?? requestId
  if (typeof key !== 'string' || !/^[a-zA-Z0-9._:-]{8,128}$/.test(key))
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED')
  return key
}
