// Erasures made after a backup, carried into the installation that backup restores
// (STUMP-DATA-002). An older archive holds the people erased since it was made, and
// knows nothing of their erasure. What an erasure leaves behind (tombstones.ts) names
// nobody, but it recognises them: the list is read from the installation that made the
// erasures, or from a newer backup, and here every author, handle and journalist this
// installation holds is matched against it. Whoever matches is erased again, as the
// first erasure did it, and the list is kept so nobody on it is collected again.
import { refuse } from '../actions/refusals.ts'
import type { ActionContext } from '../actions/types.ts'
import { HOOTSUITE_NETWORKS, historyParticipant } from '../imports/hootsuite-identities.ts'
import { foldName } from '../lib/imports/index.ts'
import { erase, HANDLE_KEYS, scopeOf, type HandleKey, type Handles, type Scope, type Subject } from './erase.ts'
import { JOURNALIST_ROUTE, JOURNALIST_SOURCE } from './erased-uploads.ts'
import { digestsUnder, foldAuthor } from './tombstones.ts'

/** The erasures of an installation: digests and the key they were made with, never a name, handle or address. */
export interface Erasures {
  key: string | null
  people: Array<{ erasure_id: string; source: string; digest: string }>
  posts: Array<{ erasure_id: string; digest: string }>
}

export async function exportErasures(db: D1Database): Promise<Erasures> {
  const [key, people, posts] = await db.batch<Record<string, string>>([
    db.prepare('SELECT key FROM stump_erasure_key WHERE id=1'),
    db.prepare('SELECT erasure_id,source,handle_hash AS digest FROM stump_erased_authors ORDER BY erasure_id,source,handle_hash'),
    db.prepare('SELECT erasure_id,key_hash AS digest FROM stump_erased_findings ORDER BY erasure_id,key_hash'),
  ])
  return { key: key!.results[0]?.key ?? null, people: people!.results as unknown as Erasures['people'], posts: posts!.results as unknown as Erasures['posts'] }
}

const isKey = (source: string): source is HandleKey => (HANDLE_KEYS as readonly string[]).includes(source)
/** A name in this installation, and the handle of the person it belongs to: an author id is their handle's too. */
interface Named { source: string; name: string; subject: string }

/** Every person outside the company this installation names: authors, handles and journalists. */
async function named(db: D1Database): Promise<Named[]> {
  const all: Named[] = []
  const add = (source: string, handle: string | null, id?: string | null) => {
    const subject = handle === null ? '' : foldAuthor(handle)
    if (!subject || !isKey(source)) return
    all.push({ source, name: subject, subject })
    if (id && foldAuthor(id)) all.push({ source, name: foldAuthor(id), subject })
  }
  const [findings, inbox, offers, contacts, history, posts] = await db.batch<Record<string, string | null>>([
    db.prepare("SELECT DISTINCT source,author,json_extract(raw,'$.author_id') AS author_id FROM stump_findings WHERE author IS NOT NULL"),
    db.prepare('SELECT DISTINCT network,author_handle,author_id FROM stump_inbox_items WHERE author_handle IS NOT NULL'),
    db.prepare("SELECT DISTINCT network,handle FROM stump_stack_offers WHERE kind='engager' AND handle IS NOT NULL"),
    db.prepare('SELECT id,name FROM stump_press_contacts'),
    db.prepare('SELECT value_json FROM stump_hootsuite_history'),
    db.prepare(`SELECT l.network,l.text,json_extract(i.reply_to,'$.url') AS reply_url FROM stump_ledger l LEFT JOIN stump_items i ON i.id=l.item_id
      WHERE l.network IS NOT NULL AND (instr(l.text,'@')>0 OR i.reply_to IS NOT NULL)`),
  ])
  for (const row of findings!.results) add(row.source!, row.author!, row.author_id)
  for (const row of inbox!.results) add(row.network!, row.author_handle!, row.author_id)
  for (const row of offers!.results) add(row.network!, row.handle!)
  for (const row of contacts!.results) all.push({ source: JOURNALIST_SOURCE, name: foldName(row.name!), subject: row.id! })
  for (const row of history!.results) {
    const person = historyParticipant((JSON.parse(row.value_json!) as { fields: Array<[string, string]> }).fields)
    if ((HOOTSUITE_NETWORKS as readonly string[]).includes(person.network)) for (const handle of person.handles) add(person.network, handle)
  }
  // The company's own posts name people it mentioned or answered.
  for (const row of posts!.results) {
    for (const [, handle] of (row.text ?? '').matchAll(/(?<![\w@.])@([\w-]+(?:\.[\w-]+)*(?:@[\w-]+(?:\.[\w-]+)+)?)/g)) {
      add(row.network!, handle!)
      if (row.network === 'mastodon') add(row.network, handle!.split('@')[0]!)
    }
    const mastodon = /^https?:\/\/([^/]+)\/@([^/?#]+)/.exec(row.reply_url ?? '')
    const reply = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)|^https?:\/\/bsky\.app\/profile\/([^/?#]+)/i.exec(row.reply_url ?? '')
    if (reply) add(row.network!, reply[1] ?? reply[2]!)
    if (mastodon && row.network === 'mastodon') { add('mastodon', mastodon[2]!); add('mastodon', `${mastodon[2]!}@${mastodon[1]!}`) }
  }
  return all
}

/** Who on the list this installation still holds, one entry per person and earlier erasure. */
export interface Returned { erasure_id: string; scope: Scope }
/** Whom the list erases again, and the press contacts it leaves: the name is on the list, the address is another. */
export interface Found { people: Returned[]; same_name_contacts: string[] }

export async function returned(ctx: ActionContext, erasures: Erasures): Promise<Found> {
  const wanted = new Map(erasures.people.map(person => [`${person.source}|${person.digest}`, person.erasure_id]))
  if (!wanted.size) return { people: [], same_name_contacts: [] }
  const matched = new Map<string, Map<string, Set<string>>>()
  const people = await named(ctx.db), digests = await digestsUnder(erasures.key, [...new Set(people.map(person => person.name))])
  for (const { source, name, subject } of people) {
    for (const digest of digests.get(name)!) {
      const erasure = wanted.get(`${source}|${digest}`)
      if (!erasure) continue
      const names = matched.get(erasure) ?? new Map<string, Set<string>>()
      matched.set(erasure, names.set(source, (names.get(source) ?? new Set()).add(subject)))
    }
  }
  const found: Returned[] = [], namesakes = new Set<string>()
  // Of every erasure on the list: two people of one name share its digest, which is kept once, under the first erasure.
  const routes = new Set(erasures.people.filter(person => person.source === JOURNALIST_ROUTE).map(person => person.digest))
  for (const [erasure_id, people] of matched) {
    const subjects: Subject[] = [...people.get(JOURNALIST_SOURCE) ?? []].map(contact_id => ({ kind: 'journalist', contact_id, handles: {} }))
    const handles: Handles = Object.fromEntries([...people].filter(([source]) => source !== JOURNALIST_SOURCE).map(([source, names]) => [source, [...names]]))
    if (Object.keys(handles).length) subjects.push({ kind: 'engager', contact_id: null, handles })
    const known = erasures.people.some(person => person.source === JOURNALIST_ROUTE && person.erasure_id === erasure_id)
    for (const subject of subjects) {
      const scope = await scopeOf(ctx, subject), address = scope.contact?.addresses[0]
      // Two journalists can share a name. Where the erasure kept their address, a contact with an address nobody on the list had is left and named in the answer.
      if (known && address && !(await digestsUnder(erasures.key, [foldAuthor(address)])).get(foldAuthor(address))!.some(digest => routes.has(digest))) namesakes.add(scope.contact!.id)
      else found.push({ erasure_id, scope })
    }
  }
  const erased = new Set(found.map(person => person.scope.contact?.id))
  return { people: found, same_name_contacts: [...namesakes].filter(id => !erased.has(id)) }
}

export async function reapplyErasures(ctx: ActionContext, erasures: Erasures, { people, same_name_contacts }: Found) {
  const { db } = ctx
  if (erasures.key) await db.prepare('INSERT OR IGNORE INTO stump_erasure_key(id,key,created_at) VALUES(1,?,?)').bind(erasures.key, ctx.now()).run()
  const own = (await db.prepare('SELECT key FROM stump_erasure_key WHERE id=1').first<{ key: string }>())?.key ?? null
  // Digests of another key would keep nobody out here, so none are taken for kept.
  if (erasures.key !== null && own !== erasures.key) refuse('invalid_arguments', { field: 'erasures.key', reason: 'This installation has already erased someone with its own key, so the erasures of another cannot be kept here. Restore the backup into an empty installation and reapply before erasing anyone.' })
  const kept = JSON.stringify(erasures.people), posts = JSON.stringify(erasures.posts)
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO stump_erased_authors(source,handle_hash,erasure_id) SELECT json_extract(value,'$.source'),json_extract(value,'$.digest'),json_extract(value,'$.erasure_id') FROM json_each(?)").bind(kept),
    db.prepare("INSERT OR IGNORE INTO stump_erased_findings(key_hash,erasure_id) SELECT json_extract(value,'$.digest'),json_extract(value,'$.erasure_id') FROM json_each(?)").bind(posts),
  ])
  const erased = []
  for (const { erasure_id, scope } of people) erased.push({ earlier_erasure_id: erasure_id, ...await erase(ctx, scope) })
  return { erased, kept_out: new Set([...erasures.people, ...erasures.posts].map(row => row.erasure_id)).size, ...(same_name_contacts.length ? { same_name_contacts } : {}) }
}
