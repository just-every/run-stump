import { toD1Sql } from '@runeditrun/rer/modules/erasure/fence'
import { redactionStatements } from '@runeditrun/rer/modules/portability/journal'
import { retireD1ImportCustody, type D1ImportContext, type D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import type { ActionContext } from '../actions/types.ts'
import { foldAuthor } from '../data/tombstones.ts'
import { readBrand24 } from './brand24-reader.ts'
import { BRAND24_DESTINATION, brand24Targets } from './brand24-targets.ts'

export async function brand24FindingsByAuthor(db: D1Database, names: string[]) {
  const { results } = await db.prepare("SELECT id,author FROM stump_findings WHERE source='brand24' AND author IS NOT NULL ORDER BY id")
    .all<{ id: string; author: string }>()
  return results.filter(row => names.includes(foldAuthor(row.author))).map(row => row.id)
}

export async function eraseBrand24Custody(ctx: ActionContext, erasureId: string, names: string[], findings: string[], native: D1Sql[]) {
  const { db } = ctx
  const ids = JSON.stringify(findings)
  const first = await db.prepare('SELECT target_id FROM stump_brand24_imports WHERE native_id IN (SELECT value FROM json_each(?)) ORDER BY target_id LIMIT 1')
    .bind(ids).first<{ target_id: string }>()
  const authored = (author: unknown) => typeof author === 'string' && names.includes(foldAuthor(author))
  const { results } = await db.prepare('SELECT url_key FROM stump_findings WHERE id IN (SELECT value FROM json_each(?))')
    .bind(ids).all<{ url_key: string }>()
  const urls = new Set(results.map(row => row.url_key))
  const context: D1ImportContext = {
    destination: BRAND24_DESTINATION, namespace: 'erasure', mappingVersion: 'erasure',
    originalErasurePolicy: 'withdraw-affected-artifacts',
    storage: { database: db as never, targets: brand24Targets },
    authorization: {
      principalId: ctx.person.id,
      predicate: (_action, destination) => destination === BRAND24_DESTINATION
        ? { sql: "EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active' AND role IN ('owner','admin'))", params: [ctx.person.id] }
        : { sql: '0', params: [] },
    },
  }
  return retireD1ImportCustody({
    target: { kind: 'finding', id: first?.target_id ?? `brand24-erasure-${erasureId}` },
    related: {
      source: record => {
        if (record.kind !== 'finding') return false
        const payload = record.payload as { author?: string | null; url_key?: string } | null
        return authored(payload?.author) || urls.has(payload?.url_key ?? '')
      },
      original: bytes => {
        try {
          const report = readBrand24(bytes)
          return report.authors.some(authored) || report.urls.some(url => urls.has(url))
        } catch { return false }
      },
    },
  }, [...native, {
    sql: 'DELETE FROM stump_brand24_imports WHERE native_id IN (SELECT value FROM json_each(?))', params: [ids],
  }], context, (await redactionStatements(db)).map(toD1Sql))
}
