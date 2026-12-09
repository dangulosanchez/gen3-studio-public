/** A dwell starts again after changing notes or moving more than four CSS pixels. */
export function createHoverDwell(open: (id: string, x: number, y: number) => void): {
  move: (id: string, x: number, y: number) => void
  cancel: () => void
} {
  let anchor: { id: string; x: number; y: number } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = (): void => {
    clearTimeout(timer)
    timer = undefined
    anchor = null
  }
  return {
    cancel,
    move(id, x, y) {
      if (anchor?.id === id && Math.hypot(x - anchor.x, y - anchor.y) <= 4) return
      cancel()
      anchor = { id, x, y }
      timer = setTimeout(() => {
        timer = undefined
        open(id, x, y)
      }, 1500)
    }
  }
}
