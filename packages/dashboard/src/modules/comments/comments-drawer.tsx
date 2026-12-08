import { Shortcut } from '../../components/shortcut.js'
import { InlineError } from '../../components/dashboard-states.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { FormEvent, KeyboardEvent, RefObject } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { useInfiniteQuery, useQueryClient, useQuery } from '@tanstack/react-query'
import { icons } from '../../components/icons.js'
import { Avatar } from '../../components/ui/avatar.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Select } from "../../components/ui/select.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { Text } from '../../components/ui/typography.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { Drawer } from '../../components/ui/drawer.js'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../components/ui/empty.js'
import { Item, ItemContent, ItemMedia } from '../../components/ui/item.js'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '../../components/ui/input-group.js'
import { commentAnchorKey } from '@aonida/backend/browser'
import type { CommentAnchor, CommentEntry, CommentIdentity, CommentPart, CommentScope, CommentStatus, CommentThreadView } from '@aonida/backend/browser'
import type { CommentMutation, DashboardClient } from '../../core/api/client.js'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'
import { message, messageText } from '../../i18n/errors.js'
import type { DashboardBootstrap, DashboardField } from '@aonida/backend/dashboard-contract'
import { localeName } from '../../components/locale-label.js'
import { humanize } from '../../components/dashboard-format.js'

type MessageLink = { threadId: string; commentId: string }
export interface CommentTarget { anchor: CommentAnchor; label?: string; message?: MessageLink }
export function parseCommentLink(hash: string): MessageLink | undefined {
  const match = /^comment=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(hash)
  return match?.[1] && match[2] ? { threadId: match[1], commentId: match[2] } : undefined
}
export const documentCommentTarget: CommentTarget = { anchor: { scope: 'document' } }
type InlineTarget = { kind: 'reply' | 'edit'; thread: CommentThreadView; entry: CommentEntry }
type Identity = { client: DashboardClient; model: string; documentId: string; stage: 'draft' | 'published' }
const unauthorized = (error: unknown) => error instanceof DashboardRequestError && (error.status === 401 || error.status === 403)
const inaccessible = (error: unknown) => unauthorized(error) || error instanceof DashboardRequestError && error.status === 404
const commentExcerpt = (entry: CommentEntry) => {
  const text = entry.content.map(textOf).join('').trim().replace(/\s+/g, ' ')
  return text.length > 160 ? `${text.slice(0, 159)}…` : text
}

export function commentQueryKey({ model, documentId, stage }: Omit<Identity, 'client'>) {
  return ['dashboard', 'comments', model, documentId, stage] as const
}

export function CommentsDrawer({ client, model, documentId, stage, context, metadata, fields, onContextChange, opener, allowWrite = true, onRevealField, canRevealField, linkBase }: Identity & {
  context: CommentTarget | null
  fields: readonly DashboardField[]
  metadata?: DashboardBootstrap['localeMetadata']
  onContextChange(target: CommentTarget | null): void
  opener: RefObject<HTMLElement | null>
  allowWrite?: boolean
  onRevealField?: ((anchor: Exclude<CommentAnchor, { scope: 'document' }>) => void) | undefined
  canRevealField?: ((anchor: Exclude<CommentAnchor, { scope: 'document' }>) => boolean) | undefined
  linkBase?: (() => URL) | undefined
}) {
  const { t } = useTranslation('dashboard')
  const identity = { client, model, documentId, stage }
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
  const statusTrigger = useRef<HTMLButtonElement>(null)
  const anchor = context?.anchor
  const fieldContext = anchor !== undefined && anchor.scope !== 'document'
  const queryAnchor = fieldContext ? anchor : undefined
  const anchorKey = anchor ? commentAnchorKey(anchor) : null
  const query = useInfiniteQuery({
    queryKey: [...key, 'threads', anchorKey, scope, status],
    enabled: Boolean(context), initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => client.commentThreads(model, documentId, { stage, scope, status, anchor: queryAnchor, offset: pageParam }, signal),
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
  const activeThreadId = target?.thread.id ?? requestedMessage?.threadId
  const activeThread = threads.find(thread => thread.id === activeThreadId)
  const detail = useQuery({
    queryKey: [...key, 'thread', activeThreadId],
    enabled: Boolean(context && activeThreadId && !activeThread && !inaccessible(query.error)),
    queryFn: ({ signal }) => client.commentThread(model, documentId, stage, activeThreadId!, signal),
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
      url.hash = `comment=${message.threadId}:${message.commentId}`
      await navigator.clipboard.writeText(url.href)
      setFeedback('linkCopied')
    } catch { setFeedback('linkFailed') }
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
      const result = await client.changeComment(model, documentId, stage, mutation)
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'comments', model, documentId] })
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
      <Drawer.Header>
        <Drawer.Title className="text-sm">{t('comments.title')}</Drawer.Title>
        {(!fieldContext || !context) && <Drawer.Description className="sr-only">{t('comments.documentAndFields')}</Drawer.Description>}
      </Drawer.Header>
      <Drawer.Body className="min-h-0">
        {fieldContext && context && <Drawer.Description className="mb-4 wrap-anywhere text-muted-foreground">
          {targetLabel(context, metadata, t, fields)}
        </Drawer.Description>}
        <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
          {fieldContext
            ? <Button type="button" size="sm" variant="secondary" disabled={pending !== undefined} onClick={() => void changeContext(documentCommentTarget)}><icons.control.expand aria-hidden />{t('comments.showAll')}</Button>
            : <Select size="small" value={scope} disabled={pending !== undefined} onValueChange={value => {
              if (value === 'all' || value === 'document' || value === 'fields') void changeFilter(() => setScope(value))
            }}>
              <Select.Trigger aria-label={t('comments.scopeLabel')} className="w-auto"><Select.Value>
                {t(scope === 'all' ? 'comments.allScopes' : scope === 'document' ? 'comments.documentScope' : 'comments.fieldsScope')}
              </Select.Value></Select.Trigger>
              <Select.Content><Select.Item value="all" textValue={t('comments.allScopes')}>{t('comments.allScopes')}</Select.Item><Select.Item value="document" textValue={t('comments.documentScope')}>{t('comments.documentScope')}</Select.Item><Select.Item value="fields" textValue={t('comments.fieldsScope')}>{t('comments.fieldsScope')}</Select.Item></Select.Content>
            </Select>}
          <Select size="small" value={status} disabled={pending !== undefined} onValueChange={value => {
            if (value === 'open' || value === 'resolved' || value === 'all') void changeFilter(() => setStatus(value))
          }}>
            <Select.Trigger ref={statusTrigger} aria-label={t('comments.threads.threadStatusLabel')} className="w-auto"><Select.Value>
              {t(status === 'open' ? 'comments.threads.open' : status === 'resolved' ? 'comments.threads.resolvedStatus' : 'comments.threads.allStatuses')}
            </Select.Value></Select.Trigger>
            <Select.Content><Select.Item value="open" textValue={t('comments.threads.open')}>{t('comments.threads.open')}</Select.Item><Select.Item value="resolved" textValue={t('comments.threads.resolvedStatus')}>{t('comments.threads.resolvedStatus')}</Select.Item><Select.Item value="all" textValue={t('comments.threads.allStatuses')}>{t('comments.threads.allStatuses')}</Select.Item></Select.Content>
          </Select>
          {query.data && <Text size="xsmall" role="status" className="ms-auto text-muted-foreground">
            {query.hasNextPage || query.hasPreviousPage ? t('comments.threads.loadedThreadCount', { count: threads.length }) : t('comments.threads.threadCount', { count: threads.length })}
          </Text>}
        </div>
        {query.isError && <InlineError error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} />}
        {requestedMessage && !activeThread && detail.isPending && !query.isError && <Text role="status" size="small" className="mt-4 text-muted-foreground">{t('comments.loading')}</Text>}
        {detail.isError && !activeThread && (inaccessible(detail.error)
          ? <Text size="small" role="status" className="mt-4 text-muted-foreground">{t('comments.threads.messageUnavailable')}</Text>
          : <InlineError error={detail.error} retrying={detail.isFetching} retry={() => void detail.refetch()} />)}
        {actionError !== undefined && <InlineError error={actionError} />}
        {query.isPending && <div role="status" className="flex gap-3 py-5">
          <span className="sr-only">{t('comments.loading')}</span>
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <div className="grid flex-1 gap-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-12 w-full" /></div>
        </div>}
        {query.isSuccess && !visibleThreads.length && !requestedMessage && <Empty className="gap-3 border-0 px-2 py-10">
          <EmptyHeader className="gap-2">
            <EmptyMedia variant="icon" className="mb-0 size-9 rounded-lg bg-muted text-muted-foreground">
              <icons.content.comments aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle className="text-sm font-medium tracking-normal">
              {hasNoComments ? (fieldContext ? t('comments.noFieldComments') : t('comments.noComments'))
                : status === 'open' && defaultScope ? t('comments.threads.noOpenThreads') : t('comments.threads.noMatchingComments')}
            </EmptyTitle>
            {hasNoComments && !fieldContext && <EmptyDescription className="text-xs">
              {writable ? t('comments.startDiscussion') : t('comments.readOnly')}
            </EmptyDescription>}
          </EmptyHeader>
        </Empty>}
        {query.hasPreviousPage && <Button type="button" size="sm" variant="secondary" className="mt-4"
          loading={query.isFetchingPreviousPage} onClick={() => void query.fetchPreviousPage()}><icons.control.up aria-hidden />{t('comments.threads.loadNewerThreads')}</Button>}
        <div className="grid gap-4 pt-4">
          {visibleThreads.map(thread => <CommentDiscussion key={thread.id}
            identity={identity} thread={thread} actorId={actorId} writable={writable && thread.writable !== false} busy={pending !== undefined}
            metadata={metadata} fields={fields} target={target?.thread.id === thread.id ? target : undefined}
            destination={requestedMessage?.threadId === thread.id ? requestedMessage : undefined}
            onCompose={compose}
            onRevealField={onRevealField && thread.anchor.scope !== 'document' && canRevealField?.(thread.anchor) !== false
              ? field => void revealField(field) : undefined}
            onCopyLink={linkBase ? commentId => void copyLink({ threadId: thread.id, commentId }) : undefined}
            onResolve={() => void mutate({ action: thread.resolvedAt ? 'reopen' : 'resolve', version: thread.version, threadId: thread.id },
              () => {
                setFeedback(thread.resolvedAt ? 'reopened' : 'resolved')
                if (status !== 'all') {
                  if (requestedMessage?.threadId === thread.id) setJump(undefined)
                  requestAnimationFrame(() => statusTrigger.current?.focus({ preventScroll: true }))
                }
              })} />)}
        </div>
        {query.hasNextPage && <Button type="button" size="sm" variant="secondary" className="mt-5" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}><icons.control.down aria-hidden />{t('comments.threads.loadMoreThreads')}</Button>}
        {!writable && !query.isPending && <Text size="xsmall" className="pt-4 text-muted-foreground">
          {t(stage === 'draft' && allowWrite && !access ? 'comments.writeAccessUnavailable' : 'comments.readOnly')}
        </Text>}
      </Drawer.Body>
      {(writable || target || feedback) && anchor && <Drawer.Footer className="block shrink-0 overflow-visible px-4 py-3 sm:px-6">
        {feedback === 'linkFailed' ? <InlineError error={message('comments.feedback.linkFailed')} />
          : <div role="status" className="text-xs text-muted-foreground empty:hidden">
            {feedback && t(`comments.feedback.${feedback}`)}
          </div>}
        {(writable || target) && <CommentComposer
          key={target?.kind === 'edit' ? target.entry.id : target?.thread.id ?? commentAnchorKey(anchor)}
          identity={identity} anchor={target?.thread.anchor ?? anchor} mode={target?.kind ?? 'new'}
          value={content} onChange={setContent} canSubmit={canWrite && dirty && draftHasText}
          error={error} busy={pending !== undefined} saving={pending === (target?.kind ?? 'create')}
          onSubmit={submit} onCancel={target ? cancelInline : undefined} inputRef={composerInput} dismissMentions={dismissMentions}
          context={target && targetAvailable ? target : undefined} writable={canWrite} />}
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
  destination, onCompose, onResolve, onRevealField, onCopyLink }: {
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
}) {
  const { t } = useTranslation('dashboard')
  const [expanded, setExpanded] = useState(false)
  const [around, setAround] = useState<string>()
  const [jump, setJump] = useState<string>()
  const replyId = useId()
  const queryClient = useQueryClient()
  const article = useRef<HTMLElement>(null)
  const { client, model, documentId, stage } = identity
  const replies = useInfiniteQuery({
    queryKey: [...commentQueryKey(identity), 'replies', thread.id, around],
    enabled: expanded && (thread.replies > 0 || Boolean(around)),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      client.commentReplies(model, documentId, stage, thread.id, pageParam ?? 0, signal, pageParam === null ? around : undefined),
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
  const message = (entry: CommentEntry) => <CommentMessage key={entry.id} entry={entry}
    active={target?.entry.id === entry.id} disabled={busy}
    onReply={writable && !thread.resolvedAt ? trigger => void onCompose({ kind: 'reply', thread, entry }, trigger) : undefined}
    onEdit={writable && actorId === entry.author.id ? trigger => void onCompose({ kind: 'edit', thread, entry }, trigger) : undefined}
    onCopy={onCopyLink ? () => onCopyLink(entry.id) : undefined} onReference={openMessage} />

  if (unauthorized(replies.error)) return <Text size="small" role="status" className="text-muted-foreground">{t('comments.threads.discussionUnavailable')}</Text>

  return <article ref={article} aria-label={t('comments.threads.discussionBy', { name: thread.root.author.name, field: label })} className="min-w-0 overflow-hidden rounded-lg border border-border bg-background">
    <div className="flex items-start justify-between gap-2 border-b border-border bg-muted px-3 py-2 sm:px-4">
      <div className="min-w-0">
        {fieldAnchor && !thread.unavailable && onRevealField
          ? <button type="button" disabled={busy} onClick={() => onRevealField(fieldAnchor)}
            className="flex min-w-0 items-start gap-1.5 rounded-sm text-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            <icons.editor.tag className="shrink-0" aria-hidden="true" />
            <span className="wrap-anywhere">{label}</span>
          </button>
          : <Text size="xsmall" className="wrap-anywhere text-muted-foreground">{label}</Text>}
      </div>
      {writable && <Button type="button" size="sm" variant="ghost" disabled={busy || Boolean(target)}
        className="-my-1 shrink-0" onClick={onResolve}>
        {thread.resolvedAt ? <icons.action.reopen aria-hidden="true" /> : <icons.action.resolve aria-hidden="true" />}
        {resolutionAction}
      </Button>}
    </div>
    <div className="min-w-0 px-3 pt-3 sm:px-4">
      {message(thread.root)}
    </div>
    {thread.replies > 0 || thread.resolvedAt ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 sm:px-4">
      {thread.replies > 0 && <Button type="button" size="sm" variant="ghost"
        aria-label={t(expanded ? 'comments.threads.collapseReplies' : 'comments.threads.expandReplies', { count: thread.replies })}
        aria-expanded={expanded} aria-controls={replyId} onClick={() => {
          setJump(undefined)
          setExpanded(value => !value)
        }}>
        {expanded ? <icons.control.caretDown aria-hidden="true" /> : <icons.control.right aria-hidden="true" />}
        {t('comments.threads.reply', { count: thread.replies })}
      </Button>}
      {thread.resolvedAt && <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
        <icons.action.resolve aria-hidden="true" />
        <Text size="xsmall">{thread.resolvedBy ? t('comments.threads.resolvedBy', { name: thread.resolvedBy.name }) : t('comments.threads.resolved')}</Text>
        <CommentTimestamp at={thread.resolvedAt} />
      </div>}
    </div> : <div className="pb-3" />}
    <div id={replyId} hidden={!expanded}>
      {expanded && <div className="grid min-w-0 gap-4 border-t border-border px-3 py-4 sm:px-4">
        {(thread.replies > 0 || around) && replies.isPending && <Text size="xsmall" role="status" className="text-muted-foreground">{t('comments.threads.loadingReplies')}</Text>}
        {replies.isError && (inaccessible(replies.error)
          ? <div className="grid justify-items-start gap-2">
            <Text size="small" role="status" className="text-muted-foreground">{t('comments.threads.messageUnavailable')}</Text>
            {around && <Button type="button" variant="secondary" size="sm" onClick={() => { setAround(undefined); setJump(undefined) }}><icons.control.down aria-hidden />{t('comments.threads.showReplies')}</Button>}
          </div>
          : <InlineError error={replies.error} retrying={replies.isFetching} retry={() => void replies.refetch()} />)}
        {replies.hasPreviousPage && <Button type="button" size="sm" variant="secondary" className="justify-self-start"
          loading={replies.isFetchingPreviousPage} onClick={() => void replies.fetchPreviousPage()}><icons.control.up aria-hidden />{t('comments.threads.loadEarlierReplies')}</Button>}
        <ol className="grid min-w-0 gap-4" aria-label={t('comments.threads.repliesLabel')}>
          {loadedReplies.map(entry => <li key={entry.id} className="min-w-0">{message(entry)}</li>)}
        </ol>
        {replies.hasNextPage && <Button type="button" size="sm" variant="secondary" className="justify-self-start"
          loading={replies.isFetchingNextPage} onClick={() => void replies.fetchNextPage()}><icons.control.down aria-hidden />{t('comments.threads.loadMoreReplies')}</Button>}
      </div>}
    </div>
  </article>
}

function CommentMessage({ entry, active, disabled, onReply, onEdit, onCopy, onReference }: {
  entry: CommentEntry
  active: boolean
  disabled: boolean
  onReply?: ((trigger: HTMLElement) => void) | undefined
  onEdit?: ((trigger: HTMLElement) => void) | undefined
  onCopy?: (() => void) | undefined
  onReference(id: string): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const actions = useRef<HTMLButtonElement>(null)
  const reference = entry.replyReference
  return <Item data-comment-id={entry.id} tabIndex={-1} size="sm"
    className={`min-w-0 scroll-my-4 flex-nowrap items-start rounded-md border-0 px-0 py-0 focus:outline-2 focus:outline-ring ${active ? 'ring-1 ring-ring' : ''}`}>
    <ItemMedia className="mt-0.5">
      <Avatar size="xsmall" fallback={initials(entry.author.name)} aria-hidden="true" />
    </ItemMedia>
    <ItemContent className="min-w-0 gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <Text size="small" weight="plus" className="min-w-0 wrap-anywhere">{entry.author.name}</Text>
          <CommentTimestamp at={entry.createdAt} />
          {entry.editedAt && <Tooltip content={t('comments.editedAt', { date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.editedAt)) })}><Text as="span" size="xsmall" tabIndex={0} className="rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">{t('comments.edited')}</Text></Tooltip>}
        </div>
        {(onReply || onEdit || onCopy) && <div className="flex shrink-0 items-center gap-1">
          {onReply && <Button type="button" size="sm" variant="ghost" aria-label={t('comments.threads.replyToAuthor', { name: entry.author.name })}
            className="-my-1" disabled={disabled} onClick={event => onReply(event.currentTarget)}><icons.content.comments aria-hidden />{t('comments.threads.replyAction')}</Button>}
          {(onEdit || onCopy) && <DropdownMenu>
            <Tooltip content={t('comments.actions')}>
              <DropdownMenu.Trigger asChild>
                <IconButton ref={actions} type="button" size="icon-xs" variant="ghost" aria-label={t('comments.actionsFor', { author: entry.author.name })} disabled={disabled}>
                  <icons.control.menu aria-hidden="true" />
                </IconButton>
              </DropdownMenu.Trigger>
            </Tooltip>
            <DropdownMenu.Content align="end" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
              {onEdit && <DropdownMenu.Item onSelect={() => { if (actions.current) onEdit(actions.current) }}><icons.action.edit aria-hidden="true" />{t('comments.composer.editComment')}</DropdownMenu.Item>}
              {onCopy && <DropdownMenu.Item onSelect={onCopy}><icons.action.copyLink aria-hidden />{t('comments.copyLink')}</DropdownMenu.Item>}
            </DropdownMenu.Content>
          </DropdownMenu>}
        </div>}
      </div>
      <div className="min-w-0 rounded-lg bg-muted px-3 py-2.5">
        {entry.replyToCommentId && (reference ? <button type="button" onClick={() => onReference(entry.replyToCommentId!)}
          className="mb-2 grid w-full min-w-0 gap-0.5 rounded-sm border-s-2 border-input ps-2 text-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <span className="font-medium wrap-anywhere">{t('comments.threads.inReplyTo', { name: reference.authorName })}</span>
          <span className="line-clamp-2 wrap-anywhere">{reference.excerpt}</span>
        </button> : <Text size="xsmall" className="mb-2 text-muted-foreground">{t('comments.threads.messageUnavailable')}</Text>)}
        <Text size="small" className="whitespace-pre-wrap wrap-anywhere">
          {entry.content.map((part, index) => part.type === 'text' ? part.text
            : <span key={index} className="font-medium text-link">@{part.label}</span>)}
        </Text>
      </div>
    </ItemContent>
  </Item>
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
    <time dateTime={at} tabIndex={0} className="rounded-sm text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">{label}</time>
  </Tooltip>
}

type MentionRange = { start: number; end: number; part: Extract<CommentPart, { type: 'mention' }> }
const textOf = (part: CommentPart) => part.type === 'text' ? part.text : `@${part.label}`

function CommentComposer({ identity, anchor, mode, value, onChange, canSubmit, error, busy, saving, onSubmit, onCancel, inputRef, dismissMentions, context, writable }: {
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
  writable: boolean
}) {
  const { t } = useTranslation('dashboard')
  const { client, model, documentId, stage } = identity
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
    queryKey: [...commentQueryKey(identity), 'mentions', commentAnchorKey(anchor), token],
    enabled: visible,
    queryFn: ({ signal }) => client.mentionSuggestions(model, documentId, stage, anchor, token ?? '', signal),
  })
  const people = suggestions.data ?? []
  const active = Math.min(selected, Math.max(0, people.length - 1))
  const invalid = text.length > 4000 || value.length > 101 || text.includes('\0')
  const description = mode === 'new' ? t('comments.composer.writeComment') : mode === 'reply' ? t('comments.composer.writeReply') : t('comments.composer.editComment')
  const submitLabel = mode === 'new' ? t('comments.composer.postComment') : mode === 'reply' ? t('comments.composer.postReply') : t('comments.composer.saveComment')

  useEffect(() => {
    if (mode === 'new') return
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current
      input?.focus({ preventScroll: true })
      input?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [mode, inputRef])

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
    if (visible) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(signature)
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        const person = people[active]
        if (person) insert(person)
      } else if (people.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        setSelected((active + (event.key === 'ArrowDown' ? 1 : -1) + people.length) % people.length)
      }
      return
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      event.stopPropagation()
      send()
    }
  }

  return <form className="relative grid w-full min-w-0 gap-2" onSubmit={handleSubmit}>
    <div id={contextId} className={context ? 'grid min-w-0 gap-0.5 rounded-md border-s-2 border-ring bg-muted px-3 py-2' : 'min-w-0'}>
      <Text size="xsmall" weight="plus" className="wrap-anywhere">
        {context
          ? t(context.kind === 'reply' ? 'comments.composer.replyingTo' : 'comments.composer.editComment', { name: context.entry.author.name })
          : t(mode === 'new' ? 'comments.composer.newDiscussion' : 'comments.threads.messageUnavailable')}
      </Text>
      {context?.kind === 'reply' && <Text size="xsmall" className="line-clamp-2 wrap-anywhere text-muted-foreground">{commentExcerpt(context.entry)}</Text>}
      {!writable && <Text size="xsmall" className="text-muted-foreground">{t('comments.composer.composerUnavailable')}</Text>}
    </div>
    <div className="grid min-w-0 gap-2">
      <InputGroup className="h-auto min-h-24 flex-col items-stretch overflow-visible">
        <InputGroupTextarea ref={inputRef} name="comment" rows={3} wrap="soft" maxLength={4000} value={text} readOnly={busy || !writable}
          className="block min-h-16 max-h-[min(12rem,30dvh)] min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain field-sizing-content scrollbar-gutter-stable whitespace-pre-wrap wrap-anywhere"
          aria-label={description} aria-autocomplete="list" aria-controls={visible ? suggestionsId : undefined}
          aria-activedescendant={visible && people.length ? `${suggestionsId}-${active}` : undefined}
          aria-invalid={Boolean(error || invalid)} aria-describedby={error || invalid ? `${contextId} ${errorId}` : contextId}
          aria-keyshortcuts="Control+Enter Meta+Enter"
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
        <InputGroupAddon align="block-end" className="border-t border-border pt-2" onClick={event => {
          if (!(event.target as HTMLElement).closest('button')) inputRef.current?.focus({ preventScroll: true })
        }}>
          <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
            <Tooltip content={t('comments.mentions.mentionSomeone')}>
              <IconButton type="button" size="icon-sm" variant="ghost" aria-label={t('comments.mentions.mentionSomeone')} disabled={busy || !writable || text.length >= 4000}
                onMouseDown={event => event.preventDefault()} onClick={insertMentionTrigger}><icons.editor.mention aria-hidden="true" /></IconButton>
            </Tooltip>
            <div className="ms-auto flex items-center gap-2">
              {onCancel && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void onCancel()}>{t(mode === 'reply' ? 'comments.composer.cancelReply' : 'common.actions.cancel')}</Button>}
              <Shortcut shortcut="Mod+Enter" className="hidden items-center gap-1 sm:flex" />
              <Tooltip content={submitLabel}>
                <IconButton type="submit" size="icon-sm" aria-label={submitLabel} aria-keyshortcuts="Control+Enter Meta+Enter"
                  disabled={busy || !writable || !canSubmit || invalid} loading={saving}>
                  {mode === 'edit' ? <icons.control.selected aria-hidden="true" /> : <icons.action.submit aria-hidden="true" />}
                </IconButton>
              </Tooltip>
            </div>
          </div>
        </InputGroupAddon>
      </InputGroup>
    </div>
    {visible && <div className="absolute inset-x-0 bottom-full z-10 mb-2 rounded-lg border border-border bg-background p-1 shadow-xs">
      <Text size="xsmall" weight="plus" className="px-2 py-1 text-muted-foreground">{t('comments.mentions.people')}</Text>
      {suggestions.isPending && <Text size="small" role="status" className="px-2 py-1">{t('comments.mentions.lookingUpPeople')}</Text>}
      {suggestions.isError && <Text size="small" role="status" className="px-2 py-1">{t('comments.mentions.mentionUnavailable')}</Text>}
      {suggestions.isSuccess && !people.length && <Text size="small" role="status" className="px-2 py-1">{t('comments.mentions.noMatchingPeople')}</Text>}
      <div ref={listRef} id={suggestionsId} role="listbox" aria-label={t('comments.mentions.mentionSuggestions')} className="relative grid max-h-36 gap-0.5 overflow-y-auto overscroll-contain">
        {people.map((person, index) => <Button key={person.id} type="button" id={`${suggestionsId}-${index}`} role="option"
          variant={active === index ? 'secondary' : 'ghost'} aria-selected={active === index} tabIndex={-1}
          className="w-full min-w-0 justify-start" onPointerDown={event => event.preventDefault()} onClick={() => insert(person)}>
          <Avatar size="2xsmall" fallback={initials(person.name)} aria-hidden="true" />
          <span className="truncate">{person.name}</span>
        </Button>)}
      </div>
    </div>}
    {(error || invalid) && <Text id={errorId} role="alert" size="small" className="wrap-anywhere text-destructive">
      {error ? messageText(t, error) : t('comments.composer.invalidText', { maxLength: 4000 })}
    </Text>}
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
