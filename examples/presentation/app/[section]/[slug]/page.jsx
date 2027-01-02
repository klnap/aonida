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
    {params.slug && <article lang="pl" style={{ maxWidth: '64ch', margin: '3rem auto', paddingInline: '1rem', fontSize: '1.125rem', lineHeight: 1.75 }}>
      <h2>Wzdłuż rzeki, od świtu do zmierzchu</h2>
      <p>O piątej rano na moście stoją trzy osoby. Wędkarz rozplątuje żyłkę, kobieta w czerwonej kurtce fotografuje mgłę, a ja szukam zejścia na ścieżkę nad wodą. Na mapie zaczyna się dokładnie pod naszymi stopami.</p>
      <p>Schody znajduję dopiero za ostatnim filarem. Na dole jest o kilka stopni chłodniej. W mokrym piasku widać ślady roweru i drobne odciski ptasich łap.</p>
      <h2>Poranek na przystani</h2>
      <p>Przy pierwszym pomoście ktoś ustawił drewniany stół. Na blacie leżą dwa kubki, termos i rozłożona mapa okolicy. Jeden z kajakarzy pokazuje mi ołówkiem, gdzie za zakrętem kończy się wygodna droga.</p>
      <p>Przez następne dwa kilometry idę po kamieniach. Rzeka skręca na wschód i nagle widzę całe miasto w porannym słońcu. Z tej strony nawet znajomy dworzec wygląda inaczej.</p>
      <h2>Za starym młynem</h2>
      <p>Na ścianie młyna zachowały się kreski z datami kolejnych powodzi. Najwyższa biegnie tuż pod parapetem pierwszego piętra. Muszę cofnąć się o kilka kroków, żeby odczytać wyryty obok niej rok.</p>
      <p>Ścieżka rozdziela się przy ogrodzeniu. Wybieram węższą odnogę i po chwili wychodzę na łąkę. W wysokiej trawie słychać derkacza. Próbuję go wypatrzyć, ale za każdym razem głos dobiega z innego miejsca.</p>
      <h2>Przeprawa w południe</h2>
      <p>Prom kursuje wtedy, kiedy ktoś czeka na brzegu. Przewoźnik zauważa mnie z daleka i zanim dochodzę do drewnianej rampy, łódź jest już w połowie drogi. Razem ze mną na drugi brzeg płyną dwa rowery i pies.</p>
      <p>Po drugiej stronie kupuję chleb i pomidory. Siadam na ławce pod wierzbą. Przez godzinę prom pokonuje rzekę jeszcze sześć razy, za każdym razem z inną załogą.</p>
      <h2>Krótki deszcz</h2>
      <p>Pierwsze krople spadają, gdy mijam ogródki działkowe. Pod daszkiem przystanku jest dość miejsca, żeby rozłożyć mapę. Do stacji zostało siedem kilometrów i jeden most, którego na starszym wydaniu mapy jeszcze nie ma.</p>
      <p>Po deszczu z asfaltu unosi się para. Na środku drogi leży gałąź obsypana żółtymi liśćmi. Przesuwam ją na pobocze, żeby przepuścić nadjeżdżający rower.</p>
      <h2>Ostatni zakręt</h2>
      <p>Wieczorem ścieżka wraca nad samą wodę. Z daleka słyszę pociąg, a chwilę później widzę jego odbicie pomiędzy trzcinami. Wagony przesuwają się po powierzchni rzeki, zanim znikną za nasypem.</p>
      <p>Na peronie odwracam mapę i zaznaczam ołówkiem miejsce, w którym skończyłem spacer. Po drugiej stronie kartki rzeka biegnie dalej. Wiem już, gdzie zacznę następnym razem.</p>
    </article>}
  </main>
}
export default withPresentation(Article)
