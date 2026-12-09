import type { BuildLifecycle, BuildRecord } from '../../../packages/contracts/src/project-build'

const transitions: Record<BuildLifecycle, BuildLifecycle[]> = {
  preflight: ['applying', 'observing', 'cancelling', 'finished'],
  applying: ['observing', 'cancelling', 'finished'],
  observing: ['tools', 'cancelling', 'finished'],
  tools: ['generated', 'cancelling', 'finished'],
  generated: ['rom', 'cancelling', 'finished'],
  rom: ['validating', 'cancelling', 'finished'],
  validating: ['retaining', 'cancelling', 'finished'],
  retaining: ['launching', 'cancelling', 'finished'],
  launching: ['cancelling', 'finished'],
  cancelling: ['finished'],
  finished: []
}

export function transition(record: BuildRecord, next: BuildLifecycle): void {
  if (!transitions[record.lifecycle].includes(next))
    throw new Error(`Invalid build transition: ${record.lifecycle} -> ${next}`)
  record.lifecycle = next
}
