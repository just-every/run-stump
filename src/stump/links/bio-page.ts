import { escape } from '../../base/run-site'
import { BIO_PATH, publicBio, type BioEntry } from './bio.ts'
import { shortPath } from './short.ts'

const styles = `
:root { color-scheme: light dark; font: 100%/1.55 system-ui, sans-serif; }
body { margin: 0; padding: 2rem 1rem; overflow-wrap: anywhere; }
main { max-width: 36rem; margin: 0 auto; }
h1 { font-size: clamp(1.75rem, 5vw, 2.75rem); line-height: 1.2; }
h2 { font-size: 1.25rem; margin-top: 2rem; }
ul { list-style: none; padding: 0; }
li + li { margin-top: .65rem; }
a { display: block; padding: .8rem 1rem; border: 1px solid; border-radius: .5rem; }
`

function section(title: string, entries: BioEntry[]) {
  if (!entries.length) return ''
  const list = entries.map(({ code, label }) => `<li><a href="${shortPath(code)}">${escape(label)}</a></li>`).join('')
  return `<section><h2>${title}</h2><ul>${list}</ul></section>`
}

export async function bioPageResponse(request: Request, path: string, db: D1Database): Promise<Response> {
  const headers = new Headers({
    'cache-control': 'no-store, no-transform',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  const segment = path.startsWith(BIO_PATH) ? path.slice(BIO_PATH.length) : ''
  let id: string
  try { id = decodeURIComponent(segment) } catch { return new Response(null, { status: 404, headers }) }
  if (!id || id.length > 120 || segment.includes('/')) return new Response(null, { status: 404, headers })
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('allow', 'GET, HEAD')
    return new Response(null, { status: 405, headers })
  }

  const page = await publicBio(db, id, Date.now())
  if (!page) return new Response(null, { status: 404, headers })
  headers.set('content-type', 'text/html; charset=utf-8')
  if (request.method === 'HEAD') return new Response(null, { headers })

  const title = escape(page.header)
  const links = section('Links', page.entries.filter(entry => entry.kind === 'link'))
  const posts = section('Featured posts', page.entries.filter(entry => entry.kind === 'post'))
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title><style>${styles}</style></head><body><main><h1>${title}</h1>${links}${posts}</main></body></html>`, { headers })
}
