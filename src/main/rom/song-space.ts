import { AllocationSession, isRefusal } from '@gen3/rom-alloc'
import type { SpaceReserver } from '@gen3/rom-audio'

/**
 * Lets a song edit session reserve room from the real allocator.
 *
 * The two sides were built to meet here rather than to know about each other:
 * `rom-audio` asks for bytes through a one-method interface so it keeps
 * depending on `rom-core` alone, and `rom-alloc` hands out spans from a survey
 * without caring what they will hold. This adapter is the whole of the join,
 * and it preserves the property both sides rely on — proposing reserves, and
 * reserves is not writing.
 *
 * Refusals become null. A song that cannot be placed is an ordinary outcome
 * worth reporting to the user, not an exception: the edits are still valid and
 * still audible in a preview, they just have nowhere to live yet.
 */
export function allocatorReserver(session: AllocationSession): SpaceReserver {
  return {
    propose(size, alignment, reason) {
      const proposal = session.propose(size, alignment, reason)
      return isRefusal(proposal) ? null : { span: proposal.allocation.span }
    }
  }
}
