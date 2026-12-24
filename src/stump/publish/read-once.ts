const READS = /^\s*(SELECT|WITH)\b/i

/**
 * The store for one look at many posts: what every one of them asks for in the same words (the link rules, the claims, the
 * account) is read once, so twenty posts with links and pictures stay within the 1,000 queries one request may make. What
 * names one of `own`, the posts themselves, is never kept: their pictures would pile up in memory. A write goes straight
 * through and ends what is kept.
 */
export function readOnce(db: D1Database, own: ReadonlySet<string>): D1Database {
  const kept = new Map<string, Promise<unknown>>(), real = new WeakMap<object, { statement: D1PreparedStatement; sql: string; values: unknown[] }>()
  const through = <T>(sql: string, run: () => Promise<T>) => { if (!READS.test(sql)) kept.clear(); return run() }
  async function once<T>(how: string, sql: string, values: unknown[], run: () => Promise<T>): Promise<T> {
    if (!READS.test(sql) || values.some(value => typeof value === 'string' && own.has(value))) return through(sql, run)
    const key = JSON.stringify([how, sql, values]), found = kept.get(key) as Promise<T> | undefined ?? run()
    kept.set(key, found)
    // Each caller gets rows of its own to change.
    return structuredClone(await found)
  }
  function wrap(statement: D1PreparedStatement, sql: string, values: unknown[]): D1PreparedStatement {
    const wrapped = {
      bind: (...next: unknown[]) => wrap(statement.bind(...next), sql, next),
      first: (column?: string) => once(`first ${column ?? ''}`, sql, values, () => column === undefined ? statement.first() : statement.first(column)),
      all: () => once('all', sql, values, () => statement.all()),
      run: () => through(sql, () => statement.run()),
      raw: (options?: { columnNames: true }) => through(sql, () => options ? statement.raw(options) : statement.raw()),
    } as unknown as D1PreparedStatement
    real.set(wrapped, { statement, sql, values })
    return wrapped
  }
  return {
    prepare: (sql: string) => wrap(db.prepare(sql), sql, []),
    batch: (statements: D1PreparedStatement[]) => {
      const all = statements.map(statement => real.get(statement)!)
      // One write among them makes the whole batch a write.
      const sql = all.every(one => READS.test(one.sql)) ? `SELECT ${JSON.stringify(all.map(one => [one.sql, one.values.length]))}` : 'batch'
      return once('batch', sql, all.flatMap(one => one.values), () => db.batch(all.map(one => one.statement)))
    },
  } as unknown as D1Database
}
