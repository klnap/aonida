import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createInventoryLevelsWorkflow, createRegionsWorkflow,
  createSalesChannelsWorkflow, createShippingOptionsWorkflow, createTaxRegionsWorkflow,
  linkProductsToSalesChannelWorkflow, linkSalesChannelsToStockLocationWorkflow, updateInventoryLevelsWorkflow,
} from "@medusajs/medusa/core-flows"

export default async function seedReferenceOperations({ container }: ExecArgs) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const { data: locations } = await query.graph({
    entity: "stock_location", fields: ["id", "name", "sales_channels.id", "fulfillment_sets.id"],
  })
  const europe = locations.find((location) => location?.name === "European Warehouse")
  const america = locations.find((location) => location?.name === "North American Fulfillment Center")
  if (!europe || !america) throw new Error("Run the starter and supplementary catalog seeds first.")

  const { data: [americanRegion] } = await query.graph({ entity: "region", fields: ["id"], filters: { name: "North America" } })
  if (!americanRegion) {
    await createRegionsWorkflow(container).run({ input: { regions: [{
      name: "North America", currency_code: "usd", countries: ["us", "ca"], payment_providers: ["pp_system_default"],
    }] } })
  }
  const { data: taxRegions } = await query.graph({ entity: "tax_region", fields: ["country_code"] })
  const countries = ["us", "ca"].filter((country) => !taxRegions.some((region) => region.country_code === country))
  if (countries.length) await createTaxRegionsWorkflow(container).run({
    input: countries.map((country_code) => ({ country_code, provider_id: "tp_system" })),
  })

  const { data: [existingChannel] } = await query.graph({
    entity: "sales_channel", fields: ["id"], filters: { name: "North America Webshop" },
  })
  const channel = existingChannel ?? (await createSalesChannelsWorkflow(container).run({
    input: { salesChannelsData: [{ name: "North America Webshop", description: "US and Canadian online orders." }] },
  })).result[0]
  if (!america.sales_channels?.some((entry) => entry?.id === channel.id)) await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: america.id, add: [channel.id] },
  })

  const fulfillment = container.resolve(Modules.FULFILLMENT)
  const existingSets = await fulfillment.listFulfillmentSets({ name: "North American Warehouse delivery" }, { relations: ["service_zones"] })
  const set = existingSets[0] ?? await fulfillment.createFulfillmentSets({
    name: "North American Warehouse delivery", type: "shipping",
    service_zones: [{ name: "United States and Canada", geo_zones: [
      { type: "country", country_code: "us" }, { type: "country", country_code: "ca" },
    ] }],
  })
  if (!america.fulfillment_sets?.some((entry) => entry?.id === set.id)) await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: america.id },
    [Modules.FULFILLMENT]: { fulfillment_set_id: set.id },
  })
  const { data: [shipping] } = await query.graph({
    entity: "shipping_option", fields: ["id"], filters: { name: "North America Ground" },
  })
  if (!shipping) {
    const { data: [profile] } = await query.graph({ entity: "shipping_profile", fields: ["id"], filters: { type: "default" } })
    await createShippingOptionsWorkflow(container).run({ input: [{
      name: "North America Ground", price_type: "flat", provider_id: "manual_manual",
      service_zone_id: set.service_zones[0].id, shipping_profile_id: profile.id,
      type: { label: "Ground", description: "Manual ground delivery demonstration.", code: "demo-ground" },
      prices: [{ currency_code: "usd", amount: 12 }],
      rules: [
        { attribute: "is_return", operator: "eq", value: "false" },
        { attribute: "enabled_in_store", operator: "eq", value: "true" },
      ],
    }] })
  }

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "status", "sales_channels.id", "variants.inventory_items.inventory_item_id"],
  })
  const { data: levels } = await query.graph({ entity: "inventory_level", fields: ["id", "inventory_item_id", "location_id", "stocked_quantity"] })
  const levelKeys = new Set(levels.map((level) => `${level.inventory_item_id}/${level.location_id}`))
  const legacyStock = levels.filter((level) => Number(level.stocked_quantity) >= 1_000_000)
  if (legacyStock.length) await updateInventoryLevelsWorkflow(container).run({ input: {
    updates: legacyStock.map((level, index) => ({
      id: level.id, inventory_item_id: level.inventory_item_id, location_id: level.location_id,
      stocked_quantity: 30 + index % 20,
    })),
  } })
  const toCreate = []
  const officialDemo = products.filter((p) => p?.handle?.startsWith("demo-")).sort((a, b) => a.handle!.localeCompare(b.handle!))
  for (const [index, product] of officialDemo.entries()) {
    const location = index % 4 === 3 ? america : europe
    if (location.id === america.id && !product.sales_channels?.some((entry) => entry?.id === channel.id)) await linkProductsToSalesChannelWorkflow(container).run({
      input: { id: channel.id, add: [product.id] },
    })
    for (const [variantIndex, variant] of (product.variants ?? []).entries()) {
      const inventoryId = variant?.inventory_items?.[0]?.inventory_item_id
      const key = `${inventoryId}/${location.id}`
      if (!inventoryId || levelKeys.has(key)) continue
      toCreate.push({
        inventory_item_id: inventoryId, location_id: location.id,
        stocked_quantity: (index + variantIndex) % 8 === 0 ? 0 : 7 + (index * 5 + variantIndex * 3) % 48,
        incoming_quantity: variantIndex === 0 && index % 5 === 0 ? 16 : 0,
      })
      levelKeys.add(key)
    }
  }
  for (let offset = 0; offset < toCreate.length; offset += 100) {
    await createInventoryLevelsWorkflow(container).run({ input: { inventory_levels: toCreate.slice(offset, offset + 100) } })
  }
}
