import { when, words } from '../../ui/kit.tsx'
import { FigureChanges } from './Figures.tsx'

export interface FieldChange { field: string; before: unknown; after: unknown }

const NAMES: Record<string, string> = { text: 'Words', parts: 'Words', url: 'Link', network_id: 'Post ID', posted_at: 'Posted', scheduled_at: 'Time', by: 'Published by', results: 'Figures' }
const TIMES = ['posted_at', 'scheduled_at']
const label = (field: string) => NAMES[field] ?? words(field).replace(/^./, letter => letter.toUpperCase())
/** A plain value as it reads; a structured one, such as a venue's rules, is only named as changed. */
const show = (field: string, value: unknown) => value === null || value === undefined || value === '' ? 'none'
  : TIMES.includes(field) ? when(typeof value === 'number' ? new Date(value).toISOString() : String(value))
    : Array.isArray(value) && value.every(item => typeof item === 'string') ? value.join(' / ') : typeof value === 'object' ? null : String(value)

/** What a file changes on one record: each field before and after. */
export function FieldChanges({ fields }: { fields: FieldChange[] }) {
  return <>{fields.map(({ field, before, after }) => {
    if (field === 'results') return <FigureChanges key={field} before={before as never} after={after as never} />
    const old = show(field, before), next = show(field, after)
    return <div key={field}>{label(field)}{old === null || next === null ? ' changed' : `: ${old} → ${next}`}</div>
  })}</>
}
