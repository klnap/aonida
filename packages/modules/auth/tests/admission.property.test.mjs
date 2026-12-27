import { expect, test, vi } from 'vite-plus/test'
import fc from 'fast-check'
import { attemptLimiter } from '../services/authentication/index.js'

// The model keeps only successful admissions in the current window.
function attempt([client, delay]) {
  return {
    check: () => true,
    toString: () => 'attempt(' + client + ', +' + delay + ')',
    run(model, real) {
      model.clock += delay
      real.now.mockReturnValue(model.clock)
      const history = model.history[client]
      if (model.clock - history[0] >= 100) history.length = 0
      const allowed = history.length < 2
      expect(real.admit(client)).toBe(allowed)
      if (allowed) history.push(model.clock)
    },
  }
}

test('retries share only their own client window and cannot extend it', () => {
  const now = vi.spyOn(Date, 'now')
  try {
    const action = fc
      .tuple(fc.constantFrom('a', 'b'), fc.constantFrom(0, 1, 49, 99, 100))
      .map(attempt)
    fc.assert(
      fc.property(fc.commands([action], { maxCommands: 45 }), (commands) => {
        fc.modelRun(
          () => ({
            model: { clock: 0, history: { a: [], b: [] } },
            real: { now, admit: attemptLimiter(2, 100) },
          }),
          commands,
        )
      }),
      { seed: 153103, numRuns: 120 },
    )
  } finally {
    now.mockRestore()
  }
})
