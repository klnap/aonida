import type { AppServices } from 'aonida/internal'

const illustrations = [
  ['architecture-lines', 'Architecture in lines'],
  ['blue-hour', 'Blue hour'],
  ['ceramic-study', 'Ceramic study'],
  ['city-morning', 'City morning'],
  ['coastal-weather', 'Coastal weather'],
  ['community-table', 'Community table'],
  ['desert-shapes', 'Desert shapes'],
  ['evening-train', 'Evening train'],
  ['field-journal', 'Field journal'],
  ['garden-light', 'Garden light'],
  ['glass-and-shadow', 'Glass and shadow'],
  ['market-colors', 'Market colors'],
  ['mountain-path', 'Mountain path'],
  ['open-studio', 'Open studio'],
  ['paper-archive', 'Paper archive'],
  ['poster-process', 'Poster process'],
  ['print-workshop', 'Print workshop'],
  ['quiet-library', 'Quiet library'],
  ['reading-room', 'Reading room'],
  ['river-crossing', 'River crossing'],
  ['seed-library', 'Seed library'],
  ['studio-notes', 'Studio notes'],
  ['urban-gardens', 'Urban gardens'],
  ['winter-coast', 'Winter coast'],
  ['woodland-map', 'Woodland map'],
] as const

export async function seedMedia(runtime: AppServices): Promise<readonly { model: string; id: string }[]> {
  const fixtures = illustrations.map(([key, title]) => {
    const filename = key + '.png'
    return { filename, title, file: Bun.file(new URL('../fixtures/media/editorial/' + filename, import.meta.url)) }
  })
  for (const { file, filename } of fixtures) {
    if (!await file.exists()) throw new Error('Missing local editorial fixture: ' + filename)
  }

  const model = 'assets'
  const result: { model: string; id: string }[] = []
  for (const { filename, title, file } of fixtures) {
    const name = 'Playground editorial · ' + title
    const existing = await runtime.api.findOne({ model, where: { name: { eq: name } } })
    if (existing) {
      const metadata = await runtime.media.stat({ model, id: existing.id })
      if (!metadata || metadata.filename !== filename || metadata.kind !== 'image') {
        throw new Error('An existing record occupies the editorial media name: ' + name)
      }
      result.push({ model, id: existing.id })
      continue
    }
    const { document } = await runtime.media.upload({
      model, filename, contentType: 'image/png', kind: 'image', body: file.stream(),
      data: { name, alt: 'Abstract illustration: ' + title },
    })
    result.push({ model, id: document.id })
  }
  return result
}
