export const redrawDue = (now: number, previous: number): boolean => now - previous >= 250

// Keep extrema in chronological order, at most two vertices per CSS pixel.
// A missing value breaks the stroke even if it falls inside a pixel bucket.
export function chartPoints(rows: Record<string, number>[], key: string, width: number) {
  const points: { index: number; value: number; move: boolean }[] = []
  const buckets = Math.min(rows.length, Math.max(1, Math.floor(width)))
  let last = -1
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * rows.length / buckets)
    const end = Math.floor((b + 1) * rows.length / buckets)
    let low = -1, high = -1
    for (let i = from; i < end; i++) {
      const value = rows[i][key]
      if (!Number.isFinite(value)) continue
      if (low < 0 || value < rows[low][key]) low = i
      if (high < 0 || value >= rows[high][key]) high = i
    }
    if (low < 0) continue
    for (const index of [Math.min(low, high), Math.max(low, high)]) {
      if (index === last) continue
      let move = last === -1
      for (let i = last + 1; i < index && !move; i++) move = !Number.isFinite(rows[i][key])
      points.push({ index, value: rows[index][key], move })
      last = index
    }
  }
  return points
}
