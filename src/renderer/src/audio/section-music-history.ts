import type { SongSection } from './sections'
export interface SectionChange {
  readonly before: readonly SongSection[]
  readonly after: readonly SongSection[]
}
/** Replace only the markers owned by a musical edit; unrelated markers survive Undo. */
export function applySectionChange(
  sections: readonly SongSection[],
  change: SectionChange,
  forward: boolean
): SongSection[] {
  const ids = new Set([...change.before, ...change.after].map((s) => s.id))
  return [
    ...sections.filter((s) => !ids.has(s.id)),
    ...(forward ? change.after : change.before)
  ].sort((a, b) => a.startTick - b.startTick)
}
export function createSectionMusicHistory(): {
  revertChange: (sections: readonly SongSection[]) => SectionChange | null
  record: (id: number, change: SectionChange) => void
  reconcile: (
    sections: readonly SongSection[],
    undo: readonly number[],
    redo: readonly number[]
  ) => readonly SongSection[]
} {
  const entries = new Map<number, { change: SectionChange; active: boolean }>()
  return {
    revertChange(sections): SectionChange | null {
      let restored = sections
      const ids = new Set<string>()
      for (const entry of [...entries.values()].reverse()) {
        if (!entry.active) continue
        for (const marker of [...entry.change.before, ...entry.change.after]) ids.add(marker.id)
        restored = applySectionChange(restored, entry.change, false)
      }
      const before = sections.filter((s) => ids.has(s.id))
      const after = restored.filter((s) => ids.has(s.id))
      return JSON.stringify(before) === JSON.stringify(after) ? null : { before, after }
    },
    record(id: number, change: SectionChange): void {
      entries.set(id, { change, active: true })
    },
    reconcile(
      sections: readonly SongSection[],
      undo: readonly number[],
      redo: readonly number[]
    ): readonly SongSection[] {
      let next = sections
      const applied = new Set(undo),
        future = new Set(redo)
      // Undo newest first; Redo oldest first, including a multi-step refresh.
      for (const [id, entry] of [...entries].reverse()) {
        if (entry.active && future.has(id)) {
          next = applySectionChange(next, entry.change, false)
          entry.active = false
        }
      }
      for (const [id, entry] of entries) {
        if (!entry.active && applied.has(id)) {
          next = applySectionChange(next, entry.change, true)
          entry.active = true
        }
        // Keep applied, evicted entries for Revert all; only abandoned redo
        // branches can be forgotten without losing the original marker state.
        if (!entry.active && !applied.has(id) && !future.has(id)) entries.delete(id)
      }
      return next
    }
  }
}
// Keep companions across editor remounts, just like the main-process edit session.
const histories = new Map<string, ReturnType<typeof createSectionMusicHistory>>()
export function sectionMusicHistory(key: string): ReturnType<typeof createSectionMusicHistory> {
  let history = histories.get(key)
  if (!history) {
    history = createSectionMusicHistory()
    histories.set(key, history)
  }
  return history
}
