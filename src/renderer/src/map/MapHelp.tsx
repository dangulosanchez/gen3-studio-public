import React, { useEffect } from 'react'

/**
 * What the map editor does, for the person using it.
 *
 * Everything else written about this editor is for whoever maintains it, in the
 * vocabulary of the code. None of that reaches a mapper, and most of what was
 * built recently is invisible by construction: a button advertises itself, and
 * ⌘-drag does not. This is the one place those gestures exist to be found.
 *
 * Three sections, in the order someone actually needs them: how to do things,
 * what happens when you do, and what the words mean.
 */

interface Shortcut {
  readonly keys: string
  readonly what: string
}

const GESTURES: readonly { readonly title: string; readonly rows: readonly Shortcut[] }[] = [
  {
    title: 'Tools',
    rows: [
      { keys: 'B', what: 'Brush — stamp the armed block or pattern' },
      {
        keys: 'L',
        what: 'Line — drag a straight line and let go to paint it: blocks, stamps, materials and paths. Diagonals step side to side, so a wall has no gap and a path can be walked'
      },
      { keys: 'F', what: 'Fill — flood the connected area under the cursor' },
      { keys: 'R', what: 'Rectangle — drag out a filled block' },
      { keys: 'E', what: 'Eyedropper — take the block under the cursor' },
      { keys: 'S', what: 'Select — lift a region of the map to stamp elsewhere' },
      {
        keys: 'T',
        what: 'Tidy — scrub over cliffs and coasts and their pieces are re-picked into ones the rest of your maps draw. Only what you scrub changes; ground stays ground. The status bar counts the rough joins left (faint red outlines); click it to step through them'
      }
    ]
  },
  {
    title: 'Held while you work',
    rows: [
      {
        keys: 'Right-click  ·  ⌥ + click',
        what: 'Sample the block under the cursor without putting the brush down'
      },
      {
        keys: '⌘ + drag',
        what: 'Lift a region without leaving the brush. Let go and the brush stamps it'
      },
      { keys: '⌘ + fill', what: 'Replace every matching block on the map, not just this patch' },
      {
        keys: '⌥ + right-click  ·  ▶ Play here',
        what: 'Play from here: a throwaway build where New Game puts you on that square, opened in mGBA. Outside Paint and Permissions a plain right-click does it'
      },
      { keys: '⇧ + click', what: 'Continue the last stroke as a straight line' },
      { keys: '⇧ + line', what: 'Hold a line horizontal, vertical or at 45°' },
      { keys: '⇧ + drag', what: 'Hold a rectangle square' }
    ]
  },
  {
    title: 'Choosing blocks',
    rows: [
      {
        keys: 'Drag in the palette',
        what: 'Take a rectangle of blocks — the brush becomes a stamp'
      },
      {
        keys: 'Find box',
        what: 'Type an id (0x1A3, 419) or what a block does (grass, door). Enter takes the first match; n and N step through the rest'
      },
      { keys: 'X  ·  Y', what: 'Mirror the held stamp left to right, or top to bottom' },
      { keys: '1 – 9', what: 'Reach for a recently used block' },
      { keys: '[  ]', what: 'Step back and forward through recent blocks' },
      { keys: '⌘D', what: 'Drop the current pattern and go back to one block' }
    ]
  },
  {
    title: 'Building a map',
    rows: [
      { keys: 'Drag an event', what: 'Move a person, warp, sign, or trigger to another square' },
      {
        keys: '+ person / warp / …',
        what: 'Each group heading in Events mode adds one, on the square you last clicked — or in the middle of the view'
      },
      {
        keys: 'D',
        what: 'Events mode: duplicate the selected event onto the next free square. A trainer’s copy is the same trainer'
      },
      {
        keys: 'Script row',
        what: 'At the top of the event editor: choose what a person or sign actually does'
      },
      {
        keys: '+ Level script',
        what: 'Events mode, under Level scripts: something that happens on arriving, rather than on pressing A'
      },
      {
        keys: 'Click the size',
        what: 'The Layout panel, or the dimensions in the status bar'
      },
      {
        keys: 'Stairs',
        what: 'Paint → Materials, under the cliffs: hover the front of a cliff to see where stairs would go, click to put them across it, click stairs to take them away'
      }
    ]
  },
  {
    title: 'Getting around',
    rows: [
      { keys: 'Middle-drag  ·  Space + drag', what: 'Pan the map' },
      { keys: '⌘ + wheel  ·  pinch', what: 'Zoom around the pointer' },
      { keys: '⌘0', what: 'Fit the whole map on screen' },
      { keys: '⌘=  ⌘−', what: 'Zoom in and out a step' },
      { keys: '⌘B', what: 'Fold the Explorer away for a wider map, and back' },
      { keys: 'Esc', what: 'Abandon the drag you are in the middle of' }
    ]
  },
  {
    title: 'Saving your work',
    rows: [
      { keys: '⌘⏎', what: 'Commit the stroke you have painted' },
      { keys: '⌘Z  ⇧⌘Z', what: 'Undo and redo, across the whole session' },
      { keys: '⌘S', what: 'Write the ROM to a file' }
    ]
  }
]

export function MapHelp({ onClose }: { readonly onClose: () => void }): React.JSX.Element {
  useEffect(() => {
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [onClose])

  return (
    <div
      className="script-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      role="presentation"
    >
      <section aria-modal="true" className="map-help" role="dialog">
        <header className="map-help-head">
          <div>
            <span className="eyebrow">Map editor</span>
            <h2>How this works</h2>
          </div>
          <div className="script-viewer-actions">
            <span className="overview-datum">Esc</span>
            <button className="script-viewer-button" onClick={onClose} type="button">
              Close
            </button>
          </div>
        </header>

        <div className="map-help-body">
          <div className="map-help-columns">
            {GESTURES.map((group) => (
              <section className="map-help-group" key={group.title}>
                <span className="eyebrow">{group.title}</span>
                <dl className="map-help-list">
                  {group.rows.map((row) => (
                    <div className="map-help-row" key={row.keys}>
                      <dt>{row.keys}</dt>
                      <dd>{row.what}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>

          <section className="map-help-group">
            <span className="eyebrow">Finishing a map you sketched</span>
            <ol>
              <li>
                <strong>Block</strong> on the note at the top of Paint, if it says squares walk
                through trees or cliffs.
              </li>
              <li>
                <strong>Fill your outlines.</strong> Arm the ground (Materials), press F and click
                the sea inside each outline you drew. The new coast is drawn the way this map
                already draws its coast: grass running into the water where yours does, cliffs where
                yours are cliffs.
              </li>
              <li>
                <strong>Draw the cliffs that are missing.</strong> Arm the cliff in Materials, press
                L and drag along a shore that needs one. A line over open sea stays unmarked until
                the land behind it is filled.
              </li>
              <li>
                <strong>Tidy the marks.</strong> Press T and scrub through the faint red outlines,
                then Commit. The status bar counts what is left; click it to go to the next. A mark
                Tidy cannot clear has no piece that fits there (a one-row diagonal step, a lone
                rock): reshape it by hand.
              </li>
              <li>
                <strong>Give each terrace a way up.</strong> Stairs, under the cliffs in Materials:
                click the front of a cliff.
              </li>
              <li>
                <strong>Walk it.</strong> The amber count in the status bar names land a player
                cannot walk to (it needs Surf, or nothing reaches it); click it to go there and add
                a path or stairs. Block says first when it would cut an area off.
              </li>
            </ol>
          </section>

          <section className="map-help-group">
            <span className="eyebrow">Nothing is written until you say so</span>
            <p>
              Painting collects into a <strong>stroke</strong>. Nothing touches the ROM while you
              are painting, so you can lay down as much as you like and throw it away with
              <strong> Discard</strong>.
            </p>
            <p>
              <strong>Commit</strong> works out the exact bytes, applies them to a copy of the ROM,
              reads the map back from that copy to check it came out as intended, and only then
              keeps it. <strong>Review</strong> does everything except the last step, so you can
              read the bytes first. Both are equally safe — Review just shows its working.
            </p>
            <p>
              Committing does not write a file. Your changes live in this session until{' '}
              <strong>Save As</strong>, and every one of them can be undone with ⌘Z, however long
              ago it was.
            </p>
          </section>

          <section className="map-help-group">
            <span className="eyebrow">Words this editor uses</span>
            <dl className="map-help-list">
              <div className="map-help-row">
                <dt>Block</dt>
                <dd>
                  A 16×16 tile — one square of the map. Also called a metatile. The palette on the
                  right is every block the two tilesets give this map.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Pattern</dt>
                <dd>
                  Several blocks armed at once, from dragging in the palette or lifting a region off
                  the map. The brush stamps the whole thing; fill and rectangle repeat it. Mirroring
                  one swaps every block for the block that draws its reflection; when the tilesets
                  have no such block for a piece, the stamp is left alone and the status bar says
                  how many are missing.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Collision</dt>
                <dd>Whether the player can walk on a square. Stored beside the art, not in it.</dd>
              </div>
              <div className="map-help-row">
                <dt>Elevation</dt>
                <dd>
                  Which level the player is on, so bridges can cross paths and ledges can be jumped
                  down but not up.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Behavior</dt>
                <dd>
                  What a block <em>does</em> — tall grass starts encounters, water can be surfed, a
                  door warps. Shown in the status bar as you hover.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Layout</dt>
                <dd>
                  The grid itself, plus its border and tilesets. Most maps in the game{' '}
                  <strong>share</strong> one with other maps, which is why painting sometimes warns
                  you that it will change all of them.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Border</dt>
                <dd>
                  The 2×2 patch repeated forever around the edge of the map — what the player sees
                  past the boundary.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Script</dt>
                <dd>
                  What an event <em>does</em> when the player interacts with it. Stored as an
                  address, so the editor offers scripts this map already uses rather than asking you
                  to type one — an address that is not a script would crash the game.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Level script</dt>
                <dd>
                  Something that runs because the player <strong>arrived</strong> — entering a map,
                  returning to the field — rather than because they pressed A. A map runs only the
                  first of each kind, so each kind can be used once.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Resizing</dt>
                <dd>
                  Adds or removes rows and columns at the <strong>right and bottom</strong>; the
                  top-left corner stays put, so painted work does not move. Events keep their
                  coordinates, so shrinking can leave one outside the map — the dialog says which.
                </dd>
              </div>
              <div className="map-help-row">
                <dt>Spare</dt>
                <dd>
                  A block or tile no map anywhere in the game draws, so changing it breaks nothing.
                  Measured across the whole ROM, not just the open map.
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </section>
    </div>
  )
}
