import { Prompt } from '@medusajs/ui'
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { PropsWithChildren } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

interface PromptCopy {
  readonly title: string
  readonly description: string
  readonly confirmText: string
  readonly cancelText: string
  readonly variant?: 'danger' | 'confirmation'
}

type PromptContent = (translate: TFunction<'dashboard'>, language: string) => PromptCopy
type Ask = (content: PromptContent) => Promise<boolean>

interface Request {
  readonly content: PromptContent
  readonly opener: HTMLElement | null
  readonly resolve: (accepted: boolean) => void
}

const PromptContext = createContext<Ask | undefined>(undefined)

export function useDashboardPrompt(): Ask {
  const ask = useContext(PromptContext)
  if (!ask) throw new Error('Dashboard prompt provider is missing.')
  return ask
}

export function DashboardPrompts({ children }: PropsWithChildren) {
  const pending = useRef<Request | undefined>(undefined)
  const [request, setRequest] = useState<Request>()
  const ask = useCallback<Ask>(content => {
    // Each confirmation belongs to one operation. Another request must not reuse its decision.
    if (pending.current) return Promise.resolve(false)
    return new Promise<boolean>(resolve => {
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const next = { content, opener, resolve }
      pending.current = next
      setRequest(next)
    })
  }, [])
  useEffect(() => () => {
    const current = pending.current
    pending.current = undefined
    current?.resolve(false)
  }, [])
  return <PromptContext.Provider value={ask}>
    {children}
    {request && <ActivePrompt request={request} finish={accepted => {
      if (pending.current !== request) return
      pending.current = undefined
      setRequest(undefined)
      request.resolve(accepted)
    }} />}
  </PromptContext.Provider>
}

function ActivePrompt({ request, finish }: { request: Request; finish: (accepted: boolean) => void }) {
  const { t, i18n } = useTranslation('dashboard')
  const copy = request.content(t, i18n.language)
  return <Prompt open onOpenChange={open => { if (!open) finish(false) }} {...(copy.variant ? { variant: copy.variant } : {})}>
    <Prompt.Content onCloseAutoFocus={event => {
      if (request.opener?.isConnected && !request.opener.matches(':disabled, [aria-disabled=true]')) {
        event.preventDefault()
        request.opener.focus({ preventScroll: true })
      }
    }} onEscapeKeyDown={event => {
      if (event.isComposing || event.keyCode === 229) event.preventDefault()
    }}>
      <Prompt.Header>
        <Prompt.Title>{copy.title}</Prompt.Title>
        <Prompt.Description>{copy.description}</Prompt.Description>
      </Prompt.Header>
      <Prompt.Footer>
        <Prompt.Cancel>{copy.cancelText}</Prompt.Cancel>
        <Prompt.Action onClick={() => finish(true)}>{copy.confirmText}</Prompt.Action>
      </Prompt.Footer>
    </Prompt.Content>
  </Prompt>
}
