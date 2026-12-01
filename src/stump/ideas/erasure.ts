import type { D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import { findingTitle } from './store.ts'

type Source = { id: string; url: string; title: string | null }

/** Remove copies of a finding's reference in the same batch that erases the finding. */
export function eraseIdeaSources(findings: Source[], now: number): D1Sql[] {
  return findings.flatMap(finding => {
    let canonical = finding.url
    try { canonical = new URL(finding.url).href } catch { /* old findings can contain an unparseable URL */ }
    const urls = [finding.url, canonical]
    const linkedDraft = (kind: 'item' | 'master') => `SELECT draft_id FROM stump_ideas WHERE finding_id=? AND draft_kind='${kind}'`
    const sources = `SELECT json_group_array(json(s.value) ORDER BY s.key) FROM json_each(sources) s
      WHERE json_extract(s.value,'$.url') IS NULL OR json_extract(s.value,'$.url') NOT IN (?,?)`
    return [
      { sql: `UPDATE stump_items SET sources=(${sources}) WHERE id IN (${linkedDraft('item')}) OR master_id IN (${linkedDraft('master')})`,
        params: [...urls, finding.id, finding.id] },
      { sql: `UPDATE stump_masters SET sources=(${sources}) WHERE id IN (${linkedDraft('master')})`,
        params: [...urls, finding.id] },
      { sql: `UPDATE stump_ideas SET finding_id=NULL, title=CASE WHEN title=? THEN 'Erased finding' ELSE title END,
        links=(SELECT json_group_array(value ORDER BY key) FROM json_each(links) WHERE value NOT IN (?,?)),
        revision=revision+1, updated_at=? WHERE finding_id=?`,
        params: [findingTitle(finding), ...urls, now, finding.id] },
    ]
  })
}
