import type { AccountRow } from '../accounts/store.ts'
import type { PostAttempt, StrongRef } from '../lib/bluesky/index.ts'
import type { StumpEnv } from '../env.ts'
import type { XPriceTable } from '../lib/x/index.ts'

export interface BlueskyReplyTarget { root: StrongRef; parent: StrongRef }

/** A picture as a check or a person's yes names it. Its bytes are read only to send it. */
export interface Picture { id: string; name: string; type: string; size: number; alt: string | null; sha256: string }
export interface Media extends Picture { bytes: Uint8Array }

/** An item as it leaves for its network. The scheduler hands a publisher the exact revision it claimed, with its pictures' bytes. */
export interface DueItem<P extends Picture = Picture> {
  id: string
  format: 'post' | 'thread' | 'reply' | 'pitch'
  network: string
  account_id: string
  person_id: string
  revision: number
  text: string | null
  parts: string[] | null
  reply_to: { url: string; bluesky?: BlueskyReplyTarget } | null
  /** What the composer recorded beside the text: poll, content_warning, visibility, link. */
  options: ItemOptions
  scheduled_at: number
  media: P[]
}

export interface ItemOptions {
  poll?: { options: string[]; duration_minutes?: number; expires_in?: number; multiple?: boolean }
  content_warning?: string
  visibility?: 'public' | 'unlisted' | 'followers' | 'private'
  link?: { url: string; title: string; description?: string }
  [key: string]: unknown
}

export interface NetworkError { code: string; message: string }

/**
 * What a network answered. posted carries the network's own id and URL read
 * back from that network, with the text it holds (D-5); uncertain becomes a
 * hold with an owner and is never retried blindly; partly_posted keeps the
 * parts that went out; held waits for its next attempt time or for a person.
 */
export type PublishOutcome =
  /** found: an earlier send had gone out, and this look sent nothing; posted_at is then the network's own time where it gives one. */
  /** note: what the network did with the post other than what was asked, for the person and the agent. */
  | { state: 'posted'; url: string; network_id: string; posted_at: number; text: string; followers?: number | null; found?: boolean; note?: string }
  | { state: 'partly_posted'; url: string; network_id: string; posted_parts: number; error: NetworkError }
  | { state: 'failed'; error: NetworkError }
  | { state: 'uncertain'; error: NetworkError; bluesky_attempt?: PostAttempt }
  /** reason, when set, is what the person who holds the item reads (for a reconnect, the reconnect step); otherwise the network's own message. */
  /** keeps_time: the next attempt is still the one planned for its own time, so it does not go out by itself hours after that. */
  | { state: 'held'; error: NetworkError; next_attempt_at: number | null; kind: 'rate_limit' | 'day_limit' | 'credits' | 'reconnect' | 'rule' | 'overdue'; reason?: string; keeps_time?: true
    provider_step?: { provider: string; step: string; owner_id: string | null; account_id: string; reconnect_url: string | null } }

export interface PublishContext {
  db: D1Database
  env: StumpEnv
  account: AccountRow
  prices: XPriceTable
  now(): number
}

/** A problem that stops an item being scheduled to an account: its network's own limits and formats. */
export interface Problem { code: string; message: string; path?: string }

/** One network's publishing adapter (src/stump/publish/publishers.ts lists them). */
export interface Publisher {
  /** Checks the item against the account's network before it may be scheduled. Sends nothing that posts. */
  check(item: DueItem, ctx: PublishContext): Promise<Problem[]>
  /** What publishing the item costs at the network from the company's price table, in millionths of a dollar. */
  quote?(item: DueItem, prices: XPriceTable): number
  publish(item: DueItem<Media>, ctx: PublishContext & {
    checkpoint(attempt: PostAttempt): Promise<void>
    postingGuard(): D1PreparedStatement
  }): Promise<PublishOutcome>
  /** Reads one of the account's posts back from the network by its address, for an owner settling an uncertain item: the item, when the post is taken as its own. */
  readBack?(url: string, ctx: PublishContext, item?: DueItem): Promise<ReadBack>
  /** Looks for an unanswered single post among the account's own, where the network can be asked without its address. `absent`: the posts were read and it is not among them. */
  find?(item: DueItem, ctx: PublishContext): Promise<{ ok: true; url: string } | { ok: false; message: string; absent?: boolean }>
  /** What the account has posted since a time, whoever put it up, where reading that is free. Sends and records nothing. `complete` is false when there is more than it read. */
  recent?(since: number, ctx: PublishContext): Promise<{ ok: true; posts: RecentPost[]; complete: boolean } | { ok: false; message: string }>
  /**
   * Deletes one of the account's own posts at the network (a thread's parts with it).
   * not_found: the network no longer has it. Data's erasure and the ledger's
   * mark_removed call it through publishers.ts.
   */
  remove(entry: RemoveEntry, ctx: PublishContext): Promise<RemoveOutcome>
}

export interface RecentPost { id: string; url: string; text: string; at: number | null }
export interface RemoveEntry { network: string; account_id: string; network_id: string }
export interface RemoveOutcome { outcome: 'deleted' | 'not_found' | 'failed'; error?: string }

/** posted_at: when the network says it went out, where it says so. */
export type ReadBack = { ok: true; url: string; network_id: string; text: string | null; followers?: number | null; posted_at?: number | null } | Unseen

/** A post the network did not show. unread: the read itself failed, so this says nothing about whether the post is up. */
export interface Unseen { ok: false; message: string; unread?: true }
const FAILED_READS = new Set(['server_error', 'network_error', 'rate_limited'])
export const unseen = (error: { kind: string; message: string }): Unseen => ({ ok: false, message: error.message, ...(FAILED_READS.has(error.kind) ? { unread: true as const } : {}) })
