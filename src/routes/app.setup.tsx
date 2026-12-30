import { createFileRoute } from '@tanstack/react-router'
import { useRef, useState, type ReactNode } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import branding from '../branding.json'
import { me, runAction } from '../stump/ui/api.ts'
import { Icon } from '../stump/ui/icons.tsx'
import { Outcome, Saved, accountWord, useLoaded, useRun, useSaved } from '../stump/ui/kit.tsx'

// First-run setup (SPEC §4.2): after the owner confirms their account on Base's
// /setup, Stump asks only what must be answered (L6): the company, its product,
// one account and the venues. The company site prefills the names (L5); every
// value stays editable and saves as you go.
export const Route = createFileRoute('/app/setup')({ head: () => ({ meta: [{ title: `Set up ${branding.name}` }] }), component: SetupPage })

const key = () => crypto.randomUUID()
interface Product { id: string; name: string; urls: string[] }
interface Account { id: string; network: string; handle: string; display_name: string | null; state: string }
interface LinkRules { own_domains: string[]; mediums: { published: string; handoff: string } | null }
/** The site's own domain, as Connections · Link tags lists it: "brightwell.com" from "https://www.brightwell.com/about". */
function domainOf(value: string): string | null {
  try { return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, '').toLowerCase() || null } catch { return null }
}

/** A step's stored value, read back from Stump after it saved: what Today and the rest of the app now use. */
const Stored = ({ children }: { children: ReactNode }) => <p className="st-setup-done"><span className="st-tick" aria-hidden="true"><Icon name="check" /></span><span>{children}</span></p>

function SetupPage() {
  const { data, error, refresh } = useLoaded(async () => {
    const who = await me()
    const may = (tool: string) => who.actions.includes(tool)
    const [products, accounts, venues, links] = await Promise.all([
      runAction<{ items: Product[]; company_names: string[] }>('stump.brand.manage', { action: 'product_list' }),
      may('stump.accounts.connect') ? runAction<{ items: Account[] }>('stump.accounts.connect', { action: 'list' }) : Promise.resolve({ items: [] as Account[] }),
      runAction<{ total: number }>('stump.venues.manage', { action: 'list' }),
      runAction<LinkRules>('stump.links.manage', { action: 'rules' }),
    ])
    return { who, products: products.items, company: products.company_names[0] ?? '', accounts: accounts.items.filter(account => account.state === 'connected'), venues: venues.total, links }
  })
  const { busy, message, run } = useRun()
  const { shown, saved } = useSaved()
  // The company site is kept as the company's own domain (Settings · Connections, Link tags), so setup shows it when it reopens.
  const [typed, setSite] = useState<string | null>(null)
  const site = typed ?? data?.links.own_domains[0] ?? ''
  const [siteNote, setSiteNote] = useState<string | null>(null)
  const siteEdit = useRef(0)
  const siteUrl = useRef<string | undefined>(undefined)
  // An edit counts from the first keystroke, even if the person clears the field.
  // The pending site read needs the latest edits, including ones still in focus.
  const edits = useRef<{ company?: string; product?: string }>({})
  const [names, setNames] = useState(edits.current)
  function edit(field: 'company' | 'product', value: string) {
    edits.current = { ...edits.current, [field]: value }
    setNames(edits.current)
  }
  const product = data?.products[0] ?? null
  const company = names.company ?? data?.company ?? ''
  const productName = names.product ?? product?.name ?? ''

  // Serialize writes to each record. A blur can follow a suggestion before its
  // save returns, and a product creation must supply the ID for the next write.
  const companyWrites = useRef(Promise.resolve())
  const lastCompany = useRef<string | null>(null)
  function saveCompany(value: string) {
    companyWrites.current = companyWrites.current.then(async () => {
      if (!value || value === (lastCompany.current ?? data?.company)) return
      if (await run(() => runAction('stump.brand.manage', { action: 'company_update', company_names: [value], idempotency_key: key() }))) {
        lastCompany.current = value
        saved()
        await refresh()
      }
    })
  }
  const productWrites = useRef(Promise.resolve())
  const lastProduct = useRef<Product | null>(null)
  function saveProduct(value?: string) {
    productWrites.current = productWrites.current.then(async () => {
      const current = lastProduct.current ?? product
      const url = siteUrl.current
      const urls = url && !current?.urls.includes(url) ? [...(current?.urls ?? []), url] : undefined
      const name = value && value !== current?.name ? value : undefined
      // If the name is still being typed, attach the URL alone or keep it for blur.
      if (!name && (!current || !urls)) return
      const done = await run(() => runAction<Product>('stump.brand.manage', {
        ...(current ? { action: 'product_update', product_id: current.id } : { action: 'product_create' }),
        name, urls, idempotency_key: key(),
      }))
      if (done) {
        lastProduct.current = done
        saved()
        await refresh()
      }
    })
  }
  async function saveDomain(domain: string) {
    const rules = data?.links
    if (!rules || rules.own_domains.includes(domain) || !['owner', 'admin'].includes(data.who.person.role)) return true
    return !!await run(() => runAction('stump.links.manage', { action: 'set_rules', own_domains: [domain, ...rules.own_domains].slice(0, 20),
      mediums: rules.mediums ?? { published: 'social', handoff: 'community' }, idempotency_key: key() }))
  }
  /** URL first: the site's own name fills the company and the product where they are still empty, and stays editable. */
  async function readSite() {
    if (!site.trim() || typed === null) return
    const domain = domainOf(site.trim())
    if (!domain) return
    const revision = siteEdit.current
    if (await saveDomain(domain)) {
      saved()
      await refresh()
      if (revision === siteEdit.current) setSite(null)
    }
    if (revision !== siteEdit.current) return
    // A site Stump cannot read leaves the names to the owner: a quiet line says so, never a refusal code.
    setSiteNote(null)
    const read = await runAction<{ url: string; name: string | null }>('stump.brand.manage', { action: 'site_read', url: site.trim() }).catch(() => null)
    if (revision !== siteEdit.current) return
    if (!read?.name) { setSiteNote(`${branding.name} could not read ${domain}. Type the names below.`); return }
    siteUrl.current = read.url
    if (!data?.company && edits.current.company === undefined) saveCompany(read.name)
    saveProduct(!product && edits.current.product === undefined ? read.name : undefined)
  }

  return <HydrationUnit>
    <div className="st-setup">
      <a className="st-setup-brand" href="/app"><img src="/brand/stump-mark.svg" alt="" width="40" height="40" /><span data-rer-name>{branding.name}</span></a>
      <img className="st-setup-plate" src="/art/stump-small.webp" alt="" width="180" height="116" />
      <h1>Set up {branding.name}</h1>
      {error ? <p className="st-error" role="alert">{error} <button className="st-button" type="button" onClick={() => void refresh()}>Retry</button></p> : null}
      <section className="st-setup-card" aria-label="Setup steps">
        <ol className="st-setup-steps">
          <li>
            <span className="st-setup-num" aria-hidden="true">1</span>
            <div className="st-setup-fields">
              <h2>Company</h2>
              {/* URL first (L5): the site fills the names below, which stay editable. */}
              <label className="st-field">Company site
                <input disabled={!data} value={site} placeholder="yourcompany.com" inputMode="url" autoComplete="url" maxLength={2048}
                  onChange={event => { siteEdit.current++; setSite(event.target.value) }} onBlur={() => void readSite()}
                  onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
              </label>
              {siteNote ? <p className="st-setup-note">{siteNote}</p> : null}
              <label className="st-field">Company name
                <input disabled={!data} value={company} onChange={event => edit('company', event.target.value)} maxLength={120} autoComplete="organization" onBlur={event => saveCompany(event.target.value.trim())} />
              </label>
              {data?.company && company.trim() === data.company ? <Stored>{data.company} saved</Stored> : null}
            </div>
          </li>
          <li>
            <span className="st-setup-num" aria-hidden="true">2</span>
            <div className="st-setup-fields">
              <h2>Product</h2>
              <label className="st-field">Product name
                <input disabled={!data} value={productName} onChange={event => edit('product', event.target.value)} maxLength={120} onBlur={event => saveProduct(event.target.value.trim())} />
              </label>
              {product && productName.trim() === product.name ? <Stored>{product.name} saved</Stored> : null}
            </div>
          </li>
          <li>
            <span className="st-setup-num" aria-hidden="true">3</span>
            <div>
              <h2>Connect an account</h2>
              {data?.accounts.length ? <Stored>{data.accounts.map(account => accountWord(account)).join(', ')}</Stored> : null}
              <div className="st-setup-pills">
                <a className="st-setup-pill" href="/app/settings/accounts?connect=bluesky">Bluesky</a>
                <a className="st-setup-pill" href="/app/settings/accounts?connect=mastodon">Mastodon</a>
              </div>
            </div>
          </li>
          <li>
            <span className="st-setup-num" aria-hidden="true">4</span>
            <div>
              <h2>Bring your venues</h2>
              {data?.venues ? <Stored>{data.venues} {data.venues === 1 ? 'venue' : 'venues'}</Stored> : null}
              <div className="st-setup-pills">
                <span className="st-setup-pill-noted">
                  <a className="st-setup-pill" href="/app/venues?import=1">Import a venue list<span className="st-setup-pill-keep"> (Markdown or CSV)</span></a>
                  <span className="st-setup-pill-note" aria-hidden="true">Markdown or CSV</span>
                </span>
                <a className="st-setup-pill" href="/app/settings/import">Switch from Buffer</a>
              </div>
            </div>
          </li>
        </ol>
        <div className="st-setup-foot">
          <Outcome message={message?.error ? message : null} />
          <Saved shown={shown && !busy && company.trim() === (data?.company ?? '') && productName.trim() === (product?.name ?? '')} />
          <a className="st-button primary large" href="/app">Open Today <Icon name="arrowRight" /></a>
        </div>
      </section>
    </div>
  </HydrationUnit>
}
