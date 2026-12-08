/**
 * Sparse integer ranks for editorial ordering. A normal move changes one row by
 * choosing a value between its neighbours. Callers rebalance only when there is
 * no integer gap left; bigint keeps this representation exact.
 */
export const ORDERABLE_RANK_GAP = 1n << 32n
export const ORDERABLE_RANK_MIN = -(1n << 63n)
export const ORDERABLE_RANK_MAX = (1n << 63n) - 1n
/** Legacy exported sizing hint. PostgreSQL allocation is bounded by the signed bigint constants above. */
export const ORDERABLE_RANK_MAX_DIGITS = 32

export function compareRanks(left: string, right: string): number {
  const a = BigInt(left)
  const b = BigInt(right)
  return a < b ? -1 : a > b ? 1 : 0
}

export function rankBetween(left?: string, right?: string): string | undefined {
  if (left === undefined && right === undefined) return '0'
  if (left === undefined) {
    const upper = BigInt(right!)
    const rank = upper - ORDERABLE_RANK_GAP
    return rank < ORDERABLE_RANK_MIN ? undefined : rank.toString()
  }
  if (right === undefined) {
    const rank = BigInt(left) + ORDERABLE_RANK_GAP
    return rank > ORDERABLE_RANK_MAX ? undefined : rank.toString()
  }
  const lower = BigInt(left)
  const upper = BigInt(right)
  if (lower >= upper) throw new RangeError('Ordering neighbours must have distinct increasing ranks.')
  if (upper - lower <= 1n) return undefined
  const rank = (lower + (upper - lower) / 2n).toString()
  const value = BigInt(rank)
  return value < ORDERABLE_RANK_MIN || value > ORDERABLE_RANK_MAX ? undefined : rank
}

/** Assigns evenly spaced exact ranks while preserving the supplied visible order. */
export function rebalanceRanks(ids: readonly string[]): readonly { id: string; rank: string }[] {
  const seen = new Set<string>()
  for (const id of ids) {
    if (!id || seen.has(id)) throw new TypeError('An ordering must contain unique, non-empty document IDs.')
    seen.add(id)
  }
  const center = BigInt(ids.length - 1) / 2n
  const ranks = ids.map((id, index) => (BigInt(index) - center) * ORDERABLE_RANK_GAP)
  if (ranks.some(rank => rank < ORDERABLE_RANK_MIN || rank > ORDERABLE_RANK_MAX)) {
    throw new RangeError('The ordering is too large to rebalance into signed bigint ranks.')
  }
  return ids.map((id, index) => ({ id, rank: ranks[index]!.toString() }))
}
