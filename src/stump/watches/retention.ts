import type { SourceKind, WatchSource } from './model.ts'

interface Retention { terms: string; reviewed_on: string; terms_url: string | null }

const DEFAULTS: Record<SourceKind, Pick<Retention, 'terms' | 'terms_url'>> = {
  bluesky: {
    terms: 'Bluesky posts are public and can be copied across the AT Protocol. Stump caches post text and clears its copy when Bluesky confirms the post is gone.',
    terms_url: 'https://bsky.social/about/support/tos',
  },
  hn: {
    terms: 'Stump caches result text from Algolia’s Hacker News search. Record any provider-specific retention terms here. Search results cannot confirm post removal.',
    terms_url: 'https://hn.algolia.com/api',
  },
  rss: {
    terms: 'The feed publisher sets retention terms. Record them here after review. Stump caches feed excerpts, and an entry can leave a feed as it ages.',
    terms_url: null,
  },
  mastodon: {
    terms: 'The instance sets retention terms. Record them here after review. Stump caches public post text, and a hashtag timeline does not report removals.',
    terms_url: null,
  },
}

/** The company records terms once per feed, instance or service, shared by its watches. */
export async function sourceTerms(db: D1Database, sources: WatchSource[]) {
  if (!sources.length) return []
  const stored = (await db.prepare(`SELECT source_key,terms,reviewed_on,terms_url FROM stump_source_terms
    WHERE source_key IN (${sources.map(() => '?').join(',')})`).bind(...sources.map(source => source.key))
    .all<Retention & { source_key: string }>()).results
  const byKey = new Map(stored.map(({ source_key, ...terms }) => [source_key, terms]))
  return sources.map(source => ({ ...source, retention: byKey.get(source.key) ?? { ...DEFAULTS[source.kind], reviewed_on: '2026-12-01' } }))
}
