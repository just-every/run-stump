// Copies of an erased person's data outside Stump's own records (STUMP-DATA-002):
// the agent door's stored call results, approvals and reviews, and the refusal
// record of a product rule. An erasure takes the person out of each: a stored
// result keeps its shape with each record that names them replaced by a marker
// naming the erasure, so a repeated call answers that marker and a write is
// never run twice; a refusal record keeps its rule and ids without their handle
// or address. agent_door_standing_approvals needs no step here: a lasting yes
// holds the owner who gave it, the kind of send and the rule's classes, never the
// person a post or reply is about.
import type { D1Sql } from '../../modules/import-kit/src/d1/index.ts'

/** What names the person in a stored copy: ids of their erased records, and their handles or name as words. */
export interface Trace {
  /** Ids of the records the erasure removes, matched exactly. */
  ids: string[]
  record?: (value: Record<string, unknown>) => boolean
  /** The person's handles or whole name as words, without case: what names them in any record. */
  words: RegExp | null
  /**
   * Words that name the person only inside a record tied to them (one holding any of `ids`): each part
   * of a journalist's name, which someone else may share. Elsewhere a part alone names nobody.
   */
  tied: { ids: string[]; words: RegExp } | null
  /** Lower-case fragments every match contains one of, to find candidate rows. */
  needles: string[]
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** An engager's handles as words: '@alice', 'x.com/alice/status/1' and 'alice' alone, never inside a longer handle. */
export function handleWords(handles: string[]): RegExp | null {
  const forms = new Set<string>()
  for (const handle of handles) {
    forms.add(escape(handle))
    const at = handle.indexOf('@')
    // A Mastodon handle 'user@instance' is also written as the profile address 'instance/@user'.
    if (at > 0) forms.add(`${escape(handle.slice(at + 1))}/@${escape(handle.slice(0, at))}`)
  }
  return forms.size ? new RegExp(`(?<![\\p{L}\\p{N}_.-])@?(?:${[...forms].join('|')})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'iu') : null
}

/** What names the person inside one stored record (`record` is its whole text): a part of their name counts only in a record tied to them. */
const testOf = (trace: Trace, record: string, ids = true) => {
  const tied = trace.tied !== null && trace.tied.ids.some(id => record.includes(id)) ? trace.tied.words : null
  return (text: string) => (ids && trace.ids.some(id => text.includes(id))) || (trace.words !== null && trace.words.test(text)) || (tied !== null && tied.test(text))
}

/**
 * A JSON value with each object that names the person replaced by `marker`:
 * an object holding a matching string (directly, or in an array of its own)
 * is that person's record, so it goes whole, with its other fields.
 */
export function redact(value: unknown, names: (text: string) => boolean, marker: unknown, record?: Trace['record']): { value: unknown; changed: boolean } {
  let changed = false
  const walk = (item: unknown): { value: unknown; hit: boolean } => {
    if (typeof item === 'string') return { value: item, hit: names(item) }
    if (Array.isArray(item)) {
      const walked = item.map(walk)
      return { value: walked.map(entry => entry.value), hit: walked.some(entry => entry.hit) }
    }
    if (item && typeof item === 'object') {
      if (record?.(item as Record<string, unknown>)) { changed = true; return { value: marker, hit: false } }
      const walked = Object.entries(item).map(([key, entry]) => [key, walk(entry)] as const)
      if (walked.some(([, entry]) => entry.hit)) { changed = true; return { value: marker, hit: false } }
      return { value: Object.fromEntries(walked.map(([key, entry]) => [key, entry.value])), hit: false }
    }
    return { value: item, hit: false }
  }
  const top = walk(value)
  if (top.hit) { changed = true; return { value: marker, changed } }
  return { value: top.value, changed }
}

/**
 * What SQLite can look for: its lower() changes only A to Z, so 'élodie martin' is looked for by 'lodie martin', and a
 * name with too little of that in each way people write its case. The words themselves decide afterwards.
 */
function searchable(needle: string): string[] {
  if (/^[\x00-\x7f]*$/.test(needle)) return [needle]
  const plain = (needle.match(/[\x00-\x7f]+/g) ?? []).map(run => run.trim()).sort((a, b) => b.length - a.length)[0] ?? ''
  if (/[a-z0-9]{3}/.test(plain)) return [plain]
  const ascii = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase())
  return [needle, needle.toUpperCase(), needle.replace(/(?<!\p{L})\p{L}/gu, letter => letter.toUpperCase())].map(ascii)
}

/** Rows of `table` whose `columns` could name the person, read by their key. */
async function candidates(db: D1Database, table: string, key: string[], columns: string[], fragments: string[]) {
  const needles = [...new Set(fragments.flatMap(searchable))]
  if (!needles.length) return []
  const found = new Map<string, Record<string, unknown>>()
  // A few fragments per query keeps each statement's bound values well inside D1's limit.
  for (let index = 0; index < needles.length; index += 20) {
    const chunk = needles.slice(index, index + 20)
    const where = columns.flatMap(column => chunk.map(() => `instr(lower(${column}),?)>0`)).join(' OR ')
    const rows = (await db.prepare(`SELECT ${[...key, ...columns].join(',')} FROM ${table} WHERE ${where}`).bind(...columns.flatMap(() => chunk)).all<Record<string, unknown>>()).results
    for (const row of rows) found.set(JSON.stringify(key.map(column => row[column])), row)
  }
  return [...found.values()]
}

/** The statements that take the person out of the agent door's stored records and the refusal records, with how many rows each changes. */
export async function residueStatements(db: D1Database, trace: Trace, erasureId: string): Promise<{ statements: D1Sql[]; agent_records: number; refusal_records: number }> {
  const marker = { erased: `erasure:${erasureId}` }
  const statements: D1Sql[] = []
  let agent = 0, refusals = 0
  const json = (text: unknown) => JSON.parse(String(text)) as unknown
  // Only what a call carried is redacted (its arguments, summary and result); who prepared or approved it stays.
  // Whether the record is tied to the person is read from the whole stored row.
  const parts = (text: unknown, keys: string[], record: string) => {
    const value = json(text) as Record<string, unknown>, names = testOf(trace, record)
    let changed = false
    for (const key of keys) if (Object.hasOwn(value, key)) { const next = redact(value[key], names, marker, trace.record); if (next.changed) { value[key] = next.value; changed = true } }
    return { value, changed }
  }
  const whole = (row: Record<string, unknown>, columns: string[]) => columns.map(column => String(row[column] ?? '')).join('\n')
  const RESULT = ['result', 'resources', 'fields']
  for (const row of await candidates(db, 'agent_door_calls', ['agent', 'key'], ['outcome'], trace.needles)) {
    const outcome = parts(row.outcome, RESULT, whole(row, ['outcome']))
    if (!outcome.changed) continue
    agent += 1
    statements.push({ sql: 'UPDATE agent_door_calls SET outcome=? WHERE agent=? AND key=?', params: [JSON.stringify(outcome.value), row.agent, row.key] })
  }
  for (const row of await candidates(db, 'agent_door_approvals', ['id', 'state'], ['saved', 'result'], trace.needles)) {
    const record = whole(row, ['saved', 'result'])
    const saved = parts(row.saved, ['args', 'summary'], record)
    const inner = saved.value.result && typeof saved.value.result === 'object' ? parts(JSON.stringify(saved.value.result), RESULT, record) : null
    if (inner?.changed) saved.value.result = inner.value
    const result = row.result === null ? null : parts(row.result, RESULT, record)
    // Why a person declined it is their own text about the call; who declined stays.
    const declined = saved.value.declined as { reason?: string } | undefined, reason = !!declined?.reason && testOf(trace, record)(declined.reason)
    if (reason) delete declined!.reason
    if (!saved.changed && !inner?.changed && !result?.changed && !reason) continue
    agent += 1
    // A call still waiting for a decision that names the person closes and never runs, as heldCallErasure closes one that carries their id or address.
    if (row.state === 'pending') {
      statements.push({ sql: `UPDATE agent_door_approvals SET state='refused',version=version+1,result=?,
        saved=json_set(json_remove(saved,'$.args','$.sealed','$.digest','$.standing.fingerprint'),'$.summary',json('{"withheld":["erased"]}'),'$.summary_sha256','') WHERE id=? AND state='pending'`,
      params: [JSON.stringify({ outcome: 'refused', decision: null, code: 'subject_erased' }), row.id] })
      continue
    }
    statements.push({ sql: 'UPDATE agent_door_approvals SET saved=?,result=? WHERE id=?', params: [JSON.stringify(saved.value), result === null ? null : JSON.stringify(result.value), row.id] })
  }
  for (const row of await candidates(db, 'agent_door_reviews', ['id'], ['saved'], trace.needles)) {
    const saved = parts(row.saved, ['summary'], whole(row, ['saved']))
    if (!saved.changed) continue
    agent += 1
    statements.push({ sql: 'UPDATE agent_door_reviews SET saved=? WHERE id=?', params: [JSON.stringify(saved.value), row.id] })
  }
  for (const row of await candidates(db, 'stump_refusals', ['id'], ['detail'], trace.needles)) {
    // A refusal keeps its rule and the ids it was about; a handle or post address naming the person leaves.
    const detail = json(row.detail) as Record<string, unknown>, named = testOf(trace, String(row.detail), false)
    const kept = Object.fromEntries(Object.entries(detail).filter(([, value]) => !(typeof value === 'string' && named(value))))
    if (Object.keys(kept).length === Object.keys(detail).length) continue
    refusals += 1
    statements.push({ sql: 'UPDATE stump_refusals SET detail=? WHERE id=?', params: [JSON.stringify(kept), row.id] })
  }
  return { statements, agent_records: agent, refusal_records: refusals }
}
