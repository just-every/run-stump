export const COMPANY = 'Juniper Fieldwork'
export const PRODUCT = 'demo-juniper-calendar'
export const COMPETITORS = ['Route Finch', 'Crew Ledger'] as const
export const SITE = 'https://juniper-fieldwork.example'
export const TEAMMATE = 'demo-nadia-flores'
export const X_ACCOUNT = 'demo-juniper-x'
export const BLUESKY_ACCOUNT = 'demo-juniper-bluesky'
export const FORUM = 'demo-field-notes'
export const FORUM_URL = 'https://field-notes.example'
export const DISCLOSURE = 'I work on Juniper Calendar.'
export const CLAIM = 'demo-calendar-export'
export const CLAIM_TEXT = 'Juniper Calendar exports bookings as CSV.'
export const PROOF = SITE + '/docs/export-bookings'
export const CAMPAIGN = 'calendar-export'
export const HOUR = 60 * 60_000
export const DAY = 24 * HOUR

type Column = string | number | null

export interface Sample {
  owner: string
  now: number
  stamp: { created_by: string; created_at: number; updated_at: number }
  add(table: string, row: Record<string, Column>, key?: string[]): void
}
