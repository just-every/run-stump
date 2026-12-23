// A marketing agent's five working days for an invented company, Kilnbook, played through the built Worker's MCP door.
//   pnpm build && node tests/stump/marketing-week/week.mjs        (TRACE=file saves every call and answer, CHECKOUT=directory plays another build)
// The agent makes every call except the ones marked human(), which name whose step it is and why. Only the network edge is fake.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { APP_PASSWORD, bsky, bskyPerson, clock, hn, LI, open, pages, saveTrace, X, xPerson } from './world.mjs'

const RULES = {
  bsky: 'https://kilnbook.example/notes/bluesky-terms', x: 'https://kilnbook.example/notes/x-terms', li: 'https://kilnbook.example/notes/linkedin-terms',
  forum: 'https://forum.claytalk.example/guidelines', hn: 'https://news.ycombinator.com/newsguidelines.html', list: 'https://potters-exchange.example/house-rules',
}
const page = (title, ...lines) => ({ body: `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${lines.map(l => `<p>${l}</p>`).join('')}</main></body></html>` })
pages.set(RULES.bsky, page('Posting on Bluesky', 'A company may post from its own account, by hand or through the API.', 'AI-written text is allowed.', 'Writing about your own product and linking to it is allowed.'))
pages.set(RULES.x, page('Posting on X', 'Automated accounts may post through the API when they carry the Automated label and name their operator.', 'Links and posts about your own product are allowed.', 'AI-written text is allowed in posts. AI-written replies need prior written approval from X.'))
pages.set(RULES.li, page('Posting on LinkedIn', 'Members may share posts through an app they have authorised.', 'AI-written text is allowed.', 'Posts about your own work and links to it are allowed.'))
pages.set(RULES.forum, page('ClayTalk guidelines', 'Only registered members post here. No posting by software.', 'Vendors may promote only in the monthly vendor thread at https://forum.claytalk.example/t/vendor-thread/12.', 'AI-assisted text is allowed. Say who you work for.', 'Links are allowed in the vendor thread.'))
pages.set(RULES.hn, page('Hacker News Guidelines', 'Do not post generated text or AI-edited text. HN is for conversation between humans.', 'Do not use HN primarily for promotion.'))
pages.set(RULES.list, page('Potters Exchange house rules', 'Members only, and members write their own posts by hand.', 'No promotion of any kind: no product posts, no offers, no links to your own shop or software. Breaking this rule ends your membership.', 'AI-written text is not allowed.'))
async function sunday(w) {
  const { app, human, use } = w, ids = {}
  const owner = await app.owner(); ids.maren = owner.id
  await human('owner', 'their own name', 'team.manage', 'update', { person_id: owner.id, display_name: 'Maren Oduya', connection: 'founder' })
  // The owner's one-off set-up: company policy, apps, sign-ins at the networks and the agent's credential.
  const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', spend: { none: true }, rules: [
    { id: 'x-spend', class: 'money', counterparty: 'x', do: 'autonomous', max: { amount: 0.25, currency: 'USD' }, max_per_day: { amount: 1, currency: 'USD' } },
    { id: 'owner-decides', class: 'security', do: 'approval', approver: ['person:' + owner.id], wait: 'PT12H' },
    { id: 'owner-removes', class: 'destructive', do: 'approval', approver: ['person:' + owner.id], wait: 'PT12H' },
    { id: 'sends', class: 'external', do: 'autonomous' },
    { id: 'rest', class: '*', do: 'autonomous' }] }
  const put = await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT'); if (put.status !== 200) throw new Error(JSON.stringify(put.body))
  for (const network of ['x', 'linkedin']) await human('owner', 'the company\'s developer app keys', 'setup.apps', 'set', { network, client_id: 'kilnbook-' + network, client_secret: randomBytes(16).toString('hex') })
  const mail = 'tobias@kilnbook.example'
  const tobias = await human('owner', 'inviting a colleague is access', 'team.manage', 'invite', { email: mail, display_name: 'Tobias Lindqvist', role: 'contributor', connection: 'employee' })
  ids.tobias = tobias.id ?? tobias.person?.id
  if (await app.signIn('tobias', mail) !== 303) throw new Error('tobias sign-in')
  const b = await human('owner', 'signing in at Bluesky', 'accounts.connect', 'start', { network: 'bluesky', owner: 'company', handle: 'kilnbook.example' })
  ids.bsky = (await human('owner', 'signing in at Bluesky', 'accounts.connect', 'complete', { connection_id: b.connection_id, app_password: APP_PASSWORD })).account.id
  const x = await human('owner', 'consent at X', 'accounts.connect', 'start', { network: 'x', owner: 'company' })
  ids.x = (await human('owner', 'consent at X', 'accounts.connect', 'complete', { connection_id: x.connection_id, code: randomUUID() })).account.id
  await human('owner', 'the Automated label is set in X\'s own settings', 'accounts.connect', 'record_label', { account_id: ids.x, automated_label: true, operator_bio: 'Pottery studio software. Automated account, operated by @marenoduya' })
  // LinkedIn members' tokens last 60 days; this one was connected 57 days earlier, so it has under three left.
  LI.ttl = 2.75 * 86400
  const l = await human('owner', 'consent at LinkedIn', 'accounts.connect', 'start', { network: 'linkedin', owner: 'me' })
  ids.li = (await human('owner', 'consent at LinkedIn', 'accounts.connect', 'complete', { connection_id: l.connection_id, code: randomUUID() })).account.id
  LI.ttl = 60 * 86400
  const credential = await app.json('owner', '/app/api/agent-credentials', { name: 'Kilnbook marketer' })
  use(credential.body.token)
  w.token = credential.body.token
  return ids
}

const rss = (title, link, items) => ({ type: 'application/rss+xml', body: `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>${title}</title><link>${link}</link><description>${title}</description>${items.map(i => `<item><title>${i.title}</title><link>${i.link}</link><guid>${i.link}</guid><pubDate>${new Date(i.at).toUTCString()}</pubDate><dc:creator>${i.by}</dc:creator><description><![CDATA[${i.text}]]></description></item>`).join('')}</channel></rss>` })
async function weekend(w, ids) { // what the world said before Monday
  clock.set('2027-01-11T06:10:00Z')
  ids.tamsin = await bskyPerson('tamsinreyes.example', 'How do other pottery studios track which member\'s pots are in which kiln load? Our whiteboard kiln schedule got wiped and we lost a whole bisque load.')
  await bskyPerson('gluttonforglaze.example', 'New kiln schedule for my cone 6 crystalline glazes, holding 4 hours at 1100C. Wish me luck.')
  pages.set('https://forum.claytalk.example/latest.rss', rss('ClayTalk', 'https://forum.claytalk.example/', [
    { title: 'Kiln booking for a 40 member studio?', link: 'https://forum.claytalk.example/t/kiln-booking-for-a-40-member-studio/881', at: '2027-01-10T15:20:00Z', by: 'wheelhouse_jo', text: 'We run two kilns and a paper sign-up sheet. How do you handle kiln booking when people do not turn up for their firing?' },
    { title: 'Vendor thread, January', link: 'https://forum.claytalk.example/t/vendor-thread/12', at: '2027-01-02T09:00:00Z', by: 'moderator', text: 'Vendors: one post a month, here only.' }]))
  pages.set('https://potters-exchange.example/feed.xml', rss('Potters Exchange', 'https://potters-exchange.example/', [
    { title: 'Kiln schedule disasters', link: 'https://potters-exchange.example/threads/kiln-schedule-disasters', at: '2027-01-10T19:45:00Z', by: 'saltglaze_sam', text: 'Tell me your worst kiln schedule mix-up. Ours: raw glazeware went into a bisque load.' }]))
  hn.push({ objectID: '46510001', title: 'Ask HN: How do shared workshops schedule expensive equipment?', author: 'makerspace_lee', points: 61, num_comments: 24, url: null, story_text: 'Our makerspace has a kiln, a laser and two lathes. Kiln booking is the worst. What do you use?', comment_text: null, story_id: null, story_title: null, story_url: null, created_at_i: Date.parse('2027-01-10T21:30:00Z') / 1000, _tags: ['story', 'ask_hn'] })
}

const say = (what, words = '') => console.log(`${clock.iso().slice(5, 16).replace('T', ' ')}  ${what}${words ? ': ' + words : ''}`)
const copies = () => X.created.filter(post => !post.reply).length
const nextOf = next => typeof next === 'string' ? next : `${next.tool} ${next.action}`
const why = answer => answer.refused ? `${answer.refused.code}, ${nextOf(JSON.parse(answer.words).next)}` : answer.approval ? 'waits for a person’s approval' : null
const VENDOR = 'https://forum.claytalk.example/t/vendor-thread/12'

async function monday(w, ids) {
  const { agent } = w
  clock.set('2027-01-11T08:30:00Z')
  const product = await agent('brand.manage', 'product_create', { name: 'Kilnbook', description: 'Kiln booking and firing records for shared pottery studios', audience: 'Owners and managers of shared pottery studios with members and one or more kilns', urls: ['https://kilnbook.example/'], words_avoid: ['revolutionary'], tone: 'plain and practical' })
  ids.product = product.id
  for (const [text, page] of [['Kilnbook shows whose pots are in each kiln load', 'features/loads'], ['Members book a kiln shelf from their phone', 'features/booking'],
    ['Kilnbook costs $39 a month for a studio', 'pricing'], ['A no-show releases the shelf two hours before the firing', 'features/no-shows'], ['Each kiln has its own calendar', 'features/kilns']]) {
    await agent('brand.manage', 'claim_create', { product_id: ids.product, kind: 'allowed', owner_id: ids.maren, text, proof: { url: 'https://kilnbook.example/' + page }, review_on: '2027-06-30' })
  }
  await agent('links.manage', 'set_rules', { own_domains: ['kilnbook.example'], mediums: { published: 'social', handoff: 'community' } })
  // Six venues, each with the rules its own page states.
  const open3 = { posting: 'api', ai_text: 'allowed', self_promotion: 'allowed', links: 'allowed' }
  for (const [key, url, name, page, rules] of [
    ['vBsky', 'https://bsky.app', 'Bluesky', RULES.bsky, open3], ['vX', 'https://x.com', 'X', RULES.x, open3], ['vLi', 'https://www.linkedin.com', 'LinkedIn', RULES.li, open3],
    ['vForum', 'https://forum.claytalk.example/', 'ClayTalk', RULES.forum, { posting: 'members_only', ai_text: 'allowed', self_promotion: { value: 'thread', thread_url: VENDOR }, links: 'allowed', gates: { value: { membership: true } } }],
    ['vHn', 'https://news.ycombinator.com', 'Hacker News', RULES.hn, { posting: 'members_only', ai_text: 'banned', self_promotion: 'ratio' }],
    ['vList', 'https://potters-exchange.example/', 'Potters Exchange', RULES.list, { posting: 'members_only', ai_text: 'banned', self_promotion: 'banned', links: 'banned' }]]) {
    ids[key] = (await agent('venues.manage', 'propose', { url, name, products: [{ product_id: ids.product }] })).id
    const read = await agent('venues.rules', 'check_page', { venue_id: ids[key], source_url: page })
    await agent('venues.rules', 'set', { venue_id: ids[key], rules: Object.fromEntries(Object.entries(rules).map(([rule, value]) =>
      [rule, { ...(typeof value === 'object' ? value : { value }), source_url: page, read_at: read.page?.read_at }])) })
  }
  await agent('venues.manage', 'update', { venue_id: ids.vForum, status: 'ready' })
  await agent('venues.members', 'add', { venue_id: ids.vForum, person_id: ids.tobias, handle: 'tobias_l', joined_on: '2025-03-02' })
  await agent('venues.members', 'add', { venue_id: ids.vHn, person_id: ids.maren, handle: 'marenoduya', joined_on: '2019-05-20', karma: 312 })
  await agent('venues.members', 'add', { venue_id: ids.vBsky, person_id: ids.maren, handle: 'marenoduya.example', joined_on: '2024-02-11' })

  // Conversations worth joining.
  const watch = await agent('watches.manage', 'create', { name: 'Kiln scheduling', product_ids: [ids.product], terms: { any: ['kiln schedule', 'kiln booking', 'kiln load', 'kiln log'] }, interval_minutes: 60,
    sources: [{ kind: 'bluesky' }, { kind: 'hn' }, { kind: 'rss', url: 'https://forum.claytalk.example/latest.rss' }, { kind: 'rss', url: 'https://potters-exchange.example/feed.xml' }] })
  const found = (await agent('findings.work', 'list', { watch_id: watch.id, view: 'compact' })).items
  for (const item of found) say('found', `${item.author} (${item.source}, ${item.relevance}) routes ${item.routes.join(', ')}`)
  const by = name => found.find(item => item.author.startsWith(name)), tamsin = by('tamsinreyes'), jo = by('wheelhouse_jo'), lee = by('makerspace_lee')

  // The best one is a question on Bluesky from someone who never engaged with the company: a person has to be able to answer it.
  const answer = 'I\'m a founder of Kilnbook. Photograph the shelf when it is loaded and write the initials on the kiln card, so a wiped board costs you nothing.'
  const hand = { venue_id: ids.vBsky, person_id: ids.maren, product_id: ids.product, due_at: '2027-01-12T17:00:00Z', lapse: 'expire' }
  if (tamsin.routes.includes('publish')) {
    const reply = await agent('drafts.write', 'create', { format: 'reply', account_id: ids.bsky, venue_id: ids.vBsky, product_id: ids.product, reply_to: { url: tamsin.thread_url }, text: answer })
    const tried = await agent('items.schedule', 'publish', { item_id: reply.id, account_id: ids.bsky })
    say('Bluesky question, published as its route says', `${tried.item?.state}: ${tried.item?.hold?.reason}`)
    say('Bluesky question, that item handed over', why(await agent('handoffs.prepare', 'prepare', { ...hand, item_id: reply.id })) ?? 'accepted')
  }
  const asked = await agent('handoffs.prepare', 'prepare', { ...hand, format: 'reply', thread_url: tamsin.thread_url, text: answer })
  say('Bluesky question, handed to Maren', why(asked) ?? `${asked.state}, ${asked.delivery.reason}`); ids.asked = asked.id ?? null

  await agent('findings.work', 'mark', { finding_id: by('gluttonforglaze').id, useful: false })
  const closed = await agent('handoffs.prepare', 'prepare', { ...hand, venue_id: ids.vList, thread_url: by('saltglaze_sam').thread_url, text: answer })
  say('Potters Exchange, no promotion of any kind', why(closed)); assert.equal(closed.refused.code, 'route_closed')
  await agent('findings.work', 'dismiss', { finding_id: by('saltglaze_sam').id })
  const brief = await agent('handoffs.prepare', 'prepare', { ...hand, venue_id: ids.vHn, thread_url: lee.thread_url })
  say('Hacker News brief for Maren', `${brief.state}, ${brief.hold?.reason}`)
  ids.vendor = (await agent('handoffs.prepare', 'prepare', { ...hand, venue_id: ids.vForum, person_id: ids.tobias, due_at: '2027-01-13T17:00:00Z', campaign: 'whose-pots', thread_url: VENDOR,
    text: 'I work at Kilnbook. Members book a kiln shelf from their phone, and a no-show releases the shelf two hours before the firing.' })).id

  // An answer outside the vendor thread names no product, and a second agent with its own credential judges it.
  const plain = await agent('drafts.write', 'create', { format: 'reply', venue_id: ids.vForum, person_id: ids.tobias, product_id: ids.product, reply_to: { url: jo.thread_url },
    text: 'Release the shelf two hours before the firing if nobody has turned up, and say so on the sign-up sheet. People start cancelling once they see the rule used.' })
  w.use((await w.app.json('owner', '/app/api/agent-credentials', { name: 'Kilnbook reviewer' })).body.token)
  const { review } = await agent('drafts.check', 'answer_review', { item_id: plain.id })
  const decided = await agent('drafts.check', 'decide_answer', { item_id: plain.id, revision: review.context.revision, fingerprint: review.fingerprint, decision: 'noncommercial', reason: 'Gives a no-show rule a studio can use with a paper sheet. Names no product.' })
  w.use(w.token)
  ids.plain = (await agent('handoffs.prepare', 'prepare', { ...hand, venue_id: ids.vForum, person_id: ids.tobias, item_id: plain.id, answer_review_id: decided.answer_review_id })).id

  ids.p1 = await countable(w, ids, 'Bluesky, whose pots', '2027-01-11T14:00:00Z', { account_id: ids.bsky, venue_id: ids.vBsky, campaign: 'whose-pots', text: 'Studio managers: which member\'s pots are in tonight\'s bisque? Kilnbook shows whose pots are in each kiln load. https://kilnbook.example/features/loads' })
  ids.p2 = await countable(w, ids, 'X, no-shows', '2027-01-12T15:00:00Z', { account_id: ids.x, venue_id: ids.vX, campaign: 'whose-pots', text: 'Paper sign-up sheets do not chase no-shows. In Kilnbook, a no-show releases the shelf two hours before the firing. https://kilnbook.example/features/no-shows' })
  ids.p3 = await countable(w, ids, 'LinkedIn, price', '2027-01-14T09:00:00Z', { account_id: ids.li, venue_id: ids.vLi, campaign: 'studio-pricing', text: 'I am a founder of Kilnbook and ran a shared studio before I wrote software. Members book a kiln shelf from their phone, and it costs $39 a month for a studio. https://kilnbook.example/pricing' })
  ids.p4 = await countable(w, ids, 'Bluesky, price', '2027-01-14T14:00:00Z', { account_id: ids.bsky, venue_id: ids.vBsky, campaign: 'studio-pricing', text: 'One price for a whole studio: Kilnbook costs $39 a month for a studio, however many members book. https://kilnbook.example/pricing' })
  await w.tick('2027-01-11T14:05:00Z')
  ids.p1.network_id = (await state(w, ids.p1)).network_id
  clock.set('2027-01-11T17:00:00Z'); await w.click(ids.p1.short, 14); await w.click(ids.p1.short, 3, 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)')
}

/** Draft, check, make the link countable, save, check again, schedule. */
async function countable({ agent }, ids, name, at, args) {
  const draft = await agent('drafts.write', 'create', { format: 'post', product_id: ids.product, ...args })
  const { link_results } = await agent('drafts.check', 'run', { item_id: draft.id })
  const { destination, original } = link_results.shorten[0]
  const short = (await agent('links.manage', 'shorten', { destination })).short_url
  const saved = await agent('drafts.revise', 'save', { item_id: draft.id, expected_revision: draft.revision, text: args.text.replace(original, short) })
  assert.equal((await agent('drafts.check', 'run', { item_id: draft.id })).passed, true)
  const planned = await agent('items.schedule', 'schedule', { item_id: draft.id, account_id: args.account_id, at, expected_revision: saved.revision })
  say('scheduled', `${name}, ${at}: ${planned.item?.state ?? why(planned)}`)
  return { id: draft.id, name, short, utm: draft.utm_content, campaign: args.campaign }
}
async function state({ agent }, post) {
  const item = await agent('drafts.revise', 'get', { item_id: post.id })
  say(post.name, item.state + (item.hold ? `, ${item.hold.reason}` : '')); return item
}

async function tuesday(w, ids) {
  const { agent, human, tick } = w
  clock.set('2027-01-12T07:40:00Z')
  await bskyPerson('riverbendclay.example', 'Does it cope with two kilns on different cones? We fire cone 6 and cone 10 the same night.', ids.p1.network_id)
  if (ids.asked) { // Maren answers the studio from her own account and gives the link back.
    const words = (await human('owner', 'Bluesky keeps this reply for a person', 'handoffs.manage', 'queue')).items.find(item => item.id === ids.asked)
    const mine = await bskyPerson('marenoduya.example', words.draft_text, ids.tamsin.uri)
    const proof = await human('owner', 'the link to her own post', 'handoffs.check_link', 'record', { handoff_id: ids.asked, url: mine.url })
    say('Maren’s Bluesky answer', `${proof.state}, confirmed by ${proof.confirmation}`)
  }
  clock.set('2027-01-12T08:30:00Z')
  const entry = (await agent('ledger.search', 'search', { state: 'posted' })).items.find(row => row.network_id === ids.p1.network_id)
  await agent('inbox.read', 'poll', { account_id: ids.bsky, entry_id: entry.id })
  const item = (await agent('inbox.read', 'list', { account_id: ids.bsky })).items[0]
  const text = 'Yes. Each kiln has its own calendar, so a cone 6 and a cone 10 load can run the same night.'
  assert.equal((await agent('inbox.read', 'check', { inbox_item_id: item.id, account_id: ids.bsky, text })).passed, true)
  say('answered riverbendclay', (await agent('inbox.reply', 'reply', { inbox_item_id: item.id, account_id: ids.bsky, text })).outcome)
  clock.set('2027-01-12T12:10:00Z')
  say('Tobias’s ClayTalk answer', (await human('tobias', 'only a member may post at ClayTalk', 'handoffs.check_link', 'record', { handoff_id: ids.plain, url: 'https://forum.claytalk.example/t/kiln-booking-for-a-40-member-studio/881/4' })).state)
  // X takes the post and loses the answer. Nothing is sent again until X says what happened.
  X.mode = 'down'; await tick('2027-01-12T15:05:00Z')
  assert.equal((await state(w, ids.p2)).state, 'uncertain')
  say('publish it again', why(await agent('items.schedule', 'publish', { item_id: ids.p2.id, account_id: ids.x })))
  const resolve = decision => agent('items.schedule', 'resolve', { item_id: ids.p2.id, decision })
  say('settle it while X is down', why(await resolve('posted')))
  X.mode = 'ok'; clock.set('2027-01-12T16:00:00Z')
  let settled = await resolve('posted')
  say('settle it once X answers', why(settled) ?? settled.item.state)
  if (settled.refused) { settled = await resolve('retry'); say('send again', settled.outcome) }
  say('copies of the post on X', String(copies()))
  ids.p2.network_id = settled.item.network_id
}

async function wednesday(w, ids) {
  const { agent, human, tick } = w
  clock.set('2027-01-13T07:15:00Z')
  xPerson('kilnrage', 'Another parasite app for studios that already run on thin margins. You people have never touched clay. Pathetic.', ids.p2.network_id)
  xPerson('oakstreetpots', 'Does the no-show rule work if only a manager books for members?', ids.p2.network_id)
  await w.click(ids.p2.short, 5)
  clock.set('2027-01-13T08:30:00Z')
  ids.reads = (await agent('inbox.read', 'poll', { account_id: ids.x })).charge_usd
  const inbox = (await agent('inbox.read', 'list', { account_id: ids.x })).items, from = name => inbox.find(item => item.author === name).id
  await agent('inbox.triage', 'label', { inbox_item_id: from('kilnrage'), labels: ['hostile', 'no answer'] })
  say('hostile reply', (await agent('inbox.triage', 'done', { inbox_item_id: from('kilnrage') })).state + ', not answered')
  say('answered oakstreetpots', (await agent('inbox.reply', 'reply', { inbox_item_id: from('oakstreetpots'), account_id: ids.x, text: 'Yes. In Kilnbook, a no-show releases the shelf two hours before the firing, whoever made the booking.' })).outcome)
  say('Tobias’s vendor post', (await human('tobias', 'only a member may post at ClayTalk', 'handoffs.check_link', 'record', { handoff_id: ids.vendor, url: VENDOR + '/41' })).state)
  // The LinkedIn sign-in lapses at 12:01.
  await tick('2027-01-13T12:05:00Z'); LI.lapsed = true
  clock.set('2027-01-13T14:30:00Z')
  const account = (await agent('accounts.connect', 'list')).items.find(item => item.id === ids.li)
  say('LinkedIn account', `${account.state}, access expires at ${account.access_expires_at}`)
  await state(w, ids.p3)
}

async function thursday(w, ids) {
  const { agent, human, tick } = w
  await tick('2027-01-14T09:05:00Z')
  assert.equal((await state(w, ids.p3)).hold.kind, 'reconnect')
  const link = await human('owner', 'signing in at LinkedIn is the member’s own', 'accounts.connect', 'reconnect', { account_id: ids.li })
  await human('owner', 'consent at LinkedIn', 'accounts.connect', 'complete', { connection_id: link.connection_id, code: randomUUID() })
  clock.set('2027-01-14T10:15:00Z')
  say('LinkedIn after Maren signed in', (await agent('items.schedule', 'publish', { item_id: ids.p3.id, account_id: ids.li })).outcome)
  await w.click(ids.p3.short, 9); await w.click(ids.p3.short, 1, 'LinkedInBot/1.0 (compatible; Mozilla/5.0; +http://www.linkedin.com)')
  await tick('2027-01-14T14:05:00Z'); await state(w, ids.p4)
}

async function friday(w, ids) {
  const { agent } = w
  Object.assign(X.posts.get(ids.p2.network_id), { metrics: { like_count: 3, reply_count: 2, retweet_count: 1, impression_count: 412, bookmark_count: 1, quote_count: 0 }, clicks: 6 })
  clock.set('2027-01-15T09:00:00Z')
  const { totals } = await agent('results.read', 'report', { period: 'week', date: '2027-01-15' })
  const ledger = (await agent('ledger.search', 'search', {})).items
  const entry = ledger.find(row => row.network_id === ids.p2.network_id)
  assert.equal(entry.charge_usd, 0.2, 'X’s charge for the post whose answer was lost')
  const { collect: { action, ...collect } } = await agent('engagement.read', 'history', { entry_id: entry.id, account_id: ids.x })
  const seen = await agent('engagement.read', action, collect); assert.ok(!seen.refused, seen.words)
  const linkedIn = await agent('engagement.read', 'history', { entry_id: ledger.find(row => row.network === 'linkedin').id, account_id: ids.li })
  const groups = []
  for (const campaign of ['whose-pots', 'studio-pricing']) groups.push(...(await agent('results.read', 'campaign', { campaign })).items)
  const posts = [ids.p1, ids.p2, ids.p3, ids.p4].map(post => ({ ...post, ...groups.find(group => group.utm_content === post.utm) })).sort((a, b) => b.clicks - a.clicks)
  const next = await countable(w, ids, 'Bluesky, no-shows', '2027-01-18T14:00:00Z', { account_id: ids.bsky, venue_id: ids.vBsky, campaign: 'whose-pots', text: 'A member books a shelf and never turns up. In Kilnbook, a no-show releases the shelf two hours before the firing. https://kilnbook.example/features/no-shows' })
  const usd = ledger.reduce((sum, row) => sum + Math.round((row.charge_usd ?? 0) * 1000), 0), reads = Math.round(ids.reads * 1000)
  const unknown = value => value ?? 'unknown'
  console.log(['', 'To Maren, Friday 15 January 2027', '',
    `This week: ${totals.posts} posts and ${totals.replies} replies from the accounts, and ${totals.hand_offs} written by you or Tobias by hand.`, '',
    'Clicks on each post’s own link (link previews left out):',
    ...posts.map(post => `  ${String(unknown(post.clicks)).padStart(3)}  ${post.name} (${post.campaign})${post.preview_hits ? `, plus ${post.preview_hits} link preview${post.preview_hits === 1 ? '' : 's'}` : ''}`),
    `The ClayTalk posts${ids.asked ? ' and your Bluesky answer' : ''} carried no link, so their clicks are unknown. Visits and signups are unknown: no analytics are connected.`,
    `LinkedIn’s own counts are unknown: ${linkedIn.blocked_by}.`, '',
    `X charged $${(usd / 1000).toFixed(3)} for posts and $${(reads / 1000).toFixed(3)} to read replies, plus one $0.005 read for its post counts. Look-ups after the lost answer cost fractions of a cent that no report totals.`,
    `The X post’s answer was lost on Tuesday; ${copies() === 1 ? 'X’s timeline showed it had gone out once' : `there are now ${copies()} copies of it on X`}. Thursday’s LinkedIn post went out 75 minutes late because your sign-in had lapsed.`,
    'kilnrage was rude on X and got no answer.', '',
    `Next week: keep the "${posts[0].campaign}" subject (${posts[0].name} did best). ${next.name} is scheduled for Monday 18 January 14:00 UTC. Drop the price post on Bluesky, and keep price for LinkedIn.`].join('\n'))
  assert.equal(copies(), 1, 'the X post went out once')
  assert.deepEqual(posts.map(post => post.clicks), [14, 9, 5, 0])
  assert.deepEqual([totals.posts, totals.replies, totals.hand_offs], [4, 2, ids.asked ? 3 : 2])
}

const w = await open()
try {
  const ids = await sunday(w)
  await weekend(w, ids)
  for (const day of [monday, tuesday, wednesday, thursday, friday]) await day(w, ids)
} finally { if (process.env.TRACE) saveTrace(process.env.TRACE); await w.app.stop() }
