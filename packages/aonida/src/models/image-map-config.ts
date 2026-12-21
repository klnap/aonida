/** Carry preset presentation through field-map normalization without adding a group option. */
export const imageMapConfig = Symbol.for('aonida.imageMap')
export interface ImageMapConfig {
  readonly shapes: readonly ('point' | 'rectangle' | 'polygon')[]
}
