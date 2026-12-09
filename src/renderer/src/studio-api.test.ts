import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryState, RomInspection, SavedRom, StudioApi } from '@gen3/contracts'

const inspection = { sessionId: '00000000-0000-4000-8000-000000000001' } as RomInspection
const history = (changed: string | null): HistoryState => ({
  changed,
  undoDepth: changed ? 1 : 0,
  redoDepth: 0,
  undoTitle: changed,
  redoTitle: null,
  hasUnsavedChanges: changed !== null,
  entries: []
})

function installStudioApi(overrides: Partial<StudioApi>): void {
  const target = new EventTarget() as EventTarget & { studio: StudioApi }
  // Electron's contextBridge exposes a frozen object with non-configurable
  // methods. Keeping the test double frozen catches wrappers that work in jsdom
  // but fail before the production renderer's first paint.
  target.studio = Object.freeze(overrides) as StudioApi
  vi.stubGlobal('window', target)
}

describe('shared studio API document events', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('announces a successful ChangeSet apply', async () => {
    const applyChangeSet = vi.fn().mockResolvedValue(inspection)
    installStudioApi({ applyChangeSet })
    const { onStudioDocumentChange, requireStudioApi } = await import('./studio-api')
    const changes: unknown[] = []
    onStudioDocumentChange((change) => changes.push(change))

    await requireStudioApi().applyChangeSet(inspection.sessionId, 'change-set')

    expect(applyChangeSet).toHaveBeenCalledWith(inspection.sessionId, 'change-set')
    expect(changes).toEqual([
      { sessionId: inspection.sessionId, kind: 'apply', hasUnsavedChanges: true }
    ])
  })

  it('announces only undo and redo operations that actually moved history', async () => {
    installStudioApi({
      undoLastChange: vi.fn().mockResolvedValue(history('Edit species')),
      redoLastChange: vi.fn().mockResolvedValue(history(null))
    })
    const { onStudioDocumentChange, requireStudioApi } = await import('./studio-api')
    const changes: unknown[] = []
    onStudioDocumentChange((change) => changes.push(change))

    await requireStudioApi().undoLastChange(inspection.sessionId)
    await requireStudioApi().redoLastChange(inspection.sessionId)

    expect(changes).toEqual([
      { sessionId: inspection.sessionId, kind: 'undo', hasUnsavedChanges: true }
    ])
  })

  it('announces a completed save but not a canceled destination picker', async () => {
    const saved: SavedRom = { filePath: '/tmp/edited.gba', fileName: 'edited.gba' }
    installStudioApi({
      saveRom: vi.fn().mockResolvedValue(saved),
      saveRomAs: vi.fn().mockResolvedValue(null)
    })
    const { onStudioDocumentChange, requireStudioApi } = await import('./studio-api')
    const changes: unknown[] = []
    onStudioDocumentChange((change) => changes.push(change))

    await requireStudioApi().saveRom(inspection.sessionId)
    await requireStudioApi().saveRomAs(inspection.sessionId)

    expect(changes).toEqual([
      {
        sessionId: inspection.sessionId,
        kind: 'save',
        hasUnsavedChanges: false,
        savedRom: saved
      }
    ])
  })
})
