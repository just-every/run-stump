import { usdFromMicros } from '../lib/x/charge.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { xPrices } from '../accounts/apps.ts'
import { shownHandle } from '../accounts/handle.ts'
import { isMeta } from '../accounts/meta.ts'
import { readAccount } from '../accounts/store.ts'
import { draftingHost } from '../drafting/ai.ts'
import { checkReply, collects, countInbox, listInbox, NO_DM, planReply, pollCeiling, pollInbox, replyClasses, runReply } from '../inbox/index.ts'
import { acknowledgeAssignment, changeTriage, INBOX_QUEUES, inboxTeammates, listQueue, type InboxQueue } from '../inbox/triage.ts'
import { listHootsuiteHistory } from '../imports/hootsuite-history.ts'
import { HOOTSUITE_HISTORY_KINDS, type HootsuiteHistoryKind } from '../lib/imports/hootsuite-inbox.ts'
import { EDITORS, OWNER, READERS } from '../people/roles.ts'
import { approvalLine, destinations } from '../publish/evidence.ts'
import { outcomeLinks, type After } from '../publish/outcome.ts'
import { FIRST_YES, REPLY, REPLY_WORDS } from '../publish/standing.ts'
import { sendable } from '../publish/tick.ts'

// stump.inbox.read and stump.inbox.reply: X mentions at the company's read price,
// replies to a published Bluesky post, comments on a Facebook or Instagram one, and answers to the people who engaged first
// (STUMP-INBOX-001, STUMP-INBOX-002). There is no like,
// repost, quote, follow or direct message here: asking for one by name answers
// act_refused with its rule (D-4).

const id = { type: 'string', minLength: 1, maxLength: 64 }
const text = { type: 'string', minLength: 1, maxLength: 4000 }
const standard = () => [{ class: 'standard' as const, facts: { measure: 1 } }]
const triageRead = { roles: READERS, read: true, classify: standard }
const triageWrite = {
  roles: EDITORS, classify: standard,
  target: (args: Args) => ({ kind: 'inbox_item', id: String(args.inbox_item_id) }),
  summary: (args: Args) => ({ target: { id: String(args.inbox_item_id), name: `Inbox item (${args.action})` } }),
}

async function account(ctx: ActionContext, args: Args) {
  const row = await readAccount(ctx.db, String(args.account_id))
  if (!row) refuse('not_found', { account_id: String(args.account_id) })
  return row
}

/** Direct messages are not sent from Stump; asked for by name, they are a contact the person did not start (D-4). */
const NO_MESSAGES = { dm: NO_DM, direct_message: NO_DM, send_dm: NO_DM, message: NO_DM }

export const inboxTools: StumpTool[] = [{
  name: 'stump.inbox.read', title: 'Read the inbox',
  description: 'Nothing arrives in the inbox by itself: poll an account, then list it. poll reads the replies to and comments on the latest posts Stump published on a Bluesky, Facebook or Instagram account, or on one by ledger entry ID, or the mentions of and replies to a connected X account through the company\'s X app, each read priced from the company\'s price table. list shows them with their authors, links, whether each author engaged with the account first, the company post they answered and any reply. Check a reply\'s text before it goes out.',
  scope: 'stump:inbox', classes: ['standard', 'money', 'sensitive'], clauses: ['STUMP-INBOX-001', 'STUMP-IMPORT-003', 'STUMP-SURFACE-015'], refused: NO_MESSAGES, untrusted: true,
  actions: {
    poll: {
      roles: EDITORS,
      properties: { account_id: id, entry_id: { ...id, description: 'One published Bluesky, Facebook or Instagram ledger entry to read replies or comments on. Without it, the poll reads the answers to the 20 latest posts Stump published for the account, not to posts sent any other way. X reads the account\'s mentions and takes none.' } }, required: ['account_id'],
      // Policy weighs the most one read can cost before it runs; the answer carries what it did cost.
      async classify(args, ctx) {
        const row = await account(ctx, args)
        const ceiling = row.network === 'x' ? pollCeiling(await xPrices(ctx.db)) : 0
        return [{ class: 'standard' as const, facts: { measure: 1 } }, ...(ceiling > 0 ? [{ class: 'money' as const, facts: { measure: usdFromMicros(ceiling), currency: 'usd', counterparty: 'x' } }] : [])]
      },
      async summary(args, ctx) {
        const row = await account(ctx, args), ceiling = row.network === 'x' ? pollCeiling(await xPrices(ctx.db)) : 0
        return { target: { id: row.id, name: `Read the inbox of ${row.handle}` }, ...(ceiling > 0 ? { items: ['X charges for each mention this read brings, and nothing when there is none. The amount is the most one read can cost.'], amount: { value: usdFromMicros(ceiling), currency: 'USD' }, payee: 'X' } : {}) }
      },
      target: args => ({ kind: 'account', id: String(args.account_id) }),
      async run(args, ctx) { return pollInbox(ctx, await account(ctx, args), args.entry_id as string | undefined) },
    },
    list: {
      roles: READERS, read: true,
      properties: { account_id: id, offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, network_id: { type: 'string', minLength: 1, maxLength: 2048,
        description: 'Match an existing inbox interaction by exact network ID, such as a Bluesky finding’s network_id.' } }, required: ['account_id'],
      async classify(args, ctx) {
        const row = await account(ctx, args)
        const total = await countInbox(ctx.db, row.id, args.network_id as string | undefined)
        const measure = Math.min(200, Math.max(0, total - Number(args.offset ?? 0)))
        return [{ class: 'standard' as const, facts: { measure } }]
      },
      async run(args, ctx) {
        const row = await account(ctx, args), listed = await listInbox(ctx.db, row.id, args.network_id as string | undefined, Number(args.offset ?? 0))
        // An empty list here is not "nobody answered": Stump never looked.
        return collects(row) ? listed : { ...listed, not_collected: { network: row.network, message: `Stump does not collect replies or mentions from ${row.network}, so this list cannot show whether anybody answered. Look at the account on ${row.network} itself.${row.network === 'mastodon' ? ' To answer a post there, write a draft with format reply and its address in reply_to.url.' : ''}` } }
      },
    },
    hootsuite_history: {
      roles: OWNER, read: true,
      properties: { kind: { enum: HOOTSUITE_HISTORY_KINDS }, source_id: { type: 'string', minLength: 1, maxLength: 128 },
        offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
      required: ['kind'],
      async classify(args, ctx) {
        const page = await listHootsuiteHistory(ctx.db, args.kind as HootsuiteHistoryKind, Number(args.offset ?? 0), args.source_id as string | undefined)
        const people = new Set(page.items.map(item => {
          const profile = item.fields.find(([label]) => label.toLowerCase() === 'contact profile id')?.[1]
          return profile ? `profile:${profile}` : `record:${item.id}`
        }))
        return [{ class: 'standard', facts: { measure: page.items.length } },
          { class: 'sensitive', facts: { measure: people.size, kind: 'Hootsuite Inbox history' } }]
      },
      run(args, ctx) {
        return listHootsuiteHistory(ctx.db, args.kind as HootsuiteHistoryKind, Number(args.offset ?? 0), args.source_id as string | undefined)
      },
    },
    check: {
      roles: EDITORS, read: true,
      properties: { inbox_item_id: id, account_id: id, text }, required: ['inbox_item_id', 'account_id', 'text'],
      classify: () => [{ class: 'standard' as const, facts: { measure: 1 } }],
      run: (args, ctx) => checkReply(ctx, args),
    },
  },
}, {
  name: 'stump.inbox.reply', title: 'Answer someone who engaged first',
  description: `Reply from the account to a post in its inbox, only where the author engaged with the account first and only once per interaction. ${FIRST_YES} Give the text for a Bluesky, Facebook or Instagram reply. On X you may also ask for a draft in the person's voice through the company's AI provider; every reply passes the claim, disclosure and near-duplicate checks, posts through the network and lands on the ledger. An AI-drafted reply on X waits for X's approval step.`,
  scope: 'stump:inbox', classes: ['external', 'money', 'gated'], clauses: ['STUMP-INBOX-002', 'STUMP-SURFACE-003', 'STUMP-SURFACE-005', 'STUMP-TRUTH-003', 'STUMP-TRUTH-004'], refused: NO_MESSAGES,
  standing: REPLY_WORDS,
  actions: {
    reply: {
      roles: EDITORS,
      properties: { inbox_item_id: id, account_id: id, text, generate: { type: 'boolean' } }, required: ['inbox_item_id', 'account_id'],
      async classify(args, ctx) { const plan = await planReply(ctx, args); return replyClasses(plan, plan.generate ? await draftingHost(ctx.env, ctx.db) : null) },
      async summary(args, ctx) {
        const plan = await planReply(ctx, args), { author_handle, network } = plan.inbox
        // Facebook names people and has no handles, and Meta may keep a name back.
        const who = author_handle ? shownHandle({ network, handle: author_handle }) : null
        // A reply that has not gone out is rewritten where it stands: its pictures and options go out with the new words.
        const kept = plan.pending && plan.text !== null && (plan.source || isMeta(plan.account.network) || !plan.pending.ai)
          ? [await approvalLine(ctx, plan.pending, plan.account.id, await sendable(ctx.db, { ...plan.pending, text: plan.text, parts: null }, plan.account))]
          // A new reply is no item yet: where its short links lead now is said and held to all the same.
          : await destinations(ctx.db, ctx.env.AUTH_ORIGIN, { format: 'reply', text: plan.text, parts: null, options: {} })
        return { ...(plan.text === null ? { items: ['The AI provider writes the draft. X holds it for a person.'] } : { text: plan.text, items: [`From ${shownHandle(plan.account)}`, ...kept] }), target: { id: plan.inbox.id, name: `Reply to ${who ?? 'someone'} on ${plan.account.network}` }, recipients: [...(who ? [who] : []), plan.inbox.url],
          ...(plan.charge_micro > 0 ? { amount: { value: usdFromMicros(plan.charge_micro), currency: 'USD' }, payee: 'X' } : {}) }
      },
      // X holds an AI-drafted reply for a person, so that one sends nothing.
      async kind(args, ctx) { return (await planReply(ctx, args)).gated ? null : REPLY },
      target: args => ({ kind: 'inbox_item', id: String(args.inbox_item_id) }),
      run: (args, ctx) => runReply(ctx, args),
      outcome(result, ctx) { const sent = result as Awaited<ReturnType<typeof runReply>>; return outcomeLinks(ctx.env.AUTH_ORIGIN, [{ ...sent, id: sent.item_id, scheduled_at: null, time_zone: null } as After]) },
    },
  },
}, {
  name: 'stump.inbox.triage', title: 'Triage inbox items',
  description: 'Read the active, assigned-to-me, snoozed or done inbox, with your unread assignments. Assign an item to an active teammate who can work the inbox (or use null to unassign), replace its labels, snooze it until a time with a time zone, mark it done, or reopen it.',
  scope: 'stump:inbox', classes: ['standard'], clauses: ['STUMP-INBOX-003'], refused: NO_MESSAGES, untrusted: true,
  actions: {
    list: {
      ...triageRead,
      properties: { view: { enum: INBOX_QUEUES }, account_id: id, inbox_item_id: id },
      run: (args, ctx) => listQueue(ctx, (args.view ?? 'active') as InboxQueue, args.account_id as string | undefined, args.inbox_item_id as string | undefined),
    },
    teammates: {
      ...triageRead,
      roles: EDITORS,
      run: (_args, ctx) => inboxTeammates(ctx),
    },
    assign: {
      ...triageWrite,
      properties: { inbox_item_id: id, assignee_id: { ...id, type: ['string', 'null'] } }, required: ['inbox_item_id', 'assignee_id'],
      run: (args, ctx) => changeTriage(ctx, String(args.inbox_item_id), { action: 'assign', assigneeId: args.assignee_id as string | null }),
    },
    label: {
      ...triageWrite,
      properties: { inbox_item_id: id, labels: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 40, pattern: '^[^,]*$' } } }, required: ['inbox_item_id', 'labels'],
      run: (args, ctx) => changeTriage(ctx, String(args.inbox_item_id), { action: 'label', labels: args.labels as string[] }),
    },
    snooze: {
      ...triageWrite,
      properties: { inbox_item_id: id, until: { type: 'string', format: 'date-time', maxLength: 40 } }, required: ['inbox_item_id', 'until'],
      run: (args, ctx) => changeTriage(ctx, String(args.inbox_item_id), { action: 'snooze', until: String(args.until) }),
    },
    done: {
      ...triageWrite,
      properties: { inbox_item_id: id }, required: ['inbox_item_id'],
      run: (args, ctx) => changeTriage(ctx, String(args.inbox_item_id), { action: 'done' }),
    },
    reopen: {
      ...triageWrite,
      properties: { inbox_item_id: id }, required: ['inbox_item_id'],
      run: (args, ctx) => changeTriage(ctx, String(args.inbox_item_id), { action: 'reopen' }),
    },
    acknowledge_assignment: {
      ...triageWrite,
      roles: READERS,
      properties: { inbox_item_id: id }, required: ['inbox_item_id'],
      run: (args, ctx) => acknowledgeAssignment(ctx, String(args.inbox_item_id)),
    },
  },
}]
