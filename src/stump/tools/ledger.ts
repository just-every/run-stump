import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpAction, StumpTool } from '../actions/types.ts'
import { correct, corrections, legalHold, markRemoved, removalClasses } from '../ledger/correct.ts'
import { toCsv } from '../ledger/csv.ts'
import { postTraffic } from '../ledger/traffic.ts'
import { missingCounts, readPerformance } from '../ledger/performance.ts'
import { count, everything, one, page } from '../ledger/query.ts'
import { METRICS, rankedPage } from '../ledger/rank.ts'
import { ADMINS, EDITORS, EVERYONE } from '../people/roles.ts'

// Reading, searching, correcting and exporting the ledger (STUMP-LEDGER-001, -002).
// The entries themselves are written once, by the publishing lane's recorder.
const text = { type: 'string', minLength: 1, maxLength: 200 }
const id = { type: 'string', minLength: 1, maxLength: 64 }
const when = { type: 'string', minLength: 10, maxLength: 40 }
const filters = {
  q: text, venue_id: id, account_id: id, network: text, person_id: id, product_id: id, campaign: text, from: when, to: when,
  route: { enum: ['published', 'handed_off', 'orbit', 'mango'] }, state: { enum: ['posted', 'failed', 'uncertain', 'deleted', 'removed'] },
}
const standard = (measure = 1) => [{ class: 'standard' as const, facts: { measure } }]

const searchAction: StumpAction = {
  roles: EVERYONE, read: true,
  properties: { ...filters, limit: { type: 'integer', minimum: 1, maximum: 200 }, offset: { type: 'integer', minimum: 0, maximum: 1000000 },
    rank_by: { enum: Object.keys(METRICS), description: 'Order past posts by this result, highest first, over the account_id, from, to and other filters. reactions covers likes, comments covers replies, reposts covers shares. Posts without that number are left out and counted in unmeasured, never ranked as zero.' } },
  async classify(args, ctx) { return standard(await count(args, ctx)) },
  run: (args, ctx) => args.rank_by ? rankedPage(args, ctx) : page(args, ctx),
}

/** The venue or the person a history is of; exactly one. */
function historyScope(args: Args): { venue_id: string } | { person_id: string } {
  const venue = typeof args.venue_id === 'string' ? args.venue_id : undefined, person = typeof args.person_id === 'string' ? args.person_id : undefined
  if ((venue === undefined) === (person === undefined)) refuse('invalid_arguments', { field: 'venue_id', reason: 'Name a venue or a person.' })
  return venue ? { venue_id: venue } : { person_id: person as string }
}

/** A venue's or a person's history: everything posted there or by them, newest first, removals included. */
async function history(args: Args, ctx: ActionContext) {
  const scope = historyScope(args)
  return { ...scope, ...await page({ limit: args.limit, offset: args.offset }, ctx, scope) }
}

export const ledgerTools: StumpTool[] = [{
  name: 'stump.ledger.search', title: 'Search the ledger',
  description: 'Search published, handed-off and imported posts, find the best past posts of an account and period with search rank_by, read an entry with its versions, tagged link clicks, Vane visits and signup visits, and first-week performance on Bluesky, Mastodon, Facebook and Instagram (null is unknown, never zero; performance_note says why the newest reading is empty), read venue or person history, and export a filtered view as CSV.',
  scope: 'stump:ledger', untrusted: true, classes: ['standard'], clauses: ['STUMP-LEDGER-001', 'STUMP-LEDGER-002', 'STUMP-LEDGER-003', 'STUMP-LINK-003'],
  actions: {
    search: searchAction,
    get: {
      roles: EVERYONE, read: true,
      properties: { entry_id: id }, required: ['entry_id'],
      classify: () => standard(),
      target: args => ({ kind: 'ledger', id: String(args.entry_id) }),
      async run(args, ctx) {
        const { entry } = await one(ctx, String(args.entry_id))
        const [performance, traffic] = await Promise.all([readPerformance(ctx.db, entry), postTraffic(ctx, entry)])
        const performance_note = await missingCounts(ctx.db, entry, performance)
        return { ...entry, performance, ...(performance_note ? { performance_note } : {}), traffic }
      },
    },
    history: {
      roles: EVERYONE, read: true,
      properties: { venue_id: id, person_id: id, limit: { type: 'integer', minimum: 1, maximum: 200 }, offset: { type: 'integer', minimum: 0, maximum: 1000000 } },
      async classify(args, ctx) { return standard(await count(args, ctx, historyScope(args))) },
      run: history,
    },
    export_csv: {
      roles: EVERYONE, read: true,
      properties: filters,
      async classify(args, ctx) { return standard(await count(args, ctx)) },
      async run(args, ctx) {
        const view = await everything(args, ctx)
        return { csv: toCsv(view.rows, view.versions), rows: view.rows.length, total: view.total, truncated: view.rows.length < view.total }
      },
    },
  },
}, {
  name: 'stump.ledger.correct', title: 'Correct the ledger',
  description: 'Add a corrected version of a ledger entry (the earlier versions stay readable), mark a post removed with the reason (a post a company account published is deleted at its network, unless an entry for that post is under legal hold; an entry whose network id was corrected is marked removed without a delete; once it is removed, a corrected version no longer counts as a repeat of it, so save the held one again), or put a legal hold on an entry.',
  scope: 'stump:ledger', untrusted: true, classes: ['standard', 'destructive', 'external'], clauses: ['STUMP-LEDGER-001'],
  actions: {
    correct: {
      roles: EDITORS,
      properties: {
        entry_id: id, note: { type: 'string', minLength: 1, maxLength: 500 },
        text: { type: 'string', minLength: 1, maxLength: 20000 }, url: { type: 'string', minLength: 1, maxLength: 2048 }, network_id: { type: 'string', minLength: 1, maxLength: 200 },
        campaign: text, product_id: id, disclosure_line: { type: 'string', minLength: 1, maxLength: 500 },
      },
      required: ['entry_id', 'note'],
      classify: () => standard(),
      summary: args => ({ target: { name: `Correct ledger entry ${String(args.entry_id)}` } }),
      target: args => ({ kind: 'ledger', id: String(args.entry_id) }),
      run: correct,
    },
    mark_removed: {
      roles: EDITORS,
      properties: { entry_id: id, reason: { type: 'string', minLength: 1, maxLength: 500 } }, required: ['entry_id', 'reason'],
      // Deleting the company's own post at its network computes destructive and external from the entry's records.
      classify: removalClasses,
      async summary(args, ctx) {
        const { entry } = await one(ctx, String(args.entry_id)), where = entry.network ? ` on ${entry.network}` : ''
        const deletes = (await removalClasses(args, ctx)).some(item => item.class === 'destructive')
        return { target: { id: entry.id, name: deletes ? `Delete a post${where} and mark it removed here` : `Mark a post${where} removed here; nothing is deleted at a network` }, items: [String(entry.text ?? 'No text on record'), ...(entry.url ? [String(entry.url)] : []), `Reason: ${String(args.reason)}`] }
      },
      target: args => ({ kind: 'ledger', id: String(args.entry_id) }),
      run: markRemoved,
    },
    corrections: {
      roles: EVERYONE, read: true,
      properties: { entry_id: id, limit: { type: 'integer', minimum: 1, maximum: 200 } },
      classify: () => standard(0),
      run: corrections,
    },
    legal_hold: {
      roles: ADMINS,
      properties: { entry_id: id, reason: { type: 'string', minLength: 1, maxLength: 500 } }, required: ['entry_id', 'reason'],
      classify: () => standard(),
      summary: args => ({ target: { name: `Put ledger entry ${String(args.entry_id)} on legal hold` } }),
      target: args => ({ kind: 'ledger', id: String(args.entry_id) }),
      run: legalHold,
    },
  },
}]
