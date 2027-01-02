import { importExportModule } from '../../modules/content-transfer/module.js'
import { expect, test } from 'vite-plus/test'
import { Model, group, reference, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const model = 'bulletins'
const required = { localized: true, required: true }
const models = [
  Model({ name: 'authors', localization: 'none', schema: { name: text({ required: false }) } }),
  Model({
    name: model,
    localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    content: { public: true },
    schema: {
      title: text({ required: false, ...required, content: { public: true } }),
      info: group({ required: false, fields: { summary: text(required) } }),
      author: reference('authors', { required: false, ...required }),
      reviewers: reference('authors', { required: false, ...required, many: true }),
      format: text({ required: false, localized: true }),
      credit: text({ required: false, ...required, dashboard: { condition: { field: 'format', equals: 'photo' } } }),
    },
  }),
]
function run(exercise, policy, modules = []) {
  return customScenario(
    policy ? [models[0], { ...models[1], publicationCompleteness: policy }] : models,
    async ({ services, request, sql, owner, dashboard }) => {
      const { api, content } = services
      await request('locales', 'POST', { code: 'de' }, 201)
      await request('default-locale', 'PUT', { code: 'pl' })
      const author = await api.create({ model: 'authors', data: { name: 'Ada' } })
      const complete = (title) => ({
        title,
        author: author.id,
        reviewers: [author.id],
        info: { summary: title + ' summary' },
        format: 'text',
        credit: 'Editor',
      })
      const first = await api.create({
        model,
        locale: 'pl',
        mode: 'draft',
        data: complete('Polska'),
      })
      const key = { model, id: first.id }
      const en = await api.createLocale({
        ...key,
        locale: 'en',
        data: { ...complete('English'), info: {} },
        expectedVersion: first.version,
      })
      const de = await api.createLocale({
        ...key,
        locale: 'de',
        data: {},
        expectedVersion: en.version,
      })
      const read = (locale, stage = 'draft') => api.findById({ ...key, locale, stage })
      const visible = async (locale) =>
        (
          await content.query({ model, operation: 'find', locale, select: { title: true } })
        ).results.map((item) => item.title)
      const path = 'models/' + model + '/documents/' + key.id + '/'
      const update = (locale, data, expectedVersion) =>
        api.update({ ...key, locale, scope: 'localized', mode: 'draft', data, expectedVersion })
      await exercise({
        api,
        request,
        sql,
        services,
        dashboard,
        owner,
        complete,
        key,
        version: de.version,
        read,
        visible,
        path,
        update,
      })
    },
    modules,
  )
}

test(
  'the default translation cannot complete missing localized group children or references',
  () =>
    run(async ({ api, key, version, visible, read, request, path }) => {
      expect((await read('en')).info?.summary).toBeNull()
      expect((await read('de')).title).toBeNull()
      const live = await api.publish({
        ...key,
        locale: 'pl',
        expectedVersion: version,
        includeShared: true,
      })
      expect(await visible('pl')).toEqual(['Polska'])
      for (const locale of ['en', 'de']) {
        const input = { locale, expectedVersion: live.version }
        await expect(api.publish({ ...key, ...input })).rejects.toMatchObject({
          code: 'PUBLICATION_VALIDATION_ERROR',
        })
        await request(path + 'publish', 'POST', input, 400)
        expect(await read(locale, 'published')).toBeNull()
        expect(await visible(locale)).toEqual([])
        expect((await read(locale)).version).toBe(live.version)
      }
    }),
  60000,
)

const invalid = { code: 'PUBLICATION_VALIDATION_ERROR' }
test(
  'publish all preserves the last live revision and every draft until all translations are complete',
  () =>
    run(async ({ api, key, version, visible, read, request, path, update, complete }) => {
      const live = await api.publish({
        ...key,
        locale: 'pl',
        expectedVersion: version,
        includeShared: true,
      })
      const edit = await update('pl', { title: 'Nowa' }, live.version)
      const en = await update('en', complete('English'), edit.version)
      const de = await update('de', { ...complete('Deutsch'), author: null }, en.version)
      const locales = ['en', 'pl', 'de']
      const drafts = () => Promise.all(locales.map((locale) => read(locale)))
      const publicTitles = () => Promise.all(locales.map((locale) => visible(locale)))
      const before = await drafts()
      const revision = () => request(path + 'revisions?locale=pl&pagination={"limit":10}')
      const history = await revision()
      const input = { expectedVersion: de.version, confirmShared: true }
      await expect(api.publishAll({ ...key, ...input })).rejects.toMatchObject(invalid)
      expect(await publicTitles()).toEqual([[], ['Polska'], []])
      const failure = await request(path + 'publish-all', 'POST', input, 400)
      expect(failure.error.code).toBe(invalid.code)
      expect(await revision()).toEqual(history)
      expect(await drafts()).toEqual(before)
      expect(await publicTitles()).toEqual([[], ['Polska'], []])
      const ready = await update('de', complete('Deutsch'), de.version)
      const { result } = await request(path + 'publish-all', 'POST', {
        ...input,
        expectedVersion: ready.version,
      })
      expect(result.publishedLocales.sort()).toEqual(['de', 'en', 'pl'])
      expect(await publicTitles()).toEqual([['English'], ['Nowa'], ['Deutsch']])
      await api.unpublish({ ...key, locale: 'en', expectedVersion: result.version })
      expect(await publicTitles()).toEqual([[], ['Nowa'], ['Deutsch']])
      expect(await read('en')).toMatchObject({ title: 'English' })
    }),
  60000,
)

test(
  'started locales enforce conditional requirements in their own translation',
  () =>
    run(async ({ api, key, version, complete, update, visible }) => {
      const publish = (expectedVersion) =>
        api.publish({ ...key, locale: 'pl', expectedVersion, includeShared: true })
      await expect(publish(version)).rejects.toMatchObject({
        ...invalid,
        issues: expect.arrayContaining([
          expect.objectContaining({ locale: 'en', field: 'info.summary' }),
        ]),
      })
      const photo = await update(
        'en',
        { ...complete('English'), format: 'photo', credit: null },
        version,
      )
      await expect(publish(photo.version)).rejects.toMatchObject({
        ...invalid,
        issues: expect.arrayContaining([
          expect.objectContaining({ locale: 'en', field: 'credit' }),
        ]),
      })
      expect(await visible('pl')).toEqual([])
      const ready = await update('en', { format: 'text' }, photo.version)
      await publish(ready.version)
      expect(await visible('pl')).toEqual(['Polska'])
      expect(await visible('en')).toEqual([])
    }, 'started-locales'),
  60000,
)

test(
  'all locales policy includes an empty translation and requires a local relationship',
  () =>
    run(async ({ api, key, version, complete, update, visible }) => {
      const publish = (expectedVersion) =>
        api.publish({ ...key, locale: 'pl', expectedVersion, includeShared: true })
      const en = await update('en', complete('English'), version)
      await expect(publish(en.version)).rejects.toMatchObject({
        ...invalid,
        issues: expect.arrayContaining(
          ['title', 'author', 'info.summary'].map((field) =>
            expect.objectContaining({ locale: 'de', field }),
          ),
        ),
      })
      const de = await update('de', complete('Deutsch'), en.version)
      await publish(de.version)
      expect(await visible('pl')).toEqual(['Polska'])
      expect(await visible('de')).toEqual([])
    }, 'all-locales'),
  60000,
)

async function schedule(
  { api, key, owner, sql, services: { publicationSchedules: schedules, jobs } },
  version,
) {
  const locale = 'pl'
  const { token } = await api.previewImpact({
    ...key,
    locale,
    operation: 'publish',
    includeShared: true,
  })
  const record = await schedules.create(
    {
      model,
      documentId: key.id,
      action: 'publish',
      includeShared: true,
      expectedVersion: version,
      locales: [locale],
      startsAt: new Date(Date.now() + 300000).toISOString(),
      timeZone: 'Europe/Warsaw',
      impactTokens: [{ locale, token }],
    },
    owner.id,
  )

  return async () => {
    await sql`UPDATE public.cms_publication_schedule SET starts_at=now()-interval '1 minute' WHERE id=${record.id}::uuid`
    await sql`UPDATE public.cms_job_execution SET scheduled_at=now()-interval '1 minute' WHERE id=${record.startExecutionId}::uuid`
    await jobs.processBatch({ limit: 10 })

    return schedules.get(record.id)
  }
}
test(
  'a scheduled translation cannot publish a draft that became incomplete after review',
  () =>
    run(async (context) => {
      const { version, update, read, visible } = context
      const execute = await schedule(context, version)
      const edit = await update('pl', { title: null }, version)
      expect(await execute()).toMatchObject({ status: 'conflict' })
      expect(await read('pl')).toMatchObject({ title: null, version: edit.version })
      expect(await visible('pl')).toEqual([])
    }),
  60000,
)

test(
  'a scheduled publication rechecks new locale requirements even when the draft version is unchanged',
  () =>
    run(async (context) => {
      const { version, update, read, visible, request, complete } = context
      const en = await update('en', complete('English'), version)
      const de = await update('de', complete('Deutsch'), en.version)
      const execute = await schedule(context, de.version)
      await request('locales', 'POST', { code: 'fr' }, 201)
      expect((await read('pl')).version).toBe(de.version)
      expect(await execute()).toMatchObject({ status: 'conflict' })
      expect(await visible('pl')).toEqual([])
      expect((await read('pl')).version).toBe(de.version)
    }, 'all-locales'),
  60000,
)

test(
  'blank localized text cannot replace a live translation through either publication interface',
  () =>
    run(async ({ api, key, version, visible, read, request, path, update }) => {
      const locale = 'pl'
      const live = await api.publish({
        ...key,
        locale,
        expectedVersion: version,
        includeShared: true,
      })
      let expectedVersion = live.version
      for (const [field, data] of [
        ['title', { title: ' \t\u00a0' }],
        ['info.summary', { title: 'Next', info: { summary: '' } }],
      ]) {
        const edit = await update(locale, data, expectedVersion)
        expectedVersion = edit.version
        const input = { locale, expectedVersion }
        await expect(api.publish({ ...key, ...input })).rejects.toMatchObject({
          ...invalid,
          issues: expect.arrayContaining([
            expect.objectContaining({ field, locale, code: 'REQUIRED_FIELD' }),
          ]),
        })
        const failure = await request(path + 'publish', 'POST', input, 400)
        expect(failure.error.code).toBe(invalid.code)
        expect(await visible(locale)).toEqual(['Polska'])
        expect(await read(locale)).toMatchObject({ ...data, version: expectedVersion })
      }
    }),
  60000,
)

test(
  'an empty required localized relationship list is a valid draft but cannot go live',
  () =>
    run(async ({ api, key, version, visible, read, update }) => {
      const locale = 'pl'
      const edit = await update(locale, { reviewers: [] }, version)
      expect((await read(locale)).reviewers).toEqual([])
      await expect(
        api.publish({ ...key, locale, expectedVersion: edit.version, includeShared: true }),
      ).rejects.toMatchObject({
        ...invalid,
        issues: expect.arrayContaining([
          expect.objectContaining({ field: 'reviewers', locale, code: 'REQUIRED_FIELD' }),
        ]),
      })
      expect(await visible(locale)).toEqual([])
    }),
  60000,
)

test(
  'bulk publication separates an invalid translation set from an independent complete record',
  () =>
    run(async ({ api, key, version, visible, read, request, complete }) => {
      const ready = await api.create({ model, locale: 'pl', data: complete('Ready') })
      const input = { ids: [key.id, ready.id], change: { kind: 'publish-all' } }
      const submit = (action, body) =>
        request('models/' + model + '/collection-changes/' + action, 'POST', body)
      const preview = await submit('preview', input)
      expect(preview.records.map((row) => row.status)).toEqual(['blocked', 'ready'])
      const result = await submit('execute', {
        ...input,
        token: preview.token,
        confirmShared: true,
      })
      expect(result.records.map((row) => row.status)).toEqual(['blocked', 'completed'])
      expect((await read('en')).version).toBe(version)
      expect(await visible('pl')).toEqual(['Ready'])
      expect(await visible('en')).toEqual([])
    }),
  60000,
)

test(
  'imported publication metadata does not promote incomplete translations',
  () =>
    run(
      async ({ api, key, dashboard, visible }) => {
        const client = await dashboard()
        const file = await client.exportContentTransfer(model, {
          scope: 'selected',
          ids: [key.id],
          locales: ['pl', 'en', 'de'],
          format: 'json',
        })
        const payload = JSON.parse(await file.blob.text())
        const [doc] = payload.documents
        delete doc.id
        doc.state = 'published'
        const upload = new File([JSON.stringify(payload)], 'draft.json', {
          type: 'application/json',
        })
        const result = await client.importContentTransfer(model, upload, { mode: 'create' })
        expect(result).toMatchObject({ created: 1, failed: 0 })
        const copy = (await api.find({ model, locale: 'en' })).results.find(
          (item) => item.id !== key.id,
        )
        expect(copy.info.summary).toBeNull()
        await expect(
          api.publishAll({
            model,
            id: copy.id,
            expectedVersion: copy.version,
            confirmShared: true,
          }),
        ).rejects.toMatchObject(invalid)
        for (const locale of ['pl', 'en', 'de']) expect(await visible(locale)).toEqual([])
      },
      undefined,
      [importExportModule],
    ),
  60000,
)

test.each([undefined, 'all-locales'])('campaign readiness uses selected translations under %s', async policy => {
  const page = Model({ name: 'page', localization: 'field', lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: true, localized: true }), slug: text({ required: true }) } })
  await customScenario([policy ? { ...page, publicationCompleteness: policy } : page], async ({ services: { api, contentReleases }, owner }) => {
    const row = await api.create({ model: 'page', locale: 'en', data: { title: 'English', slug: 'landing' } })
    const release = await contentReleases.create({ name: 'English only', entries: [] }, owner.id)
    const source = { model: 'page', documentId: row.id, from: { kind: 'draft' }, action: 'add' }
    const shared = await contentReleases.campaign(release.id, { ...source, scope: 'shared', expectedVersion: release.version }, owner.id)
    const english = await contentReleases.campaign(release.id, { ...source, scope: 'locale', locale: 'en',
      expectedVersion: shared.releaseVersion }, owner.id)
    const review = () => contentReleases.review(release.id, english.releaseVersion, owner.id)
    expect((await review()).ready).toBe(!policy)
    const publish = () => contentReleases.publish(release.id, english.releaseVersion, owner.id)
    if (policy) await expect(publish()).rejects.toThrow()
    else await publish()
    const live = await api.findById({ model: 'page', id: row.id, locale: 'en', stage: 'published' })
    if (policy) {
      expect(live).toBeNull()
      await api.createLocale({ model: 'page', id: row.id, locale: 'pl', expectedVersion: row.version, data: {} })
      const polish = await contentReleases.campaign(release.id, { ...source, scope: 'locale', locale: 'pl',
        expectedVersion: english.releaseVersion }, owner.id)
      const filled = await contentReleases.campaign(release.id, { action: 'patch', memberId: polish.member.id,
        expectedMemberVersion: polish.member.version, patch: { title: 'Polska' } }, owner.id)
      expect((await contentReleases.review(release.id, filled.releaseVersion, owner.id)).ready).toBe(true)
      await contentReleases.publish(release.id, filled.releaseVersion, owner.id)
      expect(await api.findById({ model: 'page', id: row.id, locale: 'pl', stage: 'published' })).toMatchObject({ title: 'Polska' })
    } else expect(live).toMatchObject({ title: 'English', slug: 'landing' })
  })
}, 60000)

test('a reserved shared relationship must resolve for every selected translation', () => {
  const lifecycle = { drafts: true, revisions: true }
  const title = text({ required: true, localized: true })
  const target = Model({ name: 'target', localization: 'field', lifecycle, schema: { title } })
  const page = Model({ name: 'page', localization: 'field', lifecycle,
    schema: { title, link: reference('target', { required: true, localized: false }) } })
  return customScenario([page, target], async ({ services: { api, contentReleases }, owner }) => {
    const row = await api.create({ model: 'target', locale: 'en', data: { title: 'English' } })
    const key = { model: 'target', id: row.id }
    const en = await api.publish({ ...key, locale: 'en', expectedVersion: row.version, includeShared: true })
    const campaign = await contentReleases.create({ name: 'Both translations', entries: [] }, owner.id)
    let version = campaign.version
    let documentId
    for (const locale of [null, 'pl', 'en']) {
      const current = await contentReleases.campaign(campaign.id, { action: 'add', expectedVersion: version,
        model: 'page', ...(locale ? { documentId, scope: 'locale', locale } : { scope: 'shared' }), from: { kind: 'new' } }, owner.id)
      documentId = current.member.documentId
      const edited = await contentReleases.campaign(campaign.id, { action: 'patch', memberId: current.member.id,
        expectedMemberVersion: current.member.version, patch: locale ? { title: locale } : { link: row.id } }, owner.id)
      version = edited.releaseVersion
    }
    const review = () => contentReleases.review(campaign.id, version, owner.id)
    expect((await review()).ready).toBe(false)
    await expect(contentReleases.publish(campaign.id, version, owner.id)).rejects.toThrow()
    expect(await api.findById({ model: 'page', id: documentId, locale: 'en' })).toBeNull()
    const pl = await api.createLocale({ ...key, locale: 'pl', expectedVersion: en.version, data: { title: 'Polska' } })
    await api.publish({ ...key, locale: 'pl', expectedVersion: pl.version, includeShared: false })
    expect((await review()).ready).toBe(true)
    await contentReleases.publish(campaign.id, version, owner.id)
    expect(await api.findById({ model: 'page', id: documentId, locale: 'pl', stage: 'published' })).toMatchObject({ link: row.id })
  })
}, 60000)
