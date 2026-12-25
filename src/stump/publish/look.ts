import { originOf } from '../imports/origin.ts'
import { SENT_ELSEWHERE } from './dispatch.ts'
import { ITEM, type FullItemRow } from './items.ts'
import { PICTURES } from './pictures.ts'
import { readOnce, type Look } from './read-once.ts'

/** One look at many posts: their pictures, and whether the tool they came from sent them, are read for all of them together. */
export async function lookAt(db: D1Database, rows: Array<Pick<FullItemRow, 'id' | 'options'>>, look: Look = readOnce(db)): Promise<Look> {
  const sent = rows.flatMap(row => originOf(JSON.parse(row.options))?.sent ?? [])
  await Promise.all([rows.length && look.together(PICTURES, 'item_id', rows.map(row => row.id)), sent.length && look.together(SENT_ELSEWHERE, 'id', sent)])
  return look
}

/** The same for posts known by their ids. */
export async function lookUp(db: D1Database, ids: string[]): Promise<Look> {
  const look = readOnce(db)
  return lookAt(db, [...(await look.together<FullItemRow>(ITEM, 'id', ids)).values()].flat(), look)
}
