// Rows of the drafting tables and the records both doors return for them.
import { shownHold } from '../imports/old-queue.ts'
import { itemContent } from '../links/content.ts'
import type { DraftEdits } from './editorial.ts'
import type { ToneStatus } from './tone.ts'
import type { Claim, ClaimProof, ProductProfile } from '../lib/claims/index.ts'

export type Row = Record<string, unknown>

export const parse = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== 'string') return (value ?? fallback) as T
  try { return JSON.parse(value) as T } catch { return fallback }
}
export const iso = (value: unknown) => typeof value === 'number' ? new Date(value).toISOString() : null
export const today = (now: number) => new Date(now).toISOString().slice(0, 10)
const text = (value: unknown) => typeof value === 'string' ? value : null

export interface ProductRecord {
  id: string; name: string; other_names: string[]; description: string | null; audience: string | null
  urls: string[]; competitors: string[]; words_use: string[]; words_avoid: string[]; tone: string
  /** Its names count only written as recorded ("Rota", not "rota"). */
  match_case: boolean; revision: number; updated_at: string | null
}
export const productRecord = (row: Row): ProductRecord => ({
  id: String(row.id), name: String(row.name), other_names: parse(row.names, []), description: text(row.description), audience: text(row.audience),
  urls: parse(row.urls, []), competitors: parse(row.competitors, []), words_use: parse(row.use_words, []),
  words_avoid: parse(row.avoid_words, []), tone: (() => { const tone = parse<unknown>(row.tone, ''); return typeof tone === 'string' ? tone : '' })(),
  match_case: Number(row.match_case ?? 0) === 1, revision: Number(row.revision), updated_at: iso(row.updated_at),
})
/** A product as the claim check reads it: names, URLs, competitors and avoided words. */
export const productProfile = (product: ProductRecord): ProductProfile => ({
  id: product.id, name: product.name, other_names: product.other_names, urls: product.urls, competitors: product.competitors, avoid: product.words_avoid,
  ...(product.match_case ? { case_sensitive: true } : {}),
})

export interface ClaimRecord {
  id: string; product_id: string | null; kind: Claim['kind']; text: string; proof: string | (ClaimProof & { unit?: string }) | null; owner_id: string; review_on: string | null
  reason: string | null; competitor: string | null; source_url: string | null; source_date: string | null; aliases: string[]; revision: number
  /** When it was retired and by whom: a retired claim backs no draft (STUMP-BRAND-003.6). */
  retired_at: string | null; retired_by: string | null
}
export const claimRecord = (row: Row): ClaimRecord => ({
  id: String(row.id), product_id: text(row.product_id), kind: row.kind as Claim['kind'], text: String(row.text), proof: parse(row.proof, null),
  owner_id: String(row.owner_id), review_on: text(row.review_on), reason: text(row.reason), competitor: text(row.competitor), source_url: text(row.source_url),
  source_date: text(row.source_date), aliases: parse(row.aliases, []), revision: Number(row.revision),
  retired_at: iso(row.retired_at), retired_by: text(row.retired_by),
})
/** A stored proof as the claim check reads it: a number with its unit apart becomes one value ($30, 30%, 2x, 40 hours). */
export function libProof(proof: string | (ClaimProof & { unit?: string }) | null | undefined): string | ClaimProof | undefined {
  if (proof === null || proof === undefined || typeof proof === 'string') return proof ?? undefined
  const { unit, ...rest } = proof
  if (unit === undefined || rest.number === undefined) return rest
  const value = String(rest.number).trim(), mark = unit.trim()
  const number = /^[$€£¥]$/u.test(mark) ? `${mark}${value}` : /^(%|x|×)$/iu.test(mark) ? `${value}${mark}` : `${value} ${mark}`
  return { ...rest, number }
}

/** A claim as the claim check reads it. */
export const libClaim = (claim: ClaimRecord): Claim => ({
  id: claim.id, kind: claim.kind, text: claim.text, aliases: claim.aliases, owner_id: claim.owner_id,
  ...(claim.product_id ? { product_id: claim.product_id } : {}), ...(claim.proof !== null ? { proof: libProof(claim.proof) } : {}),
  ...(claim.review_on ? { review_on: claim.review_on } : {}), ...(claim.reason ? { reason: claim.reason } : {}),
  ...(claim.competitor ? { competitor: claim.competitor } : {}), ...(claim.source_url ? { source_url: claim.source_url } : {}),
  ...(claim.source_date ? { source_date: claim.source_date } : {}),
})

export interface Flag { code: string; blocking: boolean; [fact: string]: unknown }

export interface SourceRef { url: string; title?: string | null; release_id?: string; version?: number }

/** Only standalone post copy can have local editorial notes. State decides
 * whether the notes are editable or kept just for history. */
export function localPost(row: Row) {
  return row.format === 'post' && typeof row.text === 'string' && !row.parts && !row.master_id && !row.account_id
    && row.scheduled_at == null && row.posted_at == null && !row.network_id && !row.url
}

// Keep local working notes out of the options returned with every listing,
// preview and completed item. Get reads the full history for the open draft.
function itemOptions(row: Row): { options: Row; draft_summary?: { alternates?: number; comments?: number; change_requests?: number } } {
  const stored = parse<Record<string, unknown>>(row.options, {})
  if (!stored?.draft_edits && !row.return_count) return { options: stored }
  const { draft_edits, ...options } = stored ?? {}
  if (row.state !== 'draft' || !localPost(row)) return { options }
  const notes = draft_edits as DraftEdits | undefined
  return { options, draft_summary: { alternates: notes?.alternates.length ?? (Array.isArray(options.alternates) ? options.alternates.length : 0),
    comments: notes?.comments.length ?? 0, ...(typeof row.return_count === 'number' ? { change_requests: row.return_count } : {}) } }
}

export interface DraftHandoff { id: string; state: string; prepared_revision: number | null; item_revision: number | null }

export const itemRecord = (row: Row) => ({
  id: String(row.id), utm_content: itemContent(String(row.id), row.utm_content), format: row.format, network: row.network ?? null, account_id: row.account_id ?? null, venue_id: row.venue_id ?? null,
  ...(row.handoff ? { handoff: JSON.parse(String(row.handoff)) as DraftHandoff } : {}),
  person_id: row.person_id, product_id: row.product_id ?? null, master_id: row.master_id ?? null, state: row.state, revision: Number(row.revision),
  ...(typeof row.signoff_state === 'string' ? { signoff_state: row.signoff_state } : {}),
  ...(row.tone_status ? { tone_status: row.tone_status as ToneStatus } : {}),
  text: row.text ?? null, parts: parse(row.parts, null), flags: parse<Flag[]>(row.flags, []), routes: parse(row.routes, []),
  claims_used: parse<string[]>(row.claims_used, []), sources: parse<SourceRef[]>(row.sources, []), source_changed: Number(row.source_changed) === 1, ai: parse(row.ai, null), url: row.url ?? null,
  network_id: row.network_id ?? null, scheduled_at: iso(row.scheduled_at), time_zone: row.time_zone ?? null, hold: shownHold(row),
  error: parse(row.error, null), recipient: parse(row.recipient, null), subject: row.subject ?? null, reply_to: parse(row.reply_to, null),
  differs_from_master: Number(row.differs_from_master ?? 0) === 1, campaign: row.campaign ?? null, ...itemOptions(row),
  agent: parse(row.agent, null), approved_by: parse(row.approved_by, null), created_by: row.created_by, created_at: iso(row.created_at), updated_at: iso(row.updated_at),
})
export type ItemRecord = ReturnType<typeof itemRecord>

/** The text an item says, threads joined part by part. */
export const itemText = (item: { text?: unknown; parts?: unknown }) => {
  const parts = Array.isArray(item.parts) ? item.parts as string[] : parse<string[] | null>(item.parts, null)
  return parts?.length ? parts.join('\n\n') : String(item.text ?? '')
}

export const voiceRecord = (row: Row, person: { status: string; display_name: string } | null) => ({
  id: String(row.id), person_id: String(row.person_id), name: person ? `${person.display_name}'s voice` : 'Voice',
  samples: parse<string[]>(row.samples, []), do: parse<string[]>(row.do_list, []), dont: parse<string[]>(row.dont_list, []),
  // A removed person's guide is archived with them and drafts nothing (STUMP-BRAND-002.5).
  state: !person || person.status === 'removed' ? 'archived' : 'active', revision: Number(row.revision), updated_at: iso(row.updated_at),
})
export type VoiceRecord = ReturnType<typeof voiceRecord>

export const contactRecord = (row: Row) => ({
  id: String(row.id), kind: row.kind, name: row.name, beat: row.beat ?? null, publication: row.publication ?? null,
  topics: parse<string[]>(row.topics, []), contact_route: parse<Record<string, unknown> | null>(row.contact_route, null), created_at: iso(row.created_at),
})

export const masterRecord = (row: Row) => ({
  id: String(row.id), person_id: String(row.person_id), product_id: row.product_id ?? null, text: String(row.text),
  account_ids: parse<string[]>(row.account_ids, []), sources: parse<SourceRef[]>(row.sources, []), revision: Number(row.revision), updated_at: iso(row.updated_at),
})
