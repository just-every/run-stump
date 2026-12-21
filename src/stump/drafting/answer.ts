// STUMP-VENUE-002. Only the latest native decision can establish that
// the promotion thread does not apply to this exact manual reply.
import { runningPair } from '../../modules/agent-door/pairing.ts'
import { sha256Hex } from '../lib/discovery/http.ts'
import { eligibility, type MemberRow } from '../venues/members.ts'
import { ruleWarnings } from '../venues/review.ts'
import { rulesOf, type VenueRow } from '../venues/model.ts'
import { holdFor, routesFor } from '../venues/rules.ts'
import { heldForImport } from '../items/state.ts'
import { parse, type Row } from './records.ts'

interface Decision {
  id: string; sequence: number; context_hash: string; decision: 'noncommercial' | 'promotion' | 'withdrawn'
  agent_id: string | null; agent_name: string | null
  reviewer_id: string; reviewer: string; authorized: number; reason: string; at: number
}

// Use the same live delegation check on inspection, decision and reservation.
// The identity comes from the authenticated call, never a draft argument.
export const liveReviewer = `(r.agent_id IS NULL OR (
  EXISTS(SELECT 1 FROM agent_door_agents a WHERE a.id=r.agent_id AND a.sponsor=r.reviewer_id AND a.revoked=0)
  AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE stopped=1)
  AND (r.consent_id IS NULL OR EXISTS(SELECT 1 FROM agent_door_state s WHERE s.id=1
    AND ${runningPair}
    AND json_type(s.envelope,'$.document')='object'
    AND json_extract(s.envelope,'$.exp')>unixepoch()
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=r.agent_id)
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=r.consent_id)
  ))))`

// A Worker predating delegation must never mistake an agent decision for a person's.
export const decisionHash = (hash: string, agent: string | null) => agent ? 'agent:' + hash : hash

function inForum(home: string, target: string) {
  try {
    const base = new URL(home), url = new URL(target)
    return url.protocol === 'https:' && !url.username && !url.password && url.origin === base.origin
      && url.href === target && url.pathname.startsWith(base.pathname.replace(/\/?$/, '/')) && url.href !== base.href
  } catch { return false }
}

export async function answerReview(db: D1Database, venue: VenueRow, row: Row, now: number) {
  if (row.format !== 'reply' || row.venue_id !== venue.id || !row.id || !row.revision) return null
  const rules = rulesOf(venue), question = parse<{ url?: string }>(row.reply_to, {}).url
  const latest = await db.prepare(`SELECT r.*,p.display_name AS reviewer,
      (p.status='active' AND p.role IN ('owner','admin','editor') AND p.revision=r.reviewer_revision AND ${liveReviewer}) AS authorized
    FROM stump_answer_reviews r LEFT JOIN stump_people p ON p.id=r.reviewer_id
    WHERE item_id=? ORDER BY sequence DESC LIMIT 1`).bind(row.id).first<Decision>()
  if (!latest && rules.self_promotion?.value !== 'thread') return null
  const member = await db.prepare('SELECT * FROM stump_venue_members WHERE venue_id=? AND person_id=?')
    .bind(venue.id, row.person_id).first<MemberRow>()
  const person = await db.prepare('SELECT id,display_name,role,status,revision FROM stump_people WHERE id=?').bind(row.person_id)
    .first<{ id: string; display_name: string; role: string; status: string; revision: number }>()
  const membership = await db.prepare(`SELECT count(*) AS version FROM stump_venue_history
    WHERE venue_id=? AND action='member_add' AND json_extract(detail,'$.person_id')=?`).bind(venue.id, row.person_id).first<number>('version')
  const media = await db.prepare('SELECT id FROM stump_media WHERE item_id=? LIMIT 1').bind(row.id).first()
  const hold = parse<{ rule?: string; venue_id?: string }>(row.hold, {})
  const ordinary = row.state === 'held' ? hold.rule === 'self_promotion' && hold.venue_id === venue.id
    : ['draft', 'ready'].includes(String(row.state)) && !row.hold
  const routes = routesFor(venue)
  const warnings = await ruleWarnings(db, venue, now)
  const problem = !ordinary || heldForImport(row) ? 'Resolve the existing hold or delivery first.'
    : !row.text || row.parts || media || row.account_id || !row.product_id ? 'Use a saved text reply for a member without a connected account or media.'
    : !venue.url || !question || !inForum(venue.url, question) || !['forum', 'subreddit'].includes(venue.kind) ? 'Choose the exact question in this forum.'
    : venue.status !== 'ready' || rules.posting?.value !== 'members_only' || !routes.routes.includes('handoff_draft')
      || !['allowed', 'allowed_with_disclosure'].includes(String(rules.ai_text?.value)) || routes.unsourced.length
      || rules.self_promotion?.value !== 'thread' || !rules.self_promotion.thread_url || !inForum(venue.url, rules.self_promotion.thread_url)
      || holdFor(venue, { account_id: null, text: String(row.text), parts: null, reply_to: String(row.reply_to), options: String(row.options) })?.rule !== 'self_promotion'
      ? 'Check the sourced posting, AI and promotion rules. Only an outside-thread member reply can be reviewed.'
    : warnings.length ? warnings.map(warning => warning.reason).join(' ')
    : !person || person.status !== 'active' || person.role === 'viewer' || !member?.handle || !eligibility(venue, person.id, member, now).eligible
      ? 'An active member must meet every venue gate.' : null
  // Restoring or saving the same words again cannot erase their authorship.
  const revisions = await db.prepare(`SELECT revision,agent_id FROM stump_item_revisions
    WHERE item_id=? AND text=? AND revision<=?`).bind(row.id, row.text, row.revision)
    .all<{ revision: number; agent_id: string | null }>()
  const authors = revisions.results.some(entry => entry.revision === row.revision)
    ? revisions.results.flatMap(entry => entry.agent_id ? [entry.agent_id] : []) : null
  const context = {
    item_id: String(row.id), revision: Number(row.revision), text: String(row.text), question: question ?? null,
    product_id: row.product_id, campaign: row.campaign, account_id: row.account_id, network: row.network,
    venue_id: venue.id, venue: venue.name, venue_url: venue.url, venue_revision: venue.revision, rules,
    person, member, membership, agent_written: !!row.agent || !!authors?.length, ai_written: !!row.ai,
  }
  const hash = await sha256Hex(JSON.stringify([context, row.options, row.reply_to, row.sources]))
  const current = latest && latest.context_hash === decisionHash(hash, latest.agent_id) && latest.authorized && !problem
  const status = !latest ? 'unreviewed' : current ? latest.decision : 'stale'
  const next = status === 'noncommercial' ? 'Only the promotion thread restriction is cleared. Recheck all flags and request a manual hand-off with answer_review_id.'
    : problem ?? (status === 'promotion' ? 'Keep promotion in the recorded thread.' : 'Request decide_answer from an independent reviewer with editor authority under company policy, or ask an editor in Compose.')
  return {
    context, authors, hash, sequence: latest?.sequence ?? 0, status, next, problem,
    fingerprint: await sha256Hex(JSON.stringify([hash, latest?.id ?? null, status])),
    decision: latest && current ? { id: latest.id, reviewer: latest.reviewer, reviewer_id: latest.reviewer_id,
      agent_id: latest.agent_id, agent_name: latest.agent_name, reason: latest.reason, at: new Date(latest.at).toISOString() } : null,
  }
}

export type AnswerReview = NonNullable<Awaited<ReturnType<typeof answerReview>>>
export const answerStatus = ({ status, next, decision }: AnswerReview) => ({ status, next, decision })

// Recheck mutable evidence in the same write as the decision or hand-off.
// Membership updates do not advance the venue revision.
export function memberGuard(context: AnswerReview['context']) {
  const { member, person, membership } = context
  return {
    sql: `EXISTS(SELECT 1 FROM stump_venue_members m JOIN stump_people p ON p.id=m.person_id
      WHERE m.venue_id=? AND m.person_id=? AND m.handle=? AND m.karma IS ? AND m.joined_on IS ? AND p.revision=? AND p.status='active'
      AND (SELECT count(*) FROM stump_venue_history WHERE venue_id=m.venue_id AND action='member_add'
        AND json_extract(detail,'$.person_id')=m.person_id)=?)`,
    values: [context.venue_id, person!.id, member!.handle, member!.karma, member!.joined_on, person!.revision, membership],
  }
}

export function answerGuard(review: AnswerReview) {
  const live = memberGuard(review.context)
  return {
    sql: `${live.sql} AND ?=(SELECT r.id FROM stump_answer_reviews r LEFT JOIN stump_people p ON p.id=r.reviewer_id
      WHERE r.item_id=? AND r.sequence=? AND r.decision='noncommercial' AND p.role IN ('owner','admin','editor') AND p.status='active' AND p.revision=r.reviewer_revision AND ${liveReviewer}
      AND NOT EXISTS(SELECT 1 FROM stump_answer_reviews later WHERE later.item_id=r.item_id AND later.sequence>r.sequence)
      AND NOT EXISTS(SELECT 1 FROM stump_media WHERE item_id=r.item_id))`,
    values: [...live.values, review.decision!.id, review.context.item_id, review.sequence],
  }
}
