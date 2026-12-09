/**
 * "Open this script over there" — the request one workspace makes of another.
 *
 * The Script Debugger has always chosen its own subject, through its source
 * picker. That is the right way in when you know which script you want. It is
 * the wrong way in when you are looking at the person on the map who runs it:
 * you already know, and the picker makes you say it again in different terms.
 *
 * This is the contract for the other direction. A workspace that is looking at
 * a script pointer asks the shell to open the debugger on it; the debugger
 * reads the request instead of asking.
 *
 * It is deliberately a value, not a callback into the debugger. The two live in
 * separate lanes, and a shared shape both sides can build against independently
 * is the thing that has worked here before — the sender can ship before the
 * receiver consumes it, and the receiver can be rewritten without the sender
 * knowing.
 *
 * **Degrading honestly.** A sender must treat `onOpenScript` as optional and
 * keep whatever it did before as the fallback. Until the debugger consumes
 * `ScriptTarget`, the map's inline viewer still expands in place — the button
 * never becomes a click that appears to work and does not.
 */

/** The identity of the workspace this targets, so callers do not spell it. */
export const SCRIPT_DEBUGGER_EDITOR_ID = 'script-debugger'

/**
 * Whether the debugger reads `ScriptTarget` yet.
 *
 * The handshake, and the whole reason this is a constant rather than a comment.
 * A sender must not offer "open it over there" while over there still shows an
 * empty picker — that is a click that appears to work and does not, which
 * `working-in-parallel.md` §2 rules out for a UI built ahead of its other half.
 *
 * Senders are already written and already threaded. Flip this to `true` in the
 * same commit that makes `ScriptDebugger` accept a target, and every send site
 * lights up at once.
 *
 * Receiving is not a small edit, which is why it is not done here: the
 * debugger's `EventScriptSource` carries a whole `MapRender` and an event
 * record, so accepting a bare pointer means giving it a second way to have a
 * subject. That is a shape decision inside the Scripts lane, and the decoder
 * work in flight is likely to change it.
 */
export const SCRIPT_DEBUGGER_ACCEPTS_TARGET = false

export interface ScriptTarget {
  /** Where the script starts. A GBA pointer, as stored in the event record. */
  readonly pointer: number
  /**
   * What to call it on screen.
   *
   * The sender knows something the debugger cannot recover from the pointer —
   * that this is "Person 3" on Example Town, not just `0x1A2B3C`. Carrying it
   * keeps the debugger's heading honest about how you got there.
   */
  readonly title: string
  /**
   * Where the request came from, for the debugger to say so.
   *
   * A map key like `27.0`, or null when the sender has no location to name.
   */
  readonly origin: string | null
}

/**
 * A workspace that can send one.
 *
 * Optional everywhere it is threaded: a workspace mounted outside the shell —
 * detached into its own window, or under test — has nowhere to send it, and
 * must still render.
 */
export type OpenScriptRequest = (target: ScriptTarget) => void

export function scriptTargetTitle(target: ScriptTarget): string {
  return target.origin === null ? target.title : `${target.title} · ${target.origin}`
}

/** The identity of the Script Creator workspace, so callers do not spell it. */
export const SCRIPT_CREATOR_EDITOR_ID = 'script-creator'

/**
 * "Edit this script over there" — a decompiled script handed to Script
 * Creator as source text, with the address it came from so Apply can
 * repoint every stored reference rather than leaving the event pointing at
 * the old bytes. The same shape-not-callback contract as `ScriptTarget`
 * above, for the same reason. Unlike the debugger handoff there is no
 * accepts-target gate: the sender and receiver land in the same commit.
 */
export interface ScriptCreatorDraft {
  /** The whole script as creator source — `formatScriptViewText`'s output. */
  readonly text: string
  /** The stored GBA pointer the script lives at today — what Apply repoints. */
  readonly rewriteOf: number
  /** What to call it on screen. */
  readonly title: string
  /**
   * Monotonic per send, so handing the same script over twice still
   * remounts the creator with the fresh text — the remount key includes it.
   */
  readonly seq: number
}

export type OpenCreatorDraftRequest = (draft: Omit<ScriptCreatorDraft, 'seq'>) => void

/** The identity of the project Scripts workspace, so callers do not spell it. */
export const PORY_EDITOR_ID = 'project-scripts'

/**
 * "Open this event's script over there" — the project counterpart of
 * `ScriptTarget`.
 *
 * A project's scripts are labels in a file, not pointers, so the map names the
 * event by position and lets the Scripts workspace find the label in the map's
 * own `.pory`. `label` is what the event names today, or null when it names
 * nothing yet — in which case the workspace offers to give it one.
 */
export interface PoryTarget {
  readonly group: number
  readonly number: number
  /**
   * Which event on the map this is, when it is an event at all.
   *
   * Absent for a map's own level scripts: those belong to the map rather than
   * to anything standing on it, so there is nothing to offer a script *to* —
   * only a label to go and read.
   */
  readonly kind?: 'object' | 'coord' | 'background'
  readonly index?: number
  readonly label: string | null
  /** "Person 3", for the heading. */
  readonly title: string
}

export type OpenPoryRequest = (target: PoryTarget) => void
