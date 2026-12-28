// An editorial date is an earliest preference in UTC. It never sets scheduled_at.
import { NETWORK_LIMITS } from '../lib/text/index.ts'
import type { Rule, SharedLimit } from '../venues/model.ts'
import type { ItemRecord } from './records.ts'

export interface Preference {
  time: string
  note?: string
  thread_url?: string
  flair?: string
}

export interface PlanInput extends Preference {
  venue_revision: number
  product_revision: number
  line?: number
  ref?: string
  choose_for?: string
}

export interface DraftPlan extends Preference {
  source?: { line: number; ref?: string; row: string }
  chosen_for?: string
  choice_order?: number
  ahead_of?: string
  checked: {
    at: string; revision: number; passed: boolean
    venue_id: string; venue_revision: number; product_id: string; product_revision: number
    rules: Record<string, Rule>
    instructions: Record<string, string>; weekday: number | null; shared_limit: SharedLimit | null
  }
}

export const draftPlan = (options: unknown): DraftPlan | undefined => {
  const plan = (options as { draft_plan?: DraftPlan } | null)?.draft_plan
  return plan?.checked?.rules && plan.checked.instructions && typeof plan.time === 'string' ? plan : undefined
}

export function canPlanPost(item: { format: unknown; network: unknown; master_id?: unknown; account_id: unknown }) {
  return item.format === 'post' && !item.master_id && !item.account_id && typeof item.network === 'string' && Object.hasOwn(NETWORK_LIMITS, item.network)
}

export type PlanItem = Pick<ItemRecord, 'id' | 'text' | 'revision' | 'network' | 'product_id' | 'venue_id' | 'flags' | 'options' | 'state' | 'campaign' | 'created_at' | 'handoff' | 'tone_status'> & Partial<Pick<ItemRecord, 'person_id'>>

export const planFields = {
  type: 'object', additionalProperties: false, required: ['time', 'venue_revision', 'product_revision'],
  properties: {
    time: { type: 'string', minLength: 10, maxLength: 32 }, choose_for: { type: 'string', minLength: 10, maxLength: 32 },
    venue_revision: { type: 'integer', minimum: 1 }, product_revision: { type: 'integer', minimum: 1 },
    thread_url: { type: 'string', maxLength: 2048 }, flair: { type: 'string', maxLength: 120 },
    note: { type: 'string', maxLength: 1000 }, line: { type: 'integer', minimum: 1 }, ref: { type: 'string', maxLength: 100 },
  },
}

/** Preserve a day without inventing a time. Reject rollover dates and ambiguous local formats. */
export function planTime(raw: string) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::00)?Z?)?$/.exec(raw.trim())
  if (!match) return null
  const date = match[1]!, at = Date.parse(date)
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== date) return null
  return match[2] ? `${date}T${match[2]}:${match[3]}Z` : date
}

export function preference(input: Preference): Preference {
  return { time: input.time, ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.flair?.trim() ? { flair: input.flair.trim() } : {}), ...(input.thread_url?.trim() ? { thread_url: input.thread_url.trim() } : {}) }
}

/** Compare a sheet row independently of its position or of later changes in Compose. */
export async function sheetRow(item: Pick<PlanItem, 'product_id' | 'venue_id' | 'network' | 'text'> & { campaign?: unknown }, input: Preference) {
  const value = JSON.stringify([item.product_id, item.venue_id, item.network, item.text, item.campaign ?? null, preference(input)])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function webUrl(value: string) {
  try { return /^https?:\/\//i.test(value) && !!new URL(value).hostname } catch { return false }
}
