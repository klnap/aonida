import { CronExpressionParser } from 'cron-parser'
import { z } from 'zod'

// Exercise the same parser versions as the framework in workspace integration tests.
const legacy = z.strictObject({ amount: z.number().int() })
const current = z.strictObject({ version: z.literal(2), cents: z.number().int() })
const future = z.strictObject({ version: z.literal(3), cents: z.number().int() })

export const jobContracts = {
  legacy,
  future,
  compatible: z.union([
    current,
    legacy.transform(({ amount }) => ({ version: 2 as const, cents: amount })),
  ]),
  empty: z.object({}),
  pipeline: z.object({ step: z.string() }),
  amount: z.object({ amount: z.number() }),
  total: z.object({ total: z.number() }),
  calendar: z.object({ label: z.string().trim().min(1) }),
  recurrence: CronExpressionParser,
}
