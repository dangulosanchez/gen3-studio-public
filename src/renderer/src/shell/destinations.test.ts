import { describe, expect, it } from 'vitest'
import {
  allDestinations,
  destinationGroups,
  findDestination,
  type DestinationBackend
} from './destinations'

/**
 * The sidebar had grown a shadow copy of itself.
 *
 * Nine subjects — the region map, overworld art, Pokémon sprites, fly points,
 * scripts, text, trainers, encounters and the data tables — had two entries
 * each, one per backend, sitting side by side with "(project)" or a reworded
 * label telling them apart. These are the invariants that keep that from
 * coming back.
 */
describe('destinations', () => {
  const labelsFor = (backend: DestinationBackend | null): readonly string[] =>
    destinationGroups(backend).flatMap((group) => group.items.map((item) => item.label))

  it('shows one entry per subject once a document is open', () => {
    for (const backend of ['binary', 'expansion'] as const) {
      const labels = labelsFor(backend)
      expect(new Set(labels).size, `${backend} has a duplicate label`).toBe(labels.length)
    }
  })

  it('never labels a destination by its backend', () => {
    for (const backend of ['binary', 'expansion', null] as const) {
      for (const label of labelsFor(backend)) {
        expect(label, 'a label names its backend instead of its subject').not.toMatch(
          /\(project\)|\bproject\b/i
        )
      }
    }
  })

  it('offers only what the open document can answer', () => {
    for (const backend of ['binary', 'expansion'] as const) {
      for (const entry of allDestinations(backend)) {
        expect(entry.backend ?? backend, `${entry.id} cannot read a ${backend} document`).toBe(
          backend
        )
      }
    }
  })

  it('renders each shadowed pair as exactly one entry', () => {
    // `trainer-workspace` / `project-trainers` was here until the Trainers
    // catalog editor learned to read a project. Its label was "Trainers", the
    // catalog's is too, and the tree then offered the word twice — so the
    // project-only panel's entry went rather than the pair staying honest.
    // Trainer Workspace itself is ROM-only until its own channels dispatch,
    // which the `backend: 'binary'` tag on it already says.
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ['fly-destinations', 'project-fly'],
      ['text-search', 'project-text']
    ]
    for (const [rom, project] of pairs) {
      const binary = allDestinations('binary').map((entry) => entry.id)
      const expansion = allDestinations('expansion').map((entry) => entry.id)
      expect(binary, `${rom} should be the ROM half`).toContain(rom)
      expect(binary, `${project} should not show for a ROM`).not.toContain(project)
      expect(expansion, `${project} should be the project half`).toContain(project)
      expect(expansion, `${rom} should not show for a project`).not.toContain(rom)
    }
  })

  it('shows the whole tree before anything is open', () => {
    const everything = allDestinations(null)
    expect(everything.map((entry) => entry.id)).toContain('region-map')
    expect(everything.map((entry) => entry.id)).toContain('project-region-art')
  })

  it('offers the ROM workspaces that read a project through the same channels', () => {
    // Walked with a project open on 2026-09-07: the Region Map workspace
    // renders the project's grid and section list, and Sprite Studio renders
    // its trainer portraits, because readRegionMap and listSpriteAssets
    // dispatch on the session. Their project-side siblings are different
    // subjects -- the artwork PNG, the species pics -- not the same panel
    // for another backend, so both halves show, under different names.
    const ids = allDestinations('expansion').map((entry) => entry.id)
    const labels = allDestinations('expansion').map((entry) => entry.label)
    expect(ids).toContain('region-map')
    expect(ids).toContain('sprite-studio')
    // Workstream 6 lanes, merged 2026-09-07: readShops and readSymbolCensus
    // answer a project session, so the ROM Shops and Flags & Variables
    // workspaces serve one too. A lane may not edit this file; the shell
    // drops the tag when the lane's walk and probe have proved the channel.
    expect(ids).toContain('shops')
    expect(ids).toContain('symbol-budget')
    // Overworld Studio: readOverworldAtlas answers a project (2a2b942); the
    // project's sheet-replacing panel is a different tool and is Overworld
    // Artwork, the way the region map's PNG panel is Region Map Artwork.
    expect(ids).toContain('overworld-studio')
    // New Game, 2026-09-18: `readProjectNewGame` answers a project session and
    // `NewGamePanel` renders that half — the start calls in `src/new_game.c`,
    // the money, the starters — so the one Setup entry serves either document.
    expect(ids).toContain('new-game')
    expect(labels).toContain('Overworld Artwork')
    expect(labels).toContain('Region Map Artwork')
    expect(labels).toContain('Pokémon Sprites')
  })

  it('keeps untagged destinations in both', () => {
    // `maps` already serves either backend through the one session id `App`
    // derives. It is the shape the tagged pairs should converge on, so it must
    // never be filtered out of one of them.
    for (const backend of ['binary', 'expansion', null] as const) {
      expect(allDestinations(backend).map((entry) => entry.id)).toContain('maps')
    }
  })

  it('finds a destination by id whichever backend it belongs to', () => {
    // The tab bar and window title name whatever is open; filtering the lookup
    // would blank the title of the panel it describes.
    expect(findDestination('project-migration')?.label).toBe('Migrate')
    expect(findDestination('region-map')?.label).toBe('Region Map')
  })

  it('drops a group that has nothing left to show', () => {
    for (const backend of ['binary', 'expansion'] as const) {
      for (const group of destinationGroups(backend)) {
        expect(group.items.length, `${group.label} renders empty`).toBeGreaterThan(0)
      }
    }
  })
})
