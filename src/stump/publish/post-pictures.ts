import { sign, signed } from '../accounts/seal.ts'
import type { StumpEnv } from '../env.ts'

// Instagram takes no upload: its servers fetch each picture from a public
// address while the post is being made. That address carries a signature and
// an end time, answers this one picture and is given to nobody else.

export const PICTURE_PATH = '/post-pictures/'
const MINUTES = 30
const PURPOSE = 'post-picture'

export async function pictureAddress(env: Pick<StumpEnv, 'AUTH_ORIGIN' | 'INSTALLATION_KEY'>, mediaId: string, now: number): Promise<string> {
  const until = Math.floor(now / 1000) + MINUTES * 60
  return `${env.AUTH_ORIGIN}${PICTURE_PATH}${mediaId}/${until}/${await sign(env, PURPOSE, `${mediaId}/${until}`)}.jpg`
}

export async function pictureResponse(request: Request, path: string, env: StumpEnv, now = Date.now()): Promise<Response> {
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' }
  const none = () => new Response('Not found', { status: 404, headers })
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  const [, id, until, signature] = /^\/post-pictures\/([\w-]{1,64})\/(\d{1,12})\/([\w-]+)\.jpg$/.exec(path) ?? []
  if (!id || !until || !signature || Number(until) * 1000 < now || !await signed(env, PURPOSE, `${id}/${until}`, signature)) return none()
  const picture = await env.DB.prepare('SELECT type,size,bytes FROM stump_media WHERE id=? AND item_id IS NOT NULL').bind(id).first<{ type: string; size: number; bytes: ArrayBuffer | number[] }>()
  if (!picture) return none()
  const bytes = new Uint8Array(picture.bytes)
  return new Response(request.method === 'HEAD' ? null : bytes, { headers: { ...headers, 'content-type': picture.type, 'content-length': String(bytes.byteLength) } })
}
