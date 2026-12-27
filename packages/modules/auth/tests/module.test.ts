import { Module } from 'aonida/models/types'
import { expect, test } from 'vite-plus/test'
import { FieldRegistry, ModelRegistry, resolveModules } from 'aonida/models/registry'
import { Model, text } from 'aonida/models/declarations'
import Auth from '../module.js'

test('Auth registers owned tables without document CRUD or extensions', () => {
  const modules = resolveModules([Auth])
  const registry = new ModelRegistry([], modules, new FieldRegistry())
  expect(Auth.models.map(model => model.tableName)).toContain('session')
  expect(registry.getAll()).toEqual([])
  const shadow = Model({ name: 'authSession', schema: { token: text() } })
  expect(() => new ModelRegistry([shadow], modules, new FieldRegistry())).toThrow(/conflicts/)
  expect(() => new ModelRegistry([], [...modules, {
    name: 'other', extensions: [{ model: 'authSession', fields: [] }],
  }], new FieldRegistry())).toThrow(/unknown model/)
})

test('invalid service declarations fail without evaluating getters', () => {
  let read = false
  const services = { get secret() { read = true; return () => 'secret' } }
  expect(() => Module({ name: 'invalid', services })).toThrow(/functions/)
  expect(read).toBe(false)
})

test('only registered methods belong to the Auth facade', () => {
  expect(Object.keys(Auth.services).sort()).toEqual([
    'authenticate', 'current', 'getSession', 'getUser', 'inviteUser', 'login', 'loginWithCode',
    'logout', 'permissions', 'requestPasswordReset', 'resetPassword', 'sendLoginCode', 'status',
  ])
})
