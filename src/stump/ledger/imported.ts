/** A post another tool published, as its export recorded it: the network's address, text and results. */
export interface ImportedPost {
  network: string; account_id: string | null; url: string | null; network_id: string | null; text: string; posted_at: number
  campaign?: string | null
  /** Who published it, as the ledger shows it: the tool, since Stump cannot know which person pressed send there. */
  by: string
  confirmation: 'network' | null
  results: { source: string; values: Record<string, number>; read_at: number | null } | null
}

/** The statement that writes one imported post as a historical published entry; a replacement keeps the id and takes the file's values. */
export function importedEntrySql(id: string, post: ImportedPost, now: number): Array<{ sql: string; params: unknown[] }> {
  return [{
    sql: `INSERT INTO stump_ledger(id,item_id,url,network,network_id,account_id,person_id,agent,by_label,text,claims,route,state,confirmation,posted_at,results,campaign,created_at,updated_at)
      VALUES(?,NULL,?,?,?,?,NULL,NULL,?,?,'[]','published','posted',?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET url=excluded.url,network=excluded.network,network_id=excluded.network_id,account_id=excluded.account_id,by_label=excluded.by_label,
        text=excluded.text,posted_at=excluded.posted_at,results=excluded.results,confirmation=excluded.confirmation,campaign=COALESCE(excluded.campaign,stump_ledger.campaign),updated_at=excluded.updated_at`,
    params: [id, post.url, post.network, post.network_id, post.account_id, post.by, post.text, post.confirmation, post.posted_at, post.results ? JSON.stringify(post.results) : null, post.campaign ?? null, now, now],
  }]
}

/** Removes an imported entry the import still holds, with any version rows; `held` is the import's own guard fragment. */
export function removeImportedEntrySql(id: string, held: { sql: string; params: unknown[] }): Array<{ sql: string; params: unknown[] }> {
  return [
    { sql: `DELETE FROM stump_ledger_versions WHERE entry_id=? AND ${held.sql}`, params: [id, ...held.params] },
    { sql: `DELETE FROM stump_ledger WHERE id=? AND ${held.sql}`, params: [id, ...held.params] },
  ]
}
