import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { EDITORS } from '../people/roles.ts'
import { listPeople, readPerson } from '../people/store.ts'
import { inboxViews, type InboxRow, type InboxView } from './store.ts'

export const INBOX_QUEUES = ['active', 'mine', 'snoozed', 'done'] as const
export type InboxQueue = typeof INBOX_QUEUES[number]

const iso = (stamp: number | null) => stamp === null ? null : new Date(stamp).toISOString()
const canTakeAssignments = `status='active' AND role IN (${EDITORS.map(role => `'${role}'`).join(',')})`

/** Release work in the same batch as a role change or removal. */
export function releaseInboxAssignments(db: D1Database, personId: string) {
  return db.prepare(`UPDATE stump_inbox_items SET assignee_id=NULL,assignment_unread_at=NULL WHERE assignee_id=?
    AND NOT EXISTS(SELECT 1 FROM stump_people WHERE id=? AND ${canTakeAssignments})`).bind(personId, personId)
}

function stateOf(row: InboxRow, now: number): Exclude<InboxQueue, 'mine'> {
  if (row.done_at !== null) return 'done'
  return row.snoozed_until !== null && row.snoozed_until > now ? 'snoozed' : 'active'
}

function triageView(row: InboxRow, now: number) {
  const state = stateOf(row, now)
  return {
    state,
    assignee_id: row.assignee_id,
    labels: JSON.parse(row.labels) as string[],
    snoozed_until: state === 'snoozed' ? iso(row.snoozed_until) : null,
    done_at: iso(row.done_at),
  }
}

/** The work queue excludes posts read only to give a mention its thread context. */
const queues = {
  active: 'i.done_at IS NULL AND (i.snoozed_until IS NULL OR i.snoozed_until<=?)',
  snoozed: 'i.done_at IS NULL AND i.snoozed_until>?',
  done: 'i.done_at IS NOT NULL',
}
const from = "FROM stump_inbox_items i JOIN stump_accounts a ON a.id=i.account_id WHERE i.kind<>'thread' AND a.state<>'disconnected'"

export async function listQueue(ctx: ActionContext, view: InboxQueue, accountId?: string, selectedId?: string) {
  const { db, person } = ctx, now = ctx.now()
  const accountFilter = accountId ? ' AND i.account_id=?' : '', filterArgs = accountId ? [accountId] : []
  const where = view === 'mine' ? `${queues.active} AND i.assignee_id=?` : queues[view]
  const args = view === 'mine' ? [now, person.id] : view === 'done' ? [] : [now]
  const order = `${view === 'snoozed' ? 'i.snoozed_until ASC,' : view === 'done' ? 'i.done_at DESC,' : ''}
    COALESCE(i.occurred_at,i.received_at) DESC,i.id DESC`
  const [queue, wake, unread, cursor] = await db.batch([
    db.prepare(`WITH visible AS (SELECT i.* ${from}${accountFilter} AND ${where} ORDER BY i.id=? DESC,${order} LIMIT 200)
      SELECT * FROM visible i ORDER BY ${order}`).bind(...filterArgs, ...args, selectedId ?? ''),
    db.prepare(`SELECT MIN(i.snoozed_until) AS at ${from}${accountFilter} AND ${queues.snoozed}${view === 'mine' ? ' AND i.assignee_id=?' : ''}`)
      .bind(...filterArgs, now, ...(view === 'mine' ? [person.id] : [])),
    db.prepare(`SELECT i.id,i.account_id,i.author_handle,i.text,i.assignment_unread_at ${from} AND i.assignee_id=? AND i.assignment_unread_at IS NOT NULL
      ORDER BY i.assignment_unread_at DESC,i.id DESC LIMIT 50`).bind(person.id),
    db.prepare('SELECT polled_at,last_error FROM stump_inbox_cursors WHERE account_id=?').bind(accountId ?? null),
  ])
  const rows = queue!.results as unknown as InboxRow[]
  // Each context query stays below D1's parameter limit, even in a full queue.
  const byAccount = new Map<string, InboxRow[][]>()
  for (const row of rows) {
    const groups = byAccount.get(row.account_id) ?? [[]]
    if (groups.at(-1)!.length === 50) groups.push([])
    const group = groups.at(-1)!
    group.push(row)
    byAccount.set(row.account_id, groups)
  }
  const hydrated = (await Promise.all([...byAccount.values()].flat().map(group => inboxViews(db, group)))).flat()
  const items = new Map<string, InboxView>(hydrated.map(item => [item.id, item]))
  const last = cursor!.results[0] as { polled_at: number; last_error: string | null } | undefined
  const next = wake!.results[0] as { at: number | null } | undefined
  const notices = unread!.results as unknown as Pick<InboxRow, 'id' | 'account_id' | 'author_handle' | 'text' | 'assignment_unread_at'>[]
  return {
    items: rows.map(row => ({ ...items.get(row.id)!, ...triageView(row, now) })),
    notifications: notices.map(row => ({
      inbox_item_id: row.id, account_id: row.account_id, author: row.author_handle, text: row.text,
      assigned_at: iso(row.assignment_unread_at),
    })),
    checked_at: new Date(now).toISOString(),
    next_wake_at: iso(next?.at ?? null),
    last_poll: last ? { at: iso(last.polled_at), error: last.last_error ? JSON.parse(last.last_error) as { message?: string } : null } : null,
  }
}

export type QueueResult = Awaited<ReturnType<typeof listQueue>>
export type QueueItem = QueueResult['items'][number]

export async function inboxTeammates(ctx: ActionContext) {
  const people = await listPeople(ctx.db)
  return { items: people.filter(person => person.status === 'active' && EDITORS.includes(person.role))
    .map(({ id, display_name }) => ({ id, display_name })) }
}

async function update(ctx: ActionContext, itemId: string, set: string, values: unknown[], condition = '', guards: unknown[] = []) {
  return ctx.db.prepare(`UPDATE stump_inbox_items SET ${set} WHERE id=? AND kind<>'thread'
    AND EXISTS(SELECT 1 FROM stump_accounts a WHERE a.id=account_id AND a.state<>'disconnected')${condition} RETURNING *`)
    .bind(...values, itemId, ...guards).first<InboxRow>()
}

type Change =
  | { action: 'assign'; assigneeId: string | null }
  | { action: 'label'; labels: string[] }
  | { action: 'snooze'; until: string }
  | { action: 'done' | 'reopen' }

export async function changeTriage(ctx: ActionContext, itemId: string, change: Change) {
  const now = ctx.now()
  let row: InboxRow | null
  switch (change.action) {
    case 'assign': {
      const id = change.assigneeId
      const unavailable = () => refuse('invalid_arguments', { field: 'assignee_id', reason: 'Choose a teammate who has joined and can work the inbox.' })
      if (id) {
        const teammate = await readPerson(ctx.db, id)
        if (!teammate || teammate.status !== 'active' || !EDITORS.includes(teammate.role)) unavailable()
      }
      // Updating the assignment and its notice together keeps a repeat of the same assignment from sending again.
      row = await update(ctx, itemId, 'assignment_unread_at=CASE WHEN ? IS NULL THEN NULL WHEN assignee_id IS NOT ? THEN ? ELSE assignment_unread_at END,assignee_id=?',
        [id, id, now, id], id ? ` AND EXISTS(SELECT 1 FROM stump_people WHERE id=? AND ${canTakeAssignments})` : '', id ? [id] : [])
      break
    }
    case 'label': {
      const labels = new Map<string, string>()
      for (const label of change.labels) {
        const clean = label.trim()
        if (clean && !labels.has(clean.toLowerCase())) labels.set(clean.toLowerCase(), clean)
      }
      row = await update(ctx, itemId, 'labels=?', [JSON.stringify([...labels.values()])])
      break
    }
    case 'snooze': {
      const until = Date.parse(change.until)
      if (!Number.isFinite(until) || until <= now) {
        refuse('invalid_arguments', { field: 'until', reason: 'Choose a snooze time in the future.' })
      }
      row = await update(ctx, itemId, 'snoozed_until=?', [until], ' AND done_at IS NULL')
      if (!row) {
        const done = await ctx.db.prepare(`SELECT 1 ${from} AND i.id=? AND i.done_at IS NOT NULL`).bind(itemId).first()
        if (done) refuse('conflict', { reason: 'Reopen this item before snoozing it.' })
      }
      break
    }
    case 'done':
      row = await update(ctx, itemId, 'done_at=COALESCE(done_at,?),snoozed_until=NULL', [now])
      break
    case 'reopen':
      row = await update(ctx, itemId, 'done_at=NULL,snoozed_until=NULL', [])
      break
  }
  if (!row) refuse('not_found', { inbox_item_id: itemId })
  return { inbox_item_id: row.id, ...triageView(row, now) }
}

export async function acknowledgeAssignment(ctx: ActionContext, itemId: string) {
  const row = await update(ctx, itemId, 'assignment_unread_at=NULL', [], ' AND assignee_id=?', [ctx.person.id])
  if (!row) refuse('not_found', { inbox_item_id: itemId })
  return { inbox_item_id: row.id, state: stateOf(row, ctx.now()) }
}
