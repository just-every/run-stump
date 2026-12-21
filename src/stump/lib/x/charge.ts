/**
 * What each X call costs, from the price table the company sets.
 *
 * Source: https://docs.x.com/x-api/getting-started/pricing (read 30 Oct 2026):
 * post create, post create with URL, post read (per resource), owned read (per
 * resource). Writes are billed per request, reads per resource returned.
 * The defaults mirror docs/networks.md; the app never hard-codes them elsewhere.
 *
 * Not in the four-row table (and so not priced here): X's separate price for a
 * "summoned" post create ($0.010), user reads ($0.010 per resource) and DM events.
 */
import { extractUrls } from './urls.ts'
import type { XChargeAct, XChargeQuote, XPriceTable } from './types'

export const X_DEFAULT_PRICES: Readonly<XPriceTable> = Object.freeze({
  post: 0.015,
  post_with_url: 0.2,
  read: 0.005,
  owned_read: 0.001,
})

const PRICE_KEYS: (keyof XPriceTable)[] = ['post', 'post_with_url', 'read', 'owned_read']

export type XPriceValidation = { ok: true; table: XPriceTable } | { ok: false; error: string; field: string | null }

// Use decimal digits, including for typed prices. Number(text) can hide a
// fraction of a millionth, and even 0.000249 * 1e6 is not an integer.
function decimalMicros(text: string): number | null {
  const parts = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text)
  if (!parts) return null
  const [, sign, whole, fraction = '', exponent = '0'] = parts
  if (!whole && !fraction) return null
  const digits = (whole + fraction).replace(/^0+/, '')
  if (!digits) return 0
  // Shift the decimal point to millionths. Only trailing zeros may fall
  // beyond it. Bound expansion before padding even for a large exponent.
  const length = digits.length + 6 - fraction.length + Number(exponent)
  const significant = digits.replace(/0+$/, '')
  if (sign === '-' || length < significant.length || length > String(Number.MAX_SAFE_INTEGER).length) return null
  const micro = Number(significant.padEnd(length, '0'))
  return Number.isSafeInteger(micro) ? micro : null
}

function toMicro(usd: number): number | null {
  return Number.isFinite(usd) ? decimalMicros(String(usd)) : null
}

/** Every public USD amount must carry the same millionths as the integer ledger. */
export function usdFromMicros(micro: number): number {
  if (!Number.isSafeInteger(micro) || micro < 0) throw new RangeError('Invalid X charge in millionths.')
  const usd = micro / 1e6
  if (toMicro(usd) !== micro) throw new RangeError('X charge cannot be represented exactly in USD.')
  return usd
}

/** Check both the typed decimal and the number the price table will retain. */
export function validateXPriceTable(input: unknown): XPriceValidation {
  if (!input || typeof input !== 'object') return { ok: false, error: 'The price table must be an object.', field: null }
  const raw = input as Record<string, unknown>
  const table = {} as XPriceTable
  for (const key of PRICE_KEYS) {
    const v = raw[key]
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
      return { ok: false, error: `${key} must be a number of dollars, zero or more.`, field: key }
    }
    const micro = toMicro(n)
    if (micro === null || (typeof v === 'string' && decimalMicros(v.trim()) !== micro)) {
      return { ok: false, error: `${key} must be an exact USD amount with at most six decimal places.`, field: key }
    }
    table[key] = n
  }
  return { ok: true, table }
}

function cost(units: number, unitPrice: number): number {
  const price = toMicro(unitPrice)
  if (price === null) throw new RangeError('Invalid X unit price.')
  if (!Number.isSafeInteger(units) || units < 0) throw new RangeError('Invalid X resource count.')
  const micro = price * units
  if (!Number.isSafeInteger(micro)) throw new RangeError('X charge exceeds safe millionths.')
  return micro
}

function quote(act: XChargeAct, units: number, unitPrice: number): XChargeQuote {
  const micro = cost(units, unitPrice)
  return { counterparty: 'X', act, units, unit_price_usd: unitPrice, usd: usdFromMicros(micro), usd_micro: micro }
}

/** True when X would treat the text as carrying a URL (the URL-post price). */
export function postHasUrl(text: string): boolean {
  return extractUrls(text).length > 0
}

/** The charge for creating one post: the URL price when the text carries a URL, else the plain price. */
export function quoteXPost(text: string, prices: XPriceTable): XChargeQuote {
  return postHasUrl(text) ? quote('post_with_url', 1, prices.post_with_url) : quote('post', 1, prices.post)
}

/** The charge for a whole thread, one quote per part. */
export function quoteXThread(texts: string[], prices: XPriceTable): { quotes: XChargeQuote[]; usd: number; usd_micro: number } {
  const quotes = texts.map((t) => quoteXPost(t, prices))
  return { quotes, ...sumCharges(quotes) }
}

/**
 * The charge for reading `resources` posts. Owned reads (the account's own posts
 * on its own app) use the owned-read price; everything else, such as the mentions
 * timeline, uses the post-read price.
 */
export function quoteXRead(resources: number, prices: XPriceTable, owned = false): XChargeQuote {
  return owned ? quote('owned_read', resources, prices.owned_read) : quote('read', resources, prices.read)
}

/** Adds quotes into one total in millionths of a dollar. */
export function sumCharges(quotes: XChargeQuote[]): { usd: number; usd_micro: number } {
  let usd_micro = 0
  for (const q of quotes) {
    if (cost(q.units, q.unit_price_usd) !== q.usd_micro || toMicro(q.usd) !== q.usd_micro) {
      throw new RangeError('Inconsistent X charge.')
    }
    if (q.usd_micro > Number.MAX_SAFE_INTEGER - usd_micro) throw new RangeError('X total exceeds safe millionths.')
    usd_micro += q.usd_micro
  }
  return { usd: usdFromMicros(usd_micro), usd_micro }
}
