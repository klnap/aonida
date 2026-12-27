// Run only against an isolated, migrated test app. Both requests must be authenticated.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { reserve } from './index.js'

export async function verifyAllocation(app, ownerRequest, employeeRequest) {
  async function actor(request) {
    const identity = await app.run(({ auth }) => auth.authenticate(request))
    assert.equal(identity.status, 'ok')
    return identity.actor
  }
  const owner = await actor(ownerRequest)
  const employee = await actor(employeeRequest)
  assert.notEqual(owner.id, employee.id)
  const unit = await app.api.create({
    model: 'rentalUnit', data: { code: randomUUID(), pickupPoint: 'North' },
  }, { actor: owner })
  assert.equal(unit.pickupPoint, 'North')
  const attempt = async (actor, start, end) => {
    const order = await app.api.create({
      model: 'rentalOrder', data: { number: randomUUID() },
    }, { actor: owner })
    const input = { unitId: unit.id, orderId: order.id, expectedVersion: order.version, start, end }
    const key = randomUUID()
    return {
      input,
      execute: (idempotencyKey = key) => app.api.execute(reserve, input, { actor, idempotencyKey }),
    }
  }
  const requests = [
    await attempt(owner, '2027-01-01', '2027-01-05'),
    await attempt(employee, '2027-01-04', '2027-01-09'),
  ]
  const results = await Promise.allSettled(requests.map(r => r.execute()))
  const winner = results.findIndex(r => r.status === 'fulfilled')
  assert.ok(winner >= 0)
  const loser = results[1 - winner]
  assert.equal(loser.status, 'rejected')
  assert.ok(['BUSINESS_CONFLICT', 'CONCURRENCY_CONFLICT', 'REFERENCE_BUSY'].includes(loser.reason.code))
  assert.deepEqual(await requests[winner].execute(), results[winner].value)
  await assert.rejects(requests[1 - winner].execute(randomUUID()), { code: 'BUSINESS_CONFLICT' })
  const read = (model, id) => app.api.findById({ model, id }, { actor: owner })
  const { orderId, start, end } = requests[winner].input
  const current = await read('rentalUnit', unit.id)
  assert.deepEqual(JSON.parse(current.calendar), [{ orderId, start, end }])
  assert.equal((await read('rentalOrder', orderId)).state, 'reserved')
  assert.equal((await read('rentalOrder', requests[1 - winner].input.orderId)).state, 'pending')
  const adjacent = await attempt(employee, end, '2027-01-11')
  await adjacent.execute()
  assert.equal(JSON.parse((await read('rentalUnit', unit.id)).calendar).length, 2)
}
