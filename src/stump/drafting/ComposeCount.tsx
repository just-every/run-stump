import { BLUESKY_MAX_BYTES, countText, extractUrls, isOwnUrl, NETWORK_LIMITS, type Network, type TextCount, type UrlMatch } from '../lib/text/index.ts'
import { MASTODON_MENTION } from '../lib/text/count.ts'
import { DRAFT_TEXT_LIMIT } from './text-limit.ts'
import type { Count } from './view.ts'

type Details = Count & Partial<Pick<TextCount, 'bytes' | 'failed' | 'wire_count'>>
interface Preview { text: string; tagged_text?: string; count: Details }
interface Meter { count: Details; tags?: 'after' | 'before'; lastOver?: Details }

/** Carry the actual tagged links forward only when the same links are still present and the saved preview can be reconstructed. */
function withSavedTags(saved: Preview, text: string, links: UrlMatch[], extraBareHosts: string[]) {
  if (!saved.tagged_text) return null
  const before = extractUrls(saved.text, { extraBareHosts })
  const tagged = extractUrls(saved.tagged_text, { extraBareHosts })
  if (before.length !== links.length || tagged.length !== links.length || before.some((link, i) => link.url !== links[i]!.url)) return null
  const replace = (source: string, matches: UrlMatch[]) => {
    let at = 0, out = ''
    for (const [i, match] of matches.entries()) {
      out += source.slice(at, match.start) + tagged[i]!.url
      at = match.end
    }
    return out + source.slice(at)
  }
  return replace(saved.text, before) === saved.tagged_text ? replace(text, links) : null
}

/** Saved checks count what would go out. Changed destinations, short links and new drafts need a fresh check. */
export function measure(text: string, network: Network, domains: string[] | null, saved?: Preview): Meter {
  const target = { network, limit: saved?.count.limit }
  const raw = countText(target, text)
  if (saved && text === saved.text) {
    const tagged = saved.tagged_text !== undefined && saved.tagged_text !== text
    return { count: saved.count, tags: tagged || saved.count.count !== raw.count || saved.count.over !== raw.over ? 'after' : undefined }
  }
  if (domains) {
    const links = extractUrls(text, { extraBareHosts: domains })
    if (!links.some(link => isOwnUrl(link.url, domains))) return { count: raw }
    if (saved?.tagged_text) {
      const projected = withSavedTags(saved, text, links, domains)
      const before = countText(target, saved.tagged_text)
      if (projected && before.count === saved.count.count && before.over === saved.count.over) {
        return { count: countText(target, projected), tags: projected !== text ? 'after' : undefined }
      }
    }
  }
  return { count: raw, tags: 'before', lastOver: saved?.count.over ? saved.count : undefined }
}

const format = (n: number) => n.toLocaleString()
export function CountLabel({ meter, id, status }: { meter: Meter; id?: string; status?: string | null }) {
  const { count, tags, lastOver } = meter
  const excess = count.count - count.limit
  const standard = count.network === 'x' && count.limit === NETWORK_LIMITS.x
  const assumed = count.network === 'mastodon' && count.limit === NETWORK_LIMITS.mastodon
  return <span id={id} className={count.over || lastOver ? 'st-chars over' : 'st-chars'} aria-live={id ? 'polite' : undefined} aria-atomic="true">
    <span style={{ whiteSpace: 'nowrap' }}>{format(count.count)} / {format(count.limit)}</span>
    {standard ? ' standard' : assumed ? ' default' : count.network === 'facebook' ? ' estimated' : null}
    {excess > 0 ? ` · ${format(excess)} over` : null}
    {count.failed?.includes('bytes') ? ` · Over byte limit (${format(count.bytes!)} / ${format(BLUESKY_MAX_BYTES)})` : null}
    {count.failed?.includes('wire') ? ` · Over after formatting (${format(count.wire_count!)})` : null}
    {tags === 'after' ? ' · after link tags' : tags === 'before' ? ' · before link tags, check on save' : null}
    {lastOver ? <><br />Last saved · {format(lastOver.count)} / {format(lastOver.limit)} · {lastOver.failed?.includes('bytes')
      ? 'over byte limit' : lastOver.failed?.includes('wire') ? 'over after formatting' : 'over limit'}</> : null}
    {status ? <><br />{status}</> : null}
  </span>
}

export function SaveLimit({ id, length, show, blank }: { id: string; length: number; show: boolean; blank: boolean }) {
  const excess = length - DRAFT_TEXT_LIMIT
  return <div id={id} className={excess > 0 || blank ? 'st-error' : 'st-meta'} role="status">
    {excess > 0 ? `Cannot save · ${format(length)} / ${format(DRAFT_TEXT_LIMIT)} draft characters. Shorten by ${format(excess)}.`
      : blank ? 'Enter some text to save this draft.' : show ? `Draft save limit · ${format(DRAFT_TEXT_LIMIT)} characters.` : null}
  </div>
}

/** Probe fixed-weight URLs as a whole. Remote mention domains cost nothing, even inside an over-limit span. */
export function overflowRanges(text: string, network: Network, limit: number, links: UrlMatch[]): Array<[number, number]> {
  const target = { network, limit }
  const weighted = links.filter(link => network === 'x' || network === 'mastodon' && link.protocol)
  const domains: Array<{ start: number; end: number }> = []
  if (network === 'mastodon') {
    for (const match of text.matchAll(MASTODON_MENTION)) {
      if (!match[2] || weighted.some(link => match.index >= link.start && match.index < link.end)) continue
      const end = match.index + match[0].length
      domains.push({ start: end - match[2].length, end })
    }
  }
  const whole = [...weighted, ...domains]
  const ends = Array.from(new Intl.Segmenter().segment(text), part => part.index + part.segment.length)
  let low = 0, high = ends.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const at = ends[mid - 1]!
    const end = whole.find(token => at > token.start && at < token.end)?.end ?? at
    if (countText(target, text.slice(0, end)).fits) low = mid
    else high = mid - 1
  }
  let from = low ? ends[low - 1]! : 0
  const ranges: Array<[number, number]> = []
  for (const domain of domains) {
    if (domain.end <= from) continue
    if (domain.start > from) ranges.push([from, domain.start])
    from = domain.end
  }
  if (from < text.length) ranges.push([from, text.length])
  return ranges
}
