import { randomBytes } from 'node:crypto'

const ORIGIN = 'https://social.harbor.example'
const json = (body, status = 200) => Response.json(body, { status })

// Mastodon answers a second consent of one member to the same app with the token it gave before (reuse_access_token in its doorkeeper.rb).
export function mastodon() {
  const tokens = new Map(), posts = [], server = { member: 'a', posts, works: member => tokens.has(member) }
  const profile = member => ({ id: member === 'a' ? '1' : '2', username: `shop_${member}`, acct: `shop_${member}`, display_name: `Shop ${member}`, url: `${ORIGIN}/@shop_${member}`, bot: false, followers_count: 4 })
  server.edge = async request => {
    const { origin, pathname } = new URL(request.url)
    if (origin !== ORIGIN) return null
    const form = async () => new URLSearchParams(await request.text())
    if (pathname === '/api/v1/apps') { const app = await form(); return json({ client_id: 'client', client_secret: randomBytes(12).toString('hex'), redirect_uri: app.get('redirect_uris'), scopes: app.get('scopes').split(' ') }) }
    if (pathname === '/oauth/token') { if (!tokens.has(server.member)) tokens.set(server.member, randomBytes(12).toString('hex')); return json({ access_token: tokens.get(server.member), token_type: 'Bearer', scope: 'read write', created_at: 1 }) }
    if (pathname === '/oauth/revoke') { const given = (await form()).get('token'); for (const [member, token] of tokens) if (token === given) tokens.delete(member); return json({}) }
    if (pathname === '/api/v2/instance') return json({ domain: 'social.harbor.example', version: '4.4.0', rules: [], configuration: { statuses: { max_characters: 500, max_media_attachments: 4, characters_reserved_per_url: 23 } } })
    const bearer = request.headers.get('authorization')?.slice(7), member = [...tokens].find(([, token]) => token === bearer)?.[0]
    if (!member) return json({ error: 'The access token was revoked' }, 401)
    if (pathname.endsWith('verify_credentials')) return json(profile(member))
    if (pathname === '/api/v1/statuses' && request.method === 'POST') {
      const sent = await form(), id = String(100 + posts.length)
      posts.push({ id, text: sent.get('status'), member })
      return json(status(posts.at(-1)))
    }
    const [, id, source] = /^\/api\/v1\/statuses\/(\d+)(\/source)?$/.exec(pathname) ?? [], post = posts.find(row => row.id === id)
    return post ? json(source ? { id, text: post.text, spoiler_text: '' } : status(post)) : json({ error: 'Record not found' }, 404)
  }
  const status = ({ id, text, member }) => ({ id, uri: `${ORIGIN}/s/${id}`, url: `${ORIGIN}/@shop_${member}/${id}`, created_at: new Date().toISOString(), visibility: 'public', spoiler_text: '', sensitive: false,
    content: `<p>${text}</p>`, account: profile(member), media_attachments: [], in_reply_to_id: null, favourites_count: 0, reblogs_count: 0, replies_count: 0 })
  return server
}
