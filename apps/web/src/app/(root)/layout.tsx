import type { ReactNode } from 'react'

// Only `/` lives here, and it always redirects. Localized pages have their own root layout.
export default function RootRedirectLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>
}
