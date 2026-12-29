// Compose's list of drafts waiting to be opened and reviewed, an agent's
// among them, and the venues a new post's variant can be aimed at. Read only
// through the person door's existing actions.
import { runAction } from '../ui/api.ts'
import type { Team } from '../ui/types.ts'
import { openingWords } from '../today/sections.ts'
import { localPost } from './local-post.ts'
import type { ItemRecord } from './records.ts'
import { draftPlan } from './plan.ts'
import { networkName, type Account } from './view.ts'
import type { ToneStatus } from './tone.ts'

export const toneLabel: Record<ToneStatus, string> = {
  pending: 'Awaiting tone review', changes_requested: 'Tone changes requested', stale: 'New tone review needed',
  approved: 'Tone approved · awaiting release', released: 'Tone review released',
}

// The list knows the state. Only the open draft identifies the saver and requester.
export const composeTone: Record<ToneStatus, { state: string; next: string }> = {
  pending: { state: 'Pending', next: 'Waiting for an independent editor' },
  changes_requested: { state: 'Changes requested', next: 'Changes requested · Writer to revise' },
  stale: { state: 'New review needed', next: 'Writer to request a new review' },
  approved: { state: 'Awaiting release', next: 'Approved · Editor to release' },
  released: { state: 'Released', next: 'Tone hold lifted' },
}

/** A venue as the variant's venue picker reads it. */
export interface VenueChoice { id: string; name: string; platform: string | null; archived: boolean; excluded: unknown; routes: string[] }

/** The venues a variant for this account can be aimed at: open venues on the account's network, those it may publish to first. */
export function venuesFor(venues: VenueChoice[], account: Pick<Account, 'network'> | undefined) {
  if (!account) return []
  const network = networkName(account.network).toLowerCase()
  return venues.filter(venue => !venue.archived && !venue.excluded && (venue.platform ?? '').trim().toLowerCase() === network)
    .sort((a, b) => Number(b.routes.includes('publish')) - Number(a.routes.includes('publish')) || a.name.localeCompare(b.name))
}

export interface DraftRow { key: string; name: string; meta: string; tone?: string; productId?: string; venueId?: string; to: { master: string } | { item: string } }

/** A draft its check stops reads "Held", the word Today uses; one marked ready reads "Ready"; a plain draft says nothing (H16). */
const held = (item: ItemRecord) => item.state === 'held' || (item.state === 'draft' && (item.flags as Array<{ blocking?: boolean }> | null ?? []).some(flag => flag.blocking))
function stateWord(items: ItemRecord[]) {
  if (items.some(item => item.signoff_state === 'returned')) return 'Changes requested'
  if (items.some(item => item.signoff_state === 'pending')) return 'In review'
  if (items.some(item => item.state === 'draft' && draftPlan(item.options) && held(item))) return 'Draft needs review'
  if (items.some(held)) return 'Held'
  if (items.every(item => item.signoff_state === 'approved')) return 'Signed off'
  return items.every(item => item.state === 'ready' && (!item.tone_status || item.tone_status === 'released')) ? 'Ready' : null
}
const ago = (iso: string | null, now: number) => {
  if (!iso) return ''
  const minutes = Math.round((now - Date.parse(iso)) / 60_000)
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`
  return `${Math.round(minutes / 1440)}d ago`
}

function editorialSummary(item: ItemRecord) {
  const alternatives = item.draft_summary?.alternates ?? (Array.isArray(item.options?.alternates) ? item.options.alternates.length : 0)
  const comments = item.draft_summary?.comments ?? 0
  const count = (n: number, word: string) => n ? `${n} ${word}${n === 1 ? '' : 's'}` : null
  const requests = count(item.draft_summary?.change_requests ?? 0, 'change request')
  const feedback = [requests, count(comments, 'comment')].filter(Boolean).join(' and ')
  return [count(alternatives, 'alternate'),
    requests && item.revision > 1 ? `${feedback} across all revisions` : feedback].filter(Boolean).join(' · ')
}

// A boilerplate opening and closing line can hide the one date that differs.
// Keep the opening, then show a short passage around the first different word.
function distinguish(opening: string, item: ItemRecord, peers: ItemRecord[]) {
  const words = (row: ItemRecord) => String(row.text ?? '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim()
  const text = words(item)
  let difference = opening.length
  for (const peer of peers) {
    if (peer === item) continue
    const other = words(peer)
    if (other === text) return item.tone_status ? opening : `${opening} · Draft ${item.id}`
    let i = opening.length
    while (i < text.length && text[i] === other[i]) i++
    difference = Math.max(difference, i)
  }
  if (text.length <= opening.length + 100) return text
  const start = Math.max(opening.length, difference - 30)
  const space = text.indexOf(' ', start)
  const from = space >= start && space < difference ? space : start
  return opening + (from > opening.length ? ' …' : '') + text.slice(from, from + 100) + (from + 100 < text.length ? '…' : '')
}

/** Use the complete venue, even when the list of recent items is truncated. */
export async function draftItems(state: string, venueId?: string) {
  const drafts: ItemRecord[] = []
  for (;;) {
    const page = await runAction<{ items: ItemRecord[]; total: number }>('stump.drafts.revise',
      { action: 'list', state, offset: drafts.length, ...(venueId ? { venue_id: venueId } : {}) })
    drafts.push(...page.items)
    if (!page.items.length || drafts.length >= page.total) return drafts
  }
}

/**
 * Drafts not yet scheduled, newest first: one row per master post (its variants together), else per item, each saying who wrote
 * it ("Release agent for Dana Reyes"), where it goes and, when it is not a plain draft, its state. A draft started in a
 * hand-off lives in its brief. A saved Compose draft stays here with its hand-off.
 */
export async function openDrafts(people: Promise<Team>, now = Date.now()): Promise<DraftRow[]> {
  const [draft, ready, held, team] = await Promise.all([draftItems('draft'), draftItems('ready'), draftItems('held'), people])
  const names = new Map(team.items.map(person => [person.id, person.display_name]))
  const items = [...draft, ...ready, ...held].filter(item => !item.handoff || item.handoff.prepared_revision !== null)
    .sort((a, b) => Date.parse(String(b.updated_at)) - Date.parse(String(a.updated_at)))
  return draftRows(items, names, now)
}

export function draftRows(items: ItemRecord[], names: ReadonlyMap<string, string>, now: number): DraftRow[] {
  const rows = new Map<string, Omit<DraftRow, 'meta'> & { networks: string[]; who: string; at: string | null; items: ItemRecord[] }>()
  const openings = new Map<string, ItemRecord[]>()
  for (const item of items) {
    const master = typeof item.master_id === 'string' ? item.master_id : null
    const key = master ? `master:${master}` : `item:${item.id}`
    const network = item.network ? networkName(String(item.network)) : null
    const row = rows.get(key)
    if (row) { row.items.push(item); if (network && !row.networks.includes(network)) row.networks.push(network); continue }
    const person = names.get(String(item.person_id)) ?? 'Someone who left'
    const agent = (item.agent as { name?: string } | null)?.name
    const words = item.format === 'pitch' && item.subject ? String(item.subject) : openingWords(String(item.text ?? (item.parts as string[] | null)?.[0] ?? ''))
    if (item.state === 'draft' && localPost(item)) {
      const group = openings.get(words) ?? []
      group.push(item)
      openings.set(words, group)
    }
    rows.set(key, { key, name: words, networks: network ? [network] : [], who: agent ? `${agent} for ${person}` : person, at: item.updated_at as string | null, items: [item],
      to: master ? { master } : { item: item.id } })
  }
  return [...rows.values()].map(({ networks, who, at, items: group, ...row }) => {
    const single = group.length === 1 ? group[0] : null, plan = draftPlan(single?.options)
    const peers = openings.get(row.name)
    const local = single && peers?.includes(single) ? single : null
    if (local && peers && peers.length > 1) row.name = distinguish(row.name, local, peers)
    const tone = single?.tone_status
    const identity = single && tone ? `Draft ${single.id} · Revision ${single.revision}` : local ? `Revision ${local.revision}` : null
    const returns = group.reduce((total, item) => total + (item.draft_summary?.change_requests ?? 0), 0)
    const feedback = local ? editorialSummary(local) : returns ? `${returns} change request${returns === 1 ? '' : 's'}` : null
    const handed = single?.handoff ? !single.handoff.item_revision || single.handoff.item_revision === single.revision ? 'Handed off' : 'Hand-off withdrawn' : null
    return { ...row, productId: single?.product_id as string | undefined, venueId: single?.venue_id as string | undefined,
      tone: tone && (tone === 'stale' && handed ? composeTone[tone].state : composeTone[tone].next),
      meta: [networks.join(', '), who, identity, feedback, handed,
        plan ? `Preferred ${plan.time}` : null, stateWord(group), group.some(item => item.source_changed) ? 'Source changed' : null, ago(at, now)].filter(Boolean).join(' · ') }
  })
}
