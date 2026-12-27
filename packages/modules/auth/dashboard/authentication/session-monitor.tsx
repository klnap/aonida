import { useEffect, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { bootstrapKey, useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'

export function SessionMonitor({ children }: { children: ReactNode }) {
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const bootstrap = useBootstrap()
  const signedIn = Boolean(bootstrap.data && !bootstrap.error)
  useEffect(() => {
    if (!signedIn) return
    const endpoint = client.recoveryEndpoint.replace(/\/admin$/, '/auth/get-session')
    const controller = new AbortController()
    let lastActivity = -Infinity
    let sessionId = bootstrap.data?.sessionRow
    let checking = false
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: bootstrapKey }) }
    window.addEventListener('focus', refresh, { signal: controller.signal })
    const check = async (activity: boolean) => {
      if (checking) return
      checking = true
      try {
        const response = await fetch(endpoint, {
          cache: 'no-store', signal: controller.signal,
          headers: activity ? { 'x-aonida-activity': '1' } : {},
        })
        if (!response.ok) return
        const current = await response.json()
        if (controller.signal.aborted) return
        const id = current?.session?.id
        if (current === null || (sessionId !== undefined && id !== sessionId) ||
            (bootstrap.data?.workspaceIdentity && current?.user?.id && bootstrap.data.workspaceIdentity !== 'user:' + current.user.id)) {
          window.dispatchEvent(new Event('aonida-auth-required'))
        } else if (typeof id === 'string') sessionId = id
      } catch {
        // Loss of connectivity is not evidence of logout. Never replay a mutation.
      } finally { checking = false }
    }
    const activity = (event: Event) => {
      if (!event.isTrusted || document.visibilityState !== 'visible') return
      const now = performance.now()
      if (now - lastActivity < 10_000) return
      lastActivity = now
      void check(true)
    }
    for (const type of ['pointerdown', 'keydown', 'input', 'wheel']) {
      document.addEventListener(type, activity, { capture: true, passive: true, signal: controller.signal })
    }
    // Passive reads detect expiry in an open editor without extending it.
    const timer = window.setInterval(() => { void check(false) }, 60_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [client, signedIn, queryClient, bootstrap.data?.workspaceIdentity, bootstrap.data?.sessionRow])
  return <>{children}</>
}
