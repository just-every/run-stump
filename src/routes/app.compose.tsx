import { Link, createFileRoute, useBlocker, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import { ActionError, explain, me, runAction } from '../stump/ui/api.ts'
import type { ReleaseSummary } from '../stump/changelogs/feeds.ts'
import type { AfterSave } from '../stump/drafting/after-save.ts'
import { savedNote } from '../stump/drafting/saved-note.ts'
import { localPost, promotionThread } from '../stump/drafting/local-post.ts'
import { useComposeText, type ComposeField } from '../stump/drafting/ComposeText.tsx'
import { DRAFT_TEXT_LIMIT, draftLength } from '../stump/drafting/text-limit.ts'
import { Disc } from '../stump/drafting/disc.tsx'
import { RevisionHistory } from '../stump/drafting/RevisionHistory.tsx'
import { NoteEditor, type OpenNote } from '../stump/drafting/DraftNotes.tsx'
import type { EditorialInput } from '../stump/drafting/editorial.ts'
import { ReviewLinks } from '../stump/drafting/ReviewLinks.tsx'
import { Outcome, Tip, useLoaded, useRun, SelectField } from '../stump/ui/kit.tsx'
import { Icon } from '../stump/ui/icons.tsx'
import { countText, extractUrls, graphemeCount, NETWORK_LIMITS, type Network } from '../stump/lib/text/index.ts'
import { CountLabel, measure, overflowRanges, SaveLimit } from '../stump/drafting/ComposeCount.tsx'
import { accountLabel, claimRange, flagLine, networkName, proofLabel, spanAt, spanOf, type Account, type Check, type ClaimFinding, type ClaimView, type Count, type Flag, type MasterPreview, type Variant } from '../stump/drafting/view.ts'
import { isRuleWarning } from '../stump/venues/review-warnings.ts'
import type { itemView } from '../stump/drafting/items.ts'
import { AnswerControls } from '../stump/drafting/AnswerReview.tsx'
import { WhatNext } from '../stump/notices/WhatNext.tsx'
import { ReviewControls } from '../stump/signoff/ReviewControls.tsx'
import type { SignoffStatus } from '../stump/signoff/store.ts'
import type { SourceRef } from '../stump/drafting/records.ts'
import { openDrafts, venuesFor, type VenueChoice } from '../stump/drafting/drafts-list.ts'
import type { Team } from '../stump/ui/types.ts'
import { canPrepare, SavedDraft, takesDraft } from '../stump/handoffs/ui/SavedDraft.tsx'
import { DraftPlanner } from '../stump/calendar/DraftPlanner.tsx'
import { canPlanPost, draftPlan, webUrl } from '../stump/drafting/plan.ts'
import { CONTRIBUTORS, EDITORS, type Role } from '../stump/people/roles.ts'
import { US_ZONES, deviceZone, instantIn, nextHour, storeZone, storedZone, wallText, zoneName } from '../stump/ui/zones.ts'

// `master` opens a master post and its variants. `item` opens one draft, including a single variant. `fix` names the
// variant whose claim to select, so "Fix claim" (here or on Today) lands on the words to change.
type Search = { master?: string; item?: string; fix?: string; plan?: string }
export const Route = createFileRoute('/app/compose')({
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(typeof search.master === 'string' ? { master: search.master } : typeof search.item === 'string' ? { item: search.item } : {}),
    ...(typeof search.fix === 'string' ? { fix: search.fix } : {}),
    ...(typeof search.plan === 'string' && search.plan ? { plan: search.plan } : {}),
  }),
  component: ComposeRoute,
})

function ComposeRoute() {
  const { plan, item, master } = Route.useSearch()
  return plan ? <HydrationUnit><DraftPlanner key={plan + item} initialVenue={plan} initialItem={item} /></HydrationUnit>
    : <ComposePage key={master ? `master-${master}` : item ? `item-${item}` : 'new'} />
}

interface Saved { after_save?: AfterSave }
interface DraftCheck extends Check { item_id: string; revision: number; counts: Count[] }
interface ComposeVariant extends Variant { tagged_text?: string }
const knownNetwork = (network: string): network is Network => Object.hasOwn(NETWORK_LIMITS, network)

/** One draft with its own revision history, read as a variant so it edits and checks the same way. */
async function draftAlone(itemId: string, accounts: Account[], canReview: boolean) {
  const [item, shown, review] = await Promise.all([runAction<Awaited<ReturnType<typeof itemView>>>('stump.drafts.revise', { action: 'get', item_id: itemId }),
    runAction<{ items: Array<{ count: Count | null; text: string }>; sent_text: string | null; tagged_text: string }>('stump.drafts.preview', { action: 'item', item_id: itemId }),
    canReview ? runAction<SignoffStatus>('stump.drafts.revise', { action: 'review', item_id: itemId }) : null])
  const account = accounts.find(entry => entry.id === item.account_id)
  const parts = item.parts as string[] | null, was = item.options as { buffer?: { due_at?: string | null }; source_post?: { due_at?: string | null } }
  const text = parts?.length ? parts.join('\n\n') : String(item.text ?? '')
  const shownPart = shown.items.length === 1 && shown.items[0]?.text === text ? shown.items[0] : null
  const target = shownPart?.count
  const count = target && knownNetwork(target.network) ? countText({ network: target.network, limit: target.limit }, shown.tagged_text) : null
  const savedThread = localPost(item) && !item.reply_to && item.options?.thread_url
  return { item_id: item.id, master_id: item.master_id, handoff: item.handoff, format: String(item.format), person_id: String(item.person_id), network: item.network as string | null, account_id: item.account_id as string | null, venue_id: item.venue_id as string | null, product_id: item.product_id as string | null,
    thread: item.delivery_reserved ? null : promotionThread(item), savedThread: typeof savedThread === 'string' && webUrl(savedThread) ? savedThread : null,
    revisions: item.revisions, editorial: item.editorial, tone_status: item.tone_status, tone_reviews: item.tone_reviews,
    review_account_id: review?.account_id ?? null, handle: account?.handle ?? null, account_name: account?.display_name ?? null,
    text, sent_text: shown.sent_text, tagged_text: shownPart ? shown.tagged_text : undefined, source_changed: item.source_changed, sources: item.sources, media: item.media, count, flags: item.flags as Flag[], state: String(item.state), revision: item.revision, differs_from_master: false,
    draftPlan: draftPlan(item.options), planned_at: typeof item.scheduled_at === 'string' ? item.scheduled_at : was.buffer?.due_at ?? was.source_post?.due_at ?? null }
}

const key = () => crypto.randomUUID()
const leave = () => !window.confirm('Leave Compose? Unsaved changes in this tab will be lost.')
/** The networks a post can be drafted for before its account is connected. */
const DRAFT_NETWORKS: Network[] = ['bluesky', 'mastodon', 'x', 'linkedin', 'facebook', 'instagram']
/** A release's date in the list, "8 Dec". */
const shortDate = (at: string) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const blocking = (flags: Flag[]) => flags.filter(flag => flag.blocking)

/** States in which a variant has left Compose, in the words its card shows. */
const GONE: Record<string, string> = { scheduled: 'Scheduled', posting: 'Posting', posted: 'Posted', partly_posted: 'Partly posted', uncertain: 'Sent, not confirmed', cancelled: 'Cancelled' }
/** What already went out, for the bar: "Already posted", or "2 already scheduled or posted". */
function goneWords(gone: Variant[]): string {
  if (!gone.length) return ''
  const states = new Set(gone.map(variant => variant.state))
  const what = states.size === 1 && states.has('scheduled') ? 'scheduled' : states.size === 1 && states.has('posted') ? 'posted' : 'scheduled or posted'
  return gone.length === 1 ? `${networkName(gone[0]!.network)} already ${what}` : `${gone.length} already ${what}`
}
/** "a", "a and b", "a, b and c". */
const joined = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? ''
/**
 * Which text goes out once a variant is edited, said under the master: an edited variant posts its own text, the rest post the
 * master's, and Checks read each variant ("Mastodon posts its edited variant below, not this text. Checks read the variant.").
 */
function followWords(variants: Variant[]): string | null {
  const edited = variants.filter(variant => variant.differs_from_master), rest = variants.filter(variant => !variant.differs_from_master)
  if (!edited.length) return null
  const names = (list: Variant[]) => joined([...new Set(list.map(variant => networkName(variant.network)))])
  const own = edited.length === 1 ? `${names(edited)} posts its edited variant below` : `${names(edited)} post their edited variants below`
  return rest.length ? `${own}; ${names(rest)} ${rest.length === 1 ? 'posts' : 'post'} this text. Checks read each variant.`
    : `${own}, not this text. Checks read ${edited.length === 1 ? 'the variant' : 'the variants'}.`
}
/** The title of a post every variant of which has left Compose: its one state ("Posted"), else "Scheduled and posted" or "Sent". */
function goneTitle(gone: Variant[]): string {
  const states = new Set(gone.map(variant => variant.state))
  if (states.size === 1) return GONE[gone[0]!.state]!
  return [...states].every(state => state === 'scheduled' || state === 'posted') ? 'Scheduled and posted' : 'Sent'
}

function ComposePage() {
  const { master: masterId, item: itemId, fix } = Route.useSearch()
  const navigate = useNavigate({ from: '/app/compose' })
  const { data, error, refresh } = useLoaded(async () => {
    const [who, targets, claims, domains] = await Promise.all([me(), runAction<{ items: Account[] }>('stump.drafts.preview', { action: 'targets' }),
      runAction<{ items: ClaimView[] }>('stump.brand.manage', { action: 'claim_list' }),
      runAction<{ own_domains: string[] }>('stump.links.manage', { action: 'rules' }).then(rules => rules.own_domains, () => null)])
    const preview = masterId ? await runAction<MasterPreview>('stump.drafts.preview', { action: 'master', master_id: masterId }) : null
    const canReview = CONTRIBUTORS.includes(who.person.role as Role)
    const alone = !masterId && itemId ? await draftAlone(itemId, targets.items, canReview) : null
    const checks = await Promise.all((preview?.items ?? (alone ? [alone] : [])).map(variant =>
      runAction<DraftCheck>('stump.drafts.check', { action: 'run', item_id: variant.item_id, idempotency_key: key() }).catch(() => null)))
    // With nothing open: the drafts waiting (an agent's among them) to open and review, and what a new post is for and where it goes.
    // Products and venues aim a new post, and re-aim an open one.
    const blank = !preview && !alone
    const people = runAction<Team>('stump.team.manage', { action: 'list' })
    const [drafts, products, venues, ai, releases, team] = await Promise.all([blank ? openDrafts(people) : [], runAction<{ items: Array<{ id: string; name: string }> }>('stump.brand.manage', { action: 'product_list' }),
      runAction<{ items: VenueChoice[] }>('stump.venues.manage', { action: 'list' }), blank ? runAction<{ source: string }>('stump.setup.ai', { action: 'get' }) : null,
      blank && canReview ? runAction<{ items: ReleaseSummary[] }>('stump.stack.connect', { action: 'list_releases' }) : null, people])
    return { who, team, canReview, domains, accounts: targets.items, claims: claims.items, preview, alone, checks: checks.filter((check): check is DraftCheck => !!check), drafts, products: products.items, venues: venues.items,
      noProvider: ai?.source === 'none', releases: releases?.items ?? [] }
  })
  // The variant and the claim selected for fixing: from the address on arrival (its first claim to fix), then from each "Fix claim".
  const [fixing, setFixing] = useState<{ item: string; at: number; flag?: Flag } | null>(fix ? { item: fix, at: 0 } : null)
  useEffect(() => { if (fix) setFixing({ item: fix, at: Date.now() }) }, [fix])
  const { busy: running, message, run } = useRun()
  const [newText, setNewText] = useState('')
  const [source, setSource] = useState('')
  const [releaseId, setReleaseId] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  // Networks with no connected account yet: a draft for each waits there until an account is connected and picked to post from.
  const [later, setLater] = useState<Network[]>([])
  // What the new post is for, and the venue each account's variant is aimed at.
  const [product, setProduct] = useState('')
  const [forMember, setForMember] = useState(false)
  const [holdForTone, setHoldForTone] = useState(false)
  const [member, setMember] = useState('')
  const [venueId, setVenueId] = useState('')
  const [limits, setLimits] = useState('')
  const [aimed, setAimed] = useState<Record<string, string>>({})
  // A draft that names no account yet (an agent's, say) goes out from the account the person picks here.
  const [postFrom, setPostFrom] = useState<string | null>(null)
  useEffect(() => { setPostFrom(null) }, [itemId])
  // When it goes out: a wall-clock time in the zone the person schedules in (zones.ts). A post that waits with a time
  // still ahead, its own or the one it had in the tool it came from, opens on that time; any other opens on the next hour.
  const [zone, setZone] = useState(deviceZone)
  const [when, setWhen] = useState(() => nextHour(deviceZone()))
  const planned = Date.parse(data?.alone?.planned_at ?? '')
  useEffect(() => { setWhen(planned > Date.now() ? wallText(planned, zone) : nextHour(zone)) }, [itemId, planned])
  const [queueZones, setQueueZones] = useState<string[]>([])
  const zoneSet = useRef(false)
  function pickZone(next: string, remember = true) {
    zoneSet.current = true
    setZone(next)
    if (remember) storeZone(next)
  }
  useEffect(() => { const stored = storedZone(); if (stored) { pickZone(stored, false); setWhen(nextHour(stored)) } }, [])
  const [checksOpen, setChecksOpen] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)
  const [editingNote, setEditingNote] = useState<OpenNote | null>(null)
  const preview = data?.preview ?? null
  const alone = data?.alone ?? null
  const venue = data?.venues.find(entry => entry.id === alone?.venue_id)
  const manual = alone && !alone.account_id && (alone.handoff || alone.tone_status && alone.tone_status !== 'released'
    || venue && !venue.routes.includes('publish') && ['post', 'reply'].includes(alone.format))
  const aloneAccount = alone && !manual ? (alone.account_id ?? postFrom ?? alone.review_account_id) || null : null
  const accounts = data?.accounts ?? []
  const chosen = preview ? preview.master.account_ids : forMember ? [] : picked
  const allVariants = preview?.items ?? (alone ? [alone] : [])
  // Keep the saved object until the next read so recovery knows when it has a fresh comparison.
  const records = new Map<string, { text: string; revision: number }>(allVariants.map(v => [v.item_id, v.sent_text == null ? v : { ...v, text: v.sent_text }]))
  if (preview) records.set(preview.master.id, preview.master)
  const copy = useComposeText(records, refresh, run, error)
  useBlocker({ disabled: !copy.editing && !newText && !editingNote, shouldBlockFn: leave })
  const busy = running || copy.editing || !!editingNote
  const outcome = copy.editing || editingNote ? null : note ?? message
  const canReviseDraft = (draft: Variant) => draft.state === 'draft' && !!data?.canReview && (EDITORS.includes(data.who.person.role as Role) || data.who.person.id === draft.person_id)
  const canRevise = !!alone && canReviseDraft(alone)
  // A review decision or comment can arrive without a new revision.
  const watchingReview = !!alone?.tone_status || data?.drafts.some(draft => draft.tone)
  useEffect(() => {
    if ((!alone?.editorial && !watchingReview) || running || copy.editing) return
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [alone?.editorial, watchingReview, running, copy.editing, refresh])
  const savedHere = !!alone && outcome?.text === 'Saved'
  const master = preview ? copy.field(preview.master.id, 'master') : null
  const text = master?.text ?? newText
  const length = master?.length ?? draftLength(text)
  const open = !!(preview || alone)
  // A variant already scheduled or sent is not offered again: the bar acts on the rest, and says what already went out.
  const gone = allVariants.filter(variant => GONE[variant.state])
  const variants = allVariants.filter(variant => !GONE[variant.state])
  const warningsFor = (variant: Variant) =>
    (data?.checks.find(check => check.item_id === variant.item_id)?.flags ?? variant.flags).filter(flag => isRuleWarning(flag.code))
  const ruleWarnings = new Map(variants.flatMap(warningsFor).map(flag => [`${flag.code}:${String(flag.venue_id)}`, flag]))
  const held = variants.filter(variant => blocking(variant.flags).length)
  // Every variant has gone out: the page reads as the record of what went, with nothing left to edit.
  const sent = open && allVariants.length > 0 && !variants.length
  // The chosen accounts' own queue zones (Settings · Publishing) are offered too; with no remembered choice the first is the default.
  useEffect(() => {
    let live = true
    void Promise.all(chosen.map(id => runAction<{ time_zone: string | null }>('stump.calendar.plan', { action: 'slots', account_id: id }).then(slots => slots.time_zone, () => null))).then(found => {
      if (!live) return
      const zones = [...new Set(found.filter((value): value is string => !!value))]
      setQueueZones(zones)
      if (zones[0] && !zoneSet.current) { pickZone(zones[0], false); setWhen(nextHour(zones[0])) }
    })
    return () => { live = false }
  }, [chosen.join(',')])
  const products = data?.products ?? []
  const productId = product || (products.length === 1 ? products[0]!.id : '')
  const handoffVenues = data?.venues.filter(takesDraft) ?? []
  const selectedVenue = handoffVenues.find(entry => entry.id === venueId)
  const platform = selectedVenue?.platform?.toLowerCase().trim() ?? ''
  const memberNetwork = knownNetwork(platform) ? platform : knownNetwork(limits) ? limits : null
  const people = data?.team.items.filter(entry => entry.status === 'active' && entry.role !== 'viewer' && canPrepare(data.who.person, entry.id)) ?? []
  const memberReady = !!(productId && selectedVenue && people.some(entry => entry.id === member))
  const release = data?.releases.find(entry => entry.id === releaseId)
  const hasSource = !!(release || source.trim())
  const unconnected = DRAFT_NETWORKS.filter(network => !accounts.some(account => account.network === network))
  // Before the first save there are no variant cards. Later only unedited variants follow the master.
  const networks = preview ? variants.flatMap(v => !v.differs_from_master && v.count ? [v.count.network] : [])
    : forMember ? (memberNetwork ? [memberNetwork] : []) : [...accounts.filter(account => chosen.includes(account.id)).map(account => account.network), ...unconnected.filter(network => later.includes(network))]
  const draftCounts = [...new Set(networks)].filter(knownNetwork).map(network => measure(text, network, data?.domains ?? null))
  async function start() {
    if (length > DRAFT_TEXT_LIMIT) return
    const generate = !text.trim() && hasSource
    const venues = picked.filter(id => aimed[id]).map(id => ({ account_id: id, venue_id: aimed[id]! }))
    const common = { ...(productId ? { product_id: productId } : {}), ...(generate ? { generate: true } : { text }), ...(release ? { release_id: release.id } : source.trim() ? { source_url: source.trim() } : {}) }
    await run(async () => {
      if (forMember) {
        if (!memberReady) return
        const draft = await runAction<{ id: string }>('stump.drafts.write', { action: 'create', format: 'post', person_id: member, venue_id: venueId,
          ...(memberNetwork ? { network: memberNetwork } : {}), ...(holdForTone ? { hold_for_tone: true } : {}), ...common, idempotency_key: key() })
        setHoldForTone(false)
        await navigate({ search: { item: draft.id }, ignoreBlocker: true })
        return
      }
      const master = picked.length ? await runAction<{ master: { id: string } }>('stump.drafts.write', { action: 'master', account_ids: picked, ...(venues.length ? { venues } : {}), ...common, idempotency_key: key() }) : null
      const items: Array<{ id: string }> = []
      for (const network of later.filter(entry => unconnected.includes(entry))) items.push(await runAction<{ id: string }>('stump.drafts.write', { action: 'create', format: 'post', network, ...common, idempotency_key: key() }))
      if (master) await navigate({ search: { master: master.master.id }, ignoreBlocker: true })
      else if (items[0]) await navigate({ search: { item: items[0].id }, ignoreBlocker: true })
    })
  }
  async function saveEditorial(itemId: string, editorial: EditorialInput) {
    const comment = editorial.comment !== undefined
    const revision = comment ? editorial.revision : editorial.revision + 1
    const saved = await run(async () => {
      try {
        const result = await runAction<{ id: string; revision: number }>('stump.drafts.revise', { action: 'save', item_id: itemId,
          editorial, expected_revision: editorial.revision, idempotency_key: key() })
        // The returned item may already include another save. Report only the revision we wrote.
        if (result?.id !== itemId || !Number.isInteger(result.revision) || result.revision < revision) throw new Error('Missing save confirmation')
        return true
      } catch (cause) {
        if (!editingNote) throw cause
        const uncertain = !(cause instanceof ActionError) || cause.status >= 500
        const message = uncertain ? 'Save could not be confirmed. Check the saved notes below before trying again. Cancel keeps any saved work.'
          : cause.code === 'revision_conflict' ? 'The draft or its comments changed. Check the saved version before trying again.' : explain(cause)
        setEditingNote({ ...editingNote, failure: { message, uncertain } })
        return false
      } finally { await refresh() }
    }, done => !done ? undefined : comment ? `Comment saved on revision ${revision}.` : `Saved draft revision ${revision}.`)
    if (saved) setEditingNote(null)
  }
  async function restoreRevision(draft: Variant, revision: number) {
    await run(async () => {
      const saved = await runAction<Saved & { revision: number }>('stump.drafts.revise', { action: 'restore', item_id: draft.item_id,
        revision, expected_revision: draft.revision, idempotency_key: key() })
      await refresh()
      return saved
    }, saved => `Restored revision ${revision} as revision ${saved.revision}.${saved.after_save ? ` ${savedNote([saved.after_save])}` : ''}`)
  }
  // An open draft's venue and product change as a new revision of each variant, checked again where it now goes.
  async function aim(list: Variant[], change: { venue_id?: string; product_id?: string; thread_url?: string; clear?: Array<'venue' | 'product'> }) {
    await run(async () => {
      const changes: Array<AfterSave | undefined> = []
      try {
        for (const variant of list) changes.push((await runAction<Saved>('stump.drafts.revise', { action: 'aim', item_id: variant.item_id, ...change, expected_revision: variant.revision, idempotency_key: key() })).after_save)
      } finally { await refresh() }
      return changes
    }, savedNote)
  }
  // An open draft nobody wants ends as cancelled, with its history kept; Compose then shows the list of drafts again.
  const discardable = alone?.handoff ? [] : variants.filter(variant => ['draft', 'ready', 'held'].includes(variant.state))
  async function discard() {
    const done = await run(async () => { for (const variant of discardable) await runAction('stump.drafts.revise', { action: 'discard', item_id: variant.item_id, expected_revision: variant.revision, idempotency_key: key() }); return true }, () => 'Discarded')
    if (done) await navigate({ search: {} })
  }
  /** The product and each variant's venue of an open draft, as the new-post form offers them. */
  function aimForm(list: Variant[]) {
    const productNow = list.find(variant => variant.product_id)?.product_id ?? ''
    const showProduct = products.length > 1 || (products.length === 1 && !productNow)
    const venues = data?.venues ?? []
    const rows = list.flatMap(variant => {
      const account = accounts.find(item => item.id === (variant.account_id ?? aloneAccount))
      const choices = venuesFor(venues, account), current = venues.find(venue => venue.id === variant.venue_id)
      const offered = current && !choices.includes(current) ? [current, ...choices] : choices
      return account && offered.length ? [{ variant, account, offered }] : []
    })
    const standalone = alone?.format === 'post' && !alone.account_id && !alone.master_id && !alone.handoff && canRevise && !postFrom
      && handoffVenues.length && (!venue || takesDraft(venue))
    if (!showProduct && !rows.length && !standalone) return null
    return <div className="st-form st-compose-aim">
      {showProduct ? <SelectField label="Product" value={productNow} disabled={busy} onChange={event => void aim(list, event.target.value ? { product_id: event.target.value } : { clear: ['product'] })}>
        <option value="">No product</option>{products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField> : null}
      {standalone ? <SelectField label="Venue for hand-off" value={alone.venue_id ?? ''} disabled={busy}
        onChange={event => void aim([alone], event.target.value ? { venue_id: event.target.value } : { clear: ['venue'] })}>
        <option value="">No venue</option>{handoffVenues.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</SelectField> : null}
      {rows.map(({ variant, account, offered }) => <SelectField key={variant.item_id} label={<>Venue for {accountLabel(account)}</>} value={variant.venue_id ?? ''} disabled={busy}
        onChange={event => void aim([variant], event.target.value ? { venue_id: event.target.value } : { clear: ['venue'] })}>
        <option value="">No venue</option>{offered.map(venue => <option key={venue.id} value={venue.id} disabled={!venue.routes.includes('publish') && venue.id !== variant.venue_id}>
          {venue.name}{venue.routes.includes('publish') ? '' : ' (no direct posts)'}</option>)}</SelectField>)}
    </div>
  }
  async function schedule(action: 'schedule_master' | 'queue') {
    if (!open) return
    setNote(null)
    try {
      const at = new Date(instantIn(when, zone)).toISOString()
      if (action === 'schedule_master' && preview) {
        const result = await runAction<{ scheduled: unknown[]; held: Array<{ reason: string }> }>('stump.items.schedule', { action: 'schedule_master', master_id: preview.master.id, at, idempotency_key: key() })
        const needsSignoff = result.held.filter(item => item.reason === 'signoff_required').length
        if (needsSignoff) {
          const waiting = needsSignoff === 1 ? 'One variant needs sign-off.' : `${needsSignoff} variants need sign-off.`
          setNote({ text: result.scheduled.length ? `Scheduled ${result.scheduled.length}. ${waiting}` : waiting, error: !result.scheduled.length })
          await refresh()
          return
        }
      } else if (action === 'schedule_master' && alone) await runAction('stump.items.schedule', { action: 'schedule', item_id: alone.item_id, account_id: aloneAccount, at, time_zone: zone, idempotency_key: key() })
      else await Promise.all(variants.filter(variant => !blocking(variant.flags).length).map(variant => runAction('stump.calendar.plan', { action: 'queue', item_id: variant.item_id, account_id: variant.account_id ?? aloneAccount, idempotency_key: key() })))
      setNote({ text: action === 'schedule_master' ? 'Scheduled.' : 'Added to the queue.', error: false })
    } catch (cause) {
      // The publishing tools answer here once they are installed; until then the refusal shows as it is.
      const missing = cause instanceof ActionError && (cause.code === 'unknown_tool' || cause.code === 'unknown_action')
      setNote({ text: missing ? 'Scheduling is not set up on this installation yet. Nothing was scheduled.' : explain(cause), error: true })
    }
    await refresh()
  }

  const schedules = !!data && ['owner', 'admin', 'editor'].includes(data.who.person.role)
  const mayEditMedia = (variant: Variant) => !!data && data.who.actions.includes('stump.items.media')
    && (EDITORS.includes(data.who.person.role as Role) || data.who.person.id === variant.person_id)

  const matched = new Set(data?.checks.flatMap(check => check.claims.filter(claim => claim.status === 'matched').map(claim => claim.claim_id)) ?? [])
  const flagRows = new Map<string, { flag: Flag; item: string }>()
  // One row per thing to fix: a limit per variant, a sentence, an image or a venue rule once however many variants share it.
  for (const variant of variants) for (const flag of blocking(variant.flags)) {
    const id = flag.code === 'over_limit' ? `over:${variant.item_id}` : `${flag.code}:${String(flag.text ?? flag.media_id ?? flag.rule ?? '')}`
    if (!flagRows.has(id)) flagRows.set(id, { flag, item: variant.item_id })
  }
  // Sentences to back that do not stop the post: what the product does, with no number or comparison in it.
  const toBack = new Map<string, { flag: Flag; item: string }>()
  for (const variant of variants) for (const flag of variant.flags) if (!flag.blocking && flag.code === 'claim_unmatched' && !flagRows.has(`${flag.code}:${String(flag.text ?? '')}`)) toBack.set(String(flag.text ?? ''), { flag, item: variant.item_id })
  // Backing a claim opens Settings › Brand with the sentence as a new claim, and comes back here once it is recorded.
  const backTo = (item: string, flag: Flag) => ({ item, ...(preview ? { master: preview.master.id } : {}), ...(flag.code === 'claim_unmatched' && typeof flag.text === 'string' ? { claim: flag.text } : {}) })
  // The claim itself, as the check found it in its sentence ("50% faster"), not the whole sentence.
  const claimsOf = (itemId?: string): ClaimFinding[] => data?.checks.filter(check => !itemId || check.item_id === itemId).flatMap(check => check.claims) ?? []
  // Each variant's claims that differ from their proof, as ranges of its text to mark on the danger tint.
  const claimRanges = (variant: Variant) => blocking(variant.flags).filter(flag => flag.code === 'claim_number_mismatch')
    .map(flag => spanAt(variant.text, flag, claimsOf(variant.item_id))).filter((range): range is [number, number] => !!range)
  // The words "Fix claim" selects: that flag's own claim, or, arriving from Today, the variant's first claim to fix.
  const fixRange = (variant: Variant, flag?: Flag) => {
    const flags = flag ? [flag] : blocking(variant.flags).filter(item => item.code.startsWith('claim_')).sort((a, b) => Number(a.start ?? 0) - Number(b.start ?? 0))
    for (const item of flags) { const range = claimRange(variant.text, item, claimsOf(variant.item_id)); if (range) return range }
    return null
  }
  const disclosure = data?.checks.find(check => check.disclosure.required)
  const repeats = variants.some(variant => variant.flags.some(flag => flag.code === 'near_duplicate'))

  const checks = <section className={checksOpen ? 'st-card st-checks open' : 'st-card st-checks'} aria-labelledby="checks-title">
    <button className="st-checks-toggle" type="button" aria-expanded={checksOpen} onClick={() => setChecksOpen(!checksOpen)}>
      <Disc icon={flagRows.size ? 'alert' : 'check'} tone={flagRows.size ? 'danger' : undefined} />
      <span>{matched.size} {matched.size === 1 ? 'claim' : 'claims'} matched{flagRows.size ? ` · ${flagRows.size} to fix` : ''}</span>
      <span className="st-chevron" aria-hidden="true"><Icon name="chevronRight" /></span>
    </button>
    <h2 className="st-card-head" id="checks-title"><Disc icon={flagRows.size ? 'alert' : 'check'} tone={flagRows.size ? 'danger' : undefined} />Checks</h2>
    {copy.editing ? <p className="st-meta">Checks reflect the saved words. They update after saving.</p> : null}
    <ul className="st-check-list">
      <li className="st-check-matched"><Disc icon="check" /><span>{matched.size} {matched.size === 1 ? 'claim' : 'claims'} matched</span></li>
      {(data?.claims ?? []).filter(claim => matched.has(claim.id)).map(claim => <li key={claim.id} className="st-check-detail"><span>{claim.text}{proofLabel(claim.proof) ? ` · ${proofLabel(claim.proof)}` : ''}</span></li>)}
      {[...flagRows.values()].map(({ flag, item }) => <li key={`${flag.code}-${String(flag.text ?? flag.network)}`} className="danger"><Disc icon="alert" tone="danger" /><span>
        {flagLine(flag, spanOf(flag, claimsOf()))}
        {flag.code.startsWith('claim_') ? <span className="st-fix">
          <button className="st-pill" type="button" onClick={() => setFixing({ item, at: Date.now(), flag })}>Fix claim</button>
          {/* A banned claim has no proof to update: the words come out of the post. */}
          {flag.code === 'claim_banned' ? null : <Link className="st-quiet-link" to="/app/settings/brand" search={backTo(item, flag)}>Update the proof</Link>}
        </span> : null}
      </span></li>)}
      {[...toBack.values()].map(({ flag, item }) => <li key={`back-${String(flag.text ?? '')}`}><Disc icon="alert" tone="held" /><span>
        {flagLine(flag)}
        <Link className="st-pill" to="/app/settings/brand" search={backTo(item, flag)}>Back claim</Link>
      </span></li>)}
      {variants.length && !variants.some(variant => variant.flags.some(flag => flag.code.startsWith('disclosure_')))
        ? <li><Disc icon="check" /><span>Disclosure · {disclosure ? 'in place' : 'company accounts'}</span></li> : null}
      {variants.length && !repeats ? <li><Disc icon="check" /><span>No near-duplicates</span></li> : null}
    </ul>
    {ruleWarnings.size ? <ul className="st-check-list st-rule-warnings" aria-label="Venue rule warnings">
      {[...ruleWarnings].map(([id, flag]) => <li key={id}><Disc icon="alert" tone="held" /><span>
        {flagLine(flag)}{' '}<Link className="st-quiet-link" to="/app/venues/$venueId" params={{ venueId: String(flag.venue_id) }}>Review venue rules</Link>
      </span></li>)}
    </ul> : null}
  </section>

  const variantCards = allVariants.map(variant => {
    const accountId = variant.account_id ?? aloneAccount
    const check = data?.checks.find(entry => entry.item_id === variant.item_id && entry.revision === variant.revision)
    return <VariantCard domains={data?.domains ?? null} checked={check?.counts.length === 1 && !GONE[variant.state] ? check.counts[0] : undefined} key={variant.item_id} variant={variant} copy={copy.field(variant.item_id, GONE[variant.state] ? 'locked' : 'variant')} initiallyOpen={!!alone} claims={claimRanges(variant)}
      select={fixing?.item === variant.item_id ? { range: fixRange(variant, fixing.flag), at: fixing.at } : null} onSelected={() => setFixing(null)}
      editingNotes={!!editingNote} onMediaSaved={mayEditMedia(variant) && !GONE[variant.state] ? refresh : undefined}>
      {({ open, onOpen, mediaBusy }) => <>
        {savedHere ? <span className="st-saved-mark" role="status"><Icon name="check" />Saved</span> : null}
        {alone && data && !alone.account_id && !alone.master_id && alone.format === 'post' && !GONE[alone.state]
          ? <SavedDraft key={`tone-${alone.revision}`} draft={{ ...alone, id: alone.item_id }} venue={venue} team={data.team} person={data.who.person}
              busy={busy || mediaBusy || !!error} refresh={refresh} /> : null}
        {manual || blocking(variant.flags).length ? null : <WhatNext itemId={variant.item_id} state={variant.state} may={schedules && !busy} onDone={() => void refresh()} />}
        {alone && editingNote ? <NoteEditor note={editingNote} draft={alone} editable={canRevise} saving={running} readError={error}
          refresh={refresh} onChange={setEditingNote} onSave={input => void saveEditorial(editingNote.base.item_id, input)} /> : null}
        {preview && canReviseDraft(variant)
          ? <Link className="st-quiet-link" to="/app/compose" search={{ item: variant.item_id }}>View revision history for {variant.handle ?? networkName(variant.network)}</Link> : null}
        {alone && alone.state === 'draft' && alone.revisions.length > 0 ? <RevisionHistory key={alone.revision} revisions={alone.revisions} editorial={alone.editorial}
          compare={(from, to) => runAction('stump.drafts.revise', { action: 'diff', item_id: alone.item_id, from, to })}
          onEdit={input => void saveEditorial(alone.item_id, input)} onStart={form => setEditingNote({ ...form, base: alone })}
          disabled={busy || mediaBusy} onRestore={canRevise ? revision => void restoreRevision(alone, revision) : undefined} /> : null}
        {alone?.format === 'reply' && variant.venue_id && !variant.account_id && data && EDITORS.includes(data.who.person.role as Role) && !GONE[variant.state]
          ? <AnswerControls key={variant.revision} itemId={variant.item_id} revision={variant.revision} editing={busy} refresh={refresh}
            passed={!!data.checks.find(check => check.item_id === variant.item_id)?.passed && !warningsFor(variant).length} /> : null}
        {accountId && data?.canReview && !GONE[variant.state]
          ? <ReviewControls key={`${accountId}-${variant.revision}`} itemId={variant.item_id} accountId={accountId} revision={variant.revision} open={open} onOpen={onOpen}
            editing={busy} onReady={refresh}
            acknowledgeRuleWarnings={warningsFor(variant).length > 0}
            canMarkReady={!schedules && variant.state === 'draft' && !blocking(variant.flags).length} />
          : null}
      </>}
    </VariantCard>
  })

  const variantsPanel = <section className="st-card" aria-labelledby="variants-title">
    <h2 className="st-card-head" id="variants-title"><Disc icon="grid" />Variants</h2>
    <div className="st-variants">{variantCards}</div>
  </section>
  // With nothing open, the drafts waiting to be opened take the side column beside One post, where Checks sits once a post is open.
  const drafts = !open && data?.drafts.length ? <section className="st-card st-compose-drafts" aria-labelledby="drafts-title">
    <h2 className="st-card-head" id="drafts-title"><Disc icon="doc" />Drafts</h2>
    <ul className="st-list">{data.drafts.map(draft => <li className="st-row" key={draft.key}>
      <Link className="st-compose-draft" to="/app/compose" search={draft.to}><span className="st-name">{draft.name}</span>
        {draft.tone ? <span className="st-meta"><strong>Stump tone review</strong> · {draft.tone}</span> : null}
        <span className="st-meta">{[products.find(p => p.id === draft.productId)?.name, data.venues.find(v => v.id === draft.venueId)?.name, draft.meta].filter(Boolean).join(' · ')}</span></Link>
    </li>)}</ul>
  </section> : null

  if ((masterId || itemId) && !data) return <HydrationUnit><p role="status">{error
    ? <>{error} <button className="st-button outline" type="button" onClick={() => void refresh()}>Refresh draft</button></> : 'Opening draft…'}</p></HydrationUnit>
  return <HydrationUnit>
    <section className="st-page st-drafting" aria-labelledby="compose-title">
      <h1 id="compose-title">{sent ? goneTitle(gone) : alone ? 'Edit post' : 'New post'}</h1>
      {!open ? <p><Link className="st-button" to="/app/compose" search={{ plan: 'all' }}>Draft plan</Link>{' '}Preview a CSV or plan turns at a shared venue.</p> : null}
      {error ? <p className="st-error">{error} <button className="st-button outline" type="button" onClick={() => void refresh()}>Refresh draft</button></p> : null}
      {alone ? <div className="st-compose">
        <section className="st-card" aria-labelledby="variants-title">
          <h2 className="st-card-head" id="variants-title"><Disc icon="pencil" />{alone.handle ? accountLabel({ handle: alone.handle, network: alone.network ?? '', display_name: alone.account_name }) : alone.network ? `${networkName(alone.network)} post` : 'Draft'}</h2>
          {!alone.account_id && !manual && !GONE[alone.state] ? accounts.length ? <div className="st-form st-compose-from">
            <SelectField label="Post from" value={aloneAccount ?? ''} onChange={event => setPostFrom(event.target.value)}>
              <option value="">Choose an account</option>{accounts.filter(account => !alone.network || account.network === alone.network).map(account => <option key={account.id} value={account.id}>{accountLabel(account)}</option>)}</SelectField>
          </div> : <p className="st-meta"><Link to="/app/settings/accounts">Connect an account</Link> to post it.</p> : null}
          {alone.sources?.[0]?.release_id ? <ReleaseSource source={alone.sources[0]} changed={alone.source_changed} /> : null}
          {GONE[alone.state] ? null : aimForm([alone])}
          {alone.savedThread ? <p className="st-meta">Saved target · <a href={alone.savedThread} target="_blank" rel="noreferrer noopener">Promotion thread ↗</a></p> : null}
          {alone.thread && data && venue && canPrepare(data.who.person, alone.person_id) ? <div className="st-panel" style={{ overflowWrap: 'anywhere' }}>
            <strong>{venue.name} · <a href={alone.thread} target="_blank" rel="noreferrer noopener">Promotion thread ↗</a></strong>
            <p className="st-note">Save the same words as a new revision and check the venue rules again.{alone.tone_status ? ' The new revision needs a new tone review.' : ''}</p>
            <button type="button" className="st-button" disabled={busy || !!error}
              onClick={() => void aim([alone], { venue_id: venue.id, thread_url: alone.thread! })}>Target this thread</button>
          </div> : null}
          {alone.state === 'draft' && canPlanPost(alone) ? <div className="st-panel">
            {alone.draftPlan ? <>
              <div className="st-name">{data?.venues.find(v => v.id === alone.venue_id)?.name} · Preferred {alone.draftPlan.time}</div>
              {alone.draftPlan.note ? <p className="st-meta">{alone.draftPlan.note}</p> : null}
              {alone.draftPlan.chosen_for ? <p className="st-note">Editing releases the draft turn. Check the plan before choosing again.</p> : null}
            </> : null}
            <Link className="st-quiet-link" to="/app/compose" search={{ plan: alone.venue_id ?? 'all', item: alone.item_id }}>{alone.draftPlan ? 'Review draft plan' : 'Plan this draft'}</Link>
          </div> : null}
          <DraftLinks sources={alone.sources?.filter(source => !source.release_id) ?? []} />
          <div className="st-variants">{variantCards}</div>
        </section>
        {checks}
      </div> : sent && preview ? <div className="st-compose">
        {/* Everything went out: the page leads with what each account posted, not the master it started from. */}
        <section className="st-card" aria-labelledby="variants-title">
          <h2 className="st-card-head" id="variants-title"><Disc icon="grid" />{allVariants.every(variant => variant.state === 'posted') ? 'What went out' : 'What goes out'}{allVariants.length > 1 ? ', per account' : ''}</h2>
          <div className="st-variants">{variantCards}</div>
        </section>
        {checks}
      </div> : <div className="st-compose">
        <section className="st-card" aria-labelledby="one-post">
          <h2 className="st-card-head" id="one-post"><Disc icon="pencil" />One post</h2>
          <label className="st-sr" htmlFor="master-text">Post text</label>
          <div className="st-master">
            <textarea id="master-text" aria-describedby={draftCounts.length ? 'draft-counts master-limit' : 'master-count master-limit'} aria-invalid={master?.invalid || length > DRAFT_TEXT_LIMIT} className="st-textarea large" value={text} readOnly={!master && running} rows={4} placeholder={forMember ? 'Write the post for the member to review.' : 'Write the post once. Each account gets its own variant.'}
              onChange={event => (master?.change ?? setNewText)(event.target.value)} onBlur={master?.blur} />
            {!draftCounts.length ? <div id="master-count" className="st-chars">{graphemeCount(text).toLocaleString()}</div> : null}
          </div>
          <SaveLimit id="master-limit" length={length} show={networks.includes('facebook')} blank={!!master?.status && !text.trim()} />
          {draftCounts.length ? <div id="draft-counts" className="st-chips st-compose-follow" role="status">
            {draftCounts.map(meter => <span key={meter.count.network} className="st-meta">{networkName(meter.count.network)} <CountLabel meter={meter} /></span>)}
          </div> : null}
          {master?.status ? <p className="st-meta" role="status">{master.status}</p> : null}
          {master?.recovery}
          {/* Once a variant is edited, the master is not every account's text: say which text each account posts and Checks reads. */}
          {preview && followWords(variants) ? <p className="st-meta st-compose-follow" role="status">{followWords(variants)}</p> : null}
          {preview ? <>
            {preview.master.sources[0]?.release_id ? <ReleaseSource source={preview.master.sources[0]} changed={variants.some(variant => variant.source_changed)} /> : null}
            <DraftLinks sources={preview.master.sources.filter(source => !source.release_id)} />
          </>
            : <>
              {data?.releases.length ? <SelectField label="Changelog release" value={release?.id ?? ''} onChange={event => { setReleaseId(event.target.value); setSource('') }}>
                <option value="">Choose a release</option>
                {data.releases.map(entry => <option key={entry.id} value={entry.id}>{entry.title || entry.url}{entry.published_at ? ` · ${shortDate(entry.published_at)}` : ''} · {entry.feed_title}</option>)}
              </SelectField> : data && ['owner', 'admin'].includes(data.who.person.role)
                ? <p className="st-meta"><Link to="/app/settings/connections" hash="conn-changelogs">Connect a changelog feed</Link> to pick a release here.</p> : null}
              {release ? <><ReleaseSource source={release} />{release.notes ? <blockquote className="st-release-notes" aria-label="Release notes">{release.notes}</blockquote> : null}</> : <div className="st-source">
                <label className="st-field">From a source
                  <input type="url" value={source} placeholder="Changelog or docs link" onChange={event => { setReleaseId(''); setSource(event.target.value) }} />
                </label>
                {source ? <Tip label="Remove source"><button className="st-icon" type="button" aria-label="Remove source" onClick={() => setSource('')}>×</button></Tip> : null}
              </div>}
            </>}
          {!preview && data?.noProvider && hasSource && !text.trim() ? <p className="st-meta st-compose-noai">{['owner', 'admin'].includes(data.who.person.role)
            ? <>No AI provider yet. <Link to="/app/settings/connections">Set one in Settings › Connections</Link> to draft from a source.</>
            : <>No AI provider yet. An owner or admin sets one in Settings › Connections to draft from a source.</>}</p> : null}
          {!preview && data?.canReview && handoffVenues.length ? <label className="st-field st-check" style={{ minHeight: 44 }}>
            <input type="checkbox" style={{ width: 18, height: 18, margin: 0 }} checked={forMember} disabled={busy} onChange={event => setForMember(event.target.checked)} />Draft for a member
          </label> : null}
          {forMember ? <>
            <div className="st-form st-compose-aim">
              <SelectField label="Venue for hand-off" value={venueId} onChange={event => setVenueId(event.target.value)}>
                <option value="">Choose a venue</option>{handoffVenues.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </SelectField>
              <SelectField label="Who posts" value={member} onChange={event => setMember(event.target.value)}>
                <option value="">Choose a team member</option>{people.map(entry => <option key={entry.id} value={entry.id}>{entry.display_name}</option>)}
              </SelectField>
              {!knownNetwork(platform) ? <SelectField label="Text limits" value={limits} onChange={event => setLimits(event.target.value)}>
                <option value="">No network limit</option>{DRAFT_NETWORKS.map(network => <option key={network} value={network}>{networkName(network)}</option>)}
              </SelectField> : null}
            </div>
            <p className="st-note">Save for this person first. Review the saved draft before handing it off. Choose network limits to plan a draft turn.</p>
            <label className="st-field st-check" style={{ minHeight: 44 }}>
              <input type="checkbox" style={{ width: 18, height: 18, margin: 0 }} checked={holdForTone} disabled={busy}
                onChange={event => setHoldForTone(event.target.checked)} />Hold for tone review
            </label>
            {holdForTone ? <p className="st-note">Keep this post out of the queue from the first save. Another Stump editor must approve the saved words, then an editor must release that revision. Access stays the same.</p> : null}
            {!products.length ? <p className="st-meta">Add the product in <Link to="/app/settings/brand">Brand</Link> first.</p> : null}
          </> : <>
          <h3 className="st-sub"><Disc icon="people" />Accounts</h3>
          {/* Variants open per connected account; a network with none yet still takes a draft, posted once an account is connected (docs/compose.md). */}
          {data && !accounts.length ? <p className="st-meta">No account yet. Draft for a network now, and <Link to="/app/settings/accounts">connect its account in Settings › Accounts</Link> to post it.</p> : null}
          <div className="st-chips">
            {accounts.filter(account => !preview || chosen.includes(account.id)).map(account =>
              <button key={account.id} className="st-chip" type="button" aria-pressed={chosen.includes(account.id)} disabled={!!preview}
                onClick={() => setPicked(picked.includes(account.id) ? picked.filter(item => item !== account.id) : [...picked, account.id])}>{chosen.includes(account.id) ? <Icon name="check" /> : null}{accountLabel(account)}</button>)}
            {!preview && data ? unconnected.map(network =>
              <button key={network} className="st-chip" type="button" aria-pressed={later.includes(network)}
                onClick={() => setLater(later.includes(network) ? later.filter(item => item !== network) : [...later, network])}>{later.includes(network) ? <Icon name="check" /> : null}{networkName(network)} · no account yet</button>) : null}
          </div>
          </>}
          {preview ? aimForm(variants) : null}
          {!preview && (products.length > 1 || chosen.some(id => venuesFor(data?.venues ?? [], accounts.find(account => account.id === id)).length)) ? <div className="st-form st-compose-aim">
            {products.length > 1 ? <SelectField label="Product" value={product} onChange={event => setProduct(event.target.value)}>
              <option value="">No product</option>{products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField> : null}
            {chosen.map(id => { const account = accounts.find(item => item.id === id), choices = venuesFor(data?.venues ?? [], account)
              return account && choices.length ? <SelectField key={id} label={<>Venue for {accountLabel(account)}</>} value={aimed[id] ?? ''} onChange={event => setAimed({ ...aimed, [id]: event.target.value })}>
                <option value="">No venue</option>{choices.map(venue => <option key={venue.id} value={venue.id} disabled={!venue.routes.includes('publish')}>
                  {venue.name}{venue.routes.includes('publish') ? '' : ' (no direct posts)'}</option>)}</SelectField> : null })}
          </div> : null}
          {!preview ? <div className="st-actions st-open">
            <button className="st-button primary" type="button" disabled={busy || length > DRAFT_TEXT_LIMIT || (forMember ? !memberReady : !picked.length && !later.length) || (!text.trim() && !hasSource) || (!text.trim() && !!data?.noProvider)} onClick={() => void start()}>
              {!text.trim() && hasSource ? 'Draft from source' : forMember ? 'Save draft' : picked.length ? 'Open variants' : later.length > 1 ? 'Save drafts' : 'Save draft'}
            </button>
          </div> : null}
        </section>
        {preview ? checks : drafts}
      </div>}
      {preview && !sent ? variantsPanel : null}
      {open && discardable.length && !sent ? <div className="st-actions st-discard">
        <button className="st-button quiet" type="button" disabled={busy} onClick={() => void discard()}>{discardable.length === 1 ? 'Discard draft' : `Discard ${discardable.length} drafts`}</button>
      </div> : null}
      {open && !(alone && !aloneAccount) && !variants.length ? <div className="st-bar st-bar-done">
        <Link className="st-quiet-link" to="/app/ledger">See the ledger</Link>
      </div> : null}
      {schedules && open && !(alone && !aloneAccount) && variants.length ? <div className="st-bar">
        {gone.length ? <span className="st-pill">{goneWords(gone)}</span> : null}
        {held.length === variants.length
          ? <span className="st-pill held st-bar-held">{variants.length === 1
            ? <><span className="st-held-long">The {networkName(held[0]!.network)} variant holds until fixed</span><span className="st-held-short" aria-hidden="true">{networkName(held[0]!.network)} held until fixed</span></>
            : <><span className="st-held-long">{variants.length === 2 ? 'Both variants hold' : `All ${variants.length} variants hold`} until fixed</span><span className="st-held-short" aria-hidden="true">{variants.length === 2 ? 'Both' : `All ${variants.length}`} held until fixed</span></>}</span>
          : <button className="st-button ink" type="button" disabled={busy} onClick={() => void schedule('schedule_master')}>
            {alone ? 'Schedule' : held.length ? `Schedule ${variants.length - held.length} ${variants.length - held.length === 1 ? 'post' : 'posts'}` : 'Schedule all'} <Icon name="arrowRight" />
          </button>}
        <WhenPicker value={when} zone={zone} zones={[...new Set([...queueZones, deviceZone(), ...US_ZONES.map(([id]) => id)])]} onChange={setWhen} onZone={pickZone} />
        {held.length === variants.length ? null : held.length
          ? <span className="st-pill held">{held.length === 1 ? `${networkName(held[0]!.network)} variant holds alone` : `${held.length} variants hold`}</span>
          : <button className="st-button quiet" type="button" disabled={busy} onClick={() => void schedule('queue')}>Add to queue</button>}
      </div> : null}
      <Outcome message={savedHere ? null : outcome} />
    </section>
  </HydrationUnit>
}

function ReleaseSource({ source, changed = false }: { source: SourceRef; changed?: boolean }) {
  return <div className="st-source-chip">
    <Disc icon={changed ? 'alert' : 'pencil'} tone={changed ? 'held' : undefined} />
    <span><span className="st-meta">{changed ? 'Source changed since this draft was written' : 'From a source'}</span><br />
      {/^(https?):\/\//i.test(source.url) ? <a href={source.url}>{source.title || source.url}</a> : source.url}</span>
  </div>
}

function DraftLinks({ sources }: { sources: NonNullable<Variant['sources']> }) {
  const links = sources.filter(source => /^https?:\/\//i.test(source.url))
  return links.length ? <ul className="st-list st-draft-resources" aria-label="Source links">
    {links.map((link, index) => <li key={`${link.url}-${index}`}><a href={link.url} target="_blank" rel="noopener noreferrer">{link.title || link.url}</a></li>)}
  </ul> : null
}

function VariantCard({ variant, initiallyOpen, claims, select, onSelected, copy, checked, domains, editingNotes, onMediaSaved, children }: {
  children?(input: { open: boolean; onOpen(): void; mediaBusy: boolean }): ReactNode
  editingNotes: boolean
  variant: ComposeVariant; checked?: Count; domains: string[] | null; initiallyOpen: boolean; claims: Array<[number, number]>; copy: ComposeField
  select: { range: [number, number] | null; at: number } | null; onSelected(): void; onMediaSaved?: () => Promise<void>
}) {
  const flags = blocking(variant.flags)
  // A flagged variant opens on what to fix; one that has gone out opens on the text it sends.
  const [open, setOpen] = useState(initiallyOpen || flags.length > 0 || !!GONE[variant.state])
  const { text } = copy
  const mediaEdit = useRun()
  const field = useRef<HTMLTextAreaElement>(null)
  const resumeEditing = useRef(false)
  useEffect(() => {
    if (editingNotes) { resumeEditing.current = true; return }
    if (!resumeEditing.current) return
    // A closed narrow card hides the field. Focus it only after the card has reopened.
    if (!open) { setOpen(true); return }
    resumeEditing.current = false
    field.current?.focus()
  }, [editingNotes, open])
  async function saveMedia(media_id: string, change: { action: 'set_alt'; alt: string } | { action: 'remove' }) {
    if (!onMediaSaved || editingNotes || mediaEdit.busy) return
    await mediaEdit.run(async () => {
      try {
        return await runAction<Saved>('stump.items.media', { ...change, media_id, idempotency_key: key() })
      } finally { await onMediaSaved() }
    }, done => savedNote([done.after_save]))
  }
  const saved = checked ?? variant.count
  const meter = saved && knownNetwork(saved.network) ? measure(text, saved.network, domains,
    { text: variant.sent_text ?? variant.text, tagged_text: variant.tagged_text, count: saved }) : null
  const flagged = !!meter?.count.over || !!meter?.lastOver || !!copy.status && copy.invalid
    || flags.some(flag => flag.code !== 'over_limit' || !meter)
  const countId = `variant-count-${variant.item_id}`
  // "Fix claim": open the card, put the cursor in its text and select the claim, so typing replaces it.
  useEffect(() => {
    if (!select) return
    setOpen(true)
    const frame = requestAnimationFrame(() => {
      const box = field.current
      if (!box) return
      box.focus({ preventScroll: true })
      if (select.range) box.setSelectionRange(select.range[0], select.range[1])
      box.scrollIntoView({ block: 'center', behavior: 'smooth' })
      onSelected()
    })
    return () => cancelAnimationFrame(frame)
  }, [select?.at])
  return <article className={flagged ? 'st-variant flagged' : 'st-variant'} aria-label={variant.network ? `${networkName(variant.network)} variant` : 'Post'}>
    <button className="st-variant-head st-chips" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <strong>{variant.network ? networkName(variant.network) : 'Post'}</strong>
      {variant.source_changed ? <span className="st-pill held">Source changed</span> : null}
      {variant.differs_from_master ? <span className="st-pill">Edited</span> : null}
      {GONE[variant.state] ? <span className="st-pill">{GONE[variant.state]}</span> : variant.state === 'paused' ? <span className="st-pill held">Paused</span> : null}
      {meter ? <CountLabel id={countId} meter={meter} status={copy.status} /> : <span id={countId} role="status">{copy.status}</span>}
      <span className="st-chevron" aria-hidden="true"><Icon name="chevronRight" /></span>
    </button>
    <div className={open ? 'st-variant-body open' : 'st-variant-body'}>
      <label className="st-sr" htmlFor={`variant-${variant.item_id}`}>{variant.network ? `${networkName(variant.network)} text` : 'Post text'}</label>
      <div className="st-variant-field">
        <Marked text={text} network={saved && knownNetwork(saved.network) ? saved.network : null} limit={meter?.count.over && meter.tags !== 'after' ? meter.count.limit : null} claims={text === variant.text ? claims : []} />
        <textarea ref={field} id={`variant-${variant.item_id}`} aria-describedby={`${countId} ${countId}-limit${editingNotes ? ' note-status' : ''}`} aria-invalid={copy.invalid} value={text} rows={6} spellCheck readOnly={editingNotes || !!GONE[variant.state]} onChange={event => copy.change(event.target.value)} onBlur={GONE[variant.state] ? undefined : copy.blur} />
      </div>
      <SaveLimit id={`${countId}-limit`} length={copy.length} show={variant.network === 'facebook' && !GONE[variant.state]} blank={!!copy.status && !text.trim()} />
      {copy.recovery}
      {variant.media?.length ? <ul className="st-list st-draft-resources" aria-label="Images">
        {variant.media.map(image => <li key={image.id}>
          {image.name}{image.alt ? ` · ${image.alt}` : ''}
          {!image.alt && onMediaSaved ? <form className="st-actions" onSubmit={async event => {
            event.preventDefault()
            const alt = String(new FormData(event.currentTarget).get('alt')).trim()
            if (!alt) return
            await saveMedia(image.id, { action: 'set_alt', alt })
          }}>
            <label className="st-field">Alt text for {image.name}<input name="alt" required maxLength={2000} disabled={editingNotes || mediaEdit.busy} /></label>
            <button className="st-button outline" disabled={editingNotes || mediaEdit.busy}>Save alt text</button>
          </form> : null}
          {onMediaSaved && !GONE[variant.state] ? <button className="st-button outline" type="button" aria-label={`Remove ${image.name}`}
            disabled={editingNotes || mediaEdit.busy} onClick={() => void saveMedia(image.id, { action: 'remove' })}>Remove</button> : null}
        </li>)}
      </ul> : null}
      {mediaEdit.message && !editingNotes && !copy.status ? <Outcome message={mediaEdit.message} /> : null}
    </div>
    {children?.({ open, onOpen: () => setOpen(true), mediaBusy: mediaEdit.busy })}
    <div className="st-variant-review">
      <HydrationUnit><ReviewLinks key={variant.revision} itemId={variant.item_id} revision={variant.revision} /></HydrationUnit>
    </div>
  </article>
}

/** The variant's text drawn under its field: links in emerald text, and the part past the limit and each claim that differs from its proof on the danger tint. */
function Marked({ text, network, limit, claims }: { text: string; network: Network | null; limit: number | null; claims: Array<[number, number]> }) {
  const links = extractUrls(text)
  const marks = limit !== null && network ? [...claims, ...overflowRanges(text, network, limit, links)] : claims
  const stops = [...new Set([0, text.length, ...links.flatMap(link => [link.start, link.end]), ...marks.flat()])].filter(at => at <= text.length).sort((a, b) => a - b)
  const parts = stops.slice(0, -1).map((start, index) => ({ start, end: stops[index + 1]! })).filter(part => part.end > part.start)
  return <div className="st-variant-marks" aria-hidden="true">{parts.map(part => {
    const piece = text.slice(part.start, part.end), link = links.some(item => part.start >= item.start && part.end <= item.end)
    const marked = marks.some(([start, end]) => part.start >= start && part.end <= end)
    const inner = link ? <span className="st-link">{piece}</span> : piece
    return marked ? <mark key={part.start}>{inner}</mark> : <span key={part.start}>{inner}</span>
  })}{'\n'}</div>
}

/**
 * The schedule time as a pill ("Tue, Nov 3 · 9:00 AM MT") that opens a day, time and time zone picker; the value is a
 * wall-clock "YYYY-MM-DDTHH:mm" in `zone`, so changing the zone keeps the time and moves the instant.
 */
function WhenPicker({ value, zone, zones, onChange, onZone }: { value: string; zone: string; zones: string[]; onChange(value: string): void; onZone(zone: string): void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  const at = new Date(instantIn(value, zone))
  const abbr = (() => { try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortGeneric' }).formatToParts(at).find(part => part.type === 'timeZoneName')?.value ?? '' } catch { return '' } })()
  const time = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' })
  const day = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options }).format(at)
  const label = Number.isNaN(at.getTime()) ? 'Pick a time' : `${day({ weekday: 'short', month: 'short', day: 'numeric' })} · ${time.format(at)}${abbr ? ` ${abbr}` : ''}`
  // Under 600 px the bar shows the short form ("Oct 30 · 7:00 AM"), so the time always reads whole.
  const short = Number.isNaN(at.getTime()) ? label : `${day({ month: 'short', day: 'numeric' })} · ${time.format(at)}`
  // At 480 and under, a time on the hour drops its minutes ("Oct 30 · 10 AM"), so the bar keeps one row beside the held note.
  const tiny = Number.isNaN(at.getTime()) ? label : `${day({ month: 'short', day: 'numeric' })} · ${value.endsWith(':00') ? day({ hour: 'numeric' }) : time.format(at)}`
  const [dayPart, timePart] = value.split('T')
  return <div className="st-when" ref={box}>
    <button type="button" className="st-when-pill" aria-haspopup="dialog" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>
      <Icon name="calendar" /><span className="st-when-long">{label}</span><span className="st-when-short" aria-hidden="true">{short}</span><span className="st-when-tiny" aria-hidden="true">{tiny}</span><Icon name="chevronDown" />
    </button>
    {open ? <div className="st-when-pop" role="dialog" aria-label="When it goes out">
      <label className="st-field">Day<input type="date" value={dayPart ?? ''} onChange={event => event.target.value && onChange(`${event.target.value}T${timePart ?? '09:00'}`)} /></label>
      <label className="st-field">Time<input type="time" step={300} value={timePart ?? ''} onChange={event => event.target.value && onChange(`${dayPart}T${event.target.value}`)} /></label>
      <SelectField label="Time zone" value={zone} onChange={event => onZone(event.target.value)}>
        {zones.map(id => <option key={id} value={id}>{zoneName(id)}</option>)}</SelectField>
      <button type="button" className="st-button primary small" onClick={() => setOpen(false)}>Done</button>
    </div> : null}
  </div>
}
