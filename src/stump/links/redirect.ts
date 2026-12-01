import { SHORT_CODE, shortDestination } from './short.ts'

const codePath = new RegExp(`^/s/(${SHORT_CODE})$`)
// Known link unfurlers and preview crawlers. Only the matching outcome is kept.
const previewBot = /\b(?:twitterbot|slackbot(?:-linkexpanding)?|linkedinbot|facebookexternalhit|facebookcatalog|meta-externalagent|meta-externalfetcher|discordbot|telegrambot|whatsapp|skypeuripreview|pinterestbot|redditbot|bsky-cardyb)\b/i

export async function shortLinkResponse(request: Request, path: string, db: D1Database): Promise<Response> {
  const headers = new Headers({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
  const code = codePath.exec(path)?.[1]
  if (!code) return new Response(null, { status: 404, headers })
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('allow', 'GET, HEAD')
    return new Response(null, { status: 405, headers })
  }
  const kind = previewBot.test(request.headers.get('user-agent') ?? '') ? 'preview' : request.method === 'HEAD' ? 'head' : 'click'
  const destination = await shortDestination(db, code, kind, Date.now())
  if (!destination) return new Response(null, { status: 404, headers })
  headers.set('location', destination)
  return new Response(null, { status: 302, headers })
}
