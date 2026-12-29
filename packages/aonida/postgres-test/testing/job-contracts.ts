import { CronExpressionParser } from 'cron-parser'
import { z } from 'zod'

// Exercise the same parser versions as the framework in workspace integration tests.
export const jobContracts = {
  empty: z.object({}),
  pipeline: z.object({ step: z.string() }),
  amount: z.object({ amount: z.number() }),
  total: z.object({ total: z.number() }),
  calendar: z.object({ label: z.string().trim().min(1) }),
  recurrence: CronExpressionParser,
}
