import type { RuleSource } from '../actions/refusals.ts'
import type { AccountRow } from '../accounts/store.ts'
import { BLUESKY_OPT_IN, UNENGAGED } from './rules.ts'

/** The end of a post's network id, which its public address carries whichever handle the address uses. */
function postKey(network: string | null, url: URL) {
  if (network === 'x') return /\/status(?:es)?\/(\d{1,19})/.exec(url.pathname)?.[1] ?? null
  const key = network === 'bluesky' ? /^\/profile\/[^/]+\/post\/([\w.:~-]+)\/?$/.exec(url.pathname)?.[1] : null
  return key ? `/app.bsky.feed.post/${key}` : null
}

/**
 * The network's rule that keeps a reply for a person: X and Bluesky let software answer only someone who engaged
 * with the account first (D-4). Null for the accounts' own posts, for an author the inbox shows engaged first, and
 * on a network without the rule.
 */
export async function strangerRule(db: D1Database, network: string | null, accounts: AccountRow[], url: URL): Promise<{ reason: string; source: RuleSource } | null> {
  const key = postKey(network, url)
  if (!key) return null
  const author = (url.pathname.split('/')[network === 'x' ? 1 : 2] ?? '').replace(/%3a/gi, ':').toLowerCase()
  if (accounts.some(account => author === account.handle.replace(/^@/, '').toLowerCase() || author === account.network_user_id)) return null
  const known = await db.prepare(`WITH own(id) AS (SELECT value FROM json_each(?1)),
      engaged(network_id) AS (SELECT network_id FROM stump_inbox_items WHERE account_id IN own AND engaged_first=1
        UNION ALL SELECT parent_network_id FROM stump_inbox_items WHERE account_id IN own AND parent_own=1
        UNION ALL SELECT network_id FROM stump_ledger WHERE account_id IN own UNION ALL SELECT network_id FROM stump_item_parts WHERE account_id IN own)
    SELECT 1 FROM engaged WHERE substr(network_id,-length(?2))=?2 LIMIT 1`).bind(JSON.stringify(accounts.map(account => account.id)), key).first()
  if (known) return null
  return network === 'x' ? { reason: 'X lets software reply only to someone who engaged with the account first, and the inbox shows none for this post.', source: UNENGAGED }
    : { reason: 'Bluesky asks software to reply only to someone who tagged or replied to the account first, and the inbox shows neither from this post.', source: BLUESKY_OPT_IN }
}
