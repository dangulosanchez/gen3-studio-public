import { useMemo, useSyncExternalStore } from 'react'
import { createSectionHistory, type SectionHistory, type SectionSnapshot } from './section-history'
export function useSongSections(key: string): SectionSnapshot & SectionHistory {
  const history = useMemo(() => createSectionHistory(localStorage, key), [key])
  const state = useSyncExternalStore(history.subscribe, history.snapshot)
  return { ...state, ...history }
}
