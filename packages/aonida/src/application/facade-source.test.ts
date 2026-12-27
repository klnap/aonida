import { expect, test } from 'vite-plus/test'
import { facadeSource } from './facade-source.js'

test('facade bindings are deterministic, static and free of implementation imports', () => {
  const inventory = { name: 'inventory', methods: ['availability'] }
  const loans = { name: 'loans', methods: ['extend', 'approve'] }
  const empty = { name: 'empty', methods: [] }
  const source = facadeSource([loans, empty, inventory])
  expect(source).toBe(facadeSource([inventory, { ...loans, methods: ['approve', 'extend'] }]))
  expect(source).toContain('export const inventory = Object.freeze({')
  expect(source).toContain('export const loans = Object.freeze({')
  expect(source).toContain('module.get("loans")["approve"]')
  expect(source).not.toContain('empty')
})

test('reject conflicting exports and malformed identities before writing JavaScript', () => {
  const loans = { name: 'loans', methods: ['approve'] }
  for (const name of ['api', 'auth', 'module', 'class', 'then', 'content-transfer', 'a;b'])
    expect(() => facadeSource([{ ...loans, name }])).toThrow(/reserved facade/)
  expect(() => facadeSource([loans, loans])).toThrow(/Duplicate facade: loans/)
  for (const methods of [['approve', 'approve'], ['prototype'], ['x"']])
    expect(() => facadeSource([{ ...loans, methods }])).toThrow(/duplicate method: loans/)
})
