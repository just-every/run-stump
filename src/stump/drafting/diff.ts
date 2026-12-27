// The difference between two revisions, word by word (STUMP-DRAFT-003.1).
export interface Change { op: 'equal' | 'insert' | 'delete'; text: string }

const tokens = (text: string) => text.match(/\s+|[^\s]+/g) ?? []

/**
 * Bisect a shortest edit path (Myers). On diagonal k = x - y, keep only
 * the furthest x reachable with d edits. Search from both ends until they
 * overlap. Two changed dates can enclose thousands of unchanged words, so
 * don't allocate a cell for every pair of words between them.
 */
function middle(a: string[], b: string[], startA: number, endA: number, startB: number, endB: number) {
  const n = endA - startA, m = endB - startB
  const radius = Math.ceil((n + m) / 2), zero = radius + 1
  const forward = new Int32Array(2 * radius + 3), reverse = new Int32Array(forward.length)
  // A path cannot insert more than m tokens or delete more than n.
  const first = (d: number) => Math.max(-d, d - 2 * m)
  const last = (d: number) => Math.min(d, 2 * n - d)
  for (let d = 0; d <= radius; d++) {
    for (const back of [false, true]) {
      const wave = back ? reverse : forward, other = back ? forward : reverse
      const depth = back ? d : d - 1
      for (let k = first(d); k <= last(d); k += 2) {
        const i = zero + k
        let x = k === -d || k !== d && wave[i - 1]! < wave[i + 1]! ? wave[i + 1]! : wave[i - 1]! + 1
        let y = x - k
        while (x < n && y < m && a[back ? endA - x - 1 : startA + x] === b[back ? endB - y - 1 : startB + y]) { x++; y++ }
        wave[i] = x
        const opposite = n - m - k
        if (opposite >= first(depth) && opposite <= last(depth) && (opposite + depth) % 2 === 0 && x + other[zero + opposite]! >= n)
          return back ? [endA - x, endB - y] as const : [startA + x, startB + y] as const
      }
    }
  }
  throw new Error('No edit path between revisions')
}

/** A shortest edit script over words and the spaces between them; runs of one kind are joined. */
export function wordDiff(from: string, to: string): Change[] {
  const a = tokens(from), b = tokens(to), out: Change[] = []
  const inA = new Set(a), inB = new Set(b)
  function push(op: Change['op'], text: string) {
    const last = out.at(-1)
    if (last?.op === op) last.text += text
    else if (text) out.push({ op, text })
  }
  function compare(i: number, endA: number, j: number, endB: number) {
    const end = endA
    // Entire passages may have been rewritten. Words absent from the other
    // draft cannot be part of a match, even when the spaces still agree.
    while (i < endA && j < endB) {
      if (a[i] === b[j]) { push('equal', a[i++]!); j++ }
      else if (!inB.has(a[i]!)) push('delete', a[i++]!)
      else if (!inA.has(b[j]!)) push('insert', b[j++]!)
      else break
    }
    while (i < endA && j < endB && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
    if (i === endA) push('insert', b.slice(j, endB).join(''))
    else if (j === endB) push('delete', a.slice(i, endA).join(''))
    else {
      const [x, y] = middle(a, b, i, endA, j, endB)
      compare(i, x, j, y)
      compare(x, endA, y, endB)
    }
    if (endA < end) push('equal', a.slice(endA, end).join(''))
  }
  compare(0, a.length, 0, b.length)
  return out
}
