import { canPlanPost, type PlanInput, type PlanItem } from '../drafting/plan.ts'
import type { ItemRecord } from '../drafting/records.ts'
import { ActionError, explain, runAction } from '../ui/api.ts'
import type { CheckRow, PlanData, PlanVenue, SheetDraft } from './draft-sheet.ts'
import type { PlanProduct } from './turns.ts'

export interface DraftActions {
  load(): Promise<PlanData>
  check: CheckRow
  create(row: SheetDraft): Promise<PlanItem>
  revise(item: PlanItem, text: string, plan: PlanInput, aim?: { venue_id: string; product_id: string }): Promise<PlanItem>
  history(id: string): Promise<Array<{ reason: string; at: string }>>
}

export function planError(error: unknown) {
  if (error instanceof ActionError) return typeof error.fields.reason === 'string' ? error.fields.reason : explain(error)
  return error instanceof Error ? error.message : 'The draft plan could not be read. Try again.'
}

export async function draftPosts(venueId?: string) {
  const drafts: ItemRecord[] = []
  let offset = 0
  for (;;) {
    const page = await runAction<{ items: ItemRecord[]; total: number }>('stump.drafts.revise',
      { action: 'list', state: 'draft', offset, ...(venueId ? { venue_id: venueId } : {}) })
    drafts.push(...page.items.filter(canPlanPost))
    offset += page.items.length
    if (!page.items.length || offset >= page.total) return drafts
  }
}

export const draftActions: DraftActions = {
  async load() {
    const [drafts, products, venues] = await Promise.all([draftPosts(),
      runAction<{ items: PlanProduct[] }>('stump.brand.manage', { action: 'product_list' }),
      runAction<{ items: PlanVenue[] }>('stump.venues.manage', { action: 'list', include_archived: true, include_excluded: true })])
    return { drafts, products: products.items, venues: venues.items }
  },
  check: ({ text, network, ...draft_for }) => runAction('stump.drafts.check', { action: 'count', networks: [network], text, draft_for }),
  create: row => runAction('stump.drafts.write', { action: 'create', format: 'post', ...row, idempotency_key: crypto.randomUUID() }),
  revise: (item, text, draft_plan, aim) => runAction('stump.drafts.revise', { item_id: item.id, expected_revision: item.revision,
    ...(aim ? { action: 'aim', ...aim } : { action: 'save', text }), draft_plan, idempotency_key: crypto.randomUUID() }),
  async history(id) {
    const { history } = await runAction<{ history: { reason: string; at: string }[] }>('stump.drafts.revise', { action: 'get', item_id: id })
    return history.filter(entry => entry.reason?.startsWith('Draft plan ·') || entry.reason?.includes('rules changed'))
  },
}
