import type { JsonSchema } from '../../modules/agent-door/index.ts'
import type { StumpTool } from '../actions/types.ts'
import { announcement, edit, launchHandoff, LAUNCH_TOOL, plan, prepare, readKit, screenText } from '../launches/kit.ts'
import { KIT_LIMITS } from '../launches/product-hunt.ts'
import { CONTRIBUTORS, EVERYONE } from '../people/roles.ts'

const text = (maxLength: number): JsonSchema => ({ type: 'string', minLength: 1, maxLength })
const id = text(80)
const kit: JsonSchema = {
  type: 'object', additionalProperties: false,
  required: ['product_url', 'logo_url', 'name', 'tagline', 'description', 'gallery', 'topics', 'maker_comment'],
  properties: {
    product_url: text(2048), logo_url: text(2048),
    name: text(KIT_LIMITS.name), tagline: text(KIT_LIMITS.tagline), description: text(KIT_LIMITS.description),
    gallery: { type: 'array', minItems: 1, maxItems: KIT_LIMITS.gallery, items: {
      type: 'object', additionalProperties: false, required: ['url', 'alt_text'],
      properties: { url: text(2048), alt_text: text(KIT_LIMITS.alt_text) },
    } },
    topics: { type: 'array', minItems: 1, maxItems: KIT_LIMITS.topics, items: text(KIT_LIMITS.topic) },
    maker_comment: text(KIT_LIMITS.maker_comment),
  },
}
const standard = () => [{ class: 'standard' as const, facts: { measure: 1 } }]

export const launchTools: StumpTool[] = [{
  name: LAUNCH_TOOL, scope: 'stump:launches', title: 'Prepare a Product Hunt launch',
  description: 'Prepare a Product Hunt kit and hand scheduling to a named maker. After the maker records the public launch URL through stump.handoffs.check_link, draft an announcement pointing to it.',
  classes: ['standard', 'gated'], clauses: ['STUMP-LAUNCH-002'],
  actions: {
    prepare: {
      roles: CONTRIBUTORS, properties: { person_id: id, due_at: { type: 'string', format: 'date-time' }, kit },
      required: ['person_id', 'kit'],
      async classify(args, ctx) {
        await plan(ctx, args)
        return [...standard(), { class: 'gated', facts: { measure: 1, provider: 'Product Hunt', step: 'a maker schedules the launch' } }]
      },
      async summary(args, ctx) {
        const { kit, person } = await plan(ctx, args)
        return { target: { name: kit.name }, items: [`${person.display_name} schedules the launch on Product Hunt`, kit.tagline] }
      },
      run: prepare,
    },
    edit: {
      roles: EVERYONE.filter(role => role !== 'viewer'), properties: { handoff_id: id, kit }, required: ['handoff_id', 'kit'],
      async classify(args, ctx) { await readKit(ctx, args); return standard() },
      async revision(args, ctx) { return (await launchHandoff(ctx, args.handoff_id)).revision },
      run: edit,
    },
    announcement: {
      roles: CONTRIBUTORS, properties: { handoff_id: id, account_id: id, text: text(4000) }, required: ['handoff_id'],
      async classify(args, ctx) {
        if (typeof args.text === 'string') await screenText(ctx, 'announcement', 'text', args.text)
        return standard()
      },
      run: announcement,
    },
  },
}]
