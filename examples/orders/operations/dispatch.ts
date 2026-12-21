import { z } from 'zod'

// Shared validation only. Keep the Operation handler in the server entry.
export const dispatch = z.strictObject({
  method: z.enum(['collection', 'courier']),
  packages: z.number().int().min(1).max(100),
  date: z.iso.date(),
  reference: z.string().regex(/^[A-Z0-9-]{4,32}$/).optional(),
  note: z.string().trim().max(120),
}).refine(value => value.method !== 'courier' || !!value.reference, {
  path: ['reference'], message: 'Enter the carrier reference.',
})
