// The import sources Stump reads, shared by the owner's import door and the
// agent's import tool. Each source is its own namespace; the allow-list below
// is the only place a source is added (one line each).
import type { D1Sql, D1TargetAdapter } from '../../modules/import-kit/src/d1/index.ts'
import type { ImportDoorRawSource } from '../../modules/import-kit/src/door/types.ts'
import type { StumpEnv } from '../env.ts'
import type { HootsuiteInboxKind } from '../lib/imports/hootsuite-inbox.ts'
import { rowChanges, type PlanRow } from '../venues/import/changes.ts'
import { keptAfterUndo, releaseKept } from '../venues/import/kept.ts'
import { VENUE_DESTINATION, venueListSource } from '../venues/import/source.ts'
import { venueListTargets } from '../venues/import/targets.ts'
import { brand24Source } from './brand24.ts'
import { BRAND24_DESTINATION, brand24Kept, brand24Targets, releaseBrand24Kept } from './brand24-targets.ts'
import { BUFFER_DESTINATION, POSTS_DESTINATION, bufferSource, checkImportedItems, uncheckedItems } from './buffer.ts'
import { HOOTSUITE_DESTINATION, hootsuiteSource } from './hootsuite.ts'
import { hootsuiteHistorySource, hootsuiteHistoryTargets } from './hootsuite-history.ts'
import { hootsuiteHistoryDestination } from './hootsuite-identities.ts'
import { fetchPictures } from './pictures.ts'
import { releaseSocialKept, socialKept } from './social-changes.ts'
import { BUFFER_IMPORT_TABLE, HOOTSUITE_IMPORT_TABLE, bufferTargets, hootsuiteTargets, postsTargets } from './social-targets.ts'
import { sproutSource } from './sprout.ts'
import { SPROUT_DESTINATION, SPROUT_SOURCE, releaseSproutKept, sproutKept, sproutTargets } from './sprout-targets.ts'
import type { XReview } from './x-recovery.ts'

export interface ImportSource {
  destination: string
  targets: D1TargetAdapter
  source: ImportDoorRawSource
  xReview?: XReview
  /** Counts and omissions the reader found in this upload, shown in the plan's summary. */
  summary(): Record<string, number | string[]> | null
  /** The rows the reader refused, with their reasons, when it read this upload. */
  rejected(): Array<{ kind: string; sourceId: string; reason: string }> | null
  /** Each replaced or conflicting row of a plan, with the fields it changes before and after. */
  changes(rows: PlanRow[]): Promise<unknown[]>
  /** Extra source-specific detail for review. */
  preview?(additions: Array<{ kind: string; sourceId: string }>): Record<string, unknown>
  /** Rows the file names that are already the seed's own records, kept as they are. */
  existing(): unknown[]
  /** What a finished Undo kept, because a person edited it since or something else uses it. */
  kept(jobId: string): Promise<unknown[]>
  /** Hands what an Undo kept back to Stump: a later import of the file meets it as Stump's own. */
  release(kept: unknown[]): Promise<void>
  /** Work that follows the import's records once they exist, under the same live authority, run again until it is done. */
  settle(authority: D1Sql): Promise<void | Record<string, unknown>>
  /** Where that work stands, without doing any of it. */
  settled?(): Promise<Record<string, unknown>>
  /** Why the reader could not read the upload at all, when it says, so the refusal names what it expected. */
  failure(): string | null
  erased?(): boolean
  includeAdditions?: boolean
}
type SourceFactory = (db: D1Database, ownerId: string, env: StumpEnv) => Promise<ImportSource>

const brand24: SourceFactory = async (db, ownerId) => ({
  ...brand24Source(db, ownerId), destination: BRAND24_DESTINATION, targets: brand24Targets,
  kept: jobId => brand24Kept(db, jobId), release: kept => releaseBrand24Kept(db, kept as never),
  settle: async () => {},
})

const venueList = (namespace: 'outreach-md' | 'venues-csv'): SourceFactory => async (db, ownerId) => {
  const { source, summary, rejected, mapped, existing, failure } = await venueListSource(db, namespace, ownerId)
  return {
    destination: VENUE_DESTINATION, targets: venueListTargets, source, rejected, existing, failure,
    summary: () => summary() as unknown as Record<string, number> | null,
    changes: rows => rowChanges(db, rows, mapped),
    kept: jobId => keptAfterUndo(db, jobId), release: kept => releaseKept(db, kept as never), settle: async () => {},
  }
}

const posts = (name: 'buffer' | 'posts'): SourceFactory => async (db, ownerId, env) => {
  const { source, summary, rejected, failure, existing, changes } = await bufferSource(db, ownerId, name)
  return {
    ...(name === 'buffer' ? { destination: BUFFER_DESTINATION, targets: bufferTargets } : { destination: POSTS_DESTINATION, targets: postsTargets }),
    source, summary, rejected, existing, changes, failure,
    kept: jobId => socialKept(db, BUFFER_IMPORT_TABLE, jobId), release: kept => releaseSocialKept(db, BUFFER_IMPORT_TABLE, kept as never),
    // Imported items get their pictures and then the draft check once they and their accounts exist, a few per call.
    settle: async authority => {
      const pictures = await fetchPictures(env, Date.now(), authority)
      return { pictures, checks_waiting: await checkImportedItems(db, Date.now()) }
    },
    settled: async () => ({ pictures: await fetchPictures(env, Date.now(), null), checks_waiting: (await uncheckedItems(db)).length }),
  }
}

const hootsuite: SourceFactory = async db => ({
  ...hootsuiteSource(db), destination: HOOTSUITE_DESTINATION, targets: hootsuiteTargets,
  kept: jobId => socialKept(db, HOOTSUITE_IMPORT_TABLE, jobId),
  release: kept => releaseSocialKept(db, HOOTSUITE_IMPORT_TABLE, kept as never),
  settle: async () => {},
})

const hootsuiteInbox = (kind: HootsuiteInboxKind): SourceFactory => async db => ({
  ...hootsuiteHistorySource(db, kind), destination: hootsuiteHistoryDestination(kind), targets: hootsuiteHistoryTargets(kind),
  kept: async () => [], release: async () => {}, settle: async () => {},
})

/**
 * A post finds its account, and a review lists what Stump already has, through the file's other
 * records. The kit maps only the records a later file changed, so the whole file is mapped as it is read.
 */
const mappedWhole = (entry: ImportSource): ImportSource => ({ ...entry, source: { ...entry.source,
  async readRaw(upload, limits) {
    const records = await entry.source.readRaw(upload, limits)
    for (const record of records) entry.source.mapping.map(record as Parameters<typeof entry.source.mapping.map>[0])
    return records
  },
} })

const FACTORIES: Record<string, SourceFactory> = {
  brand24,
  'outreach-md': venueList('outreach-md'),
  'venues-csv': venueList('venues-csv'),
  buffer: posts('buffer'),
  posts: posts('posts'),
  [SPROUT_SOURCE]: async db => ({
    ...sproutSource(db), destination: SPROUT_DESTINATION, targets: sproutTargets,
    kept: jobId => sproutKept(db, jobId), release: kept => releaseSproutKept(db, kept as Awaited<ReturnType<typeof sproutKept>>),
    settle: async () => {},
  }),
  hootsuite,
  'hootsuite-inbox-contacts': hootsuiteInbox('contact'),
  'hootsuite-inbox-conversations': hootsuiteInbox('conversation'),
  'hootsuite-inbox-messages': hootsuiteInbox('message'),
  'hootsuite-inbox-users': hootsuiteInbox('user'),
}
/** The server-owned allow-list of import sources. */
export const SOURCES: Record<string, SourceFactory> = Object.fromEntries(Object.entries(FACTORIES)
  .map(([name, open]) => [name, async (...given: Parameters<SourceFactory>) => mappedWhole(await open(...given))]))
