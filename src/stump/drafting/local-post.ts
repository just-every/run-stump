/** Only standalone post copy can have local editorial notes. State decides
 * whether the notes are editable or kept just for history. The draft list
 * and the Worker share this check without loading record adapters in the browser. */
export function localPost(row: Record<string, unknown>) {
  return row.format === 'post' && typeof row.text === 'string' && !row.parts && !row.master_id && !row.account_id
    && row.scheduled_at == null && row.posted_at == null && !row.network_id && !row.url
}
