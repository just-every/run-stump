import type { ActionContext, Args, StumpTool } from '../actions/types.ts'
import { imageAlt, imageFile } from '../drafting/media.ts'
import { IDEA_STATES } from '../ideas/model.ts'
import { attachImage, convertIdea, createIdea, editIdea, ideaHistory, ideaOptions, listIdeas, moveIdea, readIdea } from '../ideas/store.ts'
import { CONTRIBUTORS } from '../people/roles.ts'

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength })
const id = text(64)
const state = { enum: [...IDEA_STATES] }
const product_id = { anyOf: [id, { type: 'null' }] }
const campaign = { anyOf: [text(120), { type: 'null' }] }
const fields = {
  title: text(200), notes: { type: 'string', maxLength: 20_000 },
  links: { type: 'array', maxItems: 20, items: text(2048) },
  tags: { type: 'array', maxItems: 20, items: text(60) },
  product_id, campaign, owner_id: id,
}
const read = { roles: CONTRIBUTORS, read: true, classify: () => [{ class: 'standard' as const, facts: { measure: 0 } }] }
const write = { roles: CONTRIBUTORS, classify: () => [{ class: 'standard' as const, facts: { measure: 1 } }] }
const target = (args: Args) => ({ kind: 'idea', id: String(args.idea_id) })
const revision = async (args: Args, ctx: ActionContext) => (await readIdea(ctx, String(args.idea_id))).revision

export const ideaTools: StumpTool[] = [{
  name: 'stump.ideas.manage', title: 'Manage the ideas backlog',
  description: 'Capture an idea or save a Listening finding, filter and shape ideas, and turn one into a Compose draft or a master with variants.',
  scope: 'stump:ideas', untrusted: true, classes: ['standard'], clauses: ['STUMP-DRAFT-012'],
  actions: {
    create: { ...write, properties: { ...fields, finding_id: id }, run: createIdea },
    get: { ...read, properties: { idea_id: id }, required: ['idea_id'], target, run: (args, ctx) => readIdea(ctx, String(args.idea_id)) },
    list: {
      ...read, properties: { state, active_only: { type: 'boolean' }, tag: text(60), product_id, campaign, owner_id: id,
        limit: { type: 'integer', minimum: 1, maximum: 100 }, offset: { type: 'integer', minimum: 0 } },
      run: listIdeas,
    },
    options: { ...read, run: (_args, ctx) => ideaOptions(ctx) },
    history: { ...read, properties: { idea_id: id }, required: ['idea_id'], target, run: (args, ctx) => ideaHistory(ctx, String(args.idea_id)) },
    edit: { ...write, properties: { idea_id: id, ...fields }, required: ['idea_id'], target, revision, run: editIdea },
    move: { ...write, properties: { idea_id: id, state, reason: text(1000) }, required: ['idea_id', 'state'], target, revision, run: moveIdea },
    attach: { ...write, properties: { idea_id: id, file: imageFile, alt: imageAlt }, required: ['idea_id', 'file'], target, revision, run: attachImage },
    convert: {
      ...write, properties: { idea_id: id, account_ids: { type: 'array', minItems: 1, maxItems: 12, uniqueItems: true, items: id } },
      required: ['idea_id'], target, run: convertIdea,
    },
  },
}]
