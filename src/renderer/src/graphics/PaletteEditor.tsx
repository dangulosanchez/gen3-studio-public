import { bgr555ToCss, formatBgr555 } from '@gen3/gba-graphics/color'
import React from 'react'

export interface PaletteSlot {
  readonly bank: number
  readonly index: number
}

/**
 * A block of GBA palette memory, browsable and optionally editable.
 *
 * Deliberately knows nothing about what the palettes are *for*. A map tileset
 * has sixteen banks of which thirteen are loaded; the region map background has
 * one bank at index 7; a sprite has a single bank of sixteen. All three are the
 * same array of fifteen-bit colours, so all three can use this.
 *
 * `onChange` being absent is what makes it read-only, so a viewer that has no
 * write path yet simply does not pass one.
 */
export function PaletteEditor({
  colors,
  colorsPerBank = 16,
  firstBank = 0,
  selected,
  onSelect,
  onChange,
  bankLabel,
  isBankEditable
}: {
  readonly colors: Uint16Array | readonly number[]
  readonly colorsPerBank?: number
  /** The absolute index of the first bank shown, for palettes that start high. */
  readonly firstBank?: number
  readonly selected: PaletteSlot | null
  readonly onSelect: (slot: PaletteSlot | null) => void
  readonly onChange?: (slot: PaletteSlot, color: number) => void
  readonly bankLabel?: (bank: number) => string
  readonly isBankEditable?: (bank: number) => boolean
}): React.JSX.Element {
  const bankCount = Math.ceil(colors.length / colorsPerBank)

  return (
    <div className="palette-banks">
      {Array.from({ length: bankCount }, (_, offset) => {
        const bank = firstBank + offset
        const editable = onChange !== undefined && (isBankEditable?.(bank) ?? true)

        return (
          <div className="palette-bank" key={bank}>
            <span className="palette-bank-label" title={bankLabel?.(bank)}>
              {bank}
            </span>
            <div className="palette-swatches">
              {Array.from({ length: colorsPerBank }, (_, index) => {
                const color = colors[offset * colorsPerBank + index] ?? 0
                const isSelected = selected?.bank === bank && selected.index === index

                return (
                  <button
                    aria-pressed={isSelected}
                    className={
                      isSelected
                        ? 'palette-swatch palette-swatch--selected'
                        : editable
                          ? 'palette-swatch'
                          : 'palette-swatch palette-swatch--locked'
                    }
                    key={index}
                    onClick={() => onSelect(isSelected ? null : { bank, index })}
                    style={{ background: bgr555ToCss(color) }}
                    title={
                      `Bank ${bank} colour ${index} · ${formatBgr555(color)}` +
                      (index === 0 ? ' · transparent on an overlay' : '') +
                      (editable ? '' : ' · read-only')
                    }
                    type="button"
                  />
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
