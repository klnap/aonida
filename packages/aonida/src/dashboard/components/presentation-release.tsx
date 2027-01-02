import { useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { FormProvider, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { PreviewText } from './presentation.js'
import { Button } from './ui/button.js'

type Member = { id: string; version: number; snapshot: { values: Record<string, unknown> } }

async function request(url: string, command?: object) {
  const response = await fetch(url, {
    credentials: 'same-origin', cache: 'no-store',
    ...(command && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command) }),
  })
  if (!response.ok) throw new Error('Release unavailable')
  return response.json() as Promise<{ member: Member | null; release: { version: number } }>
}

// Keep campaign changes outside the document form and its draft autosave queue.
export function PresentationRelease({ endpoint, release, model, documentId, locale, scope, refresh, children }: {
  endpoint: string; release: string; model: string; documentId: string; locale: string
  scope: 'document' | 'shared' | 'locale'; refresh: () => void; children: ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const form = useForm()
  const preview = useContext(PreviewText)
  const optimistic = useRef(new Set<string>())
  const member = useRef<Member | null>(null)
  const [status, setStatus] = useState<'loading' | 'missing' | 'ready' | 'error'>('loading')
  const url = endpoint + '/management/v1/content-releases/' + encodeURIComponent(release)
  const identity = { model, documentId, locale }
  function load(value: Member | null) {
    member.current = value
    if (value) form.reset(value.snapshot.values)
    setStatus(value ? 'ready' : 'missing')
  }
  useEffect(() => {
    let active = true
    if (!release) { setStatus('error'); return }
    void request(endpoint + '/presentation', { action: 'member', release, ...identity })
      .then(result => { if (active) load(result.member) })
      .catch(() => { if (active) setStatus('error') })
    return () => { active = false }
  }, [endpoint, release, model, documentId, locale])
  async function add() {
    setStatus('loading')
    try {
      const current = await request(url)
      const result = await request(url + '/campaign', {
        action: 'add', expectedVersion: current.release.version, model, documentId, scope,
        ...(locale && { locale }), from: { kind: 'draft' },
      })
      load(result.member)
      refresh()
    } catch { setStatus('error') }
  }
  useEffect(() => {
    if (status !== 'ready') return
    let chain = Promise.resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    let failed = false
    const dirty = new Set<string>()
    const save = () => {
      timer = undefined
      const patch = Object.fromEntries([...dirty].map(field => [field, structuredClone(form.getValues(field))]))
      dirty.clear()
      chain = chain.then(async () => {
        if (failed || !member.current) return
        const result = await request(url + '/campaign', {
          action: 'patch', memberId: member.current.id, expectedMemberVersion: member.current.version,
          patch,
        })
        if (!result.member) throw new Error('Missing checkpoint')
        member.current = result.member
        for (const field of Object.keys(patch)) {
          if (!optimistic.current.has(field) || form.getValues(field) !== patch[field]) continue
          const confirmed = result.member.snapshot.values[field]
          preview?.(field, typeof confirmed === 'string' ? confirmed : '', true)
          optimistic.current.delete(field)
        }
        refresh()
      }).catch(() => {
        failed = true
        for (const field of optimistic.current) {
          const confirmed = member.current?.snapshot.values[field]
          preview?.(field, typeof confirmed === 'string' ? confirmed : '', true)
        }
        setStatus('error')
      })
    }
    const subscription = form.watch((_, change) => {
      const field = change.name?.split('.')[0]
      if (!field) return
      dirty.add(field)
      clearTimeout(timer)
      timer = setTimeout(save, 500)
    })
    return () => {
      subscription.unsubscribe()
      if (timer) { clearTimeout(timer); save() }
    }
  }, [status, form, url])
  if (status === 'error') return <p role="alert">{t('developer.presentation.releaseError')}</p>
  if (status === 'missing') return <div className="flex items-center justify-between gap-2 py-2">
    {scope !== 'document' && <span>{scope === 'shared' ? t('common.status.shared') : locale}</span>}
    <Button type="button" onClick={() => void add()}>{t('developer.presentation.addMember')}</Button>
  </div>
  return status === 'ready' ? <FormProvider {...form}>
    <PreviewText.Provider value={(field, value) => {
      optimistic.current.add(field)
      preview?.(field, value)
    }}>{children}</PreviewText.Provider>
  </FormProvider> : null
}
