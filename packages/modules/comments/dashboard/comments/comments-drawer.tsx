import { FieldError, IconButton, Icon, Avatar, Button, RadioGroup, DropdownMenu, Select, Tooltip, Text, Skeleton, Drawer, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, InputGroup, InputGroupAddon, InputGroupTextarea } from 'aonida/ui'
import { InlineError } from 'aonida/dashboard/components/dashboard-states.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { FormEvent, KeyboardEvent, RefObject } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { useInfiniteQuery, useQueryClient, useQuery } from '@tanstack/react-query'
import { icons } from 'aonida/dashboard/components/icons.js'
import { Radio } from '@base-ui/react/radio'
import { commentAnchorKey } from '@aonida/modules/browser'
import type { CommentAnchor, CommentEntry, CommentIdentity, CommentPart, CommentScope, CommentStatus, CommentThreadView } from '@aonida/modules/browser'
import type { CommentMutation, DashboardClient } from 'aonida/dashboard/api/client.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { message, messageText } from 'aonida/dashboard/i18n/errors.js'
import type { DashboardBootstrap, DashboardField } from 'aonida/contracts/dashboard'
import { localeName } from 'aonida/dashboard/components/locale-label.js'
import { humanize } from 'aonida/dashboard/components/dashboard-format.js'

type MessageLink = { threadId: string; commentId: string; anchor?: CommentAnchor }
export type VisibleCommentSelection = {
  readonly threadId: string
  readonly anchor: Exclude<CommentAnchor, { scope: 'document' }>
}
export interface CommentTarget { anchor: CommentAnchor; label?: string; message?: MessageLink }
export function parseCommentLink(hash: string): MessageLink | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const match = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(params.get('comment') ?? '')
  if (!match?.[1] || !match[2]) return undefined
  const rawAnchor = params.get('anchor')
  if (!rawAnchor) return { threadId: match[1], commentId: match[2] }
  try {
    const anchor: unknown = JSON.parse(rawAnchor)
    if (!isCommentAnchor(anchor)) return undefined
    return { threadId: match[1], commentId: match[2], anchor }
  } catch { return undefined }
}
function isCommentAnchor(value: unknown): value is CommentAnchor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (item.scope === 'document') return Object.keys(item).length === 1
  if ((item.scope !== 'shared' && item.scope !== 'localized') || !Array.isArray(item.path) || !item.path.length || item.path.length > 32 ||
      !item.path.every(part => typeof part === 'string' && part.length > 0 && part.length <= 160)) return false
  return item.scope === 'shared' ? Object.keys(item).every(key => key === 'scope' || key === 'path')
    : Object.keys(item).every(key => key === 'scope' || key === 'path' || key === 'locale') && typeof item.locale === 'string'
}
export const documentCommentTarget: CommentTarget = { anchor: { scope: 'document' } }
type InlineTarget = { kind: 'reply' | 'edit'; thread: CommentThreadView; entry: CommentEntry }
type Identity = { client: DashboardClient; model: string; documentId: string; stage: 'draft' | 'published'; locale?: string | undefined }
const unauthorized = (error: unknown) => error instanceof DashboardRequestError && (error.status === 401 || error.status === 403)
const inaccessible = (error: unknown) => unauthorized(error) || error instanceof DashboardRequestError && error.status === 404
const commentExcerpt = (entry: CommentEntry) => {
  const text = entry.content.map(textOf).join('').trim().replace(/\s+/g, ' ')
  return text.length > 160 ? `${text.slice(0, 159)}…` : text
}

export function commentQueryKey({ model, documentId, stage }: Omit<Identity, 'client'>) {
  return ['dashboard', 'comments', model, documentId, stage] as const
}

export function CommentsDrawer({ client, model, documentId, stage, locale, context, metadata, fields, onContextChange, opener, allowWrite = true, onRevealField, canRevealField, linkBase, onVisibleSelections }: Identity & {
  context: CommentTarget | null
  fields: readonly DashboardField[]
  metadata?: DashboardBootstrap['localeMetadata']
  onContextChange(target: CommentTarget | null): void
  opener: RefObject<HTMLElement | null>
  allowWrite?: boolean
  onRevealField?: ((anchor: Exclude<CommentAnchor, { scope: 'document' }>) => void) | undefined
  canRevealField?: ((anchor: Exclude<CommentAnchor, { scope: 'document' }>) => boolean) | undefined
  linkBase?: (() => URL) | undefined
  onVisibleSelections?: ((selections: readonly VisibleCommentSelection[]) => void) | undefined
}) {
  const { t } = useTranslation('dashboard')
  const identity = { client, model, documentId, stage, locale }
  const key = commentQueryKey(identity)
  const prompt = useDashboardPrompt()
  const queryClient = useQueryClient()
  const [scope, setScope] = useState<CommentScope>('all')
  const [status, setStatus] = useState<CommentStatus>('open')
  const [target, setTarget] = useState<InlineTarget | null>(null)
  const [content, setContent] = useState<readonly CommentPart[]>([])
  const [error, setError] = useState<unknown>()
  const [actionError, setActionError] = useState<unknown>()
  const [jump, setJump] = useState<MessageLink>()
  const [feedback, setFeedback] = useState<'posted' | 'saved' | 'resolved' | 'reopened' | 'linkCopied' | 'linkFailed'>()
  const [pending, setPending] = useState<CommentMutation['action']>()
  const inFlight = useRef(false)
  const confirming = useRef(false)
  const inlineOpener = useRef<HTMLElement | null>(null)
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const dismissMentions = useRef<(() => void) | null>(null)
  const statusTrigger = useRef<HTMLElement>(null)
  const anchor = context?.anchor
  const fieldContext = anchor !== undefined && anchor.scope !== 'document'
  const queryAnchor = fieldContext ? anchor : undefined
  const anchorKey = anchor ? commentAnchorKey(anchor) : null
  const query = useInfiniteQuery({
    queryKey: [...key, 'threads', locale, anchorKey, scope, status],
    enabled: Boolean(context), initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => client.commentThreads(model, documentId, { stage, ...(locale ? { locale } : {}), scope, status, anchor: queryAnchor, offset: pageParam }, signal),
    getNextPageParam: page => page.next ?? undefined,
    getPreviousPageParam: (_page, _pages, offset) => offset > 0 ? Math.max(0, offset - 20) : undefined,
    maxPages: 5,
  })
  useEffect(() => {
    setJump(context?.message)
    setTarget(null)
    setContent([])
    setError(undefined)
    setFeedback(undefined)
  }, [context])
  const requestedMessage = jump
  const threads = inaccessible(query.error) ? [] : query.data?.pages.flatMap(page => page.items) ?? []
  const visibleSelections = useMemo((): VisibleCommentSelection[] => {
    if (!context || !fieldContext || query.isError || query.isPlaceholderData) return []
    return (query.data?.pages ?? []).flatMap(page => page.items.flatMap(thread => {
      const anchor = thread.anchor
      return anchor.scope !== 'document' && anchor.selection
        ? [{ threadId: thread.id, anchor }] : []
    }))
  }, [context, fieldContext, query.data, query.isError, query.isPlaceholderData])
  useEffect(() => { onVisibleSelections?.(visibleSelections) }, [onVisibleSelections, visibleSelections])
  const activeThreadId = target?.thread.id ?? requestedMessage?.threadId
  const activeThread = threads.find(thread => thread.id === activeThreadId)
  const detail = useQuery({
    queryKey: [...key, 'thread', activeThreadId, locale],
    enabled: Boolean(context && activeThreadId && !activeThread && !inaccessible(query.error)),
    queryFn: ({ signal }) => client.commentThread(model, documentId, stage, activeThreadId!, signal, locale),
  })
  const access = query.data?.pages[0]?.access
  const actorId = access?.actorId ?? ''
  const writable = allowWrite && stage === 'draft' && !inaccessible(query.error) &&
    access?.writable === true
  const currentTarget = target && (threads.find(thread => thread.id === target.thread.id) ??
    (detail.data && detail.data.thread.id === target.thread.id && !detail.isError ? detail.data.thread : undefined))
  const targetAvailable = !target || Boolean(currentTarget) && !inaccessible(error)
  const targetWritable = !target || Boolean(currentTarget && currentTarget.writable !== false &&
    (target.kind !== 'reply' || !currentTarget.resolvedAt))
  const canWrite = writable && targetWritable && targetAvailable
  const defaultScope = scope === 'all'
  const draftHasText = content.some(part => part.type === 'mention' || part.text.trim())
  const dirty = target?.kind === 'edit' ? JSON.stringify(content) !== JSON.stringify(target.entry.content) : draftHasText
  const mayDiscard = async () => {
    if (inFlight.current || confirming.current) return false
    if (!dirty) return true
    confirming.current = true
    try {
      return await prompt(t => ({
        title: target?.kind === 'edit' ? t('comments.composer.discardChangesTitle') : t('comments.composer.discardDraftTitle'),
        description: t('comments.composer.unsentChanges'),
        confirmText: t('comments.composer.discard'), confirmIcon: icons.action.discard, cancelText: t('comments.composer.keepWriting'), variant: 'danger',
      }))
    } finally { confirming.current = false }
  }
  useBlocker({
    shouldBlockFn: async () => Boolean(context) && !await mayDiscard(),
    enableBeforeUnload: () => Boolean(context && (dirty || inFlight.current)),
  })

  const reset = () => {
    dismissMentions.current = null
    setTarget(null)
    setContent([])
    setError(undefined)
  }

  const changeContext = async (next: CommentTarget | null) => {
    if (!await mayDiscard()) return
    reset()
    setActionError(undefined)
    setFeedback(undefined)
    setJump(undefined)
    inlineOpener.current = null
    setScope('all')
    if (!next) setStatus('open')
    onContextChange(next)
    if (next) requestAnimationFrame(() => statusTrigger.current?.focus({ preventScroll: true }))
  }

  const changeFilter = (apply: () => void) => {
    if (inFlight.current) return
    setActionError(undefined)
    apply()
  }

  const compose = async (next: InlineTarget, trigger: HTMLElement) => {
    if (!writable || next.thread.writable === false || (next.kind === 'reply' && next.thread.resolvedAt)) return
    const retarget = next.kind === 'reply' && target?.kind === 'reply' && target.thread.id === next.thread.id
    if (!retarget && !await mayDiscard()) return
    inlineOpener.current = trigger
    setJump(undefined)
    dismissMentions.current = null
    setTarget(next)
    setFeedback(undefined)
    if (!retarget) setContent(next.kind === 'edit' ? next.entry.content : [])
    setError(undefined)
    requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }))
  }

  const finishComposer = () => {
    const trigger = inlineOpener.current
    inlineOpener.current = null
    reset()
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      else statusTrigger.current?.focus({ preventScroll: true })
    })
  }
  const cancelInline = async () => { if (await mayDiscard()) finishComposer() }

  const revealField = async (field: Exclude<CommentAnchor, { scope: 'document' }>) => {
    if (!await mayDiscard()) return
    reset()
    setJump(undefined)
    inlineOpener.current = null
    opener.current = null
    onContextChange(null)
    // Let Drawer return focus before revealing the field in the originating form.
    requestAnimationFrame(() => requestAnimationFrame(() => onRevealField?.(field)))
  }
  const copyLink = async (message: MessageLink) => {
    if (!linkBase) return
    try {
      const url = linkBase()
      const link = new URLSearchParams({ comment: `${message.threadId}:${message.commentId}` })
      if (message.anchor && message.anchor.scope !== 'document') link.set('anchor', JSON.stringify(message.anchor))
      url.hash = link.toString()
      await navigator.clipboard.writeText(url.href)
      setFeedback('linkCopied')
    } catch { setFeedback('linkFailed') }
  }
  const deleteComment = async (thread: CommentThreadView, entry: CommentEntry, trigger: HTMLElement) => {
    if (entry.author.id !== actorId || !writable) return
    const confirmed = await prompt(t => ({
      title: t('comments.composer.deleteTitle'),
      description: t(entry.id === thread.root.id ? 'comments.composer.deleteThreadDescription' : 'comments.composer.deleteReplyDescription'),
      confirmText: t('common.actions.delete'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel'), variant: 'danger',
    }))
    if (!confirmed) { if (trigger.isConnected) trigger.focus({ preventScroll: true }); return }
    void mutate({ action: 'delete', threadId: thread.id, commentId: entry.id, version: entry.version }, () => {
      if (target?.entry.id === entry.id) finishComposer()
      if (entry.id === thread.root.id && requestedMessage?.threadId === thread.id) setJump(undefined)
      setFeedback('saved')
    })
  }

  const mutate = async (mutation: CommentMutation, after?: (result: { threadId?: string; commentId?: string }) => void) => {
    if (inFlight.current || !writable) return
    inFlight.current = true
    const threadAction = mutation.action === 'resolve' || mutation.action === 'reopen'
    const report = threadAction ? setActionError : setError
    setPending(mutation.action)
    report(undefined)
    setFeedback(undefined)
    try {
      const result = await client.changeComment(model, documentId, stage, mutation, locale)
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'comments', model, documentId] })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'notifications'] })
      after?.(result)
    } catch (error) {
      report(error)
      if (typeof error === 'object' && error && 'status' in error && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: key })
      }
    } finally { inFlight.current = false; setPending(undefined) }
  }
  const submit = () => {
    if (!canWrite || !dirty || !draftHasText || !anchor || content.length > 101 ||
      content.map(textOf).join('').length > 4000 || content.some(part => part.type === 'text' && part.text.includes('\0'))) return
    const posted = ({ threadId, commentId }: { threadId?: string; commentId?: string }) => {
      reset()
      inlineOpener.current = null
      setFeedback('posted')
      if (threadId && commentId) setJump({ threadId, commentId })
    }
    if (!target) void mutate({ action: 'create', anchor, content }, posted)
    else if (target.kind === 'reply') void mutate({
      action: 'reply', threadId: target.thread.id, replyToCommentId: target.entry.id, content,
    }, posted)
    else void mutate({
      action: 'edit', threadId: target.thread.id, commentId: target.entry.id, version: target.entry.version, content,
    }, () => { setFeedback('saved'); finishComposer() })
  }

  // A directly linked discussion or the active composer can be outside the filtered list.
  const visibleThreads = !activeThread && !inaccessible(query.error) && !detail.isError && detail.data && detail.data.thread.id === activeThreadId
    ? [detail.data.thread, ...threads] : threads
  const hasNoComments = !threads.length && defaultScope && status === 'all'

  return <Drawer open={context !== null} onOpenChange={open => { if (!open) void changeContext(null) }}>
    <Drawer.Content onCloseAutoFocus={event => {
      if (opener.current?.isConnected) { event.preventDefault(); opener.current.focus({ preventScroll: true }) }
    }} onEscapeKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return }
      if (dismissMentions.current) { event.preventDefault(); dismissMentions.current(); return }
      if (target) { event.preventDefault(); void cancelInline() }
    }}>
      <Drawer.Header className="border-b-0 px-4 sm:px-6">
        <Drawer.Title>{t('comments.title')}</Drawer.Title>
        <Drawer.Description>{t('comments.documentAndFields')}</Drawer.Description>
      </Drawer.Header>
      <div className="shrink-0 border-b border-ui-border-base bg-ui-bg-base px-4 pb-3 sm:px-6">
        {fieldContext && context && <div className="mb-2 flex min-w-0 items-center gap-2 text-xs text-ui-fg-subtle">
          <Icon icon={icons.editor.tag} size={14} />
          <span className="wrap-anywhere">{targetLabel(context, metadata, t, fields)}</span>
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <RadioGroup aria-orientation="horizontal" value={status} disabled={pending !== undefined} onValueChange={value => {
            if (value === 'open' || value === 'resolved' || value === 'all') changeFilter(() => setStatus(value))
          }} aria-label={t('comments.threads.threadStatusLabel')}
            className="inline-flex w-fit max-w-full flex-wrap gap-0.5 rounded-md bg-ui-button-neutral-hover p-0.5">
            {([
              ['open', 'comments.threads.open'],
              ['resolved', 'comments.threads.resolvedStatus'],
              ['all', 'comments.threads.allStatuses'],
            ] as const).map(([value, name]) => <Radio.Root key={value} value={value}
              ref={status === value ? statusTrigger : undefined}
              className="inline-flex min-h-7 cursor-pointer items-center justify-center rounded-sm px-2.5 text-xs text-ui-fg-subtle outline-none hover:text-ui-fg-base focus-visible:ring-2 focus-visible:ring-ui-border-interactive data-checked:bg-ui-button-neutral-pressed data-checked:text-ui-fg-base data-disabled:text-ui-fg-disabled">
              {t(name)}
            </Radio.Root>)}
          </RadioGroup>
          {fieldContext
            ? <Button type="button" size="sm" variant="ghost" disabled={pending !== undefined} onClick={() => void changeContext(documentCommentTarget)}>{t('comments.showAll')}</Button>
            : <Select size="small" value={scope} disabled={pending !== undefined} onValueChange={value => {
              if (value === 'all' || value === 'document' || value === 'fields') changeFilter(() => setScope(value))
            }}>
              <Select.Trigger aria-label={t('comments.scopeLabel')} className="w-auto max-w-full"><Select.Value>
                {t(scope === 'all' ? 'comments.allScopes' : scope === 'document' ? 'comments.documentScope' : 'comments.fieldsScope')}
              </Select.Value></Select.Trigger>
              <Select.Content><Select.Item value="all" textValue={t('comments.allScopes')}>{t('comments.allScopes')}</Select.Item><Select.Item value="document" textValue={t('comments.documentScope')}>{t('comments.documentScope')}</Select.Item><Select.Item value="fields" textValue={t('comments.fieldsScope')}>{t('comments.fieldsScope')}</Select.Item></Select.Content>
            </Select>}
        </div>
        {query.data && <span role="status" className="sr-only">
          {query.hasNextPage || query.hasPreviousPage ? t('comments.threads.loadedThreadCount', { count: threads.length }) : t('comments.threads.threadCount', { count: threads.length })}
        </span>}
      </div>
      <Drawer.Body className="min-w-0 px-4 py-0 sm:px-6">
        {query.isError && <InlineError error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} />}
        {requestedMessage && !activeThread && detail.isPending && !query.isError && <Text role="status" size="small" className="mt-4 text-ui-fg-subtle">{t('comments.loading')}</Text>}
        {detail.isError && !activeThread && (inaccessible(detail.error)
          ? <Text size="small" role="status" className="mt-4 text-ui-fg-subtle">{t('comments.threads.messageUnavailable')}</Text>
          : <InlineError error={detail.error} retrying={detail.isFetching} retry={() => void detail.refetch()} />)}
        {actionError !== undefined && <InlineError error={actionError} />}
        {query.isPending && <div role="status" className="flex gap-3 py-5">
          <span className="sr-only">{t('comments.loading')}</span>
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <div className="grid flex-1 gap-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-12 w-full" /></div>
        </div>}
        {query.isSuccess && !visibleThreads.length && !requestedMessage && <Empty className="gap-3 border-0 px-2 py-10">
          <EmptyHeader className="gap-2">
            <EmptyMedia variant="icon" className="mb-0 size-8 bg-transparent text-ui-fg-subtle">
              <Icon icon={icons.content.comments} />
            </EmptyMedia>
            <EmptyTitle className="text-sm tracking-normal">
              {hasNoComments ? (fieldContext ? t('comments.noFieldComments') : t('comments.noComments'))
                : status === 'open' && defaultScope ? t('comments.threads.noOpenThreads') : t('comments.threads.noMatchingComments')}
            </EmptyTitle>
            {hasNoComments && !fieldContext && writable && <EmptyDescription className="text-xs">{t('comments.startDiscussion')}</EmptyDescription>}
          </EmptyHeader>
        </Empty>}
        {query.hasPreviousPage && <Button type="button" size="sm" variant="ghost" className="mt-2"
          loading={query.isFetchingPreviousPage} onClick={() => void query.fetchPreviousPage()}><Icon icon={icons.control.up} />{t('comments.threads.loadNewerThreads')}</Button>}
        <div className="divide-y divide-ui-border-base/70">
          {visibleThreads.map(thread => <CommentDiscussion key={thread.id}
            identity={identity} thread={thread} actorId={actorId} writable={writable && thread.writable !== false} busy={pending !== undefined}
            metadata={metadata} fields={fields} target={target?.thread.id === thread.id ? target : undefined}
            destination={requestedMessage?.threadId === thread.id ? requestedMessage : undefined}
            onCompose={compose}
            onRevealField={onRevealField && thread.anchor.scope !== 'document' && canRevealField?.(thread.anchor) !== false
              ? field => void revealField(field) : undefined}
            onCopyLink={linkBase ? commentId => void copyLink({ threadId: thread.id, commentId, anchor: thread.anchor }) : undefined}
            onDelete={writable ? (entry, trigger) => void deleteComment(thread, entry, trigger) : undefined}
            onResolve={() => void mutate({ action: thread.resolvedAt ? 'reopen' : 'resolve', version: thread.version, threadId: thread.id },
              () => {
                setFeedback(thread.resolvedAt ? 'reopened' : 'resolved')
                if (status !== 'all') {
                  if (requestedMessage?.threadId === thread.id) setJump(undefined)
                  requestAnimationFrame(() => statusTrigger.current?.focus({ preventScroll: true }))
                }
              })} />)}
        </div>
        {query.hasNextPage && <Button type="button" size="sm" variant="ghost" className="mb-3" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}><Icon icon={icons.control.down} />{t('comments.threads.loadMoreThreads')}</Button>}
        {!writable && !query.isPending && <Text size="xsmall" className="py-3 text-ui-fg-subtle">
          {t(stage === 'draft' && allowWrite && !access ? 'comments.writeAccessUnavailable' : 'comments.readOnly')}
        </Text>}
      </Drawer.Body>
      <span role="status" className="sr-only">{feedback && feedback !== 'linkFailed' && t(`comments.feedback.${feedback}`)}</span>
      {(writable || target || feedback === 'linkFailed') && anchor && <Drawer.Footer className="grid justify-normal overflow-visible px-4 py-2.5 sm:px-6">
        {feedback === 'linkFailed' && <InlineError error={message('comments.feedback.linkFailed')} />}
        {(writable || target) && <CommentComposer
          key={target?.kind === 'edit' ? target.entry.id : target?.thread.id ?? commentAnchorKey(anchor)}
          identity={identity} anchor={target?.thread.anchor ?? anchor} mode={target?.kind ?? 'new'}
          value={content} onChange={setContent} canSubmit={canWrite && dirty && draftHasText}
          error={error} busy={pending !== undefined} saving={pending === (target?.kind ?? 'create')}
          onSubmit={submit} onCancel={target ? cancelInline : undefined} inputRef={composerInput} dismissMentions={dismissMentions}
          context={target && targetAvailable ? target : undefined}
          creationLabel={!target && !fieldContext && scope === 'fields' ? t('comments.documentScope') : undefined}
          writable={canWrite} />}
      </Drawer.Footer>}
    </Drawer.Content>
  </Drawer>
}

function targetLabel(target: CommentTarget, metadata: DashboardBootstrap['localeMetadata'], t: TFunction<'dashboard'>, fields?: readonly DashboardField[]) {
  const { anchor, label } = target
  if (anchor.scope === 'document') return t('comments.documentScope')
  const breadcrumb: string[] = []
  let candidates = fields
  for (const [index, segment] of anchor.path.entries()) {
    if (segment.startsWith('@')) continue
    const field: DashboardField | undefined = candidates?.find(field => field.name === segment)
    if (!field) { breadcrumb.length = 0; break }
    breadcrumb.push(field.label ?? humanize(field.name))
    const row = anchor.path[index + 1]
    const blockId = row?.startsWith('@blk_') ? row.split(':')[1] : undefined
    const block = blockId ? field.blocks?.find(block => block.id === blockId) : undefined
    if (block) breadcrumb.push(block.label ?? humanize(block.id))
    candidates = block?.fields ?? field.fields
  }
  return t('comments.fieldTarget', { field: breadcrumb.length ? breadcrumb.join(' / ') : label ?? t('editor.document.fieldUnavailable'),
    scope: anchor.scope === 'localized' ? localeName(anchor.locale, metadata) : t('history.values.shared') })
}

function CommentDiscussion({ identity, thread, actorId, writable, busy, metadata, fields, target,
  destination, onCompose, onResolve, onRevealField, onCopyLink, onDelete }: {
  identity: Identity
  thread: CommentThreadView
  actorId: string
  writable: boolean
  busy: boolean
  metadata?: DashboardBootstrap['localeMetadata']
  fields: readonly DashboardField[]
  target?: InlineTarget | undefined
  destination?: MessageLink | undefined
  onCompose(target: InlineTarget, trigger: HTMLElement): Promise<void>
  onResolve(): void
  onRevealField?: ((anchor: Exclude<CommentAnchor, { scope: 'document' }>) => void) | undefined
  onCopyLink?: ((commentId: string) => void) | undefined
  onDelete?: ((entry: CommentEntry, trigger: HTMLElement) => void) | undefined
}) {
  const { t } = useTranslation('dashboard')
  const [expanded, setExpanded] = useState(false)
  const [around, setAround] = useState<string>()
  const [jump, setJump] = useState<string>()
  const replyId = useId()
  const queryClient = useQueryClient()
  const article = useRef<HTMLElement>(null)
  const { client, model, documentId, stage, locale } = identity
  const replies = useInfiniteQuery({
    queryKey: [...commentQueryKey(identity), 'replies', thread.id, around, locale],
    enabled: expanded && (thread.replies > 0 || Boolean(around)),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      client.commentReplies(model, documentId, stage, thread.id, pageParam ?? 0, signal, pageParam === null ? around : undefined, locale),
    getNextPageParam: page => page.next ?? undefined,
    getPreviousPageParam: page => page.previous ?? undefined,
    maxPages: 4,
  })
  useEffect(() => {
    if (!unauthorized(replies.error)) return
    const threadKey = ['dashboard', 'comments', model, documentId, stage]
    void queryClient.invalidateQueries({ queryKey: [...threadKey, 'threads'] })
    void queryClient.invalidateQueries({ queryKey: [...threadKey, 'thread', thread.id] })
  }, [replies.error, queryClient, model, documentId, stage, thread.id])
  const loadedReplies = inaccessible(replies.error) ? [] : replies.data?.pages.flatMap(page => page.items) ?? []
  const openMessage = (id: string) => {
    if (id !== thread.root.id) setExpanded(true)
    setJump(id)
  }
  useEffect(() => {
    if (!destination) return
    if (destination.commentId !== thread.root.id) setExpanded(true)
    setJump(destination.commentId)
  }, [destination, thread.root.id])
  useEffect(() => {
    if (!jump) return
    const node = [...(article.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? [])]
      .find(element => element.dataset.commentId === jump)
    if (node) {
      node.focus({ preventScroll: true })
      node.scrollIntoView({ block: 'nearest' })
      setJump(undefined)
    } else if (around !== jump && !inaccessible(replies.error)) setAround(jump)
  }, [jump, around, expanded, replies.data, replies.error])
  const resolutionAction = thread.resolvedAt ? t('comments.threads.reopenThread') : t('comments.threads.resolveThread')
  const fieldAnchor = thread.anchor.scope === 'document' ? undefined : thread.anchor
  const label = thread.unavailable ? t('comments.originalFieldUnavailable') : targetLabel(thread, metadata, t, fields)
  const message = (entry: CommentEntry) => <CommentMessage key={entry.id} entry={entry} rootId={thread.root.id}
    active={target?.entry.id === entry.id} disabled={busy}
    onReply={writable && !thread.resolvedAt ? trigger => void onCompose({ kind: 'reply', thread, entry }, trigger) : undefined}
    onEdit={writable && actorId === entry.author.id ? trigger => void onCompose({ kind: 'edit', thread, entry }, trigger) : undefined}
    onDelete={writable && actorId === entry.author.id ? trigger => onDelete?.(entry, trigger) : undefined}
    onCopy={onCopyLink ? () => onCopyLink(entry.id) : undefined} onReference={openMessage} />

  if (unauthorized(replies.error)) return <Text size="small" role="status" className="text-ui-fg-subtle">{t('comments.threads.discussionUnavailable')}</Text>

  return <article ref={article} aria-label={t('comments.threads.discussionBy', { name: thread.root.author.name, field: label })} className="min-w-0 py-3.5">
    <div className="mb-2 flex min-h-7 min-w-0 items-start justify-between gap-2">
      <div className="min-w-0 pt-1">
        {fieldAnchor && !thread.unavailable && onRevealField
          ? <button type="button" disabled={busy} onClick={() => onRevealField(fieldAnchor)}
            className="flex min-w-0 items-start gap-1.5 rounded-sm text-start text-xs leading-5 text-ui-fg-subtle hover:text-ui-fg-interactive focus-visible:outline-2 focus-visible:outline-ui-border-interactive disabled:text-ui-fg-disabled">
            <Icon icon={icons.editor.tag} size={14} className="mt-0.5" />
            <span className="wrap-anywhere">{label}</span>
          </button>
          : <span className="flex min-w-0 items-start gap-1.5 text-xs leading-5 text-ui-fg-subtle">
            <Icon icon={fieldAnchor ? icons.editor.tag : icons.content.document} size={14} className="mt-0.5" />
            <span className="wrap-anywhere">{label}</span>
          </span>}
        {thread.originalQuote && <blockquote className="mt-1 border-s-2 border-ui-border-base ps-2 text-xs text-ui-fg-subtle">{thread.originalQuote}</blockquote>}
      </div>
      {writable && <Tooltip content={resolutionAction}>
        <IconButton type="button" size="small" variant="ghost" disabled={busy || Boolean(target)}
          className="text-ui-fg-subtle hover:text-ui-fg-base" aria-label={resolutionAction} onClick={onResolve}>
          <Icon icon={thread.resolvedAt ? icons.action.reopen : icons.action.resolve} />
        </IconButton>
      </Tooltip>}
    </div>
    {message(thread.root)}
    {(thread.replies > 0 || thread.resolvedAt) && <div className="ms-8 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
      {thread.replies > 0 && <Button type="button" size="sm" variant="ghost" className="-ms-1.5 px-1.5 text-xs text-ui-fg-subtle hover:text-ui-fg-base"
        aria-label={t(expanded ? 'comments.threads.collapseReplies' : 'comments.threads.expandReplies', { count: thread.replies })}
        aria-expanded={expanded} aria-controls={replyId} onClick={() => {
          setJump(undefined)
          setExpanded(value => !value)
        }}>
        <Icon icon={expanded ? icons.control.down : icons.control.right} size={14} className={expanded ? undefined : 'rtl:rotate-180'} />
        {t('comments.threads.reply', { count: thread.replies })}
      </Button>}
      {thread.resolvedAt && <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-ui-fg-subtle">
        <Icon icon={icons.action.resolve} size={14} />
        <Text size="xsmall" className="wrap-anywhere">{thread.resolvedBy ? t('comments.threads.resolvedBy', { name: thread.resolvedBy.name }) : t('comments.threads.resolved')}</Text>
        <CommentTimestamp at={thread.resolvedAt} />
      </div>}
    </div>}
    <div id={replyId} hidden={!expanded}>
      {expanded && <div className="ms-3 mt-2 grid min-w-0 gap-3 border-s border-ui-border-base ps-3">
        {(thread.replies > 0 || around) && replies.isPending && <Text size="xsmall" role="status" className="text-ui-fg-subtle">{t('comments.threads.loadingReplies')}</Text>}
        {replies.isError && (inaccessible(replies.error)
          ? <div className="grid justify-items-start gap-2">
            <Text size="small" role="status" className="text-ui-fg-subtle">{t('comments.threads.messageUnavailable')}</Text>
            {around && <Button type="button" variant="secondary" size="sm" onClick={() => { setAround(undefined); setJump(undefined) }}><Icon icon={icons.control.down} />{t('comments.threads.showReplies')}</Button>}
          </div>
          : <InlineError error={replies.error} retrying={replies.isFetching} retry={() => void replies.refetch()} />)}
        {replies.hasPreviousPage && <Button type="button" size="sm" variant="secondary" className="justify-self-start"
          loading={replies.isFetchingPreviousPage} onClick={() => void replies.fetchPreviousPage()}><Icon icon={icons.control.up} />{t('comments.threads.loadEarlierReplies')}</Button>}
        <ol className="grid min-w-0 gap-3.5" aria-label={t('comments.threads.repliesLabel')}>
          {loadedReplies.map(entry => <li key={entry.id} className="min-w-0">{message(entry)}</li>)}
        </ol>
        {replies.hasNextPage && <Button type="button" size="sm" variant="secondary" className="justify-self-start"
          loading={replies.isFetchingNextPage} onClick={() => void replies.fetchNextPage()}><Icon icon={icons.control.down} />{t('comments.threads.loadMoreReplies')}</Button>}
      </div>}
    </div>
  </article>
}

function CommentMessage({ entry, rootId, active, disabled, onReply, onEdit, onDelete, onCopy, onReference }: {
  entry: CommentEntry
  rootId: string
  active: boolean
  disabled: boolean
  onReply?: ((trigger: HTMLElement) => void) | undefined
  onEdit?: ((trigger: HTMLElement) => void) | undefined
  onDelete?: ((trigger: HTMLElement) => void) | undefined
  onCopy?: (() => void) | undefined
  onReference(id: string): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const actions = useRef<HTMLButtonElement>(null)
  const reference = entry.replyReference
  const showReference = entry.replyToCommentId && (entry.replyToCommentId !== rootId || !reference)
  return <div data-comment-id={entry.id} tabIndex={-1}
    className={`-mx-1.5 grid min-w-0 scroll-my-3 grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-md px-1.5 focus:outline-2 focus:outline-ui-border-interactive ${active ? 'bg-ui-bg-base-hover' : ''}`}>
    <Avatar size="xsmall" className="mt-0.5" fallback={initials(entry.author.name)} aria-hidden="true" />
    <div className="min-w-0">
      <div className="grid min-h-7 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 py-0.5">
          <Text as="span" size="small" className="min-w-0 font-medium wrap-anywhere">{entry.author.name}</Text>
          <CommentTimestamp at={entry.createdAt} />
          {entry.editedAt && <Tooltip content={t('comments.editedAt', { date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.editedAt)) })}><Text as="span" size="xsmall" tabIndex={0} className="rounded-sm text-ui-fg-subtle focus-visible:outline-2 focus-visible:outline-ui-border-interactive">{t('comments.edited')}</Text></Tooltip>}
        </div>
        {(onReply || onEdit || onDelete || onCopy) && <div className="flex items-center gap-0.5 text-ui-fg-subtle">
          {onReply && <Tooltip content={t('comments.threads.replyAction')}>
            <IconButton type="button" size="small" variant="ghost" aria-label={t('comments.threads.replyToAuthor', { name: entry.author.name })}
              className="hover:text-ui-fg-base" disabled={disabled} onClick={event => onReply(event.currentTarget)}><Icon icon={icons.action.reply} /></IconButton>
          </Tooltip>}
          {(onEdit || onDelete || onCopy) && <DropdownMenu>
            <Tooltip content={t('comments.actions')}>
              <DropdownMenu.Trigger asChild>
                <IconButton ref={actions} type="button" size="small" variant="ghost" className="hover:text-ui-fg-base" aria-label={t('comments.actionsFor', { author: entry.author.name })} disabled={disabled}>
                  <Icon icon={icons.control.menu} />
                </IconButton>
              </DropdownMenu.Trigger>
            </Tooltip>
            <DropdownMenu.Content align="end">
              {onEdit && <DropdownMenu.Item onSelect={() => { if (actions.current) onEdit(actions.current) }}><Icon icon={icons.action.edit} />{t('comments.composer.editComment')}</DropdownMenu.Item>}
              {onDelete && <DropdownMenu.Item onSelect={() => { if (actions.current) onDelete(actions.current) }}><Icon icon={icons.action.delete} />{t('common.actions.delete')}</DropdownMenu.Item>}
              {onCopy && <DropdownMenu.Item onSelect={onCopy}><Icon icon={icons.action.copyLink} />{t('comments.copyLink')}</DropdownMenu.Item>}
            </DropdownMenu.Content>
          </DropdownMenu>}
        </div>}
      </div>
      <div className="min-w-0">
        {showReference && (reference ? <button type="button" onClick={() => onReference(entry.replyToCommentId!)}
          className="mb-1.5 grid w-full min-w-0 gap-0.5 rounded-sm border-s-2 border-ui-border-base ps-2 text-start text-xs text-ui-fg-subtle hover:text-ui-fg-interactive focus-visible:outline-2 focus-visible:outline-ui-border-interactive">
          <span className="text-ui-fg-base wrap-anywhere">{t('comments.threads.inReplyTo', { name: reference.authorName })}</span>
          <span className="line-clamp-2 wrap-anywhere">{reference.excerpt}</span>
        </button> : <Text size="xsmall" className="mb-2 text-ui-fg-subtle">{t('comments.threads.messageUnavailable')}</Text>)}
        <Text size="small" className="leading-5 whitespace-pre-wrap wrap-anywhere">
          {entry.content.map((part, index) => part.type === 'text' ? part.text
            : <span key={index} className="text-ui-fg-interactive">@{part.label}</span>)}
        </Text>
      </div>
    </div>
  </div>
}

function initials(name: string) { return name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase() }
const timeUnits = [
  ['year', 365 * 86400], ['month', 30 * 86400], ['week', 7 * 86400],
  ['day', 86400], ['hour', 3600], ['minute', 60],
] as const

function CommentTimestamp({ at }: { at: string }) {
  const { t, i18n } = useTranslation('dashboard')
  const language = i18n.language
  const exactTime = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  const relativeTime = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' })
  const date = new Date(at)
  const seconds = (date.valueOf() - Date.now()) / 1000
  const unit = timeUnits.find(([, distance]) => Math.abs(seconds) >= distance)
  const label = unit ? relativeTime.format(Math.trunc(seconds / unit[1]), unit[0]) : t('comments.justNow')
  return <Tooltip content={exactTime.format(date)}>
    <time dateTime={at} tabIndex={0} className="rounded-sm text-xs text-ui-fg-subtle focus-visible:outline-2 focus-visible:outline-ui-border-interactive">{label}</time>
  </Tooltip>
}

type MentionRange = { start: number; end: number; part: Extract<CommentPart, { type: 'mention' }> }
const textOf = (part: CommentPart) => part.type === 'text' ? part.text : `@${part.label}`

function CommentComposer({ identity, anchor, mode, value, onChange, canSubmit, error, busy, saving, onSubmit, onCancel, inputRef, dismissMentions, context, creationLabel, writable }: {
  identity: Identity
  anchor: CommentAnchor
  mode: 'new' | InlineTarget['kind']
  value: readonly CommentPart[]
  onChange(parts: readonly CommentPart[]): void
  canSubmit: boolean
  error: unknown
  busy: boolean
  saving: boolean
  onSubmit(): void
  onCancel?: (() => Promise<void>) | undefined
  inputRef: RefObject<HTMLTextAreaElement | null>
  dismissMentions: RefObject<(() => void) | null>
  context?: InlineTarget | undefined
  creationLabel?: string | undefined
  writable: boolean
}) {
  const { t } = useTranslation('dashboard')
  const { client, model, documentId, stage, locale } = identity
  const suggestionsId = useId()
  const errorId = useId()
  const contextId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const [caret, setCaret] = useState<number>()
  const [selected, setSelected] = useState(0)
  const [dismissed, setDismissed] = useState<string>()
  const text = value.map(textOf).join('')
  let offset = 0
  const ranges = value.flatMap(part => {
    const start = offset
    offset += textOf(part).length
    return part.type === 'mention' ? [{ part, start, end: offset }] : []
  })
  const mention = caret === undefined ? undefined : mentionAt(text, caret, ranges)
  const token = mention?.query
  const signature = mention && `${mention.start}:${mention.query}`
  const visible = signature !== undefined && signature !== dismissed && !busy && writable
  const suggestions = useQuery({
    queryKey: [...commentQueryKey(identity), 'mentions', commentAnchorKey(anchor), token, locale],
    enabled: visible,
    queryFn: ({ signal }) => client.mentionSuggestions(model, documentId, stage, anchor, token ?? '', signal, locale),
  })
  const people = suggestions.data ?? []
  const active = Math.min(selected, Math.max(0, people.length - 1))
  const invalid = text.length > 4000 || value.length > 101 || text.includes('\0')
  const description = mode === 'new' ? t('comments.composer.writeComment') : mode === 'reply' ? t('comments.composer.writeReply') : t('comments.composer.editComment')
  const submitLabel = mode === 'new' ? t('comments.composer.postComment') : mode === 'reply' ? t('comments.composer.postReply') : t('comments.composer.saveComment')

  useEffect(() => {
    if (!visible) return
    const close = () => setDismissed(signature)
    dismissMentions.current = close
    return () => { if (dismissMentions.current === close) dismissMentions.current = null }
  }, [visible, signature, dismissMentions])

  useEffect(() => {
    const list = listRef.current
    const option = list?.children[active]
    if (!(option instanceof HTMLElement) || !list) return
    const top = option.offsetTop
    const bottom = top + option.offsetHeight
    if (top < list.scrollTop) list.scrollTop = top
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  }, [active, people, visible])

  const placeCaret = (position: number) => {
    setCaret(position)
    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true })
      inputRef.current?.setSelectionRange(position, position)
    })
  }
  const insertMentionTrigger = () => {
    const position = inputRef.current?.selectionStart ?? text.length
    const range = ranges.find(item => item.start < position && position < item.end)
    const at = range?.end ?? position
    if (mentionAt(text, at, ranges)) {
      setSelected(0)
      setDismissed(undefined)
      placeCaret(at)
      return
    }
    const prefix = at > 0 && !/\s/.test(text.charAt(at - 1)) ? ' ' : ''
    const suffix = at < text.length && !/\s/.test(text.charAt(at)) ? ' ' : ''
    const addition = `${prefix}@${suffix}`
    if (text.length + addition.length > 4000) return
    onChange(partsFromText(text.slice(0, at) + addition + text.slice(at), moveMentions(ranges, at, at, addition.length)))
    setSelected(0)
    setDismissed(undefined)
    placeCaret(at + prefix.length + 1)
  }

  const insert = (person: CommentIdentity) => {
    if (!mention || caret === undefined) return
    const { start } = mention
    const part = { type: 'mention', id: person.id, label: person.name } as const
    const tail = /^[\p{L}\p{N}_.-]*/u.exec(text.slice(caret))?.[0] ?? ''
    const tokenEnd = caret + tail.length
    const nextChar = text.charAt(tokenEnd)
    const replacement = textOf(part) + (nextChar && /\s/.test(nextChar) ? '' : ' ')
    const next = text.slice(0, start) + replacement + text.slice(tokenEnd)
    if (next.length > 4000) return
    const updated = moveMentions(ranges, start, tokenEnd, replacement.length)
    onChange(partsFromText(next, [...updated, { start, end: start + textOf(part).length, part }]))
    setDismissed(signature)
    placeCaret(start + replacement.length + (nextChar === ' ' ? 1 : 0))
  }

  const send = () => {
    if (writable && !busy && !composing.current && canSubmit && !invalid) onSubmit()
  }
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    event.stopPropagation()
    send()
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current || busy) return
    if (visible && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setDismissed(signature)
      return
    }
    if (visible && people.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setSelected((active + (event.key === 'ArrowDown' ? 1 : -1) + people.length) % people.length)
      return
    }
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    if (visible) {
      const person = people[active]
      if (person) insert(person)
      return
    }
    send()
  }
  const hasContext = Boolean(mode !== 'new' || creationLabel || !writable)
  const describedBy = [hasContext ? contextId : null, error || invalid ? errorId : null].filter(Boolean).join(' ') || undefined

  return <form className="relative grid w-full min-w-0 gap-1.5" onSubmit={handleSubmit}>
    {hasContext && <div id={contextId} className="grid min-w-0 gap-0.5 border-s-2 border-ui-border-base ps-2 text-ui-fg-subtle">
      {context ? <Text size="xsmall" className="wrap-anywhere text-ui-fg-base">
        {t(context.kind === 'reply' ? 'comments.composer.replyingTo' : 'comments.composer.editComment', { name: context.entry.author.name })}
      </Text> : <Text size="xsmall" className="wrap-anywhere">{creationLabel ?? t('comments.threads.messageUnavailable')}</Text>}
      {context?.kind === 'reply' && context.entry.id !== context.thread.root.id &&
        <Text size="xsmall" className="truncate">{commentExcerpt(context.entry)}</Text>}
      {!writable && <Text size="xsmall">{t('comments.composer.composerUnavailable')}</Text>}
    </div>}
    <InputGroup className="h-auto min-h-0 flex-col items-stretch overflow-visible">
      <InputGroupTextarea ref={inputRef} name="comment" rows={2} wrap="soft" maxLength={4000} value={text} readOnly={busy || !writable}
        className="block min-h-11 max-h-[min(10rem,25dvh)] min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain field-sizing-content px-3 pt-2.5 pb-1 whitespace-pre-wrap wrap-anywhere"
        aria-label={description} aria-autocomplete="list" aria-controls={visible && people.length ? suggestionsId : undefined}
        aria-activedescendant={visible && people.length ? `${suggestionsId}-${active}` : undefined}
        aria-invalid={Boolean(error || invalid)} aria-describedby={describedBy}
        placeholder={description} onKeyDown={handleKeyDown}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onSelect={event => {
          const input = event.currentTarget
          setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : undefined)
        }}
        onBlur={() => { setCaret(undefined); dismissMentions.current = null }}
        onChange={event => {
          const input = event.currentTarget
          const next = input.value
          let first = 0
          while (first < Math.min(text.length, next.length) && text[first] === next[first]) first++
          let tail = 0
          while (tail < Math.min(text.length, next.length) - first && text[text.length - 1 - tail] === next[next.length - 1 - tail]) tail++
          onChange(partsFromText(next, moveMentions(ranges, first, text.length - tail, next.length - first - tail)))
          setCaret(input.selectionStart)
          setSelected(0)
          setDismissed(undefined)
        }} />
      <InputGroupAddon align="block-end" className="px-2 pt-0.5 pb-1.5" onClick={event => {
        if (!(event.target as HTMLElement).closest('button')) inputRef.current?.focus({ preventScroll: true })
      }}>
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
          <Tooltip content={t('comments.mentions.mentionSomeone')}>
            <IconButton type="button" size="small" variant="ghost" aria-label={t('comments.mentions.mentionSomeone')} disabled={busy || !writable || text.length >= 4000}
              onMouseDown={event => event.preventDefault()} onClick={insertMentionTrigger}><Icon icon={icons.editor.mention} /></IconButton>
          </Tooltip>
          <div className="ms-auto flex items-center gap-2">
            {onCancel && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void onCancel()}>{t(mode === 'reply' ? 'comments.composer.cancelReply' : 'common.actions.cancel')}</Button>}
            <Tooltip content={submitLabel}>
              <IconButton type="submit" size="small" aria-label={submitLabel}
                disabled={busy || !writable || !canSubmit || invalid} loading={saving}>
                {mode === 'edit' ? <Icon icon={icons.control.selected} /> : <Icon icon={icons.action.send} />}
              </IconButton>
            </Tooltip>
          </div>
        </div>
      </InputGroupAddon>
    </InputGroup>
    {visible && <div className="absolute inset-x-0 bottom-full z-10 mb-1.5 rounded-md bg-ui-bg-base p-1 text-ui-fg-base shadow-elevation-flyout ring-1 ring-ui-border-base">
      <Text size="xsmall" className="px-2 py-1 text-ui-fg-subtle">{t('comments.mentions.people')}</Text>
      {suggestions.isPending && <Text size="small" role="status" className="px-2 py-1">{t('comments.mentions.lookingUpPeople')}</Text>}
      {suggestions.isError && <Text size="small" role="status" className="px-2 py-1">{t('comments.mentions.mentionUnavailable')}</Text>}
      {suggestions.isSuccess && !people.length && <Text size="small" role="status" className="px-2 py-1">{t('comments.mentions.noMatchingPeople')}</Text>}
      {people.length > 0 && <div ref={listRef} id={suggestionsId} role="listbox" aria-label={t('comments.mentions.mentionSuggestions')} className="relative grid max-h-[min(9rem,25dvh)] gap-0.5 overflow-y-auto overscroll-contain">
        {people.map((person, index) => <Button key={person.id} type="button" id={`${suggestionsId}-${index}`} role="option"
          variant="ghost" size="sm" aria-selected={active === index} tabIndex={-1}
          className="w-full min-w-0 justify-start gap-2 aria-selected:bg-ui-bg-base-hover aria-selected:text-ui-fg-base" onPointerDown={event => event.preventDefault()} onClick={() => insert(person)}>
          <Avatar size="2xsmall" fallback={initials(person.name)} aria-hidden="true" />
          <span className="truncate">{person.name}</span>
        </Button>)}
      </div>}
    </div>}
    <FieldError id={errorId} reserveSpace>
      {error ? messageText(t, error) : invalid ? t('comments.composer.invalidText', { maxLength: 4000 }) : undefined}
    </FieldError>
  </form>
}

function mentionAt(text: string, caret: number, ranges: readonly MentionRange[]) {
  const match = /(?:^|\s)@([\p{L}\p{N}_.-]{0,40})$/u.exec(text.slice(0, caret))
  const query = match?.[1]
  if (query === undefined) return undefined
  const start = caret - query.length - 1
  if (ranges.some(range => range.start <= start && start < range.end)) return undefined
  return { start, query }
}

function moveMentions(ranges: readonly MentionRange[], start: number, end: number, inserted: number): MentionRange[] {
  const shift = inserted - (end - start)
  return ranges.flatMap(range => range.end <= start ? [range] : range.start >= end
    ? [{ ...range, start: range.start + shift, end: range.end + shift }] : [])
}

function partsFromText(text: string, ranges: MentionRange[]): CommentPart[] {
  const parts: CommentPart[] = []
  let offset = 0
  for (const range of ranges.sort((left, right) => left.start - right.start)) {
    if (range.start > offset) parts.push({ type: 'text', text: text.slice(offset, range.start) })
    parts.push(range.part)
    offset = range.end
  }
  if (offset < text.length) parts.push({ type: 'text', text: text.slice(offset) })
  return parts
}
