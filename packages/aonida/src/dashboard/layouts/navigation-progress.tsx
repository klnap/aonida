import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState } from 'react'
import type { PropsWithChildren } from 'react'
import { useTranslation } from 'react-i18next'
import { Skeleton } from '../components/ui/skeleton.js'

const PendingRoute = createContext<() => () => void>(() => () => {})

// Register only page boundaries. Local suspense, preloading and query refreshes stay silent.
export function PendingPage() {
  const register = useContext(PendingRoute)
  useLayoutEffect(register, [register])
  return <Skeleton className="h-72 w-full" />
}

export function NavigationFeedback({ navigating, children }: PropsWithChildren<{ navigating: boolean }>) {
  const [pages, setPages] = useState(0)
  const register = useCallback(() => {
    setPages(n => n + 1)
    return () => setPages(n => n - 1)
  }, [])
  return <PendingRoute.Provider value={register}>
    <NavigationProgress pending={navigating || pages > 0} />
    {children}
  </PendingRoute.Provider>
}

function NavigationProgress({ pending }: { pending: boolean }) {
  const { t } = useTranslation('dashboard')
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (pending === visible) return
    const handle = window.setTimeout(() => setVisible(pending), pending ? 200 : 180)
    return () => window.clearTimeout(handle)
  }, [pending, visible])
  if (!visible) return null
  return <div data-navigation-progress={pending ? 'loading' : 'complete'}
    role="progressbar" aria-label={t('editor.fields.loadingContent')}
    className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5 origin-left bg-ui-fg-interactive" />
}
