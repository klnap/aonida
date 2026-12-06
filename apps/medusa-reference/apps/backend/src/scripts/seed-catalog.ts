import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
  PromotionStatus,
  PromotionType,
  ApplicationMethodType,
  ApplicationMethodTargetType,
  ApplicationMethodAllocation,
  CampaignBudgetType,
  PriceListStatus,
  PriceListType,
} from "@medusajs/framework/utils"
import {
  createCampaignsWorkflow,
  createCollectionsWorkflow,
  createInventoryLevelsWorkflow,
  createPriceListsWorkflow,
  createPromotionsWorkflow,
  createProductCategoriesWorkflow,
  createProductTagsWorkflow,
  createProductTypesWorkflow,
  createReturnReasonsWorkflow,
  createStockLocationsWorkflow,
  createTaxRatesWorkflow,
} from "@medusajs/medusa/core-flows"

/**
 * Adds catalog-administration coverage after the official DTC demo seed.
 * The official seed owns the store, region, currencies, default sales channel,
 * warehouse, shipping setup, and its starter products. This script extends
 * those records through Medusa workflows and is safe to rerun.
 */
export default async function seedCatalog({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)

  const [salesChannels, stores, shippingProfiles, products, existingLocations] =
    await Promise.all([
      query.graph({ entity: "sales_channel", fields: ["id", "name"] }),
      query.graph({ entity: "store", fields: ["id", "supported_currencies.currency_code"] }),
      query.graph({ entity: "shipping_profile", fields: ["id", "name"] }),
      query.graph({ entity: "product", fields: ["id", "handle", "variants.id", "variants.prices.amount", "variants.prices.currency_code"] }),
      query.graph({ entity: "stock_location", fields: ["id", "name"] }),
    ])

  const salesChannel = salesChannels.data[0]
  const store = stores.data[0]
  const shippingProfile = shippingProfiles.data[0]
  if (!salesChannel || !store || !shippingProfile) {
    throw new Error("Run the official Medusa seed before seed-catalog.ts (store, sales channel, or shipping profile is missing).")
  }

  const currencies = (store.supported_currencies ?? []).map((item: any) => item.currency_code)
  if (!currencies.includes("eur")) {
    throw new Error("The reference seed expects the official DTC EUR store currency.")
  }
  const existingByHandle = new Map(products.data.map((item: any) => [item.handle, item]))

  const categorySpecs = [
    { name: "Studio Essentials", handle: "studio-essentials" },
    { name: "Everyday Carry", handle: "everyday-carry" },
    { name: "Home & Objects", handle: "home-objects" },
    { name: "Outdoor Living", handle: "outdoor-living" },
    { name: "Seasonal Edit", handle: "seasonal-edit" },
    { name: "Accessories", handle: "studio-accessories", parent_category_id: "studio-essentials" },
    { name: "Drinkware", handle: "drinkware", parent_category_id: "home-objects" },
    { name: "Travel", handle: "travel", parent_category_id: "everyday-carry" },
  ]
  const categoryRows = (await query.graph({ entity: "product_category", fields: ["id", "name", "handle", "parent_category_id"] })).data
  const categoryIds = new Map(categoryRows.map((row: any) => [row.handle, row.id]))
  for (const spec of categorySpecs) {
    if (categoryIds.has(spec.handle)) continue
    const parentHandle = (spec as any).parent_category_id
    const { result } = await createProductCategoriesWorkflow(container).run({
      input: { product_categories: [{ name: spec.name, handle: spec.handle, is_active: true, ...(parentHandle && categoryIds.has(parentHandle) ? { parent_category_id: categoryIds.get(parentHandle) } : {}) }] },
    })
    categoryIds.set(spec.handle, result[0].id)
  }

  const typeNames = ["Accessories", "Drinkware", "Bags", "Home Goods", "Outdoor Gear"]
  const knownTypes = (await query.graph({ entity: "product_type", fields: ["id", "value"] })).data
  const typeIds = new Map(knownTypes.map((row: any) => [row.value, row.id]))
  const missingTypes = typeNames.filter((name) => !typeIds.has(name))
  if (missingTypes.length) {
    const { result } = await createProductTypesWorkflow(container).run({ input: { product_types: missingTypes.map((value) => ({ value })) } })
    result.forEach((row: any) => typeIds.set(row.value, row.id))
  }

  const tagValues = ["demo-curated", "new-arrival", "staff-pick", "giftable", "travel-ready", "limited-edition", "sustainable-materials"]
  const knownTags = (await query.graph({ entity: "product_tag", fields: ["id", "value"] })).data
  const tagIds = new Map(knownTags.map((row: any) => [row.value, row.id]))
  const missingTags = tagValues.filter((value) => !tagIds.has(value))
  if (missingTags.length) {
    const { result } = await createProductTagsWorkflow(container).run({ input: { product_tags: missingTags.map((value) => ({ value })) } })
    result.forEach((row: any) => tagIds.set(row.value, row.id))
  }

  const collectionTitles = ["Field Notes & Travel", "Home for Everyday", "The Gift Edit", "Studio Favorites"]
  const existingCollections = (await query.graph({ entity: "product_collection", fields: ["id", "title"] })).data
  const collectionIds = new Map(existingCollections.map((row: any) => [row.title, row.id]))
  const missingCollections = collectionTitles.filter((title) => !collectionIds.has(title))
  if (missingCollections.length) {
    const { result } = await createCollectionsWorkflow(container).run({ input: { collections: missingCollections.map((title) => ({ title })) } })
    result.forEach((row: any) => collectionIds.set(row.title, row.id))
  }

  const imageRoot = "https://medusa-public-images.s3.eu-west-1.amazonaws.com"
  const productSpecs = [
    ["Canvas Market Tote", "A sturdy everyday tote cut from heavyweight cotton canvas, with reinforced handles and a roomy interior.", "canvas-market-tote", "Everyday Carry", "Bags", 24, "tee-white-front.png", "tee-white-back.png"],
    ["Travel Utility Pouch", "A compact zip pouch for chargers, travel documents, and the small essentials that tend to disappear in a bag.", "travel-utility-pouch", "Travel", "Bags", 18, "sweatshirt-vintage-front.png", "sweatshirt-vintage-back.png"],
    ["Insulated Trail Bottle", "Double-wall stainless steel keeps drinks cold on long walks and warm on early starts.", "insulated-trail-bottle", "Drinkware", "Drinkware", 32, "coffee-mug.png", "tee-black-front.png"],
    ["Stoneware Coffee Cup", "A tactile, everyday stoneware cup with a comfortable handle and a softly speckled glaze.", "stoneware-coffee-cup", "Drinkware", "Drinkware", 22, "coffee-mug.png", "tee-white-front.png"],
    ["Weekend Ceramic Set", "A considered pair of ceramic cups made for slow breakfasts and long conversations.", "weekend-ceramic-set", "Drinkware", "Home Goods", 38, "coffee-mug.png", "sweatpants-gray-front.png"],
    ["Foldaway Picnic Blanket", "A soft woven blanket with a water-resistant backing and a carry strap for park days.", "foldaway-picnic-blanket", "Outdoor Living", "Outdoor Gear", 58, "sweatpants-gray-front.png", "shorts-vintage-front.png"],
    ["Ribbed Knit Beanie", "A warm rib-knit beanie in a versatile shape, finished with a folded cuff.", "ribbed-knit-beanie", "Studio Essentials", "Accessories", 28, "sweatshirt-vintage-front.png", "sweatshirt-vintage-back.png"],
    ["Everyday Crew Socks", "A cushioned cotton-blend crew sock with a smooth toe seam and dependable everyday fit.", "everyday-crew-socks", "Studio Essentials", "Accessories", 14, "tee-black-front.png", "tee-white-front.png"],
    ["Classic Cotton Cap", "An unstructured cotton cap with an adjustable back strap and clean embroidered finish.", "classic-cotton-cap", "Studio Essentials", "Accessories", 30, "shorts-vintage-front.png", "tee-black-front.png"],
    ["Compact Crossbody Bag", "A hands-free crossbody with considered pockets for a phone, wallet, and travel pass.", "compact-crossbody-bag", "Travel", "Bags", 64, "sweatpants-gray-front.png", "shorts-vintage-front.png"],
    ["Packable Rain Shell", "A lightweight layer that folds into its own pocket for changeable weather and city commutes.", "packable-rain-shell", "Outdoor Living", "Outdoor Gear", 96, "sweatshirt-vintage-front.png", "sweatshirt-vintage-back.png"],
    ["Soft Fleece Throw", "A generous brushed-fleece throw with a clean edge, made for reading corners and cool evenings.", "soft-fleece-throw", "Home & Objects", "Home Goods", 72, "sweatpants-gray-front.png", "sweatshirt-vintage-front.png"],
    ["Daily Planner Notebook", "A lay-flat, undated notebook with a practical weekly planning section and smooth recycled paper.", "daily-planner-notebook", "Studio Essentials", "Home Goods", 20, "tee-white-front.png", "coffee-mug.png"],
    ["Brass Desk Catchall", "A small solid-brass tray for keys, rings, and the objects that deserve a place of their own.", "brass-desk-catchall", "Home & Objects", "Home Goods", 34, "coffee-mug.png", "sweatpants-gray-front.png"],
    ["Recycled Bottle Sling", "A lightweight adjustable sling that keeps a bottle close while leaving hands free.", "recycled-bottle-sling", "Outdoor Living", "Outdoor Gear", 26, "shorts-vintage-front.png", "tee-black-front.png"],
    ["Merino Travel Scarf", "A soft, breathable merino scarf that layers neatly for flights, train rides, and cool mornings.", "merino-travel-scarf", "Travel", "Accessories", 78, "sweatshirt-vintage-front.png", "sweatpants-gray-front.png"],
    ["Heritage Key Clip", "A compact metal clip with a woven loop to keep frequently used keys easy to find.", "heritage-key-clip", "Everyday Carry", "Accessories", 16, "tee-black-front.png", "tee-white-front.png"],
    ["Woven Storage Basket", "A hand-finished woven basket sized for throws, magazines, or everyday entryway storage.", "woven-storage-basket", "Home & Objects", "Home Goods", 54, "sweatpants-gray-front.png", "shorts-vintage-front.png"],
    ["Trail Lunch Container", "A durable insulated lunch container with a leak-resistant lid for workdays and day hikes.", "trail-lunch-container", "Outdoor Living", "Outdoor Gear", 42, "coffee-mug.png", "tee-white-front.png"],
    ["Pocket Field Journal", "A pocket-sized field notebook with a durable cover for observations, sketches, and travel notes.", "pocket-field-journal", "Seasonal Edit", "Home Goods", 12, "tee-white-front.png", "tee-black-front.png"],
    ["Weekend Duffle", "A versatile overnight duffle with a padded shoulder strap and a separate shoe compartment.", "weekend-duffle", "Travel", "Bags", 112, "sweatpants-gray-front.png", "shorts-vintage-front.png"],
    ["Everyday Leather Card Case", "A slim card case with four quick-access slots and a central pocket for folded notes.", "everyday-card-case", "Everyday Carry", "Accessories", 48, "tee-black-front.png", "coffee-mug.png"],
    ["Ceramic Serving Bowl", "A generously sized serving bowl in a durable glaze, made for weekday meals and sharing.", "ceramic-serving-bowl", "Home & Objects", "Home Goods", 46, "coffee-mug.png", "sweatshirt-vintage-front.png"],
    ["Soft Brim Sun Hat", "A packable cotton sun hat with a flexible brim and a simple adjustable fit.", "soft-brim-sun-hat", "Seasonal Edit", "Accessories", 36, "shorts-vintage-front.png", "tee-white-front.png"],
    ["Limited Studio Mug", "A small-batch studio mug with a generous handle and a distinctive hand-glazed finish.", "limited-studio-mug", "Seasonal Edit", "Drinkware", 29, "coffee-mug.png", "tee-black-front.png"],
  ] as const

  const missingSpecs = productSpecs.filter((spec) => !existingByHandle.has(spec[2]))
  let createdProducts: any[] = []
  if (missingSpecs.length) {
    const inputs = missingSpecs.map((spec, index) => {
      const [title, description, handle, categoryHandle, typeName, price, front, back] = spec
      const categoryId = categoryIds.get(categoryHandle)
      const tagList = ["demo-curated", index % 4 === 0 ? "new-arrival" : "staff-pick", index % 5 === 0 ? "limited-edition" : "giftable"]
      return {
        title,
        handle,
        description,
        status: index % 9 === 8 ? "draft" : "published",
        weight: 350 + (index % 7) * 125,
        shipping_profile_id: shippingProfile.id,
        category_ids: categoryId ? [categoryId] : undefined,
        collection_id: collectionIds.get(collectionTitles[index % collectionTitles.length]),
        type_id: typeIds.get(typeName),
        tags: tagList.map((value) => ({ id: tagIds.get(value) })).filter((tag: any) => tag.id),
        images: [{ url: `${imageRoot}/${front}` }, { url: `${imageRoot}/${back}` }],
        options: [{ title: "Finish", values: ["Natural", "Graphite"] }],
        variants: [
          { title: "Natural", sku: `REF-${handle.toUpperCase()}-NAT`, options: { Finish: "Natural" }, prices: currencies.map((currency_code: string) => ({ currency_code, amount: currency_code === "eur" ? price : Math.round(price * 1.08) })) },
          { title: "Graphite", sku: `REF-${handle.toUpperCase()}-GRY`, options: { Finish: "Graphite" }, prices: currencies.map((currency_code: string) => ({ currency_code, amount: currency_code === "eur" ? price + 3 : Math.round((price + 3) * 1.08) })) },
        ],
        sales_channels: [{ id: salesChannel.id }],
        metadata: { reference_seed: "catalog-v1", merchandising: index % 3 === 0 ? "featured" : "standard" },
      }
    })
    for (let offset = 0; offset < inputs.length; offset += 10) {
      const { result } = await (await import("@medusajs/medusa/core-flows")).createProductsWorkflow(container).run({ input: { products: inputs.slice(offset, offset + 10) } })
      createdProducts.push(...result)
    }
    logger.info(`Created ${createdProducts.length} supplemental catalog products.`)
  }

  // Add a second real stock location and populate it with missing levels only.
  let secondLocation = existingLocations.data.find((item: any) => item.name === "North American Fulfillment Center")
  if (!secondLocation) {
    const { result } = await createStockLocationsWorkflow(container).run({ input: { locations: [{ name: "North American Fulfillment Center", address: { city: "Portland", country_code: "US", address_1: "1200 NW Naito Parkway" } }] } })
    secondLocation = result[0]
    const fulfillment = container.resolve(Modules.FULFILLMENT) as any
    const provider = await fulfillment.listFulfillmentProviders({ id: "manual_manual" })
    if (provider.length) await link.create({ [Modules.STOCK_LOCATION]: { stock_location_id: secondLocation.id }, [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" } })
  }
  const refreshedProducts = (await query.graph({ entity: "product", fields: ["id", "handle", "variants.id", "variants.inventory_items.inventory_item_id"] })).data
  const levelRows = (await query.graph({ entity: "inventory_level", fields: ["inventory_item_id", "location_id"] })).data
  const knownLevelKeys = new Set(levelRows.map((level: any) => `${level.inventory_item_id}:${level.location_id}`))
  const levels: any[] = []
  const seededHandles = new Set(productSpecs.map((spec) => spec[2]))
  for (const product of refreshedProducts) {
    const seeded = seededHandles.has(product.handle)
    for (const variant of product.variants ?? []) {
      const itemId = variant.inventory_items?.[0]?.inventory_item_id
      if (!itemId || !seeded) continue
      const key = `${itemId}:${secondLocation.id}`
      if (knownLevelKeys.has(key)) continue
      knownLevelKeys.add(key)
      levels.push({ inventory_item_id: itemId, location_id: secondLocation.id, stocked_quantity: product.handle.includes("limited") ? 8 : 24 + (levels.length % 37), incoming_quantity: product.handle.includes("packable") ? 12 : 0 })
    }
  }
  if (levels.length) await createInventoryLevelsWorkflow(container).run({ input: { inventory_levels: levels } })
  logger.info(`Added ${levels.length} missing inventory levels at ${secondLocation.name}.`)

  // Curated price list with deterministic, lower EUR prices on a subset.
  const allProducts = (await query.graph({ entity: "product", fields: ["id", "handle", "variants.id"] })).data
  const catalogVariants = allProducts.filter((product: any) => seededHandles.has(product.handle))
  const existingLists = (await query.graph({ entity: "price_list", fields: ["id", "title"] })).data
  if (!existingLists.some((list: any) => list.title === "Autumn Studio Edit")) {
    const variantIds = catalogVariants.flatMap((product: any) => product.variants ?? []).map((variant: any) => variant.id)
    if (variantIds.length) {
      await createPriceListsWorkflow(container).run({ input: { price_lists_data: [{ title: "Autumn Studio Edit", description: "Seasonal EUR pricing for selected reference catalog items.", type: PriceListType.SALE, status: PriceListStatus.ACTIVE, starts_at: new Date(Date.now() - 86400000).toISOString(), ends_at: new Date("2035-12-31T23:59:59.000Z").toISOString(), prices: variantIds.map((variant_id: string, index: number) => ({ variant_id, currency_code: "eur", amount: 10 + (index % 9) * 4 })) }] } })
    }
  }

  // One campaign with distinct percent and fixed-amount promotions.
  const existingCampaigns = (await query.graph({ entity: "campaign", fields: ["id", "campaign_identifier"] })).data
  let campaign = existingCampaigns.find((row: any) => row.campaign_identifier === "reference-seasonal-edit")
  if (!campaign) {
    const { result } = await createCampaignsWorkflow(container).run({ input: { campaignsData: [{ name: "Seasonal Studio Edit", campaign_identifier: "reference-seasonal-edit", description: "Demonstration campaign for the curated seasonal assortment.", budget: { type: CampaignBudgetType.USAGE, limit: 500 }, starts_at: new Date(Date.now() - 86400000), ends_at: new Date("2035-12-31T23:59:59.000Z") }] } })
    campaign = result[0]
  }
  const existingPromotions = (await query.graph({ entity: "promotion", fields: ["id", "code"] })).data
  const promotionsData: any[] = []
  if (!existingPromotions.some((row: any) => row.code === "STUDIO15")) promotionsData.push({ code: "STUDIO15", type: PromotionType.STANDARD, status: PromotionStatus.ACTIVE, campaign_id: campaign.id, application_method: { type: ApplicationMethodType.PERCENTAGE, target_type: ApplicationMethodTargetType.ORDER, allocation: ApplicationMethodAllocation.ACROSS, value: 15 } })
  if (!existingPromotions.some((row: any) => row.code === "WELCOME10")) promotionsData.push({ code: "WELCOME10", type: PromotionType.STANDARD, status: PromotionStatus.ACTIVE, campaign_id: campaign.id, application_method: { type: ApplicationMethodType.FIXED, target_type: ApplicationMethodTargetType.ORDER, allocation: ApplicationMethodAllocation.ACROSS, value: 10, currency_code: "eur" } })
  if (!existingPromotions.some((row: any) => row.code === "ARCHIVE20")) promotionsData.push({ code: "ARCHIVE20", type: PromotionType.STANDARD, status: PromotionStatus.DRAFT, campaign_id: campaign.id, application_method: { type: ApplicationMethodType.PERCENTAGE, target_type: ApplicationMethodTargetType.ITEMS, allocation: ApplicationMethodAllocation.EACH, value: 20, max_quantity: 1 } })
  if (promotionsData.length) await createPromotionsWorkflow(container).run({ input: { promotionsData } })

  // Fill missing standard return reasons and add product-scoped tax examples.
  const existingReasons = (await query.graph({ entity: "return_reason", fields: ["id", "value"] })).data
  const reasonSpecs = [
    ["changed_mind", "Changed my mind", "The customer no longer needs the item."],
    ["too_large", "Fit was too large", "The item was larger than expected."],
    ["too_small", "Fit was too small", "The item was smaller than expected."],
    ["not_as_described", "Not as described", "The item did not match its listing."],
    ["arrived_damaged", "Arrived damaged", "The parcel or product arrived damaged."],
    ["wrong_item", "Wrong item received", "The parcel contained a different item."],
  ]
  const reasons = reasonSpecs.filter(([value]) => !existingReasons.some((row: any) => row.value === value)).map(([value, label, description]) => ({ value, label, description }))
  if (reasons.length) await createReturnReasonsWorkflow(container).run({ input: { data: reasons } })

  const taxRegions = (await query.graph({ entity: "tax_region", fields: ["id", "country_code"] })).data
  const taxRates = (await query.graph({ entity: "tax_rate", fields: ["id", "code", "tax_region_id"] })).data
  const existingRateKeys = new Set(taxRates.map((rate: any) => `${rate.tax_region_id}:${rate.code}`))
  const rateInputs = taxRegions.flatMap((region: any) => {
    const examples = region.country_code === "gb" ? [{ code: "DEMO_STANDARD", name: "Demonstration standard rate", rate: 20 }] : region.country_code === "de" ? [{ code: "DEMO_STANDARD", name: "Demonstration standard rate", rate: 19 }] : region.country_code === "fr" ? [{ code: "DEMO_STANDARD", name: "Demonstration standard rate", rate: 20 }] : []
    return examples.filter((item: any) => !existingRateKeys.has(`${region.id}:${item.code}`)).map((item: any) => ({ ...item, tax_region_id: region.id, is_default: false, is_combinable: false }))
  })
  if (rateInputs.length) await createTaxRatesWorkflow(container).run({ input: rateInputs })

  logger.info("Supplemental Medusa catalog, inventory, pricing, promotion, tax, and return-reason seed completed.")
}
