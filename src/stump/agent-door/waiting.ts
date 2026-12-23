import type { SavedApproval } from '../../modules/agent-door/approvals.ts'
import { amountText, withoutIds, words, wordsAndLabels } from '../../modules/agent-door/page-words.ts'
import { unbound } from '../../modules/agent-door/saved-authority.ts'
import type { ActionContext } from '../actions/types.ts'

const LIMIT = 100

/** What the request's own page shows of it, line by line, in the page's order and words. */
function shown(summary: SavedApproval['summary'] | undefined): string[] {
  if (!summary) return []
  if ('uri' in summary) return [summary.uri]
  if ('arguments' in summary) return Object.entries(summary.arguments).map(([key, value]) => `${words(key)}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
  const { texts, labels } = wordsAndLabels(summary), { target, recipients = [], amount, payee, role } = summary
  return [...texts, ...[target?.name, target?.email].filter(line => line !== undefined),
    ...recipients.filter(recipient => recipient !== target?.email).map(recipient => `To ${recipient}`),
    ...amount ? [`Amount: ${amountText(amount.value, amount.currency, { USD: 'major' })}`] : [],
    ...payee ? [`Payee: ${payee}`] : [], ...role ? [`Role: ${role}`] : [], ...labels.map(withoutIds)]
}

/**
 * What waits for a person's yes: the open requests made for the person this call acts for, and for an owner everyone's.
 * What each asks in the words of its page, which agent asked, until when, and that page. A request about sensitive
 * information keeps its words on the page: reading the desk is everyday work, and that is not.
 */
export async function waitingRequests(ctx: ActionContext, titles: ReadonlyMap<string, string>) {
  const { results } = await ctx.db.prepare(`SELECT id,saved FROM agent_door_approvals WHERE state='pending' AND json_type(saved,'$.tombstone') IS NULL
      AND json_extract(saved,'$.expires_at')>?1 AND (?2 OR json_extract(saved,'$.principal.person.id')=?3)
    ORDER BY json_extract(saved,'$.expires_at'),id LIMIT ${LIMIT + 1}`)
    .bind(new Date(ctx.now()).toISOString(), ctx.person.role === 'owner' ? 1 : 0, ctx.person.id).all<{ id: string; saved: string }>()
  return {
    items: results.slice(0, LIMIT).flatMap(row => {
      const saved = JSON.parse(row.saved) as SavedApproval
      // A request from before Business consent was kept with it can no longer run, so it waits for nobody.
      if (unbound(saved)) return []
      const { action, item_id: item } = saved.args ?? {}, sensitive = saved.classes.some(({ class: kind }) => kind === 'sensitive')
      return [{ id: row.id, title: titles.get(saved.tool) ?? words(saved.tool.replace(/^[^./]+[./]/, '')), shows: sensitive ? null : shown(saved.summary),
        tool: saved.tool, action: typeof action === 'string' ? action : null, item_id: typeof item === 'string' ? item : null,
        agent: saved.principal.agent.name, asked_for: saved.principal.person.name, expires_at: saved.expires_at,
        url: `${ctx.env.AUTH_ORIGIN}/agents/approvals/${row.id}` }]
    }),
    more: results.length > LIMIT,
  }
}
