import assert from 'node:assert/strict'

// Grade the observed network trace independently of the editor implementation.
export function gradeQueuedSave(writes, first, later) {
  assert.equal(writes.length, 2)
  assert.equal(writes[0].data.title, first)
  assert.equal(writes[1].data.title, later)
  assert.ok(Number.isSafeInteger(writes[0].expectedVersion) && writes[0].expectedVersion >= 1)
  assert.ok(Number.isSafeInteger(writes[1].expectedVersion) && writes[1].expectedVersion >= 1)
  assert.equal(writes[1].expectedVersion, writes[0].expectedVersion + 1)
  assert.equal(writes[1].mode, 'autosave')
}
