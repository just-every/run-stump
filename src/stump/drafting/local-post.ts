import type { ItemRecord } from './records.ts'

/** Only standalone post copy can have local editorial notes. State decides
 * whether the notes are editable or kept just for history. The draft list
 * and the Worker share this check without loading record adapters in the browser. */
export function localPost(row: Record<string, unknown>) {
  return row.format === 'post' && typeof row.text === 'string' && !row.parts && !row.master_id && !row.account_id
    && row.scheduled_at == null && row.posted_at == null && !row.network_id && !row.url
}

/** A standalone post can take the specific thread that currently holds it.
 * Replies and plans already have their own way to choose a destination. */
export function promotionThread(item: ItemRecord) {
  if (!localPost(item) || item.reply_to || item.options?.draft_plan || item.state !== 'held'
    || item.hold?.rule !== 'self_promotion' || item.hold.venue_id !== item.venue_id) return null
  const flag = item.flags.find(f => f.code === 'venue_rule' && f.blocking && f.venue_id === item.venue_id && f.rule === 'self_promotion')
  return typeof flag?.thread_url === 'string' ? flag.thread_url : null
}
