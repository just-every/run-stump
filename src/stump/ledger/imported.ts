/** A post another tool published, as its export recorded it: the network's address, text and results. */
export interface ImportedPost {
  network: string; account_id: string | null; url: string | null; network_id: string | null; text: string; posted_at: number
  campaign?: string | null
  /** Who published it, as the ledger shows it: the tool, since Stump cannot know which person pressed send there. */
  by: string
  confirmation: 'network' | null
  results: { source: string; values: Record<string, number>; read_at: number | null; from_earlier_report?: string[] } | null
}

/** A reviewed replacement can update its own entry. Revealing a second
 * report during Undo can only insert, never replace a Ledger entry. */
export function importedEntryFrom(rows: { sql: string; params: unknown[] }, replace: boolean) {
  const update = `ON CONFLICT(id) DO UPDATE SET url=excluded.url,network=excluded.network,network_id=excluded.network_id,account_id=excluded.account_id,by_label=excluded.by_label,
    text=excluded.text,posted_at=excluded.posted_at,results=excluded.results,confirmation=excluded.confirmation,campaign=COALESCE(excluded.campaign,stump_ledger.campaign),updated_at=excluded.updated_at`
  return {
    sql: `INSERT INTO stump_ledger(id,url,network,network_id,account_id,by_label,text,confirmation,posted_at,results,campaign,created_at,updated_at,route,state)
      ${rows.sql} ${replace ? update : ''}`,
    params: rows.params,
  }
}

export function importedEntrySql(id: string, post: ImportedPost, now: number): Array<{ sql: string; params: unknown[] }> {
  return [importedEntryFrom({
    sql: `VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'published','posted')`,
    params: [id, post.url, post.network, post.network_id, post.account_id, post.by, post.text, post.confirmation, post.posted_at, post.results ? JSON.stringify(post.results) : null, post.campaign ?? null, now, now],
  }, true)]
}

/** Removes an imported entry the import still holds, with any version rows; `held` is the import's own guard fragment. */
export function removeImportedEntrySql(id: string, held: { sql: string; params: unknown[] }): Array<{ sql: string; params: unknown[] }> {
  return [
    { sql: `DELETE FROM stump_ledger_versions WHERE entry_id=? AND ${held.sql}`, params: [id, ...held.params] },
    { sql: `DELETE FROM stump_ledger WHERE id=? AND ${held.sql}`, params: [id, ...held.params] },
  ]
}
