import type { CollisionProposalView, PermissionAuditView } from '@gen3/contracts'
import React, { useState } from 'react'
import { requireStudioApi } from '../studio-api'
import type { MapRef } from './map-identity'

/**
 * Where this map's permissions disagree with the rest of the game.
 *
 * Every painted cell in the ROM carries both a block and a collision, so the
 * game has already answered "is this walkable" a few hundred thousand times.
 * This compares one map against that, and says nothing else.
 *
 * **It reports and never rewrites**, because the disagreements are not all
 * mistakes: the plain ground block is walkable in 96% of its 36,112 uses and
 * the other 4% are invisible walls somebody put there on purpose. A tool that
 * flattened those would destroy the thing that makes a map feel built.
 *
 * Run on demand rather than continuously — it reads every map in the ROM, and
 * a checker that runs itself is a checker nobody reads.
 */
export function PermissionAudit({
  mapRef,
  sessionId,
  onShowCell,
  onStageCollision
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  /** Puts the canvas on a cell, so a finding can be gone and looked at. */
  readonly onShowCell?: (x: number, y: number) => void
  /**
   * Stages a proposal as unapplied paint.
   *
   * Deliberately not a write. The proposal lands where a brush stroke lands, so
   * it is drawn on the canvas, counted by the same banner, and taken or dropped
   * with the Review and Discard already there. A tool that rewrote a map from a
   * button would be asking for trust this has not earned.
   */
  readonly onStageCollision?: (edits: readonly { index: number; collision: number }[]) => void
}): React.JSX.Element {
  const [audit, setAudit] = useState<PermissionAuditView | null>(null)
  const [proposal, setProposal] = useState<CollisionProposalView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setAudit(await requireStudioApi().auditMapPermissions(sessionId, mapRef.group, mapRef.number))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Checking the permissions failed.')
    } finally {
      setBusy(false)
    }
  }

  const fill = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const answer = await requireStudioApi().proposeMapCollision({
        sessionId,
        group: mapRef.group,
        number: mapRef.number
      })
      setProposal(answer)
      if (answer.edits.length > 0) onStageCollision?.(answer.edits)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Filling the collision failed.')
    } finally {
      setBusy(false)
    }
  }

  const flagged = audit?.findings.reduce((sum, finding) => sum + finding.cells, 0) ?? 0

  return (
    <div className="permission-audit">
      <span className="eyebrow">Check against the game</span>

      <button
        className="button button--quiet"
        disabled={busy}
        onClick={() => void run()}
        type="button"
      >
        {busy ? 'Reading every map…' : audit ? 'Check again' : 'Check permissions'}
      </button>

      {onStageCollision ? (
        <button
          className="crud-command"
          disabled={busy}
          onClick={() => void fill()}
          title="Gives every square the collision the rest of the game gives that block, wherever the evidence is one-sided. Lands as unapplied paint you review and commit like any other stroke — and says how much it left for you."
          type="button"
        >
          {busy ? 'Reading every map…' : 'Fill collision from blocks'}
        </button>
      ) : null}

      {proposal ? (
        <p className="crud-command-note">
          {proposal.edits.length === 0
            ? `Nothing to change — the game already agrees with all ${proposal.agreed} of the squares it can speak for.`
            : `${proposal.edits.length} square${proposal.edits.length === 1 ? '' : 's'} staged as paint. ${proposal.agreed} already matched.`}{' '}
          {/* The declines are the honest half. A tool that answered 58% and said
              so is trustworthy; one that answered 58% quietly is not. */}
          Left alone: {proposal.ambiguousCells} the game uses both ways
          {proposal.unknownCells > 0 ? `, ${proposal.unknownCells} it never paints` : ''}.
        </p>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}

      {audit ? (
        <>
          <p className="crud-command-note">
            {flagged === 0
              ? `Nothing here disagrees with how the rest of the game treats these blocks.`
              : `${flagged} ${flagged === 1 ? 'cell' : 'cells'} across ${audit.findings.length} ${
                  audit.findings.length === 1 ? 'block' : 'blocks'
                } differ from the rest of the game.`}{' '}
            Read from {audit.learnedFromCells.toLocaleString()} painted cells in{' '}
            {audit.learnedFromMaps} maps.
          </p>

          {audit.findings.map((finding) => (
            <div className="audit-finding" key={finding.metatileId}>
              <div className="audit-finding-head">
                <strong>Block 0x{finding.metatileId.toString(16).toUpperCase()}</strong>
                <span className="overview-datum">
                  {finding.cells} {finding.cells === 1 ? 'cell' : 'cells'} here say {finding.found}
                </span>
              </div>
              <p className="crud-command-note">
                The game gives it {finding.expected} in {Math.round(finding.share * 100)}% of{' '}
                {finding.samples.toLocaleString()} placements.
              </p>
              <div className="audit-finding-cells">
                {finding.examples.map((cell) => (
                  <button
                    className="button button--quiet"
                    key={`${cell.x},${cell.y}`}
                    onClick={() => onShowCell?.(cell.x, cell.y)}
                    type="button"
                  >
                    {cell.x}, {cell.y}
                  </button>
                ))}
                {finding.cells > finding.examples.length ? (
                  <span className="overview-datum">
                    and {finding.cells - finding.examples.length} more
                  </span>
                ) : null}
              </div>
            </div>
          ))}

          {/* Said out loud rather than hidden, because "nothing found" means
              something different when a third of the map could not be judged. */}
          {audit.ambiguousCells > 0 || audit.unknownCells > 0 ? (
            <p className="crud-command-note">
              {audit.ambiguousCells > 0
                ? `${audit.ambiguousCells} cells use blocks the game itself treats both ways. `
                : ''}
              {audit.unknownCells > 0
                ? `${audit.unknownCells} use blocks it never paints anywhere. `
                : ''}
              Nothing is claimed about those.
            </p>
          ) : null}
        </>
      ) : (
        <p className="crud-command-note">
          Compares every block on this map against what the rest of the game does with it. Finds a
          tree left walkable; will not touch a wall you meant to put there.
        </p>
      )}
    </div>
  )
}
