import {
  bgr555ToCss,
  bgr555ToHex,
  CHANNEL_MAX,
  formatBgr555,
  hexToBgr555,
  packBgr555,
  unpackBgr555
} from '@gen3/gba-graphics/color'
import React from 'react'

/**
 * Edits one GBA colour.
 *
 * The channel sliders run 0–31 rather than 0–255 because that is what the
 * hardware stores: a picker offering 8-bit channels lets a user choose a colour
 * the ROM cannot hold, then silently rounds it. Here the number on screen is
 * the number that gets written.
 *
 * The system colour input is offered alongside for convenience, and whatever it
 * returns is quantized on the way in — so the swatch never shows a colour the
 * GBA could not display.
 */
export function ColorPicker({
  color,
  onChange,
  disabled
}: {
  readonly color: number
  readonly onChange: (color: number) => void
  readonly disabled?: boolean
}): React.JSX.Element {
  const { red, green, blue } = unpackBgr555(color)

  const channel = (
    label: string,
    value: number,
    apply: (next: number) => number
  ): React.JSX.Element => (
    <label className="color-channel">
      <span>{label}</span>
      <input
        disabled={disabled}
        max={CHANNEL_MAX}
        min={0}
        onChange={(event) => onChange(apply(Number(event.target.value)))}
        step={1}
        type="range"
        value={value}
      />
      <span className="color-channel-value">{value}</span>
    </label>
  )

  return (
    <div className="color-picker">
      <div className="color-picker-head">
        <i className="color-picker-swatch" style={{ background: bgr555ToCss(color) }} />
        <input
          aria-label="Colour"
          disabled={disabled}
          onChange={(event) => {
            const next = hexToBgr555(event.target.value)
            if (next !== null) onChange(next)
          }}
          type="color"
          value={bgr555ToHex(color)}
        />
        <span className="overview-datum">{formatBgr555(color)}</span>
      </div>

      {channel('R', red, (next) => packBgr555(next, green, blue))}
      {channel('G', green, (next) => packBgr555(red, next, blue))}
      {channel('B', blue, (next) => packBgr555(red, green, next))}
    </div>
  )
}
