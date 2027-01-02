import { z } from 'zod'

export const appointmentIdentitySchema = z.object({
  day: z.string().date(),
  start: z.number().int().min(0).max(1439),
  staff: z.number().int().positive(),
  service: z.number().int().nonnegative(),
  branch: z.number().int().nonnegative().optional(),
})

export const appointmentContextSchema = z.object({
  accountId: z.number().int().positive(),
  source: z.enum(['public_web','owner','staff','telegram','vk','max','system']),
  actor: z.object({
    role: z.enum(['guest','client','owner','staff','system']),
    actorId: z.number().int().positive().optional(),
    clientId: z.number().int().positive().optional(),
    staffId: z.number().int().positive().optional(),
  }),
  requestId: z.string().max(128).optional(),
  idempotencyKey: z.string().min(16).max(128).optional(),
  expectedVersion: z.number().int().positive().optional(),
})
