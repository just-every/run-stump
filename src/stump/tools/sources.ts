import { refuse } from '../actions/refusals.ts'
import type { StumpTool } from '../actions/types.ts'
import { parseHttpUrl } from '../lib/discovery/index.ts'
import { EDITORS, READERS } from '../people/roles.ts'
import { schemas } from '../watches/model.ts'
import { sourceTerms } from '../watches/retention.ts'
import { readWatch } from '../watches/store.ts'

export const sourcesTools: StumpTool[] = [{
  name: 'stump.sources.terms', title: 'Review source retention terms',
  description: 'List the retention terms and review dates for a watch’s sources, or record terms for one source. All watches using that source share the company’s record.',
  scope: 'stump:sources', classes: ['standard'], clauses: ['STUMP-WATCH-010'],
  actions: {
    list: {
      roles: READERS, read: true, properties: { watch_id: schemas.watch_id }, required: ['watch_id'],
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      target: args => ({ kind: 'watch', id: String(args.watch_id) }),
      async run(args, ctx) {
        const watch = await readWatch(ctx.db, String(args.watch_id))
        if (!watch) refuse('not_found', { watch_id: args.watch_id })
        return { sources: await sourceTerms(ctx.db, watch.sources) }
      },
    },
    record: {
      roles: EDITORS,
      properties: { watch_id: schemas.watch_id, source_key: schemas.source_key,
        retention_terms: { type: 'string', minLength: 1, maxLength: 2000 },
        reviewed_on: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        terms_url: { type: 'string', maxLength: 2000 } },
      required: ['watch_id', 'source_key', 'retention_terms', 'reviewed_on'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      target: args => ({ kind: 'watch', id: String(args.watch_id) }),
      async run(args, ctx) {
        const watch = await readWatch(ctx.db, String(args.watch_id))
        if (!watch) refuse('not_found', { watch_id: args.watch_id })
        const source = watch.sources.find(item => item.key === args.source_key)
        if (!source) refuse('not_found', { source_key: args.source_key })
        const terms = String(args.retention_terms).trim(), reviewed_on = String(args.reviewed_on)
        const date = new Date(reviewed_on)
        if (!terms) refuse('invalid_arguments', { field: 'retention_terms' })
        if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== reviewed_on) refuse('invalid_arguments', { field: 'reviewed_on' })
        const urlText = typeof args.terms_url === 'string' ? args.terms_url.trim() : ''
        const url = parseHttpUrl(urlText)
        if (urlText && (!url || url.username || url.password)) refuse('invalid_arguments', { field: 'terms_url' })
        const terms_url = url?.href ?? null
        await ctx.db.prepare(`INSERT INTO stump_source_terms(source_key,terms,reviewed_on,terms_url) VALUES(?,?,?,?)
          ON CONFLICT(source_key) DO UPDATE SET terms=excluded.terms,reviewed_on=excluded.reviewed_on,terms_url=excluded.terms_url`)
          .bind(source.key, terms, reviewed_on, terms_url).run()
        return { source_key: source.key, retention: { terms, reviewed_on, terms_url } }
      },
    },
  },
}]
