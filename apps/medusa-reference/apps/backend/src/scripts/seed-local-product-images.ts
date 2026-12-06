import { access } from "node:fs/promises"
import path from "node:path"
import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"

const official = "https://medusa-public-images.s3.eu-west-1.amazonaws.com/"
const localUrl = (url: string) => url.startsWith(official) ? `/static/reference/${url.slice(official.length)}` : url

export default async function seedLocalProductImages({ container }: ExecArgs) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data: products } = await query.graph({
    entity: "product", fields: ["id", "thumbnail", "images.url"],
  })
  const updates = products.filter((p) => p.thumbnail?.startsWith(official) || p.images?.some((image) => image?.url?.startsWith(official)))
  const files = new Set(updates.flatMap((p) => [p.thumbnail, ...(p.images ?? []).map((image) => image?.url)]))
  for (const url of files) {
    if (url?.startsWith(official)) await access(path.join(process.cwd(), localUrl(url).slice(1)))
  }
  for (const product of updates) {
    const images = (product.images ?? []).flatMap((image) => image?.url ? [{ url: localUrl(image.url) }] : [])
    await updateProductsWorkflow(container).run({ input: {
      selector: { id: product.id },
      update: { images, thumbnail: product.thumbnail ? localUrl(product.thumbnail) : images[0]?.url },
    } })
  }
}
