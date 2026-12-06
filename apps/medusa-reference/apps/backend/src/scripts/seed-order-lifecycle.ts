import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  cancelOrderWorkflow,
  completeOrderWorkflow,
  createAndCompleteReturnOrderWorkflow,
  createOrderFulfillmentWorkflow,
  createOrderPaymentCollectionWorkflow,
  createOrderShipmentWorkflow,
  createReservationsWorkflow,
  createShippingOptionsWorkflow,
  markOrderFulfillmentAsDeliveredWorkflow,
  markPaymentCollectionAsPaid,
  refundPaymentWorkflow,
} from "@medusajs/medusa/core-flows"

export default async function seedOrderLifecycle({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data: [warehouse] } = await query.graph({
    entity: "stock_location", fields: ["id"], filters: { name: "European Warehouse" },
  })
  const { data: orders } = await query.graph({
    entity: "order",
    fields: ["id", "status", "metadata", "total", "items.id", "items.quantity",
      "items.variant.inventory_items.inventory_item_id", "shipping_methods.shipping_option_id",
      "fulfillments.id", "fulfillments.shipped_at", "fulfillments.delivered_at",
      "payment_collections.id", "payment_collections.payments.id", "payment_collections.payments.refunds.id"],
    filters: { metadata: { demo_seed: "tbd-medusa-reference" } },
  })
  if (!warehouse || !orders.length) throw new Error("Run the official and base order seeds first.")

  const { data: shippingOptions } = await query.graph({
    entity: "shipping_option", fields: ["id", "name", "service_zone_id", "shipping_profile_id"],
  })
  let returnOption = shippingOptions.find((option) => option.name === "Standard Returns")
  if (!returnOption) {
    const standard = shippingOptions.find((option) => option.name === "Standard Shipping")
    if (!standard) throw new Error("The starter shipping service zone is missing.")
    const { result } = await createShippingOptionsWorkflow(container).run({ input: [{
      name: "Standard Returns", price_type: "flat", provider_id: "manual_manual",
      service_zone_id: standard.service_zone_id, shipping_profile_id: standard.shipping_profile_id,
      type: { label: "Return", description: "Manual handling at the European Warehouse.", code: "demo-return" },
      prices: [{ currency_code: "eur", amount: 0 }, { currency_code: "usd", amount: 0 }],
      rules: [
        { attribute: "is_return", operator: "eq", value: "true" },
        { attribute: "enabled_in_store", operator: "eq", value: "false" },
      ],
    }] })
    returnOption = result[0]
  }

  for (const order of orders.sort((a, b) => String(a.metadata?.demo_order_key).localeCompare(String(b.metadata?.demo_order_key)))) {
    const number = Number(String(order.metadata?.demo_order_key).split("-").at(-1))
    if (number === 14) {
      if (order.status !== "canceled") await cancelOrderWorkflow(container).run({ input: { order_id: order.id } })
      continue
    }
    const items = (order.items ?? []).filter(Boolean)
    const reservableItems = items.filter((item) => item.variant?.inventory_items?.[0]?.inventory_item_id)
    if (order.status !== "completed" && !order.fulfillments?.length && number <= 10) {
      const itemIds = reservableItems.map((item) => item.id)
      if (itemIds.length) {
        const { data: reservations } = await query.graph({
          entity: "reservation_item", fields: ["line_item_id"], filters: { line_item_id: itemIds },
        })
        const reserved = new Set(reservations.map((item) => item.line_item_id))
        const unreservedItems = reservableItems.filter((item) => !reserved.has(item.id))
        if (unreservedItems.length) {
          await createReservationsWorkflow(container).run({ input: { reservations: unreservedItems.map((item) => ({
            inventory_item_id: item.variant!.inventory_items![0]!.inventory_item_id,
            location_id: warehouse.id, line_item_id: item.id, quantity: item.quantity,
          })) } })
        }
      }
    }
    let collection = order.payment_collections?.[0]
    if (number <= 12 && !collection) {
      const { result } = await createOrderPaymentCollectionWorkflow(container).run({
        input: { order_id: order.id, amount: Number(order.total) },
      })
      collection = result[0]
    }
    if (collection && number <= 10 && !collection.payments?.length) {
      await markPaymentCollectionAsPaid(container).run({
        input: { order_id: order.id, payment_collection_id: collection.id, provider_id: "pp_system_default" },
      })
    }
    if (number > 7 || order.status === "completed") continue

    let fulfillment = order.fulfillments?.[0]
    const lines = items.map((item) => ({ id: item.id, quantity: Number(item.quantity) }))
    if (!fulfillment) {
      const { result } = await createOrderFulfillmentWorkflow(container).run({ input: {
        order_id: order.id, location_id: warehouse.id,
        shipping_option_id: order.shipping_methods?.[0]?.shipping_option_id ?? undefined,
        items: lines, no_notification: true,
      } })
      fulfillment = result
    }
    if (number <= 5 && !fulfillment.shipped_at) {
      await createOrderShipmentWorkflow(container).run({ input: {
        order_id: order.id, fulfillment_id: fulfillment.id, items: lines, no_notification: true,
      } })
    }
    if (number <= 3 && !fulfillment.delivered_at) {
      await markOrderFulfillmentAsDeliveredWorkflow(container).run({
        input: { orderId: order.id, fulfillmentId: fulfillment.id },
      })
    }
    if (number === 2) {
      const { data: existingReturns } = await query.graph({ entity: "return", fields: ["id"], filters: { order_id: order.id } })
      if (!existingReturns.length) {
        await createAndCompleteReturnOrderWorkflow(container).run({
          input: { order_id: order.id, location_id: warehouse.id, return_shipping: { option_id: returnOption.id }, items: [{ id: lines[0].id, quantity: 1 }] },
        })
      }
    }
    if (number === 3 && collection) {
      const { data: [payment] } = await query.graph({
        entity: "payment", fields: ["id", "refunds.id"], filters: { payment_collection_id: collection.id },
      })
      if (payment && !payment.refunds?.length) await refundPaymentWorkflow(container).run({
        input: { payment_id: payment.id, amount: 5, note: "Demo goodwill credit for delayed delivery." },
      })
    }
    if (number <= 3) await completeOrderWorkflow(container).run({ input: { orderIds: [order.id] } })
  }
  logger.info("Seeded native order lifecycle examples using the system payment and manual fulfillment providers.")
}
