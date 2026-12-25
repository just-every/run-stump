import { refuse } from '../actions/refusals.ts'
import type { StumpTool } from '../actions/types.ts'
import { checkRules, readRules, tagOwnLinksDetailed, writeRules } from '../links/index.ts'
import { tooLongWithTags } from '../links/planned.ts'
import { changeShortDestination, createShortLink, DESTINATION_MAX_LENGTH, listShortLinks, SHORT_CODE, shortLinkHistory } from '../links/short.ts'
import { ADMINS, EDITORS, EVERYONE } from '../people/roles.ts'

const medium = { enum: ['social', 'community', 'referral', 'email', 'press'] }
const standard = (measure = 1) => [{ class: 'standard' as const, facts: { measure } }]
const view = (rules: Awaited<ReturnType<typeof readRules>>) => rules ?? { own_domains: [], mediums: null, revision: 0, updated_by: null, updated_at: null }
const shortCode = { type: 'string', pattern: `^${SHORT_CODE}$` }
const destination = { type: 'string', minLength: 1, maxLength: DESTINATION_MAX_LENGTH }

export const linksTools: StumpTool[] = [{
  name: 'stump.links.manage', title: 'Tag and shorten links',
  description: 'Set the company\'s link tagging rules, preview tags, or shorten a tagged destination on the installation domain. Read click and preview totals or change a short link\'s destination.',
  scope: 'stump:links', classes: ['standard', 'live'], clauses: ['STUMP-LINK-001', 'STUMP-LINK-002'],
  actions: {
    set_rules: {
      roles: ADMINS,
      properties: {
        own_domains: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 253 }, description: 'Links to these go out with utm_ tags, which readers can see. An empty list switches the tags off.' },
        mediums: { type: 'object', properties: { published: medium, handoff: medium }, required: ['published', 'handoff'], additionalProperties: false },
      },
      required: ['own_domains', 'mediums'],
      classify: () => standard(),
      summary: args => { const own = args.own_domains as string[]; return { target: { name: own.length ? `Add utm_ tags to links to ${own.join(', ')} in every post, planned ones too` : 'Stop adding utm_ tags to links' } } },
      target: () => ({ kind: 'link-rules', id: 'rules' }),
      async run(args, ctx) {
        const { rules, errors } = checkRules({ own_domains: args.own_domains as string[], mediums: args.mediums as { published: string; handoff: string } })
        if (errors.length) refuse('invalid_arguments', { field: 'own_domains', errors })
        await writeRules(ctx.db, rules, ctx.person.id, ctx.now())
        ctx.emit('links.rules_set', 'stump://links/rules', { own_domains: rules.own_domains })
        const stored = await readRules(ctx.db), too_long = await tooLongWithTags(ctx.db, stored)
        return { ...view(stored), ...(too_long.length ? { too_long, next: 'These planned posts are too long with their tags and will not go out. Shorten each one, or put a short link in it, or switch the tags off again.' } : {}) }
      },
    },
    rules: {
      roles: EVERYONE, read: true,
      classify: () => standard(),
      async run(_args, ctx) { return view(await readRules(ctx.db)) },
    },
    preview: {
      roles: EVERYONE, read: true,
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 20000 }, route: { enum: ['published', 'handoff'] },
        source: { type: 'string', minLength: 1, maxLength: 120 }, campaign: { type: 'string', minLength: 1, maxLength: 120 }, content: { type: 'string', minLength: 1, maxLength: 120, description: 'For a published creative, use utm_content from its draft.' },
      },
      required: ['text', 'route', 'source', 'content'],
      classify: () => standard(),
      async run(args, ctx) {
        const result = await tagOwnLinksDetailed(ctx.db, { text: String(args.text), route: args.route as 'published' | 'handoff', source: String(args.source),
          campaign: typeof args.campaign === 'string' ? args.campaign : null, content: String(args.content) })
        return { text: result.text, links: result.links, rules_set: result.rules_set }
      },
    },
    shorten: {
      roles: EDITORS,
      properties: { destination }, required: ['destination'],
      classify: () => standard(),
      summary: () => ({ target: { name: 'Create a branded short link' } }),
      async run(args, ctx) { return createShortLink(ctx, String(args.destination)) },
    },
    short_links: {
      roles: EDITORS, read: true,
      properties: { offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
      classify: () => standard(),
      async run(args, ctx) { return listShortLinks(ctx, Number(args.offset ?? 0)) },
    },
    change_destination: {
      roles: EDITORS,
      properties: { short_code: shortCode, destination }, required: ['short_code', 'destination'],
      classify: (_args, ctx) => [{ class: 'live', facts: { measure: 1, service: new URL(ctx.env.AUTH_ORIGIN).host } }],
      summary: args => ({ target: { name: `Change /s/${String(args.short_code)} to ${String(args.destination)}` } }),
      target: args => ({ kind: 'short-link', id: String(args.short_code) }),
      async run(args, ctx) { return changeShortDestination(ctx, String(args.short_code), String(args.destination)) },
    },
    short_link_history: {
      roles: EDITORS, read: true,
      properties: { short_code: shortCode, before_revision: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
      required: ['short_code'],
      classify: () => standard(),
      async run(args, ctx) { return shortLinkHistory(ctx.db, String(args.short_code), typeof args.before_revision === 'number' ? args.before_revision : null) },
    },
  },
}]
