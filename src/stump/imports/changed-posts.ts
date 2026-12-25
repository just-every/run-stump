import { wallTime } from '../publish/time.ts'
import type { RowChange } from './social-changes.ts'

const SHOWN = 10
const change = ({ field, before, after }: RowChange['fields'][number], zone: string | null) => {
  const when = (at: unknown) => typeof at === 'number' ? wallTime(at, zone) : 'no time'
  return field === 'text' || field === 'parts' ? 'new words' : field === 'scheduled_at' ? `a new time, ${when(after)} instead of ${when(before)}` : field === 'pictures' || field === 'media' ? 'new pictures' : null
}
const words = (row: RowChange) => row.fields.flatMap(field => change(field, row.time_zone) ?? []).join(', ')
const some = (lines: string[], rest: string) => lines.length > SHOWN ? [...lines.slice(0, SHOWN), `and ${lines.length - SHOWN} more ${rest}`] : lines

/** For the owner who is asked to approve a later file, a line for each post here that it changes, and for each it changed in the old tool but leaves alone because somebody edited it here. */
export function changedPosts(changes: unknown[]): string[] {
  const posts = (changes as RowChange[]).filter(row => row.kind === 'item' && row.name)
  return [
    ...some(posts.filter(row => !row.conflict).map(row => `Changes "${row.name}": ${words(row) || 'its details'}`), 'changed posts'),
    ...some(posts.filter(row => row.conflict && words(row)).map(row => `Does not change "${row.name}", because it was edited here since. The file has ${words(row)}`), 'posts edited here that the file changes'),
  ]
}
