import { wallTime } from '../publish/time.ts'
import type { RowChange } from './social-changes.ts'

const SHOWN = 10
const change = ({ field, before, after }: RowChange['fields'][number], zone: string | null) => {
  const when = (at: unknown) => typeof at === 'number' ? wallTime(at, zone) : 'no time'
  return field === 'text' || field === 'parts' ? 'new words' : field === 'scheduled_at' ? `from ${when(before)} to ${when(after)}` : field === 'pictures' || field === 'media' ? 'new pictures' : null
}

/** The posts here that a later file changes, a line each, for the owner who is asked to approve it. An edited post it leaves alone is not one of them. */
export function changedPosts(changes: unknown[]): string[] {
  const posts = (changes as RowChange[]).filter(row => row.kind === 'item' && !row.conflict && row.name)
  const lines = posts.slice(0, SHOWN).map(row => `Changes "${row.name}": ${row.fields.flatMap(field => change(field, row.time_zone) ?? []).join(', ') || 'its details'}`)
  return posts.length > SHOWN ? [...lines, `and ${posts.length - SHOWN} more changed posts`] : lines
}
