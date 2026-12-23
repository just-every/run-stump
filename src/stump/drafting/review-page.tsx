import { renderToStaticMarkup } from 'react-dom/server'
import { securityHeaders } from '../../modules/operator-auth/index.mjs'
import type { StumpEnv } from '../env.ts'
import { readCappedText } from '../http/body.ts'
import { networkName } from './view.ts'
import { previewParts } from './preview-parts.ts'
import { parse } from './records.ts'
import { readable, stripControls } from '../lib/discovery/text.ts'
import { openReview, recordReviewComment, reviewPermission, verifiedReviewId } from './review-links.ts'

const NAME_LIMIT = 120
const COMMENT_LIMIT = 2000
// URL encoding can use up to nine bytes per UTF-16 code unit.
const FORM_LIMIT = 20 * 1024
const style = `:root{color-scheme:light dark;font:1rem/1.5 system-ui,sans-serif}body{margin:0;padding:clamp(1rem,5vw,3rem)}
main{max-width:42rem;margin:auto}h1{margin-bottom:.25rem}h2{font-size:1.15rem}article{border:1px solid GrayText;border-radius:1rem;padding:0 1rem;margin:1rem 0;overflow-wrap:anywhere}
article p:first-of-type{white-space:pre-wrap}form{display:grid;gap:.6rem;margin-top:2rem}label{font-weight:600}
input,textarea,button{font:inherit;border:1px solid GrayText;border-radius:.5rem;padding:.6rem .8rem}textarea{resize:vertical}button{justify-self:start;cursor:pointer}`

function unavailable(method: string, status = 404, message = 'Preview link unavailable.') {
  return new Response(method === 'HEAD' ? null : message, { status, headers: { ...securityHeaders(), 'Content-Type': 'text/plain; charset=utf-8' } })
}

export async function reviewPage(request: Request, env: StumpEnv, url: URL): Promise<Response> {
  const { method } = request
  if (url.origin !== new URL(env.AUTH_ORIGIN).origin) return unavailable(method)
  const id = await verifiedReviewId(env, url.pathname)
  if (!id) return unavailable(method)

  if (method === 'GET' || method === 'HEAD') {
    const revision = await openReview(env.DB, id, method === 'GET')
    if (!revision) return unavailable(method)
    const previews = previewParts(revision.network, revision.text, parse(revision.parts, null))
    const headers = new Headers(securityHeaders())
    headers.set('Content-Type', 'text/html; charset=utf-8')
    // Native form submissions send the origin without the bearer link in Referer.
    headers.set('Referrer-Policy', 'strict-origin')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(style)))
    headers.set('Content-Security-Policy', `${headers.get('Content-Security-Policy')}; style-src 'sha256-${btoa(String.fromCharCode(...digest))}'`)
    const html = method === 'HEAD' ? null : '<!doctype html>' + renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>Draft preview · Stump</title>
          <style>{style}</style>
        </head>
        <body><main>
          <h1>Draft preview</h1>
          <p>Revision {revision.revision}</p>
          {revision.allow_comments === 1 && url.searchParams.get('comment') === 'sent' ? <p role="status">Comment sent.</p> : null}
          {previews.map(preview => <article key={preview.part ?? 1}>
            <h2>{networkName(revision.network)}{preview.part ? ` · Part ${preview.part}` : ''}</h2>
            <p>{preview.text}</p>
            {preview.count ? <p>{preview.count.count} / {preview.count.limit} {preview.count.unit}</p> : null}
          </article>)}
          <p>This page shows the words only. Ask the sender whether pictures or a link card go with them.</p>
          {revision.allow_comments === 1 ? <form method="post" action={url.pathname}>
            <label htmlFor="reviewer-name">Your name</label>
            <input id="reviewer-name" name="name" autoComplete="name" maxLength={NAME_LIMIT} required />
            <label htmlFor="reviewer-comment">Comment</label>
            <textarea id="reviewer-comment" name="comment" rows={5} maxLength={COMMENT_LIMIT} required />
            <button type="submit">Send comment</button>
          </form> : null}
        </main></body>
      </html>,
    )
    return new Response(html, { headers })
  }

  const permission = await reviewPermission(env.DB, id)
  if (permission === null) return unavailable(method)
  if (method !== 'POST') return unavailable(method, 405, 'Method not allowed.')
  if (!permission) return unavailable(method, 403, 'This preview link is view only.')
  if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') {
    return unavailable(method, 403, 'Open the preview to leave a comment.')
  }
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    return unavailable(method, 415, 'Submit the comment from the preview form.')
  }
  const body = await readCappedText(request, FORM_LIMIT)
  if (body === null) return unavailable(method, 413, 'Comment is too large.')
  const input = new URLSearchParams(body)
  const name = stripControls(input.get('name') ?? '').trim(), comment = stripControls(input.get('comment') ?? '').trim()
  if (!readable(name) || name.length > NAME_LIMIT || !readable(comment) || comment.length > COMMENT_LIMIT) {
    return unavailable(method, 400, 'Enter your name and a comment.')
  }
  if (!await recordReviewComment(env.DB, id, name, comment)) {
    return await reviewPermission(env.DB, id) ? unavailable(method, 429, 'This preview has taken as many comments as it can. Ask for a new link.') : unavailable(method)
  }
  return new Response(null, { status: 303, headers: { ...securityHeaders(), Location: `${url.pathname}?comment=sent` } })
}
