const READS = /^\s*(SELECT|WITH)\b/i, FILES = /\bbytes\b/i

export interface Look extends D1Database {
  /** Asks at once what is asked of each post alone, so none of them needs a query of its own. `sql` is the question for one, ending its condition in `column=?`. */
  together<T>(sql: string, column: string, values: string[]): Promise<Map<string, T[]>>
}

/**
 * The store for one look at many posts: what is asked for in the same words (the link rules, the claims, the account, the
 * posts that went out before) is read once, so an account's whole queue stays within the 1,000 queries one request may make.
 * Picture files are never kept: they would pile up in memory. A write goes straight through and leaves the look as it was taken.
 */
export function readOnce(db: D1Database): Look {
  const kept = new Map<string, Promise<unknown>>(), real = new WeakMap<object, { statement: D1PreparedStatement; sql: string; values: unknown[] }>()
  async function once<T>(how: string, sql: string, values: unknown[], run: () => Promise<T>): Promise<T> {
    if (!READS.test(sql) || FILES.test(sql)) return run()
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
      run: () => statement.run(),
      raw: (options?: { columnNames: true }) => options ? statement.raw(options) : statement.raw(),
    } as unknown as D1PreparedStatement
    real.set(wrapped, { statement, sql, values })
    return wrapped
  }
  async function together<T>(sql: string, column: string, values: string[]) {
    const answers = new Map<string, T[]>(values.map(value => [value, []])), { results, ...rest } = await db
      .prepare(sql.replace('SELECT ', `SELECT ${column} AS asked_for,`).replace(`${column}=?`, `${column} IN (SELECT value FROM json_each(?))`)).bind(JSON.stringify([...answers.keys()])).all<{ asked_for?: string }>()
    for (const { asked_for, ...row } of results) answers.get(asked_for!)!.push(row as T)
    for (const [value, rows] of answers) {
      kept.set(JSON.stringify(['all', sql, [value]]), Promise.resolve({ ...rest, results: rows }))
      kept.set(JSON.stringify(['first ', sql, [value]]), Promise.resolve(rows[0] ?? null))
    }
    return answers
  }
  return {
    together,
    prepare: (sql: string) => wrap(db.prepare(sql), sql, []),
    batch: (statements: D1PreparedStatement[]) => {
      const all = statements.map(statement => real.get(statement)!)
      // One write among them makes the whole batch a write.
      const sql = all.every(one => READS.test(one.sql)) ? `SELECT ${JSON.stringify(all.map(one => [one.sql, one.values.length]))}` : 'batch'
      return once('batch', sql, all.flatMap(one => one.values), () => db.batch(all.map(one => one.statement)))
    },
  } as unknown as Look
}
