import { Node } from '@tiptap/core'
import type { RichTextFeatureDefinition } from '@aonida/cms'

export const CalloutNode = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() { return { variant: { default: 'info', validate: (value: unknown) => ['info', 'warning', 'success'].includes(String(value)) } } },
  parseHTML() { return [{ tag: 'aside[data-callout]' }] },
  renderHTML({ HTMLAttributes }) { return ['aside', { ...HTMLAttributes, 'data-callout': '', 'data-variant': HTMLAttributes.variant }, 0] },
  renderText({ node }) { return node.textContent },
})

export const CalloutFeature: RichTextFeatureDefinition = {
  referenceFree: true,
  name: 'example.callout',
  extensions: [CalloutNode],
  publicContent: { nodes: { callout: ['variant'] } },
  slashCommands: [{
    title: 'Callout', group: 'Custom', messages: { title: 'modules.example.callout.title', group: 'modules.example.callout.group' }, keywords: ['notice', 'info', 'warning'],
    command: editor => editor.chain().focus().insertContent({ type: 'callout', attrs: { variant: 'info' }, content: [{ type: 'paragraph' }] }).run(),
  }],
}
