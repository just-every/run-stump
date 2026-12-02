import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import { checkRules } from './links/rules.ts'

export interface CompanyOffer { name: string; description: string | null }

function offerProfiles(value: unknown): CompanyOffer[] {
  if (!Array.isArray(value)) return []
  const offers = new Map<string, CompanyOffer>()
  for (const offer of value.slice(0, 50)) {
    const name = typeof offer?.name === 'string' ? offer.name.trim() : ''
    if (!name || name.length > 160 || offers.has(name.toLowerCase())) continue
    const description = typeof offer.description === 'string' ? offer.description.trim().slice(0, 1000) || null : null
    offers.set(name.toLowerCase(), { name, description })
  }
  return [...offers.values()]
}

function companyWebsite(value: unknown): URL | null {
  if (typeof value !== 'string') return null
  const url = URL.parse(value)
  return url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null
}

/** Prepare the public home and the initial Brand and link rules as the installer. */
export async function applyFirstRun({ DB: db }: { DB: D1Database }, content: FirstRunContent): Promise<void> {
  if (typeof content.name !== 'string' || !content.name.trim()) return
  const name = content.name.trim()
  const website = companyWebsite(content.website)
  const about = typeof content.about === 'string' ? content.about : null
  const email = typeof content.email === 'string' ? content.email : null
  const offers = offerProfiles(content.offers)
  const now = Date.now()
  const { rules, errors } = website
    ? checkRules({ own_domains: [website.hostname], mediums: { published: 'social', handoff: 'community' } })
    : { rules: null, errors: [] }

  // The receipt and all starter rows commit together. Once installed, even a
  // later setup with different answers leaves intentional edits or removals alone.
  const first = 'NOT EXISTS (SELECT 1 FROM stump_company_home WHERE id=1)'
  const products = offers.filter(offer => offer.name.length <= 120)
  await db.batch([
    db.prepare(`UPDATE stump_drafting_settings SET company_names=?,updated_by='installer',updated_at=?
      WHERE id=1 AND updated_by IS NULL AND company_names='[]' AND ${first}`).bind(JSON.stringify([name]), now),
    db.prepare(`INSERT INTO stump_products(id,name,description,created_by,created_at,updated_at)
      SELECT lower(hex(randomblob(16))), json_extract(value,'$.name'), json_extract(value,'$.description'), 'installer', ?, ?
      FROM json_each(?) WHERE ${first} AND NOT EXISTS (SELECT 1 FROM stump_products)`).bind(now, now, JSON.stringify(products)),
    ...(rules && !errors.length ? [db.prepare(`INSERT INTO stump_link_rules(id,own_domains,mediums,updated_by,updated_at)
      SELECT 'rules',?,?,'installer',? WHERE ${first} ON CONFLICT(id) DO NOTHING`)
      .bind(JSON.stringify(rules.own_domains), JSON.stringify(rules.mediums), now)] : []),
    db.prepare(`INSERT INTO stump_company_home(id,name,about,website,email,offers,created_by,created_at)
      VALUES(1,?,?,?,?,?,'installer',?) ON CONFLICT(id) DO NOTHING`).bind(name, about, website?.href ?? null, email, JSON.stringify(offers), now),
  ])
}
