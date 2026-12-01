/**
 * Learning from "useful / not useful" marks (STUMP-WATCH-005.4).
 *
 * A mark counts toward a handful of findings' features: the source, the specific feed or instance,
 * the kind of item, the author and the linked site. Each feature keeps a count of useful and
 * not-useful marks. A new finding gets a bounded adjustment from the features it shares with marked
 * ones, shrunk toward zero until a feature has several marks. The model is plain JSON for the spine
 * to store; it holds no finding text.
 */
import { normalizeHandle } from './screen.ts'
import { hostOf } from './url.ts'
import type { Finding } from './types.ts'

export interface Mark {
  finding: Pick<Finding, 'source' | 'author' | 'url' | 'links'> & Partial<Pick<Finding, 'source_ref' | 'kind'>>
  useful: boolean
}

export interface MarksModel {
  version: 1
  counts: Record<string, { useful: number; not_useful: number }>
}

export const MARKS_MAX_POINTS = 10
const HN_KINDS: Record<string, string> = { ask_hn: 'Ask HN stories', show_hn: 'Show HN stories', story: 'Hacker News stories', comment: 'Hacker News comments', poll: 'Hacker News polls' }
const SOURCE_ITEMS = { hn: 'Hacker News items', rss: 'feed items', bluesky: 'Bluesky posts', mastodon: 'Mastodon posts', discourse: 'Discourse posts' }

export function emptyModel(): MarksModel {
  return { version: 1, counts: {} }
}

export function featuresOf(f: Mark['finding']): { key: string; label: string; weight: number }[] {
  const out: { key: string; label: string; weight: number }[] = []
  if (f.kind) {
    const label = f.source === 'hn' && Object.hasOwn(HN_KINDS, f.kind) ? HN_KINDS[f.kind]! : SOURCE_ITEMS[f.source]
    out.push({ key: `kind:${f.source}:${f.kind}`, label, weight: 1 })
  }
  // HN already uses its item kind as its source reference.
  if (f.source_ref && f.source === 'rss') {
    const host = hostOf(f.source_ref)
    if (host) out.push({ key: `ref:rss:${f.source_ref}`, label: `items from the feed at ${host}`, weight: 1.2 })
  }
  if (f.source_ref && f.source === 'mastodon') out.push({ key: `ref:mastodon:${f.source_ref}`, label: `posts from ${f.source_ref}`, weight: 1.2 })
  const author = normalizeHandle(f.author)
  if (author) out.push({ key: `author:${f.source}:${author}`, label: `posts by ${f.author}`, weight: 1.5 })
  const link = f.source === 'hn' ? (f.links[0] ?? f.url) : undefined
  const host = link ? hostOf(link) : ''
  if (host && host !== 'news.ycombinator.com') out.push({ key: `host:${host}`, label: `links to ${host}`, weight: 1 })
  return out
}

/** Fold marks into a model. Pass the existing model to add to it. */
export function learnFromMarks(marks: Mark[], model: MarksModel = emptyModel()): MarksModel {
  const counts = { ...model.counts }
  for (const m of marks) {
    for (const { key } of featuresOf(m.finding)) {
      const c = counts[key] ?? { useful: 0, not_useful: 0 }
      counts[key] = m.useful ? { ...c, useful: c.useful + 1 } : { ...c, not_useful: c.not_useful + 1 }
    }
  }
  return { version: 1, counts }
}

export interface MarksAdjustment {
  points: number
  /** The feature that moved the score most, in words. */
  detail: string | null
}

/** Points between -10 and +10 for a finding, from what was marked before. Zero when nothing relevant was marked. */
export function marksAdjustment(model: MarksModel | undefined, f: Finding): MarksAdjustment {
  if (!model) return { points: 0, detail: null }
  let sum = 0
  let weights = 0
  const signals: { contribution: number; text: string }[] = []
  for (const feat of featuresOf(f)) {
    const c = model.counts[feat.key]
    if (!c) continue
    const n = c.useful + c.not_useful
    const rate = (c.useful + 1) / (n + 2)
    const confidence = Math.min(1, n / 6)
    const contribution = (rate - 0.5) * 2 * confidence * feat.weight
    sum += contribution
    weights += feat.weight
    const text = n === 1 ? `One mark on ${feat.label} was ${c.useful ? 'Useful' : 'Not useful'}.`
      : `${c.useful} of ${n} marks on ${feat.label} were Useful.`
    signals.push({ contribution, text })
  }
  if (weights === 0) return { points: 0, detail: null }
  const points = Math.round((sum / weights) * MARKS_MAX_POINTS * 10) / 10
  const direction = Math.sign(points)
  const best = signals.sort((a, b) => (b.contribution - a.contribution) * direction)[0]
  return { points, detail: points ? best?.text ?? null : null }
}
