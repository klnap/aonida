import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, OrderStatus, PriceListStatus, PriceListType, PromotionActions } from "@medusajs/framework/utils"
import {
  addShippingMethodToCartWorkflow, completeCartWorkflow, createCartWorkflow,
  createOrderWorkflow, createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow, createPriceListsWorkflow, updateCartPromotionsWorkflow,
} from "@medusajs/medusa/core-flows"

export default async function seedReferenceCheckout({ container }: ExecArgs) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data: [warehouseShipping] } = await query.graph({
    entity: "shipping_option", fields: ["id"], filters: { name: "Standard Shipping" },
  })
  const { data: [sampleOrder] } = await query.graph({
    entity: "order",
    fields: ["id", "email", "region_id", "customer_id", "sales_channel_id", "currency_code",
      "shipping_address.first_name", "shipping_address.last_name", "shipping_address.address_1",
      "shipping_address.postal_code", "shipping_address.city", "shipping_address.country_code",
      "items.title", "items.variant_id", "items.unit_price"],
    filters: { metadata: { demo_order_key: "customer-order-01" } },
  })
  if (!warehouseShipping || !sampleOrder?.region_id) throw new Error("Run the order seed first.")
  const { data: orders } = await query.graph({ entity: "order", fields: ["metadata"] })
  const hasExample = (key: string) => orders.some((order) => order.metadata?.demo_order_key === key)
  const address = sampleOrder.shipping_address!
  const line = sampleOrder.items![0]!
  const { data: [tier] } = await query.graph({
    entity: "customer_group", fields: ["id"], filters: { name: "Studio Circle" },
  })
  const { data: existingTierPrices } = await query.graph({
    entity: "price_list", fields: ["id"], filters: { title: "Studio Circle Member Pricing" },
  })
  if (tier && !existingTierPrices.length) {
    await createPriceListsWorkflow(container).run({ input: { price_lists_data: [{
      title: "Studio Circle Member Pricing",
      description: "Member pricing for Studio Circle customers in the European region.",
      type: PriceListType.OVERRIDE, status: PriceListStatus.ACTIVE,
      rules: { "customer.groups.id": [tier.id] },
      prices: sampleOrder.items!.filter((item) => item?.variant_id).map((item) => ({
        variant_id: item!.variant_id!, currency_code: sampleOrder.currency_code,
        amount: Number((Number(item!.unit_price) * 0.85).toFixed(2)),
        rules: { region_id: sampleOrder.region_id! },
      })),
    }] } })
  }
  if (!hasExample("draft-wholesale-quote")) {
    await createOrderWorkflow(container).run({ input: {
      email: sampleOrder.email!, sales_channel_id: sampleOrder.sales_channel_id!,
      customer_id: sampleOrder.customer_id!, region_id: sampleOrder.region_id,
      currency_code: sampleOrder.currency_code, shipping_address: address, billing_address: address,
      items: [{ title: line.title, variant_id: line.variant_id!, quantity: 3, unit_price: line.unit_price }],
      status: OrderStatus.DRAFT, is_draft_order: true, no_notification: true,
      metadata: { demo_order_key: "draft-wholesale-quote", scenario: "Draft wholesale replenishment quote" },
    } })
  }

  if (!hasExample("promoted-checkout")) {
    const { result: cart } = await createCartWorkflow(container).run({ input: {
      email: sampleOrder.email!, customer_id: sampleOrder.customer_id!, region_id: sampleOrder.region_id,
      sales_channel_id: sampleOrder.sales_channel_id!, shipping_address: address, billing_address: address,
      items: [{ variant_id: line.variant_id!, quantity: 2 }],
      metadata: { demo_order_key: "promoted-checkout", scenario: "Studio promotion via manual checkout" },
    } })
    await addShippingMethodToCartWorkflow(container).run({
      input: { cart_id: cart.id, options: [{ id: warehouseShipping.id }] },
    })
    await updateCartPromotionsWorkflow(container).run({
      input: { cart_id: cart.id, promo_codes: ["STUDIO15"], action: PromotionActions.ADD },
    })
    const { result: collection } = await createPaymentCollectionForCartWorkflow(container).run({
      input: { cart_id: cart.id },
    })
    await createPaymentSessionsWorkflow(container).run({
      input: { payment_collection_id: collection.id, provider_id: "pp_system_default" },
    })
    await completeCartWorkflow(container).run({ input: { id: cart.id } })
  }
}
