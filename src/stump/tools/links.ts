import type { JsonSchema } from '../../modules/agent-door/index.ts'
import { refuse } from '../actions/refusals.ts'
import type { StumpTool } from '../actions/types.ts'
import { BIO_HEADER_LENGTH, BIO_LABEL_LENGTH, BIO_MAX_ENTRIES, bioView, companyBioAccount, companyBioAccounts, hasLiveBio, publishBio, type BioEntryInput } from '../links/bio.ts'
import { checkRules, readRules, tagOwnLinksDetailed, writeRules } from '../links/index.ts'
import { changeShortDestination, createShortLink, DESTINATION_MAX_LENGTH, listShortLinks, SHORT_CODE, shortLinkHistory } from '../links/short.ts'
import { ADMINS, EDITORS, EVERYONE } from '../people/roles.ts'

const medium = { enum: ['social', 'community', 'referral', 'email', 'press'] }
const standard = (measure = 1) => [{ class: 'standard' as const, facts: { measure } }]
const view = (rules: Awaited<ReturnType<typeof readRules>>) => rules ?? { own_domains: [], mediums: null, revision: 0, updated_by: null, updated_at: null }
const shortCode = { type: 'string', pattern: `^${SHORT_CODE}$` }
const destination = { type: 'string', minLength: 1, maxLength: DESTINATION_MAX_LENGTH }

const manageLinks: StumpTool = {
  name: 'stump.links.manage', title: 'Tag and shorten links',
  description: 'Set the company\'s link tagging rules, preview tags, or shorten a tagged destination on the installation domain. Read click and preview totals or change a short link\'s destination.',
  scope: 'stump:links', classes: ['standard', 'live'], clauses: ['STUMP-LINK-001', 'STUMP-LINK-002'],
  actions: {
    set_rules: {
      roles: ADMINS,
      properties: {
        own_domains: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 253 } },
        mediums: { type: 'object', properties: { published: medium, handoff: medium }, required: ['published', 'handoff'], additionalProperties: false },
      },
      required: ['own_domains', 'mediums'],
      classify: () => standard(),
      summary: () => ({ target: { name: 'Set the link tagging rules' } }),
      target: () => ({ kind: 'link-rules', id: 'rules' }),
      async run(args, ctx) {
        const { rules, errors } = checkRules({ own_domains: args.own_domains as string[], mediums: args.mediums as { published: string; handoff: string } })
        if (errors.length) refuse('invalid_arguments', { field: 'own_domains', errors })
        await writeRules(ctx.db, rules, ctx.person.id, ctx.now())
        ctx.emit('links.rules_set', 'stump://links/rules', { own_domains: rules.own_domains })
        return view(await readRules(ctx.db))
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
        source: { type: 'string', minLength: 1, maxLength: 120 }, campaign: { type: 'string', minLength: 1, maxLength: 120 }, content: { type: 'string', minLength: 1, maxLength: 120 },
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
}

const accountId = { type: 'string', minLength: 1, maxLength: 120 } satisfies JsonSchema
const bioEntries = {
  type: 'array', maxItems: BIO_MAX_ENTRIES,
  items: {
    type: 'object',
    properties: {
      kind: { enum: ['link', 'post'] },
      label: { type: 'string', minLength: 1, maxLength: BIO_LABEL_LENGTH },
      url: destination,
      short_code: shortCode,
    },
    required: ['kind', 'label', 'url'], additionalProperties: false,
  },
} satisfies JsonSchema
const publicChange = { class: 'external' as const, facts: { measure: 1, counterparty: 'public' as const } }

const manageBio: StumpTool = {
  name: 'stump.links.bio', title: 'Link-in-bio pages',
  description: 'Read and publish a company account’s link-in-bio page, now or at a scheduled time. Each link has separate click and preview counts.',
  scope: 'stump:links', classes: ['standard', 'live', 'external'], clauses: ['STUMP-LINK-004'],
  actions: {
    list: {
      roles: EDITORS, read: true,
      classify: () => standard(),
      async run(_args, ctx) { return { accounts: await companyBioAccounts(ctx.db) } },
    },
    get: {
      roles: EDITORS, read: true,
      properties: { account_id: accountId }, required: ['account_id'],
      classify: () => standard(),
      async run(args, ctx) { return bioView(ctx, await companyBioAccount(ctx.db, String(args.account_id))) },
    },
    publish: {
      roles: EDITORS,
      properties: {
        account_id: accountId,
        page_revision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        header: { type: 'string', minLength: 1, maxLength: BIO_HEADER_LENGTH },
        entries: bioEntries,
        publish_at: { type: 'string', maxLength: 35, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}:\\d{2})$' },
      },
      required: ['account_id', 'page_revision', 'header', 'entries'],
      async classify(args, ctx) {
        const account = await companyBioAccount(ctx.db, String(args.account_id))
        const known = await hasLiveBio(ctx.db, account.id, ctx.now())
        return known
          ? [{ class: 'live', facts: { measure: 1, service: `Link-in-bio page for ${account.handle}` } }, publicChange]
          : [...standard(), publicChange]
      },
      async summary(args, ctx) {
        const account = await companyBioAccount(ctx.db, String(args.account_id))
        const targets = (args.entries as BioEntryInput[]).map(entry => `${entry.label.trim()} — ${entry.url.trim()}`)
        return { target: { id: account.id, name: `Publish “${String(args.header)}” for ${account.handle}` },
          items: args.publish_at ? [`Scheduled for ${String(args.publish_at)}`, ...targets] : targets }
      },
      target: args => ({ kind: 'bio-page', id: String(args.account_id) }),
      async run(args, ctx) {
        return publishBio(ctx, await companyBioAccount(ctx.db, String(args.account_id)), {
          header: String(args.header), entries: args.entries as BioEntryInput[],
          page_revision: Number(args.page_revision), publish_at: args.publish_at as string | undefined,
        })
      },
    },
  },
}

export const linksTools = [manageLinks, manageBio]
