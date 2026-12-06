import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, RuleType } from "@medusajs/framework/utils"
import {
  batchTranslationSettingsWorkflow,
  createPromotionRulesWorkflow,
  createTranslationsWorkflow,
  updateProductsWorkflow,
} from "@medusajs/medusa/core-flows"

const officialImages = "https://medusa-public-images.s3.eu-west-1.amazonaws.com"
const photographs = {
  tee: ["tee-black-front.png", "tee-black-back.png", "tee-white-front.png", "tee-white-back.png"],
  sweatshirt: ["sweatshirt-vintage-front.png", "sweatshirt-vintage-back.png"],
  joggers: ["sweatpants-gray-front.png", "sweatpants-gray-back.png"],
  shorts: ["shorts-vintage-front.png", "shorts-vintage-back.png"],
}
const copy = [
  ["t-shirt", "fr-FR", "T-shirt Medusa", "Un t-shirt doux et léger, conçu pour être porté au quotidien."],
  ["t-shirt", "pl-PL", "Koszulka Medusa", "Miękka, lekka koszulka do noszenia na co dzień."],
  ["sweatshirt", "fr-FR", "Sweat-shirt Medusa", "Un sweat-shirt confortable pour les journées plus fraîches."],
  ["sweatshirt", "pl-PL", "Bluza Medusa", "Wygodna bluza na chłodniejsze dni."],
  ["shorts", "fr-FR", "Short Medusa", "Un short décontracté et confortable pour les beaux jours."],
  ["shorts", "pl-PL", "Szorty Medusa", "Wygodne szorty o swobodnym kroju na ciepłe dni."],
] as const

export default async function seedReferenceDetails({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data: products } = await query.graph({
    entity: "product", fields: ["id", "handle", "status", "images.url"],
  })
  const updates = products.filter((p) => p.handle?.startsWith("demo-") && (p.images?.length ?? 0) < 2)
  for (const [index, product] of updates.entries()) {
    const gallery = product.handle?.endsWith("-tee") ? photographs.tee
      : product.handle?.endsWith("-shorts") ? photographs.shorts
        : product.handle?.endsWith("-joggers") ? photographs.joggers : photographs.sweatshirt
    const urls = gallery.map((file) => `${officialImages}/${file}`)
    await updateProductsWorkflow(container).run({
      input: { selector: { id: product.id }, update: {
        thumbnail: urls[0], images: urls.map((url) => ({ url })),
        ...(index === 0 ? { status: "proposed" as const } : index === 1 ? { status: "rejected" as const } : {}),
      } },
    })
  }
  logger.info(`Expanded ${updates.length} official demo galleries with Medusa starter photos.`)

  const { data: [region] } = await query.graph({ entity: "region", fields: ["id"], filters: { name: "Europe" } })
  const { data: [welcome] } = await query.graph({ entity: "promotion", fields: ["id", "rules.id"], filters: { code: "WELCOME10" } })
  if (region && welcome && !welcome.rules?.length) {
    await createPromotionRulesWorkflow(container).run({
      input: { rule_type: RuleType.RULES, data: { id: welcome.id, rules: [
        { attribute: "region.id", operator: "in", values: [region.id] },
      ] } },
    })
  }

  const { data: [productTranslationSettings] } = await query.graph({
    entity: "translation_settings", fields: ["id", "is_active"], filters: { entity_type: "product" },
  })
  if (!productTranslationSettings) {
    await batchTranslationSettingsWorkflow(container).run({ input: {
      create: [{ entity_type: "product", fields: ["title", "description"], is_active: true }],
      update: [], delete: [],
    } })
  }
  const { data: translations } = await query.graph({
    entity: "translation", fields: ["reference_id", "locale_code"], filters: { reference: "product" },
  })
  const productIds = new Map(products.map((product) => [product.handle, product.id]))
  const translated = new Set(translations.map((entry) => `${entry.reference_id}/${entry.locale_code}`))
  const missingTranslations = copy.flatMap(([handle, locale, title, description]) => {
    const referenceId = productIds.get(handle)
    return referenceId && !translated.has(`${referenceId}/${locale}`)
      ? [{ reference_id: referenceId, reference: "product", locale_code: locale, translations: { title, description } }] : []
  })
  if (missingTranslations.length) await createTranslationsWorkflow(container).run({
    input: { translations: missingTranslations },
  })
}
