/**
 * Where a `<textarea>`'s caret actually sits, in pixels — the classic
 * "mirror div" technique, since a `<textarea>` has no built-in way to ask
 * this. A hidden clone of the textarea, sized and styled identically for
 * every property that affects text layout, is filled with the text up to
 * `index` plus a marker span; the marker's own offset, net of the
 * textarea's current scroll position, is the caret's position relative to
 * the textarea's own top-left corner.
 *
 * Not unit-testable: jsdom does no real layout, so every `offsetLeft`/
 * `offsetTop`/`getBoundingClientRect` read here is always zero under it.
 * Verified by driving the real app (`scripts/capture-script-suggestions.cjs`).
 */

/** Style properties copied from the textarea onto the mirror — every one
 *  that can change how its text wraps or where a character lands. */
const MIRRORED_PROPERTIES: readonly (keyof CSSStyleDeclaration)[] = [
  'boxSizing',
  'width',
  'height',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'letterSpacing',
  'lineHeight',
  'tabSize',
  'textIndent',
  'textTransform',
  'wordSpacing'
]

export interface CaretCoordinates {
  readonly top: number
  readonly left: number
  readonly lineHeight: number
}

export function getCaretCoordinates(
  textarea: HTMLTextAreaElement,
  index: number
): CaretCoordinates {
  const computed = window.getComputedStyle(textarea)

  const mirror = document.createElement('div')
  mirror.style.position = 'absolute'
  mirror.style.visibility = 'hidden'
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.wordWrap = 'break-word'
  mirror.style.top = '0'
  mirror.style.left = '-9999px'

  for (const property of MIRRORED_PROPERTIES) {
    const value = computed[property]
    if (typeof value === 'string') mirror.style.setProperty(cssPropertyName(property), value)
  }

  const clampedIndex = Math.max(0, Math.min(index, textarea.value.length))
  const before = textarea.value.slice(0, clampedIndex)
  // A trailing newline collapses to nothing in a block unless something
  // follows it — a zero-width space (escaped, not a literal invisible
  // character in the source) keeps the marker on its own new line when the
  // caret sits right after one.
  mirror.textContent = before.length > 0 && before.endsWith('\n') ? `${before}\u200B` : before

  const marker = document.createElement('span')
  marker.textContent = '\u200B'
  mirror.appendChild(marker)

  document.body.appendChild(mirror)
  const top = marker.offsetTop - textarea.scrollTop
  const left = marker.offsetLeft - textarea.scrollLeft
  const lineHeight = Number.parseFloat(computed.lineHeight) || marker.offsetHeight
  document.body.removeChild(mirror)

  return { top, left, lineHeight }
}

/** `getComputedStyle` keys are camelCase; `CSSStyleDeclaration.setProperty` wants kebab-case. */
function cssPropertyName(key: keyof CSSStyleDeclaration): string {
  return String(key).replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)
}
