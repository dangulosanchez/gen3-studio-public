export type ImportWorkflowStageId = 'source' | 'interpret' | 'edit' | 'write'
export type ImportWorkflowStageStatus = 'upcoming' | 'active' | 'complete'

export interface ImportWorkflowStage {
  readonly id: ImportWorkflowStageId
  readonly number: number
  readonly label: string
  readonly status: ImportWorkflowStageStatus
}

/**
 * A single account of where Import Music is, shared by the stage rail and the
 * cards themselves. The file and conversion recipe become complete through
 * concrete artifacts; editing becomes complete only when that exact score has
 * produced a verified write preview.
 */
export function importWorkflowStages({
  hasMidi,
  hasScore,
  hasPreparedWrite,
  hasAppliedWrite
}: {
  readonly hasMidi: boolean
  readonly hasScore: boolean
  readonly hasPreparedWrite: boolean
  readonly hasAppliedWrite: boolean
}): readonly ImportWorkflowStage[] {
  const active: ImportWorkflowStageId = !hasMidi
    ? 'source'
    : !hasScore
      ? 'interpret'
      : hasPreparedWrite || hasAppliedWrite
        ? 'write'
        : 'edit'

  const order: readonly { readonly id: ImportWorkflowStageId; readonly label: string }[] = [
    { id: 'source', label: 'Choose source' },
    { id: 'interpret', label: 'Interpret MIDI' },
    { id: 'edit', label: 'Edit score' },
    { id: 'write', label: 'Write to ROM' }
  ]
  const activeIndex = order.findIndex((stage) => stage.id === active)

  return order.map((stage, index) => ({
    ...stage,
    number: index + 1,
    status:
      hasAppliedWrite && stage.id === 'write'
        ? 'complete'
        : index < activeIndex
          ? 'complete'
          : index === activeIndex
            ? 'active'
            : 'upcoming'
  }))
}
