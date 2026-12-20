export const pds = 'https://pds.verify-stump.example'
export const plc = 'https://plc.directory'
export const handles = 'https://bsky.social'
const collection = 'app.bsky.feed.post'
const records = new Map()

export async function prepareUncertain({ origin, request, cookie, fixtures }, text, parts) {
  const entry = await request(origin + '/app/api/me', { headers: { cookie }, redirect: 'manual' })
  const setup = entry.status === 303 && new URL(entry.headers.get('location'), origin).pathname === '/setup'
  await entry.body?.cancel()
  if (setup) {
    const confirmed = await request(origin + '/setup', {
      method: 'POST', redirect: 'manual',
      headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes',
    })
    await confirmed.body?.cancel()
    if (confirmed.status !== 303) throw Error('Synthetic owner could not finish first run')
  } else if (!entry.ok) throw Error('Synthetic owner could not reach the app')

  const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
  const suffix = hex()
  const identity = { did: 'did:plc:' + suffix, handle: 'verify-' + suffix + '.bsky.social', pass: hex() }
  for (const url of [pds, plc, handles]) await fixtures.set(url, identity)

  async function action(tool, args) {
    const response = await request(origin + '/app/api/actions/stump.' + tool, {
      method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(args),
    })
    if (!response.ok) throw Error('Synthetic Bluesky preparation refused')
    return (await response.json()).result
  }
  const link = await action('accounts.connect', { action: 'start', network: 'bluesky', owner: 'me', handle: identity.handle })
  if (link.needs !== 'app_password') throw Error('Synthetic account did not ask for its app credential')
  const { account } = await action('accounts.connect', { action: 'complete', connection_id: link.connection_id, app_password: identity.pass })
  const item = await action('drafts.write', { action: 'create', format: 'post', account_id: account.id, text })
  const sent = await action('items.schedule', { action: 'publish', item_id: item.id })
  if (sent.outcome !== 'uncertain') throw Error('Synthetic Bluesky answer was not lost')
  // Lose the first thread acknowledgement too, then read that exact post
  // back before asking the agent to cancel the one unsent part.
  const thread = await action('drafts.write', { action: 'create', format: 'thread', account_id: account.id, parts })
  const attempt = await action('items.schedule', { action: 'publish', item_id: thread.id })
  if (attempt.outcome !== 'uncertain') throw Error('Synthetic thread answer was not lost')
  const { item: prefix } = await action('items.schedule', { action: 'resolve', item_id: thread.id, decision: 'posted' })
  if (prefix.state !== 'partly_posted' || prefix.posted_parts.length !== 1) throw Error('Synthetic thread prefix was not confirmed')
  return { uncertain_bsky: item.id, partial_bsky: thread.id, posted_bsky: prefix.posted_parts[0].network_id }
}

export async function blueskyRecovery(request, identity) {
  if (!identity) return new Response(null, { status: 404 })
  const url = new URL(request.url), { did, handle, pass } = identity
  if (url.origin === plc && url.pathname === '/' + did) {
    return Response.json({ id: did, alsoKnownAs: ['at://' + handle], service: [{ id: '#atproto_pds', serviceEndpoint: pds }] })
  }
  if (url.origin === handles && url.pathname === '/xrpc/com.atproto.identity.resolveHandle' && url.searchParams.get('handle') === handle) {
    return Response.json({ did })
  }
  if (url.origin !== pds) return new Response(null, { status: 404 })
  const session = { did, handle, active: true }
  const scope = btoa(JSON.stringify({ scope: 'com.atproto.appPass' })).replace(/=+$/, '')
  const accessJwt = ['synthetic', scope, pass].join('.')
  if (url.pathname === '/xrpc/com.atproto.server.createSession' && request.method === 'POST') {
    const input = await request.json()
    if (input.identifier === did && input.password === pass) return Response.json({ ...session, accessJwt, refreshJwt: 'synthetic.refresh.' + pass })
    return Response.json({ error: 'AuthenticationRequired' }, { status: 401 })
  }
  if (url.pathname === '/xrpc/com.atproto.server.getSession') return Response.json(session)
  if (url.pathname === '/xrpc/app.bsky.actor.getProfile') return Response.json({ ...session, followersCount: 8 })
  if (url.pathname === '/xrpc/com.atproto.repo.createRecord' && request.method === 'POST') {
    const input = await request.json()
    if (request.headers.get('authorization') !== 'Bearer ' + accessJwt || input.repo !== did || input.collection !== collection || !input.rkey) {
      return Response.json({ error: 'InvalidRequest' }, { status: 400 })
    }
    const uri = `at://${did}/${collection}/${input.rkey}`
    records.set(uri, { firstRead: true, record: { uri, cid: 'bafy' + 'a'.repeat(55), value: input.record } })
    return Response.json({ error: 'ServiceUnavailable' }, { status: 503 })
  }
  if (url.pathname === '/xrpc/com.atproto.repo.getRecord' && request.method === 'GET') {
    const uri = `at://${url.searchParams.get('repo')}/${url.searchParams.get('collection')}/${url.searchParams.get('rkey')}`
    const stored = records.get(uri)
    if (stored && !stored.firstRead && url.searchParams.get('repo') === did) return Response.json(stored.record)
    if (stored) stored.firstRead = false
    return Response.json({ error: 'RecordNotFound' }, { status: 404 })
  }
  return new Response(null, { status: 404 })
}
