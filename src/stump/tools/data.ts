import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { erase, HANDLE_KEYS, removedCount, scopeOf, subjectOf, type Scope } from '../data/erase.ts'
import { JOURNALIST_ROUTE, JOURNALIST_SOURCE } from '../data/erased-uploads.ts'
import { exportErasures, reapplyErasures, returned, type Erasures, type Found, type Returned } from '../data/reapply.ts'
import { ADMINS } from '../people/roles.ts'

// stump.data.erase: erasure of a person outside the company (STUMP-DATA-002).
// The full export and restore are the rer export and rer import commands.
const handle = { anyOf: [{ type: 'string', minLength: 1, maxLength: 300 }, { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 300 } }] }
const subject = {
  type: 'object', additionalProperties: false, required: ['kind'],
  properties: {
    kind: { enum: ['journalist', 'engager'] },
    contact_id: { type: 'string', minLength: 1, maxLength: 64 },
    // The engager's handle on each network or source, so each match stays on its own network: {"x": "alice", "hn": "alice"}.
    handles: {
      type: 'object', additionalProperties: false, minProperties: 1,
      properties: Object.fromEntries(HANDLE_KEYS.map(key => [key, handle])),
    },
  },
}
const digest = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const erasure_id = { type: 'string', minLength: 1, maxLength: 64 }
/** What `export` answers and `reapply` takes: digests, their key and the erasure each belongs to. */
const erasures = {
  type: 'object', additionalProperties: false, required: ['key', 'people', 'posts'],
  properties: {
    key: { anyOf: [digest, { type: 'null' }], writeOnly: true },
    people: { type: 'array', maxItems: 20_000, items: { type: 'object', additionalProperties: false, required: ['erasure_id', 'source', 'digest'], properties: { erasure_id, source: { enum: [...HANDLE_KEYS, JOURNALIST_SOURCE, JOURNALIST_ROUTE] }, digest } } },
    posts: { type: 'array', maxItems: 20_000, items: { type: 'object', additionalProperties: false, required: ['erasure_id', 'digest'], properties: { erasure_id, digest } } },
  },
}

/** The records the call would change, read once per call and shared by classify, summary and run. */
const scopes = new WeakMap<ActionContext, Scope>()
async function scope(args: Args, ctx: ActionContext): Promise<Scope> {
  const found = scopes.get(ctx)
  if (found) return found
  const read = await scopeOf(ctx, subjectOf(args))
  scopes.set(ctx, read)
  return read
}
const lists = new WeakMap<ActionContext, Found>()
async function people(args: Args, ctx: ActionContext): Promise<Found> {
  const found = lists.get(ctx)
  if (found) return found
  const read = await returned(ctx, args.erasures as Erasures)
  lists.set(ctx, read)
  return read
}
const removed = (found: Returned[]) => found.reduce((sum, person) => sum + removedCount(person.scope), 0)
const deletes = (read: Scope) => read.entries.filter(entry => entry.route === 'published' && !entry.legal_hold).length

export const dataTools: StumpTool[] = [{
  name: 'stump.data.erase', title: 'Erase a person',
  description: 'Erase a journalist or an engager: their record, contact route, findings, inbox items and offers leave Stump (later polls do not collect them again), pitches keep an anonymised reference, and each of the company\'s posts that names them is asked to be deleted at its network, answered with its outcome. An entry under legal hold is kept. Offers already sent to Orbit are listed, to be erased there too. A backup made before an erasure still holds the person: export answers the erasures made so far without naming anyone, and reapply erases those people again where an older backup was restored.',
  scope: 'stump:data', classes: ['destructive', 'sensitive', 'external'], clauses: ['STUMP-DATA-002', 'STUMP-SURFACE-008', 'STUMP-SURFACE-015'],
  actions: {
    erase: {
      roles: ADMINS,
      properties: { subject }, required: ['subject'],
      // Erasing a person computes destructive with its count, sensitive for the one person, and external for each delete asked of a network.
      async classify(args, ctx) {
        const read = await scope(args, ctx)
        return [
          { class: 'destructive', facts: { measure: removedCount(read) } },
          { class: 'sensitive', facts: { measure: 1, kind: read.subject.kind === 'journalist' ? 'contact route' : 'public handles and post links' } },
          { class: 'external', facts: { measure: deletes(read), counterparty: 'public' } },
        ]
      },
      // What an approver sees names the kind of person and the counts, never who they are.
      async summary(args, ctx) {
        const read = await scope(args, ctx)
        const sent = read.sent.length ? `, ${read.sent.length} already sent to Orbit (erase them there too)` : ''
        return { target: { name: `Erase ${read.subject.kind === 'engager' ? 'an' : 'a'} ${read.subject.kind}: ${removedCount(read)} records, ${read.entries.length} posts naming them${sent}` },
          items: ['Who it is is not written here. Ask whoever made the request.'] }
      },
      async run(args, ctx) {
        return { ...await erase(ctx, await scope(args, ctx)),
          next_step: 'Backups made before now still hold this person. Make a new backup and delete the older ones. Keep the answer of export beside any you must keep, and call reapply with it after restoring one.' }
      },
    },
    export: {
      roles: ADMINS, read: true,
      // The list names nobody, but its key tells whether a name somebody already has is on it.
      async classify(_args, ctx) {
        const { people: hidden, posts } = await exportErasures(ctx.db)
        return [{ class: 'sensitive', facts: { measure: new Set([...hidden, ...posts].map(row => row.erasure_id)).size, kind: 'people erased before' } }]
      },
      summary: () => ({ target: { name: 'Read the list of erasures made so far. This erases nobody' }, items: ['The list names nobody. It keeps those people out after an older backup is restored'] }),
      async run(_args, ctx) { return { erasures: await exportErasures(ctx.db), next_step: 'Keep this private, beside your backups. After restoring a backup older than an erasure, call reapply with it before anyone uses the installation.' } },
    },
    reapply: {
      roles: ADMINS,
      properties: { erasures }, required: ['erasures'],
      async classify(args, ctx) {
        const { people: found } = await people(args, ctx)
        return [
          { class: 'destructive', facts: { measure: removed(found) } },
          { class: 'sensitive', facts: { measure: found.length, kind: 'people erased before' } },
          { class: 'external', facts: { measure: found.reduce((sum, person) => sum + deletes(person.scope), 0), counterparty: 'public' } },
        ]
      },
      // Names what the list does, never the list: its key is private and it can hold thousands of digests.
      async summary(args, ctx) {
        const { people: found } = await people(args, ctx), list = args.erasures as Erasures
        return { target: { name: `Erase again ${found.length} ${found.length === 1 ? 'person' : 'people'} a restored backup brought back: ${removed(found)} records` },
          items: [`Keep out everyone on a list of ${new Set([...list.people, ...list.posts].map(row => row.erasure_id)).size} earlier erasures`] }
      },
      async run(args, ctx) { return reapplyErasures(ctx, args.erasures as Erasures, await people(args, ctx)) },
    },
  },
}]
