import { describe, expect, it } from 'vitest'
import { MAP_HEADER_FIELDS } from './map-fields'

/**
 * The byte that decides whether a map starts dark.
 *
 * Its two readers in the reference build disagree about everything except 0
 * and 1, which is the whole reason it cannot be modelled as a plain boolean:
 *
 * - `SetDefaultFlashLevel` (`overworld.c`) tests `if (!gMapHeader.cave)`, so
 *   **any** non-zero value darkens the map.
 * - `SetUpFieldMove_Flash` (`fldeff_flash.c`) tests `gMapHeader.cave == TRUE`,
 *   so **only 1** lets the player use Flash.
 *
 * A 2 is therefore dark with no way to light it — a real state the ROM can
 * hold and a switch cannot express.
 */
describe('the Requires Flash field', () => {
  const field = MAP_HEADER_FIELDS.find((candidate) => candidate.key === 'cave')

  it('is named for what the game does with it, not what the struct calls it', () => {
    expect(field?.label).toBe('Requires Flash')
  })

  it('is shown as a switch', () => {
    expect(field?.presentation).toBe('flag')
  })

  it('still accepts the whole byte, because the ROM can hold it', () => {
    // Narrowing the range to 0–1 would make the editor unable to show a map
    // that holds 2 — and a control that cannot represent what is in the ROM is
    // lying about the ROM.
    expect(field?.minimum).toBe(0)
    expect(field?.maximum).toBe(0xff)
  })

  it('explains the disagreement where the author will read it', () => {
    expect(field?.note).toMatch(/only 1 lets the player use Flash/u)
    expect(field?.note).toMatch(/2 is therefore dark with no way to light it/u)
  })
})
