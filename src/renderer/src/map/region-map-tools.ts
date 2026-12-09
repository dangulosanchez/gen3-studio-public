/** Every four-connected cell whose value matches the cell at the starting point. */
export function connectedValueCells(
  cells: ArrayLike<number>,
  width: number,
  height: number,
  startX: number,
  startY: number
): number[] {
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) return []

  const start = startY * width + startX
  const target = cells[start]
  const seen = new Uint8Array(width * height)
  const found: number[] = []
  const queue = [start]
  seen[start] = 1

  while (queue.length > 0) {
    const index = queue.pop() as number
    if (cells[index] !== target) continue

    found.push(index)
    const x = index % width
    const y = Math.floor(index / width)

    const visit = (nextX: number, nextY: number): void => {
      if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) return
      const next = nextY * width + nextX
      if (seen[next]) return
      seen[next] = 1
      queue.push(next)
    }

    visit(x - 1, y)
    visit(x + 1, y)
    visit(x, y - 1)
    visit(x, y + 1)
  }

  return found
}

/** Every cell on the grid whose value matches the cell at the starting point. */
export function allMatchingValueCells(
  cells: ArrayLike<number>,
  width: number,
  height: number,
  atX: number,
  atY: number
): number[] {
  if (atX < 0 || atY < 0 || atX >= width || atY >= height) return []

  const target = cells[atY * width + atX]
  const found: number[] = []
  for (let index = 0; index < width * height; index += 1) {
    if (cells[index] === target) found.push(index)
  }
  return found
}
