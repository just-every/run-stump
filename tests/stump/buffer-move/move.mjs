// An invented company moves from Buffer to Stump with an agent doing the work, then lives with it for five working days.
//   pnpm build && node tests/stump/buffer-move/move.mjs
// TRACE=file saves every call and answer, CHECKOUT=directory plays another build, WEEKS=6 brings only the last weeks of history for a quick look.
// The agent knows only what the tool and docs/switch-from-buffer.md say. It makes every call except the ones marked human(),
// which name whose step it is and why. The owner's set-up includes the leave to import, which no agent has otherwise.
// Nothing here asserts: it plays the same week on any build with stump.data.import and prints what happened, so two builds can be compared.
import { randomBytes, randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { bufferAnswers } from '../../../scripts/stump/buffer-export.mjs'
import { answers, api, channels, counts, file, ids as channelIds, queued, sent as year, waiting } from './company.mjs'
import { APP_PASSWORD, clock, M, open, outside, pictures, saveTrace, smaller, trace, X } from './world.mjs'

const tally = { typed_by_hand: 0, questions_to_the_owner: 0 }
const say = (what, words = '') => console.log(`${clock.iso().slice(5, 16).replace('T', ' ')}  ${what}${words === '' ? '' : ': ' + words}`)
const typed = (n, what) => { tally.typed_by_hand += n; say('typed by hand', `${n} \u00d7 ${what}`) }
const ask = (question, answer) => { tally.questions_to_the_owner++; say('asked the owner', `${question} \u2192 ${answer}`) }
const why = answer => answer.refused ? `REFUSED ${answer.refused.code ?? JSON.stringify(answer.refused)} ${answer.words ?? answer.refused.message ?? ''}`.slice(0, 260) : null
const tallyOf = list => Object.entries(list.reduce((n, key) => ({ ...n, [key]: (n[key] ?? 0) + 1 }), {})).map(([key, n]) => `${n} ${key}`).join(', ') || 'none'
const sent = process.env.WEEKS ? year.filter(row => Date.parse(row.sentAt) > Date.parse('2027-03-08') - Number(process.env.WEEKS) * 7 * 86_400_000) : year

/** The import as the tool's own words tell it: preview the file, then apply, or take back, until done. */
function importer(agent) {
  const plan = text => agent('data.import', 'import_plan', { source: 'buffer', file: { name: 'buffer.json', gzip: gzipSync(text).toString('base64') } })
  const until = async (planned, undo) => { for (let calls = 1; ; calls++) { const got = await agent('data.import', 'import_apply', { plan_id: planned.plan_id, ...(undo ? { undo } : {}) }); if (got.refused || got.done || calls > 300) return { ...got, calls } } }
  return { plan, until }
}
/** The owner's own set-up, once: the company's policy, the agent's credential and its leave to import. */
async function setUp({ app, use, human }) {
  await app.owner()
  const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [
    { id: 'x-spend', class: 'money', counterparty: 'x', do: 'autonomous', max: { amount: 2, currency: 'USD' }, max_per_day: { amount: 10, currency: 'USD' } }, { id: 'sends', class: 'external', do: 'autonomous' }, { id: 'rest', class: '*', do: 'autonomous' }] }
  await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')
  const { token, client_id } = (await app.json('owner', '/app/api/agent-credentials', { name: 'Quillmere agent' })).body
  await app.json('owner', `/app/api/agent-credentials/${client_id}/import`, { allowed: true })
  use(token)
}
/** Undo, on a second installation beside the real one: the whole year applied, taken back, and looked for. */
async function rehearse() {
  const other = await open({ quiet: true }), { plan, until } = importer(other.agent)
  try {
    await setUp(other)
    const planned = await plan(file(answers({ history: sent })))
    await until(planned); const undone = await until(planned, true)
    const left = {}; for (const table of ['stump_items', 'stump_item_history', 'stump_media', 'stump_ledger', 'stump_accounts', 'stump_queue_slots']) left[table] = (await other.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n
    return `${undone.state} in ${undone.calls} calls, kept ${undone.kept?.total}, left ${JSON.stringify(left)}`
  } finally { await other.app.stop() }
}

const w = await open(), { app, agent, human } = w, { plan, until } = importer(agent), rehearsal = rehearse().catch(error => 'failed: ' + error.message)
try {
  await setUp(w)
  await human('owner', 'the company\'s own X developer app', 'setup.apps', 'set', { network: 'x', client_id: 'quillmere-x', client_secret: randomBytes(16).toString('hex') })

  // --- Monday 8 March: "We use Buffer, move us here, and do not let anything go out twice or get lost."
  // The export helper asks Buffer's API with the owner's key, here answered from the invented account.
  const buffer = state => bufferAnswers({ key: 'owner-key', fetch: async (_url, init) => Response.json(api(JSON.parse(init.body), state)) }).then(JSON.stringify)
  const first = await plan(await buffer({ history: sent }))
  if (first.refused) throw new Error(why(first))
  say('dry run', JSON.stringify(first.counts))
  say('refused rows', tallyOf(first.rejected.items.map(row => `${row.kind} (${row.reason.replace(/[0-9a-f]{24}/g, '\u2026').replace(/: ".*?" for/, ': a post for').replace(/ It is due \S+/, '')})`)))
  for (const note of first.warnings) say('  note', note)
  const done = await until(first), { applied } = await agent('data.import', 'import_status', { source: 'buffer' })
  say('read back', JSON.stringify({ ...applied.records, changed_since: applied.changed_since.total }))
  say('applied', `${done.calls} calls${done.pictures ? ', pictures ' + JSON.stringify({ ...done.pictures, failed: done.pictures.failed?.length }) : ''}, pictures read ${pictures.reads}`)
  for (const row of done.pictures?.failed ?? []) say('  picture', `${row.item_id} ${row.reason}`)

  // --- Counts against Buffer.
  const pageAll = async args => { const rows = []; for (;;) { const got = await agent('drafts.revise', 'list', { ...args, offset: rows.length }); if (got.refused) return rows; rows.push(...got.items); if (rows.length >= got.total || !got.items.length) return rows } }
  const paused = await pageAll({ state: 'paused' }), drafts = await pageAll({ state: 'draft' })
  const accounts = (await agent('accounts.connect', 'list', { include_unconnected: true })).items
  const ledger = {}; for (const network of ['x', 'bluesky', 'linkedin', 'mastodon', 'instagram']) ledger[network] = (await agent('ledger.search', 'search', { network, limit: 1 })).total
  say('Buffer has', JSON.stringify(counts))
  say('Stump has', `accounts ${accounts.map(row => `${row.network} ${row.handle}`).join(', ')}; queued ${tallyOf(paused.map(row => row.network))}; drafts ${tallyOf(drafts.map(row => row.network))}; ledger ${JSON.stringify(ledger)}`)
  say('approval state carried', tallyOf(drafts.map(row => row.options?.buffer?.status ?? 'unknown')))

  // --- Pictures: what each queued post holds, and what a person or the agent must still give it.
  const updateOf = row => [...queued, ...waiting].find(post => post.id === row.options.buffer_update_id)
  let missing = 0
  for (const row of [...paused, ...drafts]) {
    const item = await agent('drafts.revise', 'get', { item_id: row.id }), was = updateOf(row), media = item.media ?? []
    for (const flag of (item.flags ?? []).filter(flag => /media|picture/.test(flag.code) && flag.code !== 'alt_text_missing')) say('  told', `${row.network} "${was.text.slice(0, 40)}": ${flag.reason}`)
    if (was.assets.length > media.length) missing += was.assets.length - media.length
    for (const one of media.filter(one => !one.alt)) { typed(1, 'alt text Buffer never had'); await agent('items.media', 'set_alt', { media_id: one.id, alt: 'Described by the agent after looking at the picture: ' + one.name }) }
    if (was.assets[0]?.source.endsWith('doors-large.png') && (item.flags ?? []).some(flag => flag.code === 'media_missing')) {
      const got = await agent('items.media', 'attach', { item_id: row.id, file: { name: 'doors.png', type: 'image/png', base64: smaller.toString('base64') }, alt: was.assets[0].image.altText })
      say('  the large picture, made smaller and attached', why(got) ?? 'attached')
    }
  }
  say('pictures not on their post', missing)

  // --- What the owner alone does.
  for (const network of ['x', 'bluesky', 'mastodon']) {
    const account = accounts.find(row => row.network === network); if (!account) { say('no account for', network); continue }
    if (network === 'x') {
      X.signedInAs = { id: '1500000000000000999', username: 'ines_dances', name: 'Ines' }
      const start = await human('owner', 'consent at X, in a browser still signed in to a personal account', 'accounts.connect', 'reconnect', { account_id: account.id })
      const wrong = await human('owner', 'consent at X', 'accounts.connect', 'complete', { connection_id: start.connection_id, code: randomUUID() })
      say('X, signed in to the wrong account', wrong.refused ? `REFUSED ${wrong.refused.code}` : `connected as ${wrong.account.handle}: twelve company posts now aim at a personal account`)
      X.signedInAs = null
    }
    let start = await human('owner', 'signing in at ' + network, 'accounts.connect', 'reconnect', { account_id: account.id })
    if (start.refused) {
      say(`${network}, its reconnect link`, `REFUSED ${start.refused.code} ${JSON.stringify(start.refused.fields ?? start.refused.details ?? start.refused.message ?? '')}`)
      if (network === 'mastodon') { typed(1, 'Mastodon server address'); start = await human('owner', 'signing in at ' + network, 'accounts.connect', 'start', { network, owner: 'company', instance: M.origin }) }
    }
    const ended = await human('owner', 'signing in at ' + network, 'accounts.connect', 'complete', { connection_id: start.connection_id, ...(start.needs === 'app_password' ? { app_password: APP_PASSWORD } : { code: randomUUID() }) })
    say(`${network} connected`, ended.refused ? `REFUSED ${ended.refused.code}` : `${ended.account.handle}${ended.account.id === account.id ? '' : ' as a SECOND account; its posts wait on the first'}`)
  }
  await human('owner', 'the Automated label is set in X\'s own settings', 'accounts.connect', 'record_label', { account_id: accounts.find(row => row.network === 'x')?.id, automated_label: true, operator_bio: 'Studio software. Automated account, run by @ines_dances' })

  // --- While the owner signs in, someone at the company presses "share now" in Buffer on the 16:30 post. The agent reads Buffer again.
  const [early, ...rest] = queued, at11 = '2027-03-08T09:00:00.000Z'
  const nowInBuffer = await buffer({ queue: [...rest, ...waiting], history: [...sent, { ...early, status: 'sent', sentAt: at11, externalLink: 'https://x.com/quillmere/status/1890000000000099999' }] })
  const later = await plan(nowInBuffer)
  say('read again after one went out early', JSON.stringify({ ...later.counts, conflicts: later.changes.conflicts }))
  if (later.counts.created || later.counts.updated) say('applied', `${(await until(later)).calls} calls`)

  // --- Queued posts that state a number Stump has no proof for: the owner says what backs it, the agent records it and checks again.
  const unproven = (await pageAll({ state: 'paused' })).flatMap(row => (row.flags ?? []).filter(flag => flag.code === 'claim_unmatched' && flag.blocking).map(flag => ({ row, flag })))
  if (unproven.length) ask(`What backs these: ${unproven.map(({ flag }) => `"${flag.text}"`).join(', ')}?`, 'the release notes on our site; yes to all')
  const priya = (await agent('team.manage', 'list', {})).items?.find(row => row.role === 'owner')
  for (const { row, flag } of unproven) {
    const made = await agent('brand.manage', 'claim_create', { text: flag.text, kind: 'allowed', proof: { url: 'https://quillmere.example/releases' }, owner_id: priya?.id ?? row.person_id, review_on: '2027-09-01' })
    const checked = made.refused ? made : await agent('drafts.check', 'back', { item_id: row.id, claim_id: made.id, text: flag.text })
    say('number backed', why(checked) ?? `"${flag.text.slice(0, 44)}" ${(checked.flags ?? []).filter(one => one.blocking).map(one => one.code).join(', ') || 'clear'}`)
  }

  // --- The owner empties Buffer's queue and says so; the agent releases.
  ask('Is the queue for X, Bluesky and Mastodon gone from Buffer, drafts and posts waiting for approval included?', 'yes, removed and looked')
  const waitingNow = [...await pageAll({ state: 'paused' }), ...await pageAll({ state: 'draft' })].filter(row => row.hold?.kind === 'import')
  const cleared = await human('owner', 'only a person can say Buffer no longer holds the posts', 'calendar.plan', 'record_clearance', { item_ids: waitingNow.map(row => row.id), confirm_source_cleared: true })
  const released = []
  for (let from = 0; from < waitingNow.length; from += 20) {
    const got = await agent('calendar.plan', 'release_import', { item_ids: waitingNow.slice(from, from + 20).map(row => row.id), confirm_source_cleared: true, clearance_id: cleared.clearance_id })
    if (got.refused) { say('release', why(got)); continue }
    released.push(...got.released)
    for (const row of got.skipped.filter(row => row.reason === 'already_posted')) { const gone = await agent('drafts.revise', 'discard', { item_id: row.item_id }); say('the copy of a post Buffer already sent', why(gone) ?? 'discarded') }
    say('released', `${got.released.length}, drafts confirmed ${got.drafts.length}, overdue ${got.held_overdue.length}, skipped ${got.skipped.map(row => `${row.reason}${row.fields?.flag ? ' ' + row.fields.flag : ''} "${updateOf(waitingNow.find(item => item.id === row.item_id)).text.slice(0, 34)}"`).join('; ') || 'none'}`)
  }
  // A post whose video or picture cannot come across is written again without it, once the owner says so.
  const stuck = (await pageAll({ state: 'paused' })).filter(row => row.hold?.kind === 'import' && row.flags?.some(flag => flag.code === 'media_missing'))
  if (stuck.length) ask(`${stuck.length} posts have a video or a picture Buffer no longer serves. Send them without?`, 'yes for the pictures, no for the video')
  const decided = new Map()
  for (const row of stuck) {
    const was = updateOf(row), video = was.assets[0].type === 'video'
    decided.set(was.id, `${video ? 'left for a person to post' : 'sent without its picture'}: ${row.flags.find(flag => flag.code === 'media_missing').media[0].reason}`)
    if (video) { say('left to its person', was.text); continue }
    const gone = await agent('drafts.revise', 'discard', { item_id: row.id })
    const made = await agent('drafts.write', 'create', { format: 'post', account_id: row.account_id, text: was.text })
    const put = await agent('items.schedule', 'schedule', { item_id: made.id, account_id: row.account_id, at: was.dueAt })
    say('written again without its picture', [why(gone), why(made), why(put)].filter(Boolean).join(' | ') || put.item?.state)
  }

  // --- The posts that waited for a colleague.
  for (const row of drafts) {
    const was = updateOf(row); if (was.status !== 'needs_approval') continue
    const due = row.options?.buffer?.due_at ?? null
    if (!due) typed(1, 'time read back from Buffer for a post waiting for approval')
    ask(`${was.text.includes('\u00a3') ? 'Ines' : 'Priya'}, may this go out: "${was.text.slice(0, 44)}"?`, 'yes')
    const put = await agent('items.schedule', 'schedule', { item_id: row.id, account_id: row.account_id, at: due ?? was.dueAt })
    say('approved and scheduled', why(put) ?? `${put.item.state} ${put.item.scheduled_at}`)
  }

  // --- The same files again change nothing.
  const again = await plan(nowInBuffer)
  say('the same file again', JSON.stringify({ created: again.counts.created, updated: again.counts.updated, conflicts: again.changes.conflicts, already_applied: again.already_applied }))

  // --- Comments nobody answered.
  const xAccount = (await agent('accounts.connect', 'list', {})).items.find(row => row.network === 'x' && row.state === 'connected'), blue = (await agent('accounts.connect', 'list', {})).items.find(row => row.network === 'bluesky')
  const read = await agent('inbox.read', 'poll', { account_id: xAccount.id }); say('X comments', why(read) ?? `${read.added} arrived`)
  let bluesky = 0, refusal = null
  for (const entry of (await agent('ledger.search', 'search', { network: 'bluesky', from: '2027-02-08', limit: 20 })).items) { const got = await agent('inbox.read', 'poll', { account_id: blue.id, entry_id: entry.id }); if (got.refused) { refusal ??= why(got); break } bluesky += got.added }
  say('Bluesky comments', refusal ?? `${bluesky} arrived`)
  const inbox = (await agent('inbox.triage', 'list', {})).items ?? []
  for (const row of inbox) { const got = await agent('inbox.reply', 'reply', { inbox_item_id: row.id, account_id: row.account_id, text: `Thank you for asking. Priya here: yes, and the guide shows how. (${row.id.slice(0, 4)})` }); say('answered', why(got) ?? `${row.network}: ${row.text}`) }

  // --- Five working days.
  const moments = [...queued, ...waiting].map(row => row.dueAt).filter(Boolean)
  await w.run('2027-03-08T18:00:00Z', moments)
  const compose = async (accountId, text, at, more = {}) => { const made = await agent('drafts.write', 'create', { format: 'post', account_id: accountId, text, ...more }); if (made.refused) return made; return agent('items.schedule', 'schedule', { item_id: made.id, account_id: accountId, at }) }
  // Tuesday: what did well last January, and what went out this week last year.
  await w.run('2027-03-09T10:00:00Z', moments)
  const january = await agent('ledger.search', 'search', { from: '2027-01-01', to: '2027-01-31', rank_by: 'impressions', limit: 5 }), [best] = january.items
  say('best post of January', best ? `${best.network} ${best.ranked.value} impressions from ${best.imported ?? 'Stump'}, campaign ${best.campaign}, "${best.text.slice(0, 50)}"` : 'no history that far back in this run')
  say('January by impressions', `${january.total} in order, ${january.unmeasured} never measured`)
  const campaign = await agent('ledger.search', 'search', { campaign: 'january-signups-27' }); say('January by its campaign', campaign.total)
  const insta = await agent('ledger.search', 'search', { network: 'instagram', from: '2026-03-08', to: '2026-04-08' }); say('Instagram, this month last year', insta.total)
  const report = await agent('results.read', 'report', { period: 'month', date: '2027-02-15' }); if (report.refused) say('February report', why(report)); else say('February report', JSON.stringify(report).slice(0, 400))
  // Wednesday: the German post, in its slot, and an evergreen post repeated.
  await w.run('2027-03-10T13:00:00Z', moments)
  say('German post for next Wednesday', why(await compose(xAccount.id, 'Mittwochstipp: Den Raumnamen zuerst schreiben, dann findet jede Klasse ihre T\u00fcr.', '2027-03-24T09:15:00Z')) ?? 'scheduled')
  const old = (await agent('ledger.search', 'search', { network: 'x', from: '2026-09-01', to: '2026-09-30', limit: 1 })).items[0]
  say('an old post repeated', old ? why(await compose(xAccount.id, old.text.replace(/ \(.*/, ''), '2027-03-26T09:15:00Z')) ?? 'scheduled' : 'no history that far back in this run')
  // Thursday: the two posts Buffer failed to send.
  await w.run('2027-03-11T17:00:00Z', moments)
  for (const row of drafts) { const was = updateOf(row); if (was.status !== 'error') continue
    const account = (await agent('drafts.revise', 'get', { item_id: row.id })).account_id, got = await agent('items.schedule', 'schedule', { item_id: row.id, account_id: account, at: '2027-03-15T12:00:00Z' }); say('a post Buffer failed to send', why(got) ?? 'scheduled') }
  // Friday: nothing after noon, then what went out.
  await w.run('2027-03-12T18:00:00Z', moments)
  const friday = await agent('calendar.plan', 'range', { from: '2027-03-12', to: '2027-03-13' }); say('Friday', tallyOf((friday.items ?? []).map(row => row.state)))
  const weekPosts = outside().filter(row => !row.reply)
  say('out in the week', tallyOf(weekPosts.map(row => `${row.network} as ${row.as}`)))

  // --- On to the end of the queue, across both changes of the clocks, to see every post once, at its hour, with its pictures.
  await w.run('2027-03-31T18:00:00Z', [...moments, '2027-03-24T09:15:00Z', '2027-03-26T09:15:00Z', '2027-03-15T12:00:00Z'])
  const all = outside(), problems = [], onStump = [channelIds.X, channelIds.BLUESKY, channelIds.MASTODON]
  for (const post of [...queued, ...waiting.filter(row => row.status === 'needs_approval')].filter(row => onStump.includes(row.channelId))) {
    const key = post.text.replace(/https?:\S+/g, '').trim().slice(0, 60), out = all.filter(row => row.text.includes(key)), once = post === early ? 0 : 1, label = `${post.channelService} "${post.text.slice(0, 44)}"`
    if (out.length > once) problems.push(`TWICE  ${label}`)
    else if (out.length < once && !decided.has(post.id)) problems.push(`NOT OUT  ${label}`)
    if (decided.has(post.id)) say('as its owner decided', `${label} ${decided.get(post.id)}`)
    for (const row of out.slice(0, 1)) {
      if (row.media < post.assets.length && !decided.has(post.id)) problems.push(`PICTURE LOST  ${label}: ${row.media} of ${post.assets.length}`)
      if (Math.abs(Date.parse(row.at) - Date.parse(post.dueAt)) > 360_000) problems.push(`WRONG TIME  ${label}: ${row.at} for ${post.dueAt}`)
      const parts = post.metadata?.thread?.slice(1).filter(part => !all.some(other => other.text.replace(/https?:\S+/g, '').includes(part.text.replace(/https?:\S+/g, '').trim().slice(0, 40)))).length
      if (parts) problems.push(`THREAD CUT  ${label}: ${parts} parts never went out`)
      if (post.metadata?.linkAttachment && !row.card && !row.text.includes(post.metadata.linkAttachment.url)) problems.push(`LINK LOST  ${label}`)
      const tags = /utm_campaign=([^&\s]+)/.exec(post.text)?.[1]; if (tags && !row.text.includes('utm_campaign=' + tags)) problems.push(`CAMPAIGN CHANGED  ${label}`)
    }
  }
  say('against Buffer\'s queue', `${problems.length} problems`); for (const row of problems) console.log('    ' + row)
  const zones = post => new Intl.DateTimeFormat('en-GB', { timeZone: channels.find(row => row.id === post.channelId).timezone, hour: '2-digit', minute: '2-digit' }).format(Date.parse(all.find(row => row.text.startsWith(post.text.slice(0, 40)))?.at ?? 0))
  say('the clocks', [queued[10], queued[19], queued[31]].map(post => `${post.channelService} ${post.dueAt.slice(0, 10)} at ${zones(post)} local`).join(', '))
  const mine = trace.filter(row => row.who === 'agent')
  say('Undo, on a second installation', await rehearsal)
  const history = Object.values(ledger).reduce((sum, n) => sum + n, 0)
  console.log(JSON.stringify({ calls: mine.length, of_them_for_the_import: mine.filter(row => row.tool.startsWith('data.import')).length, refusals: mine.filter(row => !row.ok).length, ...tally, owner_steps: trace.filter(row => row.who === 'owner').length,
    history_kept: `${history} of ${sent.length}`, queue_problems: problems.length }, null, 2))
} finally {
  await rehearsal
  if (process.env.TRACE) saveTrace(process.env.TRACE)
  await app.stop()
}
