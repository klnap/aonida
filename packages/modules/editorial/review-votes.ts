import type { TrustedActor } from 'aonida/contracts/actor'
import type { EditorialStepDefinition } from './definitions.js'

interface VoteScope {
  readonly runId: string
  readonly round: number
  readonly stepId: string
}

export interface EditorialVote extends VoteScope {
  readonly userId: string
}

/** Server-only inputs from the locked run, its pinned definition and current authorization. */
interface ReviewBallot {
  readonly runId: string
  readonly round: number
  readonly step: Pick<EditorialStepDefinition, 'id' | 'approvalThreshold' | 'authorMayApprove'>
  readonly authorIds: ReadonlySet<string>
  readonly eligibleUserIds: ReadonlySet<string>
  readonly votes: readonly EditorialVote[]
}

type VoteResult =
  | { readonly status: 'ineligible' | 'duplicate' | 'unstaffed' | 'complete' }
  | { readonly status: 'accepted'; readonly vote: EditorialVote; readonly thresholdReached: boolean }

/** Evaluate a vote without changing history or disclosing the reviewer pool. */
export function evaluateEditorialVote(ballot: ReviewBallot, actor: Pick<TrustedActor, 'type' | 'id'>): VoteResult {
  const { step, runId, round } = ballot
  const eligible = (id: string) => Boolean(id) && ballot.eligibleUserIds.has(id) &&
    (step.authorMayApprove || !ballot.authorIds.has(id))
  if (actor.type !== 'user' || !eligible(actor.id)) return { status: 'ineligible' }
  if (!runId || !step.id || !Number.isSafeInteger(round) || round < 1 ||
    !Number.isSafeInteger(step.approvalThreshold) || step.approvalThreshold < 1 ||
    [...ballot.eligibleUserIds].filter(eligible).length < step.approvalThreshold)
    return { status: 'unstaffed' }

  const counted = new Set<string>()
  for (const vote of ballot.votes) {
    if (vote.runId === runId && vote.round === round && vote.stepId === step.id && eligible(vote.userId))
      counted.add(vote.userId)
  }
  if (counted.has(actor.id)) return { status: 'duplicate' }
  if (counted.size >= step.approvalThreshold) return { status: 'complete' }
  return {
    status: 'accepted',
    vote: { runId, round, stepId: step.id, userId: actor.id },
    thresholdReached: counted.size + 1 === step.approvalThreshold,
  }
}
