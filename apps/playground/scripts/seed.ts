import { createHash } from 'node:crypto'
import { SQL } from 'bun'
import { createRuntime } from '@aonida/cms'
import type { CommentEntry, JsonValue, LocalDocument, LocalTransactionAPI, Runtime } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../config.js'
import { seedMedia } from './seed-media.js'
import { seedHierarchy } from './seed-hierarchy.js'

async function main(databaseUrl: string) {
  const runtime = await createRuntime({ ...config, database: postgres({ url: databaseUrl, maxConnections: 2 }) })
  try {
    if (process.argv.includes('--hierarchy')) {
      await seedHierarchy(runtime)
      return
    }
    if (!runtime.database?.documents.comments) throw new Error('The active demo database does not provide the comment storage required by the editorial seed.')
    await prepareLocales(runtime)
    const images = await seedMedia(runtime)
    const seeded = await runtime.api.transaction(async api => {
      const categories = await seedCategories(api)
      await seedCategoryStates(api, categories)
      const articles = await seedArticles(api, categories, images)
      const pages = await seedPages(api)
      await seedArticleRelationships(api, articles)
      await seedEditorialStates(api, articles)
      await seedFrenchArticles(api, articles)
      if (!await api.findOne({ model: 'example-records', where: { name: { eq: 'Example module record' } } })) {
        await api.create({ model: 'example-records', data: { name: 'Example module record' } })
      }
      if (!await api.get({ model: 'site-settings' })) await api.update({ model: 'site-settings', data: { siteName: 'Dashboard' } })
      return { categories, articles, pages }
    })
    await seedComments(runtime, seeded.articles)
    if (process.env.AONIDA_DEMO_QUERY_ACTOR) await seedSavedQueries(runtime, process.env.AONIDA_DEMO_QUERY_ACTOR)
    console.log(`Editorial demo seed complete: ${seeded.articles.length} articles, ${seeded.pages.length} pages, ${seeded.categories.length} categories, ${images.length} editorial image assets, Polish, English and French locale variants, publication states, relations, comments, and revision history.`)
  } finally {
    await runtime.close()
  }
}

async function prepareLocales(runtime: Runtime) {
  const project = await runtime.project.get()
  if (!project.initialized) throw new Error('Initialize the local Playground project before running the editorial seed.')
  for (const locale of [{ code: 'pl', label: 'Polski', flag: 'PL' }, { code: 'en', label: 'English', flag: 'GB' }, { code: 'fr', label: 'Français', flag: 'FR' }]) {
    if (!project.locales.some(existing => existing.code === locale.code)) await runtime.project.registerLocale(locale)
  }
  for (const model of ['articles', 'pages', 'categories']) {
    const { effectiveLocales } = await runtime.project.getModelLocalePolicy(model)
    if (!effectiveLocales.includes('pl') || !effectiveLocales.includes('en')) {
      throw new Error(`The demo locale policy for ${model} must allow Polish and English.`)
    }
  }
}

async function seedCategories(api: LocalTransactionAPI): Promise<SeedCategory[]> {
  const result: SeedCategory[] = []
  for (const [index, names] of categories.entries()) {
    const code = `playground-topic-${pad(index + 1)}`
    let document = await api.findOne({ model: 'categories', locale: 'pl', where: { code: { eq: code } } })
    if (document) {
      result.push({ id: document.id, created: false })
      continue
    }
    document = await api.create({ model: 'categories', locale: 'pl', data: { code, name: names.pl } })
    await api.createLocale({
      model: 'categories', id: document.id, locale: 'en', expectedVersion: requiredVersion(document), data: { name: names.en },
    })
    result.push({ id: document.id, created: true })
  }
  return result
}

async function seedFrenchArticles(api: LocalTransactionAPI, articles: readonly SeedArticle[]) {
  // Seed identifiers stay stable even when an editor changes the title or slug.
  const translations = [
    { index: 1, title: 'Organiser les contenus selon les besoins du lecteur', content: 'Avant de nommer les rubriques, demandez aux lecteurs de retrouver une information précise. Notez les hésitations et reprenez les intitulés qui les détournent de leur objectif.' },
    { index: 3, title: 'Vérifier les sources avant publication', content: 'Conservez la source à côté de chaque chiffre. Indiquez sa date et son périmètre pour que la rédaction puisse vérifier les données lors de la prochaine mise à jour.' },
    { index: 5, title: 'Donner du contexte aux traductions', content: 'Accompagnez chaque demande de traduction du public visé, du message attendu et des termes à conserver. Une capture du formulaire aide à distinguer une consigne d’un titre.' },
  ]
  for (const { index, title, content } of translations) {
    const article = articles.find(item => item.index === index)!
    const workspace = await api.getLocalization({ model: 'articles', id: article.id })
    const variant = workspace?.locales.find(item => item.locale === 'fr')
    if (!variant || variant.started) continue
    await api.createLocale({ model: 'articles', id: article.id, locale: 'fr',
      expectedVersion: requiredVersion(workspace!), data: { title, slug: `playground-editorial-fr-${pad(index)}`, excerpt: content, content } })
  }
}

// Presets are private. Seed only the explicitly selected demonstration account.
async function seedSavedQueries(runtime: Runtime, actor: string) {
  const store = runtime.database?.queryPresets
  if (!store) throw new Error('The Playground database does not support saved queries.')
  const examples = [
    { collection: 'articles', name: 'Editorial demo · Article titles', select: { id: true, title: true } },
    { collection: 'categories', name: 'Editorial demo · Topic catalogue', select: { id: true, name: true } },
  ]
  await store.update(actor, library => {
    const presets = [...library.presets]
    for (const { collection, name, select } of examples) {
      const id = stableUuid(`editorial-demo-query:${collection}`)
      if (presets.some(item => item.id === id || item.name === name)) continue
      const now = new Date().toISOString()
      presets.push({ id, name, source: JSON.stringify({ collection, select }, null, 2),
        variables: '{}', groupId: null, isFavorite: false, version: 1, createdAt: now, updatedAt: now })
    }
    return { ...library, presets }
  })
}

async function seedArticles(api: LocalTransactionAPI, categories: readonly SeedCategory[], images: readonly SeedImage[]): Promise<SeedArticle[]> {
  const result: SeedArticle[] = []
  for (let index = 1; index <= topics.length * 2; index += 1) {
    const story = getStory(index)
    const category = categories[(index - 1) % categories.length]!
    const image = images[topicImageIndexes[Math.floor((index - 1) / 2)]!]!
    const slug = `playground-editorial-${pad(index)}`
    const externalId = `PLAYGROUND-ARTICLE-${pad(index)}`
    const existing = await api.findOne({ model: 'articles', locale: 'pl', where: { externalId: { eq: externalId } } })
    if (existing) {
      result.push({ index, id: existing.id, created: false })
      continue
    }
    if (await api.findOne({ model: 'articles', locale: 'pl', where: { slug: { eq: slug } } })) {
      throw new Error(`The demo article slug "${slug}" is already used by a record outside this seed.`)
    }
    const { pl, en } = articleData(story, index, image, category.id)
    const document = await api.create({ model: 'articles', locale: 'pl', data: pl })
    if (index <= 40) {
      await api.createLocale({
        model: 'articles', id: document.id, locale: 'en', expectedVersion: requiredVersion(document),
        data: index > 30 ? { title: en.title, slug: en.slug, excerpt: en.excerpt } : en,
      })
    }
    result.push({ index, id: document.id, created: true })
  }
  return result
}

function articleData(story: Story, index: number, image: SeedImage, categoryId: string) {
  const format = index % 2 === 0 ? 'case-study' : 'field-guide'
  const title = format === 'case-study' ? story.caseTitle : story.guideTitle
  const englishTitle = format === 'case-study' ? story.caseTitleEn : story.guideTitleEn
  const imageUsage = {
    model: image.model,
    assetId: image.id,
    framing: { aspectRatio: index % 4 === 0 ? 1 : 16 / 9 },
    alt: story.imageAlt,
    caption: story.caption,
  }
  const paragraphs = format === 'case-study'
    ? [story.caseOpening, story.casePractice, story.caseOutcome]
    : [story.guideOpening, story.guidePractice, story.guideChecklist]
  const englishParagraphs = format === 'case-study'
    ? [story.caseOpeningEn, story.casePracticeEn, story.caseOutcomeEn]
    : [story.guideOpeningEn, story.guidePracticeEn, story.guideChecklistEn]
  const paragraphCount = 1 + (index % 3)
  const copy = paragraphs.slice(0, paragraphCount)
  const copyEn = englishParagraphs.slice(0, paragraphCount)
  const imageUsageEn = { ...imageUsage, caption: story.captionEn }
  const editorialDate = `Data wydania: ${story.issueOn}. Przegląd redakcyjny: ${story.reviewedOn}.`
  const editorialDateEn = `Edition date: ${story.issueOn}. Editorial review: ${story.reviewedOn}.`
  const richContent = makeRichContent(title, [editorialDate, ...copy], story, imageUsage, index)
  const richContentEn = makeRichContent(englishTitle, [editorialDateEn, ...copyEn], story, imageUsageEn, index, true)

  return {
    pl: {
      title, slug: `playground-editorial-${pad(index)}`,
      excerpt: story.excerpt, content: [...copy, editorialDate].join('\n\n'), richContent,
      illustration: imageUsage, featured: index % 5 === 0,
      externalId: `PLAYGROUND-ARTICLE-${pad(index)}`, category: categoryId,
      relatedArticles: [],
      seo: { metaTitle: title, canonicalUrl: `/pl/redakcja/${story.slug}` },
      links: [{ label: 'Redakcyjna lista źródeł', url: '/pl/przewodnik-redakcyjny' }],
      layout: [
        { type: 'hero', title, description: story.excerpt },
        { type: 'hero', title: 'Co sprawdzić przed publikacją', description: story.guideChecklist },
      ],
    },
    en: {
      title: englishTitle, slug: `playground-editorial-en-${pad(index)}`,
      excerpt: story.excerptEn, content: [...copyEn, editorialDateEn].join('\n\n'), richContent: richContentEn,
      illustration: imageUsageEn, seo: { metaTitle: englishTitle },
      links: [{ label: 'Editorial source checklist', url: '/en/editorial-guide' }],
      layout: [{ type: 'hero', title: englishTitle, description: story.excerptEn }],
    },
  }
}

function makeRichContent(title: string, paragraphs: readonly string[], story: Story, usage: Record<string, JsonValue>, index: number, english = false) {
  const outcome = english ? story.caseOutcomeEn : story.caseOutcome
  const checklist = english ? story.guideChecklistEn : story.guideChecklist
  const note = english ? story.reviewNoteEn : story.reviewNote
  return {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: title }] },
      ...paragraphs.map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
      { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: outcome }] }] },
      { type: 'callout', attrs: { variant: index % 4 === 0 ? 'warning' : 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: note }] }] },
      { type: 'mediaImage', attrs: { usage } },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: checklist }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: english ? 'Confirm the owner and the next review date.' : 'Potwierdź właściciela treści i termin kolejnego przeglądu.' }] }] },
      ] },
    ],
  }
}

async function seedPages(api: LocalTransactionAPI): Promise<LocalDocument[]> {
  const result: LocalDocument[] = []
  for (let index = 1; index <= pages.length; index += 1) {
    const pageCopy = pages[index - 1]!
    const path = `/playground/field-notes/${pageCopy.slug}`
    const existing = await api.findOne({ model: 'pages', locale: 'pl', where: { path: { eq: path } } })
    if (existing) {
      result.push(existing)
      continue
    }
    const page = await api.create({ model: 'pages', locale: 'pl', data: { title: pageCopy.pl, path, body: pageCopy.body } })
    if (index <= 10) {
      await api.createLocale({ model: 'pages', id: page.id, locale: 'en', data: {
        title: pageCopy.en, path: `/playground/field-notes/en/${pageCopy.slug}`, body: pageCopy.bodyEn,
      } })
    }
    result.push(page)
  }
  return result
}

async function seedArticleRelationships(api: LocalTransactionAPI, articles: readonly SeedArticle[]) {
  for (const article of articles) {
    if (!article.created || article.index === 1) continue
    const previous = articles[article.index - 2]!
    const current = await api.findById({ model: 'articles', id: article.id, locale: 'pl' })
    if (!current) continue
    await api.update({
      model: 'articles', id: article.id, locale: 'pl', expectedVersion: requiredVersion(current),
      data: { relatedArticles: [previous.id] },
    })
  }
}

async function seedEditorialStates(api: LocalTransactionAPI, articles: readonly SeedArticle[]) {
  for (const article of articles) {
    if (!article.created || article.index > 18) continue
    const pl = await api.findById({ model: 'articles', id: article.id, locale: 'pl' })
    if (!pl) continue
    const publishedPl = await api.publish({ model: 'articles', id: article.id, locale: 'pl', expectedVersion: requiredVersion(pl) })
    if (article.index >= 11 && article.index <= 15) {
      await api.update({
        model: 'articles', id: article.id, locale: 'pl', expectedVersion: requiredVersion(publishedPl),
        data: { excerpt: `${String(pl.excerpt)} Wersja po przeglądzie redakcyjnym.` },
      })
    }
    if (article.index <= 12) {
      const english = await api.findById({ model: 'articles', id: article.id, locale: 'en' })
      if (english) await api.publish({ model: 'articles', id: article.id, locale: 'en', expectedVersion: requiredVersion(english) })
    }
  }
}

async function seedCategoryStates(api: LocalTransactionAPI, categories: readonly SeedCategory[]) {
  for (const category of categories) {
    if (!category.created) continue
    const pl = await api.findById({ model: 'categories', id: category.id, locale: 'pl' })
    if (pl) await api.publish({ model: 'categories', id: pl.id, locale: 'pl', expectedVersion: requiredVersion(pl) })
    const en = await api.findById({ model: 'categories', id: category.id, locale: 'en' })
    if (en) await api.publish({ model: 'categories', id: en.id, locale: 'en', expectedVersion: requiredVersion(en) })
  }
}

async function seedComments(runtime: Runtime, articles: readonly SeedArticle[]) {
  if (!runtime.database?.documents.comments) throw new Error('The active demo database does not provide the comment storage required by the editorial seed.')
  const author = { id: 'playground-editorial-team', name: 'Playground editorial team' }
  const reviewer = { id: 'playground-reviewer', name: 'Marta Zielińska' }
  for (const article of articles.slice(0, 8)) {
    const threadId = stableUuid(`comment:${article.id}`)
    await runtime.database.transaction(async transaction => {
      const comments = transaction.comments
      if (!comments || await comments.get({ model: 'articles', id: article.id, threadId })) return
      const sampleDate = new Date(Date.UTC(2025, 0, article.index + 2, 10, 0)).toISOString()
      const root: CommentEntry = {
        id: stableUuid(`comment-root:${article.id}`), author,
        content: [{ type: 'text', text: article.index % 2
          ? 'Dopiszmy źródło danych i datę jego ostatniej weryfikacji. Czy redakcja może potwierdzić, że definicja nadal obowiązuje?'
          : 'Wstęp dobrze wyjaśnia problem. Zostawiłabym przykład przed listą, żeby czytelnik zobaczył kontekst przed instrukcją.' }],
        createdAt: sampleDate, editedAt: null, version: 1,
      }
      await comments.create({ model: 'articles', id: article.id, threadId, anchor: { scope: 'document' }, root })
      await comments.reply(threadId, {
        id: stableUuid(`comment-reply:${article.id}`), author: reviewer,
        content: [{ type: 'text', text: article.index % 2
          ? 'Źródło jest dodane, a przegląd zaplanowany na najbliższy cykl aktualizacji.'
          : 'Zgoda. Przeniosę szczegóły do kroków i skrócę wprowadzenie.' }],
        createdAt: new Date(Date.parse(sampleDate) + 25 * 60_000).toISOString(), editedAt: null, version: 1,
        replyToCommentId: root.id,
      })
    })
  }
}

function stableUuid(value: string) {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function requiredVersion(document: { readonly version?: number }) {
  if (document.version === undefined) throw new Error('Publishing-enabled demo documents must expose their concurrency version.')
  return document.version
}

function assertLocalDemoDatabase(value: string): void {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('AONIDA_DEMO_DATABASE_URL must be a PostgreSQL URL for the local demo database.') }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port !== '55432' || url.pathname !== '/tbdcms') {
    throw new Error('The editorial seed only runs against the dedicated local tbdcms database on loopback. Set AONIDA_DEMO_DATABASE_URL to postgres://...@127.0.0.1:55432/tbdcms.')
  }
}

const pad = (value: number) => String(value).padStart(2, '0')
type SeedImage = { readonly model: string; readonly id: string }
type SeedCategory = { readonly id: string; readonly created: boolean }
type SeedArticle = { readonly index: number; readonly id: string; readonly created: boolean }

const categories = [
  { pl: 'Przewodniki', en: 'Guides' }, { pl: 'Praca redakcyjna', en: 'Editorial practice' },
  { pl: 'Lokalizacja', en: 'Localization' }, { pl: 'Dostępność', en: 'Accessibility' },
  { pl: 'Modele treści', en: 'Content models' }, { pl: 'Media', en: 'Media' },
  { pl: 'Publikacja', en: 'Publishing' }, { pl: 'Współpraca', en: 'Collaboration' },
  { pl: 'Dokumentacja', en: 'Documentation' }, { pl: 'Warsztaty', en: 'Workshops' },
] as const

// Matches the sorted local fixture catalogue returned by seedMedia.
const topicImageIndexes = [0, 8, 19, 18, 10, 6, 15, 9, 11, 24, 3, 21, 7, 1, 14, 2, 23, 4, 12, 5, 16, 13, 17, 22, 20] as const

const topics = [
  { pl: 'Architektura informacji', en: 'Information architecture', alt: 'Kolorowa mapa połączeń w systemie informacji.',
    problem: 'redakcje porządkują nazwy i relacje, gdy serwis rośnie', practice: 'zespół buduje nawigację wokół zadań czytelnika, a nie wewnętrznych struktur organizacji',
    example: 'mapa treści miejskiego centrum kultury', note: 'Przed zatwierdzeniem hierarchii poproś o próbę osoby spoza zespołu.',
    problemEn: 'editorial teams reconsider names and relationships as a website grows', practiceEn: 'the team groups navigation around reader tasks rather than internal departments', exampleEn: 'a content map for a city arts centre', noteEn: 'Ask someone outside the team to try the hierarchy before it is approved.' },
  { pl: 'Źródła i wiarygodność', en: 'Sources and evidence', alt: 'Notatnik redakcyjny z zakładkami źródeł.',
    problem: 'aktualne materiały wymagają jasnego pochodzenia i terminu ponownej kontroli', practice: 'autor zapisuje źródło przy twierdzeniu, a redaktor ustala, kto i kiedy sprawdzi je ponownie',
    example: 'poradnik o miejskim programie wsparcia', note: 'Nie publikuj danych liczbowych bez wskazania ich zakresu i daty.',
    problemEn: 'current guidance needs clear provenance and a date for another review', practiceEn: 'the author records each source beside a claim and the editor assigns its next review', exampleEn: 'a guide to a city support programme', noteEn: 'Do not publish figures without their scope and date.' },
  { pl: 'Tłumaczenie z kontekstem', en: 'Translation with context', alt: 'Dwie karty tekstu ułożone w równoległych kolumnach.',
    problem: 'tłumacze potrzebują kontekstu, a nie tylko listy etykiet pól', practice: 'redaktor dołącza odbiorcę, intencję komunikatu i przykłady terminów, których nie należy tłumaczyć dosłownie',
    example: 'powiadomienie o zmianie godzin pracy', note: 'Sprawdź odmianę nazw własnych i lokalne formaty dat.',
    problemEn: 'translators need context, not only a list of field labels', practiceEn: 'the editor supplies audience, intent and terms that should not be translated literally', exampleEn: 'a notice about changed opening hours', noteEn: 'Check proper-name inflection and local date formats.' },
  { pl: 'Projektowanie dostępnych formularzy', en: 'Accessible form design', alt: 'Prosta siatka formularza z wyraźnymi etykietami.',
    problem: 'formularz bywa trudny do ukończenia klawiaturą i przy czytniku ekranu', practice: 'projektanci łączą etykiety, wskazówki i komunikaty błędów bez polegania na samym kolorze',
    example: 'formularz zapisu na wydarzenie biblioteki', note: 'Sprawdź kolejność fokusu oraz instrukcje dla pól wymaganych.',
    problemEn: 'a form can be difficult to complete by keyboard or screen reader', practiceEn: 'designers connect labels, hints and errors without relying on colour alone', exampleEn: 'a library event registration form', noteEn: 'Review focus order and instructions for required fields.' },
  { pl: 'Metadane obrazów', en: 'Image metadata', alt: 'Odbitka fotograficzna opisana ołówkiem.',
    problem: 'obrazy trafiają do wielu miejsc i tracą podpisy lub informacje o prawach', practice: 'zespół przechowuje tekst alternatywny, podpis, autora oraz zakres użycia obok zasobu',
    example: 'archiwum zdjęć z lokalnych warsztatów', note: 'Tekst alternatywny opisuje rolę obrazu, nie jego nazwę pliku.',
    problemEn: 'images move across channels and lose captions or rights information', practiceEn: 'the team stores alt text, caption, creator and usage terms beside the asset', exampleEn: 'an archive of photographs from local workshops', noteEn: 'Alt text describes the image’s role, not its filename.' },
  { pl: 'Granice komponentów treści', en: 'Content component boundaries', alt: 'Geometryczne moduły układające się w elastyczny układ.',
    problem: 'zbyt ogólne bloki pozwalają zbudować nieczytelne układy', practice: 'model opisuje intencję modułu i ogranicza warianty do tych, które redakcja potrafi utrzymać',
    example: 'moduły strony programu edukacyjnego', note: 'Każdy blok powinien mieć jasne pola wymagane i sensowny stan pusty.',
    problemEn: 'overly general blocks allow editors to create unclear layouts', practiceEn: 'the model describes each block’s purpose and limits choices to maintainable variants', exampleEn: 'page modules for an education programme', noteEn: 'Every block needs clear required fields and a useful empty state.' },
  { pl: 'Przegląd przed publikacją', en: 'Review before publication', alt: 'Lista kontrolna na biurku redakcyjnym.',
    problem: 'końcowa kontrola często sprowadza się do niejawnej wiedzy jednej osoby', practice: 'autor i recenzent przechodzą przez krótką listę obejmującą fakty, linki, język i prawa do materiałów',
    example: 'notatka o harmonogramie konsultacji', note: 'Lista ma wskazywać decyzje, nie mnożyć obowiązkowych kliknięć.',
    problemEn: 'the final check often depends on one person’s unrecorded knowledge', practiceEn: 'the author and reviewer use a short checklist for facts, links, language and asset rights', exampleEn: 'a notice about a consultation schedule', noteEn: 'A checklist should capture decisions, not add obligatory clicks.' },
  { pl: 'Planowanie aktualizacji', en: 'Planning content reviews', alt: 'Kalendarz z zaplanowanym przeglądem materiału.',
    problem: 'ważne strony tracą aktualność, gdy nikt nie jest właścicielem kolejnej weryfikacji', practice: 'redaktor wskazuje opiekuna, źródło prawdy i zdarzenie wyzwalające przegląd',
    example: 'strona o zasadach miejskiego transportu', note: 'Termin przeglądu powinien wynikać z tempa zmian informacji.',
    problemEn: 'important pages become stale when nobody owns the next review', practiceEn: 'the editor names an owner, source of truth and event that triggers another review', exampleEn: 'a page about city transport rules', noteEn: 'Set review timing according to how quickly the information changes.' },
  { pl: 'Spójny głos marki', en: 'A consistent brand voice', alt: 'Paleta próbek typograficznych i kolorystycznych.',
    problem: 'różne zespoły opisują tę samą usługę innym językiem', practice: 'redakcja zapisuje kilka zasad tonu oraz przykłady dobrych i niepożądanych sformułowań',
    example: 'komunikaty centrum obsługi mieszkańców', note: 'Przykłady powinny ułatwiać decyzję, a nie tworzyć sztywny szablon.',
    problemEn: 'different teams describe the same service in different language', practiceEn: 'editors record a few voice principles and examples of useful and unhelpful phrasing', exampleEn: 'messages from a resident service centre', noteEn: 'Examples should guide decisions without becoming rigid templates.' },
  { pl: 'Relacje, które pomagają czytelnikowi', en: 'Relationships that help readers', alt: 'Powiązane karty treści połączone liniami.',
    problem: 'powiązane wpisy nie zawsze odpowiadają na następne pytanie odbiorcy', practice: 'redaktor łączy materiał z usługą, instrukcją lub wyjaśnieniem, którego czytelnik realnie potrzebuje',
    example: 'przewodnik po zgłoszeniu lokalnej inicjatywy', note: 'Każda relacja powinna mieć widoczną wartość dla odbiorcy.',
    problemEn: 'related stories do not always answer a reader’s next question', practiceEn: 'the editor links a feature to a service, instruction or explanation readers need', exampleEn: 'a guide to proposing a local initiative', noteEn: 'Every relationship should have a clear reader benefit.' },
  { pl: 'Język prosty w instrukcjach', en: 'Plain language in instructions', alt: 'Czytelna karta instrukcji z krótkimi krokami.',
    problem: 'instrukcje są poprawne formalnie, ale trudne do szybkiego zastosowania', practice: 'autor umieszcza działanie na początku zdania i rozdziela wyjątki od głównej ścieżki',
    example: 'instrukcja ubiegania się o miejsce w żłobku', note: 'Poproś osobę z grupy odbiorców o wykonanie zadania według tekstu.',
    problemEn: 'instructions can be formally correct yet hard to follow', practiceEn: 'the writer puts the action first and separates exceptions from the main path', exampleEn: 'instructions for applying for a nursery place', noteEn: 'Ask someone in the intended audience to follow the instructions.' },
  { pl: 'Dokumentowanie decyzji', en: 'Recording editorial decisions', alt: 'Archiwalne notatki z podpisaną decyzją redakcyjną.',
    problem: 'zmiany struktury są niezrozumiałe, gdy znika uzasadnienie wyboru', practice: 'redaktor zapisuje problem, rozważone warianty i powód przyjętej decyzji',
    example: 'zmiana podziału katalogu instytucji', note: 'Notatka ma być krótka i odnosić się do decyzji, którą można później ponownie ocenić.',
    problemEn: 'structural changes become hard to understand when their rationale disappears', practiceEn: 'the editor records the problem, options considered and reason for the decision', exampleEn: 'a change to an institution directory', noteEn: 'Keep the record brief and tied to a decision that may be revisited.' },
  { pl: 'Bezpieczne adresy URL', en: 'Reliable URL design', alt: 'Mapa adresów z krótkimi stabilnymi ścieżkami.',
    problem: 'zmiany tytułów nie powinny niepotrzebnie unieważniać linków', practice: 'zespół ustala stabilny slug, sprawdza kanonikalny adres i planuje przekierowanie przy zmianie ścieżki',
    example: 'katalog porad dla przedsiębiorców', note: 'Przetestuj istniejące odnośniki przed zmianą publicznego adresu.',
    problemEn: 'a title change should not unnecessarily invalidate links', practiceEn: 'the team chooses a stable slug, checks the canonical URL and plans a redirect when paths change', exampleEn: 'a small-business advice catalogue', noteEn: 'Check existing links before changing a public URL.' },
  { pl: 'Warianty treści dla kanałów', en: 'Content variants for channels', alt: 'Kilka formatów publikacji z jednego źródła.',
    problem: 'ten sam komunikat trzeba dostosować do strony, newslettera i krótkiego powiadomienia', practice: 'autor rozdziela trwałe fakty od krótkich wersji kanałowych, które mogą być aktualizowane niezależnie',
    example: 'zaproszenie na konsultacje społeczne', note: 'Nie skracaj tekstu przez usuwanie informacji potrzebnej do działania.',
    problemEn: 'one message must fit a page, newsletter and short notification', practiceEn: 'the writer separates durable facts from channel-specific copy that can evolve independently', exampleEn: 'an invitation to a public consultation', noteEn: 'Do not shorten copy by removing information people need to act.' },
  { pl: 'Migracja treści etapami', en: 'Migrating content in stages', alt: 'Arkusze archiwum przygotowane do uporządkowanej migracji.',
    problem: 'duży import utrudnia zauważenie błędów w relacjach i polach lokalizowanych', practice: 'zespół mapuje pola, próbuje migrację na ograniczonej próbce i porównuje wynik z dokumentem źródłowym',
    example: 'przeniesienie katalogu miejskich usług', note: 'Zachowaj identyfikatory źródłowe, by później móc wyjaśnić pochodzenie rekordu.',
    problemEn: 'a large import makes errors in relationships and localized fields hard to spot', practiceEn: 'the team maps fields, pilots a small batch and compares output with source records', exampleEn: 'moving a city services catalogue', noteEn: 'Keep source identifiers so the origin of each record remains traceable.' },
  { pl: 'Etykiety interfejsu', en: 'Interface labels', alt: 'Próbki krótkich etykiet ułożone przy makiecie.',
    problem: 'niejasne etykiety zwiększają liczbę błędów w formularzach', practice: 'projektant używa czasownika opisującego działanie i sprawdza, czy nazwa ma sens bez dodatkowego wyjaśnienia',
    example: 'panel zgłoszeń dla organizatorów wydarzeń', note: 'Przetestuj etykiety w kontekście ekranu, nie jako oderwaną listę.',
    problemEn: 'unclear labels increase mistakes in forms', practiceEn: 'the designer uses an action verb and checks whether each label works without extra explanation', exampleEn: 'an event organiser submission panel', noteEn: 'Test labels in their screen context, not as an isolated list.' },
  { pl: 'Dostępne materiały wideo', en: 'Accessible video publishing', alt: 'Klatka filmu z czytelnym podpisem i transkrypcją.',
    problem: 'sam plik wideo nie wystarcza osobom, które nie mogą odtworzyć dźwięku', practice: 'redakcja dołącza napisy, transkrypcję i opis istotnych informacji wizualnych',
    example: 'relacja z otwarcia lokalnej wystawy', note: 'Przed publikacją zsynchronizuj napisy i sprawdź ich czytelność na małym ekranie.',
    problemEn: 'a video alone does not serve people who cannot play its audio', practiceEn: 'editors provide captions, a transcript and descriptions of meaningful visual information', exampleEn: 'a report from a local exhibition opening', noteEn: 'Sync captions and check readability on a small screen before publishing.' },
  { pl: 'Prawa do fotografii', en: 'Photography rights', alt: 'Odbitki i karta licencyjna w archiwum zdjęć.',
    problem: 'zespół nie zawsze wie, gdzie i jak długo może używać fotografii', practice: 'osoba dodająca plik zapisuje autora, licencję, wymagany podpis i ograniczenia kanałowe',
    example: 'zdjęcia z warsztatów ogrodniczych', note: 'Brak potwierdzonej licencji powinien blokować publikację materiału.',
    problemEn: 'teams do not always know where or how long they may use a photograph', practiceEn: 'the uploader records creator, licence, required credit and channel restrictions', exampleEn: 'photographs from a gardening workshop', noteEn: 'Unconfirmed rights should prevent the asset from being published.' },
  { pl: 'Taksonomia dla zespołu', en: 'A team-friendly taxonomy', alt: 'Kolorowe karty kategorii z opisanymi grupami.',
    problem: 'kategorie dublują się, gdy ich granice nie są opisane', practice: 'opiekun taksonomii zapisuje zakres każdej kategorii i przykłady treści, które do niej nie należą',
    example: 'działy poradnika dla nowych mieszkańców', note: 'Nową kategorię dodaj dopiero, gdy nie pasuje istniejąca definicja.',
    problemEn: 'categories duplicate one another when their boundaries are undocumented', practiceEn: 'the taxonomy owner describes each scope and examples of what does not belong', exampleEn: 'sections of a guide for new residents', noteEn: 'Add a category only when no existing definition fits.' },
  { pl: 'Treści wydarzeń', en: 'Event information', alt: 'Kalendarz wydarzeń z oznaczonym miejscem spotkania.',
    problem: 'wydarzenia łączą zmienne informacje o czasie, miejscu i dostępności', practice: 'redaktor utrzymuje termin, lokalizację, zasady udziału i kontakt jako oddzielne, łatwe do weryfikacji fakty',
    example: 'cykl spotkań w domu sąsiedzkim', note: 'Po zmianie terminu skoryguj wszystkie kanały i powiadom zapisane osoby.',
    problemEn: 'event details combine changing information about time, place and access', practiceEn: 'the editor keeps schedule, location, participation terms and contact as separate verifiable facts', exampleEn: 'a series at a neighbourhood centre', noteEn: 'When a date changes, update every channel and notify registered attendees.' },
  { pl: 'Przygotowanie publikacji', en: 'Preparing a release', alt: 'Zestaw wydruków i planu publikacji na stole.',
    problem: 'współpraca autorów, recenzentów i właścicieli usługi wymaga jasnego momentu przekazania', practice: 'zespół ustala kolejność akceptacji, osobę publikującą i plan awaryjny dla korekty',
    example: 'ogłoszenie naboru do programu grantowego', note: 'Zapisz, kto może wstrzymać publikację, jeśli zmieni się fakt krytyczny.',
    problemEn: 'authors, reviewers and service owners need a clear handoff', practiceEn: 'the team agrees approval order, publishing owner and a correction plan', exampleEn: 'an announcement for a grant programme', noteEn: 'Record who can pause publication if a critical fact changes.' },
  { pl: 'Współpraca z ekspertami', en: 'Working with subject experts', alt: 'Notatki ze spotkania eksperta i redaktora.',
    problem: 'eksperci dostarczają dokładne informacje, które wymagają redakcyjnego uporządkowania', practice: 'redaktor oddziela fakty specjalistyczne od interpretacji i potwierdza wrażliwe sformułowania z ekspertem',
    example: 'wyjaśnienie zasad segregacji odpadów', note: 'Ustal z góry, które fragmenty wymagają formalnej akceptacji.',
    problemEn: 'experts provide accurate detail that still needs editorial structure', practiceEn: 'the editor separates facts from interpretation and verifies sensitive wording with the expert', exampleEn: 'an explanation of recycling rules', noteEn: 'Agree in advance which passages need formal approval.' },
  { pl: 'Prywatność w historii', en: 'Privacy in case studies', alt: 'Zanonimizowana notatka w spokojnej kompozycji.',
    problem: 'przykład z życia może ujawnić osobę mimo usunięcia jej nazwiska', practice: 'autor sprawdza szczegóły pośrednie, uzyskuje zgodę lub łączy przypadki w bezpieczny scenariusz',
    example: 'opis obsługi zgłoszenia mieszkańca', note: 'Usuń dane, które nie są konieczne do zrozumienia procesu.',
    problemEn: 'a real-life example can identify someone even after a name is removed', practiceEn: 'the writer checks indirect details, obtains consent or combines cases safely', exampleEn: 'an account of handling a resident request', noteEn: 'Remove data that is not necessary to understand the process.' },
  { pl: 'Utrzymanie dokumentacji', en: 'Maintaining documentation', alt: 'Uporządkowany segregator dokumentacji i indeks.',
    problem: 'dokumentacja traci wartość, kiedy nie odpowiada aktualnej usłudze', practice: 'opiekun wiąże instrukcję z właścicielem procesu i aktualizuje ją przy zmianie zachowania systemu',
    example: 'poradnik dla pracowników punktu obsługi', note: 'Dodaj do dokumentu sygnał, po którym należy go ponownie sprawdzić.',
    problemEn: 'documentation loses value when it no longer describes the service', practiceEn: 'the owner ties instructions to a process and updates them when behaviour changes', exampleEn: 'a guide for service-desk staff', noteEn: 'Give readers a signal that means the document needs another review.' },
  { pl: 'Ocena jakości treści', en: 'Assessing content quality', alt: 'Arkusz przeglądu z zaznaczonymi kryteriami.',
    problem: 'liczba odsłon nie pokazuje, czy treść rozwiązuje problem odbiorcy', practice: 'zespół łączy dane o wyszukiwaniu, zgłoszeniach i ukończeniu zadania z obserwacją jakości tekstu',
    example: 'strona instrukcji odbioru dokumentu', note: 'Wybierz miarę, która odpowiada celowi strony i nie nagradza zbędnego ruchu.',
    problemEn: 'page views alone do not show whether content solves a reader’s problem', practiceEn: 'the team combines search, support and task-completion data with editorial review', exampleEn: 'instructions for collecting a document', noteEn: 'Choose a measure tied to the page’s purpose, not unnecessary traffic.' },
] as const

function getStory(index: number) {
  const topic = topics[Math.floor((index - 1) / 2)]!
  const caseStudy = index % 2 === 0
  return {
    guideTitle: `Praktyczny przewodnik: ${topic.pl.toLowerCase()}`,
    caseTitle: `Studium przypadku: ${topic.pl.toLowerCase()}`,
    guideTitleEn: `A practical guide to ${topic.en.toLowerCase()}`,
    caseTitleEn: `Case study: ${topic.en.toLowerCase()}`,
    slug: `editorial-${pad(index)}`,
    reviewedOn: new Date(Date.UTC(2025, 0, index * 11)).toISOString().slice(0, 10),
    issueOn: new Date(Date.UTC(2025, 0, index * 11 + 4)).toISOString().slice(0, 10),
    imageAlt: topic.alt,
    caption: `Ilustracja do materiału o obszarze: ${topic.pl.toLowerCase()}.`,
    captionEn: `Editorial illustration for ${topic.en.toLowerCase()}.`,
    excerpt: caseStudy
      ? `Opis wdrożenia w temacie „${topic.pl.toLowerCase()}”, oparty na przykładzie ${topic.example}.`
      : `Zestaw praktycznych wskazówek dotyczących obszaru „${topic.pl.toLowerCase()}”.`,
    excerptEn: caseStudy
      ? `A case study about ${topic.en.toLowerCase()}, based on ${topic.exampleEn}.`
      : `Practical guidance for ${topic.en.toLowerCase()}.`,
    guideOpening: `Ten przewodnik pomaga redakcji pracującej nad tematem „${topic.pl.toLowerCase()}” zacząć od potrzeb odbiorcy i sprawdzonych źródeł.`,
    guidePractice: `W praktyce ${topic.practice}. Dobrze działa mały przegląd materiału przed rozszerzeniem go na kolejne sekcje.`,
    guideChecklist: `Przed publikacją sprawdź: zakres materiału, właściciela treści, powiązane strony i termin następnego przeglądu.`,
    caseOpening: `Punktem wyjścia dla przykładu „${topic.example}” było wyzwanie, w którym ${topic.problem}.`,
    casePractice: `Zespół przyjął rozwiązanie, w którym ${topic.practice}. Zmianę opisano w krótkich krokach i sprawdzono na typowych zadaniach redakcyjnych.`,
    caseOutcome: `Wniosek z pracy nad tematem „${topic.pl.toLowerCase()}”: proste reguły są użyteczne dopiero wtedy, gdy mają właściciela i pasują do codziennego procesu.`,
    reviewNote: topic.note,
    guideOpeningEn: `This guide helps an editorial team working on ${topic.en.toLowerCase()} start with reader needs and reliable sources.`,
    guidePracticeEn: `In practice, ${topic.practiceEn}. A small review works well before the pattern spreads to more sections.`,
    guideChecklistEn: `Before publication, confirm the scope, content owner, related pages and next review date.`,
    caseOpeningEn: `The example of ${topic.exampleEn} began with a challenge: ${topic.problemEn}.`,
    casePracticeEn: `The team chose an approach where ${topic.practiceEn}. They documented the change and checked it against everyday editorial tasks.`,
    caseOutcomeEn: `The lesson from ${topic.en.toLowerCase()}: simple rules help only when they have an owner and fit the daily workflow.`,
    reviewNoteEn: topic.noteEn,
  }
}

type Story = ReturnType<typeof getStory>

const pages = [
  { slug: 'editorial-charter', pl: 'Karta zasad redakcyjnych', en: 'Editorial charter', body: 'Cel serwisu, odpowiedzialność redakcyjna i zasady aktualizacji.\n\nKażdy materiał ma właściciela oraz źródło informacji. Przegląd obejmuje fakty, język, dostępność i relacje z innymi treściami.', bodyEn: 'The service purpose, editorial responsibilities and review rules.\n\nEvery item has an owner and a source. Reviews cover facts, language, accessibility and relationships with other content.' },
  { slug: 'accessibility-review', pl: 'Przewodnik przeglądu dostępności', en: 'Accessibility review guide', body: 'Przegląd tekstu, formularzy i plików do pobrania.\n\nSprawdź nagłówki, etykiety, kolejność fokusu, kontrast informacji oraz tekst alternatywny.', bodyEn: 'A review of copy, forms and downloadable files.\n\nCheck headings, labels, focus order, information contrast and alternative text.' },
  { slug: 'contact-the-editors', pl: 'Kontakt z redakcją', en: 'Contact the editors', body: 'Jak zgłosić nieaktualną informację, zaproponować korektę lub zapytać o źródło.\n\nPodaj adres strony, fragment wymagający uwagi i — jeśli to możliwe — wiarygodne źródło zmiany.', bodyEn: 'How to report outdated information, suggest a correction or ask about a source.\n\nInclude the page address, passage in question and a reliable source when possible.' },
  { slug: 'source-policy', pl: 'Polityka korzystania ze źródeł', en: 'Source policy', body: 'Każde istotne twierdzenie powinno mieć możliwe do sprawdzenia pochodzenie.\n\nZapisz instytucję lub autora, datę publikacji, zakres danych oraz termin kolejnej weryfikacji.', bodyEn: 'Significant claims should have verifiable provenance.\n\nRecord the author or institution, publication date, data scope and next verification date.' },
  { slug: 'publishing-checklist', pl: 'Lista przed publikacją', en: 'Pre-publication checklist', body: 'Przed publikacją sprawdź tytuł, podsumowanie, linki, język, prawa do mediów i odbiorcę.\n\nUpewnij się, że właściciel treści wie, kiedy wrócić do materiału.', bodyEn: 'Before publishing, check the title, summary, links, language, media rights and audience.\n\nMake sure the content owner knows when to review it again.' },
  { slug: 'translation-handoff', pl: 'Przekazanie do tłumaczenia', en: 'Translation handoff', body: 'Do tekstu dołącz kontekst, odbiorcę, zatwierdzone nazwy i przykłady trudnych sformułowań.\n\nTłumacz powinien wiedzieć, które daty, linki i jednostki wymagają lokalizacji.', bodyEn: 'Include context, audience, approved names and examples of difficult phrases.\n\nTell translators which dates, links and units need localization.' },
  { slug: 'image-rights', pl: 'Prawa i podpisy do obrazów', en: 'Image rights and captions', body: 'Zapisz autora, licencję, wymagany podpis i dozwolone kanały użycia.\n\nTekst alternatywny wyjaśnia znaczenie obrazu w danym miejscu.', bodyEn: 'Record creator, licence, required credit and permitted channels.\n\nAlternative text explains the image’s purpose in context.' },
  { slug: 'plain-language', pl: 'Standard języka prostego', en: 'Plain-language standard', body: 'Pisz o zadaniu odbiorcy, używaj konkretnych czasowników i wyjaśniaj nieuniknione terminy.\n\nSprawdź tekst na osobie, która nie zna wewnętrznych nazw procesu.', bodyEn: 'Write for the reader’s task, use concrete verbs and explain unavoidable terminology.\n\nReview the copy with someone unfamiliar with internal process names.' },
  { slug: 'content-retirement', pl: 'Wycofywanie nieaktualnych treści', en: 'Retiring outdated content', body: 'Gdy materiał przestaje być aktualny, wybierz: aktualizację, przekierowanie albo archiwizację.\n\nSprawdź, czy inne strony nie kierują czytelnika do wycofywanej informacji.', bodyEn: 'When content is no longer current, choose an update, redirect or archive.\n\nCheck whether other pages still point to the retired information.' },
  { slug: 'review-calendar', pl: 'Kalendarz przeglądów', en: 'Review calendar', body: 'Priorytetyzuj strony zależne od prawa, terminów, danych kontaktowych i zmiennych usług.\n\nWłaściciel określa sygnał do przeglądu i zapisuje wynik w historii dokumentu.', bodyEn: 'Prioritize pages tied to law, deadlines, contact details and changing services.\n\nThe owner defines a review trigger and records the result in document history.' },
  { slug: 'editorial-onboarding', pl: 'Wprowadzenie nowej osoby do redakcji', en: 'Editorial team onboarding', body: 'Nowa osoba poznaje model treści, uprawnienia, słownik i ścieżkę akceptacji.\n\nZacznij od jednego bezpiecznego zadania i pokaż, gdzie znaleźć uzasadnienie decyzji.', bodyEn: 'New team members learn the content model, permissions, glossary and approval path.\n\nBegin with a safe task and show where to find decision notes.' },
  { slug: 'meeting-notes', pl: 'Notatki z warsztatów redakcyjnych', en: 'Editorial workshop notes', body: 'Notatka opisuje cel, uczestników, ustalenia i otwarte pytania.\n\nKażde działanie ma właściciela oraz termin, a wnioski są powiązane z właściwym materiałem.', bodyEn: 'Record the purpose, attendees, decisions and open questions.\n\nEvery action has an owner and date, and conclusions link to the relevant content.' },
  { slug: 'public-data', pl: 'Publikowanie danych publicznych', en: 'Publishing public data', body: 'Przed publikacją sprawdź definicję, zakres, format, ograniczenia i licencję danych.\n\nNie łącz różnych okresów lub populacji bez jasnego opisu.', bodyEn: 'Before release, check data definitions, scope, format, limitations and licence.\n\nDo not combine periods or populations without clear explanation.' },
  { slug: 'service-updates', pl: 'Aktualizacje informacji o usługach', en: 'Service information updates', body: 'Zmiana usługi powinna dotrzeć do wszystkich stron, formularzy i kanałów.\n\nWłaściciel procesu potwierdza fakty, a redaktor sprawdza ścieżkę zadania od początku do końca.', bodyEn: 'A service change should reach every page, form and channel.\n\nThe process owner confirms facts while the editor reviews the full task journey.' },
  { slug: 'incident-communications', pl: 'Komunikaty w sytuacji kryzysowej', en: 'Incident communications', body: 'Komunikat wskazuje aktualny stan, działanie odbiorcy, źródło i godzinę następnej aktualizacji.\n\nUtrzymuj jeden zatwierdzony punkt odniesienia dla wszystkich kanałów.', bodyEn: 'State the current situation, reader action, source and time of the next update.\n\nMaintain one approved source of truth across channels.' },
] as const

const databaseUrl = process.env.AONIDA_DEMO_DATABASE_URL
if (!databaseUrl) throw new Error('Set AONIDA_DEMO_DATABASE_URL to the explicitly selected local Playground demo database.')
assertLocalDemoDatabase(databaseUrl)
const lockConnection = new SQL(databaseUrl, { max: 1, idleTimeout: 0 })
try {
  // Use one database-scoped lock across asset uploads, content writes and comments.
  const [lock] = await lockConnection<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(1634692713, 1936024932) AS locked`
  if (!lock?.locked) throw new Error('The editorial seed is already running on the selected demo database.')
  await main(databaseUrl)
} finally {
  await lockConnection.close()
}
