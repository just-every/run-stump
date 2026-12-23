import type { StumpTool } from '../actions/types.ts'
import { refuse } from '../actions/refusals.ts'
import { plan, prepare } from '../handoffs/prepare.ts'
import { showHnBrief } from '../handoffs/show-hn.ts'
import { handoffOrRefuse } from '../handoffs/model.ts'
import { showHnComments } from '../watches/show-hn.ts'
import { one } from '../handoffs/view.ts'
import { wallTime } from '../publish/time.ts'
import { CONTRIBUTORS, EVERYONE } from '../people/roles.ts'

const id = { type: 'string', minLength: 1, maxLength: 80 }
const properties = {
  venue_id: id, person_id: id, product_id: id, due_at: { type: 'string', format: 'date-time' },
  title: { type: 'string', minLength: 1, maxLength: 80 },
  demo_url: { type: 'string', minLength: 1, maxLength: 2048 },
  destination: { enum: ['try', 'signup_only'] },
}

export const launchTools: StumpTool[] = [{
  name: 'stump.launches.kit', title: 'Prepare a Show HN hand-off',
  description: 'Give a named maker their demo link and product facts for Show HN. The maker confirms whether people can try the demo or the link only leads to a landing or signup page. The maker writes and submits their own post and replies.',
  scope: 'stump:launches', untrusted: true, classes: ['standard', 'gated'], clauses: ['STUMP-LAUNCH-003'],
  actions: {
    comments: {
      roles: EVERYONE, read: true, properties: { handoff_id: id }, required: ['handoff_id'],
      target: args => ({ kind: 'handoff', id: String(args.handoff_id) }),
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      async run(args, ctx) {
        const handoff = await handoffOrRefuse(ctx, args.handoff_id)
        if (!handoff.show_hn || handoff.state !== 'posted' || !handoff.url) refuse('not_found', { handoff_id: handoff.id })
        return showHnComments(ctx.db, handoff.url, ctx.now(), ctx.person.id)
      },
    },
    show_hn: {
      roles: CONTRIBUTORS, properties, required: ['venue_id', 'person_id', 'product_id', 'due_at', 'demo_url', 'destination'],
      target: args => ({ kind: 'venue', id: String(args.venue_id) }),
      async classify(args, ctx) {
        const planned = await plan(ctx, args)
        await showHnBrief(ctx, args, planned.venue)
        return [{ class: 'standard', facts: { measure: 1 } }, { class: 'gated', facts: { measure: 1, provider: planned.venue.name, step: 'a maker posts' } }]
      },
      async summary(args, ctx) {
        const planned = await plan(ctx, args), brief = await showHnBrief(ctx, args, planned.venue)
        return { target: { id: planned.venue.id, name: `Hand ${planned.person.display_name} a Show HN brief` }, items: [planned.product.name, String(args.demo_url),
          brief.destination === 'signup_only' ? 'The link leads to a landing or signup page, so the brief is held' : 'Given as something people can try at the link', `Lapses ${wallTime(planned.due, null)}`] }
      },
      async run(args, ctx) {
        const launch = { ...args, lapse: 'expire', recommends: true }
        const planned = await plan(ctx, launch)
        const brief = await showHnBrief(ctx, args, planned.venue)
        return one(ctx, await prepare(ctx, launch, { ...planned, route: 'handoff_brief' }, brief))
      },
    },
  },
}]
