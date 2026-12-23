import type { StumpAction, StumpTool } from '../actions/types.ts'
import { waitingRequests } from '../agent-door/waiting.ts'

// stump.desk.read: the desk's everyday reads in one tool that has no write, for an agent the owner lets look and
// nothing else. Each action is the area tool's own read, with that read's roles, classes and answer; only the choice of
// filters is this tool's.

// Arguments that several reads take are declared once here, within what each of them accepts.
const id = { type: 'string', minLength: 1, maxLength: 64 }
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const shared: NonNullable<StumpAction['properties']> = { venue_id: id, product_id: id, from: date, to: date, offset: { type: 'integer', minimum: 0, maximum: 1000000 } }

/** The desk over the tools of every area. */
export function deskTool(areas: readonly StumpTool[]): StumpTool {
  /** The named read of an area tool, taking only `filters`. It throws when the Worker starts if that read is gone or began to write. */
  function read(toolName: string, name: string, ...filters: string[]): StumpAction {
    const action = areas.find(tool => tool.name === toolName)?.actions[name]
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

  const accounts = read('stump.accounts.connect', 'list'), titles = new Map(areas.map(tool => [tool.name, tool.title]))
  return {
    name: 'stump.desk.read', title: 'Look around the desk',
    description: 'Read the desk without changing anything: what waits for a person\'s yes (approvals), connected accounts, the inbox queue, the calendar, drafts, venues with their rules, watches and their findings, products and claims, ideas, open hand-offs, tracking rules, the ledger of what went out, whether publishing is paused, and posts, accounts and requests to post that need a person, with whether a mail told them (notices). approvals gives each request in the words of its page; about sensitive information shows is null and only the page shows it. Every other read answers exactly as the tool of that area does. It never polls a network and never spends.',
    scope: 'stump:desk', classes: ['standard'], clauses: ['STUMP-SURFACE-001'], untrusted: true,
    actions: {
      approvals: { roles: accounts.roles, read: true, required: [], properties: {}, classify: () => [{ class: 'standard', facts: { measure: 1 } }],
        run: (_args, ctx) => waitingRequests(ctx, titles) },
      accounts,
      inbox: read('stump.inbox.triage', 'list', 'account_id', 'inbox_item_id'),
      calendar: read('stump.calendar.plan', 'range', 'account_id', 'venue_id', 'person_id', 'campaign', 'offset'),
      paused: read('stump.calendar.pause', 'state'),
      notices: read('stump.calendar.notices', 'list'),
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
  }
}
