import { expect, test } from 'vite-plus/test'
import {
  array,
  blocks,
  Model,
  group,
  text,
  userReference,
} from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const model = 'briefs'
const briefs = Model({
  name: model,
  lifecycle: { drafts: true, revisions: true },
  localization: 'none',
  schema: {
    info: group({ required: false, fields: { lead: userReference({ required: false }) } }),
    tasks: array({ required: false, fields: { label: text({ required: false }), assignee: userReference({ required: false }) } }),
    sections: blocks({ required: false, blocks: [{ id: 'review', fields: { editor: userReference({ required: false }) } }] }),
  },
})

test(
  'inactive assignments survive row moves but cannot be copied to another row or block',
  () =>
    customScenario([briefs], async ({ services: { api }, sql, owner }) => {
      const former = 'former-editor'
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${former}, 'Former', 'former@example.test', false)`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES (${former}, 'Former', 'Editor')`
      const draft = await api.create({
        model,
        data: {
          info: { lead: former },
          tasks: [
            { label: 'First', assignee: former },
            { label: 'Other', assignee: owner.id },
          ],
          sections: [{ type: 'review', editor: former }],
        },
      })
      await sql`UPDATE public.cms_users SET status='inactive' WHERE user_id=${former}`
      const key = { model, id: draft.id }
      const [first, other] = draft.tasks
      const saved = await api.update({
        ...key,
        expectedVersion: draft.version,
        data: {
          tasks: [other, { ...first, label: 'Moved' }],
        },
      })
      expect(saved.tasks).toMatchObject([other, { id: first.id, label: 'Moved', assignee: former }])
      const history = await api.findRevisions(key)
      const persisted = await api.findById(key)
      for (const data of [
        { tasks: [{ ...other, assignee: former }, first] },
        { tasks: [...saved.tasks, { label: 'New', assignee: former }] },
        { sections: [...draft.sections, { type: 'review', editor: former }] },
        { info: { lead: 'missing' } },
      ]) {
        await expect(
          api.update({ ...key, expectedVersion: saved.version, data }),
        ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(await api.findById(key)).toEqual(persisted)
      }
      expect(await api.findRevisions(key)).toEqual(history)
    }),
  30000,
)

test(
  'foreign structural identities cannot replace a row or a block even in a mixed write',
  () =>
    customScenario([briefs], async ({ services: { api }, owner }) => {
      const create = (label) =>
        api.create({
          model,
          data: {
            tasks: [{ label, assignee: owner.id }],
            sections: [{ type: 'review', editor: owner.id }],
          },
        })
      const target = await create('Target')
      const foreign = await create('Foreign')
      const key = { model, id: target.id }
      const before = await api.findById(key)
      const update = (data) => api.update({ ...key, data, expectedVersion: target.version })
      for (const data of [
        { tasks: [target.tasks[0], foreign.tasks[0]] },
        { tasks: [{ ...target.tasks[0], label: 'Changed' }], sections: foreign.sections },
      ]) {
        await expect(update(data)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(await api.findById(key)).toEqual(before)
      }
      const appended = await update({ tasks: [...target.tasks, { label: 'Local' }] })
      expect(appended.version).toBe(target.version + 1)
      expect(appended.tasks[0]).toEqual(target.tasks[0])
      expect(appended.tasks[1].id).toBeTruthy()
      expect([target.tasks[0].id, foreign.tasks[0].id]).not.toContain(appended.tasks[1].id)
    }),
  30000,
)

test(
  'revision recovery preserves unchanged history but cannot reassign an inactive editor',
  () =>
    customScenario([briefs], async ({ services: { api }, sql, owner }) => {
      const former = 'previous-reviewer'
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${former}, 'Former', 'former@example.test', false)`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES (${former}, 'Former', 'Editor')`
      const draft = await api.create({
        model,
        data: { info: { lead: former }, tasks: [{ label: 'Original' }] },
      })
      const key = { model, id: draft.id }
      const original = (await api.findRevisions(key)).results[0]
      const edited = await api.update({
        ...key,
        expectedVersion: draft.version,
        data: { tasks: [{ label: 'Changed' }] },
      })
      await sql`UPDATE public.cms_users SET status='inactive' WHERE user_id=${former}`
      const restore = (expectedVersion) =>
        api.restoreRevision({ ...key, revisionId: original.id, expectedVersion })
      const retained = await restore(edited.version)
      expect(retained).toMatchObject({ info: { lead: former }, tasks: [{ label: 'Original' }] })
      const changed = await api.update({
        ...key,
        expectedVersion: retained.version,
        data: { info: { lead: owner.id } },
      })
      const before = await api.findRevisions(key)
      await expect(restore(changed.version)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(await api.findById(key)).toMatchObject({
        version: changed.version,
        info: { lead: owner.id },
      })
      expect(await api.findRevisions(key)).toEqual(before)
      await sql`UPDATE public.cms_users SET status='active' WHERE user_id=${former}`
      expect(await restore(changed.version)).toMatchObject({ info: { lead: former } })
    }),
  30000,
)
