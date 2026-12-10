import { getSchema } from '@tiptap/core'
import type { AnyExtension, Extensions } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import Placeholder from '@tiptap/extension-placeholder'
import UniqueID from '@tiptap/extension-unique-id'
import type { Module, RichTextFeatureDefinition } from '../../../../runtime/src/types.js'
import { mediaRichTextFeature } from './media.js'
import type { MediaResolver } from '../../media/render.js'
import { HeadingAnchor } from './heading-anchor-extension.js'
import { isSafeRichTextUrl } from './url.js'

const builtInFeatureNames = new Set(['table', 'taskList', 'media'])
const uniqueIdTypes = ['paragraph', 'heading', 'blockquote', 'listItem', 'taskItem', 'codeBlock', 'table', 'tableRow', 'tableCell', 'tableHeader']

export class RichTextFeatureRegistry {
  readonly #features = new Map<string, RichTextFeatureDefinition>()
  readonly #cache = new Map<string, Extensions>()

  readonly #extensionNames = new Set<string>()

  constructor(modules: readonly Module[], private readonly resolveMedia?: MediaResolver) {
    for (const module of modules) this.#register(module.richTextFeatures ?? [], module.id)
  }

  /** For consumers that receive feature definitions without their owning modules. */
  static fromFeatures(features: readonly RichTextFeatureDefinition[], resolveMedia?: MediaResolver): RichTextFeatureRegistry {
    const registry = new RichTextFeatureRegistry([], resolveMedia)
    registry.#register(features)
    return registry
  }

  #register(features: readonly RichTextFeatureDefinition[], moduleId?: string): void {
    for (const feature of features) {
      if (!/^[a-z][a-z0-9.-]*$/.test(feature.name)) {
        const owner = moduleId === undefined ? '' : ` in module "${moduleId}"`
        throw new Error(`Rich text feature name "${feature.name}"${owner} must be a lowercase namespaced identifier.`)
      }
      if (builtInFeatureNames.has(feature.name) || this.#features.has(feature.name)) throw new Error(`Rich text feature "${feature.name}" is registered more than once or conflicts with a built-in feature.`)
      if (feature.extensions.length === 0) throw new Error(`Rich text feature "${feature.name}" must provide at least one Tiptap extension.`)
      for (const extension of feature.extensions) {
        if (this.#extensionNames.has(extension.name)) throw new Error(`Tiptap extension "${extension.name}" is registered by more than one rich text feature.`)
        this.#extensionNames.add(extension.name)
      }
      if (feature.publicContent) {
        for (const [kind, declarations] of [['node', feature.publicContent.nodes], ['mark', feature.publicContent.marks]] as const) {
          for (const [name, attributes] of Object.entries(declarations ?? {})) {
            if (!feature.extensions.some(extension => extension.type === kind && extension.name === name) ||
              !Array.isArray(attributes) || new Set(attributes).size !== attributes.length ||
              attributes.some(attribute => typeof attribute !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(attribute) ||
                ['id', 'href', 'src', 'style', 'innerHTML', 'constructor', 'prototype'].includes(attribute) || attribute.toLowerCase().startsWith('on'))) {
              throw new Error(`Invalid public Rich Text declaration in feature "${feature.name}".`)
            }
          }
        }
      }
      for (const command of feature.slashCommands ?? []) {
        for (const key of [command.messages?.title, command.messages?.group]) {
          if (key === undefined) continue
          if (moduleId !== undefined && !key.startsWith(`modules.${moduleId}.`)) {
            throw new Error(`Rich text command messages in module "${moduleId}" must use its modules.${moduleId} translation namespace.`)
          }
          if (moduleId === undefined && !/^modules\.[\w-]+(?:\.[\w-]+)+$/.test(key)) {
            throw new Error(`Rich text command messages for "${feature.name}" must use a module translation key.`)
          }
        }
      }
      this.#features.set(feature.name, feature)
    }
  }

  get featureNames(): readonly string[] { return [...builtInFeatureNames, ...this.#features.keys()] }
  get definitions(): readonly RichTextFeatureDefinition[] { return [...this.#features.values()] }
  get(name: string): RichTextFeatureDefinition | undefined { return this.#features.get(name) }

  resolve(selected: readonly string[] = [], excluded: readonly string[] = []): Extensions {
    const key = `${[...selected].sort().join(',')}|${[...excluded].sort().join(',')}`
    const cached = this.#cache.get(key)
    if (cached) return cached
    const extensions: Extensions = [StarterKit.configure({
      link: {
        openOnClick: false,
        protocols: ['cms'],
        isAllowedUri: href => isSafeRichTextUrl(href),
        HTMLAttributes: { rel: 'noopener noreferrer' },
      },
    })]
    if (!excluded.includes('taskList')) extensions.push(TaskList, TaskItem.configure({ nested: true }))
    if (!excluded.includes('table')) extensions.push(TableKit)
    if (selected.includes('media')) extensions.push(...mediaRichTextFeature(this.resolveMedia).extensions)
    for (const featureName of selected) {
      if (builtInFeatureNames.has(featureName)) continue
      const feature = this.#features.get(featureName)
      if (!feature) throw new Error(`Rich text feature "${featureName}" is not registered.`)
      extensions.push(...feature.extensions)
    }
    const customNodeTypes = extensions.filter(isNodeExtension).map(extension => extension.name)
    extensions.push(UniqueID.configure({ types: [...new Set([...uniqueIdTypes, ...customNodeTypes])] }))
    extensions.push(HeadingAnchor)
    extensions.push(Placeholder.configure({ placeholder: '' }))
    const names = new Set<string>()
    for (const extension of extensions) {
      if (names.has(extension.name)) throw new Error(`The rich text schema registers extension "${extension.name}" more than once.`)
      names.add(extension.name)
    }
    // Resolve now so extension conflicts and invalid schema configurations fail during runtime initialization.
    getSchema(extensions)
    this.#cache.set(key, extensions)
    return extensions
  }

  slashCommands(selected: readonly string[] = []): readonly NonNullable<RichTextFeatureDefinition['slashCommands']>[number][] {
    return selected.flatMap(name => this.#features.get(name)?.slashCommands ?? [])
  }
}

function isNodeExtension(extension: AnyExtension): boolean {
  return extension.type === 'node'
}

export { builtInFeatureNames }
