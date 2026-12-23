// Every stop an archive records: what somebody paused, blocked, took back or ended, by a key that names it in every
// backup of the same installation. later-backup.mjs compares two archives by them. Credentials, connections, scheduled
// posts and review links are not here: a restore ends all of those itself (archive-policy.mjs).
const IMPORTS = 'imports turned off'
const parsed = value => value ? JSON.parse(value) : null

// Table by table: [what a person calls it, the key] of each stop a row holds.
const STOPS = {
  stump_pause: row => [['a pause of publishing', row.scope_key]],
  bs_settings: row => row.stopped === 1 ? [['a stop from the Business', 'stopped']] : [],
  agent_door_state(row) {
    const signed = parsed(row.envelope)
    return [...row.local_paused === 1 ? [['a pause of agents', 'here']] : [], ...signed?.paused ? [['a pause of agents', 'Business']] : [],
      ...['agents', 'consents'].flatMap(kind => (signed?.revoked?.[kind] ?? []).map(id => ['a revoked agent', `${kind}:${id}`]))]
  },
  agent_door_agents: row => row.revoked === 1 ? [['a revoked agent', `agents:${row.id}`]] : [],
  agent_door_access_revocations: row => [['a revoked agent', `token:${row.token_id}`]],
  // The owner's "off" for imports is an active row here (src/modules/owner-claim/import-switch.mjs); every other kind is a lasting yes.
  agent_door_standing_approvals: row => row.surface.startsWith('imports-')
    ? row.surface === 'imports-off' && row.revoked_at === null ? [[IMPORTS, 'off']] : []
    : row.revoked_at === null ? [] : [['a lasting yes taken back', row.id]],
  ik_door_settings: row => row.enabled === 0 ? [[IMPORTS, 'off']] : [],
  ik_door_revoked_keys: row => [['a revoked signing key', `${row.installation_id}:${row.kid}`]],
  stump_blocked_authors: row => [['a blocked author', `${row.source}:${row.handle}`]],
  stump_people: row => row.status === 'removed' ? [['a removed teammate', row.id]] : [],
  stump_accounts: row => row.state === 'disconnected' ? [['a disconnected account', row.id]] : [],
  stump_venues: row => row.status === 'excluded' || row.excluded !== null ? [['an excluded venue', row.id]] : [],
  stump_notice_people: row => row.mail === 0 ? [['mail somebody turned off', row.person_id]] : [],
  stump_changelog_feeds: row => row.connected === 0 ? [['a changelog no longer read', row.id]] : [],
  stump_watches: row => row.muted === 1 ? [['a muted watch', row.id]] : [],
  stump_claims: row => row.retired_at === null ? [] : [['a retired claim', row.id]],
}

// A post is a plan while it waits for its time. Only discarding one of those calls something off.
const PLANNED = ['scheduled', 'paused', 'held']

const STRICT = { autonomous: 0, review: 1, approval: 2, blocked: 3 }
const SCOPE = ['class', 'seed', 'specialist', 'agent', 'counterparty', 'direction', 'max', 'max_per_day']
const scopeOf = rule => JSON.stringify(SCOPE.map(field => rule[field] ?? null))
const rulesOf = document => new Map((document?.rules ?? []).map(rule => [scopeOf(rule), rule]))

/** Whether `later` asks first, or blocks, where `older` let an agent go further. A kind without an answer lets nothing run. */
function tightened(older, later) {
  // One side has no company policy at all, as when a Business link began or ended: neither is a stricter answer.
  if (!older || !later) return false
  const before = rulesOf(older), after = rulesOf(later), strict = rule => rule ? STRICT[rule.do] : STRICT.blocked
  const general = (rules, cls) => rules.get(scopeOf({ class: cls })) ?? rules.get(scopeOf({ class: '*' }))
  // An answer that is as free and only has another limit is not compared, in either direction.
  const unlimited = rule => scopeOf({ ...rule, max: null, max_per_day: null })
  return [...after].some(([key, rule]) => {
    const was = before.get(key) ?? general(before, rule.class)
    return STRICT[rule.do] >= STRICT.approval && was && STRICT[was.do] < STRICT[rule.do]
  }) || [...before].some(([key, was]) => {
    // An answer taken out leaves what the same case is told now, else what the general one says, or nothing at all.
    if (after.has(key)) return false
    const same = [...after.values()].filter(rule => unlimited(rule) === unlimited(was)).map(strict)
    const now = same.length ? Math.min(...same) : strict(general(after, was.class))
    return now >= STRICT.approval && STRICT[was.do] < now
  })
}

/** Collects the stops of one archive, row by row. */
export function recordedStops() {
  const named = new Map(), planned = new Set(), discarded = new Set()
  let local = null, signed = null
  return {
    add(table, row) {
      if (table === 'stump_items') {
        if (PLANNED.includes(row.state)) planned.add(row.id)
        if (row.state === 'cancelled') discarded.add(row.id)
      }
      if (table === 'agent_door_state') { local = parsed(row.local_document); signed = parsed(row.envelope)?.document ?? null }
      if (Object.hasOwn(STOPS, table)) for (const [name, key] of STOPS[table](row)) named.set(`${name}:${key}`, name)
    },
    /** What this archive stopped that `older` had not, in words, each kind once. */
    since(older) {
      const kinds = new Set([...named].flatMap(([key, name]) => older.has(key) ? [] : [name]))
      if (older.letsMore(local, signed)) kinds.add('a stricter answer for agents')
      if ([...discarded].some(id => older.plans(id))) kinds.add('a planned post discarded')
      return [...kinds].sort()
    },
    has: key => named.has(key),
    plans: id => planned.has(id),
    letsMore: (laterLocal, laterSigned) => tightened(local, laterLocal) || tightened(signed, laterSigned),
  }
}
