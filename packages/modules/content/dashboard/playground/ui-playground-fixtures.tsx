import { useEditorForm, EditorFormProvider } from 'aonida/dashboard/models/editor-form.js'
import { Icon, Button, Container, Heading, Text } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { filterGroups } from 'aonida/contracts/dashboard'
import { mediaFilterComparison } from 'aonida/contracts/dashboard'
import { useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { CommentEntry, CommentIdentity, CommentPage, CommentThreadView } from '@aonida/modules/browser'
import type { MediaCatalogEntry, MediaCatalogPage, MediaCatalogQuery, MediaDeleteResult, MediaIdentity, MediaKind, MediaUsagePage } from '@aonida/modules/browser'
import { DashboardClient } from 'aonida/dashboard/api/client.js'
import type { CommentThreadPage, CommentThreadResult } from 'aonida/dashboard/api/client.js'
import { CommentsDrawer, documentCommentTarget } from '../../../comments/dashboard/comments/comments-drawer.js'
import type { CommentTarget } from '../../../comments/dashboard/comments/comments-drawer.js'
import { DashboardClientContext, bootstrapKey } from 'aonida/dashboard/api/dashboard-queries.js'
import type { DashboardBootstrap, DashboardDocument, DashboardDocumentResult, DashboardFindResult, DashboardMediaMetadata } from 'aonida/contracts/dashboard'
import { RelationshipPicker } from 'aonida/dashboard/models/fields/relationship-picker.js'
import { RichTextFieldEditor } from '../rich-text-editor.js'
import { DocumentJsonModal } from '../document-json-modal.js'
import { MediaWorkspace } from '../../../media/dashboard/media/media-workspace.js'
import { MediaInspector } from '../../../media/dashboard/media/media-inspector.js'
import type { MediaSelection } from '../../../media/dashboard/media/media-workspace.js'
import type { MediaViewState } from 'aonida/dashboard/api/media-state.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'

const articleModel = 'fixture-articles'
const mediaModel = 'fixture-assets'
const articleIds = ['doc_01aaaaaaaaaaaaaaaaaaaaaaaa', 'doc_01bbbbbbbbbbbbbbbbbbbbbbbb'] as const
const assetIds = ['doc_01cccccccccccccccccccccccc', 'doc_01dddddddddddddddddddddddd', 'doc_01eeeeeeeeeeeeeeeeeeeeeeee', 'doc_01ffffffffffffffffffffffff', 'doc_01gggggggggggggggggggggggg', 'doc_01hhhhhhhhhhhhhhhhhhhhhhhh', 'doc_01kkkkkkkkkkkkkkkkkkkkkkkk', 'doc_01mmmmmmmmmmmmmmmmmmmmmmmm', 'doc_01nnnnnnnnnnnnnnnnnnnnnnnn', 'doc_01pppppppppppppppppppppppp', 'doc_01qqqqqqqqqqqqqqqqqqqqqqqq'] as const
const timestamp = '2026-01-01T00:00:00.000Z'
const created = { createdAt: timestamp, updatedAt: timestamp }
// Existing Playground media samples, embedded for the published Dashboard bundle.
const videoFixtureURL = 'data:video/mp4;base64,AAAAHGZ0eXBpc29tAAACAGlzb21hdmMxbXA0MQAAArRtb292AAAAbG12aGQAAAAA5zMkveczJL0AAOEAAADhAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAACQHRyYWsAAABcdGtoZAAAAAPnMyS95zMkvQAAAAEAAAAAAADhAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAIAAAABgAAAAAAdxtZGlhAAAAIG1kaGQAAAAA5zMkveczJL0AAOEAAADhAFXEAAAAAAA3aGRscgAAAABtaGxydmlkZQAAAAAAAAAAAAAAAE1lZGlhYnVubnlWaWRlb0hhbmRsZXIAAAABfW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAT1zdGJsAAAAuXN0c2QAAAAAAAAAAQAAAKlhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAACAAGABIAAAASAAAAAAAAAABEk1lZGlhYnVubnkgdjEuNjYuNQAAAAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBZAwK/+EAEWdkDAqsGNEryzcBDQEHhEI1AQAEaM48gP34+AAAAAATY29scm5jbHgAAQANAAGAAAAAFGJ0cnQAAAAAAAAECAAABAgAAAAYc3R0cwAAAAAAAAABAAAAAgAAcIAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAHHN0c3oAAAAAAAAAAAAAAAIAAAAzAAAATgAAABhzdGNvAAAAAAAAAAIAAALYAAADCwAAABRzdHNzAAAAAAAAAAEAAAABAAAAiW1kYXQAAAAvZbgABAn///giigACAH44AAgURwABAVkxX/4/wSRQABA78QAAQAgDoQAAyBE1PkAAAABKYeAAfkCfN//8EUUPjgACBfHAAECSuCUgoAAgBRQABACigACAFFAAEAKKAAIAUUAAQAooAAgBRQABACiAACA2AAIAKEAAEA4ACJQ='
const audioFixtureURL = 'data:audio/wav;base64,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'
const pdfFixtureURL = 'data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAyNjAgMTQwXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA0IDAgUiA+PiA+PiAvQ29udGVudHMgNSAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago1IDAgb2JqCjw8IC9MZW5ndGggNTMgPj4Kc3RyZWFtCkJUIC9GMSAxNCBUZiA0MCA5NSBUZCAoYW9uaWRhLiBtZWRpYSBndWlkZSAgICkgVGogRVQKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDMxMSAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQxMwolJUVPRgo='

class FixtureDashboardClient extends DashboardClient {
  readonly bootstrap: DashboardBootstrap
  readonly articles: readonly DashboardDocument[]
  readonly assets: MediaCatalogEntry[]
  readonly sampleDocument
  private readonly threads: CommentThreadView[]
  private readonly repliesByThread = new Map<string, CommentEntry[]>()
  private nextComment = 1
  private nextUpload = 0

  constructor(private readonly t: TFunction<'dashboard'>) {
    super('/api/admin', () => Promise.reject(new Error('Fixture client has no network transport.')))
    this.sampleDocument = {
      ...created, id: articleIds[0], title: t('developer.uiPlayground.fixtures.fixtureArticleOne'), slug: 'materials-guide', locale: 'en', status: 'published',
      body: { type: 'doc', content: [
        { type: 'heading', attrs: { level: 2, id: 'fixture-materials-heading', anchor: 'materials' }, content: [{ type: 'text', text: t('developer.uiPlayground.fixtures.fixtureHeading') }] },
        { type: 'paragraph', content: [{ type: 'text', text: t('developer.uiPlayground.fixtures.fixtureParagraph') }] },
      ] },
    } satisfies DashboardDocument
    this.articles = [
      this.sampleDocument,
      { ...created, id: articleIds[1], title: t('developer.uiPlayground.fixtures.fixtureArticleTwo'), slug: 'caring-for-jewelry', locale: 'en', status: 'draft' },
    ]
    const imageNames = [t('developer.uiPlayground.fixtures.fixtureImage'), t('developer.uiPlayground.fixtures.fixtureImageTwo'), t('developer.uiPlayground.fixtures.fixtureImageThree')]
    const portrait = { filename: imageNames[0] + '.svg', contentType: 'image/svg+xml', size: 620, width: 180, height: 360 }
    const landscape = { filename: imageNames[1] + '.svg', contentType: 'image/svg+xml', size: 640, width: 360, height: 240 }
    const posterFile = { filename: 'campaign-poster.svg', contentType: 'image/svg+xml', size: 590, width: 360, height: 240 }
    this.assets = [
      { id: assetIds[0], model: mediaModel, filename: portrait.filename, createdAt: timestamp, kind: 'image', file: portrait },
      { id: assetIds[1], model: mediaModel, filename: landscape.filename, createdAt: timestamp, kind: 'image', file: landscape },
      { id: assetIds[2], model: mediaModel, filename: imageNames[2] + '.svg', createdAt: timestamp, kind: 'image', file: { filename: imageNames[2] + '.svg', contentType: 'image/svg+xml', size: 660, width: 360, height: 360 } },
      { id: assetIds[3], model: mediaModel, filename: 'campaign.mp4', createdAt: timestamp, kind: 'video', file: { filename: 'campaign.mp4', contentType: 'video/mp4', size: 857, duration: 12 }, poster: { model: mediaModel, id: assetIds[4], file: posterFile } },
      { id: assetIds[4], model: mediaModel, filename: posterFile.filename, createdAt: timestamp, kind: 'image', file: posterFile },
      { id: assetIds[5], model: mediaModel, filename: 'audio.wav', createdAt: timestamp, kind: 'audio', file: { filename: 'audio.wav', contentType: 'audio/wav', size: 4096, duration: 4 } },
      { id: assetIds[6], model: mediaModel, filename: 'guide.pdf', createdAt: timestamp, kind: 'file', file: { filename: 'guide.pdf', contentType: 'application/pdf', size: 596 } },
      { id: assetIds[7], model: mediaModel, filename: 'unavailable-asset.svg', createdAt: timestamp, kind: null, file: null },
      { id: assetIds[8], model: mediaModel, filename: 'panorama.svg', createdAt: timestamp, kind: 'image', file: { filename: 'panorama.svg', contentType: 'image/svg+xml', size: 640, width: 720, height: 120 } },
      { id: assetIds[9], model: mediaModel, filename: 'dimensions-pending.svg', createdAt: timestamp, kind: 'image', file: { filename: 'dimensions-pending.svg', contentType: 'image/svg+xml', size: 640 } },
      { id: assetIds[10], model: mediaModel, filename: 'reference.xyz', createdAt: timestamp, kind: 'file', file: { filename: 'reference.xyz', contentType: 'application/octet-stream', size: 320 } },
    ]
    this.bootstrap = {
      locales: ['en'], defaultLocale: 'en', mutationsAllowed: false, comments: true,
      project: { initialized: true, projectName: 'UI Playground', defaultLocale: 'en', initializedAt: timestamp, locales: [{ code: 'en', label: 'English', direction: 'ltr' }], modelLocaleSelections: [] },
      projectInitialized: true, setupAvailable: false,
      models: [
        { id: articleModel, label: t('developer.uiPlayground.fixtures.fixtureArticles'), singleton: false, localization: 'document', publishing: true, titleField: 'title', fields: [] },
        { id: mediaModel, label: t('developer.uiPlayground.fixtures.fixtureAssets'), singleton: false, localization: 'none', publishing: false, titleField: 'title', upload: { mimeTypes: ['image/*', 'video/*', 'audio/*', 'application/pdf'], maxSizeBytes: 1_000_000 }, fields: [] },
      ],
    }
    const makeThread = (id: string, authorId: string, authorName: string, message: string, anchor: CommentThreadView['anchor']): CommentThreadView => ({
      id, anchor, label: anchor.scope === 'document' ? t('developer.uiPlayground.fixtures.fixtureArticleOne') : t('developer.uiPlayground.fixtures.fixtureFieldContext'),
      unavailable: false, writable: true,
      root: {
        id: `${id}-root`, author: { id: authorId, name: authorName }, content: [{ type: 'text', text: message }],
        createdAt: timestamp, editedAt: null, version: 1,
      },
      replies: 0, resolvedAt: null, resolvedBy: null, version: 1,
    })
    const discussion = makeThread('fixture-thread', 'fixture-editor', t('developer.uiPlayground.fixtures.fixtureEditor'), t('developer.uiPlayground.fixtures.fixtureComment'), { scope: 'document' })
    const firstReply: CommentEntry = {
      id: 'fixture-reply', author: { id: 'fixture-reviewer', name: t('developer.uiPlayground.fixtures.fixtureReviewer') },
      content: [{ type: 'text', text: t('developer.uiPlayground.fixtures.fixtureReply') }],
      createdAt: '2026-01-01T00:05:00.000Z', editedAt: null, version: 1,
    }
    const secondReply: CommentEntry = {
      id: 'fixture-reply-detail', author: { id: 'fixture-editor-two', name: t('developer.uiPlayground.fixtures.fixtureEditorTwo') },
      content: [{ type: 'text', text: t('developer.uiPlayground.fixtures.fixtureReplyToReply') }],
      createdAt: '2026-01-01T00:10:00.000Z', editedAt: null, version: 1,
      replyToCommentId: firstReply.id,
      replyReference: { authorName: firstReply.author.name, excerpt: t('developer.uiPlayground.fixtures.fixtureReply') },
    }
    const thirdReply: CommentEntry = {
      id: 'fixture-reply-third', author: { id: 'fixture-reviewer', name: t('developer.uiPlayground.fixtures.fixtureReviewer') },
      content: [{ type: 'text', text: t('developer.uiPlayground.fixtures.fixtureReplyFollowup') }],
      createdAt: '2026-01-01T00:15:00.000Z', editedAt: null, version: 1,
    }
    this.repliesByThread.set(discussion.id, [firstReply, secondReply, thirdReply])
    this.threads = [
      { ...discussion, replies: 3 },
      makeThread('fixture-thread-field', 'fixture-editor-two', t('developer.uiPlayground.fixtures.fixtureEditorTwo'), t('developer.uiPlayground.fixtures.fixtureFieldComment'), {
        scope: 'localized', path: ['body'], locale: 'en',
      }),
      { ...makeThread('fixture-thread-resolved', 'fixture-reviewer', t('developer.uiPlayground.fixtures.fixtureReviewer'), t('developer.uiPlayground.fixtures.fixtureResolvedComment'), { scope: 'document' }),
        resolvedAt: '2026-01-02T10:30:00.000Z', resolvedBy: { id: 'fixture-reviewer', name: t('developer.uiPlayground.fixtures.fixtureReviewer') } },
      makeThread('fixture-thread-short', 'fixture-editor-two', t('developer.uiPlayground.fixtures.fixtureEditorTwo'), t('developer.uiPlayground.fixtures.fixtureShortComment'), { scope: 'document' }),
    ]
  }

  override async commentCounts(model: string, id: string) {
    if (model !== articleModel || id !== articleIds[0]) return { total: 0, fields: {}, writable: false, actorId: '' }
    const fields: Record<string, number> = {}
    for (const thread of this.threads) {
      if (!thread.resolvedAt && thread.anchor.scope !== 'document') {
        fields[JSON.stringify([thread.anchor.scope, thread.anchor.scope === 'localized' ? thread.anchor.locale : null, thread.anchor.path])] = 1
      }
    }
    return { total: this.threads.filter(thread => !thread.resolvedAt).length, fields, writable: true, actorId: 'fixture-editor' }
  }

  override async getBootstrap() { return this.bootstrap }

  override async listDocuments(model: string, { search = '', pagination, stage }: Parameters<DashboardClient['listDocuments']>[1]): Promise<DashboardFindResult> {
    const matches = model === articleModel ? this.articles.filter(record =>
      (stage !== 'published' || record.status === 'published') &&
      String(record.title).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) : []
    return { ...fixturePage(matches, pagination), translations: {} }
  }

  override async getDocument(model: string, id: string) {
    const asset = model === mediaModel ? this.assets.find(item => item.id === id) : undefined
    const document = asset ? { ...created, id, title: asset.filename } : model === articleModel ? this.articles.find(item => item.id === id) ?? null : null
    return { document, translations: [] }
  }

  override async mediaCatalog({ model, kinds, search = '', sort, pagination, from, to, minBytes, maxBytes, filterExpression }: MediaCatalogQuery): Promise<MediaCatalogPage> {
    const models = typeof model === 'string' ? [model] : model
    const groups = filterGroups(filterExpression ?? [])
    const matchesExpression = (asset: MediaCatalogEntry) => !groups.length || groups.some(group => group.every(condition => {
      const comparison = mediaFilterComparison(condition)
      const value = condition.field === 'collection' ? asset.model : condition.field === 'kind' ? asset.kind
        : condition.field === 'createdAt' ? asset.createdAt.slice(0, 10) : asset.file?.size
      if (!comparison || value == null) return false
      return (comparison.eq === undefined || value === comparison.eq) &&
        (comparison.ne === undefined || value !== comparison.ne) &&
        (comparison.in === undefined || comparison.in.includes(value)) &&
        (comparison.notIn === undefined || !comparison.notIn.includes(value)) &&
        (comparison.gt === undefined || value > (comparison.gt as string | number)) &&
        (comparison.gte === undefined || value >= (comparison.gte as string | number)) &&
        (comparison.lt === undefined || value < (comparison.lt as string | number)) &&
        (comparison.lte === undefined || value <= (comparison.lte as string | number))
    }))
    const docs = this.assets.filter(asset => matchesExpression(asset) && (!models || models.includes(asset.model)) &&
      (!kinds?.length || (asset.kind !== null && kinds.includes(asset.kind))) &&
      asset.filename.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) &&
      (!from || asset.createdAt >= from) && (!to || asset.createdAt <= to) &&
      (minBytes === undefined || (asset.file?.size ?? 0) >= minBytes) &&
      (maxBytes === undefined || (asset.file?.size ?? 0) <= maxBytes))
    if (sort === 'filename' || sort === '-filename') docs.sort((a, b) => a.filename.localeCompare(b.filename) * (sort === 'filename' ? 1 : -1))
    if (sort === 'size' || sort === '-size') docs.sort((a, b) => ((a.file?.size ?? 0) - (b.file?.size ?? 0)) * (sort === 'size' ? 1 : -1))
    return fixturePage(docs, pagination)
  }

  override async getAssetMetadata(model: string, id: string): Promise<DashboardMediaMetadata> {
    const asset = this.assets.find(item => item.id === id && item.model === model)
    if (!asset?.file || !asset.kind) throw new Error('Fixture asset is unavailable.')
    return { ...asset.file, kind: asset.kind, createdAt: asset.createdAt }
  }

  override async uploadAsset(model: string, file: File, _kind?: MediaKind, kinds?: readonly MediaKind[]): Promise<DashboardDocumentResult> {
    if (model !== mediaModel) throw new DashboardRequestError(403, 'fixture_upload_denied', 'The fixture upload destination is unavailable.')
    if (file.name.startsWith('fail-')) throw new DashboardRequestError(413, 'fixture_upload_rejected', 'This fixture demonstrates a rejected file.')
    if (file.name.startsWith('unknown-')) throw new Error('The fixture upload outcome is intentionally unknown.')
    const kind: MediaKind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'file'
    if (kinds && !kinds.includes(kind)) throw new DashboardRequestError(415, 'fixture_upload_type', 'This fixture file type is not accepted.')
    const id = `doc_01${String(++this.nextUpload).padStart(24, 'a').slice(-24)}`
    const entry: MediaCatalogEntry = {
      id, model, filename: file.name, createdAt: timestamp, kind,
      file: { filename: file.name, contentType: file.type || 'application/octet-stream', size: file.size,
        ...(kind === 'image' ? { width: 360, height: 240 } : {}), ...(kind === 'video' || kind === 'audio' ? { duration: 12 } : {}) },
    }
    this.assets.push(entry)
    return { document: { ...created, id, title: file.name }, translations: [] }
  }

  override async mediaUsage(_asset: MediaIdentity, _page: number): Promise<MediaUsagePage> {
    return { ready: true, total: 0, documents: 0, working: 0, published: 0, historical: 0, posters: 0, docs: [] }
  }

  override async deleteAssets(assets: readonly MediaIdentity[]): Promise<readonly MediaDeleteResult[]> {
    const identities = new Set(assets.map(asset => `${asset.model}/${asset.id}`))
    const removed = this.assets.filter(asset => identities.has(`${asset.model}/${asset.id}`))
    for (const asset of removed) this.assets.splice(this.assets.indexOf(asset), 1)
    return removed.map(asset => ({ model: asset.model, id: asset.id, status: 'deleted' }))
  }

  override assetDeliveryURL(_model: string, id: string) {
    if (id === assetIds[3]) return videoFixtureURL
    if (id === assetIds[5]) return audioFixtureURL
    if (id === assetIds[6]) return pdfFixtureURL
    const palettes = [['#eddcc9', '#8e5846'], ['#d3dcca', '#455f53'], ['#e1d8ed', '#624d79']] as const
    const [background, foreground] = palettes[assetIds.findIndex(asset => asset === id)] ?? palettes[0]
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240" viewBox="0 0 360 240"><rect width="360" height="240" fill="${background}"/><path d="M75 199 180 41l105 158Z" fill="${foreground}"/><circle cx="180" cy="142" r="39" fill="${background}"/></svg>`
    // The inspector appends its download suffix. Keep that suffix outside the inline SVG payload.
    return 'data:image/svg+xml,' + encodeURIComponent(svg) + '#fixture'
  }

  override async commentThreads(model: string, id: string, { scope, status, anchor, offset }: Parameters<DashboardClient['commentThreads']>[2]): Promise<CommentThreadPage> {
    if (model !== articleModel || id !== articleIds[0]) {
      return { items: [], next: null, access: { actorId: '', writable: false } }
    }
    const filtered = this.threads.filter(thread =>
      (scope === 'all' || scope === 'document' && thread.anchor.scope === 'document' || scope === 'fields' && thread.anchor.scope !== 'document') &&
      (status === 'all' || status === 'open' && !thread.resolvedAt || status === 'resolved' && Boolean(thread.resolvedAt)) &&
      (!anchor || JSON.stringify(thread.anchor) === JSON.stringify(anchor)))
    const items = filtered.slice(offset, offset + 20)
    return { items, next: offset + items.length < filtered.length ? offset + items.length : null,
      access: { actorId: 'fixture-editor', writable: true } }
  }

  override async commentThread(model: string, id: string, _stage: string, threadId: string, _signal?: AbortSignal): Promise<CommentThreadResult> {
    const thread = model === articleModel && id === articleIds[0] ? this.threads.find(item => item.id === threadId) : undefined
    if (!thread) throw new Error('This fixture discussion is unavailable.')
    return { thread, access: { actorId: 'fixture-editor', writable: true } }
  }

  override async commentReplies(model: string, id: string, _stage: string, thread: string, offset: number, _signal?: AbortSignal, around?: string): Promise<CommentPage<CommentEntry>> {
    if (model !== articleModel || id !== articleIds[0]) return { items: [], next: null }
    const all = this.repliesByThread.get(thread) ?? []
    const matchIndex = around ? all.findIndex(entry => entry.id === around) : -1
    const start = matchIndex >= 0 ? Math.floor(matchIndex / 30) * 30 : offset
    const items = all.slice(start, start + 30).map(entry => {
      const owner = this.threads.find(item => item.id === thread)
      const target = owner && entry.replyToCommentId === owner.root.id ? owner.root : all.find(reply => reply.id === entry.replyToCommentId)
      return entry.replyToCommentId ? {
        ...entry,
        replyReference: target ? { authorName: target.author.name, excerpt: target.content.map(part => part.type === 'text' ? part.text : `@${part.label}`).join('').slice(0, 180) } : null,
      } : entry
    })
    return { items, next: start + items.length < all.length ? start + items.length : null,
      previous: start > 0 ? Math.max(0, start - 30) : null }
  }

  override async mentionSuggestions(model: string, id: string, _stage: string, _anchor: CommentThreadView['anchor'], q: string): Promise<readonly CommentIdentity[]> {
    if (model !== articleModel || id !== articleIds[0]) return []
    return [
      { id: 'fixture-reviewer', name: this.t('developer.uiPlayground.fixtures.fixtureReviewer') },
      { id: 'fixture-editor-two', name: this.t('developer.uiPlayground.fixtures.fixtureEditorTwo') },
    ].filter(person => person.name.toLocaleLowerCase().includes(q.toLocaleLowerCase())).slice(0, 10)
  }

  override async changeComment(model: string, id: string, _stage: string, mutation: Parameters<DashboardClient['changeComment']>[3]) {
    if (model !== articleModel || id !== articleIds[0]) throw new Error('This fixture discussion is unavailable.')
    const now = new Date(Date.now() + this.nextComment++ * 1000).toISOString()
    if (mutation.action === 'create') {
      const threadId = `fixture-thread-new-${this.nextComment}`
      const entry: CommentEntry = { id: `${threadId}-root`, author: { id: 'fixture-editor', name: this.t('developer.uiPlayground.fixtures.fixtureEditor') }, content: mutation.content, createdAt: now, editedAt: null, version: 1 }
      this.threads.unshift({ id: threadId, anchor: mutation.anchor, label: this.t('developer.uiPlayground.fixtures.fixtureArticleOne'), unavailable: false, writable: true,
        root: entry, replies: 0, resolvedAt: null, resolvedBy: null, version: 1 })
      return { threadId, commentId: entry.id }
    }
    const threadIndex = this.threads.findIndex(item => item.id === mutation.threadId)
    const thread = this.threads[threadIndex]
    if (!thread) throw new Error('This fixture discussion is unavailable.')
    if (mutation.action === 'reply') {
      const replies = this.repliesByThread.get(thread.id) ?? []
      const target = mutation.replyToCommentId === thread.root.id ? thread.root : replies.find(entry => entry.id === mutation.replyToCommentId)
      if (!target) throw new Error('This fixture reply target is unavailable.')
      const entry: CommentEntry = { id: `${thread.id}-reply-${this.nextComment}`, author: { id: 'fixture-editor', name: this.t('developer.uiPlayground.fixtures.fixtureEditor') },
        content: mutation.content, createdAt: now, editedAt: null, version: 1, replyToCommentId: target.id,
        replyReference: { authorName: target.author.name, excerpt: target.content.map(part => part.type === 'text' ? part.text : `@${part.label}`).join('').slice(0, 180) } }
      replies.push(entry)
      this.repliesByThread.set(thread.id, replies)
      this.threads[threadIndex] = { ...thread, replies: replies.length, version: thread.version + 1 }
      return { threadId: thread.id, commentId: entry.id }
    }
    if (mutation.action === 'edit') {
      const replies = this.repliesByThread.get(thread.id) ?? []
      if (thread.root.id === mutation.commentId && thread.root.author.id === 'fixture-editor' && thread.root.version === mutation.version) {
        this.threads[threadIndex] = { ...thread, root: { ...thread.root, content: mutation.content, editedAt: now, version: thread.root.version + 1 } }
        return { threadId: thread.id, commentId: thread.root.id }
      }
      const replyIndex = replies.findIndex(entry => entry.id === mutation.commentId && entry.author.id === 'fixture-editor' && entry.version === mutation.version)
      if (replyIndex < 0) throw new Error('This fixture comment has changed.')
      replies[replyIndex] = { ...replies[replyIndex]!, content: mutation.content, editedAt: now, version: replies[replyIndex]!.version + 1 }
      return { threadId: thread.id, commentId: replies[replyIndex]!.id }
    }
    const resolved = mutation.action === 'resolve'
    this.threads[threadIndex] = { ...thread, resolvedAt: resolved ? now : null,
      resolvedBy: resolved ? { id: 'fixture-editor', name: this.t('developer.uiPlayground.fixtures.fixtureEditor') } : null, version: thread.version + 1 }
    return { threadId: thread.id }
  }
}

export function EditorialFixturePatterns({ children }: { children(client: DashboardClient): ReactNode }) {
  const { t } = useTranslation('dashboard')
  const client = useMemo(() => new FixtureDashboardClient(t), [t])
  const queryClient = useMemo(() => {
    const value = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    value.setQueryData(bootstrapKey, client.bootstrap)
    return value
  }, [client])
  return <DashboardClientContext.Provider value={client}>
    <QueryClientProvider client={queryClient}>
      {children(client)}
      <EditorialFixtureContent client={client} />
    </QueryClientProvider>
  </DashboardClientContext.Provider>
}

function EditorialFixtureContent({ client }: { client: FixtureDashboardClient }) {
  const { t } = useTranslation('dashboard')
  const [relation, setRelation] = useState<string | string[] | null>([articleIds[0]])
  const [gallery, setGallery] = useState<string | string[] | null>(assetIds.slice(0, 2))
  const [comments, setComments] = useState<CommentTarget | null>(null)
  const [jsonOpen, setJsonOpen] = useState(false)
  const [mediaView, setMediaView] = useState<MediaViewState>({})
  const [mediaSelection, setMediaSelection] = useState<MediaSelection>(new Map())
  const [inspectedAsset, setInspectedAsset] = useState<MediaCatalogEntry>()
  const mediaBootstrap = useMemo(() => ({ ...client.bootstrap, mutationsAllowed: true }), [client])
  const jsonOpener = useRef<HTMLButtonElement>(null)
  const activeCommentsOpener = useRef<HTMLElement | null>(null)
  const fieldEditorTarget = useRef<HTMLDivElement>(null)
  const form = useEditorForm({ defaultValues: { body: client.sampleDocument.body } })
  const fieldLabel = t('developer.uiPlayground.fixtures.bodyLabel')
  const field = { name: 'body', path: 'body', type: 'richText', dataType: 'richText', localized: true, required: false, label: fieldLabel }
  const fieldCommentTarget: CommentTarget = { anchor: { scope: 'localized', path: ['body'], locale: 'en' }, label: t('developer.uiPlayground.fixtures.fixtureFieldContext') }

  return <>
    <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.fixtures.description')}</Text>
    <div className="grid min-w-0 gap-6 xl:grid-cols-2">
      <Container className="grid min-w-0 content-start gap-4">
        <Heading level="h2">{t('developer.uiPlayground.fixtures.relationships')}</Heading>
        <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.fixtures.relationshipDescription')}</Text>
        <RelationshipPicker client={client} model={articleModel} label={t('developer.uiPlayground.fixtures.selectRecord')} value={relation} multiple ordered onChange={setRelation} />
      </Container>
      <Container className="grid min-w-0 content-start gap-4"
        onDropCapture={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.stopPropagation()
        }}>
        <Heading level="h2">{t('developer.uiPlayground.fixtures.gallery')}</Heading>
        <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.fixtures.galleryDescription')}</Text>
        <RelationshipPicker client={client} model={mediaModel} label={t('developer.uiPlayground.fixtures.gallery')} value={gallery} multiple ordered onChange={setGallery} />
      </Container>
    </div>
    <Container className="grid min-w-0 content-start gap-4">
      <Heading level="h2">{t('developer.uiPlayground.fixtures.fixtureAssets')}</Heading>
      <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.fixtures.mediaLibraryDescription')}</Text>
      <MediaWorkspace client={client} bootstrap={mediaBootstrap} mode="library" state={mediaView} onStateChange={setMediaView}
        selection={mediaSelection} onSelectionChange={setMediaSelection}
        onOpenAsset={identity => setInspectedAsset(client.assets.find(asset => asset.model === identity.model && asset.id === identity.id))} />
    </Container>
    {inspectedAsset && <MediaInspector asset={inspectedAsset} client={client} bootstrap={mediaBootstrap} placement="drawer"
      showRecord={false} registerModal={() => undefined} onClose={() => setInspectedAsset(undefined)} />}
    <div ref={fieldEditorTarget}>
      <Container className="grid min-w-0 content-start gap-4">
        <Heading level="h2">{t('developer.uiPlayground.fixtures.richText')}</Heading>
        <Text size="small" id="fixture-rich-text-description" className="text-ui-fg-subtle">{t('developer.uiPlayground.fixtures.richTextDescription')}</Text>
        <EditorFormProvider form={form}>
          <RichTextFieldEditor field={field} disabled={false} name="body" client={client} locale="en" focused={false} focusLabel={fieldLabel} describedBy="fixture-rich-text-description" onCloseFocus={() => undefined} restoreFieldFocus={() => undefined} />
        </EditorFormProvider>
      </Container>
    </div>
    <Container className="grid min-w-0 content-start gap-4">
      <Heading level="h2">{t('developer.uiPlayground.fixtures.json')}</Heading>
      <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.fixtures.jsonDescription')}</Text>
      <div className="flex flex-wrap gap-2">
        <Button type="button" ref={jsonOpener} variant="secondary" onClick={() => setJsonOpen(true)}><Icon icon={icons.content.json} />{t('developer.uiPlayground.fixtures.openJson')}</Button>
        <Button type="button" variant="secondary" onClick={event => { activeCommentsOpener.current = event.currentTarget; setComments(documentCommentTarget) }}><Icon icon={icons.content.comments} />{t('developer.uiPlayground.fixtures.openComments')}</Button>
        <Button type="button" variant="secondary" onClick={event => { activeCommentsOpener.current = event.currentTarget; setComments(fieldCommentTarget) }}><Icon icon={icons.content.comments} />{t('developer.uiPlayground.fixtures.openFieldComments')}</Button>
      </div>
    </Container>
    {jsonOpen && <DocumentJsonModal document={client.sampleDocument} workspace={undefined} onClose={() => setJsonOpen(false)} onCloseAutoFocus={event => {
      if (!jsonOpener.current?.isConnected) return
      event.preventDefault()
      jsonOpener.current.focus({ preventScroll: true })
    }} />}
    <CommentsDrawer client={client} model={articleModel} documentId={articleIds[0]} stage="draft" context={comments}
      fields={[field]} opener={activeCommentsOpener} onContextChange={setComments}
      onRevealField={() => {
        fieldEditorTarget.current?.scrollIntoView({ block: 'center' })
        form.focus('body')
      }} />
  </>
}

function fixturePage<T>(records: readonly T[], request?: import('@aonida/sdk/contracts').PaginationInput) {
  const page = typeof request === 'object' && request.mode !== 'cursor' ? request.page ?? 1 : 1
  const limit = typeof request === 'object' ? request.limit ?? 20 : 20
  const offset = (page - 1) * limit
  const results = records.slice(offset, offset + limit)
  const prev = page > 1
  const next = offset + limit < records.length
  return { results, pagination: { mode: 'page' as const, page, limit, total: { items: records.length, pages: Math.ceil(records.length / limit) },
    range: { from: results.length ? offset + 1 : 0, to: results.length ? offset + results.length : 0 },
    nav: { has: { prev, next }, pages: { prev: prev ? page - 1 : null, next: next ? page + 1 : null } } } }
}
