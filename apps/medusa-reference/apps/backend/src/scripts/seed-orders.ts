import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  ModuleRegistrationName,
} from "@medusajs/framework/utils"
import {
  createCustomerGroupsWorkflow,
  createCustomersWorkflow,
  createOrderWorkflow,
} from "@medusajs/medusa/core-flows"

/**
 * Supplemental, repeatable demo customers and orders for Medusa 2.23.1.
 * Run after the official DTC starter seed and the catalog/settings seed.
 * All people and addresses are fictional. This uses order/customer workflows
 * only; it deliberately does not create payments, shipments, refunds, or returns.
 */
const CUSTOMER_DATA = [
  ["Amelia", "Bennett", "amelia.bennett@example.test", "Copenhagen", "DK", "1050"],
  ["Jonas", "Lind", "jonas.lind@example.test", "Aarhus", "DK", "8000"],
  ["Sofia", "Weber", "sofia.weber@example.test", "Berlin", "DE", "10115"],
  ["Lukas", "Fischer", "lukas.fischer@example.test", "Hamburg", "DE", "20095"],
  ["Clara", "Dubois", "clara.dubois@example.test", "Paris", "FR", "75002"],
  ["Theo", "Martin", "theo.martin@example.test", "Lyon", "FR", "69002"],
  ["Elin", "Svensson", "elin.svensson@example.test", "Malmö", "SE", "211 20"],
  ["Maja", "Nielsen", "maja.nielsen@example.test", "Aarhus", "DK", "8000"],
  ["Noah", "Rossi", "noah.rossi@example.test", "Milan", "IT", "20121"],
  ["Ines", "Garcia", "ines.garcia@example.test", "Barcelona", "ES", "08002"],
] as const

const GROUPS = [
  { name: "Studio Circle", metadata: { demo_seed: "tbd-medusa-reference" } },
  { name: "Returning Customers", metadata: { demo_seed: "tbd-medusa-reference" } },
]

const ORDER_SCENARIOS = [
  { customer: 0, items: 1, ship: 0, note: "A first order with a single wardrobe staple." },
  { customer: 0, items: 2, ship: 1, note: "A returning customer selecting express delivery." },
  { customer: 1, items: 2, ship: 0, note: "Two coordinated essentials for everyday wear." },
  { customer: 2, items: 3, ship: 1, note: "A multi-item order for a Berlin customer." },
  { customer: 3, items: 1, ship: 0, note: "A repeat order with standard delivery." },
  { customer: 4, items: 2, ship: 1, note: "A Paris order with two different products." },
  { customer: 5, items: 1, ship: 0, note: "A compact order from Lyon." },
  { customer: 6, items: 2, ship: 0, note: "A Malmö customer ordering seasonal layers." },
  { customer: 7, items: 3, ship: 1, note: "A larger basket with express delivery." },
  { customer: 8, items: 1, ship: 0, note: "An order from Milan." },
  { customer: 9, items: 2, ship: 1, note: "A Barcelona customer order." },
  { customer: 2, items: 1, ship: 0, note: "A second order associated with the customer history." },
  { customer: 4, items: 3, ship: 0, note: "A later order with several apparel items." },
  { customer: 6, items: 1, ship: 1, note: "An express reorder." },
] as const

function address(customer: (typeof CUSTOMER_DATA)[number]) {
  const [first_name, last_name, , city, country_code, postal_code] = customer
  return {
    first_name,
    last_name,
    address_1: `${20 + CUSTOMER_DATA.indexOf(customer)} Example Street`,
    city,
    country_code: country_code.toLowerCase(),
    postal_code,
    phone: "+4500000000",
  }
}

export default async function seedCustomersAndOrders({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const customerService = container.resolve(ModuleRegistrationName.CUSTOMER)

  const existingCustomers = await customerService.listCustomers(
    { email: CUSTOMER_DATA.map((customer) => customer[2]) },
    { select: ["id", "email"] }
  )
  const knownEmails = new Set(existingCustomers.map((customer: { email: string }) => customer.email))
  const customersToCreate = CUSTOMER_DATA.filter((customer) => !knownEmails.has(customer[2]))
  if (customersToCreate.length) {
    await createCustomersWorkflow(container).run({
      input: {
        customersData: customersToCreate.map((customer) => ({
          first_name: customer[0],
          last_name: customer[1],
          email: customer[2],
          addresses: [
            {
              ...address(customer),
              is_default_shipping: true,
              is_default_billing: true,
            },
          ],
          metadata: { demo_seed: "tbd-medusa-reference" },
        })),
      },
    })
  }

  const customers = await customerService.listCustomers(
    { email: CUSTOMER_DATA.map((customer) => customer[2]) },
    { select: ["id", "email"] }
  )
  const customersByEmail = new Map(customers.map((customer: { id: string; email: string }) => [customer.email, customer]))

  const existingGroups = await customerService.listCustomerGroups(
    { name: GROUPS.map((group) => group.name) },
    { select: ["id", "name"] }
  )
  const groupNames = new Set(existingGroups.map((group: { name: string }) => group.name))
  const groupsToCreate = GROUPS.filter((group) => !groupNames.has(group.name))
  if (groupsToCreate.length) {
    await createCustomerGroupsWorkflow(container).run({ input: { customersData: groupsToCreate } })
  }
  const groups = await customerService.listCustomerGroups(
    { name: GROUPS.map((group) => group.name) },
    { select: ["id", "name"] }
  )
  const groupByName = new Map(groups.map((group: { id: string; name: string }) => [group.name, group]))

  // Group memberships are native customer-module operations. Avoid duplicate
  // links so repeated seed runs remain idempotent.
  const groupCustomers = await customerService.listCustomerGroupCustomers(
    { customer_id: customers.map((customer: { id: string }) => customer.id) },
    { select: ["customer_id", "customer_group_id"] }
  )
  const membershipKeys = new Set(groupCustomers.map((membership: { customer_id: string; customer_group_id: string }) => `${membership.customer_id}:${membership.customer_group_id}`))
  const memberships: Array<{ customer_id: string; customer_group_id: string }> = []
  customers.forEach((customer: { id: string; email: string }, index: number) => {
    const group = groupByName.get(index % 3 === 0 ? "Studio Circle" : "Returning Customers") as { id: string }
    const key = `${customer.id}:${group.id}`
    if (!membershipKeys.has(key)) memberships.push({ customer_id: customer.id, customer_group_id: group.id })
  })
  if (memberships.length) await customerService.addCustomerToGroup(memberships)

  const [{ data: regions }, { data: salesChannels }, { data: products }, { data: shippingOptions }] = await Promise.all([
    query.graph({ entity: "region", fields: ["id", "name", "currency_code", "countries.iso_2"] }),
    query.graph({ entity: "sales_channel", fields: ["id", "name"] }),
    query.graph({
      entity: "product",
      fields: ["id", "title", "handle", "thumbnail", "variants.id", "variants.title", "variants.sku", "variants.manage_inventory", "variants.price_set.prices.amount", "variants.price_set.prices.currency_code"],
      filters: { status: "published" },
    }),
    query.graph({ entity: "shipping_option", fields: ["id", "name", "prices.amount", "prices.currency_code"] }),
  ])

  const region = regions.find((item: any) => item.currency_code === "eur") ?? regions[0]
  const salesChannel = salesChannels.find((channel: any) => channel.name === "Default Sales Channel") ?? salesChannels[0]
  const options = shippingOptions.filter((option: any) => option.name && /standard|express/i.test(option.name))
  const standardShipping = options.find((option: any) => option.name === "Standard Shipping") ?? options[0]
  const expressShipping = options.find((option: any) => /express/i.test(option.name)) ?? standardShipping
  const starterHandleOrder = ["t-shirt", "sweatshirt", "sweatpants", "shorts"]
  const orderedProducts = [...products].sort((a: any, b: any) => {
    const ai = starterHandleOrder.indexOf(a.handle)
    const bi = starterHandleOrder.indexOf(b.handle)
    return (ai < 0 ? Number.MAX_SAFE_INTEGER : ai) - (bi < 0 ? Number.MAX_SAFE_INTEGER : bi)
  })
  const variants = orderedProducts.flatMap((product: any) => (product.variants ?? []).map((variant: any) => ({ ...variant, product })))
  const sellableVariants = variants.filter((variant: any) => variant.price_set?.prices?.some((price: any) => price.currency_code === region.currency_code))

  if (!region || !salesChannel || !standardShipping || sellableVariants.length < 3) {
    throw new Error("Supplemental orders require a seeded EUR region, sales channel, published priced products, and standard/express shipping options.")
  }

  const { data: existingOrders } = await query.graph({
    entity: "order",
    fields: ["id", "metadata"],
    filters: { metadata: { demo_seed: "tbd-medusa-reference" } },
  })
  const existingKeys = new Set(existingOrders.map((order: any) => order.metadata?.demo_order_key).filter(Boolean))

  for (let index = 0; index < ORDER_SCENARIOS.length; index += 1) {
    const scenario = ORDER_SCENARIOS[index]
    const key = `customer-order-${String(index + 1).padStart(2, "0")}`
    if (existingKeys.has(key)) continue

    const person = CUSTOMER_DATA[scenario.customer]
    const customer = customersByEmail.get(person[2]) as { id: string } | undefined
    if (!customer) throw new Error(`Seeded customer ${person[2]} could not be resolved.`)
    const selected = Array.from({ length: scenario.items }, (_, itemIndex) => sellableVariants[(index + itemIndex * 3) % sellableVariants.length])
    const currencyPrices = (variant: any) => variant.price_set.prices.find((price: any) => price.currency_code === region.currency_code)
    const selectedShipping = scenario.ship === 1 ? expressShipping : standardShipping
    const shippingPrice = selectedShipping.prices?.find((price: any) => price.currency_code === region.currency_code)?.amount ?? 8
    const customerAddress = address(person)

    const { result: order } = await createOrderWorkflow(container).run({
      input: {
        region_id: region.id,
        customer_id: customer.id,
        sales_channel_id: salesChannel.id,
        email: person[2],
        currency_code: region.currency_code,
        shipping_address: customerAddress,
        billing_address: customerAddress,
        items: selected.map((variant: any, itemIndex: number) => ({
          title: variant.product.title,
          product_title: variant.product.title,
          product_id: variant.product.id,
          product_handle: variant.product.handle,
          thumbnail: variant.product.thumbnail,
          variant_id: variant.id,
          quantity: itemIndex === 0 && index % 4 === 0 ? 2 : 1,
          unit_price: currencyPrices(variant).amount,
        })),
        shipping_methods: [
          {
            name: selectedShipping.name,
            amount: shippingPrice,
            shipping_option_id: selectedShipping.id,
          },
        ],
        metadata: {
          demo_seed: "tbd-medusa-reference",
          demo_order_key: key,
          scenario: scenario.note,
          payment_note: "Demonstration order; no external payment was initiated.",
        },
      },
    })
    logger.info(`Created demonstration order ${order.display_id ?? order.id} (${key}).`)
  }

  logger.info(`Demo customer/order seed complete: ${customers.length} fictional customers, ${GROUPS.length} customer groups, up to ${ORDER_SCENARIOS.length} orders.`)
}
