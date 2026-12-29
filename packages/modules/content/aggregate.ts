import { OperationError } from 'aonida/errors'
import type { CompiledModel } from 'aonida/models/schema'
import type { AggregateInput } from './types.js'

const supported = new Set(['count', 'countDistinct', 'sum', 'avg', 'min', 'max'])
const allowed = new Set(['model', 'context', 'locale', 'stage', 'where', 'search', 'tags', 'publication',
  'translation', 'perspective', 'aggregate', 'field', 'dimension'])

function invalid(message: string): never {
  throw new OperationError('QUERY_VALIDATION_ERROR', message)
}

export function compileMeasure(model: CompiledModel, input: AggregateInput) {
  const { aggregate, field, dimension } = input
  if (!supported.has(aggregate) || Object.keys(input).some(key => !allowed.has(key)) ||
      (input.stage !== undefined && input.stage !== 'published' && input.stage !== 'draft') ||
      input.perspective?.depth) invalid('Unsupported document aggregate scope.')
  if (aggregate === 'count' && field !== undefined) invalid('Count takes no field.')

  function column(name: string | undefined, numeric: boolean) {
    const candidate = model.fields.find(item => item.name === name)
    if (!candidate || candidate.sensitive || candidate.encrypted || candidate.measurement ||
        ['computed', 'relationship', 'upload', 'money'].includes(candidate.type) ||
        !['number', 'decimal', 'bigInteger', 'string', 'boolean'].includes(candidate.dataType) ||
        (numeric && !['number', 'decimal', 'bigInteger'].includes(candidate.dataType)))
      invalid('The requested field is unavailable for this aggregate.')
    return { name: candidate.name, localized: candidate.localized,
      exact: candidate.dataType === 'decimal' || candidate.dataType === 'bigInteger' }
  }

  return { aggregate, ...(aggregate !== 'count' && { field: column(field, aggregate !== 'countDistinct') }),
    ...(dimension !== undefined && { dimension: column(dimension, false) }) }
}
