import type { StumpTool } from '../actions/types.ts'
import { createRelease, existingPlan, releaseList, releaseTargets, releaseUrl, releaseView } from '../drafting/release.ts'
import { draftingClasses } from '../drafting/write.ts'
import { EDITORS, READERS } from '../people/roles.ts'

const standard = () => [{ class: 'standard' as const, facts: { measure: 0 } }]
const id = { type: 'string', minLength: 1, maxLength: 80 }

export const loopTools: StumpTool[] = [{
  name: 'stump.loop.release_posts', title: 'Plan posts from a release',
  description: 'Save one reviewable plan per changelog entry, with company-account drafts, proposed queue slots, named hand-offs and reasons venues were skipped.',
  scope: 'stump:loop', classes: ['standard', 'external'], clauses: ['STUMP-LOOP-001'],
  actions: {
    create: {
      roles: EDITORS,
      properties: {
        source_url: { type: 'string', minLength: 1, maxLength: 2048 }, product_id: id,
        account_ids: { type: 'array', minItems: 1, maxItems: 12, uniqueItems: true, items: id },
      },
      required: ['source_url', 'product_id', 'account_ids'],
      async classify(args, ctx) {
        if (await existingPlan(ctx.db, releaseUrl(args.source_url))) return standard()
        const { targets } = await releaseTargets(ctx, args)
        return draftingClasses(ctx, targets.length, targets.length)
      },
      summary: args => ({ target: { name: 'Prepare a release plan' }, items: [String(args.source_url)] }),
      run: (args, ctx) => createRelease(ctx, args),
    },
    list: { roles: READERS, read: true, classify: standard, run: (_args, ctx) => releaseList(ctx.db) },
    get: {
      roles: READERS, read: true, properties: { plan_id: id }, required: ['plan_id'], classify: standard,
      run: (args, ctx) => releaseView(ctx, String(args.plan_id)),
    },
  },
}]
