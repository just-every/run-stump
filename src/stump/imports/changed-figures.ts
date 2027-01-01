// What a later file does to past posts, in the words an owner reads before saying
// yes to an agent's import: which saved figures go up, down or away, for how many
// posts, and which stay because the file has none. A large file gets a few lines;
// Settings → Import lists every change of a plan that waits (pending.ts).
import type { Figures } from './figures.ts'
import type { AccountCorrection } from './earlier-posts.ts'
import { figureAmount, figureChange, figureName } from './figure-words.ts'

export interface PastPost { kind: string; name: string | null; conflict: boolean; fields: Array<{ field: string; before: unknown; after: unknown }>; from_earlier_report?: string[]; account_change?: AccountCorrection }

const METRICS = 10, POSTS = 5
/** A longer line would be shown as words the request publishes. */
const LINE = 160
const posts = (count: number) => `${count.toLocaleString('en-US')} ${count === 1 ? 'post' : 'posts'}`
/** Sprout's review names its fields in words, the other sources use the record's own. */
const FIELDS: Record<string, string> = { text: 'words', Post: 'words', url: 'link', Link: 'link', posted_at: 'date', Date: 'date', campaign: 'campaign', by: 'author', 'Published by': 'author', account_id: 'account', account_target: 'account', history_account: 'account' }

/** A post's figures before and after, however its source names the field. */
function reading({ fields, from_earlier_report }: PastPost): { before: Figures['values']; after: Figures['values']; kept: string[] } | null {
  const field = fields.find(({ field }) => field === 'results' || field === 'Metrics')
  if (!field) return null
  if (field.field === 'Metrics') return { before: field.before as Figures['values'], after: field.after as Figures['values'], kept: from_earlier_report ?? [] }
  const before = field.before as Figures | null, after = field.after as Figures | null
  return { before: before?.values ?? {}, after: after?.values ?? {}, kept: after?.from_earlier_report ?? [] }
}

type Way = 'up' | 'down' | 'gone' | 'new'
const WAYS: Array<[Way, (count: number) => string]> = [['gone', count => `removed from ${posts(count)}`], ['down', count => `down for ${posts(count)}`], ['up', count => `up for ${posts(count)}`], ['new', count => `new for ${posts(count)}`]]

export function changedFigures(changes: PastPost[]): string[] {
  const past = changes.filter(row => row.kind === 'ledger_entry' || row.kind === 'entry'), edited = past.filter(row => row.conflict).length
  const moves = past.flatMap(row => row.account_change ?? [])
  const metrics = new Map<string, Record<Way, number>>(), kept = new Map<string, number>(), others = new Map<string, number>()
  const changed: Array<{ name: string; ways: Set<Way>; figures: string[] }> = []
  let same = 0
  const count = <K>(tally: Map<K, number>, key: K) => tally.set(key, (tally.get(key) ?? 0) + 1)
  for (const row of past) {
    if (row.conflict) continue
    for (const field of new Set(row.fields.filter(({ field }) => field !== 'results' && field !== 'Metrics').map(({ field }) => FIELDS[field] ?? 'other details'))) count(others, field)
    const figures = reading(row)
    if (!figures) continue
    const { before, after } = figures, ways = new Set<Way>(), lines: Array<{ way: Way; line: string }> = []
    for (const metric of figures.kept) count(kept, metric)
    for (const metric of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const old = before[metric], next = after[metric]
      if (old === next) continue
      const way: Way = next === undefined ? 'gone' : old === undefined ? 'new' : next < old ? 'down' : 'up', tally = metrics.get(metric) ?? { up: 0, down: 0, gone: 0, new: 0 }
      tally[way]++; metrics.set(metric, tally); ways.add(way); lines.push({ way, line: figureChange(metric, old, next) })
    }
    if (!lines.length) { same++; continue }
    const rank = (way: Way) => WAYS.findIndex(([name]) => name === way)
    changed.push({ name: (row.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 50), ways, figures: lines.sort((a, b) => rank(a.way) - rank(b.way)).map(({ line }) => line) })
  }
  const named = [...metrics].sort(([, a], [, b]) => b.gone - a.gone || b.down - a.down || b.up + b.new - a.up - a.new)
  // Posts that lose something come first: they are what a yes can regret.
  const shown = changed.map(post => ({ post, first: post.ways.has('gone') ? 0 : post.ways.has('down') ? 1 : 2 })).sort((a, b) => a.first - b.first).slice(0, POSTS)
  const list = (tally: Map<string, number>, name: (key: string) => string) => {
    const items = [...tally].sort((a, b) => b[1] - a[1]).map(([key, count]) => `${name(key)} (${posts(count)})`)
    return items.length > METRICS ? [...items.slice(0, METRICS), `${items.length - METRICS} more`] : items
  }
  const more = [changed.length > shown.length ? `${posts(changed.length - shown.length)} more with new figures.` : '', metrics.size > METRICS ? `${metrics.size - METRICS} more kinds of figure change.` : ''].filter(Boolean)
  return [
    ...moves.slice(0, POSTS).flatMap(accountChange),
    ...(moves.length > POSTS ? [`Account corrections on ${posts(moves.length - POSTS)} more.`] : []),
    ...named.slice(0, METRICS).map(([metric, tally]) => `Saved ${figureName(metric)}: ${WAYS.filter(([way]) => tally[way]).map(([way, words]) => words(tally[way])).join(', ')}`),
    ...(metrics.size && ![...metrics.values()].some(tally => tally.gone) ? ['No saved figure is removed.'] : []),
    ...wrapped('Not in this file, so kept from an earlier one: ', list(kept, figureName)),
    ...(same ? [`No new figure, only when or where it was read: ${posts(same)}`] : []),
    ...shown.map(({ post }) => fitted(`"${post.name}": `, post.figures)),
    ...more,
    ...wrapped('Past posts with other changes: ', list(others, name => name)),
    ...(edited ? [`Edited in Stump, so left as they are: ${posts(edited)}`] : []),
    ...(past.length ? ['Settings → Import lists every change of this file before you answer.'] : []),
  ]
}

function accountChange({ id, before, after, kept }: AccountCorrection): string[] {
  const short = (name: string) => name.length > 36 ? name.slice(0, 35) + '…' : name
  const figures = Object.entries(kept).map(([metric, value]) => `${figureName(metric)} ${figureAmount(metric, value)}`)
  return [`Sent post "${short(id)}" changes account from "${short(before)}" to "${short(after)}".`,
    ...(figures.length ? [fitted('Keeps earlier figures including ', figures)] : [])]
}

/** As much of a list as one line holds, and how much more there is. */
function fitted(lead: string, items: string[]): string {
  let line = lead + items[0], used = 1
  while (used < items.length && `${line}, ${items[used]}`.length <= LINE - 20) line += `, ${items[used++]}`
  return (used < items.length ? `${line} and ${items.length - used} more` : line).slice(0, LINE)
}
/** The whole list, over as many lines as it takes. */
function wrapped(lead: string, items: string[]): string[] {
  const lines: string[] = []
  for (const item of items) {
    const last = lines.at(-1)
    if (last && `${last}, ${item}`.length <= LINE) lines[lines.length - 1] = `${last}, ${item}`
    else lines.push((lead + item).slice(0, LINE))
  }
  return lines
}
