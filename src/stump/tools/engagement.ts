import { NETWORK_NAMES } from '../accounts/apps.ts'
import { shownHandle } from '../accounts/handle.ts'
import { usdFromMicros } from '../lib/x/charge.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { collect, collectMany, history, MANY_POSTS, manyPlan } from '../ledger/engagement.ts'
import { checkedPlan, receipt, type engagementPlan } from '../ledger/engagement-plan.ts'
import { EDITORS } from '../people/roles.ts'
import { wallTime } from '../publish/time.ts'

const id = { type: 'string', minLength: 1, maxLength: 64 }
const source = { entry_id: id, account_id: id }
const target = (args: Args) => ({ kind: 'ledger', id: String(args.entry_id) })
const standard = () => ({ class: 'standard' as const, facts: { measure: 1 } })
type Read = Pick<Awaited<ReturnType<typeof engagementPlan>>, 'post' | 'account'>

/** The first words of posts on the ledger, as a person knows them. */
async function openings(ctx: ActionContext, entryIds: string[]): Promise<(entryId: string) => string> {
  const { results } = await ctx.db.prepare('SELECT id,text FROM stump_ledger WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(entryIds)).all<{ id: string; text: string | null }>()
  const words = new Map(results.map(row => [row.id, [...(row.text ?? '').replace(/\s+/g, ' ').trim()]]))
  return entryId => { const said = words.get(entryId) ?? []; return said.length ? `"${said.slice(0, 80).join('')}${said.length > 80 ? '…' : ''}"` : 'a post without words' }
}
/** Where and when a post went out, and its number at the network. */
const sentFrom = ({ post, account }: Read) => `${NETWORK_NAMES[post.network]} ${shownHandle(account)}, ${wallTime(Math.floor(post.posted_at / 60_000) * 60_000, 'UTC')} (${post.network_id})`

export const engagementTools: StumpTool[] = [{
  name: 'stump.engagement.read', title: 'Measure a published post',
  scope: 'stump:engagement', classes: ['standard', 'money'], clauses: ['STUMP-LEDGER-003'],
  description: 'Use history with a confirmed ledger entry and its account for dated X or LinkedIn member metrics, access requirements and exact collect arguments. Collect once with a fresh idempotency key. For a monthly report use collect_many: up to 25 posts read once each in one decision, with their total price. X policy uses the price of one post read. Unknown counts are null. Signup evidence is separate in stump.ledger.search get.',
  actions: {
    history: {
      roles: EDITORS, read: true, target,
      properties: { ...source, before: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
      required: Object.keys(source), classify: () => [standard()], run: history,
    },
    collect: {
      roles: EDITORS, target,
      properties: { ...source, network_id: id, selection_id: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
      required: [...Object.keys(source), 'network_id', 'selection_id'],
      async revision(args, ctx) { return (await receipt(ctx, args)).post.sequence },
      async classify(args, ctx, completed) {
        // A completed operation consumed its selection. Recheck the sponsor and
        // resource, then evaluate the original cost under today's policy.
        if (completed) { await receipt(ctx, args); return [...completed] }
        const { price, post } = await checkedPlan(ctx, args)
        return [standard(), ...(post.network === 'x' ? [{ class: 'money' as const,
          facts: { measure: usdFromMicros(price), currency: 'usd', counterparty: 'x' } }] : [])]
      },
      async summary(args, ctx) {
        const { price, post, account } = await checkedPlan(ctx, args), words = await openings(ctx, [post.entry_id])
        return { target: { id: post.entry_id, name: `Read the figures of ${words(post.entry_id)}, ${sentFrom({ post, account })}` },
          ...(post.network === 'x' ? {
            amount: { value: usdFromMicros(price), currency: 'USD' }, payee: 'X',
            items: [`One post read estimated at USD ${usdFromMicros(price)}.`],
          } : {}) }
      },
      run: collect,
    },
    collect_many: {
      roles: EDITORS,
      properties: { posts: { type: 'array', minItems: 1, maxItems: MANY_POSTS, uniqueItems: true, description: 'Ledger entries with the account each went out on, from stump.ledger.search.',
        items: { type: 'object', additionalProperties: false, properties: source, required: Object.keys(source) } } },
      required: ['posts'],
      async classify(args, ctx, completed) {
        const { readable, price } = await manyPlan(ctx, args)
        if (completed) return [...completed]
        return [{ class: 'standard' as const, facts: { measure: readable.length } }, ...(price ? [{ class: 'money' as const, facts: { measure: usdFromMicros(price), currency: 'usd', counterparty: 'x' } }] : [])]
      },
      async summary(args, ctx) {
        const { readable, skipped, price } = await manyPlan(ctx, args), words = await openings(ctx, (args.posts as Array<{ entry_id: string }>).map(post => post.entry_id))
        return { target: { name: `Read the figures of ${readable.length} of our posts, once each` },
          ...(price ? { amount: { value: usdFromMicros(price), currency: 'USD' }, payee: 'X' } : {}),
          items: [...readable.map(read => `${words(read.post.entry_id)}, ${sentFrom(read)}`), ...skipped.map(row => `Not read: ${words(row.entry_id)}, ${row.reason.replace(/_/g, ' ')}`)] }
      },
      run: collectMany,
    },
  },
}]
