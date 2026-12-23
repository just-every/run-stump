import type { AccountRow } from '../accounts/store.ts'

// How many people a post reaches, as the facts of a request (V1 "Agent door").
// Company rules weigh it, and a yes only holds while every fact is the one it
// was given for. A network reports a new count after each post, so the count
// itself would end a waiting yes for one more follower.
//
// What a request states is therefore the count the account last moved to, and
// it moves when the network's count is more than a tenth away, or more than 25
// followers on a small account:
//   - An ordinary day moves an account by far less than a tenth. Below 250
//     followers a tenth is a handful of people, so 25 is the least that counts.
//   - The step is taken from the last stated count, not from fixed marks such
//     as every hundred. At a fixed mark one follower more, or one fewer, would
//     still end the yes.
//   - A company's own limit is exact. When it lies between the stated count and
//     the network's, the request states a count on the network's side of it, so
//     passing the limit by one follower does ask again.
// Where a rule adds up a day, and at the moment a post goes out, dispatch.ts
// decides again with the network's exact count.

export const SHARE = 10
export const LEAST = 25

type Counted = Pick<AccountRow, 'id' | 'follower_count' | 'audience'>

const near = (stated: number, count: number) => Math.abs(count - stated) <= Math.max(LEAST, Math.floor(stated / SHARE))

/** One account's stated count. An account whose network never gave a count has none, and rules weigh it as 0, as they always have. */
export function audienceOf(account: Counted): number | null {
  const { follower_count: count, audience } = account
  return count !== null && audience !== null && near(audience, count) ? audience : count
}

/** Each account once, however many posts go to it. */
const sum = (accounts: Counted[], count: (account: Counted) => number | null) =>
  [...new Map(accounts.map(account => [account.id, count(account) ?? 0])).values()].reduce((all, one) => all + one, 0)

/** The numbers the company's rules compare an audience with, from the policy in force here. */
async function limits(db: D1Database): Promise<number[]> {
  return (await db.prepare(`SELECT json_extract(rule.value,'$.max') AS one,json_extract(rule.value,'$.max_per_day') AS day FROM agent_door_state,
      json_each(CASE WHEN envelope IS NOT NULL THEN json_extract(envelope,'$.document.rules') ELSE json_extract(local_document,'$.rules') END) AS rule
    WHERE agent_door_state.id=1 AND json_extract(rule.value,'$.class') IN ('external','*')`).all<{ one: unknown; day: unknown }>()).results
    .flatMap(rule => [rule.one, rule.day]).filter((limit): limit is number => typeof limit === 'number')
}

/** The people a request to post on these accounts reaches. */
export async function audience(db: D1Database, accounts: Counted[]): Promise<number> {
  const stated = sum(accounts, audienceOf), count = sum(accounts, account => account.follower_count)
  if (stated === count) return count
  // A rule holds up to and including its limit.
  const passed = (await limits(db)).filter(limit => (stated <= limit) !== (count <= limit))
  if (!passed.length) return stated
  return count > stated ? Math.max(...passed) + 1 : Math.min(...passed)
}

/** Keeps the network's count, and moves the stated one with it once it is a step away. */
export const saveCount = (db: D1Database, accountId: string, count: number, now: number) =>
  db.prepare(`UPDATE stump_accounts SET follower_count=?1,updated_at=?2,
      audience=CASE WHEN abs(?1-COALESCE(audience,follower_count))<=max(${LEAST},COALESCE(audience,follower_count)/${SHARE}) THEN COALESCE(audience,follower_count) ELSE ?1 END
    WHERE id=?3`).bind(count, now, accountId)
