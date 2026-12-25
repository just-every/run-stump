import { originOf } from '../imports/origin.ts'
import { LINK_VERSIONS, SHORT_LINK, shortCodesIn } from '../links/short.ts'
import { CAMPAIGN_TAGS } from '../links/tag.ts'
import { REVIEW } from '../signoff/store.ts'
import { SENT_ELSEWHERE } from './dispatch.ts'
import { ITEM, type FullItemRow } from './items.ts'
import { PICTURES } from './pictures.ts'
import { readOnce, type Look } from './read-once.ts'

type Post = Pick<FullItemRow, 'id' | 'options' | 'text' | 'parts' | 'campaign'>

/** One look at many posts: what a check asks about each of them alone (its pictures, sign-off, campaign and short links, and whether the tool it came from sent it) is read for all of them together. */
export async function lookAt(db: D1Database, rows: Post[], look: Look = readOnce(db)): Promise<Look> {
  const ids = rows.map(row => row.id), campaigns = rows.filter(row => row.campaign).map(row => row.id)
  const sent = rows.flatMap(row => originOf(JSON.parse(row.options))?.sent ?? []), codes = [...new Set(rows.flatMap(row => shortCodesIn([row.text, row.parts, row.options].join('\n'))))]
  await Promise.all(([[PICTURES, 'item_id', ids], [REVIEW, 'item_id', ids], [CAMPAIGN_TAGS.item, 'm.id', campaigns], [SENT_ELSEWHERE, 'id', sent], [SHORT_LINK, 'code', codes], [LINK_VERSIONS, 'code', codes]] as const)
    .map(([sql, column, values]) => values.length && look.together(sql, column, values)))
  return look
}

/** The same for posts known by their ids. */
export async function lookUp(db: D1Database, ids: string[]): Promise<Look> {
  const look = readOnce(db)
  return lookAt(db, [...(await look.together<FullItemRow>(ITEM, 'id', ids)).values()].flat(), look)
}
