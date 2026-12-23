import { admitted } from '../../base/setup-state'
import { themeFrame } from '../../base/theme-frame'
import type { Bindings } from '../../auth.server'
import type { CompanyOffer } from '../first-run.ts'

interface CompanyHome {
  name: string
  about: string | null
  website: string | null
  email: string | null
  offers: string
}

const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** The customer-facing company page is independent of the private outreach desk. */
export async function companyHomeResponse(request: Request, env: Bindings): Promise<Response | null> {
  if (new URL(request.url).pathname !== '/' || !admitted(request, env.AUTH_ORIGIN)) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  if (env.RER_DEMO === '1') return null
  const company = await env.DB.prepare('SELECT name,about,website,email,offers FROM stump_company_home WHERE id=1').first<CompanyHome>()
  if (!company) return null

  const headers = {
    'cache-control': 'no-store',
    'content-type': 'text/html; charset=utf-8',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  }
  const frame = await themeFrame({ href: '/rer-theme.css' })
  const policy = `default-src 'none'; ${frame.policy}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
  if (request.method === 'HEAD') return new Response(null, { headers: { ...headers, 'content-security-policy': policy } })

  const name = escape(company.name)
  const offers = JSON.parse(company.offers) as CompanyOffer[]
  const items = offers.map(offer => `<li><strong>${escape(offer.name)}</strong>${offer.description ? `<p>${escape(offer.description)}</p>` : ''}</li>`).join('')
  const website = company.website ? `<a href="${escape(company.website)}">Visit company website</a>` : ''
  const email = company.email ? `<a href="mailto:${escape(encodeURIComponent(company.email).replace(/%40(?!.*%40)/, '@'))}">${escape(company.email)}</a>` : ''
  return new Response(`<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title>${frame.head}</head><body>
    <main class="st-company-home"><h1 data-rer-name>${name}</h1>
      ${company.about ? `<p>${escape(company.about)}</p>` : ''}
      ${items ? `<section><h2>What we offer</h2><ul>${items}</ul></section>` : ''}
      ${website || email ? `<section><h2>Get in touch</h2><ul>${website ? `<li>${website}</li>` : ''}${email ? `<li>${email}</li>` : ''}</ul></section>` : ''}
      <footer><a href="/signin?returnTo=%2Fapp">Staff sign in</a></footer>
    </main></body></html>`, { headers: { ...headers, 'content-security-policy': policy } })
}
