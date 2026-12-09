import { forwardRef } from 'react'

/**
 * Every key `SongTimeline`'s `onKeyDown` answers, grouped by when it applies.
 *
 * A third of these have no button, so without this sheet they exist only for
 * whoever reads the source. It is a list, not a binding table: change the
 * handler and this together.
 */
const SHORTCUTS: readonly { readonly title: string; readonly keys: readonly [string, string][] }[] =
  [
    {
      title: 'Anywhere in the score',
      keys: [
        ['Space', 'Play / pause'],
        ['⌘Z  ⇧⌘Z', 'Undo / redo'],
        ['⌘A', 'Select every note (the active part’s when it has the score)'],
        ['V  B  E', 'Select, Draw, Erase tool (E only with keys off)'],
        [',  .', 'Previous / next bar'],
        ['Home', 'Cursor to the start'],
        ['F', 'Fit the selection, or the whole song (keys off)'],
        ['Esc', 'Clear the selection'],
        ['←  →', 'Move the cursor one grid step (nothing selected)'],
        ['⌘ wheel / pinch', 'Zoom time about the pointer'],
        ['⌥ wheel', 'Taller / shorter rows'],
        ['?', 'This sheet']
      ]
    },
    {
      title: 'With notes selected',
      keys: [
        ['↑  ↓', 'Up / down a semitone (⇧ an octave)'],
        ['←  →', 'Nudge one grid step'],
        ['[  ]', 'Softer / louder'],
        ['-  =', 'Halve / double the length'],
        ['Q', 'Quantise toward the grid, by the strength beside the button'],
        ['⌫', 'Delete'],
        ['⌘C  ⌘X  ⌘V  ⌘D', 'Copy, cut, paste, duplicate']
      ]
    },
    {
      title: 'Keys on (Listen, Step or Record)',
      keys: [
        [
          'A W S E D …',
          'Play notes; these keys stop being shortcuts (the Keyboard tab shows the map)'
        ],
        ['[  ]', 'Octave down / up (⇧ a semitone); Z X on the classic layout'],
        ['-  =', 'Play softer / louder']
      ]
    }
  ]

export const ShortcutSheet = forwardRef<HTMLDialogElement>(function ShortcutSheet(_props, ref) {
  return (
    <dialog
      aria-label="Keyboard shortcuts"
      className="timeline-shortcuts"
      // Keys pressed here must not reach the score behind it (Space would play).
      onKeyDown={(event) => event.stopPropagation()}
      ref={ref}
    >
      <header>
        <strong>Keyboard shortcuts</strong>
        <form method="dialog">
          <button type="submit">Close</button>
        </form>
      </header>
      {SHORTCUTS.map((group) => (
        <section key={group.title}>
          <h3>{group.title}</h3>
          <dl>
            {group.keys.map(([keys, action]) => (
              <div key={keys + action}>
                <dt>
                  <kbd>{keys}</kbd>
                </dt>
                <dd>{action}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </dialog>
  )
})
