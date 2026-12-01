import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { stump } from './instance.mjs'
import { watchEdge } from './watch-edge.mjs'

const TOOL = 'stump.ideas.manage'
const policy = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } }
const image = { name: 'screen.png', type: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }
const ok = async request => {
  const { status, body } = await request
  assert.equal(status, 200, JSON.stringify(body))
  return body.result
}

const watches = watchEdge({})
const syntheticAccounts = new Map()
async function edge(request) {
  const url = new URL(request.url)
  if (url.origin !== 'https://api.x.com') return watches.edge(request)
  if (url.pathname === '/2/oauth2/token') {
    const code = new URLSearchParams(await request.text()).get('code')
    const access = randomUUID()
    syntheticAccounts.set(access, code)
    return Response.json({ token_type: 'bearer', expires_in: 7200, access_token: access, refresh_token: randomUUID(), scope: 'tweet.read tweet.write users.read offline.access media.write' })
  }
  if (url.pathname === '/2/users/me') {
    const account = syntheticAccounts.get(request.headers.get('authorization')?.slice(7))
    if (account) return Response.json({ data: { id: account, username: `synthetic_${account}`, name: `Synthetic account ${account}` } })
  }
  return null
}

let app, owner
before(async () => {
  app = await stump({ edge })
  owner = await app.owner()
})
after(() => app?.stop())

const ideas = (action, args = {}) => ok(app.action('owner', TOOL, { action, ...args }))
const product = name => ok(app.action('owner', 'stump.brand.manage', { action: 'product_create', name }))
async function teammate(who, role) {
  const email = app.email(role)
  const member = await ok(app.action('owner', 'stump.team.manage', { action: 'invite', email, display_name: who, role, connection: 'employee' }))
  assert.equal(await app.signIn(who, email), 303)
  return member
}
async function finding() {
  const watch = await ok(app.action('owner', 'stump.watches.manage', { action: 'create', name: 'Orbit CRM', terms: { all: ['orbit', 'crm'] }, sources: [{ kind: 'hn' }] }))
  const found = await ok(app.action('owner', 'stump.findings.work', { action: 'list', watch_id: watch.id }))
  const source = found.items.find(item => item.author === 'devfounder')
  assert.ok(source)
  const older = found.items.at(-1)
  assert.notEqual(older.id, found.items[0].id)
  const focused = await ok(app.action('owner', 'stump.findings.work', {
    action: 'list', watch_id: watch.id, limit: 1, finding_id: older.id,
  }))
  assert.equal(focused.total, found.total)
  assert.deepEqual(focused.items.map(item => item.id), [found.items[0].id, older.id])
  return source
}

test('an idea saved from Listening retains its source and metadata, filters exactly, and always returns the same Compose item', async () => {
  const source = await finding()
  const launchProduct = await product('Launch product')
  const otherProduct = await product('Other product')
  const editor = await teammate('Synthetic Ideas editor', 'editor')
  const notes = 'Start with a question about onboarding for a five-person team.'
  const link = 'https://docs.example.test/onboarding'
  const fields = { tags: ['ideas-launch'], product_id: launchProduct.id, campaign: 'Ideas launch', owner_id: owner.id }
  const saved = await ideas('create', { finding_id: source.id, notes, links: [link], ...fields })
  assert.deepEqual(saved.finding, { id: source.id, watch_id: source.watch_id, url: source.url })
  assert.equal(saved.title, source.title)
  assert.equal(saved.state, 'new')
  const read = await ideas('get', { idea_id: saved.id })
  assert.deepEqual(read, saved)
  const otherFields = [{ tags: ['ideas-other'] }, { product_id: otherProduct.id }, { campaign: 'Ideas other' }, { owner_id: editor.id }]
  for (const [index, different] of otherFields.entries()) {
    await ideas('create', { title: `Scratch idea ${index}`, ...fields, ...different })
  }

  await ideas('move', { idea_id: saved.id, state: 'shaping' })
  await ideas('move', { idea_id: saved.id, state: 'ready' })
  for (const filter of [{ tag: 'ideas-launch' }, { product_id: launchProduct.id }, { campaign: 'Ideas launch' }, { owner_id: owner.id }]) {
    const list = await ideas('list', filter)
    assert.equal(list.total, 4)
    assert.ok(list.items.some(idea => idea.id === saved.id))
  }
  const filters = { tag: 'ideas-launch', product_id: launchProduct.id, campaign: 'Ideas launch', owner_id: owner.id }
  assert.deepEqual((await ideas('list', { ...filters, state: 'ready' })).items.map(idea => idea.id), [saved.id])
  assert.deepEqual((await ideas('list', filters)).items.map(idea => idea.id), [saved.id])
  assert.equal((await ideas('list', { ...filters, state: 'new' })).total, 0)

  const attached = await ideas('attach', { idea_id: saved.id, file: image, alt: 'The onboarding screen' })
  assert.deepEqual(attached.media.map(({ name, alt }) => [name, alt]), [[image.name, 'The onboarding screen']])
  const [first, second] = await Promise.all([ideas('convert', { idea_id: saved.id }), ideas('convert', { idea_id: saved.id })])
  assert.equal(first.draft.kind, 'item')
  assert.deepEqual(second.draft, first.draft)
  assert.deepEqual((await ideas('convert', { idea_id: saved.id })).draft, first.draft)
  assert.deepEqual((await ideas('list', { ...filters, state: 'drafted' })).items.map(idea => idea.draft), [first.draft])

  const item = await ok(app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: first.draft.id }))
  assert.equal(item.text, notes)
  assert.deepEqual(item.sources.map(source => source.url), [source.url, link])
  assert.deepEqual(item.media.map(({ name, alt }) => [name, alt]), [[image.name, 'The onboarding screen']])
  assert.deepEqual([item.product_id, item.campaign], [launchProduct.id, 'Ideas launch'])
  const all = await ok(app.action('owner', 'stump.drafts.revise', { action: 'list', product_id: launchProduct.id, q: notes }))
  assert.deepEqual(all.items.map(item => item.id), [first.draft.id])
  const history = await ideas('history', { idea_id: saved.id })
  assert.deepEqual(history.items.map(entry => [entry.from_state, entry.to_state]), [[null, 'new'], ['new', 'shaping'], ['shaping', 'ready'], ['ready', 'drafted']])
})

test('MCP and the person door share the backlog, drop reasons, and draft rights', async () => {
  assert.equal((await app.json('owner', '/agents/api/policy', { document: policy }, 'PUT')).status, 200)
  const agent = (await app.json('owner', '/app/api/agent-credentials', { name: 'Synthetic Ideas agent' })).body
  const mcp = async (action, args) => {
    const reply = await app.mcp(agent.token, TOOL, { action, ...args })
    assert.equal(reply.error, null, JSON.stringify(reply.error))
    return reply.result.structuredContent
  }
  const idea = await mcp('create', { title: 'A scratch idea from MCP', tags: ['mcp'] })
  assert.equal(idea.owner_id, owner.id)
  const edited = await mcp('edit', { idea_id: idea.id, notes: 'An updated plan.', expected_revision: idea.revision })
  const stale = await app.action('owner', TOOL, { action: 'edit', idea_id: idea.id, notes: 'An outdated plan.', expected_revision: idea.revision })
  assert.equal(stale.body.code, 'revision_conflict')
  assert.equal(stale.body.current_revision, edited.revision)
  const staleMove = await app.mcp(agent.token, TOOL, { action: 'move', idea_id: idea.id, state: 'ready', expected_revision: idea.revision })
  assert.equal(staleMove.error?.code, 'revision_conflict')
  assert.equal((await ideas('get', { idea_id: idea.id })).notes, edited.notes)
  const drop = await mcp('move', { idea_id: idea.id, state: 'dropped', reason: 'The event was cancelled.' })
  assert.equal(drop.drop_reason, 'The event was cancelled.')
  assert.equal((await ideas('list', { state: 'dropped', tag: 'mcp' })).items[0].id, idea.id)
  assert.equal((await ideas('list', { active_only: true, tag: 'mcp' })).total, 0)
  assert.equal((await app.action('owner', TOOL, { action: 'convert', idea_id: idea.id })).body.code, 'invalid_state')
  assert.equal((await ideas('history', { idea_id: idea.id })).items.at(-1).reason, drop.drop_reason)

  const contributor = await teammate('Synthetic Ideas contributor', 'contributor')
  const own = await ok(app.action(contributor.display_name, TOOL, { action: 'create', title: 'My idea' }))
  assert.equal(own.owner_id, contributor.id)
  assert.equal((await app.action(contributor.display_name, TOOL, { action: 'edit', idea_id: idea.id, title: 'No' })).body.code, 'forbidden')
  const viewer = await teammate('Synthetic Ideas viewer', 'viewer')
  assert.equal((await app.action(viewer.display_name, TOOL, { action: 'create', title: 'No' })).body.code, 'forbidden')
  assert.equal((await app.action('signed-out', TOOL, { action: 'list' })).status, 401)
})

test('a master and each account variant keep the idea’s notes, links and images', async () => {
  await ok(app.action('owner', 'stump.setup.apps', { action: 'set', network: 'x', client_id: 'synthetic-client', client_secret: randomUUID() }))
  const ids = []
  for (const code of ['1500000000000000001', '1500000000000000002']) {
    const start = await ok(app.action('owner', 'stump.accounts.connect', { action: 'start', network: 'x', owner: 'company' }))
    const state = new URL(start.consent_url).searchParams.get('state')
    const account = await ok(app.action('owner', 'stump.accounts.connect', { action: 'complete', state, code }))
    ids.push(account.account.id)
  }
  const notes = 'A short introduction to the workshop.', link = 'https://example.test/workshop'
  const idea = await ideas('create', { title: 'Workshop introduction', notes, links: [link], campaign: 'Workshop launch' })
  await ideas('attach', { idea_id: idea.id, file: image })
  const converted = await ideas('convert', { idea_id: idea.id, account_ids: ids })
  assert.equal(converted.draft.kind, 'master')
  assert.deepEqual((await ideas('convert', { idea_id: idea.id })).draft, converted.draft)
  const preview = await ok(app.action('owner', 'stump.drafts.preview', { action: 'master', master_id: converted.draft.id }))
  assert.equal(preview.master.text, notes)
  assert.deepEqual(preview.master.sources, [{ url: link }])
  assert.equal(preview.total, 2)
  assert.deepEqual(preview.items.map(item => item.account_id).sort(), ids.sort())
  for (const row of preview.items) {
    const item = await ok(app.action('owner', 'stump.drafts.revise', { action: 'get', item_id: row.item_id }))
    assert.deepEqual([item.text, item.sources, item.campaign], [notes, [{ url: link }], 'Workshop launch'])
    assert.equal(row.media[0].name, image.name)
    assert.ok(item.flags.some(flag => flag.code === 'alt_text_missing' && flag.media_id === item.media[0].id))
  }
})
