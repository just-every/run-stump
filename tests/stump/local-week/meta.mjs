// Meta at the network edge, answering in the shapes its Graph API documents: one person who looks after two Pages, one of
// them with an Instagram professional account. Everything it was sent is kept, so a test can count what really went out.
import { createHmac, randomUUID } from 'node:crypto'

export const APP = { id: '700100200300400', secret: 'ab'.repeat(16) }
export const PERSON = '10220000000000001'
export const PAGE = { id: '104000000000001', name: 'Harbor Plumbing', username: 'harborplumbing' }
export const OTHER_PAGE = { id: '104000000000002', name: 'Harbor Rowing Club', username: 'harborrowing' }
export const INSTAGRAM = { id: '17841400000000001', username: 'harbor.plumbing', name: 'Harbor Plumbing' }

const GRAPH = 'https://graph.facebook.com/v27.0/'
const J = (body, status = 200, headers) => Response.json(body, { status, headers })
const error = (code, message, subcode, extra = {}, headers) => J({ error: { message, type: code === 190 ? 'OAuthException' : 'GraphMethodException', code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: 'synthetic', ...extra } }, 400, headers)
const gone = id => error(100, `Unsupported get request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`, 33)
const stamp = at => new Date(at).toISOString().replace(/\.\d{3}Z$/, '+0000')

/** `now()` is the week's clock and `picture(url)` fetches a picture's public address the way Meta's servers do. */
export function meta({ now, picture }) {
  const tokens = new Map(), posts = new Map(), photos = new Map(), media = new Map(), containers = new Map(), comments = new Map()
  const state = {
    tokens, posts, photos, media, containers, comments, revoked: 0,
    /** What the next publishing call of a kind does: 'lost' takes the post and loses the answer, 'dropped' loses both, 'busy' answers a rate limit. */
    next: {}, expired: false,
    /** While true neither account's own list can be read. */
    lists_down: false,
    /** While true the Page's own list does not show a post from the last few minutes yet. */
    lists_late: false,
    /** While true each page of the Page's list holds only its newest post and says that there are more. */
    more_posts: false,
    /** While true Instagram prepares no picture and answers with a server error. */
    down: false,
    /** While true every list of comments says that there is more of it. */
    more_comments: false,
    /** Comments this access may still list and no longer delete: Meta answers as if they were gone. */
    hidden: new Set(),
    granted: new Set(['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'pages_read_user_content', 'pages_manage_engagement', 'instagram_basic', 'instagram_content_publish', 'instagram_manage_comments', 'instagram_manage_contents']),
    /** Someone comments on a post, as they would in the network's own app. */
    comment(on, name, text) {
      const parent = posts.get(on) ?? media.get(on), id = posts.has(on) ? `${on.split('_')[1]}_${900 + comments.size}` : String(17900000000000000n + BigInt(comments.size))
      comments.set(id, { id, on, network: parent.network, text, at: now(), author: { id: `55${comments.size}0`, name } })
      return id
    },
    /** The request Meta posts for a person, signed with the app's secret. */
    signedRequest(person = PERSON, secret = APP.secret) {
      const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', issued_at: Math.floor(now() / 1000), user_id: person })).toString('base64url')
      return `${createHmac('sha256', secret).update(payload).digest('base64url')}.${payload}`
    },
  }
  const issue = who => { const token = `EAA${randomUUID().replaceAll('-', '')}`; tokens.set(token, who); return token }
  const take = kind => { const what = state.next[kind]; delete state.next[kind]; return what }
  const lost = () => new Response('', { status: 502 })
  const busy = () => error(4, 'Application request limit reached', undefined, { is_transient: true },
    { 'x-business-use-case-usage': JSON.stringify({ [PAGE.id]: [{ type: 'instagram', call_count: 100, total_cputime: 5, total_time: 5, estimated_time_to_regain_access: 30 }] }) })

  async function edge(request) {
    if (!request.url.startsWith(GRAPH)) return null
    const url = new URL(request.url), path = url.pathname.replace('/v27.0/', ''), method = request.method
    const form = method === 'GET' ? null : await request.formData()
    const param = name => (form ? form.get(name) : url.searchParams.get(name)) ?? undefined
    if (path === 'oauth/access_token') {
      if (param('client_id') !== APP.id || param('client_secret') !== APP.secret) return error(101, 'Error validating application.')
      return J({ access_token: issue('user'), token_type: 'bearer', ...(param('grant_type') ? { expires_in: 5183944 } : { expires_in: 3600 }) })
    }
    if (path === 'debug_token') {
      const who = tokens.get(param('input_token')), seconds = days => Math.floor(now() / 1000) + days * 86400
      return J({ data: { app_id: APP.id, type: who === 'user' ? 'USER' : 'PAGE', application: 'Harbor posts', is_valid: !!who, user_id: PERSON, expires_at: who === 'user' ? seconds(60) : 0, data_access_expires_at: seconds(90), scopes: [...state.granted] } })
    }
    // The app ends a person's whole grant with its own token.
    if (path === `${PERSON}/permissions` && method === 'DELETE' && param('access_token') === `${APP.id}|${APP.secret}`) { state.revoked++; tokens.clear(); return J({ success: true }) }
    const token = param('access_token'), who = tokens.get(token)
    if (!who) return error(190, 'Error validating access token: The session has been invalidated.', 460)
    if (param('appsecret_proof') !== createHmac('sha256', APP.secret).update(token).digest('hex')) return error(100, 'Invalid appsecret_proof provided in the API argument')
    if (path === 'me/permissions') return J({ data: [...state.granted].map(permission => ({ permission, status: 'granted' })) })
    if (path === 'me/accounts') {
      return J({ data: [{ ...PAGE, instagram: INSTAGRAM }, OTHER_PAGE].map(({ instagram, ...page }) => ({ ...page, access_token: issue(page.id), tasks: ['CREATE_CONTENT', 'MODERATE', 'MANAGE'], followers_count: 312,
        ...(instagram && param('fields').includes('instagram_business_account') ? { instagram_business_account: { ...instagram, followers_count: 540 } } : {}) })), paging: { cursors: { before: 'a', after: 'b' } } })
    }
    if (state.expired) return error(190, 'Error validating access token: Session has expired on Thursday, 14-Jan-27 08:00:00 PST.', 463)
    return who === PAGE.id ? asPage(path, method, param, form) : error(200, '(#200) Permissions error')
  }

  async function asPage(path, method, param) {
    const [id, edgeName] = path.split('/')
    if (id === PAGE.id && edgeName === 'photos' && method === 'POST') {
      const file = param('source'), photo = { id: String(3300 + photos.size), name: file.name, type: file.type, bytes: file.size, alt: param('alt_text_custom') ?? null }
      photos.set(photo.id, photo)
      return param('published') === 'false' ? J({ id: photo.id }) : publish({ text: param('caption') ?? '', photos: [photo] }, post => ({ id: photo.id, post_id: post.id }))
    }
    if (id === PAGE.id && edgeName === 'feed' && method === 'POST') {
      const attached = []
      for (let index = 0; param(`attached_media[${index}]`); index++) attached.push(photos.get(JSON.parse(param(`attached_media[${index}]`)).media_fbid))
      return publish({ text: param('message') ?? '', link: param('link') ?? null, photos: attached }, post => ({ id: post.id }))
    }
    if (state.lists_down && method === 'GET' && (edgeName === 'published_posts' || edgeName === 'media')) return lost()
    if (id === PAGE.id && edgeName === 'published_posts') return J({ data: [...posts.values()].filter(post => !post.deleted && !(state.lists_late && post.at > now() - 240_000)).reverse().slice(0, state.more_posts ? 1 : undefined).map(postAnswer), paging: { cursors: { before: 'a', after: 'b' }, ...(state.more_posts ? { next: `${GRAPH}${path}` } : {}) } })
    if (id === INSTAGRAM.id && edgeName === 'content_publishing_limit') return J({ data: [{ quota_usage: media.size, config: { quota_total: 100, quota_duration: 86400 } }] })
    if (id === INSTAGRAM.id && edgeName === 'media' && method === 'POST') return container(param)
    if (id === INSTAGRAM.id && edgeName === 'media') return J({ data: [...media.values()].filter(post => !post.deleted).reverse().map(mediaAnswer), paging: { cursors: { before: 'a', after: 'b' } } })
    if (id === INSTAGRAM.id && edgeName === 'media_publish') {
      const made = containers.get(param('creation_id')), post = { ...made, id: String(18000000000000000n + BigInt(media.size)), network: 'instagram', at: now() }
      if (made.published) return error(-1, 'The media has already been published')
      made.published = true
      media.set(post.id, post)
      return take('instagram') === 'lost' ? lost() : J({ id: post.id })
    }
    if (containers.has(id)) return J({ id, status_code: containers.get(id).published ? 'PUBLISHED' : 'FINISHED', status: 'Finished: Media has been uploaded and it is ready to be published.' })
    if ((edgeName === 'comments' || edgeName === 'replies') && method === 'POST') return answer(id, param('message'))
    const post = posts.get(id) ?? media.get(id)
    if (post?.deleted && edgeName) return gone(id)
    if (edgeName === 'comments' || edgeName === 'replies') {
      return J({ data: [...comments.values()].filter(row => row.on === id).map(row => commentAnswer(row)), paging: { cursors: { before: 'a', after: 'b' }, ...(state.more_comments ? { next: `${GRAPH}${path}` } : {}) } })
    }
    if (comments.has(id)) {
      if (method === 'DELETE' && state.hidden.has(id)) return gone(id)
      if (method === 'DELETE') { comments.delete(id); return J({ success: true }) }
      // A comment has fields of its own; one of a post's fields refuses the whole read.
      const fields = param('fields') ?? '', wrong = /\b(reactions|shares|comments_count)\b/.exec(fields)?.[1]
      if (wrong) return error(100, `(#100) Tried accessing nonexisting field (${wrong}) on node type (Comment)`)
      return J({ ...commentAnswer(comments.get(id)), ...(fields.includes('like_count') ? { like_count: 2 } : {}), ...(fields.includes('comment_count') ? { comment_count: [...comments.values()].filter(row => row.on === id).length } : {}) })
    }
    if (!post || post.deleted) return id === PAGE.id || id === INSTAGRAM.id ? J({ id }) : gone(id)
    if (method === 'DELETE' && post.network === 'instagram' && !state.granted.has('instagram_manage_contents')) return error(10, '(#10) Application does not have permission for this action')
    if (method === 'DELETE') { post.deleted = true; return J({ success: true }) }
    const own = [...comments.values()].filter(row => row.on === id).length
    if (param('fields')?.includes('like_count')) return J({ id, like_count: 23, comments_count: own })
    if (param('fields')?.includes('reactions')) return J({ id, reactions: { data: [], summary: { total_count: 11 } }, comments: { data: [], summary: { total_count: own } }, ...(post.shares ? { shares: { count: post.shares } } : {}) })
    return J(post.network === 'instagram' ? mediaAnswer(post) : postAnswer(post))
  }

  function publish(content, answered) {
    const what = take('facebook')
    if (what === 'busy') return busy()
    if (what === 'dropped') return lost()
    const post = { ...content, id: `${PAGE.id}_${122000 + posts.size}`, network: 'facebook', at: now() }
    posts.set(post.id, post)
    return what === 'lost' ? lost() : J(answered(post))
  }
  async function container(param) {
    if (state.down) return lost()
    if (take('container') === 'busy') return busy()
    const id = String(17880000000000000n + BigInt(containers.size)), children = param('children')?.split(',')
    if (children) { containers.set(id, { caption: param('caption'), pictures: children.flatMap(child => containers.get(child).pictures) }); return J({ id }) }
    const fetched = await picture(param('image_url')), bytes = new Uint8Array(await fetched.arrayBuffer())
    if (fetched.status !== 200 || fetched.headers.get('content-type') !== 'image/jpeg') return error(9004, 'Only photo or video can be accepted as media type.', 2207052, { error_user_title: 'Media download has failed', error_user_msg: 'The media could not be fetched from this URI.' })
    containers.set(id, { caption: param('caption') ?? null, pictures: [{ url: param('image_url'), bytes: bytes.length, alt: param('alt_text') ?? null }] })
    return J({ id })
  }
  function answer(to, text) {
    if (take('answer') === 'busy') return busy()
    const parent = comments.get(to), facebook = parent.network === 'facebook'
    // Instagram keeps an answer to an answer under the thread's first comment.
    const on = !facebook && comments.has(parent.on) ? parent.on : to
    const id = facebook ? `${on.split('_')[0]}_${900 + comments.size}` : String(17900000000000000n + BigInt(comments.size))
    comments.set(id, { id, on, network: parent.network, text, at: now(), author: facebook ? { id: PAGE.id, name: PAGE.name } : { id: INSTAGRAM.id, name: INSTAGRAM.username } })
    return J({ id })
  }

  const postAnswer = post => ({ id: post.id, message: post.text, created_time: stamp(post.at), permalink_url: `https://www.facebook.com/${PAGE.username}/posts/${post.id.split('_')[1]}`, is_published: true })
  const mediaAnswer = post => ({ id: post.id, caption: post.caption, permalink: `https://www.instagram.com/p/C${post.id.slice(-6)}/`, timestamp: stamp(post.at) })
  const commentAnswer = row => row.network === 'facebook'
    ? { id: row.id, message: row.text, created_time: stamp(row.at), from: row.author, ...(comments.has(row.on) ? { parent: { id: row.on } } : {}) }
    : { id: row.id, text: row.text, timestamp: stamp(row.at), username: row.author.name, from: { id: row.author.id, username: row.author.name }, ...(comments.has(row.on) ? { parent_id: row.on } : {}) }
  return Object.assign(state, { edge })
}

/** A JPEG that states its own size, padded to a weight. */
export function jpeg(width, height, weight = 20_000) {
  const size = [height >> 8, height & 255, width >> 8, width & 255]
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, ...size, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0])
  return Buffer.concat([head, Buffer.alloc(weight - head.length - 2), Buffer.from([0xff, 0xd9])]).toString('base64')
}
export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
