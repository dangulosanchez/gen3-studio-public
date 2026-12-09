import { COMPUTER_KEY_SEMITONES } from './song-editing'

export type ComputerKeyboardLayout = 'classic' | 'wide'
export const COMPUTER_LAYOUTS: Record<ComputerKeyboardLayout, Readonly<Record<string, number>>> = {
  classic: { ...COMPUTER_KEY_SEMITONES, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17 },
  wide: {
    KeyZ: 0,
    KeyS: 1,
    KeyX: 2,
    KeyD: 3,
    KeyC: 4,
    KeyV: 5,
    KeyG: 6,
    KeyB: 7,
    KeyH: 8,
    KeyN: 9,
    KeyJ: 10,
    KeyM: 11,
    KeyQ: 12,
    Digit2: 13,
    KeyW: 14,
    Digit3: 15,
    KeyE: 16,
    KeyR: 17,
    Digit5: 18,
    KeyT: 19,
    Digit6: 20,
    KeyY: 21,
    Digit7: 22,
    KeyU: 23,
    KeyI: 24,
    Digit9: 25,
    KeyO: 26,
    Digit0: 27,
    KeyP: 28
  }
}
export function keyboardSpan(layout: ComputerKeyboardLayout): number {
  return layout === 'wide' ? 28 : 17
}
export function boundKeyboardBase(base: number, layout: ComputerKeyboardLayout): number {
  return Math.max(
    0,
    Math.min(127 - keyboardSpan(layout), Math.round(Number.isFinite(base) ? base : 60))
  )
}
export function mappedComputerPitch(
  code: string,
  base: number,
  layout: ComputerKeyboardLayout
): number | null {
  const offset = COMPUTER_LAYOUTS[layout][code]
  return offset === undefined ? null : boundKeyboardBase(base, layout) + offset
}
export function computerKeyLabel(code: string): string {
  return (
    ({ Semicolon: ';', Quote: "'" } as Record<string, string>)[code] ??
    code.replace(/^(Key|Digit)/, '')
  )
}
export function isComputerNoteCode(code: string): boolean {
  return code in COMPUTER_LAYOUTS.classic || code in COMPUTER_LAYOUTS.wide
}
