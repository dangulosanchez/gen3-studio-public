import { ProjectBuildControls } from './build/ProjectBuildControls'
import type { BuildDraftReport } from '@gen3/contracts'
import { MapWorkspace } from './map/MapWorkspace'
import { AllocationFloorCard } from './rom/AllocationFloorCard'
import { MusicImport } from './audio/MusicImport'
import { ChangesPanel } from './ChangesPanel'
import { ProblemsPanel } from './ProblemsPanel'
import { CommandPalette } from './shell/CommandPalette'
import { destinationGroups, findDestination, type DestinationBackend } from './shell/destinations'
import { EditorTabs } from './shell/EditorTabs'
import { detachedRequest } from './shell/detached'
import {
  SCRIPT_CREATOR_EDITOR_ID,
  SCRIPT_DEBUGGER_ACCEPTS_TARGET,
  SCRIPT_DEBUGGER_EDITOR_ID,
  type ScriptCreatorDraft,
  PORY_EDITOR_ID,
  type PoryTarget,
  type ScriptTarget
} from './shell/script-target'
import { FlyDestinationsPanel } from './fly/FlyDestinationsPanel'
import { MachinesPanel } from './learn/MachinesPanel'
import { FlavoursPanel } from './learn/FlavoursPanel'
import { ItemSourcesPanel } from './learn/ItemSourcesPanel'
import { TrainerClassesPanel } from './learn/TrainerClassesPanel'
import { NewGamePanel } from './new-game/NewGamePanel'
import { RomTextPanel } from './text-index/RomTextPanel'
import { ProjectMigrationPanel } from './migration/ProjectMigrationPanel'
import { EngineConfigPanel } from './config/EngineConfigPanel'
import { ProjectEncountersPanel } from './encounters/ProjectEncountersPanel'
import { ProjectHealLocationsPanel } from './fly/ProjectHealLocationsPanel'
import { ProjectTextPanel } from './text-index/ProjectTextPanel'
import { ProjectScriptsPanel } from './scripts/ProjectScriptsPanel'
import { ProjectFlyDestinationsPanel } from './fly/ProjectFlyDestinationsPanel'
import { ProjectSpritesPanel } from './sprites/ProjectSpritesPanel'
import { ProjectRegionArtPanel } from './map/ProjectRegionArtPanel'
import { ProjectSpeciesSpritesPanel } from './sprites/ProjectSpeciesSpritesPanel'
import { ShopsPanel } from './shops/ShopsPanel'
import { SymbolBudgetPanel } from './symbols/SymbolBudgetPanel'
import { RegionMapWorkspace } from './map/RegionMapWorkspace'
import { RENDERER_SESSION_ATTRIBUTE } from './renderer-boot-state'
import { OverworldStudio } from './overworld/OverworldStudio'
import { CutsceneDirector } from './cutscene/CutsceneDirector'
import { ScriptDebugger } from './script-debugger/ScriptDebugger'
import { ScriptCreator } from './script-creator/ScriptCreator'
import { DialogueCreator } from './dialogue-creator/DialogueCreator'
import { TrainerWorkspace } from './trainer-workspace/TrainerWorkspace'
import { TitleScreenWorkspace } from './title/TitleScreenWorkspace'
import { BattleBackgroundsWorkspace } from './battle-backgrounds/BattleBackgroundsWorkspace'
import { SpriteStudio } from './sprites/SpriteStudio'
import { useMemo, useCallback, useEffect, useRef, useState } from 'react'
import type {
  ChangeSetPreview,
  HistoryState,
  RomInspection,
  ProjectSummary,
  RomSummary,
  SavedRom
} from '@gen3/contracts'
import { findEditorDefinition } from '@gen3/editor-catalog'
import { CrudEditorWorkspace } from './editor/CrudEditorWorkspace'
import { onStudioDocumentChange, requireStudioApi } from './studio-api'

interface NavigationItem {
  readonly id: string
  readonly label: string
  readonly status?: string
}

interface NavigationSection {
  readonly label: string
  readonly items: readonly NavigationItem[]
}

interface ActiveDraft {
  readonly revision: string
  readonly planIds: string[]
  readonly label: string
}

const EMPTY_HISTORY: HistoryState = {
  changed: null,
  undoDepth: 0,
  redoDepth: 0,
  undoTitle: null,
  redoTitle: null,
  hasUnsavedChanges: false,
  entries: []
}

/**
 * The tree, the palette and the tab bar all read one list now.
 *
 * It used to live here as JSX, which is why nothing else could use it. See
 * `shell/destinations.ts` for the list itself and for the four items that moved
 * groups when it was extracted.
 */
function navigationSectionsFor(backend: DestinationBackend | null): readonly NavigationSection[] {
  return destinationGroups(backend).map((group) => ({
    label: group.label,
    items: group.items.map((item) => ({ id: item.id, label: item.label }))
  }))
}

function App(): React.JSX.Element {
  const [rom, setRom] = useState<RomSummary | null>(null)
  /**
   * The open source project, when one is open instead of a ROM.
   *
   * Never both: the two are alternative documents, and holding one alongside
   * the other would leave every panel deciding which it meant.
   */
  const [project, setProject] = useState<ProjectSummary | null>(null)
  const [inspection, setInspection] = useState<RomInspection | null>(null)
  const [changeSet, setChangeSet] = useState<ChangeSetPreview | null>(null)
  const [history, setHistory] = useState<HistoryState>(EMPTY_HISTORY)
  const [savedRom, setSavedRom] = useState<SavedRom | null>(null)
  const [activeDraft, setActiveDraft] = useState<ActiveDraft | null>(null)
  /** Tells the active workspace that the main-owned ROM image changed. */
  const [documentVersion, setDocumentVersion] = useState(0)
  const [buildApplying, setBuildApplying] = useState(false)
  const [opening, setOpening] = useState(false)
  const [sidePanel, setSidePanel] = useState<'changes' | 'problems' | null>(null)
  /**
   * Bumped whenever the shared bridge announces a successful document change,
   * and when a panel is explicitly opened for a fresh read.
   */
  const [changeVersion, setChangeVersion] = useState(0)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /**
   * A window opened for one editor shows that editor and nothing else.
   *
   * Read once, before first paint, because it decides the whole shape of the
   * window rather than something inside it.
   */
  const detached = useMemo(() => detachedRequest(), [])
  const [activeEditorId, setActiveEditorId] = useState(detached?.editorId ?? 'rom-profile')
  /** The working set, in the order it was opened. */
  const [openTabs, setOpenTabs] = useState<readonly string[]>(
    detached ? [detached.editorId] : ['rom-profile']
  )
  const [collapsedGroups, setCollapsedGroups] = useState<readonly string[]>([])
  const [paletteOpen, setPaletteOpen] = useState(false)
  /** Bumped on every open, so the palette always comes up empty. */
  const [paletteKey, setPaletteKey] = useState(0)
  const [recentRoms, setRecentRoms] = useState<readonly string[]>([])
  /** Seeds a catalog editor's search box when another workspace jumps to a specific record. */
  const [pendingCrudSearch, setPendingCrudSearch] = useState<string | null>(null)
  /**
   * The script a workspace asked the debugger to open.
   *
   * Same shape as `pendingCrudSearch` above: the sender knows the subject, the
   * receiver is a different editor, and the shell carries it across. Kept after
   * arrival rather than cleared, so the debugger can be left and returned to
   * without losing what it was showing.
   */
  const [pendingScript, setPendingScript] = useState<ScriptTarget | null>(null)
  /** A project event whose script the Scripts workspace should open, from the map. */
  const [pendingPory, setPendingPory] = useState<PoryTarget | null>(null)
  /**
   * A map the palette was asked to open, as `group.number`.
   *
   * A catalogue editor takes an opening search and lands on its own record; the
   * map editor has no search box to seed, so the one thing it needs is which
   * map. Read where the remembered map is read rather than applied afterwards,
   * so arriving somewhere is one decision instead of a visible jump.
   */
  const [pendingMap, setPendingMap] = useState<string | null>(null)
  /**
   * The MAPSEC the map editor asked the Region Map workspace to arm.
   *
   * Unlike `pendingScript`, this is cleared by any ordinary navigation: it arms
   * a painting brush, and a brush that is still armed days later because of a
   * long-forgotten jump turns a stray click into a ROM edit.
   */
  const [pendingRegionSection, setPendingRegionSection] = useState<number | null>(null)
  // Read here so the value is live rather than dead code while the debugger
  // half is unwritten: the tab label says what it is showing, which is true
  // whether the target arrived from a map or from the picker.
  const scriptDebuggerSubject = pendingScript?.title ?? null
  /**
   * A decompiled script handed to Script Creator for editing — same
   * carried-by-the-shell shape as `pendingScript` above. Kept after arrival
   * so the creator tab can be left and returned to mid-edit; `seq` makes a
   * second handoff of the same script remount with the fresh text.
   */
  const [pendingCreatorDraft, setPendingCreatorDraft] = useState<ScriptCreatorDraft | null>(null)
  const [explorerExpanded, setExplorerExpanded] = useState(true)
  const historyRequest = useRef(0)
  const activeEditor = findEditorDefinition(activeEditorId)

  const refreshHistory = useCallback(async (sessionId: string): Promise<void> => {
    const request = ++historyRequest.current
    try {
      const next = await requireStudioApi().readHistory(sessionId)
      if (request === historyRequest.current) setHistory(next)
    } catch (cause) {
      if (request === historyRequest.current) {
        setError(cause instanceof Error ? cause.message : 'The document history could not be read.')
      }
    }
  }, [])

  useEffect(
    () =>
      onStudioDocumentChange((change) => {
        if (!rom || change.sessionId !== rom.sessionId) return
        if (change.savedRom) setSavedRom(change.savedRom)
        setHistory((current) => ({
          ...current,
          hasUnsavedChanges: change.hasUnsavedChanges
        }))
        setChangeVersion((version) => version + 1)
        if (change.kind !== 'save' && change.kind !== 'save-as' && change.kind !== 'history') {
          setDocumentVersion((version) => version + 1)
        }
        void refreshHistory(change.sessionId)
      }),
    [refreshHistory, rom]
  )

  /**
   * A detached window joins the document the main window already has open,
   * rather than opening one of its own.
   */
  useEffect(() => {
    if (!detached || !window.studio) return
    let canceled = false
    void requireStudioApi()
      .attachSession(detached.sessionId)
      .then((summary) => {
        if (canceled) return
        if (summary) setRom(summary)
        else setError('The ROM this window was opened for is no longer open.')
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Attaching to the ROM failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [detached])

  useEffect(() => {
    if (detached || !window.studio) return
    void requireStudioApi()
      .readRecentRoms()
      .then(setRecentRoms)
      .catch(() => undefined)
  }, [detached, rom?.sessionId])

  useEffect(() => {
    if (!window.studio) return
    void requireStudioApi()
      .setCloseGuard({
        sessionId: sessionId,
        hasDraftChanges: activeDraft !== null,
        hasUnsavedChanges: history.hasUnsavedChanges
      })
      .catch(() => undefined)
  }, [activeDraft, history.hasUnsavedChanges, rom?.sessionId, project?.sessionId])

  // Mirrored onto the root so a harness driving the real app can reach it;
  // every studio API call takes one and there is no other way in from outside.
  //
  // Both kinds of document, not just a ROM. This mirrored `rom?.sessionId`
  // alone from before projects existed, so a harness could drive every ROM
  // channel and not one project channel — which is how a handler branch reaches
  // a user untested, since the unit tests call the main process directly.
  useEffect(() => {
    const root = document.getElementById('root')
    if (!root) return
    const open = rom?.sessionId ?? project?.sessionId
    if (open) root.dataset[RENDERER_SESSION_ATTRIBUTE] = open
    else delete root.dataset[RENDERER_SESSION_ATTRIBUTE]
  }, [rom?.sessionId, project?.sessionId])

  useEffect(() => {
    const dirty = activeDraft !== null || history.hasUnsavedChanges
    const name = savedRom?.fileName ?? rom?.fileName
    document.title = name ? `${dirty ? '● ' : ''}${name} — Gen III Studio` : 'Gen III Studio'
  }, [activeDraft, history.hasUnsavedChanges, rom?.fileName, savedRom?.fileName])

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (activeDraft === null && !history.hasUnsavedChanges) return
      event.preventDefault()
      event.returnValue = ''
    }

    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [activeDraft, history.hasUnsavedChanges])

  const reportDraftState = useCallback((dirty: boolean, label: string, planIds: string[] = []): void => {
    setActiveDraft(dirty ? { label, planIds, revision: crypto.randomUUID() } : null)
  }, [])

  const buildDraft = useMemo<BuildDraftReport>(() => ({
    editorId: activeEditorId,
    label: activeDraft?.label ?? activeEditor?.label ?? activeEditorId,
    revision: activeDraft?.revision ?? `clean:${activeEditorId}`,
    dirty: activeDraft !== null,
    planIds: activeDraft?.planIds ?? [],
    // Only audited participants can authorize Apply & Build. Other tools remain explicit exclusions.
    coverageComplete: ['species', 'items', 'moves', 'trainers', 'abilities', 'types', 'rom-profile', 'symbol-budget'].includes(activeEditorId)
  }), [activeDraft, activeEditorId, activeEditor?.label])
  const acknowledgeBuildApply = useCallback((revision: string, planIds: string[]): void => {
    setActiveDraft(current => current?.revision === revision && current.planIds.every(id => planIds.includes(id)) ? null : current)
    setDocumentVersion(version => version + 1)
  }, [])

  const confirmDiscardDraft = useCallback(
    (action: string): boolean =>
      activeDraft === null ||
      window.confirm(`Discard the unapplied ${activeDraft.label} draft and ${action}?`),
    [activeDraft]
  )

  const changeEditor = useCallback(
    (editorId: string, initialSearch?: string): void => {
      if (editorId === activeEditorId && initialSearch === undefined) return
      if (!confirmDiscardDraft('leave this editor')) return
      setActiveDraft(null)
      setActiveEditorId(editorId)
      setOpenTabs((current) => (current.includes(editorId) ? current : [...current, editorId]))
      setPendingCrudSearch(initialSearch ?? null)
      setPendingRegionSection(null)
    },
    [activeEditorId, confirmDiscardDraft]
  )

  /**
   * Open a script in the debugger, from wherever it was being looked at.
   *
   * Switching editors first would drop the target if the switch were refused —
   * an unapplied draft asks before leaving — so the target is set only once the
   * move has happened.
   */
  const openScript = useCallback(
    (target: ScriptTarget): void => {
      if (!confirmDiscardDraft('open this script in the Script Debugger')) return
      setActiveDraft(null)
      setActiveEditorId(SCRIPT_DEBUGGER_EDITOR_ID)
      setOpenTabs((current) =>
        current.includes(SCRIPT_DEBUGGER_EDITOR_ID)
          ? current
          : [...current, SCRIPT_DEBUGGER_EDITOR_ID]
      )
      setPendingScript(target)
    },
    [confirmDiscardDraft]
  )

  /** Open a project event's poryscript in the Scripts workspace, same shape as `openScript`. */
  const openPory = useCallback(
    (target: PoryTarget): void => {
      if (!confirmDiscardDraft('open this script in the Scripts workspace')) return
      setActiveDraft(null)
      setActiveEditorId(PORY_EDITOR_ID)
      setOpenTabs((current) =>
        current.includes(PORY_EDITOR_ID) ? current : [...current, PORY_EDITOR_ID]
      )
      setPendingPory(target)
    },
    [confirmDiscardDraft]
  )

  /** Hand a decompiled script to Script Creator for editing, same shape as `openScript`. */
  const openCreatorDraft = useCallback(
    (draft: Omit<ScriptCreatorDraft, 'seq'>): void => {
      if (!confirmDiscardDraft('edit this script in Script Creator')) return
      setActiveDraft(null)
      setActiveEditorId(SCRIPT_CREATOR_EDITOR_ID)
      setOpenTabs((current) =>
        current.includes(SCRIPT_CREATOR_EDITOR_ID)
          ? current
          : [...current, SCRIPT_CREATOR_EDITOR_ID]
      )
      setPendingCreatorDraft((current) => ({ ...draft, seq: (current?.seq ?? 0) + 1 }))
    },
    [confirmDiscardDraft]
  )

  /** Jump to the Region Map workspace with a section armed, same shape as `openScript`. */
  const openRegionPlacement = useCallback(
    (sectionId: number): void => {
      if (!confirmDiscardDraft('edit this placement on the Region Map')) return
      setActiveDraft(null)
      setActiveEditorId('region-map')
      setOpenTabs((current) =>
        current.includes('region-map') ? current : [...current, 'region-map']
      )
      setPendingRegionSection(sectionId)
    },
    [confirmDiscardDraft]
  )

  const closeTab = useCallback(
    (editorId: string): void => {
      setOpenTabs((current) => {
        if (current.length <= 1) return current
        const next = current.filter((id) => id !== editorId)
        if (editorId === activeEditorId) {
          // Land on the neighbour to the left, which is where the eye already is.
          const index = current.indexOf(editorId)
          setActiveEditorId(next[Math.max(0, index - 1)] ?? next[0])
        }
        return next
      })
    },
    [activeEditorId]
  )

  const detachEditor = useCallback(
    (editorId: string): void => {
      if (!rom) return
      void requireStudioApi()
        .openEditorWindow({
          sessionId: rom.sessionId,
          editorId,
          title: `${findDestination(editorId)?.label ?? editorId} — ${rom.fileName}`
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : 'Opening a window failed.')
        })
    },
    [rom]
  )

  const saveDocument = useCallback(
    async (chooseDestination = false): Promise<SavedRom | null> => {
      if (!rom) return null
      setWorking(true)
      setError(null)
      try {
        const result = chooseDestination
          ? await requireStudioApi().saveRomAs(rom.sessionId)
          : await requireStudioApi().saveRom(rom.sessionId)
        if (result) setSavedRom(result)
        return result
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Saving failed.')
        return null
      } finally {
        setWorking(false)
      }
    },
    [rom]
  )

  const stepHistory = useCallback(
    async (direction: 'undo' | 'redo'): Promise<void> => {
      if (!rom) return
      const available = direction === 'undo' ? history.undoDepth : history.redoDepth
      if (available === 0) return
      if (!confirmDiscardDraft(`${direction} the last applied change`)) return
      setWorking(true)
      setError(null)
      try {
        const next =
          direction === 'undo'
            ? await requireStudioApi().undoLastChange(rom.sessionId)
            : await requireStudioApi().redoLastChange(rom.sessionId)
        setHistory(next)
        if (next.changed) setActiveDraft(null)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : `${direction} failed.`)
      } finally {
        setWorking(false)
      }
    },
    [confirmDiscardDraft, history.redoDepth, history.undoDepth, rom]
  )

  /** Opening always starts from an empty box, never somebody's old search. */
  const openPalette = useCallback((): void => {
    setPaletteKey((key) => key + 1)
    setPaletteOpen((open) => !open)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey)) return

      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        openPalette()
        return
      }
      if (/^[1-9]$/u.test(key)) {
        const tab = openTabs[Number(key) - 1]
        if (tab) {
          event.preventDefault()
          changeEditor(tab)
        }
        return
      }
      if (key === 's') {
        event.preventDefault()
        void saveDocument(event.shiftKey)
        return
      }

      const target = event.target
      const editingText =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (editingText) return

      if (key === 'z') {
        event.preventDefault()
        void stepHistory(event.shiftKey ? 'redo' : 'undo')
      } else if (key === 'y' && !event.shiftKey) {
        event.preventDefault()
        void stepHistory('redo')
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saveDocument, stepHistory])

  const openRom = async (filePath?: string): Promise<void> => {
    if (activeDraft || history.hasUnsavedChanges) {
      const kinds = [
        activeDraft ? `the unapplied ${activeDraft.label} draft` : null,
        history.hasUnsavedChanges ? 'applied changes that have not been saved' : null
      ].filter((kind): kind is string => kind !== null)
      if (!window.confirm(`Open another ROM and discard ${kinds.join(' and ')}?`)) return
    }

    setOpening(true)
    setError(null)
    let unopenedSessionId: string | null = null
    try {
      const studio = requireStudioApi()
      const selected = await studio.openRom(filePath)
      if (selected) {
        unopenedSessionId = selected.sessionId
        const [details, nextHistory] = await Promise.all([
          studio.inspectRom(selected.sessionId),
          studio.readHistory(selected.sessionId)
        ])
        const previousSessionId = sessionId
        historyRequest.current += 1
        setRom(selected)
        setProject(null)
        setInspection(details)
        setChangeSet(null)
        setHistory(nextHistory)
        setSavedRom(null)
        setActiveDraft(null)
        setDocumentVersion(0)
        unopenedSessionId = null
        if (previousSessionId) await studio.closeRom(previousSessionId)
      }
    } catch (cause) {
      if (unopenedSessionId) {
        await requireStudioApi()
          .closeRom(unopenedSessionId)
          .catch(() => undefined)
      }
      setError(cause instanceof Error ? cause.message : 'The ROM could not be opened.')
    } finally {
      setOpening(false)
    }
  }

  /**
   * Opens a source project.
   *
   * Sibling to `openRom` rather than a branch inside it, because almost none of
   * that function applies: there is no cartridge header to inspect, no image
   * held in memory, and nothing unsaved. What the rest of the app needs from an
   * open document is a session id, and a project supplies one the same way.
   *
   * The ROM state is cleared rather than kept alongside. Holding both would
   * mean every panel deciding which one it meant, and the first one to get that
   * wrong would read the other document silently.
   */
  const openProject = async (rootPath?: string): Promise<void> => {
    if (activeDraft || history.hasUnsavedChanges) {
      if (!window.confirm('Open a project and discard the current unsaved work?')) return
    }

    setOpening(true)
    setError(null)
    try {
      const studio = requireStudioApi()
      const selected = await studio.openProject(rootPath)
      if (selected) {
        const previousSessionId = sessionId
        historyRequest.current += 1
        setProject(selected)
        setRom(null)
        // A project has no ROM profile; land on the map, which is where every
        // project session so far has actually started.
        setActiveEditorId('maps')
        setOpenTabs(['maps'])
        setInspection(null)
        setChangeSet(null)
        setSavedRom(null)
        setActiveDraft(null)
        setDocumentVersion(0)
        setHistory(await studio.readHistory(selected.sessionId))
        // Not an error — the project opened. But a missing path or an engine
        // the format profile has never seen is exactly the condition that makes
        // a reader quietly return less than it should, and nobody would connect
        // that to their engine having moved unless told at the moment it opens.
        if (selected.notes.length > 0) setError(selected.notes.join(' · '))
        if (previousSessionId) await studio.closeRom(previousSessionId)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The project could not be opened.')
    } finally {
      setOpening(false)
    }
  }

  /**
   * The open document's session, whichever kind it is.
   *
   * Panels want a session to read from and do not care which backend answers —
   * `MapWorkspace` takes a session id and nothing else. Deriving it once here
   * is what lets the whole workspace serve a project without any panel
   * learning that a second backend exists.
   */
  const sessionId = rom?.sessionId ?? project?.sessionId ?? null

  /**
   * Which backend the open document speaks, or null when nothing is open.
   *
   * The sidebar and the palette use it to drop the half of each shadowed pair
   * that cannot read what is open — so the two Region Map panels are one
   * visible entry rather than two, and nothing is labelled "(project)".
   */
  const backend: DestinationBackend | null = rom ? 'binary' : project ? 'expansion' : null
  /**
   * Before anything is open there is no backend to route by, and showing both
   * halves of every pair puts Region Map, Overworld Studio and Fly Destinations
   * in the tree twice — the duplication this routing exists to remove, on the
   * one screen every session starts at. The ROM set is the app's original mode,
   * so it stands in until a document says otherwise.
   */
  const navigationSections = useMemo(() => navigationSectionsFor(backend ?? 'binary'), [backend])

  const previewHeaderChecksumRepair = async (): Promise<void> => {
    if (!rom) return
    setWorking(true)
    setError(null)
    try {
      setChangeSet(await requireStudioApi().previewHeaderChecksumRepair(rom.sessionId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The changes could not be prepared.')
    } finally {
      setWorking(false)
    }
  }

  const applyPendingChangeSet = async (): Promise<void> => {
    if (!rom || !changeSet) return
    setWorking(true)
    setError(null)
    try {
      const details = await requireStudioApi().applyChangeSet(rom.sessionId, changeSet.id)
      // Null for a project: the edit is already in the file and there is no
      // cartridge header to re-read. Keep whatever inspection we had rather
      // than clearing the panel that shows it.
      if (details) setInspection(details)
      setChangeSet(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The changes could not be applied.')
    } finally {
      setWorking(false)
    }
  }

  /** Application-menu commands arrive as DOM events from the preload bridge. */
  useEffect(() => {
    const openRomFromMenu = (): void => void openRom()
    const openProjectFromMenu = (): void => void openProject()
    const openRecent = (event: Event): void => {
      const filePath = (event as CustomEvent<string>).detail
      if (typeof filePath === 'string') void openRom(filePath)
    }
    const save = (event: Event): void => {
      void saveDocument((event as CustomEvent<boolean>).detail === true)
    }
    const palette = (): void => openPalette()
    const undo = (): void => void stepHistory('undo')
    const redo = (): void => void stepHistory('redo')

    window.addEventListener('studio:menu-open-rom', openRomFromMenu)
    window.addEventListener('studio:menu-open-project', openProjectFromMenu)
    window.addEventListener('studio:menu-open-recent', openRecent)
    window.addEventListener('studio:menu-save', save)
    window.addEventListener('studio:menu-palette', palette)
    window.addEventListener('studio:menu-undo', undo)
    window.addEventListener('studio:menu-redo', redo)
    return () => {
      window.removeEventListener('studio:menu-open-rom', openRomFromMenu)
      window.removeEventListener('studio:menu-open-project', openProjectFromMenu)
      window.removeEventListener('studio:menu-open-recent', openRecent)
      window.removeEventListener('studio:menu-save', save)
      window.removeEventListener('studio:menu-palette', palette)
      window.removeEventListener('studio:menu-undo', undo)
      window.removeEventListener('studio:menu-redo', redo)
    }
  })

  return (
    <main className="studio-shell">
      <header className="titlebar">
        <div className="brand">
          <span className="brand-mark">III</span>
          <div>
            <strong>Gen III Studio</strong>
            <span>
              {rom
                ? `${history.hasUnsavedChanges ? '● ' : ''}${rom.fileName}${savedRom ? ` → ${savedRom.fileName}` : ''}`
                : project
                  ? project.displayName
                  : 'Nothing open'}
            </span>
          </div>
        </div>
        <div className="titlebar-actions">
          {rom?.profile.confidence === 'verified' ? (
            <span className="profile-state profile-state--verified">Verified</span>
          ) : null}
          <button
            aria-label="Undo last applied change"
            className="button button--quiet"
            disabled={!rom || opening || working || history.undoDepth === 0}
            onClick={() => void stepHistory('undo')}
            title={
              history.undoDepth > 0
                ? `Undo${history.undoTitle ? ` “${history.undoTitle}”` : ''} (${history.undoDepth} available)`
                : 'Nothing to undo'
            }
            type="button"
          >
            ↶
          </button>
          <button
            aria-label="Redo last undone change"
            className="button button--quiet"
            disabled={!rom || opening || working || history.redoDepth === 0}
            onClick={() => void stepHistory('redo')}
            title={
              history.redoDepth > 0
                ? `Redo${history.redoTitle ? ` “${history.redoTitle}”` : ''} (${history.redoDepth} available)`
                : 'Nothing to redo'
            }
            type="button"
          >
            ↷
          </button>
          {project && <ProjectBuildControls key={project.sessionId} sessionId={project.sessionId} root={project.rootPath} draft={buildDraft} onApplied={acknowledgeBuildApply} onApplying={setBuildApplying} />}
          {/* A project has no save — its edits are files, and git is the
              history. Two greyed buttons said otherwise on every project
              screen. */}
          {(rom !== null || project === null) && (
            <>
              <button
                className={
                  history.hasUnsavedChanges ? 'button button--primary' : 'button button--quiet'
                }
                disabled={!rom || opening || working}
                onClick={() => void saveDocument(false)}
                title="Save the current working copy (⌘S)"
                type="button"
              >
                {history.hasUnsavedChanges ? '● Save' : 'Save'}
              </button>
              <button
                className="button button--quiet"
                disabled={!rom || opening || working}
                onClick={() => void saveDocument(true)}
                title="Choose a different working copy (⇧⌘S)"
                type="button"
              >
                Save As
              </button>
            </>
          )}
          <button
            className="button button--quiet"
            disabled={opening || working}
            onClick={() => void openProject()}
            type="button"
          >
            Open project
          </button>
          <button
            className="button button--quiet"
            disabled={opening || working}
            onClick={() => void openRom()}
            type="button"
          >
            {opening ? 'Opening…' : 'Open ROM'}
          </button>
        </div>
      </header>

      <div inert={buildApplying || undefined} className={explorerExpanded ? 'workspace' : 'workspace workspace--explorer-collapsed'}>
        {!detached && (
          <aside className="activitybar" aria-label="Primary tools">
            <button
              aria-controls="studio-explorer"
              aria-expanded={explorerExpanded}
              className={
                explorerExpanded
                  ? 'activity activity--toggle activity--active'
                  : 'activity activity--toggle'
              }
              onClick={() => setExplorerExpanded((expanded) => !expanded)}
              title={explorerExpanded ? 'Hide Explorer' : 'Show Explorer'}
              type="button"
            >
              ◇
            </button>
            <button
              aria-pressed={sidePanel === 'changes'}
              className={sidePanel === 'changes' ? 'activity activity--active' : 'activity'}
              onClick={() => {
                setSidePanel((shown) => (shown === 'changes' ? null : 'changes'))
                setChangeVersion((version) => version + 1)
              }}
              title="Changes"
              type="button"
            >
              ⇄
            </button>
            <button
              aria-pressed={sidePanel === 'problems'}
              className={sidePanel === 'problems' ? 'activity activity--active' : 'activity'}
              onClick={() => {
                setSidePanel((shown) => (shown === 'problems' ? null : 'problems'))
                setChangeVersion((version) => version + 1)
              }}
              title="Problems"
              type="button"
            >
              !
            </button>
          </aside>
        )}

        {sidePanel && (
          <aside className="explorer explorer--changes">
            <div className="panel-heading panel-heading--with-action">
              <span>{sidePanel === 'changes' ? 'Changes' : 'Problems'}</span>
              <button
                aria-label="Close panel"
                className="panel-collapse-button"
                onClick={() => setSidePanel(null)}
                title="Close panel"
                type="button"
              >
                ‹
              </button>
            </div>
            {sidePanel === 'changes' ? (
              <ChangesPanel sessionId={sessionId} version={changeVersion} />
            ) : (
              <ProblemsPanel sessionId={sessionId} version={changeVersion} />
            )}
          </aside>
        )}

        {explorerExpanded && !detached && (
          <aside className="explorer" id="studio-explorer">
            <div className="panel-heading panel-heading--with-action">
              <span>Explorer</span>
              <button
                aria-label="Collapse Explorer"
                className="panel-collapse-button"
                onClick={() => setExplorerExpanded(false)}
                title="Collapse Explorer"
                type="button"
              >
                ‹
              </button>
            </div>
            {navigationSections.map((section) => {
              // The chevron was a literal character in a heading for a long
              // time — the affordance was drawn and did nothing, while the tree
              // grew to 1,457px in an 860px viewport.
              const collapsed = collapsedGroups.includes(section.label)
              return (
                <section className="tree-section" key={section.label}>
                  <h2>
                    <button
                      aria-expanded={!collapsed}
                      className="tree-group"
                      onClick={() =>
                        setCollapsedGroups((current) =>
                          current.includes(section.label)
                            ? current.filter((label) => label !== section.label)
                            : [...current, section.label]
                        )
                      }
                      type="button"
                    >
                      <span className="tree-group__chevron">{collapsed ? '›' : '⌄'}</span>
                      {section.label}
                      {collapsed && <small>{section.items.length}</small>}
                    </button>
                  </h2>
                  {!collapsed &&
                    section.items.map((item) => (
                      <button
                        className={
                          item.id === activeEditorId ? 'tree-item tree-item--active' : 'tree-item'
                        }
                        key={item.id}
                        onClick={() => changeEditor(item.id)}
                      >
                        <span>{item.label}</span>
                        {item.status && <small>{item.status}</small>}
                      </button>
                    ))}
                </section>
              )
            })}
          </aside>
        )}

        <div className="editor-column">
          {!detached && (
            <EditorTabs
              activeId={activeEditorId}
              onClose={closeTab}
              onDetach={detachEditor}
              onSelect={changeEditor}
              tabs={openTabs}
            />
          )}
          <section
            className={
              activeEditor ||
              activeEditorId === 'maps' ||
              activeEditorId === 'region-map' ||
              activeEditorId === 'title-screen' ||
              activeEditorId === 'overworld-studio' ||
              activeEditorId === 'cutscene-director' ||
              activeEditorId === 'script-debugger' ||
              activeEditorId === 'script-creator' ||
              activeEditorId === 'dialogue-creator' ||
              activeEditorId === 'trainer-workspace' ||
              activeEditorId === 'battle-backgrounds' ||
              activeEditorId === 'sprite-studio' ||
              activeEditorId === 'music-import' ||
              activeEditorId === 'shops' ||
              activeEditorId === 'project-migration' ||
              activeEditorId === 'project-engine-config' ||
              activeEditorId === 'project-encounters' ||
              activeEditorId === 'project-heal-locations' ||
              activeEditorId === 'project-text' ||
              activeEditorId === 'project-scripts' ||
              activeEditorId === 'project-fly' ||
              activeEditorId === 'project-sprites' ||
              activeEditorId === 'project-region-art' ||
              activeEditorId === 'project-species-sprites' ||
              activeEditorId === 'symbol-budget' ||
              activeEditorId === 'fly-destinations' ||
              activeEditorId === 'text-search' ||
              activeEditorId === 'new-game' ||
              activeEditorId === 'machines' ||
              activeEditorId === 'flavours' ||
              activeEditorId === 'item-sources' ||
              activeEditorId === 'trainer-classes'
                ? 'editor-area editor-area--contained'
                : 'editor-area'
            }
          >
            {activeEditor ? (
              <CrudEditorWorkspace
                definition={activeEditor}
                documentVersion={documentVersion}
                // A document-open test wearing a ROM's name, from before
                // projects existed. The catalog editors read whichever session
                // is open -- their reader is chosen in main -- so a project
                // must pass this gate too, or every table editor shows "Open a
                // ROM" beside a project that has the table.
                hasRom={Boolean(sessionId)}
                hasUnsavedChanges={history.hasUnsavedChanges}
                initialSearch={pendingCrudSearch ?? undefined}
                key={`${activeEditor.id}:${rom?.sessionId ?? 'no-rom'}:${pendingCrudSearch ?? ''}`}
                onDraftStateChange={reportDraftState}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'music-import' ? (
              <MusicImport
                isProject={backend === 'expansion'}
                key={sessionId ?? 'no-document'}
                onDraftStateChange={reportDraftState}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'project-encounters' ? (
              <ProjectEncountersPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-region-art' ? (
              <ProjectRegionArtPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-species-sprites' ? (
              <ProjectSpeciesSpritesPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-sprites' ? (
              <ProjectSpritesPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-fly' ? (
              <ProjectFlyDestinationsPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-text' ? (
              <ProjectTextPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-scripts' ? (
              <ProjectScriptsPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                target={pendingPory}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-heal-locations' ? (
              <ProjectHealLocationsPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-migration' ? (
              <ProjectMigrationPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'project-engine-config' ? (
              <EngineConfigPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'shops' ? (
              <ShopsPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'symbol-budget' ? (
              <SymbolBudgetPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'fly-destinations' ? (
              <FlyDestinationsPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'text-search' ? (
              <RomTextPanel
                initialQuery={pendingCrudSearch ?? undefined}
                key={`${rom?.sessionId ?? 'no-rom'}:${pendingCrudSearch ?? ''}`}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'new-game' ? (
              <NewGamePanel
                backend={backend}
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'machines' ? (
              <MachinesPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'item-sources' ? (
              <ItemSourcesPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'flavours' ? (
              <FlavoursPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'trainer-classes' ? (
              <TrainerClassesPanel
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
                version={documentVersion}
              />
            ) : activeEditorId === 'overworld-studio' ? (
              <OverworldStudio
                documentVersion={documentVersion}
                key={sessionId ?? 'no-document'}
                onDraftStateChange={reportDraftState}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'cutscene-director' ? (
              <CutsceneDirector
                documentVersion={documentVersion}
                key={sessionId ?? 'no-document'}
                onDraftStateChange={reportDraftState}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'script-debugger' ? (
              <ScriptDebugger
                documentVersion={documentVersion}
                key={`${rom?.sessionId ?? 'no-rom'}:${scriptDebuggerSubject ?? ''}`}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'script-creator' ? (
              <ScriptCreator
                initialText={pendingCreatorDraft?.text}
                key={`${rom?.sessionId ?? 'no-rom'}:${pendingCreatorDraft?.seq ?? 0}`}
                rewriteOf={pendingCreatorDraft?.rewriteOf ?? null}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'dialogue-creator' ? (
              <DialogueCreator key={sessionId ?? 'no-document'} sessionId={sessionId} />
            ) : activeEditorId === 'trainer-workspace' ? (
              <TrainerWorkspace
                documentVersion={documentVersion}
                key={sessionId ?? 'no-document'}
                onDraftStateChange={reportDraftState}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'battle-backgrounds' ? (
              <BattleBackgroundsWorkspace
                documentVersion={documentVersion}
                key={sessionId ?? 'no-document'}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'sprite-studio' ? (
              <SpriteStudio
                documentVersion={documentVersion}
                isProject={Boolean(project)}
                key={sessionId ?? 'no-document'}
                onDraftStateChange={reportDraftState}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'maps' ? (
              <MapWorkspace
                documentVersion={documentVersion}
                explorer={
                  detached
                    ? undefined
                    : { expanded: explorerExpanded, setExpanded: setExplorerExpanded }
                }
                historyVersion={changeVersion}
                // Switching editors unmounts this anyway; the pending map is in
                // the key for the one case that does not — jumping to another
                // map from the palette while Maps is already open.
                key={`${sessionId ?? 'no-document'}:${pendingMap ?? ''}`}
                onDraftStateChange={reportDraftState}
                onEditInCreator={openCreatorDraft}
                onEditRegionPlacement={openRegionPlacement}
                onOpenPory={openPory}
                onOpenScript={SCRIPT_DEBUGGER_ACCEPTS_TARGET ? openScript : undefined}
                openAt={pendingMap ?? undefined}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'region-map' ? (
              <RegionMapWorkspace
                documentVersion={documentVersion}
                initialSectionId={pendingRegionSection ?? undefined}
                key={sessionId ?? 'no-document'}
                onDraftStateChange={reportDraftState}
                sessionId={sessionId}
              />
            ) : activeEditorId === 'title-screen' ? (
              <TitleScreenWorkspace
                documentVersion={documentVersion}
                key={sessionId ?? 'no-document'}
                onDraftStateChange={reportDraftState}
                onOpenSong={(songId) => changeEditor('songs', String(songId))}
                sessionId={sessionId}
              />
            ) : rom && inspection ? (
              <RomDashboard
                rom={rom}
                inspection={inspection}
                changeSet={changeSet}
                working={working}
                error={error}
                previewRepair={previewHeaderChecksumRepair}
                applyChangeSet={applyPendingChangeSet}
              />
            ) : (
              <Welcome
                opening={opening}
                error={error}
                openRom={openRom}
                openProject={openProject}
                recent={recentRoms}
              />
            )}
          </section>
        </div>
      </div>

      <footer className="statusbar">
        <span>
          {rom
            ? `${rom.gameCode} • revision ${rom.revision}`
            : project
              ? `${project.displayName} • pokeemerald-expansion ${project.engineVersion}`
              : 'Nothing open'}
        </span>
        <span>
          {error ??
            (activeDraft
              ? `Unapplied ${activeDraft.label} draft`
              : history.hasUnsavedChanges
                ? 'Applied changes are not saved'
                : savedRom
                  ? `Working copy: ${savedRom.fileName}`
                  : project
                    ? 'Project files are written on Apply'
                    : 'Source ROM remains unchanged')}
        </span>
      </footer>

      <CommandPalette
        key={paletteKey}
        onOpenThing={(thing) => {
          // A map is a place; everything else is a record inside a catalogue,
          // and those editors already land on one from an opening search.
          if (thing.kind === 'map') {
            setPendingMap(thing.mapKey)
            changeEditor('maps')
            return
          }
          changeEditor(thing.destinationId, thing.search)
        }}
        onClose={() => setPaletteOpen(false)}
        onNavigate={(destinationId, text, searched) => {
          // The words that were typed, not the line that matched: the panel is
          // about to run the same search, and a whole paragraph finds nothing.
          changeEditor(destinationId, text ? searched : undefined)
        }}
        backend={backend ?? 'binary'}
        open={paletteOpen}
        sessionId={sessionId}
      />
    </main>
  )
}

interface WelcomeProps {
  readonly opening: boolean
  readonly error: string | null
  readonly recent: readonly string[]
  readonly openRom: (filePath?: string) => Promise<void>
  readonly openProject: (rootPath?: string) => Promise<void>
}

function Welcome({
  opening,
  error,
  openRom,
  openProject,
  recent
}: WelcomeProps): React.JSX.Element {
  return (
    <div className="welcome">
      <h1>Open a game</h1>
      <p>A pokeemerald-expansion project, or a Generation III Game Boy Advance ROM.</p>
      <div className="welcome-actions">
        <button
          className="button button--primary"
          disabled={opening}
          onClick={() => void openProject()}
        >
          {opening ? 'Opening…' : 'Open a project'}
        </button>
        <button className="button" disabled={opening} onClick={() => void openRom()}>
          {opening ? 'Opening…' : 'Open a ROM'}
        </button>
        <span>Nothing leaves this computer.</span>
      </div>
      {/* The list is also in File → Open Recent; it is here because this is the
          screen somebody is looking at when they want it. */}
      {recent.length > 0 && (
        <div className="welcome-recent">
          <h2>Recent</h2>
          <ol>
            {recent.map((filePath) => (
              <li key={filePath}>
                <button
                  className="welcome-recent__item"
                  disabled={opening}
                  onClick={() => void openRom(filePath)}
                  title={filePath}
                  type="button"
                >
                  <span>{filePath.split('/').pop()}</span>
                  <small>{filePath.replace(/\/[^/]*$/u, '')}</small>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      {error && <div className="error-card">{error}</div>}
    </div>
  )
}

interface RomDashboardProps {
  readonly rom: RomSummary
  readonly inspection: RomInspection
  readonly changeSet: ChangeSetPreview | null
  readonly working: boolean
  readonly error: string | null
  readonly previewRepair: () => Promise<void>
  readonly applyChangeSet: () => Promise<void>
}

function RomDashboard({
  rom,
  inspection,
  changeSet,
  working,
  error,
  previewRepair,
  applyChangeSet
}: RomDashboardProps): React.JSX.Element {
  const { checksum, fixedValue } = inspection.header

  return (
    <div className="dashboard">
      <div className="breadcrumb">ROM / Information</div>
      <div className="dashboard-title">
        <div>
          <h1>{rom.gameTitle || rom.fileName}</h1>
          <p>{rom.fileName}</p>
        </div>
        {rom.profile.confidence === 'header-only' ? null : (
          <span className={`confidence confidence--${rom.profile.confidence}`}>
            {rom.profile.confidence === 'verified' ? 'Verified' : 'Unsupported'}
          </span>
        )}
      </div>

      <div className="dashboard-grid">
        <article className="card">
          <h2>GBA header</h2>
          <dl className="facts">
            <div>
              <dt>Game code</dt>
              <dd>{rom.gameCode || '—'}</dd>
            </div>
            <div>
              <dt>Maker</dt>
              <dd>{rom.makerCode || '—'}</dd>
            </div>
            <div>
              <dt>Revision</dt>
              <dd>{rom.revision}</dd>
            </div>
            <div>
              <dt>File size</dt>
              <dd>{formatBytes(rom.fileSize)}</dd>
            </div>
          </dl>
        </article>

        <article className="card card--wide">
          <h2>ROM compatibility</h2>
          <strong className="profile-name">{rom.profile.name}</strong>
          <ul className="reason-list">
            {rom.profile.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          {!rom.profile.editable && (
            <div className="safety-note">
              <span>Editing unavailable</span>This ROM has not been verified for editing.
            </div>
          )}
        </article>

        <article className="card card--span">
          <div className="card-heading-row">
            <h2>Header bytes</h2>
            <span className="range-label">0xA0–0xBF</span>
          </div>
          <div className="header-fields">
            {inspection.header.fields.map((field) => (
              <div className="header-field" key={field.key}>
                <code>{formatOffset(field.offset)}</code>
                <span>{field.label}</span>
                <strong>{field.value}</strong>
                <code>{field.hex}</code>
              </div>
            ))}
          </div>
          <div className="hex-dump" aria-label="GBA header bytes from offset A0 through BF">
            {inspection.header.rows.map((row) => (
              <div key={row.offset}>
                <code>{formatOffset(row.offset)}</code>
                <code>{row.hex}</code>
                <code>{row.ascii}</code>
              </div>
            ))}
          </div>
        </article>

        <article className="card">
          <h2>Header checks</h2>
          <div className="probe-list">
            <Probe
              label="Header checksum"
              valid={checksum.valid}
              detail={
                checksum.valid
                  ? `${formatByte(checksum.stored)} matches the computed value`
                  : `Stored ${formatByte(checksum.stored)} · expected ${formatByte(checksum.computed)}`
              }
            />
            <Probe
              label="Fixed value"
              valid={fixedValue.valid}
              detail={
                fixedValue.valid
                  ? `${formatByte(fixedValue.stored)} matches the GBA header marker`
                  : `Stored ${formatByte(fixedValue.stored)} · expected ${formatByte(fixedValue.expected)}`
              }
            />
          </div>
        </article>

        <AllocationFloorCard sessionId={rom.sessionId} />

        <article className="card card--transaction">
          <div className="card-heading-row">
            <h2>Header checksum</h2>
          </div>
          {checksum.valid ? (
            <div className="integrity-note integrity-note--valid">
              <strong>No repair needed</strong>
              <span>The stored header checksum already matches the computed value.</span>
            </div>
          ) : changeSet ? (
            <ChangeSetCard
              changeSet={changeSet}
              working={working}
              applyChangeSet={applyChangeSet}
            />
          ) : (
            <div className="operation-prompt">
              <div>
                <strong>Header checksum repair</strong>
                <span>Review the checksum correction before applying it.</span>
              </div>
              <button
                className="button button--quiet"
                disabled={working}
                onClick={() => void previewRepair()}
              >
                {working ? 'Preparing…' : 'Review Changes'}
              </button>
            </div>
          )}
          {error && <div className="error-card error-card--compact">{error}</div>}
        </article>
      </div>
    </div>
  )
}

function Probe({
  label,
  valid,
  detail
}: {
  readonly label: string
  readonly valid: boolean
  readonly detail: string
}): React.JSX.Element {
  return (
    <div className="probe">
      <span className={`probe-mark probe-mark--${valid ? 'pass' : 'fail'}`}>
        {valid ? 'Pass' : 'Failed'}
      </span>
      <div>
        <strong>{label}</strong>
        <span>{detail}</span>
      </div>
    </div>
  )
}

function ChangeSetCard({
  changeSet,
  working,
  applyChangeSet
}: {
  readonly changeSet: ChangeSetPreview
  readonly working: boolean
  readonly applyChangeSet: () => Promise<void>
}): React.JSX.Element {
  return (
    <div className="change-set">
      <div className="change-set-title">
        <div>
          <strong>{changeSet.title}</strong>
          <span>
            {changeSet.patches.length} {changeSet.patches.length === 1 ? 'change' : 'changes'} ·{' '}
            {changeSet.changedByteCount} {changeSet.changedByteCount === 1 ? 'byte' : 'bytes'}
          </span>
        </div>
        <button
          className="button button--primary"
          disabled={working || !changeSet.canApply}
          onClick={() => void applyChangeSet()}
        >
          Apply
        </button>
      </div>
      {changeSet.patches.map((patch) => (
        <div className="patch-row" key={`${patch.offset}-${patch.reason}`}>
          <code>{formatOffset(patch.offset)}</code>
          <code className="patch-before">{patch.beforeHex}</code>
          <span>→</span>
          <code className="patch-after">{patch.afterHex}</code>
          <p>{patch.reason}</p>
        </div>
      ))}
      {!changeSet.canApply && (
        <div className="safety-note safety-note--inline">
          <span>Apply locked</span>
          {changeSet.blockedReason ?? 'Editing is unavailable for this ROM.'}
        </div>
      )}
    </div>
  )
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
}

function formatOffset(offset: number): string {
  return `0x${offset.toString(16).toUpperCase().padStart(6, '0')}`
}

function formatByte(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(2, '0')}`
}

export default App
