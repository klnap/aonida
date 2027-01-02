import { withPresentation } from '../presentation'
import { cacheTag } from 'next/cache'

async function Layout({ children, presentation }) {
  'use cache'
  cacheTag('layout')
  return <html lang={presentation.locale ?? 'en'}><body>
    <header>Layout {JSON.stringify(presentation.perspective)}</header>
    {children}
  </body></html>
}

export default withPresentation(Layout)
