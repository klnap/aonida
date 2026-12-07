import type { createRuntime, JsonValue } from '@aonida/cms'

type Runtime = Awaited<ReturnType<typeof createRuntime>>

export async function seedMedia(runtime: Runtime): Promise<void> {
  const namePrefix = '010 Media sample'
  const upload = async (model: string, fixture: string, type: string, fields: Record<string, JsonValue> = {}) => {
    const name = `${namePrefix} · ${fixture}`
    const existing = await runtime.api.findOne({ model, where: { name: { eq: name } } })
    if (existing) return existing
    const file = Bun.file(new URL(`../fixtures/media/${fixture}`, import.meta.url))
    return (await runtime.media.upload({ model, filename: fixture, contentType: type, body: file.stream(), data: { name, ...fields } })).document
  }
  const image = await upload('assets', 'campaign.png', 'image/png', { alt: 'Abstract geometric landscape' })
  const video = await upload('assets', 'campaign.mp4', 'video/mp4', { poster: image.id })
  await upload('downloads', 'audio.wav', 'audio/wav')
  await upload('downloads', 'guide.pdf', 'application/pdf')

  for (const [slug, title, aspectRatio] of [
    ['studio-010-media-campaign', 'Media campaign', 16 / 9],
    ['studio-010-media-cover', 'Media cover', 1],
  ] as const) {
    const asset = { model: 'assets', assetId: image.id, framing: { aspectRatio } }
    let document = await runtime.api.findOne({ model: 'articles', locale: 'pl', where: { slug: { eq: slug } } })
    if (!document) {
      document = await runtime.api.create({ model: 'articles', locale: 'pl', data: {
        title, slug, illustration: asset,
        richContent: { type: 'doc', content: [
          { type: 'mediaImage', attrs: { usage: asset } },
          { type: 'mediaVideo', attrs: { usage: { model: 'assets', assetId: video.id, poster: asset } } },
        ] },
      } })
    }
    if (slug === 'studio-010-media-campaign' && document.status === 'draft') {
      await runtime.api.publish({ model: 'articles', id: document.id, locale: 'pl', expectedVersion: document.version! })
    }
  }
}
