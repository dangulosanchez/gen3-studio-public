import { readSections, type SongSection } from './sections'
export interface SectionSnapshot {
  readonly sections: readonly SongSection[]
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly notice: string
}
/** Local marker history is independent of the score's musical Undo stack. */
export function createSectionHistory(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  key: string
): {
  snapshot: () => SectionSnapshot
  subscribe: (listener: () => void) => () => void
  save: (sections: readonly SongSection[]) => boolean
  applyMusical: (sections: readonly SongSection[]) => void
  undo: () => void
  redo: () => void
} {
  let current = readSections(storage, key)
  const past: SongSection[][] = [],
    future: SongSection[][] = []
  const listeners = new Set<() => void>()
  let state: SectionSnapshot = { sections: current, canUndo: false, canRedo: false, notice: '' }
  const publish = (notice: string): void => {
    state = { sections: current, canUndo: past.length > 0, canRedo: future.length > 0, notice }
    listeners.forEach((listener) => listener())
  }
  const persist = (sections: readonly SongSection[]): boolean => {
    try {
      storage.setItem(`daw.sections.v1:${key}`, JSON.stringify(sections))
      return true
    } catch {
      publish('Could not save section markers: local storage is unavailable.')
      return false
    }
  }
  return {
    snapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    save: (sections) => {
      const next = sections.map((s) => ({ ...s })).sort((a, b) => a.startTick - b.startTick)
      if (JSON.stringify(next) === JSON.stringify(current)) return true
      if (!persist(next)) return false
      past.push(current)
      if (past.length > 64) past.shift()
      future.length = 0
      current = next
      publish('Section markers saved locally.')
      return true
    },
    applyMusical: (sections) => {
      current = sections.map((s) => ({ ...s })).sort((a, b) => a.startTick - b.startTick)
      past.length = 0
      future.length = 0
      const saved = persist(current)
      publish(
        saved
          ? 'Section music and markers share the score’s Undo.'
          : 'Music updated; section markers could not be saved locally. They remain available in this session.'
      )
    },
    undo: () => {
      const next = past.at(-1)
      if (!next || !persist(next)) return
      past.pop()
      future.push(current)
      current = next
      publish('Section change undone.')
    },
    redo: () => {
      const next = future.at(-1)
      if (!next || !persist(next)) return
      future.pop()
      past.push(current)
      current = next
      publish('Section change redone.')
    }
  }
}
export type SectionHistory = ReturnType<typeof createSectionHistory>
