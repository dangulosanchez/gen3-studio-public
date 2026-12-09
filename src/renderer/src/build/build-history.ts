import type { BuildRecord, BuildUpdate } from '@gen3/contracts'
/** A late IPC response cannot roll a live completed record back to running. */
export function mergeBuildHistory(records: BuildRecord[], updates: BuildUpdate[]): BuildRecord[] {
  const current = new Map(records.map((record) => [record.id, record]))
  for (const update of updates)
    if ((current.get(update.record.id)?.sequence ?? -1) < update.record.sequence)
      current.set(update.record.id, update.record)
  return [...current.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
