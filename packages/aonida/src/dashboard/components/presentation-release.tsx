import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { FormProvider, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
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
export function PresentationRelease({ endpoint, release, model, documentId, locale, scope, field, refresh, children }: {
  endpoint: string; release: string; model: string; documentId: string; locale: string
  scope: 'document' | 'shared' | 'locale'; field: string; refresh: () => void; children: ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const form = useForm()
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
    const save = () => {
      timer = undefined
      const value = structuredClone(form.getValues(field))
      chain = chain.then(async () => {
        if (failed || !member.current) return
        const result = await request(url + '/campaign', {
          action: 'patch', memberId: member.current.id, expectedMemberVersion: member.current.version,
          patch: { [field]: value },
        })
        if (!result.member) throw new Error('Missing checkpoint')
        member.current = result.member
        refresh()
      }).catch(() => { failed = true; setStatus('error') })
    }
    const subscription = form.watch((_, change) => {
      if (change.name !== field && !change.name?.startsWith(field + '.')) return
      clearTimeout(timer)
      timer = setTimeout(save, 500)
    })
    return () => {
      subscription.unsubscribe()
      if (timer) { clearTimeout(timer); save() }
    }
  }, [status, field, form, url])
  if (status === 'error') return <p role="alert">{t('developer.presentation.releaseError')}</p>
  if (status === 'missing') return <Button type="button" onClick={() => void add()}>{t('developer.presentation.addMember')}</Button>
  return status === 'ready' ? <FormProvider {...form}>{children}</FormProvider> : null
}
