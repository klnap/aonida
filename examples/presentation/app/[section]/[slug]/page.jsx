import { withPresentation } from '../../../presentation'
import { cacheTag } from 'next/cache'
import { draftMode } from 'next/headers'
import { encodeSource } from 'aonida/presentation-stega'
import { Suspense } from 'react'

let renders = 0

async function Slot() {
  'use cache'
  return <aside>{(await draftMode()).isEnabled ? 'draft slot' : 'published slot'}</aside>
}

async function Article({ params, presentation }) {
  'use cache'
  cacheTag('article:' + (params.slug ?? 'home'))
  const locale = presentation.locale ?? (params.section === 'artykuly' ? 'pl' : 'en')
  const stage = presentation.mode && presentation.perspective !== 'published' ? 'draft' : 'published'
  const response = await fetch('http://127.0.0.1:4144/fixture/article?' + new URLSearchParams({ locale, stage, document: presentation.documentId ?? '' }), {
    headers: { authorization: 'Bearer ' + process.env.MY_CUSTOM_SECRET }, redirect: 'error',
  })
  if (!response.ok) throw new Error('Article fixture unavailable')
  const { id, title } = await response.json()
  const source = { model: 'articles', documentId: id, field: 'title' }
  return <main>
    <h1>{presentation.mode === 'live' ? encodeSource(title, source) : title}</h1>
    <p>{JSON.stringify(presentation.perspective)} / {presentation.locale ?? 'en'}</p>
    {presentation.mode === 'live' && <a href="/artykuly/inny-artykul">Other document</a>}
    <output>{++renders}</output>
    <Suspense fallback={null}><Slot /></Suspense>
  </main>
}
export default withPresentation(Article)
