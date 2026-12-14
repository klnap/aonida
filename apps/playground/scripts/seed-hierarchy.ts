import type { JsonValue, LocalTransactionAPI, AppServices } from 'aonida/internal'
import { seedMedia } from './seed-media.js'

type Translation = readonly [title: string, slug: string]
type Localized = readonly [en: Translation, pl: Translation, fr: Translation]
type Category = readonly [key: string, parent: string | null, localized: Localized, icon?: string]

const categories: readonly Category[] = [
  ['men', null, [['Men', 'men'], ['Mężczyźni', 'mezczyzni'], ['Hommes', 'hommes']]],
  ['men-shoes', 'men', [['Shoes', 'shoes'], ['Buty', 'buty'], ['Chaussures', 'chaussures']]],
  ['men-sports', 'men-shoes', [['Sports', 'sports'], ['Sportowe', 'sportowe'], ['Sport', 'sport']]],
  ['men-running', 'men-sports', [['Running', 'running'], ['Bieganie', 'bieganie'], ['Course', 'course']], 'IconRun'],
  ['men-training', 'men-sports', [['Training', 'training'], ['Trening', 'trening'], ['Entraînement', 'entrainement']]],
  ['men-winter', 'men-shoes', [['Winter', 'winter'], ['Zimowe', 'zimowe'], ['Hiver', 'hiver']]],
  ['men-casual', 'men-shoes', [['Casual', 'casual'], ['Codzienne', 'codzienne'], ['Ville', 'ville']]],
  ['men-clothing', 'men', [['Clothing', 'clothing'], ['Odzież', 'odziez'], ['Vêtements', 'vetements']]],
  ['men-shirts', 'men-clothing', [['Shirts', 'shirts'], ['Koszule', 'koszule'], ['Chemises', 'chemises']]],
  ['men-sweatshirts', 'men-clothing', [['Sweatshirts', 'sweatshirts'], ['Bluzy', 'bluzy'], ['Sweats', 'sweats']]],
  ['women', null, [['Women', 'women'], ['Kobiety', 'kobiety'], ['Femmes', 'femmes']]],
  ['women-shoes', 'women', [['Shoes', 'shoes'], ['Buty', 'buty'], ['Chaussures', 'chaussures']]],
  ['women-sports', 'women-shoes', [['Sports', 'sports'], ['Sportowe', 'sportowe'], ['Sport', 'sport']]],
  ['women-running', 'women-sports', [['Running', 'running'], ['Bieganie', 'bieganie'], ['Course', 'course']], 'IconRun'],
  ['women-training', 'women-sports', [['Training', 'training'], ['Trening', 'trening'], ['Entraînement', 'entrainement']]],
  ['women-winter', 'women-shoes', [['Winter', 'winter'], ['Zimowe', 'zimowe'], ['Hiver', 'hiver']]],
  ['women-casual', 'women-shoes', [['Casual', 'casual'], ['Codzienne', 'codzienne'], ['Ville', 'ville']]],
  ['women-clothing', 'women', [['Clothing', 'clothing'], ['Odzież', 'odziez'], ['Vêtements', 'vetements']]],
  ['women-shirts', 'women-clothing', [['Shirts', 'shirts'], ['Koszule', 'koszule'], ['Chemises', 'chemises']]],
  ['women-dresses', 'women-clothing', [['Dresses', 'dresses'], ['Sukienki', 'sukienki'], ['Robes', 'robes']]],
  ['accessories', null, [['Accessories', 'accessories'], ['Akcesoria', 'akcesoria'], ['Accessoires', 'accessoires']]],
  ['bags', 'accessories', [['Bags', 'bags'], ['Torby', 'torby'], ['Sacs', 'sacs']], 'IconShoppingBag'],
  ['travel', 'accessories', [['Travel', 'travel'], ['Podróż', 'podroz'], ['Voyage', 'voyage']], 'IconLuggage'],
  ['carry', 'accessories', [['Everyday Carry', 'everyday-carry'], ['Na co dzień', 'na-co-dzien'], ['Quotidien', 'quotidien']]],
]

type Product = readonly [slug: string, en: string, pl: string, fr: string, price: number, categories: readonly string[]]
const products: readonly Product[] = [
  ['stride-running-shoes', 'Stride Running Shoes', 'Buty do biegania Stride', 'Chaussures de course Stride', 109, ['men-running', 'women-running']],
  ['ridge-trail-shoes', 'Ridge Trail Running Shoes', 'Buty terenowe Ridge', 'Chaussures de trail Ridge', 135, ['men-running', 'women-sports']],
  ['tempo-trainers', 'Tempo Training Sneakers', 'Buty treningowe Tempo', 'Baskets d’entraînement Tempo', 84, ['men-training', 'women-training']],
  ['north-winter-boots', 'North Winter Boots', 'Buty zimowe North', 'Bottes d’hiver North', 148, ['men-winter', 'women-winter']],
  ['court-classic', 'Court Classic Sneakers', 'Tenisówki Court Classic', 'Baskets Court Classic', 75, ['men-casual', 'women-casual']],
  ['dune-canvas-shoes', 'Dune Canvas Shoes', 'Płócienne buty Dune', 'Chaussures en toile Dune', 62, ['men-shoes', 'women-casual']],
  ['field-all-weather-shoes', 'Field All-Weather Shoes', 'Buty całoroczne Field', 'Chaussures tout temps Field', 97, ['men-sports', 'men-winter']],
  ['cove-gym-shoes', 'Cove Gym Shoes', 'Buty na siłownię Cove', 'Chaussures de gym Cove', 81, ['men-training', 'women-training']],
  ['harbor-deck-shoes', 'Harbor Deck Shoes', 'Mokasyny Harbor', 'Chaussures bateau Harbor', 92, ['men-casual']],
  ['glacier-hiking-boots', 'Glacier Hiking Boots', 'Buty trekkingowe Glacier', 'Bottes de randonnée Glacier', 159, ['men-winter', 'women-winter']],
  ['everyday-cotton-tee', 'Everyday Cotton T-Shirt', 'Bawełniany T-shirt Everyday', 'T-shirt en coton Everyday', 32, ['men-shirts', 'women-shirts']],
  ['sand-oxford-shirt', 'Sand Oxford Shirt', 'Koszula oksfordzka Sand', 'Chemise Oxford Sand', 68, ['men-shirts']],
  ['studio-sweatshirt', 'Studio Oversized Sweatshirt', 'Bluza oversize Studio', 'Sweat ample Studio', 69, ['men-sweatshirts', 'women-clothing']],
  ['marina-linen-dress', 'Marina Linen Dress', 'Lniana sukienka Marina', 'Robe en lin Marina', 119, ['women-dresses']],
  ['sunday-shirt-dress', 'Sunday Shirt Dress', 'Szmizjerka Sunday', 'Robe chemise Sunday', 89, ['women-dresses', 'women-shirts']],
  ['field-travel-backpack', 'Field Travel Backpack', 'Plecak podróżny Field', 'Sac à dos de voyage Field', 105, ['bags', 'travel']],
  ['market-everyday-tote', 'Market Everyday Tote', 'Torba na co dzień Market', 'Cabas quotidien Market', 38, ['bags', 'carry']],
  ['metro-packing-kit', 'Metro Packing Kit', 'Zestaw podróżny Metro', 'Kit de rangement Metro', 24, ['travel']],
  ['atlas-card-holder', 'Atlas Card Holder', 'Etui na karty Atlas', 'Porte-cartes Atlas', 29, ['carry']],
  ['harbor-weekender', 'Harbor Weekender', 'Torba weekendowa Harbor', 'Sac de week-end Harbor', 98, ['bags', 'travel']],
]

const locales = ['en', 'pl', 'fr'] as const
const seedIdentifier = (key: string) => `playground-hierarchy-${key}`

export async function seedHierarchy(runtime: AppServices) {
  const project = await runtime.project.get()
  if (!project.initialized) throw new Error('Initialize the existing Playground project before seeding hierarchy data.')
  const registered = locales.filter(locale => project.locales.some(item => item.code === locale))
  const categoryPolicy = await runtime.project.getModelLocalePolicy('categories')
  const productPolicy = await runtime.project.getModelLocalePolicy('products')
  const categoryLocales = registered.filter(locale => categoryPolicy.effectiveLocales.includes(locale))
  const productLocales = registered.filter(locale => productPolicy.effectiveLocales.includes(locale))
  const primary = categoryLocales[0]
  if (!primary || !productLocales[0]) throw new Error('The hierarchy sample needs at least one configured English, Polish or French locale per model.')

  const categoryIds = new Map<string, string>()
  const pending = new Set<string>()
  for (const [key, parent, localized] of categories) {
    const identifier = seedIdentifier(key)
    const existing = await runtime.api.findOne({ model: 'categories', locale: primary, where: { identifier: { eq: identifier } } })
    const document = existing ?? await runtime.hierarchy.createChild({
      model: 'categories', locale: primary, parentId: parent ? categoryIds.get(parent)! : null,
      data: { identifier, name: localized[locales.indexOf(primary)]![0], slug: identifier },
    })
    categoryIds.set(key, document.id)
    if (document.slug === identifier) pending.add(key)
  }

  const first = await runtime.hierarchy.snapshot({ model: 'categories', locale: primary, stage: 'draft' })
  const scopes = first.mode === 'global' ? [primary] : categoryLocales
  for (const locale of scopes) {
    let snapshot = await runtime.hierarchy.snapshot({ model: 'categories', locale, stage: 'draft' })
    const placementById = new Map(snapshot.nodes.map(node => [node.id, { id: node.id, parentId: node.parentId, rank: node.rank }]))
    let changed = false
    for (const [key, parent] of categories) {
      if (!pending.has(key) || !parent) continue
      const placement = placementById.get(categoryIds.get(key)!)
      const parentId = categoryIds.get(parent)!
      if (!placement || !placementById.has(parentId) || placement.parentId === parentId) continue
      const rank = Math.max(-1, ...[...placementById.values()].filter(node => node.parentId === parentId).map(node => node.rank)) + 1
      placementById.set(placement.id, { ...placement, parentId, rank })
      changed = true
    }
    if (changed) snapshot = await runtime.hierarchy.save({
      model: 'categories', locale, expectedVersion: snapshot.version, placements: [...placementById.values()],
    })
    if (locale === primary) for (const [key, , , icon] of categories) {
      if (!icon || !pending.has(key)) continue
      snapshot = await runtime.hierarchy.save({
        model: 'categories', locale, expectedVersion: snapshot.version, icon: { id: categoryIds.get(key)!, value: icon },
      })
    }
  }

  for (const [key, , localized] of categories) {
    if (!pending.has(key)) continue
    await runtime.api.transaction(api => seedTranslations(api, 'categories', categoryIds.get(key)!, categoryLocales, locale => {
      const [name, slug] = localized[locales.indexOf(locale)]!
      return { name, slug }
    }, seedIdentifier(key)))
  }

  const images = await seedMedia(runtime)
  const availableMedia = new Set<string>()
  for (const [index, [slug, en, pl, fr, price, categoryKeys]] of products.entries()) {
    const identifier = seedIdentifier(slug)
    const locale = productLocales[0]!
    const title = { en, pl, fr }
    const offsets = index % 3 === 0 ? [0, 7, 13] : [0, 7]
    const media = offsets.map(offset => images[(index + offset) % images.length]!)
    media.forEach(image => availableMedia.add(image.id))
    await runtime.api.transaction(async api => {
      if (await api.findOne({ model: 'products', locale, where: { identifier: { eq: identifier } } })) return
      const document = await api.create({
        model: 'products', locale, data: {
          identifier, title: title[locale], slug, price,
          categories: categoryKeys.map(key => categoryIds.get(key)!),
          images: media.map(image => ({ image: { model: image.model, assetId: image.id, alt: en } })),
        },
      })
      await seedTranslations(api, 'products', document.id, productLocales, language => ({ title: title[language], slug }))
    })
  }
  console.log(`Hierarchy demo ready: ${categoryIds.size} categories and ${products.length} products.`)
  console.log(`Hierarchy demo media IDs: ${[...availableMedia].join(',')}`)
}

async function seedTranslations(
  api: LocalTransactionAPI,
  model: string,
  id: string,
  languages: readonly (typeof locales)[number][],
  data: (locale: (typeof locales)[number]) => Record<string, JsonValue>,
  provisionalSlug?: string,
) {
  for (const locale of languages) {
    if (await api.findById({ model, id, locale, stage: 'published' })) continue
    let document = await api.findById({ model, id, locale })
    if (!document) {
      const workspace = await api.getLocalization({ model, id })
      if (workspace?.version === undefined) throw new Error(`The seeded ${model} document is missing.`)
      document = await api.createLocale({ model, id, locale, expectedVersion: workspace.version, data: data(locale) })
    } else if (provisionalSlug !== undefined && document.slug === provisionalSlug) {
      document = await api.update({ model, id, locale, expectedVersion: document.version!, data: data(locale) })
    }
    await api.publish({ model, id, locale, expectedVersion: document.version! })
  }
}
