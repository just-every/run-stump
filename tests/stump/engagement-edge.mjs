import assert from 'node:assert/strict'

const xUser = { id: '1500000000000000099', username: 'synthetic_team', name: 'Synthetic Team' }
const member = { sub: 'synthetic-member', name: 'Synthetic Member' }
export const xScope = 'tweet.read users.read tweet.write offline.access media.write'
export const basic = 'openid,profile,w_member_social'
export const analytics = basic + ',r_member_postAnalytics'
export const tool = 'stump.engagement.read'
export const scope = 'stump:engagement'

// Only the two network edges live here. Accounts, receipts, claims and policy
// all come from the signed-in and MCP doors of the built Worker.
export function providers() {
  const access = new Map(), posts = new Map(), spent = new Set()
  const state = { x: xScope, linkedin: basic, kind: 'share', reads: [], unexpected: [], mode: 'partial', ttl: 7200 }
  const issued = network => {
    const access_token = crypto.randomUUID()
    access.set(network, access_token)
    return Response.json({ token_type: 'Bearer', access_token, expires_in: state.ttl, scope: state[network],
      ...(network === 'x' ? { refresh_token: crypto.randomUUID() } : {}) })
  }
  const error = (status, headers) => Response.json({ status, message: 'discard-this-provider-detail' }, { status, headers })
  state.edge = async request => {
    const url = new URL(request.url), path = url.pathname, get = request.method === 'GET'
    if (url.href === 'https://www.linkedin.com/oauth/v2/accessToken' && !get) return issued('linkedin')
    if (url.href === 'https://api.x.com/2/oauth2/token' && !get) {
      const refresh = new URLSearchParams(await request.text()).get('refresh_token')
      if (refresh) {
        // X's refresh token works once.
        if (spent.has(refresh)) return error(400)
        spent.add(refresh)
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return issued('x')
    }
    if (url.href === 'https://api.x.com/2/oauth2/revoke' && !get) return Response.json({ revoked: true })
    const network = url.origin === 'https://api.x.com' ? 'x' : url.origin === 'https://api.linkedin.com' ? 'linkedin' : null
    if (!network || request.headers.get('authorization') !== 'Bearer ' + access.get(network)) {
      state.unexpected.push(path)
      return error(401)
    }
    if (path === '/2/users/me' && get) return Response.json({ data: xUser })
    if (path === '/v2/userinfo' && get) return Response.json(member)
    const id = String(1800000000000000000n + BigInt(posts.size))
    if (path === '/2/tweets' && !get) {
      const { text } = await request.json()
      posts.set(id, { id, author_id: xUser.id, text, edit_history_post_ids: [id] })
      return Response.json({ data: { id, text } }, { status: 201 })
    }
    if (path === '/rest/posts' && !get) {
      const urn = 'urn:li:' + state.kind + ':' + id
      posts.set(urn, await request.json())
      return new Response(null, { status: 201, headers: { 'x-restli-id': urn } })
    }
    // Share on LinkedIn alone gives no Posts GET permission.
    if (path.startsWith('/rest/posts/') && get) return error(403)
    const post = posts.get(path.split('/').at(-1))
    if (get && post && path.startsWith('/2/tweets/')) {
      if (!url.searchParams.has('tweet.fields')) return Response.json({ data: post, includes: { users: [xUser] } })
      state.reads.push(url.href)
      await state.onX?.()
      if (state.mode === 'limited') return error(429, { 'x-rate-limit-reset': String(Math.ceil(Date.now() / 1000) + 60) })
      if (state.mode === 'expired') return error(401)
      if (state.mode === 'full') return Response.json({ data: { ...post, public_metrics: {
        like_count: 11, reply_count: 3, repost_count: 4, impression_count: 501, bookmark_count: 8, quote_count: 1 },
        non_public_metrics: { url_link_clicks: 10, engagements: 49 } } })
      if (state.mode === 'lost') return new Response('{"data":', { status: 200 })
      if (state.mode === 'wrong') return Response.json({ data: { ...post, author_id: '998', public_metrics: { like_count: 999 } } })
      return Response.json({ data: { ...post, public_metrics: { like_count: 0, reply_count: 2, retweet_count: 3, impression_count: 302,
        bookmark_count: -1, quote_count: '4' }, non_public_metrics: { url_link_clicks: 7 } } })
    }
    if (get && path === '/rest/memberCreatorPostAnalytics') {
      const metricType = url.searchParams.get('queryType')
      state.reads.push([url.href, request.headers.get('linkedin-version'), request.headers.get('x-restli-protocol-version')])
      await state.onRead?.()
      if (state.mode === 'denied') return error(403)
      if (state.mode === 'limited' && metricType === 'REACTION') return error(429, { 'retry-after': '120' })
      const [, kind, urn] = /^\((share|ugc):(.*)\)$/.exec(url.searchParams.get('entity')) ?? []
      if (!posts.has(urn)) return error(404)
      const targetEntity = { [kind]: urn }
      const element = { metricType, targetEntity, count: metricType === 'REACTION' ? 0 : 38 }
      const elements = state.mode === 'wrong' ? [element, { ...element, targetEntity: { share: 'urn:li:share:42' } }]
        : metricType === 'COMMENT' && state.mode !== 'full' ? [] : [element]
      return Response.json({ elements, paging: { start: 0, count: 10, links: [] } })
    }
    state.unexpected.push(path)
    return error(404)
  }
  return state
}

export async function person(app, name, args) {
  const { status, body } = await app.action('owner', name, args)
  assert.equal(status, 200, name + ' ' + body.code)
  return body.result
}

export async function connect(app, network) {
  const name = 'stump.accounts.connect'
  const start = await person(app, name, { action: 'start', network, owner: network === 'x' ? 'company' : 'me' })
  const requested = new URL(start.consent_url).searchParams.get('scope').split(' ').sort()
  assert.deepEqual(requested, (network === 'x' ? xScope.split(' ') : basic.split(',')).sort())
  return (await person(app, name, { action: 'complete', connection_id: start.connection_id, code: crypto.randomUUID() })).account.id
}

export async function published(app, network, words) {
  await person(app, 'stump.setup.apps', { action: 'set', network, client_id: crypto.randomUUID(), client_secret: crypto.randomUUID() })
  const account_id = await connect(app, network)
  const text = words ?? (network === 'x' ? 'The calendar now shows local times.' : 'See your booking history on the dashboard.')
  const draft = await person(app, 'stump.drafts.write', { action: 'create', format: 'post', person_id: (await app.owner()).id, account_id, network, text })
  const sent = await person(app, 'stump.items.schedule', { action: 'publish', item_id: draft.id, account_id })
  assert.equal(sent.item.state, 'posted')
  const { items } = await person(app, 'stump.ledger.search', { action: 'search', account_id, state: 'posted' })
  assert.equal(items[0].confirmation, 'network')
  return { action: 'history', entry_id: items[0].id, account_id }
}
