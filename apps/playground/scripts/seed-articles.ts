import { createAppServices } from 'aonida/internal'
import { postgres } from 'aonida/database/postgres'
import { config } from '../config.js'
import { playgroundPostgres } from '../local-postgres.js'

const cities = ['Warszawa', 'Kraków', 'Poznań', 'Gdańsk', 'Wrocław', 'Łódź', 'Lublin', 'Katowice', 'Toruń', 'Sopot', 'Gdynia', 'Szczecin', 'Olsztyn', 'Rzeszów', 'Opole', 'Bydgoszcz', 'Zamość', 'Białystok', 'Kielce', 'Przemyśl', 'Kalisz']
const topics = [
  'Spacer po starym mieście', 'Najciekawsze muzea', 'Śniadanie w centrum', 'Trasy rowerowe',
  'Architektura XX wieku', 'Parki i ogrody', 'Weekend z dziećmi', 'Lokalne targowiska',
  'Księgarnie i antykwariaty', 'Historia jednej ulicy', 'Kawiarnie z widokiem', 'Miasto po zmroku',
  'Galerie sztuki', 'Szlakiem murali', 'Z aparatem o świcie', 'Przewodnik po dzielnicach',
  'Gdzie szukać ciszy', 'Kultura za darmo', 'Lokalne smaki', 'Szlakiem rzemiosła',
]
const runtime = await createAppServices({ ...config, database: postgres({ url: playgroundPostgres.databaseUrl, maxConnections: 2 }) })
try {
  let created = 0
  for (const city of cities) {
    created += await runtime.api.transaction(async api => {
      let count = 0
      for (const topic of topics) {
        const title = `${city} — ${topic}`
        const slug = title.toLowerCase().replaceAll('ł', 'l').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-')
        const externalId = 'playground-city-' + slug
        if (await api.findOne({ model: 'articles', locale: 'pl', where: { externalId: { eq: externalId } } })) continue
        await api.create({ model: 'articles', locale: 'pl', data: {
          title, slug, externalId, featured: topic === topics[0],
          excerpt: `Polska na weekend. ${city} w serii miejskich przewodników.`,
        } })
        count++
      }
      return count
    })
    console.log(city, created)
  }
} finally {
  await runtime.close()
}
