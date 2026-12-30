import type { Tag, TagCommand, TagResponse, TagResult } from '../contracts/dashboard/tags.js'

type Options = { readonly actor?: unknown }
type Input<A extends TagCommand['action']> = Omit<Extract<TagCommand, { action: A }>, 'action'>
type Dispatch = <const C extends TagCommand>(command: C, options?: Options) => Promise<TagResponse<C>>

export interface Tags {
  find<const I extends Input<'list'> = {}>(input?: I, options?: Options): Promise<TagResponse<I & { action: 'list' }>>
  findById(input: Input<'read'>, options?: Options): Promise<Tag>
  create(input: { data: Input<'create'> }, options?: Options): Promise<Tag>
  update(input: { id: string; data: Omit<Input<'update'>, 'id'> }, options?: Options): Promise<Tag>
  move(input: Input<'move'>, options?: Options): Promise<Tag>
  merge(input: Input<'merge'>, options?: Options): Promise<TagResult>
  delete(input: Input<'delete'>, options?: Options): Promise<TagResult>
  assigned(input: Input<'assigned'>, options?: Options): Promise<TagResult>
  assign(input: Input<'assign'>, options?: Options): Promise<TagResult>
  undo(input: Input<'undo'>, options?: Options): Promise<TagResult>
  remove(input: Input<'remove'>, options?: Options): Promise<TagResult>
  replace(input: Input<'replace'>, options?: Options): Promise<TagResult>
}

export function tagFacade(dispatch: Dispatch): Tags {
  const first = (result: TagResult) => result.tags[0]!
  return Object.freeze<Tags>({
    find: <const I extends Input<'list'> = {}>(input?: I, options?: Options) =>
      dispatch({ ...input, action: 'list' } as I & { action: 'list' }, options),
    findById: (input, options) => dispatch({ ...input, action: 'read' }, options).then(first),
    create: ({ data }, options) => dispatch({ ...data, action: 'create' }, options).then(first),
    update: ({ id, data }, options) => dispatch({ ...data, id, action: 'update' }, options).then(first),
    move: (input, options) => dispatch({ ...input, action: 'move' }, options).then(first),
    merge: (input, options) => dispatch({ ...input, action: 'merge' }, options),
    delete: (input, options) => dispatch({ ...input, action: 'delete' }, options),
    assigned: (input, options) => dispatch({ ...input, action: 'assigned' }, options),
    assign: (input, options) => dispatch({ ...input, action: 'assign' }, options),
    undo: (input, options) => dispatch({ ...input, action: 'undo' }, options),
    remove: (input, options) => dispatch({ ...input, action: 'remove' }, options),
    replace: (input, options) => dispatch({ ...input, action: 'replace' }, options),
  })
}
