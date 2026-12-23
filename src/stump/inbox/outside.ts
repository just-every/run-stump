import { outsideTool, type OutsideEvent } from '../../modules/agent-door/outside.ts'
import { ANSWERED } from './store.ts'

// stump.outside.list: who outside the company wrote to a connected account and waits for an answer, by ids and times
// only. It lists what the inbox's active queue holds, so an answer, Done, Snooze, an erased author and a disconnected
// account take an item off it. What one connected account writes to another is not from outside.
const WAITING = `SELECT i.id,i.received_at FROM stump_inbox_items i
  WHERE i.received_at>=? AND i.done_at IS NULL AND i.kind<>'thread' AND i.engaged_first=1 AND (i.snoozed_until IS NULL OR i.snoozed_until<=?)
    AND EXISTS(SELECT 1 FROM stump_accounts a WHERE a.id=i.account_id AND a.state<>'disconnected')
    AND NOT EXISTS(SELECT 1 FROM stump_accounts own WHERE own.network=i.network AND own.network_user_id=i.author_id)
    AND NOT EXISTS(SELECT 1 FROM stump_items r WHERE r.id=i.reply_item_id AND r.state IN (${ANSWERED.map(state => `'${state}'`).join(',')}))
  ORDER BY i.received_at,i.id LIMIT ?`

export const outsideList = outsideTool('stump', ['STUMP-INBOX-001'], async ({ since, limit }, ctx): Promise<OutsideEvent[]> => {
  const { results } = await ctx.db.prepare(WAITING).bind(Date.parse(since), ctx.now(), limit).all<{ id: string; received_at: number }>()
  // The read this caller holds: a key that only looks opens it at the desk, any other agent in the inbox itself.
  const tool = ctx.scopes.includes('stump:inbox') ? { name: 'stump.inbox.triage', action: 'list' } : { name: 'stump.desk.read', action: 'inbox' }
  return results.map(row => ({ id: row.id, kind: 'wrote', at: new Date(row.received_at).toISOString(), waits: true,
    open: { tool: tool.name, args: { action: tool.action, inbox_item_id: row.id } } }))
})
