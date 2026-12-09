import type {
  ChangeSetPreview,
  ProjectEventScript,
  ProjectScriptPlace,
  ProjectScriptSearchView,
  ProjectScriptUsesView,
  MigrationSource,
  ProjectMapScriptsView,
  ProjectScriptCheckView,
  ProjectScriptImportView,
  ProjectScriptVocabularyView,
  ProjectScriptsIndexView
} from '@gen3/contracts'
import { parsePory } from '@gen3/rom-scripts'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PoryTarget } from '../shell/script-target'
import { requireStudioApi } from '../studio-api'
import { useSessionState } from '../shell/session-state'
import { useProjectTextMetrics } from '../dialogue-creator/use-project-text-metrics'
import { PoryEditor } from './PoryEditor'
import { PoryOutline } from './PoryOutline'
import {
  appendScript,
  findPiece,
  freshScriptName,
  poryTreeItems,
  renameLabel,
  replacePiece,
  type PoryPiece
} from './pory-tree'
import { ScriptNavigator } from './ScriptNavigator'
import { ScriptContext } from './ScriptContext'
import { eventKey } from './script-events'
import { record, redo, startHistory, undo } from './draft-history'

/**
 * A project's scripts, as poryscript.
 *
 * The maps are a tree beside the editor: a map opens into what its file
 * declares, and choosing one script edits that script alone — in Outline and
 * in Source — spliced back into the file, which is still the one thing
 * checked, staged and written.
 *
 * Three things a person does here, and each is a separate card because they
 * are separate decisions:
 *
 * - **Read and rewrite** a map's `scripts.pory`. The draft is compiled by the
 *   project's own `tools/poryscript` before it is staged, so the compiler's
 *   line and message appear here rather than in a failed build.
 * - **Convert** a map still on hand-written assembly. The importer's stub
 *   becomes an empty `mapscripts`; real assembly is wrapped verbatim in a
 *   `raw` block and compiles back byte-identical.
 * - **Import** a map's scripts from the binary hack. Vanilla scripts the hack
 *   reused are linked to labels the project already has; the rest are emitted.
 *   The result is shown before anything is written, problems and all.
 *
 * Every write lands as a staged change and is applied from here or from the
 * Changes panel; nothing is written on keystroke.
 */

// Every map a project has, and then some: a tree row is one button, and a
// cap at 400 left every map after Navel Rock reachable only by searching.
const VISIBLE_ROWS = 3000

type SourceFilter = 'all' | 'pory' | 'asm' | 'stub' | 'undeclared'

/** The 1-based line a `script <label> {` starts on, or null. */
function lineOfLabel(text: string, label: string): number | null {
  const lines = text.split('\n')
  const shape = new RegExp(
    `^\\s*(script|mapscripts|text|movement|mart)(\\((global|local)\\))?\\s+${label}\\b`,
    'u'
  )
  const index = lines.findIndex((line) => shape.test(line))
  return index === -1 ? null : index + 1
}

export function ProjectScriptsPanel({
  sessionId,
  version,
  target = null
}: {
  readonly sessionId: string | null
  readonly version: number
  /** An event the map asked to open here, by position; null when opened from the sidebar. */
  readonly target?: PoryTarget | null
}): React.JSX.Element {
  const [index, setIndex] = useState<ProjectScriptsIndexView | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Kept across a tab switch: the search, the filter and (per project) the
  // open map's scripts. The draft in the editor is not -- leaving with one
  // unapplied already asks whether to discard it.
  const [query, setQuery] = useSessionState('project.scripts.query', '')
  const [filter, setFilter] = useSessionState<SourceFilter>('project.scripts.filter', 'all')
  const [selectedName, setSelectedName] = useSessionState<string | null>(
    `project.scripts.selected:${sessionId ?? ''}`,
    null
  )
  const [view, setView] = useState<ProjectMapScriptsView | null>(null)
  // The draft and its undo history: every hand that changes the text —
  // typing, the Outline's forms, Add step, Revert — goes through `setDraft`,
  // so Ctrl+Z takes back whichever it was.
  const [history, setHistory] = useState(() => startHistory(''))
  const draft = history.present
  const setDraft = useCallback(
    (
      next: string | ((current: string) => string),
      options: { readonly fold?: boolean } = {}
    ): void =>
      setHistory((current) =>
        record(
          current,
          typeof next === 'function' ? next(current.present) : next,
          Date.now(),
          options
        )
      ),
    []
  )
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  /**
   * Events of this map to point at other scripts, held with the draft and
   * staged with it: a script given to someone, or a rename the events follow.
   */
  const [eventEdits, setEventEdits] = useState<ReadonlyMap<string, ProjectEventScript>>(
    () => new Map()
  )
  /** Where the chosen script is named elsewhere, for Used by and for a rename's check. */
  const [uses, setUses] = useState<ProjectScriptUsesView | null>(null)
  /** Something go-to could not open, said under the heading while that script is chosen. */
  const [noticed, setNoticed] = useState<{ readonly about: string; readonly text: string } | null>(
    null
  )
  /** A line to show once the map it is in has loaded, from a jump to another map. */
  const pendingJump = useRef<{ readonly map: string; readonly line: number } | null>(null)
  const [busy, setBusy] = useState(false)
  /** The compiler's answer for one exact draft; shown only while that draft is current. */
  const [check, setCheck] = useState<{
    readonly text: string
    readonly result: ProjectScriptCheckView
  } | null>(null)
  const [vocabulary, setVocabulary] = useState<ProjectScriptVocabularyView | null>(null)
  /** The target still to act on once the map it names has loaded. */
  const [pendingTarget, setPendingTarget] = useState<PoryTarget | null>(null)
  /** The `.pory` as "give a script" left it, so the focus line is found in it. */
  const [assignedText, setAssignedText] = useState<string | null>(null)
  // Remembered with the selection: the shell keeps the last map jump after it
  // arrives, and a fresh `null` here would replay it on every return and
  // overrule the map you had moved on to since.
  const [seenTarget, setSeenTarget] = useSessionState<PoryTarget | null>(
    `project.scripts.seenTarget:${sessionId ?? ''}`,
    null
  )
  /** The declaration chosen in the tree, by name; null edits the whole file. */
  const [focusName, setFocusName] = useSessionState<string | null>(
    `project.scripts.focus:${sessionId ?? ''}`,
    null
  )
  const [treeOpen, setTreeOpen] = useState(true)
  /** The script last open on each map, so coming back to one lands where you were. */
  const [lastFocus, setLastFocus] = useSessionState<Readonly<Record<string, string | null>>>(
    `project.scripts.lastFocus:${sessionId ?? ''}`,
    {}
  )
  /** Lines of the project's scripts that contain the search, a beat after typing stops. */
  const [found, setFound] = useState<ProjectScriptSearchView | null>(null)
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** A compiler error's line, clicked under the editor; moves the caret there. */
  const [errorJump, setErrorJump] = useState<{ line: number; seq: number } | null>(null)
  const [mode, setMode] = useSessionState<'outline' | 'source'>('project.scripts.mode', 'outline')
  const textMetrics = useProjectTextMetrics(sessionId ?? null)

  // A new target from the map: select its map now. Derived during render
  // rather than in an effect — the React pattern for reacting to a prop.
  if (target !== seenTarget && index !== null) {
    setSeenTarget(target)
    if (target !== null) {
      const map = index.maps.find(
        (entry) => entry.group === target.group && entry.number === target.number
      )
      if (map !== undefined) {
        setSelectedName(map.name)
        setPendingTarget(target)
        setAssignedText(null)
        // Arriving from an event opens its script alone; an event with no
        // script yet, or a map's own level scripts, opens the whole file.
        setFocusName(target.label)
        setTreeOpen(true)
      }
    }
  }

  const [source, setSource] = useState<MigrationSource | null>(null)
  const [chosenKeys, setChosenKeys] = useState<readonly string[]>([])
  const [overwrite, setOverwrite] = useState(false)
  const [importPlan, setImportPlan] = useState<ProjectScriptImportView | null>(null)
  const [shownSource, setShownSource] = useState<string | null>(null)

  const api = requireStudioApi

  useEffect(() => {
    if (!sessionId) return () => undefined
    let cancelled = false
    void api()
      .readProjectScriptsIndex(sessionId)
      .then((result) => {
        if (cancelled) return
        setIndex(result)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : 'Reading the project’s scripts failed.')
        }
      })
    return () => {
      cancelled = true
    }
  }, [api, sessionId, version])

  useEffect(() => {
    if (!sessionId || selectedName === null) return () => undefined
    let cancelled = false
    void api()
      .readProjectMapScripts(sessionId, selectedName)
      .then((result) => {
        if (cancelled) return
        setView(result)
        // A file read afresh starts its own history: undo never reaches
        // back into another map, or past what is on disk.
        setHistory(startHistory(result.text))
        setEventEdits(new Map())
        const jump = pendingJump.current
        if (jump !== null && jump.map === result.map) {
          pendingJump.current = null
          setMode('source')
          setErrorJump((current) => ({ line: jump.line, seq: (current?.seq ?? 0) + 1 }))
        }
        setPreview(null)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Reading the map failed.')
      })
    return () => {
      cancelled = true
    }
  }, [api, sessionId, selectedName, version, setMode])

  const needle = query.trim()
  useEffect(() => {
    if (!sessionId || needle.length < 3) return
    let live = true
    const timer = setTimeout(() => {
      void api()
        .searchProjectScripts({ sessionId, query: needle })
        .then((result) => {
          if (live) setFound(result)
        })
        .catch(() => undefined)
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, sessionId, needle, version])
  const shownFound = found !== null && needle.length >= 3 && found.query === needle ? found : null

  const targetMap = useMemo(
    () =>
      pendingTarget === null || index === null
        ? null
        : (index.maps.find(
            (entry) => entry.group === pendingTarget.group && entry.number === pendingTarget.number
          ) ?? null),
    [pendingTarget, index]
  )
  const targetIsHere = view !== null && targetMap !== null && targetMap.name === view.map
  const focusLine = useMemo(() => {
    if (!targetIsHere || pendingTarget === null || pendingTarget.label === null || view === null)
      return null
    return lineOfLabel(assignedText ?? view.text, pendingTarget.label)
  }, [targetIsHere, pendingTarget, view, assignedText])

  // Completion needs the project's constants once; they do not change while
  // editing, and the headers are large enough to read only when asked.
  useEffect(() => {
    if (!sessionId || vocabulary !== null || view?.source !== 'pory') return
    let cancelled = false
    void api()
      .readProjectScriptVocabulary(sessionId)
      .then((result) => {
        if (!cancelled) setVocabulary(result)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [api, sessionId, view, vocabulary])

  // Compile the current draft against the project's own poryscript, right
  // now rather than after the usual pause. Ctrl/Cmd+S inside the editor and
  // the debounce below both land here, so a save and a lull in typing report
  // the same way.
  const runCheck = useCallback(
    (text: string): void => {
      if (!sessionId) return
      void api()
        .checkProjectScript({ sessionId, text })
        .then((result) => setCheck({ text, result }))
        .catch(() => undefined)
    },
    [api, sessionId]
  )

  // Compile as you type, a beat after typing stops. The result is a line and
  // a message, or a clean bill; nothing is staged by this.
  useEffect(() => {
    if (!sessionId || view === null || view.source !== 'pory' || draft === view.text) return
    if (checkTimer.current !== null) clearTimeout(checkTimer.current)
    const text = draft
    checkTimer.current = setTimeout(() => runCheck(text), 600)
    return () => {
      if (checkTimer.current !== null) clearTimeout(checkTimer.current)
    }
  }, [runCheck, sessionId, draft, view])
  const currentCheck =
    check !== null && check.text === draft && view !== null && draft !== view.text
      ? check.result
      : null

  /** Ctrl/Cmd+S in the editor: check now instead of waiting on the debounce. */
  const saveCheck = useCallback((): void => {
    if (checkTimer.current !== null) clearTimeout(checkTimer.current)
    runCheck(draft)
  }, [runCheck, draft])

  const giveScript = useCallback(async (): Promise<void> => {
    if (!sessionId || pendingTarget === null || view === null) return
    // A target with no event is a map's own level script: there is a label to
    // read and nothing to offer a script to.
    if (pendingTarget.kind === undefined || pendingTarget.index === undefined) return
    setBusy(true)
    setError(null)
    try {
      const result = await api().previewProjectScriptAssign({
        sessionId,
        map: view.map,
        kind: pendingTarget.kind,
        index: pendingTarget.index
      })
      setDraft(result.text, { fold: false })
      setPreview(result.change)
      setAssignedText(result.text)
      setPendingTarget({ ...pendingTarget, label: result.label })
      setFocusName(result.label)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Preparing the script failed.')
    } finally {
      setBusy(false)
    }
  }, [api, sessionId, pendingTarget, view, setFocusName, setDraft])

  const rows = useMemo(() => {
    if (index === null) return []
    const needle = query.trim().toLowerCase()
    const shown = index.maps
      .filter((map) => {
        if (filter === 'pory') return map.source === 'pory'
        if (filter === 'asm') return map.source === 'asm' && !map.stub
        if (filter === 'stub') return map.stub
        if (filter === 'undeclared') return map.undeclared > 0
        return true
      })
      .filter(
        (map) =>
          needle === '' ||
          map.name.toLowerCase().includes(needle) ||
          map.id.toLowerCase().includes(needle)
      )
      .slice(0, VISIBLE_ROWS)
    // The map being edited is always listed, first when the search or the
    // cap would hide it: arriving from Route 102 must not open a tree that
    // stops at Navel Rock.
    const chosen = index.maps.find((map) => map.name === selectedName)
    return chosen === undefined || shown.includes(chosen) ? shown : [chosen, ...shown]
  }, [index, query, filter, selectedName])

  const dirty =
    view !== null && view.status === 'ready' && (draft !== view.text || eventEdits.size > 0)
  const parsed = useMemo(() => parsePory(draft), [draft])
  const treeItems = useMemo(
    () => (view === null || view.source !== 'pory' ? [] : poryTreeItems(draft, view.map, parsed)),
    [draft, view, parsed]
  )
  // Where the piece being typed in was left by its last edit. Half a line —
  // `msgbox(` not yet closed — throws the parser off: it either loses the
  // script or runs it on to the end of the file, and a lookup by name would
  // then drop the person into the whole file mid-word. The splice knows
  // exactly where it put the text, so for the draft it produced — and only
  // that draft — it is the answer, ahead of the parser.
  const [pieceHint, setPieceHint] = useState<{
    readonly piece: PoryPiece
    readonly draft: string
  } | null>(null)
  const piece = useMemo(() => {
    if (focusName === null || view === null || view.source !== 'pory') return null
    if (pieceHint !== null && pieceHint.draft === draft && pieceHint.piece.name === focusName)
      return pieceHint.piece
    return findPiece(draft, focusName, parsed)
  }, [focusName, view, draft, parsed, pieceHint])
  const pieceLines =
    piece === null ? 0 : draft.slice(piece.span.start, piece.span.end).split('\n').length
  /** A file line as a line of the piece shown, or null when it is outside it. */
  const localLine = (line: number | null): number | null => {
    if (line === null || piece === null) return line
    const local = line - piece.firstLine + 1
    return local >= 1 && local <= pieceLines ? local : null
  }

  // Lines here are the file's, as the compiler counts them. One outside the
  // script being shown opens the whole file so the jump has somewhere to land.
  const pieceRange =
    piece === null ? null : { first: piece.firstLine, last: piece.firstLine + pieceLines - 1 }
  const jumpToError = useCallback(
    (line: number): void => {
      if (pieceRange !== null && (line < pieceRange.first || line > pieceRange.last))
        setFocusName(null)
      setErrorJump((current) => ({ line, seq: (current?.seq ?? 0) + 1 }))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pieceRange?.first, pieceRange?.last, setFocusName]
  )

  const canUndo = history.past.length > 0
  const canRedo = history.future.length > 0
  const stepHistory = (direction: 'undo' | 'redo'): void => {
    setHistory(direction === 'undo' ? undo : redo)
    setPreview(null)
  }
  // Ctrl/Cmd+Z, Shift+Z and Y anywhere in the draft's editors are the
  // draft's. They are always taken here: the textarea's own undo does not
  // survive text set from code, and letting the key through would reach the
  // app's undo, which takes back an *applied* change to the project.
  const onHistoryKey = (event: React.KeyboardEvent): void => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return
    const key = event.key.toLowerCase()
    // Ctrl/Cmd+S checks the draft now, in Outline as in Source; the app's
    // own save has nothing to do for a project.
    if (key === 's' && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      saveCheck()
      return
    }
    // Ctrl/Cmd+Shift+O: the steps or the source, whichever is not showing.
    if (key === 'o' && event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      setMode(mode === 'outline' ? 'source' : 'outline')
      return
    }
    const wantsRedo = (key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)
    if (key !== 'z' && !wantsRedo) return
    event.preventDefault()
    event.stopPropagation()
    if (wantsRedo ? canRedo : canUndo) stepHistory(wantsRedo ? 'redo' : 'undo')
  }

  // The map's events as they will be once the draft is staged.
  const events = useMemo(
    () =>
      (view?.events ?? []).map((event) => {
        const edit = eventEdits.get(eventKey(event))
        if (edit === undefined) return event
        return { ...event, script: edit.script === '0x0' ? null : edit.script }
      }),
    [view, eventEdits]
  )
  const assignEvent = (event: (typeof events)[number], script: string | null): void => {
    const original = view?.events?.find((entry) => eventKey(entry) === eventKey(event))
    const next = new Map(eventEdits)
    if ((original?.script ?? null) === script) next.delete(eventKey(event))
    else
      next.set(eventKey(event), { kind: event.kind, index: event.index, script: script ?? '0x0' })
    setEventEdits(next)
    setPreview(null)
  }

  const chosenName = piece?.kind === 'raw' ? null : (piece?.name ?? null)
  useEffect(() => {
    if (!sessionId || chosenName === null) return
    let live = true
    void api()
      .findProjectScriptUses({ sessionId, label: chosenName })
      .then((result) => {
        if (live) setUses(result)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [api, sessionId, chosenName, version])
  const noticeKey = `${selectedName ?? ''}:${focusName ?? ''}`
  const notice = noticed !== null && noticed.about === noticeKey ? noticed.text : null
  const setNotice = (text: string): void => setNoticed({ about: noticeKey, text })

  const renameChosen = (next: string): string | null => {
    if (piece === null || view === null) return null
    if (treeItems.some((item) => item.name === next))
      return `Something in this file is already called ${next}.`
    if (uses === null || uses.label !== piece.name)
      return 'Still finding what names it; try again in a moment.'
    const elsewhere = uses.uses.filter(
      (place) => place.file !== view.file && place.file !== `data/maps/${view.map}/map.json`
    )
    if (elsewhere.length > 0) {
      const where = elsewhere
        .slice(0, 3)
        .map((place) => place.map ?? place.file)
        .join(', ')
      return `${elsewhere.length} other ${elsewhere.length === 1 ? 'place names' : 'places name'} it (${where}${elsewhere.length > 3 ? ', …' : ''}), which renaming here would break. Rename it there too, or keep this name.`
    }
    setDraft(renameLabel(draft, piece.name, next), { fold: false })
    const followed = new Map(eventEdits)
    for (const event of events)
      if (event.script === piece.name)
        followed.set(eventKey(event), { kind: event.kind, index: event.index, script: next })
    setEventEdits(followed)
    setPieceHint(null)
    setFocusName(next)
    setPreview(null)
    return null
  }

  /** Opens another map at a label, or at a line of its file. */
  const openInMap = (map: string, label: string | null, line: number | null): void => {
    if (map !== selectedName) {
      if (dirty && view !== null && !window.confirm(`Discard the unstaged changes to ${view.map}?`))
        return
      if (selectedName !== null) setLastFocus({ ...lastFocus, [selectedName]: focusName })
      setSelectedName(map)
      setTreeOpen(true)
      setPendingTarget(null)
    }
    setFocusName(label)
    if (line === null) return
    if (map === selectedName) {
      setMode('source')
      setErrorJump((current) => ({ line, seq: (current?.seq ?? 0) + 1 }))
    } else pendingJump.current = { map, line }
  }

  /** Go to a label: in this file, in another map's, or say where it lives. */
  const goTo = async (label: string): Promise<void> => {
    if (treeItems.some((item) => item.name === label)) {
      setFocusName(label)
      setPendingTarget(null)
      return
    }
    if (!sessionId) return
    const found = await api().findProjectScriptUses({ sessionId, label })
    const declared = found.declared
    if (declared === null) {
      setNotice(`Nothing in the project declares ${label}.`)
      return
    }
    if (declared.map !== null && declared.file.endsWith('.pory'))
      openInMap(declared.map, label, null)
    else if (declared.map !== null) openInMap(declared.map, null, declared.line)
    else
      setNotice(
        `${label} is in ${declared.file}, line ${declared.line} — a shared file this workspace does not open.`
      )
  }

  const goToPlace = (place: ProjectScriptPlace): void => {
    if (place.map === null) {
      setNotice(`${place.file}, line ${place.line} — a shared file this workspace does not open.`)
      return
    }
    openInMap(place.map, null, place.line > 0 ? place.line : null)
  }

  const selectMap = (name: string): void => {
    if (name === selectedName) return
    if (dirty && view !== null && !window.confirm(`Discard the unstaged changes to ${view.map}?`))
      return
    if (selectedName !== null) setLastFocus({ ...lastFocus, [selectedName]: focusName })
    setSelectedName(name)
    setFocusName(lastFocus[name] ?? null)
    setTreeOpen(true)
    setPendingTarget(null)
  }

  const newScript = (): void => {
    if (view === null) return
    const name = freshScriptName(view.map, new Set(treeItems.map((item) => item.name)))
    setDraft(appendScript(draft, name), { fold: false })
    setPreview(null)
    setFocusName(name)
    setMode('outline')
  }

  const stageWrite = useCallback(async (): Promise<void> => {
    if (!sessionId || view === null) return
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await api().previewProjectScriptWrite({
          sessionId,
          map: view.map,
          text: draft,
          events: [...eventEdits.values()]
        })
      )
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Checking the script failed.')
    } finally {
      setBusy(false)
    }
  }, [api, sessionId, view, draft, eventEdits])

  const stageConvert = useCallback(async (): Promise<void> => {
    if (!sessionId || view === null) return
    setBusy(true)
    setError(null)
    try {
      setPreview(await api().previewProjectScriptConvert({ sessionId, map: view.map }))
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Planning the conversion failed.')
    } finally {
      setBusy(false)
    }
  }, [api, sessionId, view])

  const apply = useCallback(
    async (change: ChangeSetPreview): Promise<void> => {
      if (!sessionId) return
      setBusy(true)
      setError(null)
      try {
        await api().applyChangeSet(sessionId, change.id)
        setPreview(null)
        setImportPlan(null)
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [api, sessionId]
  )

  const openSource = useCallback(async (): Promise<void> => {
    if (!sessionId) return
    setBusy(true)
    setError(null)
    try {
      const opened = await api().openMigrationSource(sessionId)
      if (opened) {
        setSource(opened)
        setChosenKeys([])
        setImportPlan(null)
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Opening the ROM failed.')
    } finally {
      setBusy(false)
    }
  }, [api, sessionId])

  const planImport = useCallback(async (): Promise<void> => {
    if (!sessionId || source === null || chosenKeys.length === 0) return
    setBusy(true)
    setError(null)
    try {
      setImportPlan(
        await api().planProjectScriptImport({
          sessionId,
          romPath: source.romPath,
          mapKeys: [...chosenKeys],
          overwrite
        })
      )
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Planning the import failed.')
    } finally {
      setBusy(false)
    }
  }, [api, sessionId, source, chosenKeys, overwrite])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to edit its scripts.</p>
      </div>
    )
  }
  if (index !== null && index.status === 'unavailable') {
    return (
      <div className="entity-empty-state">
        <p>{index.reason}</p>
      </div>
    )
  }

  // What was staged, and the one button that writes it: shown in the bar
  // under whichever editor staged it.
  const isStaged = preview !== null && preview.canApply
  const staged =
    preview === null ? null : (
      <div className={`script-actions__staged${preview.canApply ? '' : ' is-blocked'}`}>
        <span className="script-actions__staged-text">
          {preview.canApply
            ? `Staged: ${(preview.files ?? []).map((file) => file.path).join(', ')}`
            : (preview.blockedReason ?? 'Nothing to apply')}
        </span>
        {preview.canApply ? (
          <button
            className="script-actions__button is-primary"
            disabled={busy}
            onClick={() => void apply(preview)}
            type="button"
          >
            Apply
          </button>
        ) : null}
      </div>
    )

  const importable = source?.maps.filter((map) => map.importedAs !== null) ?? []
  const toggleKey = (key: string): void =>
    setChosenKeys((current) =>
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]
    )

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Scripts</h2>
        <p className="scripts-heading__sub">
          {index === null
            ? 'Reading every map’s script file…'
            : `${index.maps.filter((map) => map.source === 'pory').length} of ${index.maps.length} maps are written in poryscript` +
              (index.install.complete && index.install.version
                ? ` · poryscript ${index.install.version}`
                : '')}
        </p>
      </div>
      {index !== null && !index.install.complete ? (
        // Not a footnote: until this is fixed, what is written here does not
        // reach the game.
        <div className="script-install-warning" role="note">
          <strong>poryscript is not fully set up in this project.</strong> Scripts written here will
          not reach the game until it is:
          <ul>
            {index.install.missing.map((missing) => (
              <li key={missing}>{missing}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <div className="scripts-workbench">
        <ScriptNavigator
          dirty={dirty}
          focus={piece?.name ?? null}
          items={treeItems}
          maps={rows}
          onFocus={(name) => {
            setFocusName(name)
            setPendingTarget(null)
          }}
          onNewScript={view !== null && view.source === 'pory' ? newScript : null}
          onSelectMap={selectMap}
          onToggleOpen={() => setTreeOpen((current) => !current)}
          found={shownFound}
          mapsMatch={rows.some(
            (map) =>
              map.name.toLowerCase().includes(needle.toLowerCase()) ||
              map.id.toLowerCase().includes(needle.toLowerCase())
          )}
          onOpenFound={(place) => {
            if (place.map === null) {
              setNotice(
                `${place.file}, line ${place.line} — a shared file this workspace does not open.`
              )
              return
            }
            // A line in a map's script opens that script; one the reader could
            // not place opens the file at the line.
            if (place.script !== null && place.file.endsWith('.pory'))
              openInMap(place.map, place.script, null)
            else openInMap(place.map, null, place.line)
          }}
          open={treeOpen}
          selectedName={selectedName}
          toolbar={
            <>
              <input
                aria-label="Find a map"
                className="learn__search"
                onChange={(event) => setQuery(event.target.value)}
                placeholder="ExampleTown, MAP_ROUTE1"
                type="search"
                value={query}
              />
              <select
                aria-label="Show"
                onChange={(event) => setFilter(event.target.value as SourceFilter)}
                value={filter}
              >
                <option value="all">All maps</option>
                <option value="pory">Poryscript</option>
                <option value="asm">Hand-written assembly</option>
                <option value="stub">Empty (stub)</option>
                <option value="undeclared">Naming a missing script</option>
              </select>
            </>
          }
          view={
            view === null
              ? null
              : {
                  ...view,
                  // Run by as it will be once staged, so the tree agrees with
                  // what the script's heading says.
                  references: events
                    .filter((event) => event.script !== null)
                    .map((event) => ({
                      kind: event.kind,
                      index: event.index,
                      localId: event.localId,
                      script: event.script as string,
                      declared: true
                    }))
                }
          }
        />
        <div className="scripts-workbench__editor" onKeyDownCapture={onHistoryKey}>
          {view === null || view.status !== 'ready' ? (
            <div className="scripts-workbench__empty">
              <h3>Pick a map</h3>
              <p>Choose a map on the left to read its scripts as the steps they take.</p>
              <p>
                Or search for something somebody says: the search above the maps finds it in every
                script.
              </p>
              <p>From the map, an event’s Script button opens its script here directly.</p>
            </div>
          ) : null}
          {view !== null && view.status === 'ready' && (
            <section className="card card--wide">
              <div className="scripts-workbench__head">
                <h3>
                  {piece === null ? (
                    view.map
                  ) : (
                    <>
                      <button
                        className="scripts-workbench__crumb"
                        onClick={() => setFocusName(null)}
                        title="Show the whole file"
                        type="button"
                      >
                        {view.map}
                      </button>
                      <span aria-hidden className="scripts-workbench__sep">
                        ›
                      </span>
                      <span title={piece.name}>{piece.name}</span>
                    </>
                  )}
                </h3>
                {piece !== null ? (
                  <button
                    className="button button--quiet"
                    onClick={() => setFocusName(null)}
                    type="button"
                  >
                    Whole file
                  </button>
                ) : null}
              </div>
              <p
                className="scripts-workbench__file"
                title={
                  view.source === 'pory' && view.incGenerated
                    ? 'Its scripts.inc is made from this file by the build; edit this one.'
                    : undefined
                }
              >
                {view.file ?? 'This map has no script file.'}
              </p>
              {piece !== null && piece.kind === 'script' && view.source === 'pory' ? (
                <ScriptContext
                  events={events}
                  key={piece.name}
                  file={view.file}
                  mapName={view.map}
                  name={piece.name}
                  onAssign={assignEvent}
                  onGoTo={goToPlace}
                  onRename={renameChosen}
                  uses={uses !== null && uses.label === piece.name ? uses.uses : null}
                />
              ) : null}
              {notice !== null ? <p className="script-notice">{notice}</p> : null}
              {view.references.some((reference) => !reference.declared) && (
                <ul className="crud-command-note">
                  {view.references
                    .filter((reference) => !reference.declared)
                    .map((reference) => (
                      <li key={`${reference.kind}-${reference.index}`}>
                        {reference.kind} {reference.index}
                        {reference.localId ? ` (${reference.localId})` : ''} → {reference.script}
                        {' — not declared anywhere'}
                      </li>
                    ))}
                </ul>
              )}
              {targetIsHere &&
                pendingTarget !== null &&
                pendingTarget.label === null &&
                pendingTarget.kind !== undefined &&
                (view.source === 'pory' || view.stub) && (
                  <p className="crud-command-note">
                    {pendingTarget.title} runs no script yet.{' '}
                    <button disabled={busy} onClick={() => void giveScript()} type="button">
                      Give it a script
                    </button>
                  </p>
                )}
              {focusName !== null && piece === null && view.source === 'pory' ? (
                <p className="crud-command-note">
                  {focusName} is not in this file any more, so the whole file is shown.
                </p>
              ) : null}
              {view.source === 'pory' ? (
                <>
                  {/* One draft, two ways to read it: the steps a script takes, or
                  the poryscript they are written in. */}
                  <div
                    className="pory-mode"
                    role="tablist"
                    aria-label="How to show this map's scripts"
                  >
                    {(['outline', 'source'] as const).map((option) => (
                      <button
                        aria-selected={mode === option}
                        className={mode === option ? 'pory-mode__tab is-active' : 'pory-mode__tab'}
                        key={option}
                        onClick={() => setMode(option)}
                        role="tab"
                        title="Ctrl+Shift+O switches between them"
                        type="button"
                      >
                        {option === 'outline' ? 'Outline' : 'Source'}
                      </button>
                    ))}
                  </div>
                  {mode === 'outline' ? (
                    <PoryOutline
                      focusLabel={targetIsHere ? (pendingTarget?.label ?? null) : null}
                      metrics={textMetrics}
                      only={piece?.name ?? null}
                      onGoTo={(label) => void goTo(label)}
                      onChange={(next) => {
                        setDraft(next)
                        setPreview(null)
                      }}
                      onShowSource={(offset) => {
                        setMode('source')
                        jumpToError(draft.slice(0, offset).split('\n').length)
                      }}
                      sessionId={sessionId}
                      value={draft}
                      vocabulary={vocabulary}
                    />
                  ) : (
                    <PoryEditor
                      context={
                        piece === null
                          ? null
                          : draft.slice(0, piece.span.start) + draft.slice(piece.span.end)
                      }
                      errorLine={localLine(
                        currentCheck !== null && !currentCheck.ok ? currentCheck.line : null
                      )}
                      firstLine={piece?.firstLine ?? 1}
                      focusLine={localLine(focusLine)}
                      jumpRequest={
                        errorJump === null || piece === null
                          ? errorJump
                          : localLine(errorJump.line) === null
                            ? null
                            : { line: localLine(errorJump.line) as number, seq: errorJump.seq }
                      }
                      // A piece and the whole file are different texts: remount
                      // rather than carry a caret and scroll across.
                      key={piece?.name ?? '(file)'}
                      // One script is short; its editor need not be a page tall.
                      minRows={piece === null ? 14 : 6}
                      onChange={(next) => {
                        if (piece === null) {
                          setDraft(next)
                        } else {
                          const written = replacePiece(draft, piece, next)
                          setDraft(written.source)
                          setPieceHint({
                            draft: written.source,
                            piece: {
                              ...piece,
                              name: written.name,
                              span: { start: piece.span.start, end: piece.span.start + next.length }
                            }
                          })
                          if (written.name !== piece.name) setFocusName(written.name)
                        }
                        setPreview(null)
                      }}
                      onSave={saveCheck}
                      sessionId={sessionId}
                      value={piece === null ? draft : draft.slice(piece.span.start, piece.span.end)}
                      vocabulary={vocabulary}
                    />
                  )}
                  {currentCheck !== null && !currentCheck.ok && (
                    <p className="script-error" role="alert">
                      {currentCheck.line === null ? (
                        currentCheck.message
                      ) : (
                        <button
                          className="script-error__jump"
                          onClick={() => jumpToError(currentCheck.line as number)}
                          title="Move the caret to this line"
                          type="button"
                        >
                          Line {currentCheck.line}
                          {piece !== null && localLine(currentCheck.line) === null
                            ? ', elsewhere in the file'
                            : ''}
                        </button>
                      )}
                      {currentCheck.line === null ? null : (
                        <span className="script-error__message">{currentCheck.message}</span>
                      )}
                    </p>
                  )}
                  {view.problems.length > 0 && (
                    <p className="crud-command-note script-text-error">
                      {view.problems
                        .map((problem) => `line ${problem.line}: ${problem.message}`)
                        .join('; ')}
                    </p>
                  )}
                  {/* One bar for the draft: where it stands on the left, what
                      to do with it on the right. It stays in view at the
                      bottom, so a long script never hides its own save. */}
                  <div className="script-actions">
                    <p className="script-actions__state">
                      <span
                        aria-hidden
                        className={`script-actions__dot is-${
                          !dirty
                            ? 'clean'
                            : isStaged
                              ? 'ok'
                              : currentCheck === null
                                ? 'pending'
                                : currentCheck.ok
                                  ? 'ok'
                                  : 'problem'
                        }`}
                      />
                      {!dirty
                        ? 'No changes'
                        : isStaged
                          ? 'Staged and compiled · not written yet'
                          : currentCheck === null
                            ? 'Unstaged changes · checking…'
                            : currentCheck.ok
                              ? 'Unstaged changes · compiles'
                              : 'Unstaged changes · does not compile'}
                    </p>
                    <div className="script-actions__controls">
                      <span className="script-actions__history">
                        <button
                          aria-label="Undo"
                          className="script-actions__button is-icon"
                          disabled={!canUndo}
                          onClick={() => stepHistory('undo')}
                          title="Undo (Ctrl+Z)"
                          type="button"
                        >
                          ↶
                        </button>
                        <button
                          aria-label="Redo"
                          className="script-actions__button is-icon"
                          disabled={!canRedo}
                          onClick={() => stepHistory('redo')}
                          title="Redo (Ctrl+Shift+Z)"
                          type="button"
                        >
                          ↷
                        </button>
                      </span>
                      <select
                        aria-label="Insert an example"
                        className="script-actions__examples"
                        onChange={(event) => {
                          const example = index?.examples[Number(event.target.value)]
                          if (example === undefined) return
                          const text = example.text.replace(/\{\{MAP\}\}/gu, view.map)
                          setDraft((current) => `${current.replace(/\s+$/u, '')}\n\n${text}`)
                          setPreview(null)
                          event.target.value = ''
                        }}
                        value=""
                      >
                        <option value="">Insert an example…</option>
                        {(index?.examples ?? []).map((example, position) => (
                          <option key={example.title} title={example.description} value={position}>
                            {example.title}
                          </option>
                        ))}
                      </select>
                      <button
                        className="script-actions__button"
                        disabled={busy || !dirty}
                        onClick={() => {
                          setDraft(view.text, { fold: false })
                          setEventEdits(new Map())
                        }}
                        title="Throw away every change to this file since it was read"
                        type="button"
                      >
                        Revert
                      </button>
                      <button
                        // Once staged, Apply is the next step; this only restages.
                        className={`script-actions__button${isStaged ? '' : ' is-primary'}`}
                        disabled={busy || !dirty}
                        onClick={() => void stageWrite()}
                        title="Compile the whole file with the project's poryscript, then stage it"
                        type="button"
                      >
                        Check and stage
                      </button>
                    </div>
                    {staged}
                  </div>
                </>
              ) : view.source === 'asm' ? (
                <>
                  <div className="script-convert">
                    <div className="script-convert__words">
                      <strong>
                        {view.stub
                          ? `${view.map} has no scripts yet.`
                          : `${view.map} is still hand-written assembly.`}
                      </strong>
                      <p>
                        {view.stub
                          ? 'Convert it to poryscript to start writing its scripts here.'
                          : 'Convert it to poryscript to edit its scripts here as steps. Nothing about how it plays changes: the assembly is carried over as it is and builds to the same bytes, and what people say on this map can already be edited from the map.'}
                      </p>
                    </div>
                    <button
                      className="script-actions__button is-primary"
                      disabled={busy}
                      onClick={() => void stageConvert()}
                      type="button"
                    >
                      Convert to poryscript
                    </button>
                  </div>
                  {staged !== null ? <div className="script-actions">{staged}</div> : null}
                  {view.stub ? null : (
                    <details className="script-asm">
                      <summary>The assembly, {view.text.split('\n').length} lines</summary>
                      <pre className="script-source">{view.text}</pre>
                    </details>
                  )}
                </>
              ) : null}
            </section>
          )}
        </div>
      </div>

      <section className="card card--wide script-import">
        <h3>Import from a ROM</h3>
        <p className="script-import__about">
          Brings a map’s scripts across from the binary hack as poryscript. Scripts the hack reuses
          from vanilla are linked to labels this project already has; the rest are emitted and shown
          here before anything is written. Only maps the map importer has already brought across can
          be chosen.
        </p>
        <div className="crud-actions">
          <button
            className="script-actions__button"
            disabled={busy}
            onClick={() => void openSource()}
            type="button"
          >
            {source === null ? 'Open ROM…' : `ROM: ${source.title} (change)`}
          </button>
          {source !== null && (
            <>
              <label className="checkbox-label">
                <input
                  checked={overwrite}
                  onChange={(event) => setOverwrite(event.target.checked)}
                  type="checkbox"
                />
                Replace scripts a map already has
              </label>
              <button
                className="script-actions__button is-primary"
                disabled={busy || chosenKeys.length === 0}
                onClick={() => void planImport()}
                type="button"
              >
                Plan import ({chosenKeys.length})
              </button>
            </>
          )}
        </div>
        {source !== null && (
          <div className="learn__results" style={{ maxHeight: '18rem', overflow: 'auto' }}>
            <table className="crud-table">
              <thead>
                <tr>
                  <th />
                  <th>ROM map</th>
                  <th>Project map</th>
                </tr>
              </thead>
              <tbody>
                {importable.map((map) => {
                  const key = `${map.group}.${map.number}`
                  return (
                    <tr key={key} onClick={() => toggleKey(key)}>
                      <td>
                        <input
                          checked={chosenKeys.includes(key)}
                          onChange={() => toggleKey(key)}
                          type="checkbox"
                        />
                      </td>
                      <td>
                        {key} {map.name}
                      </td>
                      <td>{map.importedAs}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {importPlan !== null && (
          <div>
            <p className="crud-command-note">
              {importPlan.vanillaLinking
                ? 'Vanilla scripts were linked by label.'
                : 'No vanilla ROM and linker map were found, so every script was emitted.'}{' '}
              {importPlan.alignment
                .map((entry) => `${entry.label} ${entry.resolved}/${entry.total}`)
                .join(' · ')}
            </p>
            <ul className="crud-command-note">
              {importPlan.maps.map((map) => (
                <li key={map.key}>
                  <strong>{map.mapName}</strong>: {map.status}
                  {map.status === 'ready'
                    ? ` — ${map.events} events, ${map.blocksLinked} scripts linked, ${map.blocksEmitted} emitted (${map.commandsEmitted} commands)`
                    : ` — ${map.reason}`}
                  {map.status === 'ready' && (
                    <button
                      onClick={() => setShownSource(shownSource === map.key ? null : map.key)}
                      style={{ marginLeft: '0.5rem' }}
                      type="button"
                    >
                      {shownSource === map.key ? 'Hide poryscript' : 'Show poryscript'}
                    </button>
                  )}
                  {map.problems.map((problem) => (
                    <div className="script-text-error" key={problem}>
                      {problem}
                    </div>
                  ))}
                  {map.notes.map((note) => (
                    <div key={note}>{note}</div>
                  ))}
                  {shownSource === map.key && (
                    <pre className="script-source" style={{ maxHeight: '24rem', overflow: 'auto' }}>
                      {map.source}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
            {importPlan.notes.map((note) => (
              <p className="crud-command-note" key={note}>
                {note}
              </p>
            ))}
            {importPlan.change !== null && (
              <div className="crud-actions">
                <button
                  className="button button--primary"
                  disabled={busy}
                  onClick={() => void apply(importPlan.change as ChangeSetPreview)}
                  type="button"
                >
                  Apply · {(importPlan.change.files ?? []).length} files
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
