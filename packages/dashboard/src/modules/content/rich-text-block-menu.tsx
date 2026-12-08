import { Icon } from '../../components/ui/icon.js'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Editor } from '@tiptap/core'
import { Fragment } from '@tiptap/pm/model'
import type { ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, Selection } from '@tiptap/pm/state'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Tooltip } from '../../components/ui/tooltip.js'

export function selectedBlockPosition(editor: Editor): number | undefined {
  const selection = editor.state.selection
  return selection instanceof NodeSelection && selection.node.isBlock
    ? selection.from
    : containingBlock(selection.$from)
}

function containingBlock(position: ResolvedPos): number | undefined {
  for (let depth = position.depth; depth > 0; depth--) {
    const node = position.node(depth)
    if (node.isBlock && (depth === 1 || typeof node.attrs.id === 'string')) return position.before(depth)
  }
  return position.nodeAfter?.isBlock ? position.pos : undefined
}

export function RichTextBlockMenu({ editor, surface, selected }: {
  editor: Editor
  surface: HTMLDivElement | null
  selected: number | undefined
}) {
  const { t } = useTranslation('dashboard')
  const [hovered, setHovered] = useState<number>()
  const [pinned, setPinned] = useState<number>()
  const [top, setTop] = useState(0)
  const ranAction = useRef(false)
  const position = pinned ?? hovered ?? selected

  useLayoutEffect(() => {
    const container = surface
    if (!container) return
    const handleMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || pinned !== undefined) return
      if (!(event.target instanceof Node)) return
      if (!editor.view.dom.contains(event.target)) {
        // Keep the hovered block while moving through the gutter to its trigger.
        const bounds = editor.view.dom.getBoundingClientRect()
        if (event.clientY < bounds.top || event.clientY > bounds.bottom) setHovered(undefined)
        return
      }
      const hit = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })
      if (!hit) return
      const hitNode = hit.inside >= 0 ? editor.state.doc.nodeAt(hit.inside) : null
      setHovered(hitNode?.isBlock ? hit.inside : containingBlock(editor.state.doc.resolve(hit.pos)))
    }
    const clearHover = () => setHovered(undefined)
    container.addEventListener('pointermove', handleMove)
    container.addEventListener('pointerleave', clearHover)
    editor.on('update', clearHover)
    return () => {
      container.removeEventListener('pointermove', handleMove)
      container.removeEventListener('pointerleave', clearHover)
      editor.off('update', clearHover)
    }
  }, [editor, pinned, surface])

  useLayoutEffect(() => {
    if (position === undefined) return
    const container = surface
    if (!container) return
    const place = () => {
      if (editor.isDestroyed || position >= editor.state.doc.content.size) return
      const node = editor.view.nodeDOM(position)
      if (node instanceof Element) setTop(node.getBoundingClientRect().top - container.getBoundingClientRect().top)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(container)
    observer.observe(editor.view.dom)
    editor.on('update', place)
    return () => { observer.disconnect(); editor.off('update', place) }
  }, [editor, position, surface])

  if (position === undefined || position >= editor.state.doc.content.size) return null
  const label = t('editor.richText.selectedBlockControls')
  return <div className="absolute start-1 z-1 opacity-0 group-data-[focused=true]/editor:-start-7 group-hover/editor:opacity-100 group-focus-within/editor:opacity-100 focus-within:opacity-100 data-[open=true]:opacity-100 [@media(pointer:coarse)]:opacity-100"
    data-open={pinned !== undefined} style={{ top }}>
    <DropdownMenu modal={false} onOpenChange={open => {
      if (open) ranAction.current = false
      setPinned(open ? position : undefined)
    }}>
      <Tooltip content={label} side="left">
        <DropdownMenu.Trigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={label} onMouseDown={event => event.preventDefault()}>
            <Icon icon={icons.control.menu} />
          </Button>
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Content className="w-max" aria-label={label} onCloseAutoFocus={event => {
        if (ranAction.current) event.preventDefault()
      }}>
        <RichTextBlockActions editor={editor} position={position} onAction={() => { ranAction.current = true }} />
      </DropdownMenu.Content>
    </DropdownMenu>
  </div>
}

export function RichTextBlockActions({ editor, position, onAction }: {
  editor: Editor
  position: number
  onAction(): void
}) {
  const { t } = useTranslation('dashboard')
  const { doc, schema } = editor.state
  if (position >= doc.content.size) return null
  const node = doc.nodeAt(position)
  if (!node?.isBlock) return null
  const $block = doc.resolve(position)
  const parent = $block.parent
  const index = $block.index()
  const end = position + node.nodeSize
  const previous = parent.maybeChild(index - 1)
  const next = parent.maybeChild(index + 1)
  const paragraph = schema.nodes.paragraph?.create()
  const canInsert = (at: number) => paragraph && parent.canReplace(at, at, Fragment.from(paragraph))
  const canRemove = parent.canReplace(index, index + 1)
  const canReplaceWithParagraph = paragraph && parent.canReplace(index, index + 1, Fragment.from(paragraph))

  const apply = (edit: (transaction: Editor['state']['tr']) => void, focusAt: number) => {
    if (!editor.isEditable || editor.isDestroyed || editor.state.doc !== doc) return
    onAction()
    const transaction = editor.state.tr
    edit(transaction)
    const target = Math.min(focusAt, transaction.doc.content.size)
    transaction.setSelection(Selection.near(transaction.doc.resolve(target)))
    editor.view.dispatch(transaction.scrollIntoView())
    editor.commands.focus()
  }
  return <>
    <DropdownMenu.Item disabled={!canInsert(index)} onSelect={() => {
      if (paragraph) apply(tr => tr.insert(position, paragraph), position + 1)
    }}><Icon icon={icons.action.insertBefore} />{t('editor.richText.insertBefore')}</DropdownMenu.Item>
    <DropdownMenu.Item disabled={!canInsert(index + 1)} onSelect={() => {
      if (paragraph) apply(tr => tr.insert(end, paragraph), end + 1)
    }}><Icon icon={icons.action.insertAfter} />{t('editor.richText.insertAfter')}</DropdownMenu.Item>
    <DropdownMenu.Item disabled={!parent.canReplace(index + 1, index + 1, Fragment.from(node))}
      onSelect={() => apply(tr => tr.insert(end, node), end)}><Icon icon={icons.action.duplicate} />{t('editor.richText.duplicateBlock')}</DropdownMenu.Item>
    <DropdownMenu.Separator />
    <DropdownMenu.Item disabled={!previous || !parent.canReplace(index - 1, index + 1, Fragment.fromArray([node, previous]))} onSelect={() => {
      if (previous) apply(tr => tr.replaceWith(position - previous.nodeSize, end, [node, previous]), position - previous.nodeSize)
    }}><Icon icon={icons.control.moveUp} />{t('editor.richText.moveBlockUp')}</DropdownMenu.Item>
    <DropdownMenu.Item disabled={!next || !parent.canReplace(index, index + 2, Fragment.fromArray([next, node]))} onSelect={() => {
      if (next) apply(tr => tr.replaceWith(position, end + next.nodeSize, [next, node]), position + next.nodeSize)
    }}><Icon icon={icons.control.moveDown} />{t('editor.richText.moveBlockDown')}</DropdownMenu.Item>
    <DropdownMenu.Separator />
    <DropdownMenu.Item variant="destructive" disabled={!canRemove && !canReplaceWithParagraph} onSelect={() => {
      if (canRemove) apply(tr => tr.delete(position, end), position)
      else if (paragraph) apply(tr => tr.replaceWith(position, end, paragraph), position + 1)
    }}><Icon icon={icons.action.delete} />{t('editor.richText.deleteBlock')}</DropdownMenu.Item>
  </>
}
