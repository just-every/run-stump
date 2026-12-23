import type { SavedApproval } from '../../modules/agent-door/approvals.ts'
import { unbound } from '../../modules/agent-door/saved-authority.ts'
import type { StumpAction, StumpTool } from '../actions/types.ts'
import { accountTools } from './accounts.ts'
import { brandTools } from './brand.ts'
import { calendarTools } from './calendar.ts'
import { draftTools } from './drafts.ts'
import { findingsTools } from './findings.ts'
import { handoffTools } from './handoffs.ts'
import { ideaTools } from './ideas.ts'
import { inboxTools } from './inbox.ts'
import { ledgerTools } from './ledger.ts'
import { linksTools } from './links.ts'
import { venueTools } from './venues.ts'
import { watchesTools } from './watches.ts'

// stump.desk.read: the desk's everyday reads in one tool that has no write, for an agent the owner lets look and
// nothing else. Each action is the area tool's own read, with that read's roles, classes and answer; only the choice of
// filters is this tool's.

const sources = [...accountTools, ...brandTools, ...calendarTools, ...draftTools, ...findingsTools, ...handoffTools, ...ideaTools, ...inboxTools,
  ...ledgerTools, ...linksTools, ...venueTools, ...watchesTools]

// Arguments that several reads take are declared once here, within what each of them accepts.
const id = { type: 'string', minLength: 1, maxLength: 64 }
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const shared: NonNullable<StumpAction['properties']> = { venue_id: id, product_id: id, from: date, to: date, offset: { type: 'integer', minimum: 0, maximum: 1000000 } }

/** The named read of an area tool, taking only `filters`. It throws when the Worker starts if that read is gone or began to write. */
function read(toolName: string, name: string, ...filters: string[]): StumpAction {
  const action = sources.find(tool => tool.name === toolName)?.actions[name]
  if (!action?.read) throw new TypeError(`${toolName} ${name} is not a read`)
  const required = action.required ?? [], keys = [...new Set([...required, ...filters])]
  for (const key of keys) if (!action.properties?.[key]) throw new TypeError(`${toolName} ${name} takes no ${key}`)
  return {
    roles: action.roles, read: true, required,
    properties: Object.fromEntries(keys.map(key => [key, shared[key] ?? action.properties![key]!])),
    classify: (args, ctx, completed) => action.classify({ ...args, action: name }, ctx, completed),
    run: (args, ctx) => action.run({ ...args, action: name }, ctx),
  }
}

const APPROVALS = 100

/**
 * What waits for a person's yes: the open requests made for the person this call acts for, and for an owner everyone's.
 * Which tool, which agent, until when and the page that shows it. The words of a request stay on that page.
 */
const approvals: StumpAction = {
  roles: read('stump.accounts.connect', 'list').roles, read: true, required: [], properties: {},
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, ctx) {
    const { results } = await ctx.db.prepare(`SELECT id,saved FROM agent_door_approvals WHERE state='pending' AND json_type(saved,'$.tombstone') IS NULL
        AND json_extract(saved,'$.expires_at')>?1 AND (?2 OR json_extract(saved,'$.principal.person.id')=?3)
      ORDER BY json_extract(saved,'$.expires_at'),id LIMIT ${APPROVALS + 1}`)
      .bind(new Date(ctx.now()).toISOString(), ctx.person.role === 'owner' ? 1 : 0, ctx.person.id).all<{ id: string; saved: string }>()
    return {
      items: results.slice(0, APPROVALS).flatMap(row => {
        const saved = JSON.parse(row.saved) as SavedApproval
        // A request from before Business consent was kept with it can no longer run, so it waits for nobody.
        if (unbound(saved)) return []
        const { action, item_id: item } = saved.args ?? {}
        return [{ id: row.id, tool: saved.tool, action: typeof action === 'string' ? action : null, item_id: typeof item === 'string' ? item : null,
          agent: saved.principal.agent.name, asked_for: saved.principal.person.name, expires_at: saved.expires_at,
          url: `${ctx.env.AUTH_ORIGIN}/agents/approvals/${row.id}` }]
      }),
      more: results.length > APPROVALS,
    }
  },
}

export const deskTools: StumpTool[] = [{
  name: 'stump.desk.read', title: 'Look around the desk',
  description: 'Read the desk without changing anything: what waits for a person\'s yes (approvals), connected accounts, the inbox queue, the calendar, drafts, venues with their rules, watches and their findings, products and claims, ideas, open hand-offs, tracking rules, the ledger of what went out, and whether publishing is paused. Each read answers exactly as the tool of that area does. It never polls a network and never spends.',
  scope: 'stump:desk', classes: ['standard'], clauses: ['STUMP-SURFACE-001'], untrusted: true,
  actions: {
    approvals,
    accounts: read('stump.accounts.connect', 'list'),
    inbox: read('stump.inbox.triage', 'list', 'account_id', 'inbox_item_id'),
    calendar: read('stump.calendar.plan', 'range', 'account_id', 'venue_id', 'person_id', 'campaign', 'offset'),
    // Pausing is a live change; reading whether it is on is everyday work, whatever the policy says about live services.
    paused: { ...read('stump.calendar.pause', 'state'), classify: () => [{ class: 'standard', facts: { measure: 0 } }] },
    drafts: read('stump.drafts.revise', 'list', 'venue_id', 'product_id', 'q', 'state', 'offset'),
    draft: read('stump.drafts.revise', 'get'),
    venues: read('stump.venues.manage', 'list', 'q', 'status'),
    venue: read('stump.venues.manage', 'get'),
    venue_rules: read('stump.venues.rules', 'review'),
    watches: read('stump.watches.manage', 'list'),
    findings: read('stump.findings.work', 'list', 'finding_id', 'limit', 'offset', 'view'),
    products: read('stump.brand.manage', 'product_list'),
    claims: read('stump.brand.manage', 'claim_list', 'product_id', 'kind'),
    ideas: read('stump.ideas.manage', 'list', 'active_only', 'offset'),
    handoffs: read('stump.handoffs.manage', 'queue'),
    tracking_rules: read('stump.links.manage', 'rules'),
    ledger: read('stump.ledger.search', 'search', 'q', 'venue_id', 'account_id', 'product_id', 'from', 'to', 'limit', 'offset'),
    ledger_entry: read('stump.ledger.search', 'get'),
  },
}]
