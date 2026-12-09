export function followedScroll(
  mode: 'page' | 'continuous',
  x: number,
  left: number,
  width: number
): number {
  if (width <= 0) return left
  if (mode === 'continuous') return Math.max(0, x - width * 0.3)
  return x < left || x > left + width * 0.85 ? Math.max(0, x - width * 0.15) : left
}
